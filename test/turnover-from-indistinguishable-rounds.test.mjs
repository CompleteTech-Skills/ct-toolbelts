import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { summarizeRoundItemTurnover } from "../packages/core/src/event-round-item-turnover.ts";
import { projectEventRoundOrderLoss } from "../packages/core/src/event-round-order-loss.ts";
import { projectRoundActivity } from "../packages/core/src/round-activity.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const skill = Object.freeze({ kind: "skill", id: "shared-id" });
const tool = Object.freeze({ kind: "tool", id: "shared-id" });
const fixedTime = "2026-12-30T12:00:00.000Z";

function createMemoryEventFiles() {
  const dirs = new Set();
  const data = new Map();
  const locks = new Map();
  return {
    async mkdir(path) {
      dirs.add(path);
    },
    async read(path) {
      return data.get(path) ?? null;
    },
    async append(path, text) {
      data.set(path, (data.get(path) ?? "") + text);
    },
    async truncate(path, byteLength) {
      const current = data.get(path);
      if (current === undefined) throw new Error("Missing file");
      const bytes = Buffer.from(current, "utf8").subarray(0, byteLength);
      data.set(path, bytes.toString("utf8"));
    },
    async withLock(path, action) {
      const previous = locks.get(path) ?? Promise.resolve();
      let release;
      const current = new Promise((resolveLock) => {
        release = resolveLock;
      });
      locks.set(path, current);
      await previous;
      try {
        return await action();
      } finally {
        if (locks.get(path) === current) locks.delete(path);
        release();
      }
    },
  };
}

function constantClock() {
  return () => new Date(fixedTime);
}

function assertNoConversationFields(events) {
  for (const event of events) {
    const allowed =
      event.type === "round-end"
        ? ["type", "time", "round"]
        : event.type === "load"
          ? ["type", "item", "cause", "time", "round"]
          : ["type", "item", "time", "round"];
    assert.deepEqual(Object.keys(event).sort(), allowed.sort());
    if ("item" in event) {
      assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
    }
  }
}

function projectGroupedFromOrdered(ordered) {
  return ordered.map(({ round, completed, events: entries }) => ({
    round,
    completed,
    userLoads: entries
      .filter((entry) => entry.type === "load" && entry.cause === "user")
      .map((entry) => entry.item),
    automaticLoads: entries
      .filter((entry) => entry.type === "load" && entry.cause === "automatic")
      .map((entry) => entry.item),
    unloads: entries
      .filter((entry) => entry.type === "unload")
      .map((entry) => entry.item),
    firstUses: entries
      .filter((entry) => entry.type === "use")
      .map((entry) => entry.item),
  }));
}

function assertOrderedMatchesAppends(events, expectedAppends) {
  const ordered = projectEventRoundOrderLoss(events);
  const flattened = ordered.flatMap((round) =>
    round.events.map((entry) => ({ round: round.round, ...entry })),
  );

  assert.equal(events.length, expectedAppends.length);
  assert.equal(flattened.length, expectedAppends.length);

  expectedAppends.forEach((expected, position) => {
    const stored = events[position];
    const projected = flattened[position];
    assert.equal(stored.time, fixedTime);
    assert.equal(projected.position, position);
    assert.equal(projected.round, expected.round);
    assert.equal(projected.type, expected.type);
    assert.equal(stored.round, expected.round);
    assert.equal(stored.type, expected.type);

    if (expected.type === "load") {
      assert.deepEqual(projected.item, expected.item);
      assert.equal(projected.cause, expected.cause);
      assert.deepEqual(stored.item, expected.item);
      assert.equal(stored.cause, expected.cause);
    } else if (expected.type === "unload" || expected.type === "use") {
      assert.deepEqual(projected.item, expected.item);
      assert.deepEqual(stored.item, expected.item);
    }
  });

  const grouped = projectRoundActivity(events);
  assert.deepEqual(projectGroupedFromOrdered(ordered), grouped);

  return { ordered, grouped };
}

function withoutCarryFlag(round) {
  const strip = (entries) =>
    entries.map(({ carriedToNextRound: _ignored, ...rest }) => rest);
  return {
    round: round.round,
    arrived: strip(round.arrived),
    departed: strip(round.departed),
    loadedAndRemoved: strip(round.loadedAndRemoved),
    carriedOut: strip(round.carriedOut),
    counts: round.counts,
  };
}

