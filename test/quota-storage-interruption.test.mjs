import test from "node:test";
import assert from "node:assert/strict";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const UTC_DAY = "2026-12-30";
const START_TIME = Date.UTC(2026, 11, 30, 12, 0, 0);
const NEXT_UTC_MIDNIGHT = Date.UTC(2026, 11, 31, 0, 0, 0);

function createClock(startMs) {
  let current = startMs;
  return {
    now: () => current,
    advance(ms) {
      current += ms;
      return current;
    },
  };
}

function countKey(source, utcDay) {
  return JSON.stringify([source, utcDay]);
}

function createInjectableStore() {
  let committedBytes;
  let replaceHandler = async () => undefined;
  let lock = Promise.resolve();
  let writeAttempts = 0;

  return {
    getBytes() {
      return committedBytes;
    },
    getWriteAttempts() {
      return writeAttempts;
    },
    setReplaceHandler(handler) {
      replaceHandler = handler;
    },
    createFile() {
      return {
        withLock(operation) {
          const ready = lock;
          const result = ready.then(operation);
          lock = result.then(
            () => undefined,
            () => undefined,
          );
          return result;
        },
        async read() {
          return committedBytes;
        },
        async replace(text) {
          writeAttempts++;
          await replaceHandler(text, writeAttempts);
          committedBytes = text;
        },
      };
    },
  };
}

function createReopenedFile(bytes) {
  let committedBytes = bytes;
  let lock = Promise.resolve();
  return {
    withLock(operation) {
      const ready = lock;
      const result = ready.then(operation);
      lock = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    },
    async read() {
      return committedBytes;
    },
    async replace(text) {
      committedBytes = text;
    },
  };
}

function createCountingSource(source, prefix) {
  let calls = 0;
  return {
    getCalls: () => calls,
    ask: async () => {
      calls++;
      return { ok: true, results: [`${prefix}-${calls}`] };
    },
    source,
  };
}

test("rejecting the reservation write leaves quota unconsumed and preserves the unrelated cache across reopen", async () => {
  const clock = createClock(START_TIME);
  const store = createInjectableStore();
  const cache = createSearchCache({
    file: store.createFile(),
    now: () => clock.now(),
  });

  const unrelatedPolicy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 2 };
  const targetPolicy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 2 };

  const unrelated = createCountingSource("unrelated-source", "unrelated");
  const target = createCountingSource("target-source", "target");

  const unrelatedSeedTime = clock.now();
  const unrelatedSeed = await cache.search(
    unrelated.source,
    { text: "saved-unrelated" },
    unrelatedPolicy,
    unrelated.ask,
  );
  assert.equal(unrelatedSeed.ok, true);
  assert.deepEqual(unrelatedSeed.results, ["unrelated-1"]);
  assert.equal(unrelated.getCalls(), 1);

  clock.advance(1_000);
  const targetSeed = await cache.search(
    target.source,
    { text: "first-target" },
    targetPolicy,
    target.ask,
  );
  assert.equal(targetSeed.ok, true);
  assert.deepEqual(targetSeed.results, ["target-1"]);
  assert.equal(target.getCalls(), 1);

  const bytesBeforeFailure = store.getBytes();
  const writesBeforeFailure = store.getWriteAttempts();
  assert.ok(bytesBeforeFailure);
  assert.deepEqual(JSON.parse(bytesBeforeFailure).counts, {
    [countKey(unrelated.source, UTC_DAY)]: 1,
    [countKey(target.source, UTC_DAY)]: 1,
  });

  // Fail the reservation write before the target source is called.
  store.setReplaceHandler(async () => {
    throw new Error("reservation write failed");
  });

  clock.advance(1_000);
  await assert.rejects(
    cache.search(
      target.source,
      { text: "blocked-reservation" },
      targetPolicy,
      target.ask,
    ),
    /reservation write failed/,
  );

  assert.equal(store.getWriteAttempts(), writesBeforeFailure + 1);
  assert.equal(target.getCalls(), 1);
  assert.equal(store.getBytes(), bytesBeforeFailure);

  // Reopen over the last successfully stored bytes.
  const reopened = createSearchCache({
    file: createReopenedFile(store.getBytes()),
    now: () => clock.now(),
  });

  const unrelatedHit = await reopened.search(
    unrelated.source,
    { text: "saved-unrelated" },
    unrelatedPolicy,
    unrelated.ask,
  );
  assert.equal(unrelatedHit.ok, true);
  assert.equal(unrelatedHit.fromCache, true);
  assert.equal(unrelatedHit.fetchedAt, unrelatedSeedTime);
  assert.deepEqual(unrelatedHit.results, ["unrelated-1"]);
  assert.equal(unrelated.getCalls(), 1);

  // The failed reservation did not consume the remaining slot, and the prior call stayed charged.
  clock.advance(1_000);
  const secondTarget = await reopened.search(
    target.source,
    { text: "blocked-reservation" },
    targetPolicy,
    target.ask,
  );
  assert.equal(secondTarget.ok, true);
  assert.equal(secondTarget.fromCache, undefined);
  assert.deepEqual(secondTarget.results, ["target-2"]);
  assert.equal(target.getCalls(), 2);

  clock.advance(1_000);
  const exhausted = await reopened.search(
    target.source,
    { text: "third-target" },
    targetPolicy,
    target.ask,
  );
  assert.equal(exhausted.ok, false);
  assert.equal(exhausted.kind, "limit-reached");
  assert.equal(exhausted.retryAt, NEXT_UTC_MIDNIGHT);
  assert.equal(target.getCalls(), 2);
});

