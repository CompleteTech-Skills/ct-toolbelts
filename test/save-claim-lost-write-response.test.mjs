import assert from "node:assert/strict";
import test from "node:test";
import {
  openSaveMemory,
  setKey,
} from "../packages/core/src/save-question-timing.ts";

const PROJECT_ONE = "/projects/one";
const PROJECT_TWO = "/projects/two";

const SKILL_A = { kind: "skill", id: "skill:alpha" };
const TOOL_B = { kind: "tool", id: "tool:beta" };
const SKILL_C = { kind: "skill", id: "skill:gamma" };
const TOOL_D = { kind: "tool", id: "tool:delta" };

function createMemoryCacheFile() {
  let content;
  let failureMode = "none";
  let lockChain = Promise.resolve();
  let reads = 0;
  let replaceAttempts = 0;
  let committedWrites = 0;

  function makeHandle() {
    return {
      async withLock(operation) {
        const previous = lockChain;
        let release;
        lockChain = new Promise((resolve) => {
          release = resolve;
        });
        await previous;
        try {
          return await operation();
        } finally {
          release();
        }
      },
      async read() {
        reads++;
        return content;
      },
      async replace(text) {
        replaceAttempts++;
        const mode = failureMode;
        failureMode = "none";
        if (mode === "before-replace") {
          throw new Error("replacement failed before commit");
        }
        content = text;
        committedWrites++;
        if (mode === "after-commit") {
          throw new Error("replacement committed but completion was lost");
        }
      },
    };
  }

  return {
    handle: makeHandle,
    failNext(mode) {
      failureMode = mode;
    },
    snapshot() {
      return content;
    },
    counts() {
      return { reads, replaceAttempts, committedWrites };
    },
  };
}

function twoCompletedRounds(items) {
  const events = items.map((item, index) => ({
    type: "load",
    item: { kind: item.kind, id: item.id },
    cause: "user",
    time: `2026-12-30T12:00:0${index}.000Z`,
    round: 1,
  }));
  events.push(
    {
      type: "round-end",
      time: "2026-12-30T12:01:00.000Z",
      round: 1,
    },
    {
      type: "round-end",
      time: "2026-12-30T12:02:00.000Z",
      round: 2,
    },
  );
  return events;
}

function sortItems(items) {
  return [...items].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
    if (a.id !== b.id) return a.id < b.id ? -1 : 1;
    return 0;
  });
}

test("lost completion after claimAsk commit suppresses duplicate and keeps other project eligible", async () => {
  const store = createMemoryCacheFile();
  const initialSet = [SKILL_A, TOOL_B];
  const reorderedSet = [TOOL_B, SKILL_A];
  const otherProjectSet = [SKILL_C, TOOL_D];

  const firstHandle = openSaveMemory(store.handle());
  store.failNext("after-commit");
  await assert.rejects(
    () => firstHandle.claimAsk(PROJECT_ONE, initialSet),
    /replacement committed but completion was lost/,
  );

  assert.equal(store.counts().replaceAttempts, 1);
  assert.equal(store.counts().committedWrites, 1);
  const committedSnapshot = store.snapshot();
  assert.ok(committedSnapshot !== undefined);
  const committedState = JSON.parse(committedSnapshot);
  assert.equal(committedState.format, 1);
  assert.deepEqual(Object.keys(committedState).sort(), ["format", "projects"]);

  // Second handle retries claimAsk with the same eligible set in another order.
  const secondHandle = openSaveMemory(store.handle());
  const retryResult = await secondHandle.claimAsk(PROJECT_ONE, reorderedSet);
  assert.deepEqual(retryResult, { claimed: false, reason: "already-asked" });
  assert.equal(store.counts().committedWrites, 1);

  // Reopen and inspect shouldAsk after two completed rounds.
  const reopened = openSaveMemory(store.handle());
  const duplicateDecision = await reopened.shouldAsk({
    project: PROJECT_ONE,
    events: twoCompletedRounds(reorderedSet),
    beltItems: [],
  });
  assert.deepEqual(duplicateDecision, {
    ask: false,
    items: sortItems(reorderedSet),
    reason: "already-asked",
  });

  // A distinct set in another project remains eligible.
  const otherDecision = await reopened.shouldAsk({
    project: PROJECT_TWO,
    events: twoCompletedRounds(otherProjectSet),
    beltItems: [],
  });
  assert.deepEqual(otherDecision, {
    ask: true,
    items: sortItems(otherProjectSet),
    reason: "ask",
  });

  const otherClaim = await reopened.claimAsk(PROJECT_TWO, otherProjectSet);
  assert.deepEqual(otherClaim, { claimed: true });
  assert.equal(store.counts().committedWrites, 2);

  const finalState = JSON.parse(store.snapshot());
  assert.equal(finalState.format, 1);
  const entries = Object.values(finalState.projects);
  assert.equal(entries.length, 2);
  assert.deepEqual(
    entries.map((entry) => entry.asked).sort(),
    [[setKey(initialSet)], [setKey(otherProjectSet)]].sort(),
  );
  assert.ok(entries.every((entry) => entry.optedOut === false));
});

