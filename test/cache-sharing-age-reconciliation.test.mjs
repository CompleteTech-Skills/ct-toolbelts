import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCacheRepeatSavings } from "../packages/core/src/cache-repeat-savings.ts";
import { summarizeCacheResultAges } from "../packages/core/src/cache-result-age-summary.ts";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

async function sandbox(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "cache-sharing-age-reconciliation-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("reconciles shared request savings counters with delivered answer ages", async (t) => {
  const cachePath = join(await sandbox(t), "search-cache.json");
  const start = Date.UTC(2026, 11, 30, 12, 0, 0);
  const nextMidnight = Date.UTC(2026, 11, 31, 0, 0, 0);
  const keepMs = 1_000;
  const alphaPolicy = { saveToDisk: true, keepMs, dailyLimit: 2 };
  const betaPolicy = { saveToDisk: true, keepMs, dailyLimit: 0 };

  let now = start;
  const cache = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: () => now,
  });
  const observed = createCacheRepeatSavings(cache);

  let page1Calls = 0;
  let page2Calls = 0;
  let unexpectedCalls = 0;
  let markPage1Started;
  const page1Started = new Promise((resolve) => {
    markPage1Started = resolve;
  });
  let resolvePage1;
  const askPage1 = () => {
    page1Calls++;
    markPage1Started();
    return new Promise((resolve) => {
      resolvePage1 = () =>
        resolve({ ok: true, results: ["alpha page one body"] });
    });
  };
  const askPage2 = async () => {
    page2Calls++;
    return { ok: true, results: ["alpha page two body"] };
  };
  const unexpectedAsk = async () => {
    unexpectedCalls++;
    return { ok: true, results: ["unexpected body"] };
  };

  // Join two identical requests while the upstream callback is still pending.
  const firstPromise = observed.search(
    "alpha",
    { text: "private alpha query", page: 1 },
    alphaPolicy,
    askPage1,
  );
  await page1Started;
  const secondPromise = observed.search(
    "alpha",
    { text: "private alpha query", page: 1 },
    alphaPolicy,
    askPage1,
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(page1Calls, 1);

  // Advance the clock before completion so both joined callers share completedAt.
  const completedAt = start + 250;
  now = completedAt;
  resolvePage1();
  const [first, second] = await Promise.all([firstPromise, secondPromise]);

  assert.deepEqual(first, {
    ok: true,
    results: ["alpha page one body"],
    fetchedAt: completedAt,
  });
  assert.deepEqual(second, first);

  // Fetch a separate page later to spend alpha's daily allowance.
  const page2FetchedAt = completedAt + 300;
  now = page2FetchedAt;
  const page2 = await observed.search(
    "alpha",
    { text: "private alpha query", page: 2 },
    alphaPolicy,
    askPage2,
  );
  assert.deepEqual(page2, {
    ok: true,
    results: ["alpha page two body"],
    fetchedAt: page2FetchedAt,
  });

  // Repeat both pages inside their saving periods.
  const hitTime = completedAt + 700;
  now = hitTime;
  const page1Hit = await observed.search(
    "alpha",
    { text: "private alpha query", page: 1 },
    alphaPolicy,
    unexpectedAsk,
  );
  const page2Hit = await observed.search(
    "alpha",
    { text: "private alpha query", page: 2 },
    alphaPolicy,
    unexpectedAsk,
  );
  assert.equal(page1Hit.fromCache, true);
  assert.equal(page1Hit.fetchedAt, completedAt);
  assert.equal(page2Hit.fromCache, true);
  assert.equal(page2Hit.fetchedAt, page2FetchedAt);

  const hitSummary = summarizeCacheResultAges(
    [
      { source: "alpha", page: 1, answer: page1Hit },
      { source: "alpha", page: 2, answer: page2Hit },
    ],
    hitTime,
  );
  assert.deepEqual(
    hitSummary.pages.map(({ page, fromCache, fetchedAt, ageMs }) => ({
      page,
      fromCache,
      fetchedAt,
      ageMs,
    })),
    [
      {
        page: 1,
        fromCache: true,
        fetchedAt: completedAt,
        ageMs: hitTime - completedAt,
      },
      {
        page: 2,
        fromCache: true,
        fetchedAt: page2FetchedAt,
        ageMs: hitTime - page2FetchedAt,
      },
    ],
  );

  // Repeat page 1 at expiration with daily allowance spent; page 2 remains fresh.
  const expireTime = completedAt + keepMs;
  now = expireTime;
  const expiredPage1 = await observed.search(
    "alpha",
    { text: "private alpha query", page: 1 },
    alphaPolicy,
    unexpectedAsk,
  );
  const page2AtExpire = await observed.search(
    "alpha",
    { text: "private alpha query", page: 2 },
    alphaPolicy,
    unexpectedAsk,
  );
  const skippedBeta = await observed.search(
    "beta",
    { text: "private beta query", page: 1 },
    betaPolicy,
    unexpectedAsk,
  );

  assert.equal(expiredPage1.ok, false);
  assert.equal(expiredPage1.kind, "limit-reached");
  assert.equal(expiredPage1.retryAt, nextMidnight);
  assert.equal(page2AtExpire.fromCache, true);
  assert.equal(page2AtExpire.fetchedAt, page2FetchedAt);
  assert.equal(skippedBeta.ok, false);
  assert.equal(skippedBeta.kind, "limit-reached");
  assert.equal(skippedBeta.retryAt, nextMidnight);

  assert.equal(page1Calls, 1);
  assert.equal(page2Calls, 1);
  assert.equal(unexpectedCalls, 0);

  const snapshot = observed.snapshot();
  const alphaCounts = snapshot.bySource.alpha;
  const betaCounts = snapshot.bySource.beta;
  assert.deepEqual(alphaCounts, {
    askInvocations: 2,
    cacheHits: 3,
    limitResponses: 1,
    sharedAnswers: 1,
    ambiguousOutcomes: 0,
  });
  assert.deepEqual(betaCounts, {
    askInvocations: 0,
    cacheHits: 0,
    limitResponses: 1,
    sharedAnswers: 0,
    ambiguousOutcomes: 0,
  });

  const entries = [
    { source: "alpha", page: 1, answer: first },
    { source: "alpha", page: 1, answer: second },
    { source: "alpha", page: 2, answer: page2 },
    { source: "alpha", page: 1, answer: page1Hit },
    { source: "alpha", page: 2, answer: page2Hit },
    { source: "alpha", page: 1, answer: expiredPage1 },
    { source: "alpha", page: 2, answer: page2AtExpire },
    { source: "beta", page: 1, answer: skippedBeta },
  ];
  const summary = summarizeCacheResultAges(entries, expireTime);
  const alphaSummary = summary.sources.find((s) => s.source === "alpha");
  const betaSummary = summary.sources.find((s) => s.source === "beta");
  const alphaPages = summary.pages.filter((p) => p.source === "alpha");
  const alphaSuccesses = alphaPages.filter((p) => p.outcome === "success");

  // Reconcile callback starts, shared outcomes, cache hits, and skips.
  assert.equal(
    alphaCounts.askInvocations +
      alphaCounts.sharedAnswers +
      alphaCounts.cacheHits,
    alphaSummary.successfulCount,
  );
  assert.equal(
    alphaCounts.askInvocations + alphaCounts.sharedAnswers,
    alphaSuccesses.filter((p) => !p.fromCache).length,
  );
  assert.equal(
    alphaCounts.cacheHits,
    alphaSuccesses.filter((p) => p.fromCache).length,
  );
  assert.equal(alphaCounts.limitResponses, alphaSummary.skippedCount);
  assert.equal(alphaSummary.oldestFetchedAt, completedAt);
  assert.equal(alphaSummary.newestFetchedAt, page2FetchedAt);
  assert.equal(alphaSummary.ageMs, expireTime - completedAt);

  // Page 1 shared answers and hit carry completedAt; page 2 has independent age.
  assert.deepEqual(
    alphaPages
      .filter((p) => p.page === 1 && p.outcome === "success")
      .map(({ fromCache, fetchedAt, ageMs }) => ({
        fromCache,
        fetchedAt,
        ageMs,
      })),
    [
      { fromCache: false, fetchedAt: completedAt, ageMs: keepMs },
      { fromCache: false, fetchedAt: completedAt, ageMs: keepMs },
      { fromCache: true, fetchedAt: completedAt, ageMs: keepMs },
    ],
  );
  assert.deepEqual(
    alphaPages
      .filter((p) => p.page === 2 && p.outcome === "success")
      .map(({ fromCache, fetchedAt, ageMs }) => ({
        fromCache,
        fetchedAt,
        ageMs,
      })),
    [
      {
        fromCache: false,
        fetchedAt: page2FetchedAt,
        ageMs: expireTime - page2FetchedAt,
      },
      {
        fromCache: true,
        fetchedAt: page2FetchedAt,
        ageMs: expireTime - page2FetchedAt,
      },
      {
        fromCache: true,
        fetchedAt: page2FetchedAt,
        ageMs: expireTime - page2FetchedAt,
      },
    ],
  );

  // Skipped source and expired page carry no fabricated fresh answer.
  assert.equal(betaSummary.successfulCount, 0);
  assert.equal(betaSummary.skippedCount, 1);
  assert.equal(betaSummary.oldestFetchedAt, null);
  assert.equal(betaSummary.newestFetchedAt, null);
  assert.equal(betaSummary.ageMs, null);
  assert.deepEqual(
    summary.pages.filter((p) => p.outcome === "skipped"),
    [
      {
        source: "alpha",
        page: 1,
        outcome: "skipped",
        empty: false,
        fromCache: false,
        fetchedAt: null,
        ageMs: null,
        retryAt: nextMidnight,
      },
      {
        source: "beta",
        page: 1,
        outcome: "skipped",
        empty: false,
        fromCache: false,
        fetchedAt: null,
        ageMs: null,
        retryAt: nextMidnight,
      },
    ],
  );

  assert.doesNotMatch(
    JSON.stringify({ snapshot, summary }),
    /private alpha query|private beta query|alpha page one body|alpha page two body|unexpected body/,
  );
});
