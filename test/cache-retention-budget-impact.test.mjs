import test from "node:test";
import assert from "node:assert/strict";
import { compareCacheRetentionBudgetImpact } from "../packages/core/src/cache-retention-budget-impact.ts";

const DAY_START = Date.UTC(2026, 5, 10, 12, 0, 0);
const NEXT_UTC_MIDNIGHT = Date.UTC(2026, 5, 11, 0, 0, 0);

test("shows shorter retention exhausting a nearly spent daily limit sooner", async () => {
  const queries = [
    {
      id: "page-1-initial",
      source: "alpha",
      text: "lint",
      page: 1,
      at: DAY_START,
      answer: { ok: true, results: [{ id: "r1" }] },
    },
    {
      id: "page-2-initial",
      source: "alpha",
      text: "lint",
      page: 2,
      at: DAY_START + 100,
      answer: { ok: true, results: [{ id: "r2" }] },
    },
    {
      id: "page-1-repeat",
      source: "alpha",
      text: "lint",
      page: 1,
      at: DAY_START + 1_000,
      answer: { ok: true, results: [{ id: "r1-fresh" }] },
    },
    {
      id: "page-2-repeat",
      source: "alpha",
      text: "lint",
      page: 2,
      at: DAY_START + 1_100,
      answer: { ok: true, results: [{ id: "r2-fresh" }] },
    },
  ];

  const report = await compareCacheRetentionBudgetImpact({
    queries,
    dailyLimits: { alpha: 2 },
    baselineKeepMs: 500,
    candidateKeepMs: 5_000,
  });

  // Shorter retention expires both pages, so the repeat of page 1 hits the limit.
  assert.equal(report.baseline.totalCalls, 2);
  assert.equal(report.baseline.totalCacheHits, 0);
  assert.equal(report.baseline.totalLimitSkips, 2);
  assert.deepEqual(report.baseline.firstUnavailable, {
    index: 2,
    id: "page-1-repeat",
    source: "alpha",
    text: "lint",
    page: 1,
    at: DAY_START + 1_000,
    kind: "limit-reached",
    message: "Daily search limit reached for alpha",
    retryAt: NEXT_UTC_MIDNIGHT,
  });

  // Longer retention serves both repeated pages from cache without extra calls.
  assert.equal(report.candidate.totalCalls, 2);
  assert.equal(report.candidate.totalCacheHits, 2);
  assert.equal(report.candidate.totalLimitSkips, 0);
  assert.equal(report.candidate.firstUnavailable, null);

  assert.deepEqual(report.delta, {
    calls: 0,
    cacheHits: 2,
    limitSkips: -2,
  });
});

test("treats expiry exactly at fetchedAt + keepMs as a miss", async () => {
  const queries = [
    {
      id: "seed",
      source: "alpha",
      text: "format",
      page: 1,
      at: DAY_START,
      answer: { ok: true, results: [{ id: "a" }] },
    },
    {
      id: "just-before-boundary",
      source: "alpha",
      text: "format",
      page: 1,
      at: DAY_START + 999,
      answer: { ok: true, results: [{ id: "b" }] },
    },
    {
      id: "at-boundary",
      source: "alpha",
      text: "format",
      page: 1,
      at: DAY_START + 1_000,
      answer: { ok: true, results: [{ id: "c" }] },
    },
  ];

  const report = await compareCacheRetentionBudgetImpact({
    queries,
    dailyLimits: { alpha: 1 },
    baselineKeepMs: 1_000,
    candidateKeepMs: 1_001,
  });

  // With keepMs=1000, t+999 is a hit and t+1000 is expired (skipped due to limit 1).
  assert.equal(report.baseline.sources[0].calls, 1);
  assert.equal(report.baseline.sources[0].cacheHits, 1);
  assert.equal(report.baseline.sources[0].limitSkips, 1);
  assert.equal(report.baseline.firstUnavailable?.id, "at-boundary");

  // With keepMs=1001, both t+999 and t+1000 are cache hits.
  assert.equal(report.candidate.sources[0].calls, 1);
  assert.equal(report.candidate.sources[0].cacheHits, 2);
  assert.equal(report.candidate.sources[0].limitSkips, 0);
  assert.equal(report.candidate.firstUnavailable, null);
});

