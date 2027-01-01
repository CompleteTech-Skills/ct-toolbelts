import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";
import { explainCacheHitRefreshDue } from "../packages/core/src/cache-hit-refresh-due.ts";
import { summarizeMixedAgePageOverlaps } from "../packages/core/src/cache-mixed-age-page-overlap.ts";

const SOURCE = "sample-directory";
const QUERY_TEXT = "overlap boundary check";

function nextUtcMidnightFrom(timestamp) {
  const date = new Date(timestamp);
  return Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate() + 1,
  );
}

async function createDisposableCacheHarness(t, initialNow) {
  const rawDir = await mkdtemp(path.join(tmpdir(), "ct-overlap-boundary-"));
  const dir = await realpath(rawDir);
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const cachePath = path.join(dir, "cache.json");
  let now = initialNow;
  let totalRequests = 0;
  const pageRequests = new Map();
  const cache = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: () => now,
  });

  const fetchPage = (page, policy, callbackResults) =>
    cache.search(SOURCE, { text: QUERY_TEXT, page }, policy, async () => {
      totalRequests += 1;
      pageRequests.set(page, (pageRequests.get(page) ?? 0) + 1);
      return { ok: true, results: callbackResults };
    });

  return {
    cachePath,
    getNow: () => now,
    setNow: (value) => {
      now = value;
    },
    getTotalRequests: () => totalRequests,
    getPageRequests: (page) => pageRequests.get(page) ?? 0,
    fetchPage,
  };
}

function toAgeEntries(receipts) {
  return receipts.map(({ page, answer }) => ({
    source: SOURCE,
    page,
    answer,
  }));
}

function toIdentityInputs(receipts) {
  return receipts.map(({ page, answer }) => ({
    source: SOURCE,
    page,
    identities: answer.ok ? answer.results.map((item) => item.id) : [],
  }));
}

