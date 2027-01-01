import test from "node:test";
import assert from "node:assert/strict";
import { createSearchCache } from "../packages/core/src/search-cache.ts";
import { summarizeCacheResultAges } from "../packages/core/src/cache-result-age-summary.ts";
import { summarizeMixedAgePageOverlaps } from "../packages/core/src/cache-mixed-age-page-overlap.ts";
import { explainCacheHitRefreshDue } from "../packages/core/src/cache-hit-refresh-due.ts";

const SOURCE = "fixture-seam-source";
const QUERY_TEXT = "repeated seam listing";
const DAY_ONE = "2026-12-30";
const DAY_TWO = "2026-12-31";
const RESET_AT = Date.UTC(2026, 11, 31, 0, 0, 0);
const KEEP_MS = 1_000;
const POLICY = { saveToDisk: true, keepMs: KEEP_MS, dailyLimit: 2 };

// Page 1 expires 50ms before UTC midnight; page 2 expires 50ms after.
const PAGE1_FETCHED_AT = RESET_AT - 1_050;
const PAGE2_FETCHED_AT = RESET_AT - 950;
const PAGE1_EXPIRES_AT = PAGE1_FETCHED_AT + KEEP_MS;
const PAGE2_EXPIRES_AT = PAGE2_FETCHED_AT + KEEP_MS;

function createMemoryCacheFile() {
  let content;
  return {
    async read() {
      return content;
    },
    async replace(text) {
      content = text;
    },
    snapshot() {
      return content;
    },
    counts() {
      return content ? JSON.parse(content).counts : {};
    },
  };
}

function dayCountKey(source, day) {
  return JSON.stringify([source, day]);
}

function makeListing(id, version) {
  return { id, name: `${id}-v${version}` };
}

function createHarness(initialNow) {
  let now = initialNow;
  const file = createMemoryCacheFile();
  const cache = createSearchCache({ file, now: () => now });
  const calls = [];
  const versions = new Map();

  const searchPage = (page, policy = POLICY) =>
    cache.search(SOURCE, { text: QUERY_TEXT, page }, policy, async () => {
      const version = (versions.get(page) ?? 0) + 1;
      versions.set(page, version);
      calls.push({ source: SOURCE, page, at: now, version });
      const results =
        page === 1
          ? [
              makeListing("page-1-only", version),
              makeListing("shared-listing", version),
            ]
          : [
              makeListing("shared-listing", version),
              makeListing("page-2-only", version),
            ];
      return { ok: true, results };
    });

  return {
    file,
    calls,
    getNow: () => now,
    setNow: (value) => {
      now = value;
    },
    searchPage,
  };
}

function toAgeEntries(answers) {
  return answers.map(({ page, answer }) => ({
    source: SOURCE,
    page,
    answer,
  }));
}

function toIdentityInputs(answers) {
  return answers.map(({ page, answer }) => ({
    source: SOURCE,
    page,
    identities: answer.ok ? answer.results.map((item) => item.id) : [],
  }));
}