test("committed opt-out survives lost completion signal on retry and reopen", async () => {
  const store = createMemoryCacheFile();
  const eligibleSet = [SKILL_A, TOOL_B];

  const firstHandle = openSaveMemory(store.handle());
  store.failNext("after-commit");
  await assert.rejects(
    () => firstHandle.optOut(PROJECT_ONE),
    /replacement committed but completion was lost/,
  );
  assert.equal(store.counts().replaceAttempts, 1);
  assert.equal(store.counts().committedWrites, 1);

  const secondHandle = openSaveMemory(store.handle());
  const blockedClaim = await secondHandle.claimAsk(PROJECT_ONE, eligibleSet);
  assert.deepEqual(blockedClaim, { claimed: false, reason: "opted-out" });
  assert.equal(store.counts().committedWrites, 1);

  const reopened = openSaveMemory(store.handle());
  const blockedDecision = await reopened.shouldAsk({
    project: PROJECT_ONE,
    events: twoCompletedRounds(eligibleSet),
    beltItems: [],
  });
  assert.deepEqual(blockedDecision, {
    ask: false,
    items: sortItems(eligibleSet),
    reason: "opted-out",
  });

  const otherDecision = await reopened.shouldAsk({
    project: PROJECT_TWO,
    events: twoCompletedRounds(eligibleSet),
    beltItems: [],
  });
  assert.deepEqual(otherDecision, {
    ask: true,
    items: sortItems(eligibleSet),
    reason: "ask",
  });
  assert.equal(store.counts().committedWrites, 1);
});

test("failure before replacement leaves retry possible as control", async () => {
  const store = createMemoryCacheFile();
  const initialSet = [SKILL_A, TOOL_B];
  const reorderedSet = [TOOL_B, SKILL_A];

  const firstHandle = openSaveMemory(store.handle());
  store.failNext("before-replace");
  await assert.rejects(
    () => firstHandle.claimAsk(PROJECT_ONE, initialSet),
    /replacement failed before commit/,
  );
  assert.equal(store.counts().replaceAttempts, 1);
  assert.equal(store.counts().committedWrites, 0);
  assert.equal(store.snapshot(), undefined);

  // Second handle retries with the same set in another order and succeeds once.
  const secondHandle = openSaveMemory(store.handle());
  const retryClaim = await secondHandle.claimAsk(PROJECT_ONE, reorderedSet);
  assert.deepEqual(retryClaim, { claimed: true });
  assert.equal(store.counts().committedWrites, 1);

  const reopened = openSaveMemory(store.handle());
  const afterClaimDecision = await reopened.shouldAsk({
    project: PROJECT_ONE,
    events: twoCompletedRounds(initialSet),
    beltItems: [],
  });
  assert.deepEqual(afterClaimDecision, {
    ask: false,
    items: sortItems(initialSet),
    reason: "already-asked",
  });
});
