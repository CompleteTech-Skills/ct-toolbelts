import assert from "node:assert/strict";
import test from "node:test";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";

const SET_A = [
  { kind: "skill", id: "skill:alpha" },
  { kind: "tool", id: "tool:alpha" },
];
const SET_B = [
  { kind: "skill", id: "skill:beta" },
  { kind: "tool", id: "tool:beta" },
];

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createDeferredMemoryFile(initialContent) {
  let content = initialContent;
  let activeReads = 0;
  let maxConcurrentReads = 0;
  let totalReads = 0;
  let totalWrites = 0;
  let failNextWriteError = null;
  const pendingReads = [];

  const file = {
    async read() {
      totalReads++;
      activeReads++;
      if (activeReads > maxConcurrentReads) {
        maxConcurrentReads = activeReads;
      }
      const gate = createDeferred();
      pendingReads.push(gate);
      try {
        await gate.promise;
        return content;
      } finally {
        activeReads--;
      }
    },
    async replace(next) {
      totalWrites++;
      if (failNextWriteError !== null) {
        const error = failNextWriteError;
        failNextWriteError = null;
        throw error;
      }
      content = next;
    },
  };

  return {
    file,
    snapshot() {
      return content;
    },
    stats() {
      return {
        totalReads,
        totalWrites,
        maxConcurrentReads,
        pendingReadCount: pendingReads.length,
      };
    },
    failNextReplace(error) {
      failNextWriteError = error;
    },
    async waitForPendingReads(count) {
      while (pendingReads.length < count) {
        await new Promise((resolve) => setImmediate(resolve));
      }
    },
    releaseNextRead() {
      const gate = pendingReads.shift();
      assert.ok(gate, "expected a pending read to release");
      gate.resolve();
    },
    releaseAllReads() {
      while (pendingReads.length > 0) {
        pendingReads.shift().resolve();
      }
    },
  };
}

function eligibleEvents(items) {
  return [
    ...items.map((item) => ({ type: "load", item, cause: "user" })),
    { type: "round-end" },
    { type: "round-end" },
  ];
}

