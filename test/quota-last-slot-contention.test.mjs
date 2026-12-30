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
const DAY_ONE_LAST_MS = DAY_TWO_MIDNIGHT - 1;

function createClock(startMs) {
  let current = startMs;
  return {
    now: () => current,
    set(nextMs) {
      assert.equal(
        nextMs >= current,
        true,
        `expected clock not to move backwards from ${current} to ${nextMs}`,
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
  const raw = await mkdtemp(join(tmpdir(), "quota-last-slot-"));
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

function assertLimitReached(answer, source, retryAt) {
  assert.equal(answer.ok, false);
  assert.equal(answer.kind, "limit-reached");
  assert.equal(answer.retryAt, retryAt);
  assert.equal(
    answer.message.includes(source),
    true,
    `expected limit message to name ${source}, got: ${answer.message}`,
  );
}

test("two independent handles contend for the last daily slot with a pending successful answer", async (t) => {
  const cachePath = join(await sandbox(t), "cache.json");
  const seedTime = Date.UTC(2026, 11, 30, 23, 59, 50);
  const clock = createClock(seedTime);
  const policy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 2 };

  const handleA = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: () => clock.now(),
  });
  const handleB = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: () => clock.now(),
  });

  let sourceAAsks = 0;
  let sourceBAsks = 0;

  // Use one of two daily slots and cache page 1 on disk.
  const seeded = await handleA.search(
    "source-a",
    { text: "skills", page: 1 },
    policy,
    async () => {
      sourceAAsks++;
      return { ok: true, results: ["page-1-cached"] };
    },
  );
  assert.equal(seeded.ok, true);
  assert.equal(seeded.fetchedAt, seedTime);
  assert.equal(sourceAAsks, 1);

  // Coordinate two independent handles requesting different uncached pages at once.
  const firstStarted = deferred();
  const firstReply = deferred();
  let secondAsks = 0;

  clock.set(Date.UTC(2026, 11, 30, 23, 59, 55));
  const firstPromise = handleA.search(
    "source-a",
    { text: "skills", page: 2 },
    policy,
    async () => {
      sourceAAsks++;
      firstStarted.resolve();
      return firstReply.promise;
    },
  );
  await firstStarted.promise;
  assert.equal(sourceAAsks, 2);
  assert.deepEqual(await readCounts(cachePath), {
    [countKey("source-a", DAY_ONE)]: 2,
  });

  // While the first answer is still pending, the second handle receives the named limit response.
  const blocked = await handleB.search(
    "source-a",
    { text: "skills", page: 3 },
    policy,
    async () => {
      secondAsks++;
      return { ok: true, results: ["unexpected-page-3"] };
    },
  );
  assertLimitReached(blocked, "source-a", DAY_TWO_MIDNIGHT);
  assert.equal(secondAsks, 0);

  // A cached query on the second handle still succeeds without contacting the fake source.
  const cachedHit = await handleB.search(
    "source-a",
    { text: "skills", page: 1 },
    policy,
    async () => {
      secondAsks++;
      return { ok: true, results: ["unexpected-cache-miss"] };
    },
  );
  assert.equal(cachedHit.ok, true);
  assert.equal(cachedHit.fromCache, true);
  assert.equal(cachedHit.fetchedAt, seedTime);
  assert.deepEqual(cachedHit.results, ["page-1-cached"]);
  assert.equal(secondAsks, 0);

  // Another source with spare capacity still succeeds.
  const sourceBTime = clock.set(Date.UTC(2026, 11, 30, 23, 59, 56));
  const otherSource = await handleB.search(
    "source-b",
    { text: "skills", page: 1 },
    policy,
    async () => {
      sourceBAsks++;
      return { ok: true, results: ["source-b-page-1"] };
    },
  );
  assert.equal(otherSource.ok, true);
  assert.equal(otherSource.fetchedAt, sourceBTime);
  assert.deepEqual(otherSource.results, ["source-b-page-1"]);
  assert.equal(sourceBAsks, 1);

  // Settle the pending first answer successfully.
  const firstSettledAt = clock.set(Date.UTC(2026, 11, 30, 23, 59, 57));
  firstReply.resolve({ ok: true, results: ["page-2-ok"] });
  const firstAnswer = await firstPromise;
  assert.equal(firstAnswer.ok, true);
  assert.equal(firstAnswer.fetchedAt, firstSettledAt);
  assert.deepEqual(firstAnswer.results, ["page-2-ok"]);

  // Reopen the store 1 ms before UTC midnight: the blocked query is still refused.
  clock.set(DAY_ONE_LAST_MS);
  const reopened = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: () => clock.now(),
  });
  let reopenedAsks = 0;
  const stillBlocked = await reopened.search(
    "source-a",
    { text: "skills", page: 3 },
    policy,
    async () => {
      reopenedAsks++;
      return { ok: true, results: ["too-early"] };
    },
  );
  assertLimitReached(stillBlocked, "source-a", DAY_TWO_MIDNIGHT);
  assert.equal(reopenedAsks, 0);

  // Cached pages remain readable on the reopened handle without using quota.
  const reopenedCached = await reopened.search(
    "source-a",
    { text: "skills", page: 2 },
    policy,
    async () => {
      reopenedAsks++;
      return { ok: true, results: ["unexpected-reopened-miss"] };
    },
  );
  assert.equal(reopenedCached.ok, true);
  assert.equal(reopenedCached.fromCache, true);
  assert.equal(reopenedCached.fetchedAt, firstSettledAt);
  assert.deepEqual(reopenedCached.results, ["page-2-ok"]);
  assert.equal(reopenedAsks, 0);

  // At exactly UTC midnight, the blocked query becomes eligible.
  clock.set(DAY_TWO_MIDNIGHT);
  const eligible = await reopened.search(
    "source-a",
    { text: "skills", page: 3 },
    policy,
    async () => {
      reopenedAsks++;
      return { ok: true, results: ["page-3-next-day"] };
    },
  );
  assert.equal(eligible.ok, true);
  assert.equal(eligible.fromCache, undefined);
  assert.equal(eligible.fetchedAt, DAY_TWO_MIDNIGHT);
  assert.deepEqual(eligible.results, ["page-3-next-day"]);
  assert.equal(reopenedAsks, 1);

  assert.deepEqual(await readCounts(cachePath), {
    [countKey("source-a", DAY_ONE)]: 2,
    [countKey("source-b", DAY_ONE)]: 1,
    [countKey("source-a", DAY_TWO)]: 1,
  });
});

