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

const SOURCE = "local-catalog";
const QUERY_TEXT = "repeated listing sample";

const identityOf = (item) => item.id;

async function withTempCache(t, initialNow) {
  const rawDir = await mkdtemp(path.join(tmpdir(), "ct-stale-dup-"));
  const dir = await realpath(rawDir);
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const cachePath = path.join(dir, "search-cache.json");
  let now = initialNow;
  let requests = 0;
  const requestsByPage = new Map();
  const file = nodeCacheFile(cachePath);
  const cache = createSearchCache({ file, now: () => now });

  const searchPage = (page, policy, results) =>
    cache.search(SOURCE, { text: QUERY_TEXT, page }, policy, async () => {
      requests += 1;
      requestsByPage.set(page, (requestsByPage.get(page) ?? 0) + 1);
      return { ok: true, results };
    });

  return {
    cachePath,
    getNow: () => now,
    setNow: (value) => {
      now = value;
    },
    getRequests: () => requests,
    getPageRequests: (page) => requestsByPage.get(page) ?? 0,
    searchPage,
  };
}

function buildEntries(answers) {
  return answers.map(({ page, answer }) => ({
    source: SOURCE,
    page,
    answer,
  }));
}

function buildIdentityInputs(answers) {
  return answers.map(({ page, answer }) => ({
    source: SOURCE,
    page,
    identities: answer.ok ? answer.results.map(identityOf) : [],
  }));
}

