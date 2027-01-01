import test from "node:test";
import assert from "node:assert/strict";
import { createSearchCache } from "../packages/core/src/search-cache.ts";
import { explainCacheHitRefreshDue } from "../packages/core/src/cache-hit-refresh-due.ts";

const SOURCE = "synthetic-source";
const QUERY_TEXT = "policy-return-secret-query";
const T0 = Date.UTC(2026, 5, 1, 12, 0, 0);
const T1 = T0 + 1500;
const T2 = T0 + 2500;
const NEXT_UTC_MIDNIGHT = Date.UTC(2026, 5, 2, 0, 0, 0);
const LONG_KEEP_MS = 10_000;
const SHORT_KEEP_MS = 2_000;

function memoryFile(initialText) {
  let text = initialText;
  let reads = 0;
  let writes = 0;
  return {
    get reads() {
      return reads;
    },
    get writes() {
      return writes;
    },
    snapshot() {
      return text;
    },
    async read() {
      reads++;
      return text;
    },
    async replace(next) {
      writes++;
      text = next;
    },
  };
}

function createCounters(dailyLimit, initialRequests = 0) {
  return {
    requests: initialRequests,
    hits: 0,
    skipped: 0,
    get remainingQuota() {
      return Math.max(0, dailyLimit - this.requests);
    },
  };
}

function readPersistedCount(snapshot) {
  const state = JSON.parse(snapshot);
  const dayKey = JSON.stringify([
    SOURCE,
    new Date(T0).toISOString().slice(0, 10),
  ]);
  return state.counts[dayKey] ?? 0;
}

async function buildStaggeredSnapshot(dailyLimit) {
  let now = T0;
  const file = memoryFile();
  const counters = createCounters(dailyLimit);
  const longPolicy = { saveToDisk: true, keepMs: LONG_KEEP_MS, dailyLimit };
  const shortPolicy = { saveToDisk: true, keepMs: SHORT_KEEP_MS, dailyLimit };

  // Phase 1: cache two pages at staggered times under the longer policy; page 2 is empty.
  const initialCache = createSearchCache({ file, now: () => now });
  const olderInitial = await initialCache.search(
    SOURCE,
    { text: QUERY_TEXT, page: 1 },
    longPolicy,
    async () => {
      counters.requests++;
      return { ok: true, results: ["older-v1"] };
    },
  );
  assert.equal(olderInitial.ok, true);
  assert.equal(olderInitial.fromCache, undefined);
  assert.equal(olderInitial.fetchedAt, T0);

  now = T1;
  const newerEmpty = await initialCache.search(
    SOURCE,
    { text: QUERY_TEXT, page: 2 },
    longPolicy,
    async () => {
      counters.requests++;
      return { ok: true, results: [] };
    },
  );
  assert.equal(newerEmpty.ok, true);
  assert.equal(newerEmpty.fromCache, undefined);
  assert.equal(newerEmpty.fetchedAt, T1);
  assert.deepEqual(newerEmpty.results, []);

  // Phase 2: reopen with the shorter policy and refresh only the older page.
  now = T2;
  const shortenedCache = createSearchCache({ file, now: () => now });
  const olderRefreshed = await shortenedCache.search(
    SOURCE,
    { text: QUERY_TEXT, page: 1 },
    shortPolicy,
    async () => {
      counters.requests++;
      return { ok: true, results: ["older-v2"] };
    },
  );
  assert.equal(olderRefreshed.ok, true);
  assert.equal(olderRefreshed.fromCache, undefined);
  assert.equal(olderRefreshed.fetchedAt, T2);
  assert.deepEqual(olderRefreshed.results, ["older-v2"]);

  const snapshot = file.snapshot();
  assert.equal(counters.requests, 3);
  assert.equal(readPersistedCount(snapshot), 3);

  const persistedEntries = Object.values(JSON.parse(snapshot).results);
  assert.equal(persistedEntries.length, 2);
  const storedOlder = persistedEntries.find((entry) => entry.fetchedAt === T2);
  const storedNewer = persistedEntries.find((entry) => entry.fetchedAt === T1);
  assert.ok(storedOlder);
  assert.ok(storedNewer);
  assert.equal(storedOlder.keepMs, SHORT_KEEP_MS);
  assert.equal(storedNewer.keepMs, LONG_KEEP_MS);
  assert.deepEqual(storedNewer.answer.results, []);

  return {
    snapshot,
    baseRequests: counters.requests,
    olderRefreshed,
    newerEmpty,
    longPolicy,
    shortPolicy,
    olderExpiresAt: T2 + SHORT_KEEP_MS,
    newerExpiresAt: T1 + LONG_KEEP_MS,
  };
}