test("rejecting publication after a successful response keeps the request charged and prevents a cache hit across reopen", async () => {
  const clock = createClock(START_TIME);
  const store = createInjectableStore();
  const cache = createSearchCache({
    file: store.createFile(),
    now: () => clock.now(),
  });

  const unrelatedPolicy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 2 };
  const targetPolicy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 1 };

  const unrelated = createCountingSource("unrelated-source", "unrelated");
  const target = createCountingSource("target-source", "unsaved-answer");

  const unrelatedSeedTime = clock.now();
  const unrelatedSeed = await cache.search(
    unrelated.source,
    { text: "saved-unrelated" },
    unrelatedPolicy,
    unrelated.ask,
  );
  assert.equal(unrelatedSeed.ok, true);
  assert.deepEqual(unrelatedSeed.results, ["unrelated-1"]);
  assert.equal(unrelated.getCalls(), 1);

  const writesBeforeTarget = store.getWriteAttempts();
  // Allow the reservation write, then reject the publication write after ask succeeds.
  store.setReplaceHandler(async (_text, attempt) => {
    if (attempt === writesBeforeTarget + 2) {
      throw new Error("publication write failed");
    }
  });

  const fetchTime = clock.advance(1_000);
  const liveAnswer = await cache.search(
    target.source,
    { text: "published-target" },
    targetPolicy,
    target.ask,
  );
  assert.equal(liveAnswer.ok, true);
  assert.equal(liveAnswer.fromCache, undefined);
  assert.equal(liveAnswer.fetchedAt, fetchTime);
  assert.deepEqual(liveAnswer.results, ["unsaved-answer-1"]);
  assert.equal(target.getCalls(), 1);
  assert.equal(store.getWriteAttempts(), writesBeforeTarget + 2);

  const lastStoredBytes = store.getBytes();
  assert.ok(lastStoredBytes);
  assert.equal(lastStoredBytes.includes("unsaved-answer-1"), false);
  assert.equal(lastStoredBytes.includes("unrelated-1"), true);
  assert.deepEqual(JSON.parse(lastStoredBytes).counts, {
    [countKey(unrelated.source, UTC_DAY)]: 1,
    [countKey(target.source, UTC_DAY)]: 1,
  });

  // Reopen over the last successfully stored bytes.
  const reopened = createSearchCache({
    file: createReopenedFile(lastStoredBytes),
    now: () => clock.now(),
  });

  const unrelatedHit = await reopened.search(
    unrelated.source,
    { text: "saved-unrelated" },
    unrelatedPolicy,
    unrelated.ask,
  );
  assert.equal(unrelatedHit.ok, true);
  assert.equal(unrelatedHit.fromCache, true);
  assert.equal(unrelatedHit.fetchedAt, unrelatedSeedTime);
  assert.deepEqual(unrelatedHit.results, ["unrelated-1"]);
  assert.equal(unrelated.getCalls(), 1);

  // The sent request remains charged and the unsaved answer cannot be served from cache.
  clock.advance(1_000);
  const repeated = await reopened.search(
    target.source,
    { text: "published-target" },
    targetPolicy,
    target.ask,
  );
  assert.equal(repeated.ok, false);
  assert.equal(repeated.kind, "limit-reached");
  assert.equal(repeated.retryAt, NEXT_UTC_MIDNIGHT);
  assert.equal(target.getCalls(), 1);
});