async function appendAll(session, inputs) {
  const appended = [];
  for (const input of inputs) {
    const stored = await session.record(input);
    assert.notEqual(stored, null);
    appended.push(stored);
  }
  return appended;
}

test("distinguishes carried lifetime cause across indistinguishable rounds with equal timestamps and same-id kinds", async () => {
  const root = resolve("synthetic-turnover-swapped-causes");
  const files = createMemoryEventFiles();

  const reopenA = () =>
    openSessionEvents({
      root,
      sessionId: "synthetic-swapped-a",
      files,
      now: constantClock(),
    });
  const reopenB = () =>
    openSessionEvents({
      root,
      sessionId: "synthetic-swapped-b",
      files,
      now: constantClock(),
    });

  // Round 1: identical grouped activity, but skill loads are swapped around
  // the unload so a different cause starts lifetime 2 and crosses into round 2.
  // A second item with the same id under kind "tool" stays open in round 1.
  const round1A = [
    { type: "load", item: skill, cause: "user" },
    { type: "unload", item: skill },
    { type: "load", item: skill, cause: "automatic" },
    { type: "use", item: skill },
    { type: "load", item: tool, cause: "user" },
    { type: "use", item: tool },
    { type: "round-end" },
  ];
  const round1B = [
    { type: "load", item: skill, cause: "automatic" },
    { type: "unload", item: skill },
    { type: "load", item: skill, cause: "user" },
    { type: "use", item: skill },
    { type: "load", item: tool, cause: "user" },
    { type: "use", item: tool },
    { type: "round-end" },
  ];

  // Round 2 (left unfinished first): depart the carried skill lifetime, reload
  // skill, and repeat-load the carried tool lifetime under the same id.
  const round2Both = [
    { type: "unload", item: skill },
    { type: "load", item: skill, cause: "user" },
    { type: "load", item: tool, cause: "automatic" },
  ];

  const sessionA = await reopenA();
  const sessionB = await reopenB();
  const appendsA = [
    ...(await appendAll(sessionA, round1A)),
    ...(await appendAll(sessionA, round2Both)),
  ];
  const appendsB = [
    ...(await appendAll(sessionB, round1B)),
    ...(await appendAll(sessionB, round2Both)),
  ];

  // Persist and reopen both histories before comparing projections.
  const reopenedA = await reopenA();
  const reopenedB = await reopenB();
  const eventsA = reopenedA.list();
  const eventsB = reopenedB.list();
  assertNoConversationFields(eventsA);
  assertNoConversationFields(eventsB);

  const viewA = assertOrderedMatchesAppends(eventsA, appendsA);
  const viewB = assertOrderedMatchesAppends(eventsB, appendsB);

  // Grouped round activity cannot tell session A and session B apart.
  assert.deepEqual(viewA.grouped, viewB.grouped);
  // Ordered projection preserves the exact positions and causes.
  assert.notDeepEqual(viewA.ordered, viewB.ordered);
  assert.deepEqual(
    viewA.ordered[0].events.map((entry) =>
      entry.type === "load"
        ? [entry.position, entry.type, entry.item.kind, entry.cause]
        : entry.type === "round-end"
          ? [entry.position, entry.type]
          : [entry.position, entry.type, entry.item.kind],
    ),
    [
      [0, "load", "skill", "user"],
      [1, "unload", "skill"],
      [2, "load", "skill", "automatic"],
      [3, "use", "skill"],
      [4, "load", "tool", "user"],
      [5, "use", "tool"],
      [6, "round-end"],
    ],
  );
  assert.deepEqual(
    viewB.ordered[0].events.map((entry) =>
      entry.type === "load"
        ? [entry.position, entry.type, entry.item.kind, entry.cause]
        : entry.type === "round-end"
          ? [entry.position, entry.type]
          : [entry.position, entry.type, entry.item.kind],
    ),
    [
      [0, "load", "skill", "automatic"],
      [1, "unload", "skill"],
      [2, "load", "skill", "user"],
      [3, "use", "skill"],
      [4, "load", "tool", "user"],
      [5, "use", "tool"],
      [6, "round-end"],
    ],
  );

  const turnoverA = summarizeRoundItemTurnover(eventsA);
  const turnoverB = summarizeRoundItemTurnover(eventsB);
  assert.equal(turnoverA.completedRounds, 1);
  assert.equal(turnoverA.currentRound, 2);
  assert.equal(turnoverB.completedRounds, 1);
  assert.equal(turnoverB.currentRound, 2);

  // Round 1 carried lifetimes: skill lifetime 2 differs in cause between A and B;
  // tool lifetime 1 (same id, different kind) is unaffected in both.
  assert.deepEqual(turnoverA.rounds[0].carriedOut, [
    {
      item: skill,
      lifetime: 2,
      cause: "automatic",
      loadedRound: 1,
      unloadedRound: null,
      usedInSession: true,
      repeatedLoadCount: 0,
      loadedAndRemovedInSameRound: false,
      carriedFromPreviousRound: false,
      carriedToNextRound: true,
    },
    {
      item: tool,
      lifetime: 1,
      cause: "user",
      loadedRound: 1,
      unloadedRound: null,
      usedInSession: true,
      repeatedLoadCount: 0,
      loadedAndRemovedInSameRound: false,
      carriedFromPreviousRound: false,
      carriedToNextRound: true,
    },
  ]);
  assert.deepEqual(turnoverB.rounds[0].carriedOut, [
    {
      item: skill,
      lifetime: 2,
      cause: "user",
      loadedRound: 1,
      unloadedRound: null,
      usedInSession: true,
      repeatedLoadCount: 0,
      loadedAndRemovedInSameRound: false,
      carriedFromPreviousRound: false,
      carriedToNextRound: true,
    },
    {
      item: tool,
      lifetime: 1,
      cause: "user",
      loadedRound: 1,
      unloadedRound: null,
      usedInSession: true,
      repeatedLoadCount: 0,
      loadedAndRemovedInSameRound: false,
      carriedFromPreviousRound: false,
      carriedToNextRound: true,
    },
  ]);

  // Round 1 departed/loadedAndRemoved reflect the opposite first lifetime cause.
  assert.equal(turnoverA.rounds[0].departed[0].cause, "user");
  assert.equal(turnoverA.rounds[0].departed[0].lifetime, 1);
  assert.equal(turnoverB.rounds[0].departed[0].cause, "automatic");
  assert.equal(turnoverB.rounds[0].departed[0].lifetime, 1);

  // Unfinished round 2 departs the carried skill lifetime with its original cause
  // and keeps carriedToNextRound false until round 2 closes.
  assert.equal(turnoverA.unfinished?.completed, false);
  assert.equal(turnoverB.unfinished?.completed, false);
  assert.deepEqual(turnoverA.unfinished?.departed, [
    {
      item: skill,
      lifetime: 2,
      cause: "automatic",
      loadedRound: 1,
      unloadedRound: 2,
      usedInSession: true,
      repeatedLoadCount: 0,
      loadedAndRemovedInSameRound: false,
      carriedFromPreviousRound: true,
      carriedToNextRound: false,
    },
  ]);
  assert.deepEqual(turnoverB.unfinished?.departed, [
    {
      item: skill,
      lifetime: 2,
      cause: "user",
      loadedRound: 1,
      unloadedRound: 2,
      usedInSession: true,
      repeatedLoadCount: 0,
      loadedAndRemovedInSameRound: false,
      carriedFromPreviousRound: true,
      carriedToNextRound: false,
    },
  ]);
  assert.deepEqual(turnoverA.unfinished?.counts, {
    arrived: 1,
    departed: 1,
    loadedAndRemoved: 0,
    carriedOut: 2,
    userLoads: 1,
    automaticLoads: 1,
    repeatedLoads: 1,
    firstUses: 0,
  });
  assert.deepEqual(turnoverA.unfinished?.counts, turnoverB.unfinished?.counts);
  assert.equal(
    turnoverA.unfinished?.carriedOut.every(
      (entry) => entry.carriedToNextRound === false,
    ),
    true,
  );
  assert.equal(
    turnoverB.unfinished?.carriedOut.every(
      (entry) => entry.carriedToNextRound === false,
    ),
    true,
  );

  // Snapshot before closing round 2, then close round 2 and reopen both sessions.
  const preCloseOrderedA = structuredClone(viewA.ordered);
  const preCloseOrderedB = structuredClone(viewB.ordered);
  const preCloseRound1A = structuredClone(turnoverA.rounds[0]);
  const preCloseRound1B = structuredClone(turnoverB.rounds[0]);
  const preCloseUnfinishedA = structuredClone(turnoverA.unfinished);
  const preCloseUnfinishedB = structuredClone(turnoverB.unfinished);

  const endA = await reopenedA.record({ type: "round-end" });
  const endB = await reopenedB.record({ type: "round-end" });
  assert.notEqual(endA, null);
  assert.notEqual(endB, null);
  appendsA.push(endA);
  appendsB.push(endB);

  const closedA = await reopenA();
  const closedB = await reopenB();
  const closedViewA = assertOrderedMatchesAppends(closedA.list(), appendsA);
  const closedViewB = assertOrderedMatchesAppends(closedB.list(), appendsB);
  const closedTurnoverA = summarizeRoundItemTurnover(closedA.list());
  const closedTurnoverB = summarizeRoundItemTurnover(closedB.list());

  // Closing round 2 preserves round 1 in every projection.
  assert.deepEqual(closedViewA.ordered[0], preCloseOrderedA[0]);
  assert.deepEqual(closedViewB.ordered[0], preCloseOrderedB[0]);
  assert.deepEqual(closedTurnoverA.rounds[0], preCloseRound1A);
  assert.deepEqual(closedTurnoverB.rounds[0], preCloseRound1B);

  // Earlier round 2 ordered events keep exact positions and causes; only round-end is added.
  assert.deepEqual(
    closedViewA.ordered[1].events.slice(0, -1),
    preCloseOrderedA[1].events,
  );
  assert.deepEqual(
    closedViewB.ordered[1].events.slice(0, -1),
    preCloseOrderedB[1].events,
  );
  assert.deepEqual(closedViewA.ordered[1].events.at(-1), {
    position: 10,
    type: "round-end",
  });
  assert.deepEqual(closedViewB.ordered[1].events.at(-1), {
    position: 10,
    type: "round-end",
  });
  assert.equal(closedViewA.ordered[1].completed, true);
  assert.equal(closedViewB.ordered[1].completed, true);
  assert.deepEqual(closedViewA.ordered[2], {
    round: 3,
    completed: false,
    events: [],
  });
  assert.deepEqual(closedViewB.ordered[2], {
    round: 3,
    completed: false,
    events: [],
  });

  // Closing round 2 promotes unfinished to completed rounds[1] and preserves
  // every field except completed and carriedToNextRound.
  assert.equal(closedTurnoverA.completedRounds, 2);
  assert.equal(closedTurnoverA.currentRound, 3);
  assert.equal(closedTurnoverA.unfinished, null);
  assert.equal(closedTurnoverA.rounds[1].completed, true);
  assert.deepEqual(
    withoutCarryFlag(closedTurnoverA.rounds[1]),
    withoutCarryFlag(preCloseUnfinishedA),
  );
  assert.deepEqual(
    withoutCarryFlag(closedTurnoverB.rounds[1]),
    withoutCarryFlag(preCloseUnfinishedB),
  );
  assert.equal(
    closedTurnoverA.rounds[1].carriedOut.every(
      (entry) => entry.carriedToNextRound === true,
    ),
    true,
  );
  assert.equal(
    closedTurnoverB.rounds[1].carriedOut.every(
      (entry) => entry.carriedToNextRound === true,
    ),
    true,
  );
});