test("two handles sharing a lockless CacheFile produce one winning claim", async () => {
  const store = createDeferredMemoryFile(undefined);
  const handleA = openSaveMemory(store.file);
  const handleB = openSaveMemory(store.file);

  const claimA = handleA.claimAsk("/projects/shared", SET_A);
  const claimB = handleB.claimAsk("/projects/shared", SET_A);

  await store.waitForPendingReads(1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(store.stats().pendingReadCount, 1);

  store.releaseNextRead();
  await store.waitForPendingReads(1);
  store.releaseNextRead();

  const [resultA, resultB] = await Promise.all([claimA, claimB]);
  assert.deepEqual(resultA, { claimed: true });
  assert.deepEqual(resultB, { claimed: false, reason: "already-asked" });
  assert.equal(store.stats().maxConcurrentReads, 1);
  assert.equal(store.stats().totalWrites, 1);

  const check = await openSaveMemory({
    read: async () => store.snapshot(),
    replace: async () => {
      throw new Error("should not write");
    },
  }).shouldAsk({
    project: "/projects/shared",
    events: eligibleEvents(SET_A),
    beltItems: [],
  });
  assert.equal(check.reason, "already-asked");
});

test("distinct project updates across two handles are both retained", async () => {
  const store = createDeferredMemoryFile(undefined);
  const handleA = openSaveMemory(store.file);
  const handleB = openSaveMemory(store.file);

  const opA = handleA.markAsked("/projects/one", SET_A);
  const opB = handleB.claimAsk("/projects/two", SET_B);

  await store.waitForPendingReads(1);
  store.releaseNextRead();
  await store.waitForPendingReads(1);
  store.releaseNextRead();

  const [, claimB] = await Promise.all([opA, opB]);
  assert.deepEqual(claimB, { claimed: true });
  assert.equal(store.stats().maxConcurrentReads, 1);

  const reader = openSaveMemory({
    read: async () => store.snapshot(),
    replace: async () => {
      throw new Error("should not write");
    },
  });
  const decisionOne = await reader.shouldAsk({
    project: "/projects/one",
    events: eligibleEvents(SET_A),
    beltItems: [],
  });
  const decisionTwo = await reader.shouldAsk({
    project: "/projects/two",
    events: eligibleEvents(SET_B),
    beltItems: [],
  });
  assert.equal(decisionOne.reason, "already-asked");
  assert.equal(decisionTwo.reason, "already-asked");
});

test("concurrent opt-out and claim across two handles never lose opt-out", async (t) => {
  await t.test("optOut queued before claimAsk", async () => {
    const store = createDeferredMemoryFile(undefined);
    const handleA = openSaveMemory(store.file);
    const handleB = openSaveMemory(store.file);

    const optOutPromise = handleA.optOut("/projects/opt");
    const claimPromise = handleB.claimAsk("/projects/opt", SET_A);

    await store.waitForPendingReads(1);
    store.releaseNextRead();
    await store.waitForPendingReads(1);
    store.releaseNextRead();

    const [, claimResult] = await Promise.all([optOutPromise, claimPromise]);
    assert.deepEqual(claimResult, { claimed: false, reason: "opted-out" });

    const check = await openSaveMemory({
      read: async () => store.snapshot(),
      replace: async () => {
        throw new Error("should not write");
      },
    }).shouldAsk({
      project: "/projects/opt",
      events: eligibleEvents(SET_A),
      beltItems: [],
    });
    assert.equal(check.reason, "opted-out");
  });

  await t.test("claimAsk queued before optOut", async () => {
    const store = createDeferredMemoryFile(undefined);
    const handleA = openSaveMemory(store.file);
    const handleB = openSaveMemory(store.file);

    const claimPromise = handleA.claimAsk("/projects/opt-late", SET_A);
    const optOutPromise = handleB.optOut("/projects/opt-late");

    await store.waitForPendingReads(1);
    store.releaseNextRead();
    await store.waitForPendingReads(1);
    store.releaseNextRead();

    const [claimResult] = await Promise.all([claimPromise, optOutPromise]);
    assert.deepEqual(claimResult, { claimed: true });

    const check = await openSaveMemory({
      read: async () => store.snapshot(),
      replace: async () => {
        throw new Error("should not write");
      },
    }).shouldAsk({
      project: "/projects/opt-late",
      events: eligibleEvents(SET_A),
      beltItems: [],
    });
    assert.equal(check.reason, "opted-out");

    const parsed = JSON.parse(store.snapshot());
    const [entry] = Object.values(parsed.projects);
    assert.equal(entry.optedOut, true);
    assert.equal(entry.asked.length, 1);
  });
});

test("queued second handle recovers after a rejected write on the first handle", async () => {
  const store = createDeferredMemoryFile(undefined);
  const handleA = openSaveMemory(store.file);
  const handleB = openSaveMemory(store.file);

  store.failNextReplace(new Error("transient write failure"));

  const first = handleA.claimAsk("/projects/recover", SET_A);
  const second = handleB.claimAsk("/projects/recover", SET_A);

  await store.waitForPendingReads(1);
  store.releaseNextRead();
  await assert.rejects(first, /transient write failure/);

  await store.waitForPendingReads(1);
  store.releaseNextRead();
  const secondResult = await second;
  assert.deepEqual(secondResult, { claimed: true });
  assert.equal(store.stats().maxConcurrentReads, 1);

  const check = await openSaveMemory({
    read: async () => store.snapshot(),
    replace: async () => {
      throw new Error("should not write");
    },
  }).shouldAsk({
    project: "/projects/recover",
    events: eligibleEvents(SET_A),
    beltItems: [],
  });
  assert.equal(check.reason, "already-asked");
});

test("optional CacheFile.withLock is preserved across handles sharing one file", async () => {
  let content;
  let lockCalls = 0;
  let activeLocks = 0;
  let maxConcurrentLocks = 0;

  const file = {
    async withLock(operation) {
      lockCalls++;
      activeLocks++;
      if (activeLocks > maxConcurrentLocks) {
        maxConcurrentLocks = activeLocks;
      }
      try {
        return await operation();
      } finally {
        activeLocks--;
      }
    },
    async read() {
      await new Promise((resolve) => setImmediate(resolve));
      return content;
    },
    async replace(next) {
      content = next;
    },
  };

  const handleA = openSaveMemory(file);
  const handleB = openSaveMemory(file);

  const [resultA, resultB] = await Promise.all([
    handleA.claimAsk("/projects/locked", SET_A),
    handleB.claimAsk("/projects/locked", SET_A),
  ]);

  assert.equal(lockCalls, 2);
  assert.equal(maxConcurrentLocks, 1);
  assert.deepEqual([resultA.claimed, resultB.claimed].sort(), [false, true]);
});

test("unrelated CacheFile stores remain independent", async () => {
  const blockedStore = createDeferredMemoryFile(undefined);
  let otherContent;
  const otherFile = {
    async read() {
      return otherContent;
    },
    async replace(next) {
      otherContent = next;
    },
  };

  const blockedHandle = openSaveMemory(blockedStore.file);
  const otherHandle = openSaveMemory(otherFile);

  const blockedClaim = blockedHandle.claimAsk("/projects/slow", SET_A);
  await blockedStore.waitForPendingReads(1);

  const otherClaim = await otherHandle.claimAsk("/projects/fast", SET_B);
  assert.deepEqual(otherClaim, { claimed: true });
  assert.equal(blockedStore.stats().totalWrites, 0);

  blockedStore.releaseNextRead();
  assert.deepEqual(await blockedClaim, { claimed: true });
});
