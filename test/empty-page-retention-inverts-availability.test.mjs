import test from "node:test";
import assert from "node:assert/strict";
import { compareCacheRetentionBudgetImpact } from "../packages/core/src/cache-retention-budget-impact.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const MIDNIGHT = Date.UTC(2026, 5, 11, 0, 0, 0);
const SHORT_KEEP_MS = 1_000;
const LONG_KEEP_MS = 10_000;
const T0 = MIDNIGHT - 5_000;
const T_BEFORE_SHORT_EXPIRY = T0 + SHORT_KEEP_MS - 1;
const T_AT_SHORT_EXPIRY = T0 + SHORT_KEEP_MS;
const T_BEFORE_RESET = MIDNIGHT - 1_000;
const T_LATE_BEFORE_RESET = MIDNIGHT - 500;
const T_AFTER_MIDNIGHT = MIDNIGHT;
const T_AT_LONG_EXPIRY = T0 + LONG_KEEP_MS;

function createInMemoryCacheFile() {
  let text;
  return {
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
    },
  };
}

async function replayWithRealCache({ queries, dailyLimits, keepMs }) {
  let now = 0;
  const cache = createSearchCache({
    file: createInMemoryCacheFile(),
    now: () => now,
  });

  const callSequence = [];
  const outcomes = [];

  for (const query of queries) {
    now = query.at;
    const hasLimit = Object.hasOwn(dailyLimits, query.source);
    const policy = {
      saveToDisk: false,
      keepMs,
      ...(hasLimit ? { dailyLimit: dailyLimits[query.source] } : {}),
    };
    let called = false;
    const answer = await cache.search(
      query.source,
      { text: query.text, page: query.page },
      policy,
      async () => {
        called = true;
        callSequence.push(query.id);
        return structuredClone(query.answer);
      },
    );
    outcomes.push({
      id: query.id,
      source: query.source,
      page: query.page,
      at: query.at,
      called,
      answer,
    });
  }

  return { callSequence, outcomes };
}

function buildScenarioQueries({ initialEmptyPage, distinctPage }) {
  return [
    {
      id: `alpha-p${initialEmptyPage}-initial-empty`,
      source: "alpha",
      text: "skills",
      page: initialEmptyPage,
      at: T0,
      answer: { ok: true, results: [] },
    },
    {
      id: "beta-p1-initial",
      source: "beta",
      text: "skills",
      page: 1,
      at: T0 + 100,
      answer: { ok: true, results: [{ id: "beta-1" }] },
    },
    {
      id: `alpha-p${initialEmptyPage}-now-populated`,
      source: "alpha",
      text: "skills",
      page: initialEmptyPage,
      at: T_AT_SHORT_EXPIRY,
      answer: {
        ok: true,
        results: [{ id: `alpha-p${initialEmptyPage}-populated` }],
      },
    },
    {
      id: "beta-p1-repeat",
      source: "beta",
      text: "skills",
      page: 1,
      at: T_AT_SHORT_EXPIRY + 100,
      answer: { ok: true, results: [{ id: "beta-1-fresh" }] },
    },
    {
      id: `alpha-p${distinctPage}-before-reset`,
      source: "alpha",
      text: "skills",
      page: distinctPage,
      at: T_BEFORE_RESET,
      answer: { ok: true, results: [{ id: `alpha-p${distinctPage}-fresh` }] },
    },
    {
      id: "alpha-p3-before-reset",
      source: "alpha",
      text: "skills",
      page: 3,
      at: T_LATE_BEFORE_RESET,
      answer: { ok: true, results: [{ id: "alpha-p3-fresh" }] },
    },
  ];
}

function findSource(run, source) {
  return run.sources.find((entry) => entry.source === source);
}

