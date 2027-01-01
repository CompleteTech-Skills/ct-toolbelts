import test from "node:test";
import assert from "node:assert/strict";
import { createSearchCache } from "../packages/core/src/search-cache.ts";
import { explainCacheHitRefreshDue } from "../packages/core/src/cache-hit-refresh-due.ts";
import { summarizeMixedAgePageOverlaps } from "../packages/core/src/cache-mixed-age-page-overlap.ts";

const SOURCE = "primary-catalog";
const QUERY_TEXT = "overlap after retention shortening";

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
  };
}

function createMemoryHarness(initialNow) {
  let now = initialNow;
  const file = createMemoryCacheFile();
  const cache = createSearchCache({ file, now: () => now });
  const requestsBySource = new Map();
  const requestsByPage = new Map();

  const searchPage = (source, page, policy, results) =>
    cache.search(source, { text: QUERY_TEXT, page }, policy, async () => {
      requestsBySource.set(source, (requestsBySource.get(source) ?? 0) + 1);
      const pageKey = `${source}:${page}`;
      requestsByPage.set(pageKey, (requestsByPage.get(pageKey) ?? 0) + 1);
      return { ok: true, results };
    });

  return {
    getNow: () => now,
    setNow: (value) => {
      now = value;
    },
    snapshot: () => file.snapshot(),
    getSourceRequests: (source) => requestsBySource.get(source) ?? 0,
    getPageRequests: (source, page) =>
      requestsByPage.get(`${source}:${page}`) ?? 0,
    searchPage,
  };
}

const buildEntries = (answers) =>
  answers.map(({ source, page, answer }) => ({ source, page, answer }));

const buildIdentityInputs = (answers) =>
  answers.map(({ source, page, answer }) => ({
    source,
    page,
    identities: answer.ok ? answer.results.map((item) => item.id) : [],
  }));