async function runSearchProbe(cache, page, policy, counters, refreshedValue) {
  const answer = await cache.search(
    SOURCE,
    { text: QUERY_TEXT, page },
    policy,
    async () => {
      counters.requests++;
      return { ok: true, results: [refreshedValue] };
    },
  );
  if (answer.ok && answer.fromCache === true) {
    counters.hits++;
  } else if (!answer.ok && answer.kind === "limit-reached") {
    counters.skipped++;
  }
  return answer;
}

test("restored longer policy preserves each page's own write policy boundary on independent cache copies", async () => {
  const dailyLimit = 5;
  const fixture = await buildStaggeredSnapshot(dailyLimit);
  const {
    snapshot,
    baseRequests,
    olderRefreshed,
    newerEmpty,
    longPolicy,
    shortPolicy,
    olderExpiresAt,
    newerExpiresAt,
  } = fixture;

  // Probe 1: immediately before the refreshed older page expires (olderExpiresAt - 1).
  {
    const now = olderExpiresAt - 1;
    const file = memoryFile(snapshot);
    const cache = createSearchCache({ file, now: () => now });
    const counters = createCounters(dailyLimit, baseRequests);

    const beforeOlderProjection = explainCacheHitRefreshDue({
      entries: [{ source: SOURCE, page: 1, answer: olderRefreshed }],
      originalPolicy: shortPolicy,
      currentPolicy: longPolicy,
      now: () => now,
    });
    const beforeNewerProjection = explainCacheHitRefreshDue({
      entries: [{ source: SOURCE, page: 2, answer: newerEmpty }],
      originalPolicy: longPolicy,
      currentPolicy: longPolicy,
      now: () => now,
    });
    assert.equal(file.reads, 0);
    assert.equal(file.writes, 0);
    assert.doesNotMatch(
      JSON.stringify(beforeOlderProjection),
      new RegExp(QUERY_TEXT),
    );
    assert.doesNotMatch(
      JSON.stringify(beforeNewerProjection),
      new RegExp(QUERY_TEXT),
    );

    assert.equal(beforeOlderProjection.effectiveKeepMs, SHORT_KEEP_MS);
    assert.equal(beforeOlderProjection.pages[0].limitingPolicy, "original");
    assert.equal(beforeOlderProjection.pages[0].expiresAt, olderExpiresAt);
    assert.equal(beforeOlderProjection.pages[0].remainingMs, 1);
    assert.equal(beforeOlderProjection.pages[0].wouldReuse, true);

    assert.equal(beforeNewerProjection.effectiveKeepMs, LONG_KEEP_MS);
    assert.equal(beforeNewerProjection.pages[0].limitingPolicy, "same");
    assert.equal(beforeNewerProjection.pages[0].empty, true);
    assert.equal(beforeNewerProjection.pages[0].expiresAt, newerExpiresAt);
    assert.equal(
      beforeNewerProjection.pages[0].remainingMs,
      newerExpiresAt - now,
    );
    assert.equal(beforeNewerProjection.pages[0].wouldReuse, true);

    const olderHit = await runSearchProbe(
      cache,
      1,
      longPolicy,
      counters,
      "older-wrong",
    );
    const newerHit = await runSearchProbe(
      cache,
      2,
      longPolicy,
      counters,
      "newer-wrong",
    );

    assert.equal(olderHit.ok, true);
    assert.equal(olderHit.fromCache, true);
    assert.equal(olderHit.fetchedAt, T2);
    assert.deepEqual(olderHit.results, ["older-v2"]);
    assert.equal(newerHit.ok, true);
    assert.equal(newerHit.fromCache, true);
    assert.equal(newerHit.fetchedAt, T1);
    assert.deepEqual(newerHit.results, []);
    assert.equal(counters.requests, 3);
    assert.equal(counters.remainingQuota, 2);
    assert.equal(counters.hits, 2);
    assert.equal(counters.skipped, 0);

    const readsBefore = file.reads;
    const writesBefore = file.writes;
    const hitReport = explainCacheHitRefreshDue({
      entries: [{ source: SOURCE, page: 1, answer: olderHit }],
      originalPolicy: shortPolicy,
      currentPolicy: longPolicy,
      now: () => now,
    });
    assert.equal(hitReport.pages[0].status, "cached-fresh");
    assert.equal(hitReport.pages[0].wouldReuse, true);
    assert.equal(file.reads, readsBefore);
    assert.equal(file.writes, writesBefore);
  }

  // Probe 2: at the refreshed older page's expiry (olderExpiresAt).
  {
    const now = olderExpiresAt;
    const file = memoryFile(snapshot);
    const cache = createSearchCache({ file, now: () => now });
    const counters = createCounters(dailyLimit, baseRequests);

    const atOlderProjection = explainCacheHitRefreshDue({
      entries: [{ source: SOURCE, page: 1, answer: olderRefreshed }],
      originalPolicy: shortPolicy,
      currentPolicy: longPolicy,
      now: () => now,
    });
    const atNewerProjection = explainCacheHitRefreshDue({
      entries: [{ source: SOURCE, page: 2, answer: newerEmpty }],
      originalPolicy: longPolicy,
      currentPolicy: longPolicy,
      now: () => now,
    });

    assert.equal(atOlderProjection.effectiveKeepMs, SHORT_KEEP_MS);
    assert.equal(atOlderProjection.pages[0].limitingPolicy, "original");
    assert.equal(atOlderProjection.pages[0].expiresAt, olderExpiresAt);
    assert.equal(atOlderProjection.pages[0].remainingMs, 0);
    assert.equal(atOlderProjection.pages[0].wouldReuse, false);
    assert.equal(atOlderProjection.nextExpiry, null);

    assert.equal(atNewerProjection.effectiveKeepMs, LONG_KEEP_MS);
    assert.equal(atNewerProjection.pages[0].limitingPolicy, "same");
    assert.equal(atNewerProjection.pages[0].empty, true);
    assert.equal(atNewerProjection.pages[0].remainingMs, newerExpiresAt - now);
    assert.equal(atNewerProjection.pages[0].wouldReuse, true);

    const olderRefresh = await runSearchProbe(
      cache,
      1,
      longPolicy,
      counters,
      "older-v3",
    );
    const newerHit = await runSearchProbe(
      cache,
      2,
      longPolicy,
      counters,
      "newer-wrong",
    );

    assert.equal(olderRefresh.ok, true);
    assert.equal(olderRefresh.fromCache, undefined);
    assert.equal(olderRefresh.fetchedAt, olderExpiresAt);
    assert.deepEqual(olderRefresh.results, ["older-v3"]);
    assert.equal(newerHit.ok, true);
    assert.equal(newerHit.fromCache, true);
    assert.equal(newerHit.fetchedAt, T1);
    assert.deepEqual(newerHit.results, []);
    assert.equal(counters.requests, 4);
    assert.equal(counters.remainingQuota, 1);
    assert.equal(counters.hits, 1);
    assert.equal(counters.skipped, 0);
    assert.equal(readPersistedCount(file.snapshot()), 4);
  }

  // Probe 3: immediately before the untouched empty page expires (newerExpiresAt - 1).
  {
    const now = newerExpiresAt - 1;
    const file = memoryFile(snapshot);
    const cache = createSearchCache({ file, now: () => now });
    const counters = createCounters(dailyLimit, baseRequests);

    const beforeNewerProjection = explainCacheHitRefreshDue({
      entries: [{ source: SOURCE, page: 2, answer: newerEmpty }],
      originalPolicy: longPolicy,
      currentPolicy: longPolicy,
      now: () => now,
    });
    assert.equal(beforeNewerProjection.effectiveKeepMs, LONG_KEEP_MS);
    assert.equal(beforeNewerProjection.pages[0].limitingPolicy, "same");
    assert.equal(beforeNewerProjection.pages[0].empty, true);
    assert.equal(beforeNewerProjection.pages[0].remainingMs, 1);
    assert.equal(beforeNewerProjection.pages[0].wouldReuse, true);

    const newerHit = await runSearchProbe(
      cache,
      2,
      longPolicy,
      counters,
      "newer-wrong",
    );
    assert.equal(newerHit.ok, true);
    assert.equal(newerHit.fromCache, true);
    assert.equal(newerHit.fetchedAt, T1);
    assert.deepEqual(newerHit.results, []);
    assert.equal(counters.requests, 3);
    assert.equal(counters.remainingQuota, 2);
    assert.equal(counters.hits, 1);
    assert.equal(counters.skipped, 0);
    assert.equal(readPersistedCount(file.snapshot()), 3);
  }

  // Probe 4: at the untouched empty page's expiry (newerExpiresAt).
  {
    const now = newerExpiresAt;
    const file = memoryFile(snapshot);
    const cache = createSearchCache({ file, now: () => now });
    const counters = createCounters(dailyLimit, baseRequests);

    const atNewerProjection = explainCacheHitRefreshDue({
      entries: [{ source: SOURCE, page: 2, answer: newerEmpty }],
      originalPolicy: longPolicy,
      currentPolicy: longPolicy,
      now: () => now,
    });
    assert.equal(atNewerProjection.effectiveKeepMs, LONG_KEEP_MS);
    assert.equal(atNewerProjection.pages[0].limitingPolicy, "same");
    assert.equal(atNewerProjection.pages[0].empty, true);
    assert.equal(atNewerProjection.pages[0].remainingMs, 0);
    assert.equal(atNewerProjection.pages[0].wouldReuse, false);
    assert.equal(atNewerProjection.nextExpiry, null);

    const newerRefresh = await runSearchProbe(
      cache,
      2,
      longPolicy,
      counters,
      "newer-v2",
    );
    assert.equal(newerRefresh.ok, true);
    assert.equal(newerRefresh.fromCache, undefined);
    assert.equal(newerRefresh.fetchedAt, newerExpiresAt);
    assert.deepEqual(newerRefresh.results, ["newer-v2"]);
    assert.equal(counters.requests, 4);
    assert.equal(counters.remainingQuota, 1);
    assert.equal(counters.hits, 0);
    assert.equal(counters.skipped, 0);
    assert.equal(readPersistedCount(file.snapshot()), 4);
  }
});