test("longer empty-page retention inverts which later query is unavailable", async () => {
  const queries = buildScenarioQueries({
    initialEmptyPage: 1,
    distinctPage: 2,
  });
  const dailyLimits = { alpha: 2, beta: 2 };

  const report = await compareCacheRetentionBudgetImpact({
    queries,
    dailyLimits,
    baselineKeepMs: SHORT_KEEP_MS,
    candidateKeepMs: LONG_KEEP_MS,
  });

  // Under shorter retention, page 1 expires at T_AT_SHORT_EXPIRY, consumes the
  // second daily slot to fetch the populated result, and page 2 is blocked.
  assert.deepEqual(report.baseline.firstUnavailable, {
    index: 4,
    id: "alpha-p2-before-reset",
    source: "alpha",
    text: "skills",
    page: 2,
    at: T_BEFORE_RESET,
    kind: "limit-reached",
    message: "Daily search limit reached for alpha",
    retryAt: MIDNIGHT,
  });
  assert.equal(findSource(report.baseline, "alpha").emptyHits, 0);
  assert.equal(findSource(report.baseline, "alpha").calls, 2);
  assert.equal(findSource(report.baseline, "alpha").limitSkips, 2);
  assert.equal(findSource(report.baseline, "beta").firstUnavailable, null);
  assert.equal(findSource(report.baseline, "beta").limitSkips, 0);
  assert.equal(findSource(report.baseline, "beta").calls, 2);

  // Under longer retention, page 1 serves a stale empty cache hit at
  // T_AT_SHORT_EXPIRY, leaving budget for page 2 so page 3 is the first block.
  assert.deepEqual(report.candidate.firstUnavailable, {
    index: 5,
    id: "alpha-p3-before-reset",
    source: "alpha",
    text: "skills",
    page: 3,
    at: T_LATE_BEFORE_RESET,
    kind: "limit-reached",
    message: "Daily search limit reached for alpha",
    retryAt: MIDNIGHT,
  });
  assert.equal(findSource(report.candidate, "alpha").emptyHits, 1);
  assert.equal(findSource(report.candidate, "alpha").calls, 2);
  assert.equal(findSource(report.candidate, "alpha").limitSkips, 1);
  assert.equal(findSource(report.candidate, "beta").firstUnavailable, null);
  assert.equal(findSource(report.candidate, "beta").limitSkips, 0);
  assert.equal(findSource(report.candidate, "beta").cacheHits, 1);

  assert.deepEqual(report.delta, {
    calls: -1,
    cacheHits: 2,
    limitSkips: -1,
  });

  // Verify the actual fixture call sequence and per-source limit messages on
  // real in-memory SearchCache instances.
  const shortRun = await replayWithRealCache({
    queries,
    dailyLimits,
    keepMs: SHORT_KEEP_MS,
  });
  const longRun = await replayWithRealCache({
    queries,
    dailyLimits,
    keepMs: LONG_KEEP_MS,
  });

  assert.deepEqual(shortRun.callSequence, [
    "alpha-p1-initial-empty",
    "beta-p1-initial",
    "alpha-p1-now-populated",
    "beta-p1-repeat",
  ]);
  assert.deepEqual(longRun.callSequence, [
    "alpha-p1-initial-empty",
    "beta-p1-initial",
    "alpha-p2-before-reset",
  ]);

  assert.deepEqual(shortRun.outcomes[2].answer.results, [
    { id: "alpha-p1-populated" },
  ]);
  assert.equal(shortRun.outcomes[4].answer.ok, false);
  assert.equal(shortRun.outcomes[4].answer.kind, "limit-reached");
  assert.equal(
    shortRun.outcomes[4].answer.message,
    "Daily search limit reached for alpha",
  );
  assert.equal(shortRun.outcomes[4].answer.retryAt, MIDNIGHT);
  assert.equal(shortRun.outcomes[3].answer.ok, true);

  assert.equal(longRun.outcomes[2].answer.fromCache, true);
  assert.deepEqual(longRun.outcomes[2].answer.results, []);
  assert.equal(longRun.outcomes[4].answer.ok, true);
  assert.deepEqual(longRun.outcomes[4].answer.results, [
    { id: "alpha-p2-fresh" },
  ]);
  assert.equal(longRun.outcomes[5].answer.ok, false);
  assert.equal(
    longRun.outcomes[5].answer.message,
    "Daily search limit reached for alpha",
  );
  assert.equal(longRun.outcomes[5].answer.retryAt, MIDNIGHT);
  assert.equal(longRun.outcomes[3].answer.fromCache, true);
});

test("reversing which page starts empty flips the unavailable page and call sequence", async () => {
  const queries = buildScenarioQueries({
    initialEmptyPage: 2,
    distinctPage: 1,
  });
  const dailyLimits = { alpha: 2, beta: 2 };

  const report = await compareCacheRetentionBudgetImpact({
    queries,
    dailyLimits,
    baselineKeepMs: SHORT_KEEP_MS,
    candidateKeepMs: LONG_KEEP_MS,
  });

  // Shorter retention serves page 2 (populated) and blocks page 1.
  assert.equal(report.baseline.firstUnavailable?.id, "alpha-p1-before-reset");
  assert.equal(report.baseline.firstUnavailable?.page, 1);
  assert.equal(
    report.baseline.firstUnavailable?.message,
    "Daily search limit reached for alpha",
  );
  assert.equal(findSource(report.baseline, "alpha").emptyHits, 0);
  assert.equal(findSource(report.baseline, "beta").firstUnavailable, null);

  // Longer retention keeps page 2 empty, serves page 1, and blocks page 3.
  assert.equal(report.candidate.firstUnavailable?.id, "alpha-p3-before-reset");
  assert.equal(report.candidate.firstUnavailable?.page, 3);
  assert.equal(
    report.candidate.firstUnavailable?.message,
    "Daily search limit reached for alpha",
  );
  assert.equal(findSource(report.candidate, "alpha").emptyHits, 1);
  assert.equal(findSource(report.candidate, "beta").firstUnavailable, null);

  const shortRun = await replayWithRealCache({
    queries,
    dailyLimits,
    keepMs: SHORT_KEEP_MS,
  });
  const longRun = await replayWithRealCache({
    queries,
    dailyLimits,
    keepMs: LONG_KEEP_MS,
  });

  assert.deepEqual(shortRun.callSequence, [
    "alpha-p2-initial-empty",
    "beta-p1-initial",
    "alpha-p2-now-populated",
    "beta-p1-repeat",
  ]);
  assert.deepEqual(longRun.callSequence, [
    "alpha-p2-initial-empty",
    "beta-p1-initial",
    "alpha-p1-before-reset",
  ]);
});

