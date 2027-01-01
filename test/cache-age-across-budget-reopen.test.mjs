import test from "node:test";
import assert from "node:assert/strict";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { summarizeCacheResultAges } from "../packages/core/src/cache-result-age-summary.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

function memoryFile() {
  let text;
  let reads = 0;
  return {
    get reads() {
      return reads;
    },
    async read() {
      reads++;
      return text;
    },
    async replace(value) {
      text = value;
    },
  };
}

function recordingCache(inner, now) {
  const entries = [];
  return {
    entries,
    async search(source, input, policy, ask) {
      const answer = await inner.search(source, input, policy, ask);
      entries.push({
        source,
        page: input.page ?? 1,
        text: input.text,
        at: now(),
        answer,
      });
      return answer;
    },
    async clear() {
      return inner.clear();
    },
  };
}

function fixtureConnector(source, responsesByPage, now) {
  const calls = [];
  return {
    source,
    calls,
    async search(input) {
      const page = input.page ?? 1;
      calls.push({ source, page, text: input.text, at: now() });
      const respond = responsesByPage.get(page);
      assert.ok(respond, `Unexpected request for ${source} page ${page}`);
      return { ok: true, results: respond(calls.length), more: false };
    },
  };
}

test("summarizes cache ages across exhausted budget and cache reopen", async () => {
  const file = memoryFile();
  const start = Date.UTC(2026, 6, 1, 10, 0, 0);
  const expectedRetryAt = Date.UTC(2026, 6, 2);
  const keepMs = 10_000;
  let now = start;

  const alphaPolicy = { saveToDisk: true, keepMs, dailyLimit: 2 };
  const betaPolicy = { saveToDisk: true, keepMs, dailyLimit: 5 };

  const alphaConnector = fixtureConnector(
    "alpha",
    new Map([
      [1, (n) => [{ id: `alpha-p1-${n}` }]],
      [2, () => []],
      [3, (n) => [{ id: `alpha-p3-${n}` }]],
    ]),
    () => now,
  );
  const betaConnector = fixtureConnector(
    "beta",
    new Map([
      [1, (n) => [{ id: `beta-p1-${n}` }]],
      [2, (n) => [{ id: `beta-p2-${n}` }]],
    ]),
    () => now,
  );

  const openSession = () => {
    const rawCache = createSearchCache({ file, now: () => now });
    const cache = recordingCache(rawCache, () => now);
    return {
      cache,
      alpha: createCachedSourceSearch(alphaConnector, cache, alphaPolicy),
      beta: createCachedSourceSearch(betaConnector, cache, betaPolicy),
    };
  };

  // Phase 1: fill two pages at different times (page 2 empty), exhausting alpha.
  const first = openSession();
  const t1 = now;
  const alphaPage1 = await first.alpha.search({ text: "alpha", page: 1 });
  assert.equal(alphaPage1.ok, true);
  assert.equal(alphaPage1.results.length, 1);

  const betaPage1 = await first.beta.search({ text: "beta", page: 1 });
  assert.equal(betaPage1.ok, true);
  assert.equal(betaPage1.results.length, 1);

  now = start + 3_000;
  const t2 = now;
  const alphaPage2 = await first.alpha.search({ text: "alpha", page: 2 });
  assert.equal(alphaPage2.ok, true);
  assert.deepEqual(alphaPage2.results, []);

  const alphaPage3 = await first.alpha.search({ text: "alpha", page: 3 });
  assert.equal(alphaPage3.ok, false);
  assert.equal(alphaPage3.kind, "limit-reached");
  assert.equal(alphaPage3.retryAt, expectedRetryAt);

  now = start + 6_000;
  const t3 = now;
  const betaPage2 = await first.beta.search({ text: "beta", page: 2 });
  assert.equal(betaPage2.ok, true);
  assert.equal(betaPage2.results.length, 1);

  const readsBeforeSummary = file.reads;
  const phase1Summary = summarizeCacheResultAges(first.cache.entries, now);
  assert.equal(file.reads, readsBeforeSummary);
  assert.deepEqual(phase1Summary.pages, [
    {
      source: "alpha",
      page: 1,
      outcome: "success",
      empty: false,
      fromCache: false,
      fetchedAt: t1,
      ageMs: now - t1,
    },
    {
      source: "beta",
      page: 1,
      outcome: "success",
      empty: false,
      fromCache: false,
      fetchedAt: t1,
      ageMs: now - t1,
    },
    {
      source: "alpha",
      page: 2,
      outcome: "success",
      empty: true,
      fromCache: false,
      fetchedAt: t2,
      ageMs: now - t2,
    },
    {
      source: "alpha",
      page: 3,
      outcome: "skipped",
      empty: false,
      fromCache: false,
      fetchedAt: null,
      ageMs: null,
      retryAt: expectedRetryAt,
    },
    {
      source: "beta",
      page: 2,
      outcome: "success",
      empty: false,
      fromCache: false,
      fetchedAt: t3,
      ageMs: 0,
    },
  ]);
  assert.deepEqual(phase1Summary.sources, [
    {
      source: "alpha",
      pageCount: 3,
      successfulCount: 2,
      emptyCount: 1,
      skippedCount: 1,
      oldestFetchedAt: t1,
      newestFetchedAt: t2,
      ageMs: now - t1,
    },
    {
      source: "beta",
      pageCount: 2,
      successfulCount: 2,
      emptyCount: 0,
      skippedCount: 0,
      oldestFetchedAt: t1,
      newestFetchedAt: t3,
      ageMs: now - t1,
    },
  ]);
  assert.equal(alphaConnector.calls.length, 2);
  assert.equal(betaConnector.calls.length, 2);

  // Phase 2: reopen before page 1 expires. Hits keep original fetch times.
  now = start + 8_000;
  const t4 = now;
  const reopenedFresh = openSession();
  const hitAlpha1 = await reopenedFresh.alpha.search({
    text: "alpha",
    page: 1,
  });
  const hitAlpha2 = await reopenedFresh.alpha.search({
    text: "alpha",
    page: 2,
  });
  const skipAlpha3 = await reopenedFresh.alpha.search({
    text: "alpha",
    page: 3,
  });
  const hitBeta1 = await reopenedFresh.beta.search({ text: "beta", page: 1 });
  assert.equal(hitAlpha1.ok, true);
  assert.equal(hitAlpha2.ok, true);
  assert.deepEqual(hitAlpha2.results, []);
  assert.equal(skipAlpha3.ok, false);
  assert.equal(skipAlpha3.kind, "limit-reached");
  assert.equal(skipAlpha3.retryAt, expectedRetryAt);
  assert.equal(hitBeta1.ok, true);

  const phase2Summary = summarizeCacheResultAges(
    reopenedFresh.cache.entries,
    t4,
  );
  assert.deepEqual(phase2Summary.pages, [
    {
      source: "alpha",
      page: 1,
      outcome: "success",
      empty: false,
      fromCache: true,
      fetchedAt: t1,
      ageMs: t4 - t1,
    },
    {
      source: "alpha",
      page: 2,
      outcome: "success",
      empty: true,
      fromCache: true,
      fetchedAt: t2,
      ageMs: t4 - t2,
    },
    {
      source: "alpha",
      page: 3,
      outcome: "skipped",
      empty: false,
      fromCache: false,
      fetchedAt: null,
      ageMs: null,
      retryAt: expectedRetryAt,
    },
    {
      source: "beta",
      page: 1,
      outcome: "success",
      empty: false,
      fromCache: true,
      fetchedAt: t1,
      ageMs: t4 - t1,
    },
  ]);
  assert.deepEqual(phase2Summary.sources, [
    {
      source: "alpha",
      pageCount: 3,
      successfulCount: 2,
      emptyCount: 1,
      skippedCount: 1,
      oldestFetchedAt: t1,
      newestFetchedAt: t2,
      ageMs: t4 - t1,
    },
    {
      source: "beta",
      pageCount: 1,
      successfulCount: 1,
      emptyCount: 0,
      skippedCount: 0,
      oldestFetchedAt: t1,
      newestFetchedAt: t1,
      ageMs: t4 - t1,
    },
  ]);
  assert.equal(alphaConnector.calls.length, 2);
  assert.equal(betaConnector.calls.length, 2);

  // Phase 3: reopen after page 1 expires (t5 - t1 >= keepMs) while page 2 is still fresh.
  now = start + 11_000;
  const t5 = now;
  const reopenedAfterExpiry = openSession();
  const expiredAlpha1 = await reopenedAfterExpiry.alpha.search({
    text: "alpha",
    page: 1,
  });
  const stillCachedAlpha2 = await reopenedAfterExpiry.alpha.search({
    text: "alpha",
    page: 2,
  });
  const refreshedBeta1 = await reopenedAfterExpiry.beta.search({
    text: "beta",
    page: 1,
  });
  const stillCachedBeta2 = await reopenedAfterExpiry.beta.search({
    text: "beta",
    page: 2,
  });
  assert.equal(expiredAlpha1.ok, false);
  assert.equal(expiredAlpha1.kind, "limit-reached");
  assert.equal(expiredAlpha1.retryAt, expectedRetryAt);
  assert.equal(stillCachedAlpha2.ok, true);
  assert.deepEqual(stillCachedAlpha2.results, []);
  assert.equal(refreshedBeta1.ok, true);
  assert.deepEqual(refreshedBeta1.results, [{ id: "beta-p1-3" }]);
  assert.equal(stillCachedBeta2.ok, true);
  assert.deepEqual(stillCachedBeta2.results, [{ id: "beta-p2-2" }]);

  const phase3Summary = summarizeCacheResultAges(
    reopenedAfterExpiry.cache.entries,
    t5,
  );
  assert.deepEqual(phase3Summary.pages, [
    {
      source: "alpha",
      page: 1,
      outcome: "skipped",
      empty: false,
      fromCache: false,
      fetchedAt: null,
      ageMs: null,
      retryAt: expectedRetryAt,
    },
    {
      source: "alpha",
      page: 2,
      outcome: "success",
      empty: true,
      fromCache: true,
      fetchedAt: t2,
      ageMs: t5 - t2,
    },
    {
      source: "beta",
      page: 1,
      outcome: "success",
      empty: false,
      fromCache: false,
      fetchedAt: t5,
      ageMs: 0,
    },
    {
      source: "beta",
      page: 2,
      outcome: "success",
      empty: false,
      fromCache: true,
      fetchedAt: t3,
      ageMs: t5 - t3,
    },
  ]);
  assert.deepEqual(phase3Summary.sources, [
    {
      source: "alpha",
      pageCount: 2,
      successfulCount: 1,
      emptyCount: 1,
      skippedCount: 1,
      oldestFetchedAt: t2,
      newestFetchedAt: t2,
      ageMs: t5 - t2,
    },
    {
      source: "beta",
      pageCount: 2,
      successfulCount: 2,
      emptyCount: 0,
      skippedCount: 0,
      oldestFetchedAt: t3,
      newestFetchedAt: t5,
      ageMs: t5 - t3,
    },
  ]);

  assert.deepEqual(alphaConnector.calls, [
    { source: "alpha", page: 1, text: "alpha", at: t1 },
    { source: "alpha", page: 2, text: "alpha", at: t2 },
  ]);
  assert.deepEqual(betaConnector.calls, [
    { source: "beta", page: 1, text: "beta", at: t1 },
    { source: "beta", page: 2, text: "beta", at: t3 },
    { source: "beta", page: 1, text: "beta", at: t5 },
  ]);
});
