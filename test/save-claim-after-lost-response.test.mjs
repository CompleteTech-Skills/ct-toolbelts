import assert from "node:assert/strict";
import test from "node:test";
import {
  openSaveMemory,
  setKey,
} from "../packages/core/src/save-question-timing.ts";

const PROJECT_ALPHA = "/projects/alpha";
const PROJECT_BETA = "/projects/beta";

const SKILL_ALPHA = { kind: "skill", id: "skill:alpha" };
const TOOL_LINKS = { kind: "tool", id: "tool:check_links" };
const TOOL_IMAGES = { kind: "tool", id: "tool:check_images" };

function createControlledCacheFile(options = {}) {
  let content = options.initial;
  let failureMode = "none";
  let lockChain = Promise.resolve();
  let reads = 0;
  let replaceAttempts = 0;
  let storedWrites = 0;
  let failedBeforePublish = 0;
  let failedAfterStore = 0;
  let locks = 0;

  function makeHandle() {
    return {
      async withLock(operation) {
        locks++;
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
        if (mode === "before-publish") {
          failureMode = "none";
          failedBeforePublish++;
          throw new Error("storage failed before publication");
        }
        content = text;
        storedWrites++;
        if (mode === "after-store") {
          failureMode = "none";
          failedAfterStore++;
          throw new Error("storage committed but acknowledgement was lost");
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
      return {
        reads,
        replaceAttempts,
        storedWrites,
        failedBeforePublish,
        failedAfterStore,
        locks,
      };
    },
  };
}

function makeCompletedSecondRound(items) {
  const events = items.map((item, index) => ({
    type: "load",
    item: { kind: item.kind, id: item.id },
    cause: "user",
    time: `2026-12-30T10:00:0${index}.000Z`,
    round: 1,
  }));
  events.push(
    {
      type: "round-end",
      time: "2026-12-30T10:01:00.000Z",
      round: 1,
    },
    {
      type: "round-end",
      time: "2026-12-30T10:02:00.000Z",
      round: 2,
    },
  );
  return events;
}

function sortedItems(items) {
  return [...items].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
    if (a.id !== b.id) return a.id < b.id ? -1 : 1;
    return 0;
  });
}