test("retention shortening refreshes oldest overlapping page to empty while surviving pages govern overlap and next expiry", async () => {
  const t0 = Date.UTC(2026, 5, 1, 12, 0, 0);
  const t1 = t0 + 100;
  const t2 = t0 + 200;
  const originalPolicy = { saveToDisk: true, keepMs: 1_000, dailyLimit: 10 };
  const shortenedPolicy = { saveToDisk: true, keepMs: 500, dailyLimit: 10 };
  const olderExpiresAt = t0 + shortenedPolicy.keepMs;

  const harness = createMemoryHarness(t0);

  // Seed three pages at different fetch times with overlapping identities,
  // including a repeated identity within page 2.
  const seed1 = await harness.searchPage(SOURCE, 1, originalPolicy, [
    { id: "shared-all" },
    { id: "shared-1-2" },
    { id: "only-1" },
  ]);
  harness.setNow(t1);
  const seed2 = await harness.searchPage(SOURCE, 2, originalPolicy, [
    { id: "shared-all" },
    { id: "shared-1-2" },
    { id: "shared-2-3" },
    { id: "dup-in-2" },
    { id: "dup-in-2" },
  ]);
  harness.setNow(t2);
  const seed3 = await harness.searchPage(SOURCE, 3, originalPolicy, [
    { id: "shared-all" },
    { id: "shared-2-3" },
    { id: "only-3" },
  ]);

  assert.equal(seed1.fetchedAt, t0);
  assert.equal(seed2.fetchedAt, t1);
  assert.equal(seed3.fetchedAt, t2);
  assert.equal(harness.getSourceRequests(SOURCE), 3);

  // Replay just before the oldest page expires under the shortened retention.
  harness.setNow(olderExpiresAt - 1);
  const beforeAnswers = [
    {
      source: SOURCE,
      page: 1,
      answer: await harness.searchPage(SOURCE, 1, shortenedPolicy, [
        { id: "unexpected-1" },
      ]),
    },
    {
      source: SOURCE,
      page: 2,
      answer: await harness.searchPage(SOURCE, 2, shortenedPolicy, [
        { id: "unexpected-2" },
      ]),
    },
    {
      source: SOURCE,
      page: 3,
      answer: await harness.searchPage(SOURCE, 3, shortenedPolicy, [
        { id: "unexpected-3" },
      ]),
    },
  ];

  assert.equal(harness.getSourceRequests(SOURCE), 3);
  for (const { answer } of beforeAnswers) {
    assert.equal(answer.ok, true);
    assert.equal(answer.fromCache, true);
  }

  const beforeSnapshot = harness.snapshot();
  const beforeProjection = explainCacheHitRefreshDue({
    entries: buildEntries(beforeAnswers),
    originalPolicy,
    currentPolicy: shortenedPolicy,
    now: harness.getNow,
  });
  const beforeOverlap = summarizeMixedAgePageOverlaps(
    beforeProjection.summary,
    buildIdentityInputs(beforeAnswers),
  );
  assert.equal(harness.snapshot(), beforeSnapshot);
  assert.equal(harness.getSourceRequests(SOURCE), 3);

  assert.equal(beforeProjection.effectiveKeepMs, shortenedPolicy.keepMs);
  assert.equal(beforeProjection.nextExpiry?.expiresAt, olderExpiresAt);
  assert.equal(beforeProjection.nextExpiry?.remainingMs, 1);
  assert.deepEqual(
    beforeProjection.nextExpiry?.pages.map((p) => p.page),
    [1],
  );
  assert.deepEqual(beforeOverlap.overlaps, [
    {
      source: SOURCE,
      identity: "dup-in-2",
      kind: "within-response",
      withinResponse: true,
      sameAge: true,
      occurrences: [
        { source: SOURCE, page: 2, fetchedAt: t1, fromCache: true, count: 2 },
      ],
    },
    {
      source: SOURCE,
      identity: "shared-1-2",
      kind: "different-age-pages",
      withinResponse: false,
      sameAge: false,
      occurrences: [
        { source: SOURCE, page: 1, fetchedAt: t0, fromCache: true, count: 1 },
        { source: SOURCE, page: 2, fetchedAt: t1, fromCache: true, count: 1 },
      ],
    },
    {
      source: SOURCE,
      identity: "shared-2-3",
      kind: "different-age-pages",
      withinResponse: false,
      sameAge: false,
      occurrences: [
        { source: SOURCE, page: 2, fetchedAt: t1, fromCache: true, count: 1 },
        { source: SOURCE, page: 3, fetchedAt: t2, fromCache: true, count: 1 },
      ],
    },
    {
      source: SOURCE,
      identity: "shared-all",
      kind: "different-age-pages",
      withinResponse: false,
      sameAge: false,
      occurrences: [
        { source: SOURCE, page: 1, fetchedAt: t0, fromCache: true, count: 1 },
        { source: SOURCE, page: 2, fetchedAt: t1, fromCache: true, count: 1 },
        { source: SOURCE, page: 3, fetchedAt: t2, fromCache: true, count: 1 },
      ],
    },
  ]);

  // Move to the exact new expiry of the oldest page.
  harness.setNow(olderExpiresAt);
  const dueProjection = explainCacheHitRefreshDue({
    entries: buildEntries(beforeAnswers),
    originalPolicy,
    currentPolicy: shortenedPolicy,
    now: harness.getNow,
  });
  assert.equal(dueProjection.pages[0].status, "cached-expired");
  assert.equal(dueProjection.pages[0].wouldReuse, false);
  assert.equal(dueProjection.pages[0].remainingMs, 0);
  assert.equal(dueProjection.pages[1].status, "cached-fresh");
  assert.equal(dueProjection.pages[2].status, "cached-fresh");
  assert.equal(
    dueProjection.nextExpiry?.expiresAt,
    t1 + shortenedPolicy.keepMs,
  );
  assert.equal(dueProjection.nextExpiry?.remainingMs, 100);
  assert.deepEqual(
    dueProjection.nextExpiry?.pages.map((p) => p.page),
    [2],
  );

  // Refresh the oldest page to an empty result while younger pages remain reusable.
  const atAnswers = [
    {
      source: SOURCE,
      page: 1,
      answer: await harness.searchPage(SOURCE, 1, shortenedPolicy, []),
    },
    {
      source: SOURCE,
      page: 2,
      answer: await harness.searchPage(SOURCE, 2, shortenedPolicy, [
        { id: "unexpected-2" },
      ]),
    },
    {
      source: SOURCE,
      page: 3,
      answer: await harness.searchPage(SOURCE, 3, shortenedPolicy, [
        { id: "unexpected-3" },
      ]),
    },
  ];

  assert.equal(harness.getSourceRequests(SOURCE), 4);
  assert.equal(harness.getPageRequests(SOURCE, 1), 2);
  assert.equal(harness.getPageRequests(SOURCE, 2), 1);
  assert.equal(harness.getPageRequests(SOURCE, 3), 1);

  assert.equal(atAnswers[0].answer.ok, true);
  assert.equal(atAnswers[0].answer.fromCache, undefined);
  assert.equal(atAnswers[0].answer.fetchedAt, olderExpiresAt);
  assert.deepEqual(atAnswers[0].answer.results, []);

  assert.equal(atAnswers[1].answer.ok, true);
  assert.equal(atAnswers[1].answer.fromCache, true);
  assert.equal(atAnswers[1].answer.fetchedAt, t1);
  assert.equal(atAnswers[2].answer.ok, true);
  assert.equal(atAnswers[2].answer.fromCache, true);
  assert.equal(atAnswers[2].answer.fetchedAt, t2);

  const afterSnapshot = harness.snapshot();
  const afterProjection = explainCacheHitRefreshDue({
    entries: buildEntries(atAnswers),
    originalPolicy,
    currentPolicy: shortenedPolicy,
    now: harness.getNow,
  });
  const afterOverlap = summarizeMixedAgePageOverlaps(
    afterProjection.summary,
    buildIdentityInputs(atAnswers),
  );
  assert.equal(harness.snapshot(), afterSnapshot);
  assert.equal(harness.getSourceRequests(SOURCE), 4);

  assert.deepEqual(
    afterProjection.pages.map((p) => ({
      page: p.page,
      status: p.status,
      empty: p.empty,
      wouldReuse: p.wouldReuse,
      limitingPolicy: p.limitingPolicy,
    })),
    [
      {
        page: 1,
        status: "fresh-noncached",
        empty: true,
        wouldReuse: true,
        limitingPolicy: "current",
      },
      {
        page: 2,
        status: "cached-fresh",
        empty: false,
        wouldReuse: true,
        limitingPolicy: "current",
      },
      {
        page: 3,
        status: "cached-fresh",
        empty: false,
        wouldReuse: true,
        limitingPolicy: "current",
      },
    ],
  );
  assert.equal(
    afterProjection.nextExpiry?.expiresAt,
    t1 + shortenedPolicy.keepMs,
  );
  assert.equal(afterProjection.nextExpiry?.remainingMs, 100);
  assert.deepEqual(
    afterProjection.nextExpiry?.pages.map((p) => p.page),
    [2],
  );

  // Only the surviving pages (2 and 3) contribute overlaps after page 1 refreshes to empty.
  assert.deepEqual(
    afterOverlap.pages.map((p) => ({
      page: p.page,
      outcome: p.outcome,
      fromCache: p.fromCache,
      identityCount: p.identityCount,
    })),
    [
      { page: 1, outcome: "success", fromCache: false, identityCount: 0 },
      { page: 2, outcome: "success", fromCache: true, identityCount: 5 },
      { page: 3, outcome: "success", fromCache: true, identityCount: 3 },
    ],
  );
  assert.deepEqual(afterOverlap.overlaps, [
    {
      source: SOURCE,
      identity: "dup-in-2",
      kind: "within-response",
      withinResponse: true,
      sameAge: true,
      occurrences: [
        { source: SOURCE, page: 2, fetchedAt: t1, fromCache: true, count: 2 },
      ],
    },
    {
      source: SOURCE,
      identity: "shared-2-3",
      kind: "different-age-pages",
      withinResponse: false,
      sameAge: false,
      occurrences: [
        { source: SOURCE, page: 2, fetchedAt: t1, fromCache: true, count: 1 },
        { source: SOURCE, page: 3, fetchedAt: t2, fromCache: true, count: 1 },
      ],
    },
    {
      source: SOURCE,
      identity: "shared-all",
      kind: "different-age-pages",
      withinResponse: false,
      sameAge: false,
      occurrences: [
        { source: SOURCE, page: 2, fetchedAt: t1, fromCache: true, count: 1 },
        { source: SOURCE, page: 3, fetchedAt: t2, fromCache: true, count: 1 },
      ],
    },
  ]);
});