test("repeated listing across staggered cached pages exposes the exact page due for refresh", async (t) => {
  const t0 = Date.UTC(2026, 7, 15, 10, 0, 0);
  const t1 = t0 + 150;
  const t2 = t0 + 300;
  const originalPolicy = { saveToDisk: true, keepMs: 1_200, dailyLimit: 10 };
  const shortenedPolicy = { saveToDisk: true, keepMs: 600, dailyLimit: 10 };
  const effectiveKeepMs = Math.min(
    originalPolicy.keepMs,
    shortenedPolicy.keepMs,
  );
  const page1ExpiresAt = t0 + effectiveKeepMs;
  const page2ExpiresAt = t1 + effectiveKeepMs;

  const harness = await createDisposableCacheHarness(t, t0);

  const initialPage1 = await harness.fetchPage(1, originalPolicy, [
    { id: "shared-listing" },
    { id: "page-1-only" },
  ]);
  harness.setNow(t1);
  const initialPage2 = await harness.fetchPage(2, originalPolicy, [
    { id: "shared-listing" },
    { id: "page-2-only" },
  ]);
  harness.setNow(t2);
  const initialPage3 = await harness.fetchPage(3, originalPolicy, []);

  assert.equal(harness.getTotalRequests(), 3);
  assert.equal(initialPage1.fetchedAt, t0);
  assert.equal(initialPage2.fetchedAt, t1);
  assert.equal(initialPage3.fetchedAt, t2);

  // Just before the oldest page expires under the shortened policy, all pages hit cache.
  harness.setNow(page1ExpiresAt - 1);
  const preExpiryReceipts = [
    {
      page: 1,
      answer: await harness.fetchPage(1, shortenedPolicy, [
        { id: "unexpected-p1" },
      ]),
    },
    {
      page: 2,
      answer: await harness.fetchPage(2, shortenedPolicy, [
        { id: "unexpected-p2" },
      ]),
    },
    {
      page: 3,
      answer: await harness.fetchPage(3, shortenedPolicy, [
        { id: "unexpected-p3" },
      ]),
    },
  ];
  assert.equal(harness.getTotalRequests(), 3);
  for (const { answer } of preExpiryReceipts) {
    assert.equal(answer.ok, true);
    assert.equal(answer.fromCache, true);
  }

  // Inspect the single set of receipts without touching disk state or issuing requests.
  const snapshotBefore = await readFile(harness.cachePath, "utf8");
  const preProjection = explainCacheHitRefreshDue({
    entries: toAgeEntries(preExpiryReceipts),
    originalPolicy,
    currentPolicy: shortenedPolicy,
    now: harness.getNow,
  });
  const preOverlaps = summarizeMixedAgePageOverlaps(
    preProjection.summary,
    toIdentityInputs(preExpiryReceipts),
  );
  assert.equal(await readFile(harness.cachePath, "utf8"), snapshotBefore);
  assert.equal(harness.getTotalRequests(), 3);

  assert.equal(preProjection.effectiveKeepMs, effectiveKeepMs);
  assert.equal(preProjection.nextExpiry?.expiresAt, page1ExpiresAt);
  assert.equal(preProjection.nextExpiry?.remainingMs, 1);
  assert.deepEqual(
    preProjection.nextExpiry?.pages.map((entry) => ({
      source: entry.source,
      page: entry.page,
    })),
    [{ source: SOURCE, page: 1 }],
  );
  assert.deepEqual(preOverlaps.overlaps, [
    {
      source: SOURCE,
      identity: "shared-listing",
      kind: "different-age-pages",
      withinResponse: false,
      sameAge: false,
      occurrences: [
        { source: SOURCE, page: 1, fetchedAt: t0, fromCache: true, count: 1 },
        { source: SOURCE, page: 2, fetchedAt: t1, fromCache: true, count: 1 },
      ],
    },
  ]);

  // At page 1's exact expiry timestamp, projection marks only page 1 as expired.
  harness.setNow(page1ExpiresAt);
  const boundaryProjection = explainCacheHitRefreshDue({
    entries: toAgeEntries(preExpiryReceipts),
    originalPolicy,
    currentPolicy: shortenedPolicy,
    now: harness.getNow,
  });
  assert.equal(boundaryProjection.pages[0].source, SOURCE);
  assert.equal(boundaryProjection.pages[0].status, "cached-expired");
  assert.equal(boundaryProjection.pages[0].wouldReuse, false);
  assert.equal(boundaryProjection.pages[0].remainingMs, 0);
  assert.equal(boundaryProjection.pages[0].limitingPolicy, "current");

  assert.equal(boundaryProjection.pages[1].source, SOURCE);
  assert.equal(boundaryProjection.pages[1].status, "cached-fresh");
  assert.equal(boundaryProjection.pages[1].wouldReuse, true);
  assert.equal(
    boundaryProjection.pages[1].remainingMs,
    page2ExpiresAt - page1ExpiresAt,
  );

  assert.equal(boundaryProjection.pages[2].status, "cached-fresh");
  assert.equal(boundaryProjection.pages[2].empty, true);
  assert.equal(boundaryProjection.pages[2].wouldReuse, true);
  assert.equal(boundaryProjection.nextExpiry?.expiresAt, page2ExpiresAt);
  assert.deepEqual(
    boundaryProjection.nextExpiry?.pages.map((entry) => entry.page),
    [2],
  );

  // Repeat the search: only page 1 calls the fixture callback.
  const refreshedReceipts = [
    {
      page: 1,
      answer: await harness.fetchPage(1, shortenedPolicy, [
        { id: "shared-listing" },
        { id: "page-1-refreshed" },
      ]),
    },
    {
      page: 2,
      answer: await harness.fetchPage(2, shortenedPolicy, [
        { id: "unexpected-p2" },
      ]),
    },
    {
      page: 3,
      answer: await harness.fetchPage(3, shortenedPolicy, [
        { id: "unexpected-p3" },
      ]),
    },
  ];

  assert.equal(harness.getTotalRequests(), 4);
  assert.equal(harness.getPageRequests(1), 2);
  assert.equal(harness.getPageRequests(2), 1);
  assert.equal(harness.getPageRequests(3), 1);

  assert.equal(refreshedReceipts[0].answer.ok, true);
  assert.equal(refreshedReceipts[0].answer.fromCache, undefined);
  assert.equal(refreshedReceipts[0].answer.fetchedAt, page1ExpiresAt);
  assert.deepEqual(
    refreshedReceipts[0].answer.results.map((item) => item.id),
    ["shared-listing", "page-1-refreshed"],
  );

  assert.equal(refreshedReceipts[1].answer.ok, true);
  assert.equal(refreshedReceipts[1].answer.fromCache, true);
  assert.equal(refreshedReceipts[1].answer.fetchedAt, t1);
  assert.deepEqual(
    refreshedReceipts[1].answer.results.map((item) => item.id),
    ["shared-listing", "page-2-only"],
  );

  assert.equal(refreshedReceipts[2].answer.ok, true);
  assert.equal(refreshedReceipts[2].answer.fromCache, true);
  assert.equal(refreshedReceipts[2].answer.fetchedAt, t2);
  assert.deepEqual(refreshedReceipts[2].answer.results, []);

  const postProjection = explainCacheHitRefreshDue({
    entries: toAgeEntries(refreshedReceipts),
    originalPolicy,
    currentPolicy: shortenedPolicy,
    now: harness.getNow,
  });
  const postOverlaps = summarizeMixedAgePageOverlaps(
    postProjection.summary,
    toIdentityInputs(refreshedReceipts),
  );

  assert.equal(postProjection.pages[0].status, "fresh-noncached");
  assert.equal(postProjection.pages[1].status, "cached-fresh");
  assert.equal(postProjection.pages[2].status, "cached-fresh");
  assert.deepEqual(postOverlaps.overlaps, [
    {
      source: SOURCE,
      identity: "shared-listing",
      kind: "fresh-and-reused-pages",
      withinResponse: false,
      sameAge: false,
      occurrences: [
        {
          source: SOURCE,
          page: 1,
          fetchedAt: page1ExpiresAt,
          fromCache: false,
          count: 1,
        },
        { source: SOURCE, page: 2, fetchedAt: t1, fromCache: true, count: 1 },
      ],
    },
  ]);
});

