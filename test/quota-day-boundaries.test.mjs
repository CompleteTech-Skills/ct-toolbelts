import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const DAY_ONE = "2026-12-30";
const DAY_TWO = "2026-12-31";
const DAY_TWO_MIDNIGHT = Date.UTC(2026, 11, 31, 0, 0, 0);
const DAY_THREE_MIDNIGHT = Date.UTC(2027, 0, 1, 0, 0, 0);

function createClock(startMs) {
  let current = startMs;
  return {
    now: () => current,
    advanceTo(nextMs) {
      assert.equal(
        nextMs > current,
        true,
        `expected clock to advance strictly past ${current}, got ${nextMs}`,
      );
      current = nextMs;
      return current;
    },
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function sandbox(t) {
  const raw = await mkdtemp(join(tmpdir(), "quota-day-boundaries-"));
  const root = await realpath(raw);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function countKey(source, utcDay) {
  return JSON.stringify([source, utcDay]);
}

async function readCounts(cachePath) {
  const raw = await readFile(cachePath, "utf8");
  return JSON.parse(raw).counts;
}

test("delayed successful reply settling after UTC midnight keeps counts on their reservation days", async (t) => {
  const cachePath = join(await sandbox(t), "cache.json");
  const clock = createClock(Date.UTC(2026, 11, 30, 23, 59, 58));
  const policy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 1 };
  const firstCache = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: () => clock.now(),
  });

  const delayedReply = deferred();
  const delayedStarted = deferred();
  let sourceAAsks = 0;

  // Reserve the last allowed request for source-a before UTC midnight.
  const firstPromise = firstCache.search(
    "source-a",
    { text: "before-midnight" },
    policy,
    async () => {
      sourceAAsks++;
      delayedStarted.resolve();
      return delayedReply.promise;
    },
  );
  await delayedStarted.promise;
  assert.equal(sourceAAsks, 1);
  assert.deepEqual(await readCounts(cachePath), {
    [countKey("source-a", DAY_ONE)]: 1,
  });

  // Another query before midnight is refused without calling ask.
  clock.advanceTo(Date.UTC(2026, 11, 30, 23, 59, 59));
  const blockedBeforeMidnight = await firstCache.search(
    "source-a",
    { text: "extra-before-midnight" },
    policy,
    async () => {
      sourceAAsks++;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.equal(blockedBeforeMidnight.ok, false);
  assert.equal(blockedBeforeMidnight.kind, "limit-reached");
  assert.equal(blockedBeforeMidnight.retryAt, DAY_TWO_MIDNIGHT);
  assert.equal(sourceAAsks, 1);

  // After UTC midnight, consume day two's allowance with a different query.
  const dayTwoFetchTime = clock.advanceTo(Date.UTC(2026, 11, 31, 0, 0, 1));
  const dayTwoAnswer = await firstCache.search(
    "source-a",
    { text: "after-midnight" },
    policy,
    async () => {
      sourceAAsks++;
      return { ok: true, results: ["day-two-reply"] };
    },
  );
  assert.equal(dayTwoAnswer.ok, true);
  assert.deepEqual(dayTwoAnswer.results, ["day-two-reply"]);
  assert.equal(dayTwoAnswer.fetchedAt, dayTwoFetchTime);
  assert.equal(dayTwoAnswer.fromCache, undefined);
  assert.equal(sourceAAsks, 2);

  // Settle the pre-midnight request after midnight with a synthetic success.
  const settledAt = clock.advanceTo(Date.UTC(2026, 11, 31, 0, 0, 2));
  delayedReply.resolve({ ok: true, results: ["day-one-reply"] });
  const firstAnswer = await firstPromise;
  assert.equal(firstAnswer.ok, true);
  assert.deepEqual(firstAnswer.results, ["day-one-reply"]);
  assert.equal(firstAnswer.fetchedAt, settledAt);

  // Reopen the store and verify counts, quota enforcement, cache hits, and source isolation.
  clock.advanceTo(Date.UTC(2026, 11, 31, 0, 0, 3));
  const reopened = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: () => clock.now(),
  });
  assert.deepEqual(await readCounts(cachePath), {
    [countKey("source-a", DAY_ONE)]: 1,
    [countKey("source-a", DAY_TWO)]: 1,
  });

  const overflow = await reopened.search(
    "source-a",
    { text: "second-day-overflow" },
    policy,
    async () => {
      sourceAAsks++;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.equal(overflow.ok, false);
  assert.equal(overflow.kind, "limit-reached");
  assert.equal(overflow.retryAt, DAY_THREE_MIDNIGHT);
  assert.equal(sourceAAsks, 2);

  // Valid cached hits for both queries cost nothing.
  const hitOne = await reopened.search(
    "source-a",
    { text: "before-midnight" },
    policy,
    async () => {
      sourceAAsks++;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.equal(hitOne.ok, true);
  assert.equal(hitOne.fromCache, true);
  assert.equal(hitOne.fetchedAt, settledAt);
  assert.deepEqual(hitOne.results, ["day-one-reply"]);

  const hitTwo = await reopened.search(
    "source-a",
    { text: "after-midnight" },
    policy,
    async () => {
      sourceAAsks++;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.equal(hitTwo.ok, true);
  assert.equal(hitTwo.fromCache, true);
  assert.equal(hitTwo.fetchedAt, dayTwoFetchTime);
  assert.deepEqual(hitTwo.results, ["day-two-reply"]);
  assert.equal(sourceAAsks, 2);
  assert.deepEqual(await readCounts(cachePath), {
    [countKey("source-a", DAY_ONE)]: 1,
    [countKey("source-a", DAY_TWO)]: 1,
  });

  // A second source keeps its own allowance on day two.
  const sourceBTime = clock.advanceTo(Date.UTC(2026, 11, 31, 0, 0, 4));
  let sourceBAsks = 0;
  const sourceBAnswer = await reopened.search(
    "source-b",
    { text: "independent-query" },
    policy,
    async () => {
      sourceBAsks++;
      return { ok: true, results: ["source-b-reply"] };
    },
  );
  assert.equal(sourceBAnswer.ok, true);
  assert.equal(sourceBAnswer.fetchedAt, sourceBTime);
  assert.deepEqual(sourceBAnswer.results, ["source-b-reply"]);
  assert.equal(sourceBAsks, 1);

  assert.deepEqual(await readCounts(cachePath), {
    [countKey("source-a", DAY_ONE)]: 1,
    [countKey("source-a", DAY_TWO)]: 1,
    [countKey("source-b", DAY_TWO)]: 1,
  });

  clock.advanceTo(Date.UTC(2026, 11, 31, 0, 0, 5));
  const sourceBOverflow = await reopened.search(
    "source-b",
    { text: "independent-overflow" },
    policy,
    async () => {
      sourceBAsks++;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.equal(sourceBOverflow.ok, false);
  assert.equal(sourceBOverflow.kind, "limit-reached");
  assert.equal(sourceBOverflow.retryAt, DAY_THREE_MIDNIGHT);
  assert.equal(sourceBAsks, 1);
});

test("delayed failed reply settling after UTC midnight does not refund day one or charge day two", async (t) => {
  const cachePath = join(await sandbox(t), "cache.json");
  const clock = createClock(Date.UTC(2026, 11, 30, 23, 59, 57));
  const policy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 2 };
  const firstCache = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: () => clock.now(),
  });

  let sourceAAsks = 0;
  const seed = await firstCache.search(
    "source-a",
    { text: "day-one-seed" },
    policy,
    async () => {
      sourceAAsks++;
      return { ok: true, results: ["seed-reply"] };
    },
  );
  assert.equal(seed.ok, true);
  assert.equal(sourceAAsks, 1);

  // Reserve the last allowed request for source-a before UTC midnight.
  clock.advanceTo(Date.UTC(2026, 11, 30, 23, 59, 58));
  const delayedReply = deferred();
  const delayedStarted = deferred();
  const firstPromise = firstCache.search(
    "source-a",
    { text: "failing-before-midnight" },
    policy,
    async () => {
      sourceAAsks++;
      delayedStarted.resolve();
      return delayedReply.promise;
    },
  );
  await delayedStarted.promise;
  assert.equal(sourceAAsks, 2);
  assert.deepEqual(await readCounts(cachePath), {
    [countKey("source-a", DAY_ONE)]: 2,
  });

  // Confirm day one's allowance is exhausted before midnight.
  clock.advanceTo(Date.UTC(2026, 11, 30, 23, 59, 59));
  const blockedBeforeMidnight = await firstCache.search(
    "source-a",
    { text: "day-one-overflow" },
    policy,
    async () => {
      sourceAAsks++;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.equal(blockedBeforeMidnight.ok, false);
  assert.equal(blockedBeforeMidnight.kind, "limit-reached");
  assert.equal(blockedBeforeMidnight.retryAt, DAY_TWO_MIDNIGHT);
  assert.equal(sourceAAsks, 2);

  // After UTC midnight, consume one slot of day two's allowance with a different query.
  const dayTwoFetchTime = clock.advanceTo(Date.UTC(2026, 11, 31, 0, 0, 1));
  const dayTwoFirst = await firstCache.search(
    "source-a",
    { text: "healthy-after-midnight" },
    policy,
    async () => {
      sourceAAsks++;
      return { ok: true, results: ["healthy-reply"] };
    },
  );
  assert.equal(dayTwoFirst.ok, true);
  assert.equal(dayTwoFirst.fetchedAt, dayTwoFetchTime);
  assert.equal(sourceAAsks, 3);

  // Settle the delayed pre-midnight request with a synthetic failure.
  clock.advanceTo(Date.UTC(2026, 11, 31, 0, 0, 2));
  const failure = {
    ok: false,
    kind: "network-error",
    message: "synthetic upstream failure",
  };
  delayedReply.resolve(failure);
  const failedAnswer = await firstPromise;
  assert.deepEqual(failedAnswer, failure);

  // Reopen and verify counts: day one stayed at 2, day two stayed at 1.
  clock.advanceTo(Date.UTC(2026, 11, 31, 0, 0, 3));
  const reopened = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: () => clock.now(),
  });
  assert.deepEqual(await readCounts(cachePath), {
    [countKey("source-a", DAY_ONE)]: 2,
    [countKey("source-a", DAY_TWO)]: 1,
  });

  // A valid cached hit still costs nothing.
  const cachedHit = await reopened.search(
    "source-a",
    { text: "healthy-after-midnight" },
    policy,
    async () => {
      sourceAAsks++;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.equal(cachedHit.ok, true);
  assert.equal(cachedHit.fromCache, true);
  assert.equal(cachedHit.fetchedAt, dayTwoFetchTime);
  assert.deepEqual(cachedHit.results, ["healthy-reply"]);
  assert.equal(sourceAAsks, 3);

  // Retrying the failed query is not served from cache and uses day two's remaining slot.
  const retriedTime = clock.advanceTo(Date.UTC(2026, 11, 31, 0, 0, 4));
  const retried = await reopened.search(
    "source-a",
    { text: "failing-before-midnight" },
    policy,
    async () => {
      sourceAAsks++;
      return { ok: true, results: ["recovered-reply"] };
    },
  );
  assert.equal(retried.ok, true);
  assert.equal(retried.fromCache, undefined);
  assert.equal(retried.fetchedAt, retriedTime);
  assert.deepEqual(retried.results, ["recovered-reply"]);
  assert.equal(sourceAAsks, 4);

  // Day two is now exhausted for source-a.
  clock.advanceTo(Date.UTC(2026, 11, 31, 0, 0, 5));
  const dayTwoOverflow = await reopened.search(
    "source-a",
    { text: "day-two-overflow" },
    policy,
    async () => {
      sourceAAsks++;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.equal(dayTwoOverflow.ok, false);
  assert.equal(dayTwoOverflow.kind, "limit-reached");
  assert.equal(dayTwoOverflow.retryAt, DAY_THREE_MIDNIGHT);
  assert.equal(sourceAAsks, 4);

  // A second source keeps its own allowance independently.
  const sourceBTime = clock.advanceTo(Date.UTC(2026, 11, 31, 0, 0, 6));
  let sourceBAsks = 0;
  const sourceBAnswer = await reopened.search(
    "source-b",
    { text: "independent-after-failure" },
    policy,
    async () => {
      sourceBAsks++;
      return { ok: true, results: ["source-b-ok"] };
    },
  );
  assert.equal(sourceBAnswer.ok, true);
  assert.equal(sourceBAnswer.fetchedAt, sourceBTime);
  assert.equal(sourceBAsks, 1);

  assert.deepEqual(await readCounts(cachePath), {
    [countKey("source-a", DAY_ONE)]: 2,
    [countKey("source-a", DAY_TWO)]: 2,
    [countKey("source-b", DAY_TWO)]: 1,
  });
});
