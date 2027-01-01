import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { openCommandReminderCount } from "../packages/core/src/command-reminder-count.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";
import { newStarState } from "../packages/core/src/star-message.ts";
import { createCommandEventRecorder } from "../packages/server/src/command-event-records.ts";

const requests = [
  [5, "ask-tool-belts"],
  [10, "ask-author"],
  [15, "ask-tool-belts"],
  [20, "ask-author"],
  [25, "ask-tool-belts"],
  [30, "ask-author"],
];
const credits = requests.map(([use]) => [use, "credit-author"]);

async function recordHistory(placement) {
  let text = "";
  let tick = 0;
  const log = await openSessionEvents({
    root: resolve("memory-events"),
    sessionId: "split-rounds",
    now: () => new Date(tick++),
    files: {
      async mkdir() {},
      async read() {
        return text;
      },
      async append(_path, line) {
        text += line;
      },
      async truncate() {
        assert.fail("Unexpected truncation of complete events");
      },
      withLock: (_path, action) => action(),
    },
  });

  const groups = [];
  async function endRound() {
    groups.push({ rows: [await log.record({ type: "round-end" })] });
  }

  // A round can end while the server is still recording belt members.
  // The counter gets the whole command only when it completes.
  const recorder = createCommandEventRecorder({
    async record(event) {
      const row = await log.record(event);
      if (
        placement === "inside" &&
        event.type === "load" &&
        event.item.kind === "belt"
      ) {
        await endRound();
      }
      return row;
    },
  });

  for (let use = 1; use <= 30; use++) {
    const skill = { kind: "skill", name: `skill-${use}` };
    const tool = { kind: "tool", server: "sample", name: `tool-${use}` };
    const isBelt = use === 5 || use === 10;
    const name = isBelt ? `belt-${use}` : skill.name;
    const items = isBelt ? [skill, tool] : [skill];

    if (isBelt && placement === "before") await endRound();
    const rows = await recorder.recordOutcome({
      command: "load",
      status: "loaded",
      cause: "user",
      name,
      isBelt,
      items,
    });
    groups.push({ use, rows });
    if (isBelt && placement === "after") await endRound();

    if ([4, 5, 9, 10, 15, 20, 25, 30].includes(use)) {
      const reload = {
        command: "load",
        status: "loaded",
        cause: "automatic",
        name: skill.name,
        items: [skill],
      };
      for (const outcome of [
        reload,
        reload,
        { command: "read_skill", status: "ok", name: skill.name },
        {
          command: "unload",
          status: "unloaded",
          belts: isBelt ? [name] : [],
          removed: items,
        },
      ]) {
        const rows = await recorder.recordOutcome(outcome);
        assert.ok(rows.length > 0, outcome.command);
        groups.push({ rows });
      }
      groups.push({ rows: [] }); // A search records no session events.
    }
  }
  return groups;
}

function commandGroups(groups) {
  return groups
    .filter(({ rows }) => rows[0]?.type !== "round-end")
    .map(({ rows }) => rows.map(({ time, round, ...event }) => event));
}

async function replay(
  groups,
  { alreadyStarred = false, milestone, side, timing } = {},
) {
  let text = alreadyStarred
    ? JSON.stringify({ ...newStarState, toolBeltsStarred: true, thanked: true })
    : null;
  let writes = 0;
  const file = {
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
      writes++;
    },
    withLock: (action) => action(),
  };

  let counter = openCommandReminderCount(file);
  let state = await counter.read();
  const messages = [];
  async function reopen(result) {
    counter = openCommandReminderCount(file);
    state = await counter.read();
    assert.deepEqual(state, result.state);
    assert.deepEqual(JSON.parse(text), state);
  }

  async function observeStar() {
    const notice = await counter.recordStar(timing);
    assert.equal(notice.message, timing === "straight-away" ? "thank" : null);
    assert.deepEqual(notice.state, {
      ...state,
      toolBeltsStarred: true,
      thanked: timing === "straight-away",
    });
    if (notice.message !== null) messages.push(["star", notice.message]);
    await reopen(notice);
  }

  for (const { use, rows } of groups) {
    if (use === milestone && side === "before") await observeStar();
    const previousWrites = writes;
    const result = await counter.recordCommandBatch(rows);
    if (use === undefined) {
      assert.deepEqual(result, { counted: false, message: null, state });
      assert.equal(writes, previousWrites);
    } else {
      assert.equal(result.counted, true);
      assert.deepEqual(result.state, {
        ...state,
        uses: use,
        thanked: state.thanked || result.message === "thank",
      });
      assert.equal(writes, previousWrites + 1);
      if (result.message !== null) messages.push([use, result.message]);
    }
    await reopen(result);
    if (use === milestone && side === "after") await observeStar();
  }

  if (timing) {
    const previousWrites = writes;
    const repeat = await counter.recordStar(timing);
    assert.deepEqual(repeat, { message: null, state });
    assert.equal(writes, previousWrites);
    assert.equal(
      messages.filter(([, message]) => message === "thank").length,
      1,
    );
  }
  const starred = alreadyStarred || milestone !== undefined;
  assert.deepEqual(state, {
    ...newStarState,
    uses: 30,
    toolBeltsStarred: starred,
    thanked: starred,
  });
  return messages;
}

async function checkSchedules(t, groups) {
  assert.deepEqual(await replay(groups), requests);
  assert.deepEqual(await replay(groups, { alreadyStarred: true }), credits);

  for (const [milestone, side, nextFifth] of [
    [5, "before", 5],
    [5, "after", 10],
    [10, "before", 10],
    [10, "after", 15],
  ]) {
    const earlier = requests.filter(([use]) => use < nextFifth);
    const later = credits.filter(([use]) => use > nextFifth);
    for (const [timing, expected] of [
      [
        "straight-away",
        [...earlier, ["star", "thank"], [nextFifth, "credit-author"], ...later],
      ],
      ["next-fifth-use", [...earlier, [nextFifth, "thank"], ...later]],
    ]) {
      await t.test(
        `star noticed ${side} use ${milestone}, ${timing}`,
        async () => {
          const messages = await replay(groups, { milestone, side, timing });
          assert.deepEqual(messages, expected);
        },
      );
    }
  }
}

test("star milestones follow completed commands across round endings", async (t) => {
  const baseline = await recordHistory("none");
  await t.test("all commands in one round", async (t) => {
    assert.ok(
      baseline.every(({ rows }) => rows.every((row) => row.round === 1)),
    );
    await checkSchedules(t, baseline);
  });

  // Each triple gives the round of the belt, skill and tool rows, in order.
  for (const [placement, fifth, tenth] of [
    ["before", [2, 2, 2], [3, 3, 3]],
    ["inside", [1, 2, 2], [2, 3, 3]],
    ["after", [1, 1, 1], [2, 2, 2]],
  ]) {
    await t.test(`rounds end ${placement} loads 5 and 10`, async (t) => {
      const groups = await recordHistory(placement);
      assert.deepEqual(commandGroups(groups), commandGroups(baseline));
      for (const [use, rounds] of [
        [5, fifth],
        [10, tenth],
      ]) {
        const { rows } = groups.find((group) => group.use === use);
        assert.deepEqual(
          rows.map((row) => row.item.kind),
          ["belt", "skill", "tool"],
        );
        assert.deepEqual(
          rows.map((row) => row.round),
          rounds,
        );
      }
      await checkSchedules(t, groups);
    });
  }
});