test("exhausted daily allowance skips only the expired page and preserves fresh cached pages", async (t) => {
  const t0 = Date.UTC(2026, 7, 15, 10, 0, 0);
  const t1 = t0 + 150;
  const t2 = t0 + 300;
  const dailyLimit = 3;
  const originalPolicy = { saveToDisk: true, keepMs: 1_200, dailyLimit };
  const shortenedPolicy = { saveToDisk: true, keepMs: 600, dailyLimit };
  const effectiveKeepMs = Math.min(
    originalPolicy.keepMs,
    shortenedPolicy.keepMs,
  );
  const page1ExpiresAt = t0 + effectiveKeepMs;
  const page2ExpiresAt = t1 + effectiveKeepMs;
  const expectedRetryAt = nextUtcMidnightFrom(page1ExpiresAt);

  const harness = await createDisposableCacheHarness(t, t0);

  await harness.fetchPage(1, originalPolicy, [
    { id: "shared-listing" },
    { id: "page-1-only" },
  ]);
  harness.setNow(t1);
  await harness.fetchPage(2, originalPolicy, [
    { id: "shared-listing" },
    { id: "page-2-only" },
  ]);
  harness.setNow(t2);
  await harness.fetchPage(3, originalPolicy, []);
  assert.equal(harness.getTotalRequests(), dailyLimit);

  // One millisecond before expiry, all cached pages are still served with zero new requests.
  harness.setNow(page1ExpiresAt - 1);
  for (const page of [1, 2, 3]) {
    const cached = await harness.fetchPage(page, shortenedPolicy, [
      { id: "must-not-run" },
    ]);
    assert.equal(cached.ok, true);
    assert.equal(cached.fromCache, true);
  }
  assert.equal(harness.getTotalRequests(), dailyLimit);

  // Exactly at page 1's expiry, page 1 is blocked by the daily allowance and names the source.
  harness.setNow(page1ExpiresAt);
  const exhaustedReceipts = [
    {
      page: 1,
      answer: await harness.fetchPage(1, shortenedPolicy, [
        { id: "must-not-run-p1" },
      ]),
    },
    {
      page: 2,
      answer: await harness.fetchPage(2, shortenedPolicy, [
        { id: "must-not-run-p2" },
      ]),
    },
    {
      page: 3,
      answer: await harness.fetchPage(3, shortenedPolicy, [
        { id: "must-not-run-p3" },
      ]),
    },
  ];

  assert.equal(harness.getTotalRequests(), dailyLimit);
  assert.equal(harness.getPageRequests(1), 1);
  assert.equal(harness.getPageRequests(2), 1);
  assert.equal(harness.getPageRequests(3), 1);

  assert.equal(exhaustedReceipts[0].answer.ok, false);
  assert.equal(exhaustedReceipts[0].answer.kind, "limit-reached");
  assert.match(exhaustedReceipts[0].answer.message, new RegExp(SOURCE));
  assert.equal(exhaustedReceipts[0].answer.retryAt, expectedRetryAt);

  assert.equal(exhaustedReceipts[1].answer.ok, true);
  assert.equal(exhaustedReceipts[1].answer.fromCache, true);
  assert.equal(exhaustedReceipts[1].answer.fetchedAt, t1);
  assert.deepEqual(
    exhaustedReceipts[1].answer.results.map((item) => item.id),
    ["shared-listing", "page-2-only"],
  );

  assert.equal(exhaustedReceipts[2].answer.ok, true);
  assert.equal(exhaustedReceipts[2].answer.fromCache, true);
  assert.equal(exhaustedReceipts[2].answer.fetchedAt, t2);
  assert.deepEqual(exhaustedReceipts[2].answer.results, []);

  const projection = explainCacheHitRefreshDue({
    entries: toAgeEntries(exhaustedReceipts),
    originalPolicy,
    currentPolicy: shortenedPolicy,
    now: harness.getNow,
  });
  const overlaps = summarizeMixedAgePageOverlaps(
    projection.summary,
    toIdentityInputs(exhaustedReceipts),
  );

  assert.equal(projection.pages[0].source, SOURCE);
  assert.equal(projection.pages[0].status, "skipped");
  assert.equal(projection.pages[0].wouldReuse, false);
  assert.equal(projection.pages[0].retryAt, expectedRetryAt);

  assert.equal(projection.pages[1].source, SOURCE);
  assert.equal(projection.pages[1].status, "cached-fresh");
  assert.equal(projection.pages[1].wouldReuse, true);
  assert.equal(
    projection.pages[1].remainingMs,
    page2ExpiresAt - page1ExpiresAt,
  );

  assert.equal(projection.pages[2].status, "cached-fresh");
  assert.equal(projection.pages[2].empty, true);
  assert.equal(projection.nextExpiry?.expiresAt, page2ExpiresAt);

  assert.deepEqual(overlaps.pages, [
    {
      source: SOURCE,
      page: 1,
      outcome: "skipped",
      fetchedAt: null,
      fromCache: false,
      identityCount: 0,
      retryAt: expectedRetryAt,
    },
    {
      source: SOURCE,
      page: 2,
      outcome: "success",
      fetchedAt: t1,
      fromCache: true,
      identityCount: 2,
    },
    {
      source: SOURCE,
      page: 3,
      outcome: "success",
      fetchedAt: t2,
      fromCache: true,
      identityCount: 0,
    },
  ]);
  assert.deepEqual(overlaps.overlaps, []);
});