test("caches repeated empty results and tracks empty hits separately", async () => {
  const queries = [
    {
      id: "empty-1",
      source: "alpha",
      text: "no-match",
      page: 1,
      at: DAY_START,
      answer: { ok: true, results: [] },
    },
    {
      id: "empty-2",
      source: "alpha",
      text: "no-match",
      page: 1,
      at: DAY_START + 500,
      answer: { ok: true, results: [] },
    },
    {
      id: "empty-3",
      source: "alpha",
      text: "no-match",
      page: 1,
      at: DAY_START + 1_000,
      answer: { ok: true, results: [] },
    },
  ];

  const report = await compareCacheRetentionBudgetImpact({
    queries,
    dailyLimits: { alpha: 2 },
    baselineKeepMs: 500,
    candidateKeepMs: 2_000,
  });

  // Baseline expires on empty-2 and empty-3, exhausting the limit on the 3rd query.
  assert.equal(report.baseline.sources[0].calls, 2);
  assert.equal(report.baseline.sources[0].cacheHits, 0);
  assert.equal(report.baseline.sources[0].emptyHits, 0);
  assert.equal(report.baseline.sources[0].limitSkips, 1);
  assert.equal(report.baseline.firstUnavailable?.id, "empty-3");

  // Candidate keeps the empty result and records 2 empty cache hits.
  assert.equal(report.candidate.sources[0].calls, 1);
  assert.equal(report.candidate.sources[0].cacheHits, 2);
  assert.equal(report.candidate.sources[0].emptyHits, 2);
  assert.equal(report.candidate.sources[0].limitSkips, 0);
  assert.equal(report.candidate.firstUnavailable, null);
});

test("keeps sources independent for cache entries and daily limits", async () => {
  const queries = [
    {
      id: "alpha-1",
      source: "alpha",
      text: "search",
      page: 1,
      at: DAY_START,
      answer: { ok: true, results: [{ id: "a1" }] },
    },
    {
      id: "beta-1",
      source: "beta",
      text: "search",
      page: 1,
      at: DAY_START + 100,
      answer: { ok: true, results: [{ id: "b1" }] },
    },
    {
      id: "alpha-2",
      source: "alpha",
      text: "search",
      page: 1,
      at: DAY_START + 1_000,
      answer: { ok: true, results: [{ id: "a2" }] },
    },
    {
      id: "beta-2",
      source: "beta",
      text: "search",
      page: 1,
      at: DAY_START + 1_100,
      answer: { ok: true, results: [{ id: "b2" }] },
    },
  ];

  const report = await compareCacheRetentionBudgetImpact({
    queries,
    dailyLimits: { alpha: 1, beta: 2 },
    baselineKeepMs: 500,
    candidateKeepMs: 2_000,
  });

  const baseAlpha = report.baseline.sources.find((s) => s.source === "alpha");
  const baseBeta = report.baseline.sources.find((s) => s.source === "beta");
  assert.equal(baseAlpha.calls, 1);
  assert.equal(baseAlpha.limitSkips, 1);
  assert.equal(baseAlpha.firstUnavailable?.id, "alpha-2");

  // Beta still has budget even after alpha is skipped.
  assert.equal(baseBeta.calls, 2);
  assert.equal(baseBeta.limitSkips, 0);
  assert.equal(baseBeta.firstUnavailable, null);

  // Candidate keeps both sources in cache.
  const candAlpha = report.candidate.sources.find((s) => s.source === "alpha");
  const candBeta = report.candidate.sources.find((s) => s.source === "beta");
  assert.equal(candAlpha.calls, 1);
  assert.equal(candAlpha.cacheHits, 1);
  assert.equal(candAlpha.limitSkips, 0);
  assert.equal(candBeta.calls, 1);
  assert.equal(candBeta.cacheHits, 1);
  assert.equal(candBeta.limitSkips, 0);
});

test("resets daily limits at the next UTC midnight", async () => {
  const queries = [
    {
      id: "before-midnight",
      source: "alpha",
      text: "deploy",
      page: 1,
      at: NEXT_UTC_MIDNIGHT - 2_000,
      answer: { ok: true, results: [{ id: "d1" }] },
    },
    {
      id: "skipped-before-reset",
      source: "alpha",
      text: "deploy",
      page: 1,
      at: NEXT_UTC_MIDNIGHT - 1_000,
      answer: { ok: true, results: [{ id: "d2" }] },
    },
    {
      id: "at-utc-reset",
      source: "alpha",
      text: "deploy",
      page: 1,
      at: NEXT_UTC_MIDNIGHT,
      answer: { ok: true, results: [{ id: "d3" }] },
    },
  ];

  const report = await compareCacheRetentionBudgetImpact({
    queries,
    dailyLimits: { alpha: 1 },
    baselineKeepMs: 500,
    candidateKeepMs: 1_500,
  });

  // Baseline skips at -1000ms, then succeeds at exact UTC midnight reset.
  assert.equal(report.baseline.sources[0].calls, 2);
  assert.equal(report.baseline.sources[0].cacheHits, 0);
  assert.equal(report.baseline.sources[0].limitSkips, 1);
  assert.equal(report.baseline.firstUnavailable?.id, "skipped-before-reset");
  assert.equal(report.baseline.firstUnavailable?.retryAt, NEXT_UTC_MIDNIGHT);

  // Candidate hits cache at -1000ms, then expires at midnight and calls with fresh budget.
  assert.equal(report.candidate.sources[0].calls, 2);
  assert.equal(report.candidate.sources[0].cacheHits, 1);
  assert.equal(report.candidate.sources[0].limitSkips, 0);
  assert.equal(report.candidate.firstUnavailable, null);
});

