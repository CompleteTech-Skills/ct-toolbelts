import test from "node:test";
import assert from "node:assert/strict";
import { createSearchCache } from "../packages/core/src/search-cache.ts";
import { summarizeCacheResultAges } from "../packages/core/src/cache-result-age-summary.ts";

function memoryFile() {
  let text;
  return {
    async read() {
      return text;
    },
    async replace(value) {
      text = value;
    },
  };
}

test("page ages stay truthful through a backward clock step and recovery", async () => {
  const dayStart = Date.UTC(2026, 11, 30);
  const midnight = dayStart + 24 * 60 * 60 * 1000;
  let now = midnight - 10_000;
  let alphaRequests = 0;
  let betaRequests = 0;
  let quotaRequests = 0;
  const cache = createSearchCache({ file: memoryFile(), now: () => now });
  const policy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 10 };

  const alphaPageOne = await cache.search(
    "alpha",
    { text: "synthetic query", page: 1 },
    policy,
    async () => {
      alphaRequests++;
      return { ok: true, results: ["alpha one"] };
    },
  );
  const betaPageOne = await cache.search(
    "beta",
    { text: "synthetic query", page: 1 },
    policy,
    async () => {
      betaRequests++;
      return { ok: true, results: ["beta one"] };
    },
  );

  now += 5_000;
  const alphaPageTwo = await cache.search(
    "alpha",
    { text: "synthetic query", page: 2 },
    policy,
    async () => {
      alphaRequests++;
      return { ok: true, results: [] };
    },
  );
  assert.equal(alphaPageTwo.results.length, 0);

  // The retained page-two answer is now in the future relative to local time.
  now -= 3_000;
  const retainedSummary = summarizeCacheResultAges(
    [
      { source: "alpha", page: 1, answer: alphaPageOne },
      { source: "alpha", page: 2, answer: alphaPageTwo },
      { source: "beta", page: 1, answer: betaPageOne },
    ],
    now,
  );
  const alphaRetained = retainedSummary.sources.find(
    (source) => source.source === "alpha",
  );
  const betaRetained = retainedSummary.sources.find(
    (source) => source.source === "beta",
  );
  assert.equal(retainedSummary.pages[1].fetchedAt, null);
  assert.equal(retainedSummary.pages[1].ageMs, null);
  assert.equal(alphaRetained.oldestFetchedAt, null);
  assert.equal(alphaRetained.newestFetchedAt, null);
  assert.equal(alphaRetained.ageMs, null);
  assert.equal(betaRetained.ageMs, 2_000);
  assert.equal(
    retainedSummary.pages.every(
      (page) => page.ageMs === null || page.ageMs >= 0,
    ),
    true,
  );

  // A fresh cache query cannot reuse the future page; it fetches at the new time.
  const recoveredPageTwo = await cache.search(
    "alpha",
    { text: "synthetic query", page: 2 },
    policy,
    async () => {
      alphaRequests++;
      return { ok: true, results: ["alpha recovered"] };
    },
  );
  assert.equal(recoveredPageTwo.fromCache, undefined);
  assert.equal(recoveredPageTwo.fetchedAt, now);
  const freshSummary = summarizeCacheResultAges(
    [
      { source: "alpha", page: 1, answer: alphaPageOne },
      { source: "alpha", page: 2, answer: recoveredPageTwo },
      { source: "beta", page: 1, answer: betaPageOne },
    ],
    now,
  );
  assert.equal(
    freshSummary.sources.find((source) => source.source === "alpha").ageMs,
    2_000,
  );
  assert.equal(freshSummary.pages[1].ageMs, 0);

  const quotaPolicy = { ...policy, dailyLimit: 1 };
  const firstQuotaResult = await cache.search(
    "quota",
    { text: "first quota query", page: 1 },
    quotaPolicy,
    async () => {
      quotaRequests++;
      return { ok: true, results: ["quota result"] };
    },
  );
  assert.equal(firstQuotaResult.ok, true);
  const limited = await cache.search(
    "quota",
    { text: "second quota query", page: 1 },
    quotaPolicy,
    async () => {
      quotaRequests++;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.equal(limited.kind, "limit-reached");
  assert.equal(limited.retryAt, midnight);
  assert.deepEqual(
    summarizeCacheResultAges(
      [{ source: "quota", page: 1, answer: limited }],
      now,
    ).pages[0].retryAt,
    midnight,
  );

  // Once the clock catches up to UTC midnight, the quota request can run.
  now = midnight;
  const afterCatchUp = await cache.search(
    "quota",
    { text: "second quota query", page: 1 },
    quotaPolicy,
    async () => {
      quotaRequests++;
      return { ok: true, results: ["quota recovered"] };
    },
  );
  assert.equal(afterCatchUp.ok, true);
  assert.equal(afterCatchUp.fetchedAt, midnight);
  assert.deepEqual(
    { alphaRequests, betaRequests, quotaRequests },
    { alphaRequests: 3, betaRequests: 1, quotaRequests: 2 },
  );
});