test("lost acknowledgement after storing bytes suppresses re-prompt on reopened handle", async () => {
  const store = createControlledCacheFile();
  const primarySet = [SKILL_ALPHA, TOOL_LINKS];
  const reorderedSet = [TOOL_LINKS, SKILL_ALPHA];
  const changedToolSet = [SKILL_ALPHA, TOOL_IMAGES];

  let successfulClaims = 0;

  // Handle 1: commit bytes, then lose the acknowledgement.
  const firstHandle = openSaveMemory(store.handle());
  store.failNext("after-store");
  await assert.rejects(
    () => firstHandle.claimAsk(PROJECT_ALPHA, primarySet),
    /storage committed but acknowledgement was lost/,
  );
  assert.equal(store.counts().failedAfterStore, 1);
  assert.equal(store.counts().storedWrites, 1);
  assert.ok(store.snapshot() !== undefined);

  // Handle 2: reopen and evaluate the same completed second round.
  const reopened = openSaveMemory(store.handle());

  const sameDecision = await reopened.shouldAsk({
    project: PROJECT_ALPHA,
    events: makeCompletedSecondRound(primarySet),
    beltItems: [],
  });
  assert.deepEqual(sameDecision, {
    ask: false,
    items: sortedItems(primarySet),
    reason: "already-asked",
  });

  const duplicateClaim = await reopened.claimAsk(PROJECT_ALPHA, primarySet);
  assert.deepEqual(duplicateClaim, {
    claimed: false,
    reason: "already-asked",
  });
  if (duplicateClaim.claimed) successfulClaims++;

  // Same set in a different order stays suppressed.
  const reorderedDecision = await reopened.shouldAsk({
    project: PROJECT_ALPHA,
    events: makeCompletedSecondRound(reorderedSet),
    beltItems: [],
  });
  assert.deepEqual(reorderedDecision, {
    ask: false,
    items: sortedItems(reorderedSet),
    reason: "already-asked",
  });

  const reorderedClaim = await reopened.claimAsk(PROJECT_ALPHA, reorderedSet);
  assert.deepEqual(reorderedClaim, {
    claimed: false,
    reason: "already-asked",
  });
  if (reorderedClaim.claimed) successfulClaims++;

  // A new set differing by one used tool remains eligible and claims once.
  const changedDecision = await reopened.shouldAsk({
    project: PROJECT_ALPHA,
    events: makeCompletedSecondRound(changedToolSet),
    beltItems: [],
  });
  assert.deepEqual(changedDecision, {
    ask: true,
    items: sortedItems(changedToolSet),
    reason: "ask",
  });

  const changedClaim = await reopened.claimAsk(PROJECT_ALPHA, changedToolSet);
  assert.deepEqual(changedClaim, { claimed: true });
  if (changedClaim.claimed) successfulClaims++;

  const changedRepeat = await reopened.shouldAsk({
    project: PROJECT_ALPHA,
    events: makeCompletedSecondRound(changedToolSet),
    beltItems: [],
  });
  assert.deepEqual(changedRepeat, {
    ask: false,
    items: sortedItems(changedToolSet),
    reason: "already-asked",
  });

  // Another project with its own opt-out is suppressed independently.
  await reopened.optOut(PROJECT_BETA);
  const thirdHandle = openSaveMemory(store.handle());

  const optedOutDecision = await thirdHandle.shouldAsk({
    project: PROJECT_BETA,
    events: makeCompletedSecondRound(primarySet),
    beltItems: [],
  });
  assert.deepEqual(optedOutDecision, {
    ask: false,
    items: sortedItems(primarySet),
    reason: "opted-out",
  });

  const optedOutClaim = await thirdHandle.claimAsk(PROJECT_BETA, primarySet);
  assert.deepEqual(optedOutClaim, {
    claimed: false,
    reason: "opted-out",
  });
  if (optedOutClaim.claimed) successfulClaims++;

  assert.equal(successfulClaims, 1);
  assert.equal(store.counts().storedWrites, 3);
  const persisted = JSON.parse(store.snapshot());
  const entries = Object.values(persisted.projects);
  assert.equal(entries.length, 2);
  const alphaEntry = entries.find((entry) => !entry.optedOut);
  const betaEntry = entries.find((entry) => entry.optedOut);
  assert.deepEqual(alphaEntry.asked, [
    setKey(primarySet),
    setKey(changedToolSet),
  ]);
  assert.deepEqual(betaEntry.asked, []);
});