test("distinguishes carried lifetime vs repeated load when unload moves across identical grouped activity", async () => {
  const root = resolve("synthetic-turnover-unload-shift");
  const files = createMemoryEventFiles();

  const reopenC = () =>
    openSessionEvents({
      root,
      sessionId: "synthetic-shift-c",
      files,
      now: constantClock(),
    });
  const reopenD = () =>
    openSessionEvents({
      root,
      sessionId: "synthetic-shift-d",
      files,
      now: constantClock(),
    });

  // History C unloads between user and automatic loads, leaving skill lifetime 2
  // crossing into round 2. History D applies both loads before the unload, so
  // the automatic load becomes a repeated load and skill does not cross out.
  const round1C = [
    { type: "load", item: skill, cause: "user" },
    { type: "unload", item: skill },
    { type: "load", item: skill, cause: "automatic" },
    { type: "load", item: tool, cause: "user" },
    { type: "round-end" },
  ];
  const round1D = [
    { type: "load", item: skill, cause: "user" },
    { type: "load", item: skill, cause: "automatic" },
    { type: "unload", item: skill },
    { type: "load", item: tool, cause: "user" },
    { type: "round-end" },
  ];

  // Unfinished round 2 uses the tool item (same id as skill, different kind).
  const round2Tail = [{ type: "use", item: tool }];

  const sessionC = await reopenC();
  const sessionD = await reopenD();
  const appendsC = [
    ...(await appendAll(sessionC, round1C)),
    ...(await appendAll(sessionC, round2Tail)),
  ];
  const appendsD = [
    ...(await appendAll(sessionD, round1D)),
    ...(await appendAll(sessionD, round2Tail)),
  ];

  const reopenedC = await reopenC();
  const reopenedD = await reopenD();
  const viewC = assertOrderedMatchesAppends(reopenedC.list(), appendsC);
  const viewD = assertOrderedMatchesAppends(reopenedD.list(), appendsD);

  // Grouped round activity is identical.
  assert.deepEqual(viewC.grouped, viewD.grouped);
  // Ordered event positions reveal the unload movement.
  assert.deepEqual(
    viewC.ordered[0].events.map(({ position, type }) => [position, type]),
    [
      [0, "load"],
      [1, "unload"],
      [2, "load"],
      [3, "load"],
      [4, "round-end"],
    ],
  );
  assert.deepEqual(
    viewD.ordered[0].events.map(({ position, type }) => [position, type]),
    [
      [0, "load"],
      [1, "load"],
      [2, "unload"],
      [3, "load"],
      [4, "round-end"],
    ],
  );

  const turnoverC = summarizeRoundItemTurnover(reopenedC.list());
  const turnoverD = summarizeRoundItemTurnover(reopenedD.list());

  // History C carries both skill (lifetime 2, automatic) and tool (lifetime 1, user).
  assert.deepEqual(
    turnoverC.rounds[0].carriedOut.map(
      ({ item, lifetime, cause, repeatedLoadCount }) => ({
        item,
        lifetime,
        cause,
        repeatedLoadCount,
      }),
    ),
    [
      { item: skill, lifetime: 2, cause: "automatic", repeatedLoadCount: 0 },
      { item: tool, lifetime: 1, cause: "user", repeatedLoadCount: 0 },
    ],
  );
  assert.equal(turnoverC.rounds[0].counts.repeatedLoads, 0);

  // History D carries only tool; skill was unloaded with 1 repeated load.
  assert.deepEqual(
    turnoverD.rounds[0].carriedOut.map(
      ({ item, lifetime, cause, repeatedLoadCount }) => ({
        item,
        lifetime,
        cause,
        repeatedLoadCount,
      }),
    ),
    [{ item: tool, lifetime: 1, cause: "user", repeatedLoadCount: 0 }],
  );
  assert.equal(turnoverD.rounds[0].counts.repeatedLoads, 1);
  assert.equal(turnoverD.rounds[0].departed[0].repeatedLoadCount, 1);
  assert.equal(turnoverD.rounds[0].departed[0].cause, "user");

  // Close the unfinished final round and confirm round 1 is preserved verbatim.
  const beforeCloseC = structuredClone(turnoverC.rounds[0]);
  const beforeCloseD = structuredClone(turnoverD.rounds[0]);
  const endC = await reopenedC.record({ type: "round-end" });
  const endD = await reopenedD.record({ type: "round-end" });
  appendsC.push(endC);
  appendsD.push(endD);

  const closedC = await reopenC();
  const closedD = await reopenD();
  assertOrderedMatchesAppends(closedC.list(), appendsC);
  assertOrderedMatchesAppends(closedD.list(), appendsD);
  const closedTurnoverC = summarizeRoundItemTurnover(closedC.list());
  const closedTurnoverD = summarizeRoundItemTurnover(closedD.list());
  assert.deepEqual(closedTurnoverC.rounds[0], beforeCloseC);
  assert.deepEqual(closedTurnoverD.rounds[0], beforeCloseD);
  assert.equal(closedTurnoverC.unfinished, null);
  assert.equal(closedTurnoverD.unfinished, null);
  assert.equal(closedTurnoverC.completedRounds, 2);
  assert.equal(closedTurnoverD.completedRounds, 2);
});