test("records non-limit failures separately without caching them", async () => {
  const queries = [
    {
      id: "offline-1",
      source: "alpha",
      text: "tests",
      page: 1,
      at: DAY_START,
      answer: { ok: false, kind: "offline", message: "No connection" },
    },
    {
      id: "offline-2",
      source: "alpha",
      text: "tests",
      page: 1,
      at: DAY_START + 100,
      answer: { ok: true, results: [{ id: "ok" }] },
    },
  ];

  const report = await compareCacheRetentionBudgetImpact({
    queries,
    dailyLimits: { alpha: 1 },
    baselineKeepMs: 5_000,
    candidateKeepMs: 5_000,
  });

  assert.equal(report.baseline.sources[0].calls, 1);
  assert.equal(report.baseline.sources[0].otherFailures, 1);
  assert.equal(report.baseline.sources[0].limitSkips, 1);
  assert.equal(report.baseline.firstUnavailable?.id, "offline-1");
  assert.equal(report.baseline.firstUnavailable?.kind, "offline");
});

test("counts upstream limit failures as calls and other failures", async () => {
  const report = await compareCacheRetentionBudgetImpact({
    queries: [
      {
        id: "upstream-rate-limit",
        source: "alpha",
        text: "tests",
        at: DAY_START,
        answer: {
          ok: false,
          kind: "limit-reached",
          message: "Upstream 429",
          retryAt: DAY_START + 5_000,
        },
      },
    ],
    dailyLimits: { alpha: 5 },
    baselineKeepMs: 100,
    candidateKeepMs: 200,
  });

  for (const run of [report.baseline, report.candidate]) {
    assert.equal(run.totalCalls, 1);
    assert.equal(run.totalLimitSkips, 0);
    assert.deepEqual(run.sources[0], {
      source: "alpha",
      dailyLimit: 5,
      queries: 1,
      calls: 1,
      cacheHits: 0,
      emptyHits: 0,
      limitSkips: 0,
      otherFailures: 1,
      firstUnavailable: {
        index: 0,
        id: "upstream-rate-limit",
        source: "alpha",
        text: "tests",
        at: DAY_START,
        kind: "limit-reached",
        message: "Upstream 429",
        retryAt: DAY_START + 5_000,
      },
    });
  }
  assert.deepEqual(report.delta, { calls: 0, cacheHits: 0, limitSkips: 0 });
});

test("rejects invalid replay options and does not mutate synthetic answers", async () => {
  await assert.rejects(
    () =>
      compareCacheRetentionBudgetImpact({
        queries: [],
        dailyLimits: {},
        baselineKeepMs: -1,
        candidateKeepMs: 100,
      }),
    RangeError,
  );

  await assert.rejects(
    () =>
      compareCacheRetentionBudgetImpact({
        queries: [
          { source: "alpha", text: "a", at: 200 },
          { source: "alpha", text: "a", at: 100 },
        ],
        dailyLimits: { alpha: 1 },
        baselineKeepMs: 100,
        candidateKeepMs: 200,
      }),
    RangeError,
  );

  await assert.rejects(
    () =>
      compareCacheRetentionBudgetImpact({
        queries: [],
        dailyLimits: { alpha: 1.5 },
        baselineKeepMs: 100,
        candidateKeepMs: 200,
      }),
    RangeError,
  );

  const synthetic = { ok: true, results: [{ id: "orig" }] };
  const report = await compareCacheRetentionBudgetImpact({
    queries: [{ source: "alpha", text: "a", at: DAY_START, answer: synthetic }],
    dailyLimits: { alpha: 1 },
    baselineKeepMs: 100,
    candidateKeepMs: 200,
  });
  assert.deepEqual(synthetic, { ok: true, results: [{ id: "orig" }] });
  assert.equal(Object.isFrozen(report), true);
  assert.equal(Object.isFrozen(report.baseline), true);
  assert.equal(Object.isFrozen(report.candidate), true);
});