test("counts synthetic requests, hits, remaining quota, and skipped refresh separately when quota is exhausted", async () => {
  const dailyLimit = 3;
  const fixture = await buildStaggeredSnapshot(dailyLimit);
  const {
    snapshot,
    baseRequests,
    newerEmpty,
    longPolicy,
    shortPolicy,
    olderExpiresAt,
    newerExpiresAt,
  } = fixture;

  // Probe A: immediately before older expiry with 0 remaining quota — both pages still hit.
  {
    const now = olderExpiresAt - 1;
    const file = memoryFile(snapshot);
    const cache = createSearchCache({ file, now: () => now });
    const counters = createCounters(dailyLimit, baseRequests);

    const olderHit = await runSearchProbe(
      cache,
      1,
      longPolicy,
      counters,
      "should-not-run",
    );
    const newerHit = await runSearchProbe(
      cache,
      2,
      longPolicy,
      counters,
      "should-not-run",
    );

    assert.equal(olderHit.ok, true);
    assert.equal(olderHit.fromCache, true);
    assert.equal(newerHit.ok, true);
    assert.equal(newerHit.fromCache, true);
    assert.deepEqual(newerHit.results, []);
    assert.equal(counters.requests, 3);
    assert.equal(counters.remainingQuota, 0);
    assert.equal(counters.hits, 2);
    assert.equal(counters.skipped, 0);

    const olderReport = explainCacheHitRefreshDue({
      entries: [{ source: SOURCE, page: 1, answer: olderHit }],
      originalPolicy: shortPolicy,
      currentPolicy: longPolicy,
      now: () => now,
    });
    const newerReport = explainCacheHitRefreshDue({
      entries: [{ source: SOURCE, page: 2, answer: newerHit }],
      originalPolicy: longPolicy,
      currentPolicy: longPolicy,
      now: () => now,
    });
    assert.equal(olderReport.pages[0].status, "cached-fresh");
    assert.equal(olderReport.pages[0].limitingPolicy, "original");
    assert.equal(olderReport.pages[0].wouldReuse, true);
    assert.equal(newerReport.pages[0].status, "cached-fresh");
    assert.equal(newerReport.pages[0].limitingPolicy, "same");
    assert.equal(newerReport.pages[0].empty, true);
    assert.equal(newerReport.pages[0].wouldReuse, true);
  }

  // Probe B: at older expiry with 0 remaining quota — page 1 is skipped, page 2 still hits.
  {
    const now = olderExpiresAt;
    const file = memoryFile(snapshot);
    const cache = createSearchCache({ file, now: () => now });
    const counters = createCounters(dailyLimit, baseRequests);

    const skippedOlder = await runSearchProbe(
      cache,
      1,
      longPolicy,
      counters,
      "should-not-run",
    );
    const newerHit = await runSearchProbe(
      cache,
      2,
      longPolicy,
      counters,
      "should-not-run",
    );

    assert.equal(skippedOlder.ok, false);
    assert.equal(skippedOlder.kind, "limit-reached");
    assert.equal(skippedOlder.retryAt, NEXT_UTC_MIDNIGHT);
    assert.equal(newerHit.ok, true);
    assert.equal(newerHit.fromCache, true);
    assert.deepEqual(newerHit.results, []);
    assert.equal(counters.requests, 3);
    assert.equal(counters.remainingQuota, 0);
    assert.equal(counters.hits, 1);
    assert.equal(counters.skipped, 1);
    assert.equal(readPersistedCount(file.snapshot()), 3);

    const combinedReport = explainCacheHitRefreshDue({
      entries: [
        { source: SOURCE, page: 1, answer: skippedOlder },
        { source: SOURCE, page: 2, answer: newerHit },
      ],
      originalPolicy: longPolicy,
      currentPolicy: longPolicy,
      now: () => now,
    });
    assert.equal(combinedReport.pages[0].status, "skipped");
    assert.equal(combinedReport.pages[0].wouldReuse, false);
    assert.equal(combinedReport.pages[0].retryAt, NEXT_UTC_MIDNIGHT);
    assert.equal(combinedReport.pages[1].status, "cached-fresh");
    assert.equal(combinedReport.pages[1].empty, true);
    assert.equal(combinedReport.pages[1].wouldReuse, true);
    assert.equal(combinedReport.pages[1].remainingMs, newerExpiresAt - now);
  }

  // Probe C: immediately before newer expiry with 0 remaining quota — page 2 still hits.
  {
    const now = newerExpiresAt - 1;
    const file = memoryFile(snapshot);
    const cache = createSearchCache({ file, now: () => now });
    const counters = createCounters(dailyLimit, baseRequests);

    const newerHit = await runSearchProbe(
      cache,
      2,
      longPolicy,
      counters,
      "should-not-run",
    );
    assert.equal(newerHit.ok, true);
    assert.equal(newerHit.fromCache, true);
    assert.deepEqual(newerHit.results, []);
    assert.equal(counters.requests, 3);
    assert.equal(counters.remainingQuota, 0);
    assert.equal(counters.hits, 1);
    assert.equal(counters.skipped, 0);
  }

  // Probe D: at newer expiry with 0 remaining quota — page 2 refresh is skipped.
  {
    const now = newerExpiresAt;
    const file = memoryFile(snapshot);
    const cache = createSearchCache({ file, now: () => now });
    const counters = createCounters(dailyLimit, baseRequests);

    const skippedNewer = await runSearchProbe(
      cache,
      2,
      longPolicy,
      counters,
      "should-not-run",
    );
    assert.equal(skippedNewer.ok, false);
    assert.equal(skippedNewer.kind, "limit-reached");
    assert.equal(skippedNewer.retryAt, NEXT_UTC_MIDNIGHT);
    assert.equal(counters.requests, 3);
    assert.equal(counters.remainingQuota, 0);
    assert.equal(counters.hits, 0);
    assert.equal(counters.skipped, 1);

    const report = explainCacheHitRefreshDue({
      entries: [{ source: SOURCE, page: 2, answer: skippedNewer }],
      originalPolicy: longPolicy,
      currentPolicy: longPolicy,
      now: () => now,
    });
    assert.equal(report.pages[0].status, "skipped");
    assert.equal(report.pages[0].wouldReuse, false);
    assert.equal(report.pages[0].retryAt, NEXT_UTC_MIDNIGHT);
  }

  // Ensure the untouched fixture entry was never mutated by any boundary probe.
  assert.equal(newerEmpty.fetchedAt, T1);
  assert.deepEqual(newerEmpty.results, []);
  assert.equal(readPersistedCount(snapshot), 3);
});
