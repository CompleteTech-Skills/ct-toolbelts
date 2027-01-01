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
const DAY_TWO_MIDNIGHT = Date.UTC(2026, 11, 31, 0, 0, 0);
const KEEP_MS = 60_000;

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
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function sandbox(t) {
  const raw = await mkdtemp(join(tmpdir(), "quota-policy-midflight-"));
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

async function runMidflightPolicyChange(t, outcome) {
  const cachePath = join(await sandbox(t), "cache.json");
  const startTime = Date.UTC(2026, 11, 30, 12, 0, 0);
  const clock = createClock(startTime);

  const initialPolicy = { saveToDisk: true, keepMs: KEEP_MS, dailyLimit: 2 };
  const loweredPolicy = { saveToDisk: true, keepMs: KEEP_MS, dailyLimit: 1 };
  const raisedPolicy = { saveToDisk: true, keepMs: KEEP_MS, dailyLimit: 4 };
  const reopenedRaisedPolicy = {
    saveToDisk: true,
    keepMs: KEEP_MS,
    dailyLimit: 5,
  };
  const unchangedSourceBPolicy = {
    saveToDisk: true,
    keepMs: KEEP_MS,
    dailyLimit: 2,
  };

  const cache = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: () => clock.now(),
  });

  let sourceAAsks = 0;
  let sourceBAsks = 0;

  // Use the first of two permitted searches and save it on disk.
  const seed = await cache.search(
    "source-a",
    { text: "query-1" },
    initialPolicy,
    async () => {
      sourceAAsks++;
      return { ok: true, results: ["seed-answer"] };
    },
  );
  assert.equal(seed.ok, true);
  assert.equal(seed.fetchedAt, startTime);
  assert.deepEqual(seed.results, ["seed-answer"]);
  assert.equal(sourceAAsks, 1);

  // Start the final permitted search under the initial limit of 2 and hold it.
  const started = deferred();
  const heldResponse = deferred();
  clock.set(startTime + 1_000);
  const inFlightPromise = cache.search(
    "source-a",
    { text: "query-2" },
    initialPolicy,
    async () => {
      sourceAAsks++;
      started.resolve();
      return heldResponse.promise;
    },
  );
  await started.promise;
  assert.equal(sourceAAsks, 2);
  assert.deepEqual(await readCounts(cachePath), {
    [countKey("source-a", DAY_ONE)]: 2,
  });

  // Lower the supplied limit while query-2 is in flight; no extra request slips through.
  clock.set(startTime + 2_000);
  const blockedLowered = await cache.search(
    "source-a",
    { text: "query-3-lowered" },
    loweredPolicy,
    async () => {
      sourceAAsks++;
      return { ok: true, results: ["unexpected-lowered"] };
    },
  );
  assertLimitReached(blockedLowered, "source-a", DAY_TWO_MIDNIGHT);
  assert.equal(sourceAAsks, 2);
  assert.deepEqual(await readCounts(cachePath), {
    [countKey("source-a", DAY_ONE)]: 2,
  });

  // A previously saved answer is still served from cache under the lowered limit.
  const cachedUnderLowered = await cache.search(
    "source-a",
    { text: "query-1" },
    loweredPolicy,
    async () => {
      sourceAAsks++;
      return { ok: true, results: ["unexpected-cache-miss"] };
    },
  );
  assert.equal(cachedUnderLowered.ok, true);
  assert.equal(cachedUnderLowered.fromCache, true);
  assert.equal(cachedUnderLowered.fetchedAt, startTime);
  assert.deepEqual(cachedUnderLowered.results, ["seed-answer"]);
  assert.equal(sourceAAsks, 2);

  // Second source with unchanged limits stays independent while source-a is held.
  const sourceBFirstAt = clock.set(startTime + 3_000);
  const sourceBFirst = await cache.search(
    "source-b",
    { text: "b-query-1" },
    unchangedSourceBPolicy,
    async () => {
      sourceBAsks++;
      return { ok: true, results: ["source-b-1"] };
    },
  );
  assert.equal(sourceBFirst.ok, true);
  assert.equal(sourceBFirst.fetchedAt, sourceBFirstAt);
  assert.deepEqual(sourceBFirst.results, ["source-b-1"]);
  assert.equal(sourceBAsks, 1);

  // Raise source-a's limit within the same day from 2 to 4.
  // Because 2 reservations already exist, exactly 2 more requests should be allowed.
  const q4At = clock.set(startTime + 4_000);
  const q4 = await cache.search(
    "source-a",
    { text: "query-4-raised" },
    raisedPolicy,
    async () => {
      sourceAAsks++;
      return { ok: true, results: ["answer-4"] };
    },
  );
  assert.equal(q4.ok, true);
  assert.equal(q4.fetchedAt, q4At);
  assert.deepEqual(q4.results, ["answer-4"]);
  assert.equal(sourceAAsks, 3);

  const q5At = clock.set(startTime + 5_000);
  const q5 = await cache.search(
    "source-a",
    { text: "query-5-raised" },
    raisedPolicy,
    async () => {
      sourceAAsks++;
      return { ok: true, results: ["answer-5"] };
    },
  );
  assert.equal(q5.ok, true);
  assert.equal(q5.fetchedAt, q5At);
  assert.deepEqual(q5.results, ["answer-5"]);
  assert.equal(sourceAAsks, 4);

  const blockedAtRaised = await cache.search(
    "source-a",
    { text: "query-6-over-raised" },
    raisedPolicy,
    async () => {
      sourceAAsks++;
      return { ok: true, results: ["unexpected-over-raised"] };
    },
  );
  assertLimitReached(blockedAtRaised, "source-a", DAY_TWO_MIDNIGHT);
  assert.equal(sourceAAsks, 4);

  // Resolve the original held response after the policy changes.
  const settledAt = clock.set(startTime + 6_000);
  if (outcome === "success") {
    heldResponse.resolve({ ok: true, results: ["in-flight-answer"] });
    const settled = await inFlightPromise;
    assert.equal(settled.ok, true);
    assert.equal(settled.fetchedAt, settledAt);
    assert.deepEqual(settled.results, ["in-flight-answer"]);
  } else {
    const failure = {
      ok: false,
      kind: "network-error",
      message: "synthetic upstream failure",
    };
    heldResponse.resolve(failure);
    const settled = await inFlightPromise;
    assert.deepEqual(settled, failure);
  }

  // Reservations from before and after the policy change remain intact.
  assert.deepEqual(await readCounts(cachePath), {
    [countKey("source-a", DAY_ONE)]: 4,
    [countKey("source-b", DAY_ONE)]: 1,
  });

  // Reopen the cache on the same file and clock.
  clock.set(startTime + 7_000);
  const reopened = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: () => clock.now(),
  });
  let reopenedAAsks = 0;
  let reopenedBAsks = 0;

  // Exercise a saved answer on the reopened cache without consuming quota.
  const savedSeed = await reopened.search(
    "source-a",
    { text: "query-1" },
    loweredPolicy,
    async () => {
      reopenedAAsks++;
      return { ok: true, results: ["unexpected-seed-miss"] };
    },
  );
  assert.equal(savedSeed.ok, true);
  assert.equal(savedSeed.fromCache, true);
  assert.equal(savedSeed.fetchedAt, startTime);
  assert.deepEqual(savedSeed.results, ["seed-answer"]);

  if (outcome === "success") {
    const savedInFlight = await reopened.search(
      "source-a",
      { text: "query-2" },
      loweredPolicy,
      async () => {
        reopenedAAsks++;
        return { ok: true, results: ["unexpected-in-flight-miss"] };
      },
    );
    assert.equal(savedInFlight.ok, true);
    assert.equal(savedInFlight.fromCache, true);
    assert.equal(savedInFlight.fetchedAt, settledAt);
    assert.deepEqual(savedInFlight.results, ["in-flight-answer"]);
  } else {
    // A failed response is not cached and does not refund its reserved slot.
    const retryFailed = await reopened.search(
      "source-a",
      { text: "query-2" },
      raisedPolicy,
      async () => {
        reopenedAAsks++;
        return { ok: true, results: ["unexpected-retry"] };
      },
    );
    assertLimitReached(retryFailed, "source-a", DAY_TWO_MIDNIGHT);
  }
  assert.equal(reopenedAAsks, 0);

  // Exercise a new query on the reopened cache: still blocked at limit 4,
  // then allowed once when raised to 5.
  const newBlocked = await reopened.search(
    "source-a",
    { text: "query-7-reopened" },
    raisedPolicy,
    async () => {
      reopenedAAsks++;
      return { ok: true, results: ["unexpected-reopened-4"] };
    },
  );
  assertLimitReached(newBlocked, "source-a", DAY_TWO_MIDNIGHT);
  assert.equal(reopenedAAsks, 0);

  const newAllowedAt = clock.set(startTime + 8_000);
  const newAllowed = await reopened.search(
    "source-a",
    { text: "query-7-reopened" },
    reopenedRaisedPolicy,
    async () => {
      reopenedAAsks++;
      return { ok: true, results: ["answer-7-reopened"] };
    },
  );
  assert.equal(newAllowed.ok, true);
  assert.equal(newAllowed.fromCache, undefined);
  assert.equal(newAllowed.fetchedAt, newAllowedAt);
  assert.deepEqual(newAllowed.results, ["answer-7-reopened"]);
  assert.equal(reopenedAAsks, 1);

  const newOverLimit = await reopened.search(
    "source-a",
    { text: "query-8-over-5" },
    reopenedRaisedPolicy,
    async () => {
      reopenedAAsks++;
      return { ok: true, results: ["unexpected-over-5"] };
    },
  );
  assertLimitReached(newOverLimit, "source-a", DAY_TWO_MIDNIGHT);
  assert.equal(reopenedAAsks, 1);

  // Second source still respects its own unchanged limit of 2 after reopen.
  const sourceBSecondAt = clock.set(startTime + 9_000);
  const sourceBSecond = await reopened.search(
    "source-b",
    { text: "b-query-2" },
    unchangedSourceBPolicy,
    async () => {
      reopenedBAsks++;
      return { ok: true, results: ["source-b-2"] };
    },
  );
  assert.equal(sourceBSecond.ok, true);
  assert.equal(sourceBSecond.fetchedAt, sourceBSecondAt);
  assert.deepEqual(sourceBSecond.results, ["source-b-2"]);
  assert.equal(reopenedBAsks, 1);

  const sourceBBlocked = await reopened.search(
    "source-b",
    { text: "b-query-3" },
    unchangedSourceBPolicy,
    async () => {
      reopenedBAsks++;
      return { ok: true, results: ["unexpected-source-b-3"] };
    },
  );
  assertLimitReached(sourceBBlocked, "source-b", DAY_TWO_MIDNIGHT);
  assert.equal(reopenedBAsks, 1);

  assert.deepEqual(await readCounts(cachePath), {
    [countKey("source-a", DAY_ONE)]: 5,
    [countKey("source-b", DAY_ONE)]: 2,
  });
}

test("mid-flight allowance lower and raise preserves reservations when held response succeeds", async (t) => {
  await runMidflightPolicyChange(t, "success");
});

test("mid-flight allowance lower and raise preserves reservations when held response fails", async (t) => {
  await runMidflightPolicyChange(t, "failure");
});
