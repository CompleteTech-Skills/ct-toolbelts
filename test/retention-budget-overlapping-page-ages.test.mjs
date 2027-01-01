import test from "node:test";
import assert from "node:assert/strict";
import { createSearchCache } from "../packages/core/src/search-cache.ts";
import { compareCacheRetentionBudgetImpact } from "../packages/core/src/cache-retention-budget-impact.ts";
import { summarizeCacheResultAges } from "../packages/core/src/cache-result-age-summary.ts";
import { summarizeMixedAgePageOverlaps } from "../packages/core/src/cache-mixed-age-page-overlap.ts";

const DAY_ONE = Date.UTC(2026, 5, 10, 10);
const RESET = Date.UTC(2026, 5, 11);
const SHORT_KEEP_MS = 2 * 60 * 1000;
const LONG_KEEP_MS = 5 * 60 * 1000;

function memoryFile() {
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

const query = (source, page, at, id) => ({
  id,
  source,
  text: "same timestamped query",
  page,
  at,
});

const schedule = [
  query("primary", 1, DAY_ONE, "seed-primary-p1"),
  query("primary", 2, DAY_ONE + 60_000, "seed-primary-p2"),
  query("primary", 1, DAY_ONE + 180_000, "same-day-primary-p1"),
  query("primary", 2, DAY_ONE + 180_000, "same-day-primary-p2"),
  query("primary", 2, RESET, "reset-primary-p2"),
  query("independent", 1, RESET, "reset-independent-p1"),
];

const answers = {
  "seed-primary-p1": ["shared", "shared", "old-one"],
  "seed-primary-p2": ["shared", "old-two"],
  "same-day-primary-p1": ["shared", "new-one"],
  "same-day-primary-p2": ["new-two"],
  "reset-primary-p2": ["shared", "reset-two"],
  "reset-independent-p1": ["shared", "independent-one"],
};

async function runWithRetention(keepMs) {
  let now = DAY_ONE;
  const cache = createSearchCache({ file: memoryFile(), now: () => now });
  const calls = [];
  const records = [];
  for (const step of schedule) {
    now = step.at;
    const answer = await cache.search(
      step.source,
      { text: step.text, page: step.page },
      {
        saveToDisk: false,
        keepMs,
        dailyLimit: step.source === "primary" ? 3 : 1,
      },
      async () => {
        calls.push({ id: step.id, source: step.source, at: now });
        return { ok: true, results: answers[step.id].map((id) => ({ id })) };
      },
    );
    records.push({ ...step, answer });
  }
  return { calls, records };
}

function identities(answer) {
  return answer.ok ? answer.results.map(({ id }) => id) : [];
}

function overlapFor(records, at) {
  const selected = records.filter((record) => record.at === at);
  const ages = summarizeCacheResultAges(
    selected.map(({ source, page, answer }) => ({ source, page, answer })),
    at,
  );
  return summarizeMixedAgePageOverlaps(
    ages,
    selected.map(({ source, page, answer }) => ({
      source,
      page,
      identities: identities(answer),
    })),
  );
}

test("retention budget replay matches overlapping page ages and calls across reset", async () => {
  const short = await runWithRetention(SHORT_KEEP_MS);
  const long = await runWithRetention(LONG_KEEP_MS);

  const shortSameDay = short.records.slice(2, 4).map(({ answer }) => answer);
  assert.equal(shortSameDay[0].ok, true);
  assert.equal(shortSameDay[0].fromCache, undefined);
  assert.equal(shortSameDay[0].fetchedAt, DAY_ONE + 180_000);
  assert.deepEqual(shortSameDay[1], {
    ok: false,
    kind: "limit-reached",
    message: "Daily search limit reached for primary",
    retryAt: RESET,
  });
  assert.equal(short.calls.length, 5);
  assert.deepEqual(
    short.calls.slice(0, 3).map(({ id }) => id),
    ["seed-primary-p1", "seed-primary-p2", "same-day-primary-p1"],
  );

  const longSameDay = long.records.slice(2, 4).map(({ answer }) => answer);
  assert.ok(longSameDay.every((answer) => answer.ok && answer.fromCache));
  assert.equal(longSameDay[0].fetchedAt, DAY_ONE);
  assert.equal(longSameDay[1].fetchedAt, DAY_ONE + 60_000);
  assert.equal(long.calls.length, 4);

  const shortOverlap = overlapFor(short.records.slice(2, 4), DAY_ONE + 180_000);
  assert.deepEqual(
    shortOverlap.pages.map(({ page, outcome, identityCount }) => ({
      page,
      outcome,
      identityCount,
    })),
    [
      { page: 1, outcome: "success", identityCount: 2 },
      { page: 2, outcome: "skipped", identityCount: 0 },
    ],
  );
  assert.deepEqual(shortOverlap.overlaps, []);

  const longOverlap = overlapFor(long.records.slice(2, 4), DAY_ONE + 180_000);
  assert.deepEqual(
    longOverlap.overlaps.map(({ identity, kind, withinResponse }) => ({
      identity,
      kind,
      withinResponse,
    })),
    [{ identity: "shared", kind: "different-age-pages", withinResponse: true }],
  );
  assert.deepEqual(
    longOverlap.overlaps[0].occurrences.map(({ page, count }) => ({
      page,
      count,
    })),
    [
      { page: 1, count: 2 },
      { page: 2, count: 1 },
    ],
  );

  for (const run of [short, long]) {
    const resetRecords = run.records.slice(4);
    assert.equal(resetRecords[0].answer.ok, true);
    assert.equal(resetRecords[0].answer.fetchedAt, RESET);
    assert.equal(resetRecords[1].answer.ok, true);
    assert.equal(resetRecords[1].answer.fetchedAt, RESET);
    const resetOverlap = overlapFor(resetRecords, RESET);
    assert.deepEqual(
      resetOverlap.pages.map(({ source, page, outcome }) => ({
        source,
        page,
        outcome,
      })),
      [
        { source: "independent", page: 1, outcome: "success" },
        { source: "primary", page: 2, outcome: "success" },
      ],
    );
  }

  const impact = await compareCacheRetentionBudgetImpact({
    queries: schedule.map((step) => ({
      ...step,
      answer: { ok: true, results: answers[step.id].map((id) => ({ id })) },
    })),
    dailyLimits: { primary: 3, independent: 1 },
    baselineKeepMs: SHORT_KEEP_MS,
    candidateKeepMs: LONG_KEEP_MS,
  });
  assert.equal(impact.baseline.totalCalls, short.calls.length);
  assert.equal(impact.candidate.totalCalls, long.calls.length);
  assert.deepEqual(
    impact.baseline.sources.map(({ source, calls, cacheHits, limitSkips }) => ({
      source,
      calls,
      cacheHits,
      limitSkips,
    })),
    [
      { source: "independent", calls: 1, cacheHits: 0, limitSkips: 0 },
      { source: "primary", calls: 4, cacheHits: 0, limitSkips: 1 },
    ],
  );
  assert.deepEqual(
    impact.candidate.sources.map(
      ({ source, calls, cacheHits, limitSkips }) => ({
        source,
        calls,
        cacheHits,
        limitSkips,
      }),
    ),
    [
      { source: "independent", calls: 1, cacheHits: 0, limitSkips: 0 },
      { source: "primary", calls: 3, cacheHits: 2, limitSkips: 0 },
    ],
  );
  assert.equal(impact.baseline.firstUnavailable?.id, "same-day-primary-p2");
  assert.deepEqual(impact.delta, { calls: -1, cacheHits: 2, limitSkips: -1 });
});
