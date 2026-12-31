import test from "node:test";
import assert from "node:assert/strict";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const DAY_ONE = Date.UTC(2026, 11, 30, 12);
const DAY_TWO = Date.UTC(2026, 11, 31);
const DAY_THREE = Date.UTC(2027, 0, 1);
const KEEP_MS = 3 * 24 * 60 * 60 * 1000;

function createClock(start) {
  let current = start;
  return {
    now: () => current,
    set(next) {
      assert.ok(next >= current, "clock must move forward");
      current = next;
      return current;
    },
  };
}

function lockedFile() {
  let contents;
  let queue = Promise.resolve();
  return {
    async withLock(operation) {
      const previous = queue;
      let release;
      queue = new Promise((resolve) => {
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
      return contents;
    },
    async replace(next) {
      contents = next;
    },
  };
}

function makeCache(file, clock) {
  return createSearchCache({ file, now: clock.now });
}

function policy(dailyLimit) {
  return { saveToDisk: true, keepMs: KEEP_MS, dailyLimit };
}

function callback(calls, result) {
  return async () => {
    calls.count++;
    return { ok: true, results: result };
  };
}

function assertLimit(result, source, retryAt) {
  assert.deepEqual(result, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${source}`,
    retryAt,
  });
}

test("reopened cache preserves requests when a source limit drops and rises", async () => {
  const file = lockedFile();
  const clock = createClock(DAY_ONE);
  const calls = { count: 0 };
  let cache = makeCache(file, clock);

  const first = await cache.search(
    "source-a",
    { text: "saved success" },
    policy(3),
    callback(calls, ["saved"]),
  );
  assert.deepEqual(first.results, ["saved"]);
  assert.equal(first.fetchedAt, DAY_ONE);

  clock.set(DAY_ONE + 1_000);
  const emptyPage = await cache.search(
    "source-a",
    { text: "empty page", page: 2 },
    policy(3),
    callback(calls, []),
  );
  assert.deepEqual(emptyPage.results, []);

  clock.set(DAY_ONE + 2_000);
  const third = await cache.search(
    "source-a",
    { text: "third request" },
    policy(3),
    callback(calls, ["third"]),
  );
  assert.deepEqual(third.results, ["third"]);
  assert.equal(calls.count, 3);

  // Reopen before lowering the configured allowance beneath the three uses.
  cache = makeCache(file, clock);
  const lowered = await cache.search(
    "source-a",
    { text: "blocked under lower limit" },
    policy(1),
    callback(calls, ["unexpected"]),
  );
  assertLimit(lowered, "source-a", DAY_TWO);
  assert.equal(calls.count, 3);

  const cachedAtLowerLimit = await cache.search(
    "source-a",
    { text: "saved success" },
    policy(1),
    callback(calls, ["unexpected cache miss"]),
  );
  assert.equal(cachedAtLowerLimit.fromCache, true);
  assert.deepEqual(cachedAtLowerLimit.results, ["saved"]);
  assert.equal(calls.count, 3);

  const cachedEmptyPage = await cache.search(
    "source-a",
    { text: "empty page", page: 2 },
    policy(1),
    callback(calls, ["unexpected empty-page cache miss"]),
  );
  assert.equal(cachedEmptyPage.fromCache, true);
  assert.deepEqual(cachedEmptyPage.results, []);
  assert.equal(calls.count, 3);

  // A separate source keeps its own allowance while source-a is blocked.
  const sourceB = await cache.search(
    "source-b",
    { text: "independent" },
    policy(1),
    callback(calls, ["b"]),
  );
  assert.deepEqual(sourceB.results, ["b"]);
  assert.equal(calls.count, 4);

  // Reopen again. Raising from 1 to 4 exposes one request, the unused balance.
  cache = makeCache(file, clock);
  const fourthAt = clock.set(DAY_ONE + 3_000);
  const fourth = await cache.search(
    "source-a",
    { text: "one newly available request" },
    policy(4),
    callback(calls, ["fourth"]),
  );
  assert.equal(fourth.fetchedAt, fourthAt);
  assert.deepEqual(fourth.results, ["fourth"]);
  assert.equal(calls.count, 5);

  const overRaised = await cache.search(
    "source-a",
    { text: "still blocked" },
    policy(4),
    callback(calls, ["unexpected over limit"]),
  );
  assertLimit(overRaised, "source-a", DAY_TWO);
  assert.equal(calls.count, 5);

  const cachedAfterRaise = await cache.search(
    "source-a",
    { text: "one newly available request" },
    policy(4),
    callback(calls, ["unexpected repeat"]),
  );
  assert.equal(cachedAfterRaise.fromCache, true);
  assert.deepEqual(cachedAfterRaise.results, ["fourth"]);
  assert.equal(calls.count, 5);

  // The successful result remains fresh across midnight; today's count starts over.
  cache = makeCache(file, clock);
  const nextDayAt = clock.set(DAY_TWO + 1_000);
  const carried = await cache.search(
    "source-a",
    { text: "one newly available request" },
    policy(1),
    callback(calls, ["unexpected day-two cache miss"]),
  );
  assert.equal(carried.fromCache, true);
  assert.equal(carried.fetchedAt, fourthAt);
  assert.deepEqual(carried.results, ["fourth"]);
  assert.equal(calls.count, 5);

  const dayTwoRequest = await cache.search(
    "source-a",
    { text: "day two request" },
    policy(1),
    callback(calls, ["day two"]),
  );
  assert.equal(dayTwoRequest.fetchedAt, nextDayAt);
  assert.deepEqual(dayTwoRequest.results, ["day two"]);
  assert.equal(calls.count, 6);

  const dayTwoBlocked = await cache.search(
    "source-a",
    { text: "day two exhausted" },
    policy(1),
    callback(calls, ["unexpected"]),
  );
  assertLimit(dayTwoBlocked, "source-a", DAY_THREE);
  assert.equal(calls.count, 6);
});