test("repeated listing across mixed-age cached pages still triggers refresh at older page expiry", async (t) => {
  const t0 = Date.UTC(2026, 5, 1, 12, 0, 0);
  const t1 = t0 + 100;
  const t2 = t0 + 200;
  const originalPolicy = { saveToDisk: true, keepMs: 1_000, dailyLimit: 10 };
  const shortenedPolicy = { saveToDisk: true, keepMs: 500, dailyLimit: 10 };
  const olderExpiresAt = t0 + shortenedPolicy.keepMs;

  const harness = await withTempCache(t, t0);

  // Seed pages at different times: shared identity on pages 1 and 2,
  // distinct companions, and an empty third page.
  const seed1 = await harness.searchPage(1, originalPolicy, [
    { id: "shared" },
    { id: "companion-one" },
  ]);
  harness.setNow(t1);
  const seed2 = await harness.searchPage(2, originalPolicy, [
    { id: "shared" },
    { id: "companion-two" },
  ]);
  harness.setNow(t2);
  const seed3 = await harness.searchPage(3, originalPolicy, []);

  assert.equal(seed1.fetchedAt, t0);
  assert.equal(seed2.fetchedAt, t1);
  assert.equal(seed3.fetchedAt, t2);
  assert.equal(harness.getRequests(), 3);

  // Shorten retention and replay just before the older page expires.
  harness.setNow(olderExpiresAt - 1);
  const beforeAnswers = [
    {
      page: 1,
      answer: await harness.searchPage(1, shortenedPolicy, [
        { id: "unexpected-1" },
      ]),
    },
    {
      page: 2,
      answer: await harness.searchPage(2, shortenedPolicy, [
        { id: "unexpected-2" },
      ]),
    },
    {
      page: 3,
      answer: await harness.searchPage(3, shortenedPolicy, [
        { id: "unexpected-3" },
      ]),
    },
  ];
  assert.equal(harness.getRequests(), 3);
  for (const { answer } of beforeAnswers) {
    assert.equal(answer.ok, true);
    assert.equal(answer.fromCache, true);
  }
  assert.deepEqual(beforeAnswers[2].answer.results, []);

  const beforeSnapshot = await readFile(harness.cachePath, "utf8");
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
  assert.equal(await readFile(harness.cachePath, "utf8"), beforeSnapshot);
  assert.equal(harness.getRequests(), 3);

  assert.equal(beforeProjection.effectiveKeepMs, shortenedPolicy.keepMs);
  assert.deepEqual(
    beforeProjection.pages.map((p) => ({
      page: p.page,
      status: p.status,
      empty: p.empty,
      wouldReuse: p.wouldReuse,
      limitingPolicy: p.limitingPolicy,
    })),
    [
      {
        page: 1,
        status: "cached-fresh",
        empty: false,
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
        empty: true,
        wouldReuse: true,
        limitingPolicy: "current",
      },
    ],
  );
  assert.equal(beforeProjection.nextExpiry?.expiresAt, olderExpiresAt);
  assert.equal(beforeProjection.nextExpiry?.remainingMs, 1);
  assert.deepEqual(
    beforeProjection.nextExpiry?.pages.map((p) => p.page),
    [1],
  );
  assert.deepEqual(beforeOverlap.overlaps, [
    {
      source: SOURCE,
      identity: "shared",
      kind: "different-age-pages",
      withinResponse: false,
      sameAge: false,
      occurrences: [
        { source: SOURCE, page: 1, fetchedAt: t0, fromCache: true, count: 1 },
        { source: SOURCE, page: 2, fetchedAt: t1, fromCache: true, count: 1 },
      ],
    },
  ]);
  assert.equal(beforeOverlap.pages[2].identityCount, 0);

  // Move to exactly the older page's expiry.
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
  assert.equal(dueProjection.pages[1].wouldReuse, true);
  assert.equal(dueProjection.pages[2].status, "cached-fresh");
  assert.equal(dueProjection.pages[2].empty, true);
  assert.equal(
    dueProjection.nextExpiry?.expiresAt,
    t1 + shortenedPolicy.keepMs,
  );
  assert.deepEqual(
    dueProjection.nextExpiry?.pages.map((p) => p.page),
    [2],
  );

  // Replay all three pages: only page 1 should issue a new request.
  const atAnswers = [
    {
      page: 1,
      answer: await harness.searchPage(1, shortenedPolicy, [
        { id: "shared" },
        { id: "companion-one-refreshed" },
      ]),
    },
    {
      page: 2,
      answer: await harness.searchPage(2, shortenedPolicy, [
        { id: "unexpected-2" },
      ]),
    },
    {
      page: 3,
      answer: await harness.searchPage(3, shortenedPolicy, [
        { id: "unexpected-3" },
      ]),
    },
  ];

  assert.equal(harness.getRequests(), 4);
  assert.equal(harness.getPageRequests(1), 2);
  assert.equal(harness.getPageRequests(2), 1);
  assert.equal(harness.getPageRequests(3), 1);
  assert.equal(atAnswers[0].answer.fromCache, undefined);
  assert.equal(atAnswers[0].answer.fetchedAt, olderExpiresAt);
  assert.equal(atAnswers[1].answer.fromCache, true);
  assert.equal(atAnswers[1].answer.fetchedAt, t1);
  assert.equal(atAnswers[2].answer.fromCache, true);
  assert.equal(atAnswers[2].answer.fetchedAt, t2);
  assert.deepEqual(atAnswers[2].answer.results, []);

  const afterSnapshot = await readFile(harness.cachePath, "utf8");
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
  assert.equal(await readFile(harness.cachePath, "utf8"), afterSnapshot);
  assert.equal(harness.getRequests(), 4);

  assert.equal(afterProjection.pages[0].status, "fresh-noncached");
  assert.equal(afterProjection.pages[1].status, "cached-fresh");
  assert.equal(afterProjection.pages[2].status, "cached-fresh");
  assert.equal(afterProjection.pages[2].empty, true);
  assert.equal(
    afterProjection.nextExpiry?.expiresAt,
    t1 + shortenedPolicy.keepMs,
  );
  assert.deepEqual(afterOverlap.overlaps, [
    {
      source: SOURCE,
      identity: "shared",
      kind: "fresh-and-reused-pages",
      withinResponse: false,
      sameAge: false,
      occurrences: [
        {
          source: SOURCE,
          page: 1,
          fetchedAt: olderExpiresAt,
          fromCache: false,
          count: 1,
        },
        { source: SOURCE, page: 2, fetchedAt: t1, fromCache: true, count: 1 },
      ],
    },
  ]);
});