test("exhausted allowance after retention shortening preserves skipped metadata while surviving pages keep overlaps and next expiry", async () => {
  const t0 = Date.UTC(2026, 5, 1, 12, 0, 0);
  const t1 = t0 + 100;
  const t2 = t0 + 200;
  const nextUtcMidnight = Date.UTC(2026, 5, 2, 0, 0, 0);
  const originalPolicy = { saveToDisk: true, keepMs: 1_000, dailyLimit: 3 };
  const shortenedPolicy = { saveToDisk: true, keepMs: 500, dailyLimit: 3 };
  const olderExpiresAt = t0 + shortenedPolicy.keepMs;

  const harness = createMemoryHarness(t0);

  // Seeding all three pages exhausts the unchanged daily allowance of 3.
  await harness.searchPage(SOURCE, 1, originalPolicy, [
    { id: "shared-all" },
    { id: "shared-1-2" },
    { id: "only-1" },
  ]);
  harness.setNow(t1);
  await harness.searchPage(SOURCE, 2, originalPolicy, [
    { id: "shared-all" },
    { id: "shared-1-2" },
    { id: "shared-2-3" },
    { id: "dup-in-2" },
    { id: "dup-in-2" },
  ]);
  harness.setNow(t2);
  await harness.searchPage(SOURCE, 3, originalPolicy, [
    { id: "shared-all" },
    { id: "shared-2-3" },
    { id: "only-3" },
  ]);
  assert.equal(harness.getSourceRequests(SOURCE), 3);

  // At the oldest page's exact new expiry, page 1 is skipped with limit metadata,
  // while pages 2 and 3 continue serving from cache.
  harness.setNow(olderExpiresAt);
  const answers = [
    {
      source: SOURCE,
      page: 1,
      answer: await harness.searchPage(SOURCE, 1, shortenedPolicy, []),
    },
    {
      source: SOURCE,
      page: 2,
      answer: await harness.searchPage(SOURCE, 2, shortenedPolicy, [
        { id: "should-not-run" },
      ]),
    },
    {
      source: SOURCE,
      page: 3,
      answer: await harness.searchPage(SOURCE, 3, shortenedPolicy, [
        { id: "should-not-run" },
      ]),
    },
  ];

  assert.equal(harness.getSourceRequests(SOURCE), 3);
  assert.equal(harness.getPageRequests(SOURCE, 1), 1);
  assert.equal(harness.getPageRequests(SOURCE, 2), 1);
  assert.equal(harness.getPageRequests(SOURCE, 3), 1);

  assert.equal(answers[0].answer.ok, false);
  assert.equal(answers[0].answer.kind, "limit-reached");
  assert.match(answers[0].answer.message, new RegExp(SOURCE));
  assert.equal(answers[0].answer.retryAt, nextUtcMidnight);

  assert.equal(answers[1].answer.ok, true);
  assert.equal(answers[1].answer.fromCache, true);
  assert.equal(answers[2].answer.ok, true);
  assert.equal(answers[2].answer.fromCache, true);

  const snapshot = harness.snapshot();
  const projection = explainCacheHitRefreshDue({
    entries: buildEntries(answers),
    originalPolicy,
    currentPolicy: shortenedPolicy,
    now: harness.getNow,
  });
  const overlap = summarizeMixedAgePageOverlaps(
    projection.summary,
    buildIdentityInputs(answers),
  );
  assert.equal(harness.snapshot(), snapshot);
  assert.equal(harness.getSourceRequests(SOURCE), 3);

  assert.deepEqual(projection.pages[0], {
    source: SOURCE,
    page: 1,
    outcome: "skipped",
    status: "skipped",
    empty: false,
    fromCache: false,
    fetchedAt: null,
    ageMs: null,
    expiresAt: null,
    remainingMs: null,
    wouldReuse: false,
    limitingPolicy: null,
    retryAt: nextUtcMidnight,
  });
  assert.equal(projection.pages[1].status, "cached-fresh");
  assert.equal(projection.pages[1].wouldReuse, true);
  assert.equal(projection.pages[2].status, "cached-fresh");
  assert.equal(projection.pages[2].wouldReuse, true);
  assert.equal(projection.nextExpiry?.expiresAt, t1 + shortenedPolicy.keepMs);
  assert.equal(projection.nextExpiry?.remainingMs, 100);
  assert.deepEqual(
    projection.nextExpiry?.pages.map((p) => p.page),
    [2],
  );

  assert.deepEqual(overlap.pages, [
    {
      source: SOURCE,
      page: 1,
      outcome: "skipped",
      fetchedAt: null,
      fromCache: false,
      identityCount: 0,
      retryAt: nextUtcMidnight,
    },
    {
      source: SOURCE,
      page: 2,
      outcome: "success",
      fetchedAt: t1,
      fromCache: true,
      identityCount: 5,
    },
    {
      source: SOURCE,
      page: 3,
      outcome: "success",
      fetchedAt: t2,
      fromCache: true,
      identityCount: 3,
    },
  ]);
  assert.deepEqual(overlap.overlaps, [
    {
      source: SOURCE,
      identity: "dup-in-2",
      kind: "within-response",
      withinResponse: true,
      sameAge: true,
      occurrences: [
        { source: SOURCE, page: 2, fetchedAt: t1, fromCache: true, count: 2 },
      ],
    },
    {
      source: SOURCE,
      identity: "shared-2-3",
      kind: "different-age-pages",
      withinResponse: false,
      sameAge: false,
      occurrences: [
        { source: SOURCE, page: 2, fetchedAt: t1, fromCache: true, count: 1 },
        { source: SOURCE, page: 3, fetchedAt: t2, fromCache: true, count: 1 },
      ],
    },
    {
      source: SOURCE,
      identity: "shared-all",
      kind: "different-age-pages",
      withinResponse: false,
      sameAge: false,
      occurrences: [
        { source: SOURCE, page: 2, fetchedAt: t1, fromCache: true, count: 1 },
        { source: SOURCE, page: 3, fetchedAt: t2, fromCache: true, count: 1 },
      ],
    },
  ]);
});