test("mixed-age overlap identifies first expiring copy across budget exhaustion and daily reset", async () => {
  const harness = createHarness(PAGE1_FETCHED_AT);

  // Seed two adjacent pages at different times on day 1, exhausting dailyLimit=2.
  const seed1 = await harness.searchPage(1);
  harness.setNow(PAGE2_FETCHED_AT);
  const seed2 = await harness.searchPage(2);

  assert.equal(seed1.ok, true);
  assert.equal(seed1.fetchedAt, PAGE1_FETCHED_AT);
  assert.equal(seed1.fromCache, undefined);
  assert.equal(seed2.ok, true);
  assert.equal(seed2.fetchedAt, PAGE2_FETCHED_AT);
  assert.equal(seed2.fromCache, undefined);
  assert.equal(harness.calls.length, 2);
  assert.deepEqual(harness.file.counts(), {
    [dayCountKey(SOURCE, DAY_ONE)]: 2,
  });

  // Just before page 1 expires: both pages are cache hits and summaries pinpoint page 1's copy.
  harness.setNow(PAGE1_EXPIRES_AT - 1);
  const beforeAnswers = [
    { page: 1, answer: await harness.searchPage(1) },
    { page: 2, answer: await harness.searchPage(2) },
  ];
  assert.equal(harness.calls.length, 2);
  assert.deepEqual(harness.file.counts(), {
    [dayCountKey(SOURCE, DAY_ONE)]: 2,
  });
  for (const { answer } of beforeAnswers) {
    assert.equal(answer.ok, true);
    assert.equal(answer.fromCache, true);
  }

  const beforeSnapshot = harness.file.snapshot();
  const beforeAges = summarizeCacheResultAges(
    toAgeEntries(beforeAnswers),
    harness.getNow(),
  );
  const beforeOverlaps = summarizeMixedAgePageOverlaps(
    beforeAges,
    toIdentityInputs(beforeAnswers),
  );
  const beforeDue = explainCacheHitRefreshDue({
    entries: toAgeEntries(beforeAnswers),
    originalPolicy: POLICY,
    currentPolicy: POLICY,
    now: harness.getNow,
  });
  assert.equal(harness.file.snapshot(), beforeSnapshot);
  assert.equal(harness.calls.length, 2);

  assert.deepEqual(beforeAges.sources, [
    {
      source: SOURCE,
      pageCount: 2,
      successfulCount: 2,
      emptyCount: 0,
      skippedCount: 0,
      oldestFetchedAt: PAGE1_FETCHED_AT,
      newestFetchedAt: PAGE2_FETCHED_AT,
      ageMs: PAGE1_EXPIRES_AT - 1 - PAGE1_FETCHED_AT,
    },
  ]);

  assert.equal(beforeOverlaps.overlaps.length, 1);
  const sharedBefore = beforeOverlaps.overlaps[0];
  assert.equal(sharedBefore.source, SOURCE);
  assert.equal(sharedBefore.identity, "shared-listing");
  assert.equal(sharedBefore.kind, "different-age-pages");
  assert.equal(sharedBefore.sameAge, false);
  assert.equal(sharedBefore.withinResponse, false);
  assert.deepEqual(
    sharedBefore.occurrences.map((o) => ({
      page: o.page,
      fetchedAt: o.fetchedAt,
      fromCache: o.fromCache,
    })),
    [
      { page: 1, fetchedAt: PAGE1_FETCHED_AT, fromCache: true },
      { page: 2, fetchedAt: PAGE2_FETCHED_AT, fromCache: true },
    ],
  );

  assert.equal(beforeDue.effectiveKeepMs, KEEP_MS);
  assert.deepEqual(
    beforeDue.pages.map((p) => ({
      page: p.page,
      status: p.status,
      expiresAt: p.expiresAt,
      remainingMs: p.remainingMs,
      wouldReuse: p.wouldReuse,
      limitingPolicy: p.limitingPolicy,
    })),
    [
      {
        page: 1,
        status: "cached-fresh",
        expiresAt: PAGE1_EXPIRES_AT,
        remainingMs: 1,
        wouldReuse: true,
        limitingPolicy: "same",
      },
      {
        page: 2,
        status: "cached-fresh",
        expiresAt: PAGE2_EXPIRES_AT,
        remainingMs: 101,
        wouldReuse: true,
        limitingPolicy: "same",
      },
    ],
  );
  assert.equal(beforeDue.nextExpiry.expiresAt, PAGE1_EXPIRES_AT);
  assert.equal(beforeDue.nextExpiry.remainingMs, 1);
  assert.deepEqual(
    beforeDue.nextExpiry.pages.map((p) => p.page),
    [1],
  );

  const expiringPageNumbers = new Set(
    beforeDue.nextExpiry.pages.map((p) => p.page),
  );
  const firstExpiringCopy = sharedBefore.occurrences.filter((o) =>
    expiringPageNumbers.has(o.page),
  );
  assert.deepEqual(firstExpiringCopy, [
    {
      source: SOURCE,
      page: 1,
      fetchedAt: PAGE1_FETCHED_AT,
      fromCache: true,
      count: 1,
    },
  ]);

  // At page 1 expiry while day 1 budget is exhausted:
  // page 1 misses and names its source; page 2 remains a cache hit with no request charged.
  harness.setNow(PAGE1_EXPIRES_AT);
  const atExpiryAnswers = [
    { page: 1, answer: await harness.searchPage(1) },
    { page: 2, answer: await harness.searchPage(2) },
  ];
  assert.equal(harness.calls.length, 2);
  assert.deepEqual(harness.file.counts(), {
    [dayCountKey(SOURCE, DAY_ONE)]: 2,
  });

  const missedPage1 = atExpiryAnswers[0].answer;
  assert.equal(missedPage1.ok, false);
  assert.equal(missedPage1.kind, "limit-reached");
  assert.match(missedPage1.message, new RegExp(SOURCE));
  assert.equal(missedPage1.retryAt, RESET_AT);

  const hitPage2 = atExpiryAnswers[1].answer;
  assert.equal(hitPage2.ok, true);
  assert.equal(hitPage2.fromCache, true);
  assert.equal(hitPage2.fetchedAt, PAGE2_FETCHED_AT);
  assert.deepEqual(
    hitPage2.results.map((item) => item.name),
    ["shared-listing-v1", "page-2-only-v1"],
  );

  const atExpiryAges = summarizeCacheResultAges(
    toAgeEntries(atExpiryAnswers),
    harness.getNow(),
  );
  const atExpiryOverlaps = summarizeMixedAgePageOverlaps(
    atExpiryAges,
    toIdentityInputs(atExpiryAnswers),
  );
  const atExpiryDue = explainCacheHitRefreshDue({
    entries: toAgeEntries(atExpiryAnswers),
    originalPolicy: POLICY,
    currentPolicy: POLICY,
    now: harness.getNow,
  });
  assert.equal(atExpiryOverlaps.overlaps.length, 0);
  assert.deepEqual(
    atExpiryDue.pages.map((p) => ({
      page: p.page,
      outcome: p.outcome,
      status: p.status,
      wouldReuse: p.wouldReuse,
      retryAt: p.retryAt,
    })),
    [
      {
        page: 1,
        outcome: "skipped",
        status: "skipped",
        wouldReuse: false,
        retryAt: RESET_AT,
      },
      {
        page: 2,
        outcome: "success",
        status: "cached-fresh",
        wouldReuse: true,
        retryAt: undefined,
      },
    ],
  );
  assert.equal(atExpiryDue.nextExpiry.expiresAt, PAGE2_EXPIRES_AT);
  assert.equal(atExpiryDue.nextExpiry.remainingMs, 100);
  assert.deepEqual(
    atExpiryDue.nextExpiry.pages.map((p) => p.page),
    [2],
  );

  // At daily reset: page 1 must be refetched, while still-fresh page 2 is reused free of charge.
  harness.setNow(RESET_AT);
  const afterResetAnswers = [
    { page: 1, answer: await harness.searchPage(1) },
    { page: 2, answer: await harness.searchPage(2) },
  ];
  assert.equal(afterResetAnswers[0].answer.ok, true);
  assert.equal(afterResetAnswers[0].answer.fromCache, undefined);
  assert.equal(afterResetAnswers[0].answer.fetchedAt, RESET_AT);
  assert.deepEqual(
    afterResetAnswers[0].answer.results.map((item) => item.name),
    ["page-1-only-v2", "shared-listing-v2"],
  );
  assert.equal(afterResetAnswers[1].answer.ok, true);
  assert.equal(afterResetAnswers[1].answer.fromCache, true);
  assert.equal(afterResetAnswers[1].answer.fetchedAt, PAGE2_FETCHED_AT);
  assert.deepEqual(
    afterResetAnswers[1].answer.results.map((item) => item.name),
    ["shared-listing-v1", "page-2-only-v1"],
  );

  assert.equal(harness.calls.length, 3);
  assert.deepEqual(harness.calls[2], {
    source: SOURCE,
    page: 1,
    at: RESET_AT,
    version: 2,
  });
  assert.deepEqual(harness.file.counts(), {
    [dayCountKey(SOURCE, DAY_ONE)]: 2,
    [dayCountKey(SOURCE, DAY_TWO)]: 1,
  });

  const afterResetAges = summarizeCacheResultAges(
    toAgeEntries(afterResetAnswers),
    harness.getNow(),
  );
  const afterResetOverlaps = summarizeMixedAgePageOverlaps(
    afterResetAges,
    toIdentityInputs(afterResetAnswers),
  );
  const afterResetDue = explainCacheHitRefreshDue({
    entries: toAgeEntries(afterResetAnswers),
    originalPolicy: POLICY,
    currentPolicy: POLICY,
    now: harness.getNow,
  });

  assert.equal(afterResetOverlaps.overlaps.length, 1);
  assert.equal(afterResetOverlaps.overlaps[0].kind, "fresh-and-reused-pages");
  assert.equal(afterResetOverlaps.overlaps[0].sameAge, false);
  assert.deepEqual(
    afterResetOverlaps.overlaps[0].occurrences.map((o) => ({
      page: o.page,
      fetchedAt: o.fetchedAt,
      fromCache: o.fromCache,
    })),
    [
      { page: 1, fetchedAt: RESET_AT, fromCache: false },
      { page: 2, fetchedAt: PAGE2_FETCHED_AT, fromCache: true },
    ],
  );
  assert.deepEqual(
    afterResetDue.pages.map((p) => ({
      page: p.page,
      status: p.status,
      expiresAt: p.expiresAt,
      remainingMs: p.remainingMs,
    })),
    [
      {
        page: 1,
        status: "fresh-noncached",
        expiresAt: RESET_AT + KEEP_MS,
        remainingMs: KEEP_MS,
      },
      {
        page: 2,
        status: "cached-fresh",
        expiresAt: PAGE2_EXPIRES_AT,
        remainingMs: 50,
      },
    ],
  );
  assert.deepEqual(
    afterResetDue.nextExpiry.pages.map((p) => p.page),
    [2],
  );

  // Once page 2 expires after reset: page 1 stays a cache hit and only page 2 is fetched.
  harness.setNow(PAGE2_EXPIRES_AT);
  const page1StillHit = await harness.searchPage(1);
  const page2Refreshed = await harness.searchPage(2);

  assert.equal(page1StillHit.ok, true);
  assert.equal(page1StillHit.fromCache, true);
  assert.equal(page1StillHit.fetchedAt, RESET_AT);
  assert.equal(page2Refreshed.ok, true);
  assert.equal(page2Refreshed.fromCache, undefined);
  assert.equal(page2Refreshed.fetchedAt, PAGE2_EXPIRES_AT);
  assert.deepEqual(
    page2Refreshed.results.map((item) => item.name),
    ["shared-listing-v2", "page-2-only-v2"],
  );

  assert.deepEqual(harness.calls, [
    { source: SOURCE, page: 1, at: PAGE1_FETCHED_AT, version: 1 },
    { source: SOURCE, page: 2, at: PAGE2_FETCHED_AT, version: 1 },
    { source: SOURCE, page: 1, at: RESET_AT, version: 2 },
    { source: SOURCE, page: 2, at: PAGE2_EXPIRES_AT, version: 2 },
  ]);
  assert.deepEqual(harness.file.counts(), {
    [dayCountKey(SOURCE, DAY_ONE)]: 2,
    [dayCountKey(SOURCE, DAY_TWO)]: 2,
  });
});
