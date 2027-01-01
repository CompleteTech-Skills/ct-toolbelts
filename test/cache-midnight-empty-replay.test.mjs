import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareCacheRetentionBudgetImpact } from "../packages/core/src/cache-retention-budget-impact.ts";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const MIDNIGHT = Date.UTC(2027, 0, 1);
const ALPHA = "fixture-alpha";
const BETA = "fixture-beta";
const EMPTY_PAGE = { text: "synthetic replay", limit: 10, page: 2 };
const PAGE = (page) => ({ text: "synthetic replay", limit: 10, page });
const BEFORE_KEEP_MS = 59_000;
const AFTER_KEEP_MS = 61_000;
const DAILY_LIMITS = { [ALPHA]: 2, [BETA]: 1 };

const queries = [
  {
    id: "alpha-page-one-before-reset",
    source: ALPHA,
    text: "synthetic replay",
    limit: 10,
    page: 1,
    at: MIDNIGHT - 120_000,
    answer: { ok: true, results: ["alpha-page-1"] },
  },
  {
    id: "alpha-empty-page-last-counted-before-reset",
    source: ALPHA,
    text: "synthetic replay",
    limit: 10,
    page: 2,
    at: MIDNIGHT - 60_000,
    answer: { ok: true, results: [] },
  },
  {
    id: "alpha-repeat-empty-page-before-reset",
    source: ALPHA,
    text: "synthetic replay",
    limit: 10,
    page: 2,
    at: MIDNIGHT - 500,
    answer: { ok: true, results: ["unexpected-alpha-empty-refetch"] },
  },
  {
    id: "alpha-different-page-before-reset",
    source: ALPHA,
    text: "synthetic replay",
    limit: 10,
    page: 3,
    at: MIDNIGHT - 100,
    answer: { ok: true, results: ["unexpected-alpha-page-3"] },
  },
  {
    id: "alpha-repeat-empty-page-after-reset",
    source: ALPHA,
    text: "synthetic replay",
    limit: 10,
    page: 2,
    at: MIDNIGHT,
    answer: { ok: true, results: ["alpha-empty-page-day-2"] },
  },
  {
    id: "alpha-different-page-after-reset",
    source: ALPHA,
    text: "synthetic replay",
    limit: 10,
    page: 3,
    at: MIDNIGHT + 1,
    answer: { ok: true, results: ["alpha-page-3-day-2"] },
  },
  {
    id: "beta-independent-opportunity-after-reset",
    source: BETA,
    text: "unrelated source query",
    page: 1,
    at: MIDNIGHT + 2,
    answer: { ok: true, results: ["beta-day-2"] },
  },
];

async function temporaryCachePath(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "cache-midnight-empty-replay-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return join(root, "cache.json");
}

async function replayWithReopenedDiskCache(t, keepMs) {
  const cachePath = await temporaryCachePath(t);
  const policy = (source) => ({
    saveToDisk: true,
    keepMs,
    dailyLimit: DAILY_LIMITS[source],
  });
  const calls = { [ALPHA]: 0, [BETA]: 0 };
  const observed = [];

  for (const query of queries) {
    let now = query.at;
    const cache = createSearchCache({
      file: nodeCacheFile(cachePath),
      now: () => now,
    });
    const result = await cache.search(
      query.source,
      {
        text: query.text,
        ...(query.limit === undefined ? {} : { limit: query.limit }),
        ...(query.page === undefined ? {} : { page: query.page }),
      },
      policy(query.source),
      async () => {
        calls[query.source]++;
        return structuredClone(query.answer);
      },
    );
    observed.push(result);
    // A new handle with its own injected clock is used at every boundary.
    now = query.at;
  }
  return { calls, observed };
}