test("exhausted daily allowance still serves fresh pages and names the skipped source for the expired page", async (t) => {
  const t0 = Date.UTC(2026, 5, 1, 12, 0, 0);
  const t1 = t0 + 100;
  const t2 = t0 + 200;
  const nextUtcMidnight = Date.UTC(2026, 5, 2, 0, 0, 0);
  const originalPolicy = { saveToDisk: true, keepMs: 1_000, dailyLimit: 3 };
  const shortenedPolicy = { saveToDisk: true, keepMs: 500, dailyLimit: 3 };
  const olderExpiresAt = t0 + shortenedPolicy.keepMs;

  const harness = await withTempCache(t, t0);

  // Seeding three pages exhausts the daily allowance of 3 requests.
  await harness.searchPage(1, originalPolicy, [
    { id: "shared" },
    { id: "companion-one" },
  ]);
  harness.setNow(t1);
  await harness.searchPage(2, originalPolicy, [
    { id: "shared" },
    { id: "companion-two" },
  ]);
  harness.setNow(t2);
  await harness.searchPage(3, originalPolicy, []);
  assert.equal(harness.getRequests(), 3);

  // Just before the older page expires, all three pages still hit cache.
  harness.setNow(olderExpiresAt - 1);
  for (const page of [1, 2, 3]) {
    const hit = await harness.searchPage(page, shortenedPolicy, [
      { id: "unexpected" },
    ]);
    assert.equal(hit.ok, true);
    assert.equal(hit.fromCache, true);
  }
  assert.equal(harness.getRequests(), 3);

  // At the older page's expiry, page 1 is skipped and names the source,
  // while pages 2 and 3 continue serving from cache.
  harness.setNow(olderExpiresAt);
  const exhaustedAnswers = [
    {
      page: 1,
      answer: await harness.searchPage(1, shortenedPolicy, [
        { id: "should-not-run" },
      ]),
    },
    {
      page: 2,
      answer: await harness.searchPage(2, shortenedPolicy, [
        { id: "should-not-run" },
      ]),
    },
    {
      page: 3,
      answer: await harness.searchPage(3, shortenedPolicy, [
        { id: "should-not-run" },
      ]),
    },
  ];

  assert.equal(harness.getRequests(), 3);
  assert.equal(harness.getPageRequests(1), 1);
  assert.equal(exhaustedAnswers[0].answer.ok, false);
  assert.equal(exhaustedAnswers[0].answer.kind, "limit-reached");
  assert.match(exhaustedAnswers[0].answer.message, new RegExp(SOURCE));
  assert.equal(exhaustedAnswers[0].answer.retryAt, nextUtcMidnight);

  assert.equal(exhaustedAnswers[1].answer.ok, true);
  assert.equal(exhaustedAnswers[1].answer.fromCache, true);
  assert.deepEqual(exhaustedAnswers[1].answer.results, [
    { id: "shared" },
    { id: "companion-two" },
  ]);

  assert.equal(exhaustedAnswers[2].answer.ok, true);
  assert.equal(exhaustedAnswers[2].answer.fromCache, true);
  assert.deepEqual(exhaustedAnswers[2].answer.results, []);

  const projection = explainCacheHitRefreshDue({
    entries: buildEntries(exhaustedAnswers),
    originalPolicy,
    currentPolicy: shortenedPolicy,
    now: harness.getNow,
  });
  const overlap = summarizeMixedAgePageOverlaps(
    projection.summary,
    buildIdentityInputs(exhaustedAnswers),
  );

  assert.equal(projection.pages[0].status, "skipped");
  assert.equal(projection.pages[0].wouldReuse, false);
  assert.equal(projection.pages[0].retryAt, nextUtcMidnight);
  assert.equal(projection.pages[1].status, "cached-fresh");
  assert.equal(projection.pages[1].wouldReuse, true);
  assert.equal(projection.pages[2].status, "cached-fresh");
  assert.equal(projection.pages[2].empty, true);
  assert.equal(projection.nextExpiry?.expiresAt, t1 + shortenedPolicy.keepMs);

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
  assert.deepEqual(overlap.overlaps, []);
});
