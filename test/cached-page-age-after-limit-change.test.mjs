import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { summarizeMixedAgePageOverlaps } from "../packages/core/src/cache-mixed-age-page-overlap.ts";
import { summarizeCacheResultAges } from "../packages/core/src/cache-result-age-summary.ts";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const SOURCE = "fixture-source";
const DAY = "2026-12-30";
const DAY_START = Date.UTC(2026, 11, 30, 10, 0, 0);
const NEXT_MIDNIGHT = Date.UTC(2026, 11, 31);
const KEEP_MS = 60_000;

async function sandbox(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "cached-page-age-after-limit-change-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function countKey(source, day) {
  return JSON.stringify([source, day]);
}

function pageInput(page) {
  return { text: "shared query", page };
}

function policyWithLimit(dailyLimit) {
  return { saveToDisk: true, keepMs: KEEP_MS, dailyLimit };
}

test("reuses valid page, reports limited miss without fetch time, and reconciles overlap after raising allowance", async (t) => {
  const cachePath = join(await sandbox(t), "cache.json");
  let now = DAY_START;
  const fetches = [];
  const openCache = () =>
    createSearchCache({ file: nodeCacheFile(cachePath), now: () => now });
  const fakeFetch = (page, ids) => async () => {
    fetches.push({ source: SOURCE, page, at: now });
    return {
      ok: true,
      results: ids.map((id) => ({ id })),
    };
  };

  // Warm two adjacent pages at different times.
  const initial = openCache();
  const pageOneFetchedAt = now;
  const warmOne = await initial.search(
    SOURCE,
    pageInput(1),
    policyWithLimit(5),
    fakeFetch(1, ["shared-item", "page-1-old"]),
  );
  assert.deepEqual(warmOne, {
    ok: true,
    results: [{ id: "shared-item" }, { id: "page-1-old" }],
    fetchedAt: pageOneFetchedAt,
  });

  now = DAY_START + 30_000;
  const pageTwoFetchedAt = now;
  const warmTwo = await initial.search(
    SOURCE,
    pageInput(2),
    policyWithLimit(5),
    fakeFetch(2, ["shared-item", "page-2-kept"]),
  );
  assert.deepEqual(warmTwo, {
    ok: true,
    results: [{ id: "shared-item" }, { id: "page-2-kept" }],
    fetchedAt: pageTwoFetchedAt,
  });
  assert.equal(fetches.length, 2);

  // Lower the allowance to the exact amount already used.
  const loweredPolicy = policyWithLimit(2);

  // Just before the first page expires, both pages are reused with no request.
  now = pageOneFetchedAt + KEEP_MS - 1;
  const beforeExpiry = openCache();
  const hitOneBefore = await beforeExpiry.search(
    SOURCE,
    pageInput(1),
    loweredPolicy,
    fakeFetch(1, ["unexpected-before-expiry"]),
  );
  const hitTwoBefore = await beforeExpiry.search(
    SOURCE,
    pageInput(2),
    loweredPolicy,
    fakeFetch(2, ["unexpected-before-expiry"]),
  );
  assert.equal(hitOneBefore.fromCache, true);
  assert.equal(hitOneBefore.fetchedAt, pageOneFetchedAt);
  assert.equal(hitTwoBefore.fromCache, true);
  assert.equal(hitTwoBefore.fetchedAt, pageTwoFetchedAt);
  assert.equal(fetches.length, 2);

  // Cross the first page's expiry while the second page is still reusable.
  now = pageOneFetchedAt + KEEP_MS;
  const atExpiry = openCache();
  const reusedTwoAtExpiry = await atExpiry.search(
    SOURCE,
    pageInput(2),
    loweredPolicy,
    fakeFetch(2, ["unexpected-page-2-refresh"]),
  );
  const missedOneAtExpiry = await atExpiry.search(
    SOURCE,
    pageInput(1),
    loweredPolicy,
    fakeFetch(1, ["unexpected-page-1-refresh"]),
  );

  assert.deepEqual(reusedTwoAtExpiry, {
    ok: true,
    results: [{ id: "shared-item" }, { id: "page-2-kept" }],
    fetchedAt: pageTwoFetchedAt,
    fromCache: true,
  });
  assert.equal(missedOneAtExpiry.ok, false);
  assert.equal(missedOneAtExpiry.kind, "limit-reached");
  assert.match(missedOneAtExpiry.message, new RegExp(SOURCE));
  assert.equal(missedOneAtExpiry.retryAt, NEXT_MIDNIGHT);
  assert.equal("fetchedAt" in missedOneAtExpiry, false);
  assert.equal(fetches.length, 2);

  const savedAtExpiry = JSON.parse(await readFile(cachePath, "utf8"));
  assert.deepEqual(savedAtExpiry.counts, { [countKey(SOURCE, DAY)]: 2 });

  const exhaustedAges = summarizeCacheResultAges(
    [
      { source: SOURCE, page: 1, answer: missedOneAtExpiry },
      { source: SOURCE, page: 2, answer: reusedTwoAtExpiry },
    ],
    now,
  );
  assert.deepEqual(exhaustedAges.pages, [
    {
      source: SOURCE,
      page: 1,
      outcome: "skipped",
      empty: false,
      fromCache: false,
      fetchedAt: null,
      ageMs: null,
      retryAt: NEXT_MIDNIGHT,
    },
    {
      source: SOURCE,
      page: 2,
      outcome: "success",
      empty: false,
      fromCache: true,
      fetchedAt: pageTwoFetchedAt,
      ageMs: now - pageTwoFetchedAt,
    },
  ]);
  assert.deepEqual(exhaustedAges.sources, [
    {
      source: SOURCE,
      pageCount: 2,
      successfulCount: 1,
      emptyCount: 0,
      skippedCount: 1,
      oldestFetchedAt: pageTwoFetchedAt,
      newestFetchedAt: pageTwoFetchedAt,
      ageMs: now - pageTwoFetchedAt,
    },
  ]);

  const exhaustedOverlaps = summarizeMixedAgePageOverlaps(exhaustedAges, [
    { source: SOURCE, page: 1, identities: [] },
    {
      source: SOURCE,
      page: 2,
      identities: reusedTwoAtExpiry.results.map((item) => item.id),
    },
  ]);
  assert.deepEqual(exhaustedOverlaps.pages, [
    {
      source: SOURCE,
      page: 1,
      outcome: "skipped",
      fetchedAt: null,
      fromCache: false,
      identityCount: 0,
      retryAt: NEXT_MIDNIGHT,
    },
    {
      source: SOURCE,
      page: 2,
      outcome: "success",
      fetchedAt: pageTwoFetchedAt,
      fromCache: true,
      identityCount: 2,
    },
  ]);
  assert.deepEqual(exhaustedOverlaps.overlaps, []);

  // Raise the allowance to permit refreshing only the expired page.
  now = DAY_START + 70_000;
  const pageOneRefreshedAt = now;
  const raisedPolicy = policyWithLimit(3);
  const afterRaise = openCache();
  const refreshedOne = await afterRaise.search(
    SOURCE,
    pageInput(1),
    raisedPolicy,
    fakeFetch(1, ["shared-item", "page-1-new"]),
  );
  const stillReusedTwo = await afterRaise.search(
    SOURCE,
    pageInput(2),
    raisedPolicy,
    fakeFetch(2, ["unexpected-page-2-refresh"]),
  );

  assert.deepEqual(refreshedOne, {
    ok: true,
    results: [{ id: "shared-item" }, { id: "page-1-new" }],
    fetchedAt: pageOneRefreshedAt,
  });
  assert.deepEqual(stillReusedTwo, {
    ok: true,
    results: [{ id: "shared-item" }, { id: "page-2-kept" }],
    fetchedAt: pageTwoFetchedAt,
    fromCache: true,
  });
  assert.deepEqual(fetches, [
    { source: SOURCE, page: 1, at: pageOneFetchedAt },
    { source: SOURCE, page: 2, at: pageTwoFetchedAt },
    { source: SOURCE, page: 1, at: pageOneRefreshedAt },
  ]);

  const savedTextAfterRaise = await readFile(cachePath, "utf8");
  const savedAfterRaise = JSON.parse(savedTextAfterRaise);
  assert.deepEqual(savedAfterRaise.counts, { [countKey(SOURCE, DAY)]: 3 });
  assert.deepEqual(
    Object.values(savedAfterRaise.results)
      .map((entry) => entry.fetchedAt)
      .sort((a, b) => a - b),
    [pageTwoFetchedAt, pageOneRefreshedAt],
  );

  // Reconcile shared listing occurrences using the mixed-age summary.
  const mixedAges = summarizeCacheResultAges(
    [
      { source: SOURCE, page: 1, answer: refreshedOne },
      { source: SOURCE, page: 2, answer: stillReusedTwo },
    ],
    now,
  );
  assert.deepEqual(mixedAges.sources, [
    {
      source: SOURCE,
      pageCount: 2,
      successfulCount: 2,
      emptyCount: 0,
      skippedCount: 0,
      oldestFetchedAt: pageTwoFetchedAt,
      newestFetchedAt: pageOneRefreshedAt,
      ageMs: pageOneRefreshedAt - pageTwoFetchedAt,
    },
  ]);

  const overlaps = summarizeMixedAgePageOverlaps(mixedAges, [
    {
      source: SOURCE,
      page: 1,
      identities: refreshedOne.results.map((item) => item.id),
    },
    {
      source: SOURCE,
      page: 2,
      identities: stillReusedTwo.results.map((item) => item.id),
    },
  ]);
  assert.deepEqual(overlaps.overlaps, [
    {
      source: SOURCE,
      identity: "shared-item",
      kind: "fresh-and-reused-pages",
      withinResponse: false,
      sameAge: false,
      occurrences: [
        {
          source: SOURCE,
          page: 1,
          fetchedAt: pageOneRefreshedAt,
          fromCache: false,
          count: 1,
        },
        {
          source: SOURCE,
          page: 2,
          fetchedAt: pageTwoFetchedAt,
          fromCache: true,
          count: 1,
        },
      ],
    },
  ]);
  assert.equal(fetches.length, 3);
  assert.equal(await readFile(cachePath, "utf8"), savedTextAfterRaise);
});