test("retrying after a publication failure with remaining quota calls the source instead of hitting cache", async () => {
  const clock = createClock(START_TIME);
  const store = createInjectableStore();
  const cache = createSearchCache({
    file: store.createFile(),
    now: () => clock.now(),
  });

  const unrelatedPolicy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 2 };
  const targetPolicy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 2 };

  const unrelated = createCountingSource("unrelated-source", "unrelated");
  const target = createCountingSource("target-source", "target-answer");

  const unrelatedSeedTime = clock.now();
  await cache.search(
    unrelated.source,
    { text: "saved-unrelated" },
    unrelatedPolicy,
    unrelated.ask,
  );
  assert.equal(unrelated.getCalls(), 1);

  const writesBeforeTarget = store.getWriteAttempts();
  store.setReplaceHandler(async (_text, attempt) => {
    if (attempt === writesBeforeTarget + 2) {
      throw new Error("publication write failed");
    }
  });

  clock.advance(1_000);
  const firstAnswer = await cache.search(
    target.source,
    { text: "retry-target" },
    targetPolicy,
    target.ask,
  );
  assert.equal(firstAnswer.ok, true);
  assert.deepEqual(firstAnswer.results, ["target-answer-1"]);
  assert.equal(target.getCalls(), 1);

  const lastStoredBytes = store.getBytes();
  assert.equal(lastStoredBytes.includes("target-answer-1"), false);
  assert.deepEqual(JSON.parse(lastStoredBytes).counts, {
    [countKey(unrelated.source, UTC_DAY)]: 1,
    [countKey(target.source, UTC_DAY)]: 1,
  });

  const reopened = createSearchCache({
    file: createReopenedFile(lastStoredBytes),
    now: () => clock.now(),
  });

  const unrelatedHit = await reopened.search(
    unrelated.source,
    { text: "saved-unrelated" },
    unrelatedPolicy,
    unrelated.ask,
  );
  assert.equal(unrelatedHit.ok, true);
  assert.equal(unrelatedHit.fromCache, true);
  assert.equal(unrelatedHit.fetchedAt, unrelatedSeedTime);
  assert.equal(unrelated.getCalls(), 1);

  // Repeating the unsaved query misses cache and consumes the remaining daily slot.
  const retryTime = clock.advance(1_000);
  const retriedAnswer = await reopened.search(
    target.source,
    { text: "retry-target" },
    targetPolicy,
    target.ask,
  );
  assert.equal(retriedAnswer.ok, true);
  assert.equal(retriedAnswer.fromCache, undefined);
  assert.equal(retriedAnswer.fetchedAt, retryTime);
  assert.deepEqual(retriedAnswer.results, ["target-answer-2"]);
  assert.equal(target.getCalls(), 2);

  // The first (unsaved) call stayed charged, so a third request is refused.
  clock.advance(1_000);
  const exhausted = await reopened.search(
    target.source,
    { text: "another-target" },
    targetPolicy,
    target.ask,
  );
  assert.equal(exhausted.ok, false);
  assert.equal(exhausted.kind, "limit-reached");
  assert.equal(exhausted.retryAt, NEXT_UTC_MIDNIGHT);
  assert.equal(target.getCalls(), 2);
});
