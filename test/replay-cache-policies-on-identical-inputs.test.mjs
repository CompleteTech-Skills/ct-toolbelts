import assert from "node:assert/strict";
import test from "node:test";
import { compareCacheRetentionBudgetImpact } from "../packages/core/src/cache-retention-budget-impact.ts";

const midnight = Date.UTC(2027, 0, 2);
const retryAt = midnight + 200;
const first = {
  source: "alpha",
  text: "maps",
  owner: "Team",
  limit: 10,
  page: 1,
};
const second = { ...first, page: 2 };
const wider = { ...first, limit: 20 };
const control = { ...first, source: "beta" };

function deepFreeze(value) {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

const workload = deepFreeze({
  baselineKeepMs: 1_000,
  candidateKeepMs: 5_000,
  dailyLimits: { alpha: 3, beta: 1 },
  queries: [
    {
      ...first,
      at: midnight - 2_000,
      answer: { ok: true, results: [{ id: "one" }] },
    },
    { ...second, at: midnight - 1_900, answer: { ok: true, results: [] } },
    { ...first, owner: "team", at: midnight - 1_800 },
    // The short policy expires each page just as it is requested again.
    { ...first, id: "expired", at: midnight - 1_000 },
    { ...second, at: midnight - 900 },
    { ...second, at: midnight },
    { ...first, at: midnight + 10 },
    {
      ...wider,
      id: "upstream",
      at: midnight + 20,
      answer: {
        ok: false,
        kind: "limit-reached",
        message: "Wait for alpha",
        retryAt,
      },
    },
    { ...control, at: midnight + 30 },
    { ...wider, at: retryAt - 1 },
    { ...wider, at: retryAt },
    { ...control, at: retryAt + 1 },
  ],
});

test("both policies replay the original pages and budgets across the UTC reset", async () => {
  const reference = await compareCacheRetentionBudgetImpact(workload);
  const options = structuredClone(workload);
  const { queries, dailyLimits } = options;
  const pending = compareCacheRetentionBudgetImpact(options);

  queries[0].answer.results.length = 0;
  queries[2].owner = "Team";
  Object.assign(queries[3], {
    id: "changed",
    text: "other",
    page: 3,
    at: midnight - 999,
  });
  queries[7].limit = 10;
  queries[7].answer.message = "Changed";
  queries.pop();
  dailyLimits.alpha = 0;
  dailyLimits.beta = 0;
  options.queries = [];
  options.dailyLimits = {};
  options.baselineKeepMs = 0;
  options.candidateKeepMs = 0;

  const report = await pending;
  assert.deepEqual(report, reference);

  const exhausted = {
    index: 3,
    id: "expired",
    source: "alpha",
    text: "maps",
    page: 1,
    at: midnight - 1_000,
    kind: "limit-reached",
    message: "Daily search limit reached for alpha",
    retryAt: midnight,
  };
  const throttled = {
    index: 7,
    id: "upstream",
    source: "alpha",
    text: "maps",
    page: 1,
    at: midnight + 20,
    kind: "limit-reached",
    message: "Wait for alpha",
    retryAt,
  };
  const beta = {
    source: "beta",
    dailyLimit: 1,
    queries: 2,
    calls: 1,
    cacheHits: 1,
    emptyHits: 1,
    limitSkips: 0,
    otherFailures: 0,
    firstUnavailable: null,
  };
  assert.deepEqual(report.baseline, {
    keepMs: 1_000,
    firstUnavailable: exhausted,
    totalCalls: 7,
    totalCacheHits: 1,
    totalLimitSkips: 4,
    sources: [
      {
        source: "alpha",
        dailyLimit: 3,
        queries: 10,
        calls: 6,
        cacheHits: 0,
        emptyHits: 0,
        limitSkips: 4,
        otherFailures: 1,
        firstUnavailable: exhausted,
      },
      beta,
    ],
  });
  // Only the longer policy has budget left when the retry deadline arrives.
  assert.deepEqual(report.candidate, {
    keepMs: 5_000,
    firstUnavailable: throttled,
    totalCalls: 6,
    totalCacheHits: 5,
    totalLimitSkips: 1,
    sources: [
      {
        source: "alpha",
        dailyLimit: 3,
        queries: 10,
        calls: 5,
        cacheHits: 4,
        emptyHits: 2,
        limitSkips: 1,
        otherFailures: 1,
        firstUnavailable: throttled,
      },
      beta,
    ],
  });
  assert.deepEqual(report.delta, { calls: -1, cacheHits: 4, limitSkips: -3 });
});

test("equal periods preserve empty hits and retry deadlines with zero deltas", async () => {
  const equal = Object.freeze({
    ...workload,
    baselineKeepMs: workload.candidateKeepMs,
  });
  const reference = await compareCacheRetentionBudgetImpact(equal);
  const options = structuredClone(equal);
  const pending = compareCacheRetentionBudgetImpact(options);
  options.queries[1].answer.results.push({ id: "late" });
  options.queries[7].answer.retryAt = midnight;
  options.queries[7].answer.kind = "offline";

  const report = await pending;
  assert.deepEqual(report, reference);
  assert.deepEqual(report.baseline, report.candidate);
  assert.deepEqual(report.delta, { calls: 0, cacheHits: 0, limitSkips: 0 });
});

test("rejects an invalid deadline even if repaired immediately after invocation", async () => {
  const options = structuredClone(workload);
  const answer = options.queries[7].answer;
  answer.retryAt = NaN;
  const pending = compareCacheRetentionBudgetImpact(options);
  answer.retryAt = retryAt;
  await assert.rejects(
    pending,
    /Query at index 7 failure answer retryAt must be finite/,
  );
});
