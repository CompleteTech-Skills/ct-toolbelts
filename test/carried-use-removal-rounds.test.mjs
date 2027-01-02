import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import test from "node:test";
import { replayRoundOpeningState } from "../packages/core/src/event-round-opening-state.ts";
import { joinRoundUseAndRemoval } from "../packages/core/src/event-round-use-removal-join.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

function createMemoryEventFiles() {
  const contents = new Map();
  const directories = new Set();
  const locks = new Map();

  return {
    async mkdir(path) {
      directories.add(path);
    },
    async read(path) {
      return contents.has(path) ? contents.get(path) : null;
    },
    async append(path, text) {
      const previous = contents.get(path) ?? "";
      contents.set(path, previous + text);
    },
    async truncate(path, byteLength) {
      const previous = contents.get(path) ?? "";
      const sliced = Buffer.from(previous, "utf8")
        .subarray(0, byteLength)
        .toString("utf8");
      contents.set(path, sliced);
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
    getText(path) {
      return contents.get(path) ?? null;
    },
    fileCount() {
      return contents.size;
    },
  };
}

function createClock(startIso) {
  let step = 0;
  const baseMs = Date.parse(startIso);
  const timestamps = [];
  return {
    now() {
      const iso = new Date(baseMs + step * 1000).toISOString();
      step += 1;
      timestamps.push(iso);
      return new Date(iso);
    },
    at(index) {
      return timestamps[index];
    },
  };
}

function sessionFilePath(root, sessionId) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

function assertMetadataOnlyJsonl(raw) {
  assert.equal(typeof raw, "string");
  const lines = raw.trim().split(/\r?\n/);
  assert.ok(lines.length > 0);
  for (const line of lines) {
    const record = JSON.parse(line);
    const keys = Object.keys(record).sort();
    if (record.type === "round-end") {
      assert.deepEqual(keys, ["round", "time", "type"]);
    } else if (record.type === "load") {
      assert.deepEqual(keys, ["cause", "item", "round", "time", "type"]);
      assert.deepEqual(Object.keys(record.item).sort(), ["id", "kind"]);
    } else if (record.type === "use" || record.type === "unload") {
      assert.deepEqual(keys, ["item", "round", "time", "type"]);
      assert.deepEqual(Object.keys(record.item).sort(), ["id", "kind"]);
    } else {
      assert.fail(`Unexpected event type: ${String(record.type)}`);
    }
  }
  return lines.length;
}

test("carried uses, reloads, shared IDs, empty round, and unfinished round match handwritten timeline across store reopen", async () => {
  const root = resolve("synthetic-carried-use-removal-rounds");
  const sessionId = "carried-use-removal-timeline";
  const files = createMemoryEventFiles();
  const clock = createClock("2026-12-30T12:00:00.000Z");

  const skill = { kind: "skill", id: "shared-id" };
  const tool = { kind: "tool", id: "shared-id" };

  const store = await openSessionEvents({
    root,
    sessionId,
    files,
    now: clock.now,
  });

  // Round 1: load skill and tool sharing an id, use skill before round boundary
  const e0 = await store.record({ type: "load", item: skill, cause: "user" });
  const e1 = await store.record({ type: "load", item: tool, cause: "user" });
  const e2 = await store.record({ type: "use", item: skill });
  const e3 = await store.record({ type: "round-end" });

  // Round 2: empty completed round
  const e4 = await store.record({ type: "round-end" });

  // Round 3:
  // - unload carried skill (lifetime 1, used in round 1)
  // - automatic reload of skill (lifetime 2, unused) and unload in same round
  // - fresh user load of skill (lifetime 3) in same round
  // - duplicate use on skill returns null and records no event
  // - use tool (sharing skill's id) for the first time while carried from round 1, then unload
  const e5 = await store.record({ type: "unload", item: skill });
  const e6 = await store.record({
    type: "load",
    item: skill,
    cause: "automatic",
  });
  const e7 = await store.record({ type: "unload", item: skill });
  const e8 = await store.record({ type: "load", item: skill, cause: "user" });
  const duplicateUse = await store.record({ type: "use", item: skill });
  assert.equal(duplicateUse, null);
  const e9 = await store.record({ type: "use", item: tool });
  const e10 = await store.record({ type: "unload", item: tool });
  const e11 = await store.record({ type: "round-end" });

  // Round 4 (unfinished):
  // - unload carried skill (lifetime 3, never used in lifetime 3)
  // - automatic reload of tool left active in unfinished round
  const e12 = await store.record({ type: "unload", item: skill });
  const e13 = await store.record({
    type: "load",
    item: tool,
    cause: "automatic",
  });

  const beforeEvents = store.list();
  const beforeJoin = joinRoundUseAndRemoval(beforeEvents);
  const beforeStates = [1, 2, 3, 4].map((round) =>
    replayRoundOpeningState(beforeEvents, round),
  );

  // Reopen the session event store from the same in-memory adapter
  const reopened = await openSessionEvents({
    root,
    sessionId,
    files,
    now: clock.now,
  });
  const events = reopened.list();
  const report = joinRoundUseAndRemoval(events);
  const states = [1, 2, 3, 4].map((round) =>
    replayRoundOpeningState(events, round),
  );

  assert.deepEqual(events, beforeEvents);
  assert.deepEqual(report, beforeJoin);
  assert.deepEqual(states, beforeStates);
  assert.equal(events.length, 14);

  // Verify persisted JSONL contains only allowed metadata fields
  const raw = files.getText(sessionFilePath(root, sessionId));
  assert.equal(assertMetadataOnlyJsonl(raw), 14);
  assert.equal(files.fileCount(), 1);

  // Verify successive round boundaries agree between replayRoundOpeningState calls
  assert.deepEqual(states[0].closing, states[1].opening);
  assert.deepEqual(states[1].closing, states[2].opening);
  assert.deepEqual(states[2].closing, states[3].opening);

  // Verify exact opening/added/closing state at each round
  assert.deepEqual(states[0], {
    round: 1,
    completed: true,
    opening: [],
    added: [
      { item: skill, eventPosition: 0, cause: "user" },
      { item: tool, eventPosition: 1, cause: "user" },
    ],
    closing: [
      { item: skill, eventPosition: 0, cause: "user" },
      { item: tool, eventPosition: 1, cause: "user" },
    ],
  });
  assert.deepEqual(states[1], {
    round: 2,
    completed: true,
    opening: [
      { item: skill, eventPosition: 0, cause: "user" },
      { item: tool, eventPosition: 1, cause: "user" },
    ],
    added: [],
    closing: [
      { item: skill, eventPosition: 0, cause: "user" },
      { item: tool, eventPosition: 1, cause: "user" },
    ],
  });
  assert.deepEqual(states[2], {
    round: 3,
    completed: true,
    opening: [
      { item: skill, eventPosition: 0, cause: "user" },
      { item: tool, eventPosition: 1, cause: "user" },
    ],
    added: [],
    closing: [{ item: skill, eventPosition: 8, cause: "user" }],
  });
  assert.deepEqual(states[3], {
    round: 4,
    completed: false,
    opening: [{ item: skill, eventPosition: 8, cause: "user" }],
    added: [{ item: tool, eventPosition: 13, cause: "automatic" }],
    closing: [{ item: tool, eventPosition: 13, cause: "automatic" }],
  });

  // Verify top-level round summary
  assert.equal(report.completedRounds, 3);
  assert.equal(report.currentRound, 4);
  assert.equal(report.rounds.length, 3);
  assert.ok(report.unfinished !== null);

  // Round 1: no removals
  assert.deepEqual(report.rounds[0], {
    round: 1,
    completed: true,
    removals: [],
    usedInInterval: [],
    unusedInInterval: [],
    priorLifetimeUseOnly: [],
    beltRemovals: [],
    counts: {
      removedItems: 0,
      usedInInterval: 0,
      unusedInInterval: 0,
      priorLifetimeUseOnly: 0,
      neverUsedInSession: 0,
      userLoaded: 0,
      automaticLoaded: 0,
      removedBelts: 0,
    },
  });

  // Round 2: empty completed round
  assert.deepEqual(report.rounds[1], {
    round: 2,
    completed: true,
    removals: [],
    usedInInterval: [],
    unusedInInterval: [],
    priorLifetimeUseOnly: [],
    beltRemovals: [],
    counts: {
      removedItems: 0,
      usedInInterval: 0,
      unusedInInterval: 0,
      priorLifetimeUseOnly: 0,
      neverUsedInSession: 0,
      userLoaded: 0,
      automaticLoaded: 0,
      removedBelts: 0,
    },
  });

  // Round 3: exact handwritten timeline for every removal
  const expectedRound3Removals = [
    {
      item: skill,
      qualifiedId: "skill:shared-id",
      lifetime: 1,
      cause: "user",
      loadedRound: 1,
      loadedTime: e0.time,
      removedRound: 3,
      removedTime: e5.time,
      loadedAndRemovedInSameRound: false,
      carriedFromPreviousRound: true,
      repeatedLoadCount: 0,
      usedInInterval: true,
      firstUseInIntervalRound: 1,
      firstUseInIntervalTime: e2.time,
      useCountInInterval: 1,
      priorLifetimeUseRound: null,
      priorLifetimeUseOnly: false,
      usedInSession: true,
    },
    {
      item: skill,
      qualifiedId: "skill:shared-id",
      lifetime: 2,
      cause: "automatic",
      loadedRound: 3,
      loadedTime: e6.time,
      removedRound: 3,
      removedTime: e7.time,
      loadedAndRemovedInSameRound: true,
      carriedFromPreviousRound: false,
      repeatedLoadCount: 0,
      usedInInterval: false,
      firstUseInIntervalRound: null,
      firstUseInIntervalTime: null,
      useCountInInterval: 0,
      priorLifetimeUseRound: 1,
      priorLifetimeUseOnly: true,
      usedInSession: true,
    },
    {
      item: tool,
      qualifiedId: "tool:shared-id",
      lifetime: 1,
      cause: "user",
      loadedRound: 1,
      loadedTime: e1.time,
      removedRound: 3,
      removedTime: e10.time,
      loadedAndRemovedInSameRound: false,
      carriedFromPreviousRound: true,
      repeatedLoadCount: 0,
      usedInInterval: true,
      firstUseInIntervalRound: 3,
      firstUseInIntervalTime: e9.time,
      useCountInInterval: 1,
      priorLifetimeUseRound: null,
      priorLifetimeUseOnly: false,
      usedInSession: true,
    },
  ];
  assert.deepEqual(report.rounds[2].removals, expectedRound3Removals);
  assert.deepEqual(report.rounds[2].usedInInterval, [
    expectedRound3Removals[0],
    expectedRound3Removals[2],
  ]);
  assert.deepEqual(report.rounds[2].unusedInInterval, [
    expectedRound3Removals[1],
  ]);
  assert.deepEqual(report.rounds[2].priorLifetimeUseOnly, [
    expectedRound3Removals[1],
  ]);
  assert.deepEqual(report.rounds[2].beltRemovals, []);
  assert.deepEqual(report.rounds[2].counts, {
    removedItems: 3,
    usedInInterval: 2,
    unusedInInterval: 1,
    priorLifetimeUseOnly: 1,
    neverUsedInSession: 0,
    userLoaded: 2,
    automaticLoaded: 1,
    removedBelts: 0,
  });

  // Confirm carried status in joinRoundUseAndRemoval agrees with round 3 opening state
  const round3OpeningKeys = new Set(
    states[2].opening.map((entry) => `${entry.item.kind}:${entry.item.id}`),
  );
  for (const removal of report.rounds[2].removals) {
    if (removal.carriedFromPreviousRound) {
      assert.equal(round3OpeningKeys.has(removal.qualifiedId), true);
    } else {
      assert.equal(removal.loadedRound, 3);
      assert.equal(removal.loadedAndRemovedInSameRound, true);
    }
  }

  // Round 4 (unfinished): carried skill lifetime 3 removed without reuse in its interval
  const expectedRound4Removals = [
    {
      item: skill,
      qualifiedId: "skill:shared-id",
      lifetime: 3,
      cause: "user",
      loadedRound: 3,
      loadedTime: e8.time,
      removedRound: 4,
      removedTime: e12.time,
      loadedAndRemovedInSameRound: false,
      carriedFromPreviousRound: true,
      repeatedLoadCount: 0,
      usedInInterval: false,
      firstUseInIntervalRound: null,
      firstUseInIntervalTime: null,
      useCountInInterval: 0,
      priorLifetimeUseRound: 1,
      priorLifetimeUseOnly: true,
      usedInSession: true,
    },
  ];
  assert.deepEqual(report.unfinished, {
    round: 4,
    completed: false,
    removals: expectedRound4Removals,
    usedInInterval: [],
    unusedInInterval: expectedRound4Removals,
    priorLifetimeUseOnly: expectedRound4Removals,
    beltRemovals: [],
    counts: {
      removedItems: 1,
      usedInInterval: 0,
      unusedInInterval: 1,
      priorLifetimeUseOnly: 1,
      neverUsedInSession: 0,
      userLoaded: 1,
      automaticLoaded: 0,
      removedBelts: 0,
    },
  });

  const round4OpeningKeys = new Set(
    states[3].opening.map((entry) => `${entry.item.kind}:${entry.item.id}`),
  );
  assert.equal(round4OpeningKeys.has("skill:shared-id"), true);
  assert.equal(report.unfinished.removals[0].carriedFromPreviousRound, true);

  // Totals across completed rounds and unfinished round
  assert.deepEqual(report.totals, {
    removedItems: 4,
    usedInInterval: 2,
    unusedInInterval: 2,
    priorLifetimeUseOnly: 2,
    neverUsedInSession: 0,
    userLoaded: 3,
    automaticLoaded: 1,
    removedBelts: 0,
  });

  // Verify all referenced timestamps came strictly from recorded events
  assert.equal(e3.round, 1);
  assert.equal(e4.round, 2);
  assert.equal(e11.round, 3);
  assert.equal(e13.round, 4);
});

test("never-used tool sharing a used skill id stays isolated across round boundaries", async () => {
  const root = resolve("synthetic-shared-id-isolation");
  const sessionId = "shared-id-never-used-tool";
  const files = createMemoryEventFiles();
  const clock = createClock("2026-12-30T13:00:00.000Z");

  const skill = { kind: "skill", id: "same-name" };
  const tool = { kind: "tool", id: "same-name" };

  const store = await openSessionEvents({
    root,
    sessionId,
    files,
    now: clock.now,
  });

  const loadSkill = await store.record({
    type: "load",
    item: skill,
    cause: "user",
  });
  const loadTool = await store.record({
    type: "load",
    item: tool,
    cause: "automatic",
  });
  const useSkill = await store.record({ type: "use", item: skill });
  await store.record({ type: "round-end" });

  // Round 2: empty completed round
  await store.record({ type: "round-end" });

  // Round 3 (unfinished): unload both items carried from round 1
  const unloadTool = await store.record({ type: "unload", item: tool });
  const unloadSkill = await store.record({ type: "unload", item: skill });

  const reopened = await openSessionEvents({
    root,
    sessionId,
    files,
    now: clock.now,
  });
  const events = reopened.list();
  assert.equal(
    assertMetadataOnlyJsonl(files.getText(sessionFilePath(root, sessionId))),
    7,
  );

  const r1 = replayRoundOpeningState(events, 1);
  const r2 = replayRoundOpeningState(events, 2);
  const r3 = replayRoundOpeningState(events, 3);
  assert.deepEqual(r1.closing, r2.opening);
  assert.deepEqual(r2.closing, r3.opening);
  assert.equal(r2.completed, true);
  assert.deepEqual(r2.added, []);
  assert.equal(r3.completed, false);

  const report = joinRoundUseAndRemoval(events);
  assert.equal(report.completedRounds, 2);
  assert.equal(report.currentRound, 3);
  assert.deepEqual(report.unfinished.removals, [
    {
      item: tool,
      qualifiedId: "tool:same-name",
      lifetime: 1,
      cause: "automatic",
      loadedRound: 1,
      loadedTime: loadTool.time,
      removedRound: 3,
      removedTime: unloadTool.time,
      loadedAndRemovedInSameRound: false,
      carriedFromPreviousRound: true,
      repeatedLoadCount: 0,
      usedInInterval: false,
      firstUseInIntervalRound: null,
      firstUseInIntervalTime: null,
      useCountInInterval: 0,
      priorLifetimeUseRound: null,
      priorLifetimeUseOnly: false,
      usedInSession: false,
    },
    {
      item: skill,
      qualifiedId: "skill:same-name",
      lifetime: 1,
      cause: "user",
      loadedRound: 1,
      loadedTime: loadSkill.time,
      removedRound: 3,
      removedTime: unloadSkill.time,
      loadedAndRemovedInSameRound: false,
      carriedFromPreviousRound: true,
      repeatedLoadCount: 0,
      usedInInterval: true,
      firstUseInIntervalRound: 1,
      firstUseInIntervalTime: useSkill.time,
      useCountInInterval: 1,
      priorLifetimeUseRound: null,
      priorLifetimeUseOnly: false,
      usedInSession: true,
    },
  ]);
  assert.deepEqual(report.totals, {
    removedItems: 2,
    usedInInterval: 1,
    unusedInInterval: 1,
    priorLifetimeUseOnly: 0,
    neverUsedInSession: 1,
    userLoaded: 1,
    automaticLoaded: 1,
    removedBelts: 0,
  });
});