test("exact expiry boundary and midnight repeat follow injected timestamps", async () => {
  const queries = [
    {
      id: "alpha-p1-seed",
      source: "alpha",
      text: "skills",
      page: 1,
      at: T0,
      answer: { ok: true, results: [] },
    },
    {
      id: "alpha-p1-1ms-before-short-expiry",
      source: "alpha",
      text: "skills",
      page: 1,
      at: T_BEFORE_SHORT_EXPIRY,
      answer: { ok: true, results: [{ id: "should-not-fetch" }] },
    },
    {
      id: "alpha-p1-at-short-expiry",
      source: "alpha",
      text: "skills",
      page: 1,
      at: T_AT_SHORT_EXPIRY,
      answer: { ok: true, results: [{ id: "populated-at-boundary" }] },
    },
    {
      id: "alpha-p2-before-reset",
      source: "alpha",
      text: "skills",
      page: 2,
      at: T_BEFORE_RESET,
      answer: { ok: true, results: [{ id: "p2-before-reset" }] },
    },
    {
      id: "alpha-p1-repeat-at-midnight",
      source: "alpha",
      text: "skills",
      page: 1,
      at: T_AFTER_MIDNIGHT,
      answer: { ok: true, results: [{ id: "p1-after-midnight" }] },
    },
    {
      id: "alpha-p1-at-long-expiry",
      source: "alpha",
      text: "skills",
      page: 1,
      at: T_AT_LONG_EXPIRY,
      answer: { ok: true, results: [{ id: "p1-after-long-expiry" }] },
    },
  ];
  const dailyLimits = { alpha: 2 };

  const report = await compareCacheRetentionBudgetImpact({
    queries,
    dailyLimits,
    baselineKeepMs: SHORT_KEEP_MS,
    candidateKeepMs: LONG_KEEP_MS,
  });

  // Baseline hits at T0 + keepMs - 1, misses at exact T0 + keepMs, blocks p2
  // before midnight, and resets budget at exact UTC midnight.
  const baseAlpha = findSource(report.baseline, "alpha");
  assert.equal(baseAlpha.emptyHits, 1);
  assert.equal(baseAlpha.limitSkips, 1);
  assert.equal(baseAlpha.calls, 4);
  assert.equal(report.baseline.firstUnavailable?.id, "alpha-p2-before-reset");

  // Candidate keeps the empty answer across the short boundary and across UTC
  // midnight until T0 + LONG_KEEP_MS.
  const candAlpha = findSource(report.candidate, "alpha");
  assert.equal(candAlpha.emptyHits, 3);
  assert.equal(candAlpha.limitSkips, 0);
  assert.equal(candAlpha.calls, 3);
  assert.equal(report.candidate.firstUnavailable, null);

  const shortRun = await replayWithRealCache({
    queries,
    dailyLimits,
    keepMs: SHORT_KEEP_MS,
  });
  const longRun = await replayWithRealCache({
    queries,
    dailyLimits,
    keepMs: LONG_KEEP_MS,
  });

  // 1 ms before expiry is a cache hit for both policies.
  assert.equal(shortRun.outcomes[1].answer.fromCache, true);
  assert.equal(longRun.outcomes[1].answer.fromCache, true);

  // Exact expiry boundary misses for short and hits empty for long.
  assert.equal(shortRun.outcomes[2].called, true);
  assert.deepEqual(shortRun.outcomes[2].answer.results, [
    { id: "populated-at-boundary" },
  ]);
  assert.equal(longRun.outcomes[2].called, false);
  assert.equal(longRun.outcomes[2].answer.fromCache, true);
  assert.deepEqual(longRun.outcomes[2].answer.results, []);

  // Repeat at exact UTC midnight succeeds for short (quota reset) and remains
  // an empty cache hit for long until T0 + LONG_KEEP_MS.
  assert.equal(shortRun.outcomes[4].called, true);
  assert.deepEqual(shortRun.outcomes[4].answer.results, [
    { id: "p1-after-midnight" },
  ]);
  assert.equal(longRun.outcomes[4].called, false);
  assert.equal(longRun.outcomes[4].answer.fromCache, true);
  assert.deepEqual(longRun.outcomes[4].answer.results, []);

  assert.equal(longRun.outcomes[5].called, true);
  assert.deepEqual(longRun.outcomes[5].answer.results, [
    { id: "p1-after-long-expiry" },
  ]);
});
