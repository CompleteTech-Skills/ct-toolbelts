import test from "node:test";
import assert from "node:assert/strict";
import { openCommandReminderCount } from "../packages/core/src/command-reminder-count.ts";
import {
  newStarState,
  writeStarState,
} from "../packages/core/src/star-message.ts";
import { createCommandEventRecorder } from "../packages/server/src/command-event-records.ts";

function memoryState(initial = null) {
  let value = initial;
  let lock = Promise.resolve();
  return {
    async read() {
      return value;
    },
    async replace(next) {
      value = next;
    },
    async withLock(action) {
      const previous = lock;
      let release;
      lock = new Promise((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        return await action();
      } finally {
        release();
      }
    },
  };
}

function memoryEventStore() {
  const records = [];
  let round = 1;
  let tick = 0;
  return {
    records,
    async record(event) {
      const stored = {
        ...event,
        ...(event.item ? { item: { ...event.item } } : {}),
        time: new Date(Date.UTC(2026, 11, 30, 12, 0, tick++)).toISOString(),
        round,
      };
      records.push(stored);
      if (event.type === "round-end") round += 1;
      return stored;
    },
  };
}

const regularSchedule = [
  [5, "ask-tool-belts"],
  [10, "ask-author"],
  [15, "ask-tool-belts"],
  [20, "ask-author"],
  [25, "ask-tool-belts"],
  [30, "ask-author"],
];
const starredSchedule = [
  [5, "credit-author"],
  [10, "credit-author"],
  [15, "credit-author"],
  [20, "credit-author"],
  [25, "credit-author"],
  [30, "credit-author"],
];
const starBetweenMilestonesSchedule = [
  [5, "ask-tool-belts"],
  [7, "thank"],
  [10, "credit-author"],
  [15, "credit-author"],
  [20, "credit-author"],
  [25, "credit-author"],
  [30, "credit-author"],
];

async function runSchedule(t, { initial, starAt, expected }) {
  const state = memoryState(initial === null ? null : writeStarState(initial));
  const store = memoryEventStore();
  const recorder = createCommandEventRecorder(store);
  let counter = openCommandReminderCount(state);
  const notices = [];
  const item = { kind: "skill", name: "reused-skill" };

  async function apply(outcome, label) {
    const batch = await recorder.recordOutcome(outcome);
    assert.ok(batch.length > 0, `${label} supplies a fresh event batch`);
    const result = await counter.recordCommandBatch(batch);
    if (result.message !== null)
      notices.push([result.state.uses, result.message]);
    return result;
  }

  for (let use = 1; use <= 30; use += 1) {
    // Several qualifying commands reuse one item before it is removed. Each
    // fresh command batch counts once, including mixed belt/member batches.
    const result = await apply(
      {
        command: "load",
        status: "loaded",
        name: `mixed-belt-${use}`,
        cause: "user",
        isBelt: true,
        items: [
          item,
          { kind: "tool", server: "synthetic", name: `tool-${use}` },
        ],
      },
      `user load ${use}`,
    );
    assert.equal(result.counted, true);
    assert.equal(result.state.uses, use);

    if (use === 15) {
      const removed = await apply(
        {
          command: "unload",
          status: "unloaded",
          removed: [item],
        },
        "remove repeatedly loaded item",
      );
      assert.equal(removed.counted, false);
      assert.equal(removed.message, null);
      assert.equal(removed.state.uses, use);
    }

    if (use === starAt) {
      const noticed = await counter.recordStar("straight-away");
      assert.equal(noticed.state.toolBeltsStarred, true);
      assert.equal(noticed.message, "thank");
      notices.push([use, noticed.message]);
    }

    // Automatic returns, unused items, and round boundaries are deliberately
    // separate fresh batches; none advances the command count.
    const automatic = await apply(
      {
        command: "load",
        status: "loaded",
        name: `return-${use}`,
        cause: "automatic",
        isBelt: true,
        items: [item],
      },
      `automatic return ${use}`,
    );
    assert.equal(automatic.counted, false);
    assert.equal(automatic.state.uses, use);

    const unused = await store.record({
      type: "load",
      item: { kind: "skill", id: `never-used-${use}` },
      cause: "automatic",
    });
    const unusedResult = await counter.recordCommandBatch([unused]);
    assert.equal(unusedResult.counted, false);
    assert.equal(unusedResult.message, null);
    assert.equal(unusedResult.state.uses, use);

    if (use % 6 === 0) {
      const boundary = await store.record({ type: "round-end" });
      const ended = await counter.recordCommandBatch([boundary]);
      assert.equal(ended.counted, false);
      assert.equal(ended.message, null);
      assert.equal(ended.state.uses, use);
    }

    if (use === 12 || use === 24) {
      const previousEventCount = store.records.length;
      counter = openCommandReminderCount(state);
      assert.equal((await counter.read()).uses, use);
      assert.equal(store.records.length, previousEventCount);
    }
  }

  assert.deepEqual(notices, expected);
  assert.equal((await counter.read()).uses, 30);
  assert.ok(store.records.every((event) => event.time && event.round >= 1));
  t.diagnostic(
    `${store.records.length} synthetic events across 30 counted commands`,
  );
}

test("reminders follow command milestones across repeated item lifetimes", async (t) => {
  await t.test("unstarred schedule", async (t) => {
    await runSchedule(t, {
      initial: null,
      starAt: null,
      expected: regularSchedule,
    });
  });

  await t.test("already starred schedule", async (t) => {
    await runSchedule(t, {
      initial: { ...newStarState, toolBeltsStarred: true, thanked: true },
      starAt: null,
      expected: starredSchedule,
    });
  });

  await t.test("star first noticed between milestones", async (t) => {
    await runSchedule(t, {
      initial: null,
      starAt: 7,
      expected: starBetweenMilestonesSchedule,
    });
  });
});
