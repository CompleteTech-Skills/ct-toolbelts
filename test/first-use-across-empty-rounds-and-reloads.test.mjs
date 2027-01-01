import assert from "node:assert/strict";
import test from "node:test";
import {
  appendFile,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { replayRoundOpeningState } from "../packages/core/src/event-round-opening-state.ts";
import { summarizeRoundUseCarryover } from "../packages/core/src/event-round-use-carryover.ts";
import { summarizeUseBeforeRemoval } from "../packages/core/src/event-use-before-removal.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const sharedId = "shared-item";
const skillItem = Object.freeze({ kind: "skill", id: sharedId });
const toolItem = Object.freeze({ kind: "tool", id: sharedId });

function timestampAt(step) {
  return new Date(Date.UTC(2026, 11, 30, 12, 0, step)).toISOString();
}

function createTempEventFiles() {
  const locks = new Map();
  return {
    async mkdir(path) {
      await mkdir(path, { recursive: true });
    },
    async read(path) {
      try {
        return await readFile(path, "utf8");
      } catch (error) {
        if (error && error.code === "ENOENT") return null;
        throw error;
      }
    },
    async append(path, text) {
      await appendFile(path, text, "utf8");
    },
    async truncate(path, byteLength) {
      const handle = await open(path, "r+");
      try {
        await handle.truncate(byteLength);
      } finally {
        await handle.close();
      }
    },
    async withLock(path, action) {
      const previous = locks.get(path) ?? Promise.resolve();
      let release;
      const current = new Promise((resolve) => {
        release = resolve;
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

async function createTempRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "first-use-reloads-")),
  );
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

function prefixThroughRound(events, round) {
  const index = events.findIndex(
    (event) => event.type === "round-end" && event.round === round,
  );
  assert.notEqual(index, -1, `Expected round-end for round ${round}`);
  return events.slice(0, index + 1);
}

function buildRoundSnapshot(events, round) {
  return {
    events: structuredClone(events),
    openingState: replayRoundOpeningState(events, round),
    carryover: summarizeRoundUseCarryover(events),
    useBeforeRemoval: summarizeUseBeforeRemoval(events),
  };
}

function expectedTimeline() {
  return [
    {
      type: "load",
      item: { kind: "skill", id: sharedId },
      cause: "user",
      time: timestampAt(0),
      round: 1,
    },
    { type: "round-end", time: timestampAt(1), round: 1 },
    { type: "round-end", time: timestampAt(2), round: 2 },
    { type: "round-end", time: timestampAt(3), round: 3 },
    {
      type: "use",
      item: { kind: "skill", id: sharedId },
      time: timestampAt(4),
      round: 4,
    },
    {
      type: "unload",
      item: { kind: "skill", id: sharedId },
      time: timestampAt(5),
      round: 4,
    },
    {
      type: "load",
      item: { kind: "skill", id: sharedId },
      cause: "automatic",
      time: timestampAt(6),
      round: 4,
    },
    {
      type: "load",
      item: { kind: "tool", id: sharedId },
      cause: "automatic",
      time: timestampAt(7),
      round: 4,
    },
    { type: "round-end", time: timestampAt(8), round: 4 },
    {
      type: "unload",
      item: { kind: "tool", id: sharedId },
      time: timestampAt(9),
      round: 5,
    },
    { type: "round-end", time: timestampAt(10), round: 5 },
  ];
}

function assertOnlyExpectedEventFields(events) {
  for (const event of events) {
    if (event.type === "round-end") {
      assert.deepEqual(Object.keys(event).sort(), ["round", "time", "type"]);
    } else if (event.type === "load") {
      assert.deepEqual(Object.keys(event).sort(), [
        "cause",
        "item",
        "round",
        "time",
        "type",
      ]);
      assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
    } else {
      assert.deepEqual(Object.keys(event).sort(), [
        "item",
        "round",
        "time",
        "type",
      ]);
      assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
    }
  }
}

test("reconciles opening state, carryover use, and use before removal across empty rounds and reload", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const sessionId = "synthetic-first-use-reloads";
  const timeline = expectedTimeline();
  let tick = 0;
  const now = () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++));

  const store = await openSessionEvents({ root, sessionId, files, now });
  const liveByRound = new Map();

  // Round 1: manual load of skill item, then round ends.
  await store.record({ type: "load", item: skillItem, cause: "user" });
  await store.record({ type: "round-end" });
  liveByRound.set(1, buildRoundSnapshot(store.list(), 1));

  // Round 2: empty.
  await store.record({ type: "round-end" });
  liveByRound.set(2, buildRoundSnapshot(store.list(), 2));

  // Round 3: empty.
  await store.record({ type: "round-end" });
  liveByRound.set(3, buildRoundSnapshot(store.list(), 3));

  // Round 4: first use, unload, automatic reload of same skill identity,
  // plus automatic load of tool namesake with a separate lifetime.
  await store.record({ type: "use", item: skillItem });
  await store.record({ type: "unload", item: skillItem });
  await store.record({ type: "load", item: skillItem, cause: "automatic" });
  await store.record({ type: "load", item: toolItem, cause: "automatic" });
  await store.record({ type: "round-end" });
  liveByRound.set(4, buildRoundSnapshot(store.list(), 4));

  // Round 5: tool namesake is removed without ever being used.
  await store.record({ type: "unload", item: toolItem });
  await store.record({ type: "round-end" });
  liveByRound.set(5, buildRoundSnapshot(store.list(), 5));

  // Verify the live event log matches the explicit timeline and holds no extra text.
  assert.deepEqual(store.list(), timeline);
  assertOnlyExpectedEventFields(store.list());

  // Reopen the log in a fresh store and reconstruct every completed round range.
  const reopened = await openSessionEvents({ root, sessionId, files, now });
  assert.deepEqual(reopened.list(), timeline);
  assert.deepEqual(await reopened.refresh(), timeline);
  assertOnlyExpectedEventFields(reopened.list());

  for (const round of [1, 2, 3, 4, 5]) {
    const live = liveByRound.get(round);
    const range = prefixThroughRound(reopened.list(), round);
    assert.deepEqual(range, live.events);
    assert.deepEqual(
      replayRoundOpeningState(range, round),
      live.openingState,
      `opening state mismatch for reopened range through round ${round}`,
    );
    assert.deepEqual(
      replayRoundOpeningState(reopened.list(), round),
      live.openingState,
      `opening state mismatch for full reopened log at round ${round}`,
    );
    assert.deepEqual(
      summarizeRoundUseCarryover(range),
      live.carryover,
      `carryover mismatch for round ${round}`,
    );
    assert.deepEqual(
      summarizeUseBeforeRemoval(range),
      live.useBeforeRemoval,
      `use-before-removal mismatch for round ${round}`,
    );
  }

  // Check opening state timeline across all five rounds explicitly.
  assert.deepEqual(liveByRound.get(1).openingState, {
    round: 1,
    completed: true,
    opening: [],
    added: [{ item: skillItem, eventPosition: 0, cause: "user" }],
    closing: [{ item: skillItem, eventPosition: 0, cause: "user" }],
  });
  assert.deepEqual(liveByRound.get(2).openingState, {
    round: 2,
    completed: true,
    opening: [{ item: skillItem, eventPosition: 0, cause: "user" }],
    added: [],
    closing: [{ item: skillItem, eventPosition: 0, cause: "user" }],
  });
  assert.deepEqual(liveByRound.get(3).openingState, {
    round: 3,
    completed: true,
    opening: [{ item: skillItem, eventPosition: 0, cause: "user" }],
    added: [],
    closing: [{ item: skillItem, eventPosition: 0, cause: "user" }],
  });
  assert.deepEqual(liveByRound.get(4).openingState, {
    round: 4,
    completed: true,
    opening: [{ item: skillItem, eventPosition: 0, cause: "user" }],
    added: [{ item: toolItem, eventPosition: 7, cause: "automatic" }],
    closing: [
      { item: skillItem, eventPosition: 6, cause: "automatic" },
      { item: toolItem, eventPosition: 7, cause: "automatic" },
    ],
  });
  assert.deepEqual(liveByRound.get(5).openingState, {
    round: 5,
    completed: true,
    opening: [
      { item: skillItem, eventPosition: 6, cause: "automatic" },
      { item: toolItem, eventPosition: 7, cause: "automatic" },
    ],
    added: [],
    closing: [{ item: skillItem, eventPosition: 6, cause: "automatic" }],
  });

  // Carryover use appears once in round 4 with the original user cause.
  assert.deepEqual(liveByRound.get(1).carryover, []);
  assert.deepEqual(liveByRound.get(2).carryover, []);
  assert.deepEqual(liveByRound.get(3).carryover, []);
  assert.deepEqual(liveByRound.get(4).carryover, [
    { item: skillItem, cause: "user", loadedRound: 1, usedRound: 4 },
  ]);
  assert.deepEqual(liveByRound.get(5).carryover, [
    { item: skillItem, cause: "user", loadedRound: 1, usedRound: 4 },
  ]);

  // Verify cause, first-use attribution, prior use, and removal at round 5.
  const finalUseBeforeRemoval = liveByRound.get(5).useBeforeRemoval;
  assert.deepEqual(finalUseBeforeRemoval, {
    completedRounds: 5,
    currentRound: 6,
    intervals: [
      {
        item: skillItem,
        qualifiedId: `skill:${sharedId}`,
        cause: "user",
        loadedRound: 1,
        loadedTime: timestampAt(0),
        firstUsedRound: 4,
        firstUsedTime: timestampAt(4),
        priorUseRound: null,
        useCount: 1,
        removedRound: 4,
        removedTime: timestampAt(5),
        repeatedLoads: 0,
        outcome: "used-before-removal",
      },
      {
        item: skillItem,
        qualifiedId: `skill:${sharedId}`,
        cause: "automatic",
        loadedRound: 4,
        loadedTime: timestampAt(6),
        firstUsedRound: null,
        firstUsedTime: null,
        priorUseRound: 4,
        useCount: 0,
        removedRound: null,
        removedTime: null,
        repeatedLoads: 0,
        outcome: "still-loaded-used",
      },
      {
        item: toolItem,
        qualifiedId: `tool:${sharedId}`,
        cause: "automatic",
        loadedRound: 4,
        loadedTime: timestampAt(7),
        firstUsedRound: null,
        firstUsedTime: null,
        priorUseRound: null,
        useCount: 0,
        removedRound: 5,
        removedTime: timestampAt(9),
        repeatedLoads: 0,
        outcome: "removed-before-first-use",
      },
    ],
    removedBeforeFirstUse: [
      {
        item: toolItem,
        qualifiedId: `tool:${sharedId}`,
        cause: "automatic",
        loadedRound: 4,
        loadedTime: timestampAt(7),
        firstUsedRound: null,
        firstUsedTime: null,
        priorUseRound: null,
        useCount: 0,
        removedRound: 5,
        removedTime: timestampAt(9),
        repeatedLoads: 0,
        outcome: "removed-before-first-use",
      },
    ],
    usedBeforeRemoval: [
      {
        item: skillItem,
        qualifiedId: `skill:${sharedId}`,
        cause: "user",
        loadedRound: 1,
        loadedTime: timestampAt(0),
        firstUsedRound: 4,
        firstUsedTime: timestampAt(4),
        priorUseRound: null,
        useCount: 1,
        removedRound: 4,
        removedTime: timestampAt(5),
        repeatedLoads: 0,
        outcome: "used-before-removal",
      },
    ],
    stillLoadedUnused: [],
    stillLoadedUsed: [
      {
        item: skillItem,
        qualifiedId: `skill:${sharedId}`,
        cause: "automatic",
        loadedRound: 4,
        loadedTime: timestampAt(6),
        firstUsedRound: null,
        firstUsedTime: null,
        priorUseRound: 4,
        useCount: 0,
        removedRound: null,
        removedTime: null,
        repeatedLoads: 0,
        outcome: "still-loaded-used",
      },
    ],
    totals: {
      intervals: 3,
      removedBeforeFirstUse: 1,
      usedBeforeRemoval: 1,
      stillLoadedUnused: 0,
      stillLoadedUsed: 1,
      excludedBeltIntervals: 0,
      byCause: {
        user: {
          removedBeforeFirstUse: 0,
          usedBeforeRemoval: 1,
          stillLoadedUnused: 0,
          stillLoadedUsed: 0,
        },
        automatic: {
          removedBeforeFirstUse: 1,
          usedBeforeRemoval: 0,
          stillLoadedUnused: 0,
          stillLoadedUsed: 1,
        },
      },
    },
  });

  // Duplicate use of the reloaded skill and use of the unloaded tool leave the log unchanged.
  assert.equal(await reopened.record({ type: "use", item: skillItem }), null);
  await assert.rejects(
    reopened.record({ type: "use", item: toolItem }),
    /Cannot use an item that is not loaded/,
  );
  assert.deepEqual(reopened.list(), timeline);
  assert.deepEqual(await reopened.refresh(), timeline);
  assert.deepEqual(
    summarizeRoundUseCarryover(reopened.list()),
    liveByRound.get(5).carryover,
  );
  assert.deepEqual(
    summarizeUseBeforeRemoval(reopened.list()),
    finalUseBeforeRemoval,
  );
});