test("retention budget replay matches reopened empty-page caches across UTC midnight", async (t) => {
  const report = await compareCacheRetentionBudgetImpact({
    queries,
    dailyLimits: DAILY_LIMITS,
    baselineKeepMs: BEFORE_KEEP_MS,
    candidateKeepMs: AFTER_KEEP_MS,
  });

  assert.deepEqual(report.baseline, {
    keepMs: BEFORE_KEEP_MS,
    firstUnavailable: {
      index: 2,
      id: "alpha-repeat-empty-page-before-reset",
      source: ALPHA,
      text: "synthetic replay",
      page: 2,
      at: MIDNIGHT - 500,
      kind: "limit-reached",
      message: `Daily search limit reached for ${ALPHA}`,
      retryAt: MIDNIGHT,
    },
    totalCalls: 5,
    totalCacheHits: 0,
    totalLimitSkips: 2,
    sources: [
      {
        source: ALPHA,
        dailyLimit: 2,
        queries: 6,
        calls: 4,
        cacheHits: 0,
        emptyHits: 0,
        limitSkips: 2,
        otherFailures: 0,
        firstUnavailable: {
          index: 2,
          id: "alpha-repeat-empty-page-before-reset",
          source: ALPHA,
          text: "synthetic replay",
          page: 2,
          at: MIDNIGHT - 500,
          kind: "limit-reached",
          message: `Daily search limit reached for ${ALPHA}`,
          retryAt: MIDNIGHT,
        },
      },
      {
        source: BETA,
        dailyLimit: 1,
        queries: 1,
        calls: 1,
        cacheHits: 0,
        emptyHits: 0,
        limitSkips: 0,
        otherFailures: 0,
        firstUnavailable: null,
      },
    ],
  });

  assert.deepEqual(report.candidate, {
    keepMs: AFTER_KEEP_MS,
    firstUnavailable: {
      index: 3,
      id: "alpha-different-page-before-reset",
      source: ALPHA,
      text: "synthetic replay",
      page: 3,
      at: MIDNIGHT - 100,
      kind: "limit-reached",
      message: `Daily search limit reached for ${ALPHA}`,
      retryAt: MIDNIGHT,
    },
    totalCalls: 4,
    totalCacheHits: 2,
    totalLimitSkips: 1,
    sources: [
      {
        source: ALPHA,
        dailyLimit: 2,
        queries: 6,
        calls: 3,
        cacheHits: 2,
        emptyHits: 2,
        limitSkips: 1,
        otherFailures: 0,
        firstUnavailable: {
          index: 3,
          id: "alpha-different-page-before-reset",
          source: ALPHA,
          text: "synthetic replay",
          page: 3,
          at: MIDNIGHT - 100,
          kind: "limit-reached",
          message: `Daily search limit reached for ${ALPHA}`,
          retryAt: MIDNIGHT,
        },
      },
      {
        source: BETA,
        dailyLimit: 1,
        queries: 1,
        calls: 1,
        cacheHits: 0,
        emptyHits: 0,
        limitSkips: 0,
        otherFailures: 0,
        firstUnavailable: null,
      },
    ],
  });
  assert.deepEqual(report.delta, { calls: -1, cacheHits: 2, limitSkips: -1 });

  const before = await replayWithReopenedDiskCache(t, BEFORE_KEEP_MS);
  assert.deepEqual(before.calls, { [ALPHA]: 4, [BETA]: 1 });
  assert.deepEqual(
    before.observed.map((result) =>
      result.ok
        ? {
            ok: true,
            fromCache: result.fromCache === true,
            results: result.results,
          }
        : { ok: false, kind: result.kind, retryAt: result.retryAt },
    ),
    [
      { ok: true, fromCache: false, results: ["alpha-page-1"] },
      { ok: true, fromCache: false, results: [] },
      { ok: false, kind: "limit-reached", retryAt: MIDNIGHT },
      { ok: false, kind: "limit-reached", retryAt: MIDNIGHT },
      { ok: true, fromCache: false, results: ["alpha-empty-page-day-2"] },
      { ok: true, fromCache: false, results: ["alpha-page-3-day-2"] },
      { ok: true, fromCache: false, results: ["beta-day-2"] },
    ],
  );

  const after = await replayWithReopenedDiskCache(t, AFTER_KEEP_MS);
  assert.deepEqual(after.calls, { [ALPHA]: 3, [BETA]: 1 });
  assert.deepEqual(
    after.observed.map((result) =>
      result.ok
        ? {
            ok: true,
            fromCache: result.fromCache === true,
            results: result.results,
          }
        : { ok: false, kind: result.kind, retryAt: result.retryAt },
    ),
    [
      { ok: true, fromCache: false, results: ["alpha-page-1"] },
      { ok: true, fromCache: false, results: [] },
      { ok: true, fromCache: true, results: [] },
      { ok: false, kind: "limit-reached", retryAt: MIDNIGHT },
      { ok: true, fromCache: true, results: [] },
      { ok: true, fromCache: false, results: ["alpha-page-3-day-2"] },
      { ok: true, fromCache: false, results: ["beta-day-2"] },
    ],
  );
});