test("lowering allowance below used count blocks misses until raised and caps subsequent refreshes", async (t) => {
  const cachePath = join(await sandbox(t), "cache.json");
  let now = DAY_START;
  const fetches = [];
  const openCache = () =>
    createSearchCache({ file: nodeCacheFile(cachePath), now: () => now });
  const fakeFetch = (page, ids) => async () => {
    fetches.push({ page, at: now });
    return {
      ok: true,
      results: ids.map((id) => ({ id })),
    };
  };

  const initial = openCache();
  await initial.search(
    SOURCE,
    pageInput(1),
    policyWithLimit(4),
    fakeFetch(1, ["dup"]),
  );
  now = DAY_START + 20_000;
  const pageTwoFetchedAt = now;
  await initial.search(
    SOURCE,
    pageInput(2),
    policyWithLimit(4),
    fakeFetch(2, ["dup"]),
  );
  assert.equal(fetches.length, 2);

  // Lower below the already-used count of 2.
  now = DAY_START + KEEP_MS;
  const belowUsed = openCache();
  const hitTwo = await belowUsed.search(
    SOURCE,
    pageInput(2),
    policyWithLimit(1),
    fakeFetch(2, ["unexpected"]),
  );
  const missOne = await belowUsed.search(
    SOURCE,
    pageInput(1),
    policyWithLimit(1),
    fakeFetch(1, ["unexpected"]),
  );
  assert.equal(hitTwo.fromCache, true);
  assert.equal(hitTwo.fetchedAt, pageTwoFetchedAt);
  assert.equal(missOne.ok, false);
  assert.equal(missOne.kind, "limit-reached");
  assert.match(missOne.message, new RegExp(SOURCE));
  assert.equal("fetchedAt" in missOne, false);
  assert.equal(fetches.length, 2);

  // Raise to 3: page 1 refreshes, page 3 is refused because only one slot opened.
  const raised = openCache();
  const refreshedOne = await raised.search(
    SOURCE,
    pageInput(1),
    policyWithLimit(3),
    fakeFetch(1, ["dup", "fresh"]),
  );
  const missThree = await raised.search(
    SOURCE,
    pageInput(3),
    policyWithLimit(3),
    fakeFetch(3, ["unexpected"]),
  );
  assert.equal(refreshedOne.ok, true);
  assert.equal(refreshedOne.fetchedAt, now);
  assert.equal(missThree.ok, false);
  assert.equal(missThree.kind, "limit-reached");
  assert.match(missThree.message, new RegExp(SOURCE));
  assert.equal(fetches.length, 3);

  const summary = summarizeCacheResultAges(
    [
      { source: SOURCE, page: 1, answer: refreshedOne },
      { source: SOURCE, page: 2, answer: hitTwo },
      { source: SOURCE, page: 3, answer: missThree },
    ],
    now,
  );
  assert.equal(summary.pages[2].outcome, "skipped");
  assert.equal(summary.pages[2].fetchedAt, null);
  assert.equal(summary.pages[2].ageMs, null);
  assert.equal(summary.sources[0].skippedCount, 1);

  const saved = JSON.parse(await readFile(cachePath, "utf8"));
  assert.deepEqual(saved.counts, { [countKey(SOURCE, DAY)]: 3 });
});
