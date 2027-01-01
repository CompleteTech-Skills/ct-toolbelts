import test from "node:test";
import assert from "node:assert/strict";
import { createCacheRepeatSavings } from "../packages/core/src/cache-repeat-savings.ts";
import { compareCacheRetentionBudgetImpact } from "../packages/core/src/cache-retention-budget-impact.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const START = Date.UTC(2026, 11, 30, 12);
const NEXT_UTC_MIDNIGHT = Date.UTC(2026, 11, 31);
const queries = [
  {
    id: "first-good-page",
    source: "primary",
    text: "changing response",
    page: 1,
    at: START,
    answer: { ok: true, results: [{ id: "good-page" }] },
  },
  {
    id: "next-response-fails",
    source: "primary",
    text: "changing response",
    page: 1,
    at: START + 1_000,
    answer: { ok: false, kind: "offline", message: "synthetic outage" },
  },
  {
    id: "competing-query",
    source: "primary",
    text: "distinct query",
    page: 1,
    at: START + 1_100,
    answer: { ok: true, results: [{ id: "distinct-page" }] },
  },
  {
    id: "first-page-again",
    source: "primary",
    text: "changing response",
    page: 1,
    at: START + 1_200,
    answer: { ok: true, results: [{ id: "later-page" }] },
  },
  {
    id: "control-first",
    source: "control",
    text: "independent budget",
    page: 1,
    at: START + 1_300,
    answer: { ok: true, results: [{ id: "control-page" }] },
  },
  {
    id: "control-repeat",
    source: "control",
    text: "independent budget",
    page: 1,
    at: START + 1_400,
    answer: { ok: true, results: [{ id: "changed-control" }] },
  },
];

function memoryStore() {
  let contents;
  return {
    async read() {
      return contents;
    },
    async replace(next) {
      contents = next;
    },
  };
}

async function observeRun(keepMs) {
  let now = START;
  const cache = createSearchCache({ file: memoryStore(), now: () => now });
  const observed = createCacheRepeatSavings(cache);
  const answers = [];
  const calls = [];

  for (const query of queries) {
    now = query.at;
    const answer = await observed.search(
      query.source,
      { text: query.text, page: query.page },
      {
        saveToDisk: false,
        keepMs,
        dailyLimit: query.source === "primary" ? 2 : 1,
      },
      async () => {
        calls.push(query.id);
        return structuredClone(query.answer);
      },
    );
    answers.push({ id: query.id, answer });
  }
  return { answers, calls, counts: observed.snapshot().bySource };
}

test("retention replay failure cost matches observed cache savings and source budgets", async () => {
  const report = await compareCacheRetentionBudgetImpact({
    queries,
    dailyLimits: { primary: 2, control: 1 },
    baselineKeepMs: 500,
    candidateKeepMs: 2_000,
  });
  const short = await observeRun(500);
  const long = await observeRun(2_000);

  // At +1000, short retention spends its second primary request on failure.
  // The competing query and the final retry are then both refused. Control has
  // its own one request and serves its repeated page from cache.
  assert.deepEqual(short.calls, [
    "first-good-page",
    "next-response-fails",
    "control-first",
  ]);
  assert.equal(short.answers[1].answer.kind, "offline");
  assert.equal(short.answers[2].answer.kind, "limit-reached");
  assert.equal(short.answers[2].answer.retryAt, NEXT_UTC_MIDNIGHT);
  assert.equal(short.answers[3].answer.kind, "limit-reached");
  assert.equal(short.answers[3].answer.retryAt, NEXT_UTC_MIDNIGHT);
  assert.equal(short.answers[5].answer.fromCache, true);
  assert.deepEqual(short.counts.primary, {
    askInvocations: 2,
    cacheHits: 0,
    limitResponses: 2,
    sharedAnswers: 0,
    ambiguousOutcomes: 0,
  });
  assert.deepEqual(short.counts.control, {
    askInvocations: 1,
    cacheHits: 1,
    limitResponses: 0,
    sharedAnswers: 0,
    ambiguousOutcomes: 0,
  });

  // Long retention reuses the good page at +1000, leaving the final primary
  // request for the distinct query; the last page repeat is another cache hit.
  assert.deepEqual(long.calls, [
    "first-good-page",
    "competing-query",
    "control-first",
  ]);
  assert.equal(long.answers[1].answer.fromCache, true);
  assert.equal(long.answers[2].answer.ok, true);
  assert.equal(long.answers[3].answer.fromCache, true);
  assert.equal(long.answers[5].answer.fromCache, true);
  assert.deepEqual(long.counts.primary, {
    askInvocations: 2,
    cacheHits: 2,
    limitResponses: 0,
    sharedAnswers: 0,
    ambiguousOutcomes: 0,
  });
  assert.deepEqual(long.counts.control, short.counts.control);

  assert.deepEqual(report.baseline.firstUnavailable, {
    index: 1,
    id: "next-response-fails",
    source: "primary",
    text: "changing response",
    page: 1,
    at: START + 1_000,
    kind: "offline",
    message: "synthetic outage",
  });
  assert.deepEqual(report.baseline.sources, [
    {
      source: "control",
      dailyLimit: 1,
      queries: 2,
      calls: 1,
      cacheHits: 1,
      emptyHits: 0,
      limitSkips: 0,
      otherFailures: 0,
      firstUnavailable: null,
    },
    {
      source: "primary",
      dailyLimit: 2,
      queries: 4,
      calls: 2,
      cacheHits: 0,
      emptyHits: 0,
      limitSkips: 2,
      otherFailures: 1,
      firstUnavailable: report.baseline.firstUnavailable,
    },
  ]);
  assert.deepEqual(report.candidate.firstUnavailable, null);
  assert.equal(report.candidate.totalCalls, 3);
  assert.equal(report.candidate.totalCacheHits, 3);
  assert.equal(report.candidate.totalLimitSkips, 0);
  assert.deepEqual(report.candidate.sources, [
    {
      source: "control",
      dailyLimit: 1,
      queries: 2,
      calls: 1,
      cacheHits: 1,
      emptyHits: 0,
      limitSkips: 0,
      otherFailures: 0,
      firstUnavailable: null,
    },
    {
      source: "primary",
      dailyLimit: 2,
      queries: 4,
      calls: 2,
      cacheHits: 2,
      emptyHits: 0,
      limitSkips: 0,
      otherFailures: 0,
      firstUnavailable: null,
    },
  ]);

  // The observed request accounting agrees with both replay runs by source.
  assert.equal(
    short.counts.primary.askInvocations,
    report.baseline.sources[1].calls,
  );
  assert.equal(
    short.counts.primary.cacheHits,
    report.baseline.sources[1].cacheHits,
  );
  assert.equal(
    short.counts.primary.limitResponses,
    report.baseline.sources[1].limitSkips,
  );
  assert.equal(
    long.counts.primary.askInvocations,
    report.candidate.sources[1].calls,
  );
  assert.equal(
    long.counts.primary.cacheHits,
    report.candidate.sources[1].cacheHits,
  );
  assert.equal(
    long.counts.primary.limitResponses,
    report.candidate.sources[1].limitSkips,
  );
});
