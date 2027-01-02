import test from "node:test";
import assert from "node:assert/strict";
import { explainCacheHitRefreshDue } from "../packages/core/src/cache-hit-refresh-due.ts";
import { compareCacheRetentionBudgetImpact } from "../packages/core/src/cache-retention-budget-impact.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const SOURCE = "fixture-pages";
const OTHER_SOURCE = "fixture-independent";
const START = Date.UTC(2026, 11, 30, 12);
const OLD_POLICY = { saveToDisk: false, keepMs: 20_000, dailyLimit: 4 };
const CURRENT_POLICY = { ...OLD_POLICY, keepMs: 5_000 };
const OTHER_POLICY = { saveToDisk: false, keepMs: 20_000, dailyLimit: 4 };

function memoryFile() {
  let contents;
  return {
    read: async () => contents,
    replace: async (next) => {
      contents = next;
    },
  };
}

function answer(page, results = [{ page }]) {
  return { ok: true, results, page, more: page < 3 };
}

async function replay(order) {
  let now = START;
  const calls = [];
  const cache = createSearchCache({ file: memoryFile(), now: () => now });
  const fetch = (source, page) => async () => {
    calls.push({ source, page });
    return answer(page, page === 3 ? [] : [{ source, page, refreshed: true }]);
  };
  const search = (source, page, policy) =>
    cache.search(
      source,
      { text: "same recorded query", page },
      policy,
      fetch(source, page),
    );

  const saved = [];
  for (const [page, at, results] of [
    [1, START, [{ source: SOURCE, page: 1 }]],
    [2, START + 7_000, [{ source: SOURCE, page: 2 }]],
    [3, START + 9_000, []],
  ]) {
    now = at;
    saved.push(
      await search(SOURCE, page, OLD_POLICY).then((result) => ({
        source: SOURCE,
        page,
        answer: result,
      })),
    );
    assert.equal(saved.at(-1).answer.ok, true);
    assert.equal(saved.at(-1).answer.results.length, results.length);
  }
  assert.equal(calls.length, 3);

  now = START + 11_000;
  const advice = explainCacheHitRefreshDue({
    entries: saved.map(({ source, page, answer: result }) => ({
      source,
      page,
      answer: { ...result, fromCache: true },
    })),
    originalPolicy: OLD_POLICY,
    currentPolicy: CURRENT_POLICY,
    now: () => now,
  });
  assert.equal(advice.effectiveKeepMs, CURRENT_POLICY.keepMs);
  assert.deepEqual(
    advice.pages.map(({ status, wouldReuse }) => ({ status, wouldReuse })),
    [
      { status: "cached-expired", wouldReuse: false },
      { status: "cached-fresh", wouldReuse: true },
      { status: "cached-fresh", wouldReuse: true },
    ],
  );
  assert.equal(advice.pages[2].empty, true);

  // Three saved requests leave one daily slot. Page 4 has no saved answer;
  // whichever request arrives first claims the slot, while the due page itself
  // is only actually requested if the budget still permits it.
  const outcomes = [];
  for (const page of order)
    outcomes.push(await search(SOURCE, page, CURRENT_POLICY));
  const repeated = await search(SOURCE, order[0], CURRENT_POLICY);
  const independent = await search(OTHER_SOURCE, 1, OTHER_POLICY);
  const hit = await search(SOURCE, 2, CURRENT_POLICY);
  return { calls, outcomes, repeated, independent, hit, advice };
}

test("refresh advice at the final budget slot follows both page orders", async (t) => {
  await t.test(
    "due page claims the slot, then the uncached page is named as skipped",
    async () => {
      const run = await replay([1, 4]);
      assert.equal(run.calls.length, 5); // three saved, one due refresh, one independent source
      assert.deepEqual(run.calls.slice(3), [
        { source: SOURCE, page: 1 },
        { source: OTHER_SOURCE, page: 1 },
      ]);
      assert.equal(run.outcomes.filter((result) => !result.ok).length, 1);
      assert.equal(run.outcomes[0].ok, true);
      assert.equal(run.outcomes[0].fromCache, undefined);
      assert.deepEqual(run.outcomes[1], {
        ok: false,
        kind: "limit-reached",
        message: `Daily search limit reached for ${SOURCE}`,
        retryAt: Date.UTC(2026, 11, 31),
      });
      assert.equal(run.repeated.fromCache, true);
      assert.equal(run.hit.fromCache, true);
      assert.equal(run.independent.ok, true);
      assert.equal(run.calls.length, 5);
    },
  );

  await t.test(
    "uncached page claims the slot and the due page is skipped",
    async () => {
      const run = await replay([4, 1]);
      assert.equal(run.calls.length, 5); // three saved, one page 4 request, one independent source
      assert.deepEqual(run.calls.slice(3), [
        { source: SOURCE, page: 4 },
        { source: OTHER_SOURCE, page: 1 },
      ]);
      assert.equal(run.outcomes.filter((result) => !result.ok).length, 1);
      assert.equal(run.outcomes[0].ok, true);
      assert.deepEqual(run.outcomes[1], {
        ok: false,
        kind: "limit-reached",
        message: `Daily search limit reached for ${SOURCE}`,
        retryAt: Date.UTC(2026, 11, 31),
      });
      assert.equal(run.advice.pages[0].status, "cached-expired");
      assert.equal(run.advice.pages[0].wouldReuse, false);
      assert.equal(run.repeated.fromCache, true);
      assert.equal(run.hit.fromCache, true);
      assert.equal(run.independent.ok, true);
      assert.equal(run.calls.length, 5);
    },
  );

  const comparison = await compareCacheRetentionBudgetImpact({
    queries: [
      {
        source: SOURCE,
        text: "retention comparison",
        page: 1,
        at: START,
        answer: answer(1),
      },
      {
        source: SOURCE,
        text: "retention comparison",
        page: 1,
        at: START + 6_000,
        answer: answer(1, [{ refreshed: true }]),
      },
      {
        source: SOURCE,
        text: "retention comparison",
        page: 1,
        at: START + 7_000,
      },
    ],
    dailyLimits: { [SOURCE]: 2 },
    baselineKeepMs: 20_000,
    candidateKeepMs: 5_000,
  });
  assert.deepEqual(
    [
      comparison.baseline.totalCalls,
      comparison.baseline.totalCacheHits,
      comparison.baseline.totalLimitSkips,
    ],
    [1, 2, 0],
  );
  assert.deepEqual(
    [
      comparison.candidate.totalCalls,
      comparison.candidate.totalCacheHits,
      comparison.candidate.totalLimitSkips,
    ],
    [2, 1, 0],
  );
  assert.deepEqual(comparison.delta, {
    calls: 1,
    cacheHits: -1,
    limitSkips: 0,
  });
});