test("two independent handles contend for the last daily slot with a pending failed answer", async (t) => {
  const cachePath = join(await sandbox(t), "cache.json");
  const seedTime = Date.UTC(2026, 11, 30, 23, 59, 50);
  const clock = createClock(seedTime);
  const policy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 2 };

  const handleA = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: () => clock.now(),
  });
  const handleB = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: () => clock.now(),
  });

  let sourceAAsks = 0;
  let sourceBAsks = 0;

  // Use one of two daily slots and cache page 1 on disk.
  const seeded = await handleA.search(
    "source-a",
    { text: "skills", page: 1 },
    policy,
    async () => {
      sourceAAsks++;
      return { ok: true, results: ["page-1-cached"] };
    },
  );
  assert.equal(seeded.ok, true);
  assert.equal(sourceAAsks, 1);

  // Reserve the last daily slot on handle A while keeping its failed answer pending.
  const firstStarted = deferred();
  const firstReply = deferred();
  let secondAsks = 0;

  clock.set(Date.UTC(2026, 11, 30, 23, 59, 55));
  const firstPromise = handleA.search(
    "source-a",
    { text: "skills", page: 2 },
    policy,
    async () => {
      sourceAAsks++;
      firstStarted.resolve();
      return firstReply.promise;
    },
  );
  await firstStarted.promise;
  assert.equal(sourceAAsks, 2);
  assert.deepEqual(await readCounts(cachePath), {
    [countKey("source-a", DAY_ONE)]: 2,
  });

  // Handle B receives the named limit response without contacting its fake source.
  const blocked = await handleB.search(
    "source-a",
    { text: "skills", page: 3 },
    policy,
    async () => {
      secondAsks++;
      return { ok: true, results: ["unexpected-page-3"] };
    },
  );
  assertLimitReached(blocked, "source-a", DAY_TWO_MIDNIGHT);
  assert.equal(secondAsks, 0);

  // Cached query and another source with spare capacity still succeed while pending.
  const cachedHit = await handleB.search(
    "source-a",
    { text: "skills", page: 1 },
    policy,
    async () => {
      secondAsks++;
      return { ok: true, results: ["unexpected-cache-miss"] };
    },
  );
  assert.equal(cachedHit.ok, true);
  assert.equal(cachedHit.fromCache, true);
  assert.equal(cachedHit.fetchedAt, seedTime);
  assert.equal(secondAsks, 0);

  const sourceBTime = clock.set(Date.UTC(2026, 11, 30, 23, 59, 56));
  const otherSource = await handleB.search(
    "source-b",
    { text: "skills", page: 1 },
    policy,
    async () => {
      sourceBAsks++;
      return { ok: true, results: ["source-b-ok"] };
    },
  );
  assert.equal(otherSource.ok, true);
  assert.equal(otherSource.fetchedAt, sourceBTime);
  assert.equal(sourceBAsks, 1);

  // Settle the pending first request with a failure; the reserved slot is not refunded.
  clock.set(Date.UTC(2026, 11, 30, 23, 59, 57));
  const failure = {
    ok: false,
    kind: "network-error",
    message: "synthetic upstream failure",
  };
  firstReply.resolve(failure);
  const firstAnswer = await firstPromise;
  assert.deepEqual(firstAnswer, failure);
  assert.deepEqual(await readCounts(cachePath), {
    [countKey("source-a", DAY_ONE)]: 2,
    [countKey("source-b", DAY_ONE)]: 1,
  });

  // Reopen the store 1 ms before UTC midnight: both failed and blocked pages stay refused.
  clock.set(DAY_ONE_LAST_MS);
  const reopened = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: () => clock.now(),
  });
  let reopenedAsks = 0;
  const retryBeforeMidnight = await reopened.search(
    "source-a",
    { text: "skills", page: 2 },
    policy,
    async () => {
      reopenedAsks++;
      return { ok: true, results: ["unexpected-retry"] };
    },
  );
  assertLimitReached(retryBeforeMidnight, "source-a", DAY_TWO_MIDNIGHT);

  const blockedBeforeMidnight = await reopened.search(
    "source-a",
    { text: "skills", page: 3 },
    policy,
    async () => {
      reopenedAsks++;
      return { ok: true, results: ["unexpected-page-3"] };
    },
  );
  assertLimitReached(blockedBeforeMidnight, "source-a", DAY_TWO_MIDNIGHT);
  assert.equal(reopenedAsks, 0);

  // The cached page still serves from disk without contacting any fake source.
  const reopenedCached = await reopened.search(
    "source-a",
    { text: "skills", page: 1 },
    policy,
    async () => {
      reopenedAsks++;
      return { ok: true, results: ["unexpected-cache-miss"] };
    },
  );
  assert.equal(reopenedCached.ok, true);
  assert.equal(reopenedCached.fromCache, true);
  assert.equal(reopenedCached.fetchedAt, seedTime);
  assert.equal(reopenedAsks, 0);

  // At exactly UTC midnight, the blocked query becomes eligible.
  clock.set(DAY_TWO_MIDNIGHT);
  const eligible = await reopened.search(
    "source-a",
    { text: "skills", page: 3 },
    policy,
    async () => {
      reopenedAsks++;
      return { ok: true, results: ["page-3-after-midnight"] };
    },
  );
  assert.equal(eligible.ok, true);
  assert.equal(eligible.fromCache, undefined);
  assert.equal(eligible.fetchedAt, DAY_TWO_MIDNIGHT);
  assert.deepEqual(eligible.results, ["page-3-after-midnight"]);
  assert.equal(reopenedAsks, 1);

  assert.deepEqual(await readCounts(cachePath), {
    [countKey("source-a", DAY_ONE)]: 2,
    [countKey("source-b", DAY_ONE)]: 1,
    [countKey("source-a", DAY_TWO)]: 1,
  });
});
