import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";
import { explainCacheHitRefreshDue } from "../packages/core/src/cache-hit-refresh-due.ts";
import { summarizeMixedAgePageOverlaps } from "../packages/core/src/cache-mixed-age-page-overlap.ts";

const SOURCE = "synthetic-catalog";
const QUERY = "synthetic overlapping listings";

async function withTempCache(run) {
  const rawDir = await mkdtemp(
    join(tmpdir(), "ct-toolbelts-overlap-boundaries-"),
  );
  const dir = await realpath(rawDir);
  const cachePath = join(dir, "search-cache.json");
  try {
    await run({ cachePath, file: nodeCacheFile(cachePath) });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function identitiesOf(answer) {
  if (!answer.ok) return [];
  return answer.results.map((item) => item.id);
}

function projectedCoveredIdentities(report, pageEntries) {
  const ids = new Set();
  for (let i = 0; i < report.pages.length; i++) {
    if (report.pages[i].wouldReuse === true) {
      for (const id of identitiesOf(pageEntries[i].answer)) ids.add(id);
    }
  }
  return [...ids].sort();
}

function readDiskEntries(text) {
  const parsed = JSON.parse(text);
  return Object.values(parsed.results);
}

function readDiskCount(text, source, isoDay) {
  const parsed = JSON.parse(text);
  return parsed.counts[JSON.stringify([source, isoDay])] ?? 0;
}

test("projects and verifies overlapping pages across retention boundaries and refresh without shared listing", async () => {
  await withTempCache(async ({ cachePath, file }) => {
    let now = Date.UTC(2026, 5, 1, 12, 0, 0);
    const isoDay = new Date(now).toISOString().slice(0, 10);
    const keepMs = 1_000;
    const policy = { saveToDisk: true, keepMs, dailyLimit: 6 };
    const cache = createSearchCache({ file, now: () => now });
    let requests = 0;

    const searchPage = (page, results) =>
      cache.search(SOURCE, { text: QUERY, page }, policy, async () => {
        requests++;
        return { ok: true, results };
      });

    // T0: Cache older page 1 with both the shared listing and an older-only listing.
    const t0 = now;
    const page1Initial = await searchPage(1, [
      { id: "shared-listing" },
      { id: "older-only-listing" },
    ]);
    assert.equal(requests, 1);
    assert.equal(page1Initial.fromCache, undefined);
    assert.equal(page1Initial.fetchedAt, t0);
    const page1Expiry = t0 + keepMs;

    // T1: Cache newer page 2 with only the shared listing.
    const t1 = t0 + 400;
    now = t1;
    const page2Initial = await searchPage(2, [{ id: "shared-listing" }]);
    assert.equal(requests, 2);
    assert.equal(page2Initial.fromCache, undefined);
    assert.equal(page2Initial.fetchedAt, t1);
    const page2Expiry = t1 + keepMs;

    // Baseline overlap report: shared listing appears on two different-age fresh pages.
    const initialProjection = explainCacheHitRefreshDue({
      entries: [
        { source: SOURCE, page: 1, answer: page1Initial },
        { source: SOURCE, page: 2, answer: page2Initial },
      ],
      originalPolicy: policy,
      currentPolicy: policy,
      now: () => now,
    });
    const initialOverlaps = summarizeMixedAgePageOverlaps(
      initialProjection.summary,
      [
        { source: SOURCE, page: 1, identities: identitiesOf(page1Initial) },
        { source: SOURCE, page: 2, identities: identitiesOf(page2Initial) },
      ],
    );
    assert.deepEqual(
      initialOverlaps.overlaps.map((entry) => ({
        identity: entry.identity,
        kind: entry.kind,
        sameAge: entry.sameAge,
        pages: entry.occurrences.map((o) => ({
          page: o.page,
          fetchedAt: o.fetchedAt,
          fromCache: o.fromCache,
        })),
      })),
      [
        {
          identity: "shared-listing",
          kind: "different-age-pages",
          sameAge: false,
          pages: [
            { page: 1, fetchedAt: t0, fromCache: false },
            { page: 2, fetchedAt: t1, fromCache: false },
          ],
        },
      ],
    );

    // Just before page 1 retention boundary (page1Expiry - 1): both pages reusable.
    now = page1Expiry - 1;
    const beforeP1Entries = [
      { source: SOURCE, page: 1, answer: page1Initial },
      { source: SOURCE, page: 2, answer: page2Initial },
    ];
    const beforeP1Report = explainCacheHitRefreshDue({
      entries: beforeP1Entries,
      originalPolicy: policy,
      currentPolicy: policy,
      now: () => now,
    });
    assert.equal(beforeP1Report.effectiveKeepMs, keepMs);
    assert.equal(beforeP1Report.pages[0].wouldReuse, true);
    assert.equal(beforeP1Report.pages[0].remainingMs, 1);
    assert.equal(beforeP1Report.pages[0].expiresAt, page1Expiry);
    assert.equal(beforeP1Report.pages[1].wouldReuse, true);
    assert.equal(beforeP1Report.pages[1].remainingMs, page2Expiry - now);
    assert.equal(beforeP1Report.pages[1].expiresAt, page2Expiry);
    assert.equal(beforeP1Report.nextExpiry.expiresAt, page1Expiry);
    assert.equal(beforeP1Report.nextExpiry.remainingMs, 1);
    assert.deepEqual(
      beforeP1Report.nextExpiry.pages.map((p) => p.page),
      [1],
    );
    assert.deepEqual(
      projectedCoveredIdentities(beforeP1Report, beforeP1Entries),
      ["older-only-listing", "shared-listing"],
    );

    // Actual local cache reads confirm both hit with no upstream requests.
    const page1HitBefore = await searchPage(1, [{ id: "should-not-run" }]);
    const page2HitBefore = await searchPage(2, [{ id: "should-not-run" }]);
    assert.equal(requests, 2);
    assert.equal(page1HitBefore.fromCache, true);
    assert.equal(page2HitBefore.fromCache, true);
    assert.deepEqual(
      [
        ...new Set([
          ...identitiesOf(page1HitBefore),
          ...identitiesOf(page2HitBefore),
        ]),
      ].sort(),
      ["older-only-listing", "shared-listing"],
    );

    // Exactly at page 1 retention boundary (page1Expiry): only page 2 stays reusable.
    now = page1Expiry;
    const atP1Entries = [
      { source: SOURCE, page: 1, answer: page1HitBefore },
      { source: SOURCE, page: 2, answer: page2HitBefore },
    ];
    const atP1Report = explainCacheHitRefreshDue({
      entries: atP1Entries,
      originalPolicy: policy,
      currentPolicy: policy,
      now: () => now,
    });
    assert.equal(atP1Report.pages[0].status, "cached-expired");
    assert.equal(atP1Report.pages[0].wouldReuse, false);
    assert.equal(atP1Report.pages[0].remainingMs, 0);
    assert.equal(atP1Report.pages[1].status, "cached-fresh");
    assert.equal(atP1Report.pages[1].wouldReuse, true);
    assert.equal(atP1Report.pages[1].remainingMs, page2Expiry - now);
    assert.equal(atP1Report.nextExpiry.expiresAt, page2Expiry);
    assert.deepEqual(projectedCoveredIdentities(atP1Report, atP1Entries), [
      "shared-listing",
    ]);

    // Check local cache file directly at the exact boundary before refreshing page 1.
    const diskAtP1 = await readFile(cachePath, "utf8");
    const reusableOnDiskAtP1 = readDiskEntries(diskAtP1).filter(
      (entry) => now < entry.fetchedAt + entry.keepMs,
    );
    assert.equal(reusableOnDiskAtP1.length, 1);
    assert.deepEqual(
      reusableOnDiskAtP1[0].answer.results.map((r) => r.id),
      ["shared-listing"],
    );
    assert.equal(readDiskCount(diskAtP1, SOURCE, isoDay), 2);

    // Just after page 1 retention boundary (page1Expiry + 1): projection still marks page 1 expired.
    now = page1Expiry + 1;
    const afterP1Report = explainCacheHitRefreshDue({
      entries: atP1Entries,
      originalPolicy: policy,
      currentPolicy: policy,
      now: () => now,
    });
    assert.equal(afterP1Report.pages[0].status, "cached-expired");
    assert.equal(afterP1Report.pages[0].wouldReuse, false);
    assert.equal(afterP1Report.pages[1].status, "cached-fresh");
    assert.equal(afterP1Report.pages[1].wouldReuse, true);
    assert.deepEqual(projectedCoveredIdentities(afterP1Report, atP1Entries), [
      "shared-listing",
    ]);

    // Refresh the older page (page 1) without the shared listing; page 2 remains a cache hit.
    const page1RefreshedAt = now;
    const page1RefreshedExpiry = page1RefreshedAt + keepMs;
    const page1Refreshed = await searchPage(1, [{ id: "older-only-listing" }]);
    const page2Reused = await searchPage(2, [{ id: "should-not-run" }]);
    assert.equal(requests, 3);
    assert.equal(page1Refreshed.fromCache, undefined);
    assert.equal(page1Refreshed.fetchedAt, page1RefreshedAt);
    assert.equal(page2Reused.fromCache, true);
    assert.equal(page2Reused.fetchedAt, t1);

    const postRefreshEntries = [
      { source: SOURCE, page: 1, answer: page1Refreshed },
      { source: SOURCE, page: 2, answer: page2Reused },
    ];
    const postRefreshProjection = explainCacheHitRefreshDue({
      entries: postRefreshEntries,
      originalPolicy: policy,
      currentPolicy: policy,
      now: () => now,
    });
    assert.equal(postRefreshProjection.pages[0].status, "fresh-noncached");
    assert.equal(postRefreshProjection.pages[0].wouldReuse, true);
    assert.equal(
      postRefreshProjection.pages[0].expiresAt,
      page1RefreshedExpiry,
    );
    assert.equal(postRefreshProjection.pages[1].status, "cached-fresh");
    assert.equal(postRefreshProjection.pages[1].wouldReuse, true);
    assert.equal(postRefreshProjection.pages[1].expiresAt, page2Expiry);
    assert.equal(postRefreshProjection.nextExpiry.expiresAt, page2Expiry);
    assert.deepEqual(
      postRefreshProjection.nextExpiry.pages.map((p) => p.page),
      [2],
    );
    assert.deepEqual(
      projectedCoveredIdentities(postRefreshProjection, postRefreshEntries),
      ["older-only-listing", "shared-listing"],
    );

    // Removing the shared listing from page 1 clears the mixed-age overlap.
    const postRefreshOverlaps = summarizeMixedAgePageOverlaps(
      postRefreshProjection.summary,
      [
        { source: SOURCE, page: 1, identities: identitiesOf(page1Refreshed) },
        { source: SOURCE, page: 2, identities: identitiesOf(page2Reused) },
      ],
    );
    assert.deepEqual(postRefreshOverlaps.overlaps, []);

    // Just before page 2 retention boundary (page2Expiry - 1): both pages still hit cache.
    now = page2Expiry - 1;
    const beforeP2Report = explainCacheHitRefreshDue({
      entries: postRefreshEntries,
      originalPolicy: policy,
      currentPolicy: policy,
      now: () => now,
    });
    assert.equal(beforeP2Report.pages[0].wouldReuse, true);
    assert.equal(
      beforeP2Report.pages[0].remainingMs,
      page1RefreshedExpiry - now,
    );
    assert.equal(beforeP2Report.pages[1].wouldReuse, true);
    assert.equal(beforeP2Report.pages[1].remainingMs, 1);
    assert.equal(beforeP2Report.nextExpiry.expiresAt, page2Expiry);
    assert.deepEqual(
      projectedCoveredIdentities(beforeP2Report, postRefreshEntries),
      ["older-only-listing", "shared-listing"],
    );

    const page1HitBeforeP2 = await searchPage(1, [{ id: "should-not-run" }]);
    const page2HitBeforeP2 = await searchPage(2, [{ id: "should-not-run" }]);
    assert.equal(requests, 3);
    assert.equal(page1HitBeforeP2.fromCache, true);
    assert.equal(page2HitBeforeP2.fromCache, true);

    // Exactly at page 2 retention boundary (page2Expiry): only refreshed page 1 remains reusable.
    now = page2Expiry;
    const atP2Entries = [
      { source: SOURCE, page: 1, answer: page1HitBeforeP2 },
      { source: SOURCE, page: 2, answer: page2HitBeforeP2 },
    ];
    const atP2Report = explainCacheHitRefreshDue({
      entries: atP2Entries,
      originalPolicy: policy,
      currentPolicy: policy,
      now: () => now,
    });
    assert.equal(atP2Report.pages[0].status, "cached-fresh");
    assert.equal(atP2Report.pages[0].wouldReuse, true);
    assert.equal(atP2Report.pages[0].remainingMs, page1RefreshedExpiry - now);
    assert.equal(atP2Report.pages[1].status, "cached-expired");
    assert.equal(atP2Report.pages[1].wouldReuse, false);
    assert.equal(atP2Report.pages[1].remainingMs, 0);
    assert.equal(atP2Report.nextExpiry.expiresAt, page1RefreshedExpiry);
    assert.deepEqual(
      atP2Report.nextExpiry.pages.map((p) => p.page),
      [1],
    );
    assert.deepEqual(projectedCoveredIdentities(atP2Report, atP2Entries), [
      "older-only-listing",
    ]);

    // Actual local cache read: page 1 hits; page 2 misses and sends a new request.
    const page1HitAtP2 = await searchPage(1, [{ id: "should-not-run" }]);
    const page2RefreshedAtP2 = await searchPage(2, [{ id: "shared-listing" }]);
    assert.equal(requests, 4);
    assert.equal(page1HitAtP2.fromCache, true);
    assert.deepEqual(identitiesOf(page1HitAtP2), ["older-only-listing"]);
    assert.equal(page2RefreshedAtP2.fromCache, undefined);
    assert.equal(page2RefreshedAtP2.fetchedAt, page2Expiry);

    // Just after page 2 retention boundary (page2Expiry + 1): old page 2 hit stays expired.
    now = page2Expiry + 1;
    const afterP2Report = explainCacheHitRefreshDue({
      entries: atP2Entries,
      originalPolicy: policy,
      currentPolicy: policy,
      now: () => now,
    });
    assert.equal(afterP2Report.pages[0].status, "cached-fresh");
    assert.equal(afterP2Report.pages[0].wouldReuse, true);
    assert.equal(afterP2Report.pages[1].status, "cached-expired");
    assert.equal(afterP2Report.pages[1].wouldReuse, false);
    assert.deepEqual(projectedCoveredIdentities(afterP2Report, atP2Entries), [
      "older-only-listing",
    ]);

    // Check how page 1's remaining evidence ages at its refreshed retention boundary.
    const remainingEntries = [
      { source: SOURCE, page: 1, answer: page1HitAtP2 },
    ];

    now = page1RefreshedExpiry - 1;
    const beforeP1Refreshed = explainCacheHitRefreshDue({
      entries: remainingEntries,
      originalPolicy: policy,
      currentPolicy: policy,
      now: () => now,
    });
    assert.equal(beforeP1Refreshed.pages[0].status, "cached-fresh");
    assert.equal(beforeP1Refreshed.pages[0].wouldReuse, true);
    assert.equal(beforeP1Refreshed.pages[0].remainingMs, 1);
    assert.deepEqual(
      projectedCoveredIdentities(beforeP1Refreshed, remainingEntries),
      ["older-only-listing"],
    );
    const page1StillHit = await searchPage(1, [{ id: "should-not-run" }]);
    assert.equal(requests, 4);
    assert.equal(page1StillHit.fromCache, true);
    assert.deepEqual(identitiesOf(page1StillHit), ["older-only-listing"]);

    now = page1RefreshedExpiry;
    const atP1Refreshed = explainCacheHitRefreshDue({
      entries: remainingEntries,
      originalPolicy: policy,
      currentPolicy: policy,
      now: () => now,
    });
    assert.equal(atP1Refreshed.pages[0].status, "cached-expired");
    assert.equal(atP1Refreshed.pages[0].wouldReuse, false);
    assert.equal(atP1Refreshed.pages[0].remainingMs, 0);
    assert.equal(atP1Refreshed.nextExpiry, null);
    assert.deepEqual(
      projectedCoveredIdentities(atP1Refreshed, remainingEntries),
      [],
    );

    const page1FinalRefresh = await searchPage(1, [
      { id: "older-only-listing" },
    ]);
    assert.equal(requests, 5);
    assert.equal(page1FinalRefresh.fromCache, undefined);
    assert.equal(page1FinalRefresh.fetchedAt, page1RefreshedExpiry);

    now = page1RefreshedExpiry + 1;
    const afterP1Refreshed = explainCacheHitRefreshDue({
      entries: remainingEntries,
      originalPolicy: policy,
      currentPolicy: policy,
      now: () => now,
    });
    assert.equal(afterP1Refreshed.pages[0].status, "cached-expired");
    assert.equal(afterP1Refreshed.pages[0].wouldReuse, false);
    assert.equal(afterP1Refreshed.pages[0].remainingMs, 0);
    assert.equal(afterP1Refreshed.nextExpiry, null);

    // Daily count on disk matches actual upstream requests with fixed dailyLimit.
    const finalDisk = await readFile(cachePath, "utf8");
    assert.equal(readDiskCount(finalDisk, SOURCE, isoDay), 5);
  });
});

test("reports fresh-and-reused-pages overlap at exact expiry boundary under fixed daily limit", async () => {
  await withTempCache(async ({ file }) => {
    let now = Date.UTC(2026, 5, 2, 9, 0, 0);
    const policy = { saveToDisk: true, keepMs: 1_000, dailyLimit: 3 };
    const cache = createSearchCache({ file, now: () => now });
    let requests = 0;

    const searchPage = (page, results) =>
      cache.search(SOURCE, { text: QUERY, page }, policy, async () => {
        requests++;
        return { ok: true, results };
      });

    // Request 1 & 2: populate overlapping pages at different times.
    const p1Old = await searchPage(1, [
      { id: "shared-listing" },
      { id: "older-only-listing" },
    ]);
    now += 300;
    const p2Old = await searchPage(2, [{ id: "shared-listing" }]);
    assert.equal(requests, 2);

    // Exactly at page 1 expiry: page 1 misses (request 3), page 2 hits cache.
    now = p1Old.fetchedAt + policy.keepMs;
    const p1Fresh = await searchPage(1, [{ id: "shared-listing" }]);
    const p2Reused = await searchPage(2, [{ id: "should-not-run" }]);
    assert.equal(requests, 3);
    assert.equal(p1Fresh.fromCache, undefined);
    assert.equal(p2Reused.fromCache, true);

    const projection = explainCacheHitRefreshDue({
      entries: [
        { source: SOURCE, page: 1, answer: p1Fresh },
        { source: SOURCE, page: 2, answer: p2Reused },
      ],
      originalPolicy: policy,
      currentPolicy: policy,
      now: () => now,
    });
    const overlaps = summarizeMixedAgePageOverlaps(projection.summary, [
      { source: SOURCE, page: 1, identities: identitiesOf(p1Fresh) },
      { source: SOURCE, page: 2, identities: identitiesOf(p2Reused) },
    ]);
    assert.deepEqual(
      overlaps.overlaps.map(({ identity, kind, sameAge }) => ({
        identity,
        kind,
        sameAge,
      })),
      [
        {
          identity: "shared-listing",
          kind: "fresh-and-reused-pages",
          sameAge: false,
        },
      ],
    );

    // Daily limit (3) is now reached: a new page is skipped, while cached page 2 still hits.
    const skipped = await searchPage(3, [{ id: "should-not-run" }]);
    assert.equal(skipped.ok, false);
    assert.equal(skipped.kind, "limit-reached");
    assert.equal(requests, 3);

    const stillCached = await searchPage(2, [{ id: "should-not-run" }]);
    assert.equal(stillCached.ok, true);
    assert.equal(stillCached.fromCache, true);
    assert.equal(requests, 3);
  });
});