test("failure before publication leaves reopened handle eligible to claim once", async () => {
  const store = createControlledCacheFile();
  const primarySet = [SKILL_ALPHA, TOOL_LINKS];
  const reorderedSet = [TOOL_LINKS, SKILL_ALPHA];
  const changedToolSet = [SKILL_ALPHA, TOOL_IMAGES];

  let successfulClaims = 0;

  // Handle 1: fail before any bytes are published.
  const firstHandle = openSaveMemory(store.handle());
  store.failNext("before-publish");
  await assert.rejects(
    () => firstHandle.claimAsk(PROJECT_ALPHA, primarySet),
    /storage failed before publication/,
  );
  assert.equal(store.counts().failedBeforePublish, 1);
  assert.equal(store.counts().storedWrites, 0);
  assert.equal(store.snapshot(), undefined);

  // Handle 2: reopened handle sees nothing persisted and allows one claim.
  const reopened = openSaveMemory(store.handle());

  const retryDecision = await reopened.shouldAsk({
    project: PROJECT_ALPHA,
    events: makeCompletedSecondRound(primarySet),
    beltItems: [],
  });
  assert.deepEqual(retryDecision, {
    ask: true,
    items: sortedItems(primarySet),
    reason: "ask",
  });

  const retryClaim = await reopened.claimAsk(PROJECT_ALPHA, primarySet);
  assert.deepEqual(retryClaim, { claimed: true });
  if (retryClaim.claimed) successfulClaims++;

  // Same set in another order is suppressed after the persisted claim.
  const reorderedDecision = await reopened.shouldAsk({
    project: PROJECT_ALPHA,
    events: makeCompletedSecondRound(reorderedSet),
    beltItems: [],
  });
  assert.deepEqual(reorderedDecision, {
    ask: false,
    items: sortedItems(reorderedSet),
    reason: "already-asked",
  });

  // A new set differing by one used tool is still eligible and claims once.
  const changedDecision = await reopened.shouldAsk({
    project: PROJECT_ALPHA,
    events: makeCompletedSecondRound(changedToolSet),
    beltItems: [],
  });
  assert.deepEqual(changedDecision, {
    ask: true,
    items: sortedItems(changedToolSet),
    reason: "ask",
  });

  const changedClaim = await reopened.claimAsk(PROJECT_ALPHA, changedToolSet);
  assert.deepEqual(changedClaim, { claimed: true });
  if (changedClaim.claimed) successfulClaims++;

  // Another project's opt-out suppresses only that project.
  await reopened.optOut(PROJECT_BETA);
  const thirdHandle = openSaveMemory(store.handle());

  const betaDecision = await thirdHandle.shouldAsk({
    project: PROJECT_BETA,
    events: makeCompletedSecondRound(changedToolSet),
    beltItems: [],
  });
  assert.deepEqual(betaDecision, {
    ask: false,
    items: sortedItems(changedToolSet),
    reason: "opted-out",
  });

  const betaClaim = await thirdHandle.claimAsk(PROJECT_BETA, changedToolSet);
  assert.deepEqual(betaClaim, { claimed: false, reason: "opted-out" });
  if (betaClaim.claimed) successfulClaims++;

  assert.equal(successfulClaims, 2);
  assert.equal(store.counts().storedWrites, 3);
  const persisted = JSON.parse(store.snapshot());
  const entries = Object.values(persisted.projects);
  assert.equal(entries.length, 2);
  const alphaEntry = entries.find((entry) => !entry.optedOut);
  const betaEntry = entries.find((entry) => entry.optedOut);
  assert.deepEqual(alphaEntry.asked, [
    setKey(primarySet),
    setKey(changedToolSet),
  ]);
  assert.deepEqual(betaEntry.asked, []);
});

test("lost acknowledgement after storing opt-out still suppresses that project on reopen", async () => {
  const store = createControlledCacheFile();
  const primarySet = [SKILL_ALPHA, TOOL_LINKS];

  const firstHandle = openSaveMemory(store.handle());
  store.failNext("after-store");
  await assert.rejects(
    () => firstHandle.optOut(PROJECT_BETA),
    /storage committed but acknowledgement was lost/,
  );
  assert.equal(store.counts().failedAfterStore, 1);
  assert.equal(store.counts().storedWrites, 1);

  const reopened = openSaveMemory(store.handle());

  const betaDecision = await reopened.shouldAsk({
    project: PROJECT_BETA,
    events: makeCompletedSecondRound(primarySet),
    beltItems: [],
  });
  assert.deepEqual(betaDecision, {
    ask: false,
    items: sortedItems(primarySet),
    reason: "opted-out",
  });

  const betaClaim = await reopened.claimAsk(PROJECT_BETA, primarySet);
  assert.deepEqual(betaClaim, { claimed: false, reason: "opted-out" });

  // The other project remains eligible.
  const alphaDecision = await reopened.shouldAsk({
    project: PROJECT_ALPHA,
    events: makeCompletedSecondRound(primarySet),
    beltItems: [],
  });
  assert.deepEqual(alphaDecision, {
    ask: true,
    items: sortedItems(primarySet),
    reason: "ask",
  });

  const alphaClaim = await reopened.claimAsk(PROJECT_ALPHA, primarySet);
  assert.deepEqual(alphaClaim, { claimed: true });
  assert.equal(store.counts().storedWrites, 2);
});
