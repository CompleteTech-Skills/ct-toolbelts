import assert from "node:assert/strict";
import test from "node:test";
import { createNoticeCacheReopen } from "../packages/core/src/notice-cache-reopen.ts";
import { libraryNoticeOverview } from "../packages/picker/src/library-notice-overview.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import { withdrawalReviewPage } from "../packages/picker/src/withdrawal-review-page.ts";

const HOUR = 60 * 60 * 1000;
const MAX_AGE = 24 * HOUR;
const INITIAL_AT = "2026-12-28T10:00:00.000Z";
const UPDATED_AT = "2026-12-30T12:00:00.000Z";
const STALE_NOW = "2027-01-01T14:00:00.000Z";
const PATH = "/synthetic/withdrawal-single-snapshot-review/notices.json";

function memoryFiles() {
  const data = new Map();
  let writes = 0;
  let lock = Promise.resolve();
  return {
    get writes() {
      return writes;
    },
    api: {
      async read(path) {
        return data.get(path) ?? null;
      },
      async replace(path, text) {
        writes += 1;
        data.set(path, text);
      },
      async withLock(_path, action) {
        const previous = lock;
        let release = () => {};
        lock = new Promise((resolve) => {
          release = resolve;
        });
        await previous;
        try {
          return await action();
        } finally {
          release();
        }
      },
    },
  };
}

function entry(id, source, beltName, version) {
  return {
    id,
    source,
    beltName,
    version,
    belt: {
      requestId: `request-${id}`,
      name: beltName,
      description: `Synthetic copy ${id}.`,
      warning: describeScore(
        { display: "10", level: "good" },
        { estimate: false, personPresent: true },
      ),
      items: [],
    },
  };
}

function instrumentCache(cache) {
  const calls = [];
  return {
    calls,
    cache: {
      async check(input) {
        calls.push({ belt: input.belt, version: input.version });
        return cache.check(input);
      },
    },
  };
}

function cacheFor(files, clock, supplier) {
  return createNoticeCacheReopen({
    path: PATH,
    files: files.api,
    now: () => new Date(typeof clock === "function" ? clock() : clock),
    maxAgeMs: MAX_AGE,
    supplier,
  });
}

function noticeList(generatedAt, notices) {
  return {
    format_version: 1,
    generated_at: generatedAt,
    notices,
  };
}

test("checks each unique belt name and version pair once per render including build metadata", async () => {
  const files = memoryFiles();
  const initialList = noticeList(INITIAL_AT, [
    {
      belt: "shared-belt",
      version: "1.2.0",
      state: "withdrawn",
      reason: "Base version withdrawn.",
      at: INITIAL_AT,
    },
    {
      belt: "shared-belt",
      version: "1.2.0+build.1",
      state: "on-hold",
      reason: "Build 1 held.",
      at: INITIAL_AT,
    },
  ]);

  await cacheFor(files, INITIAL_AT, () => initialList).check({
    belt: "shared-belt",
    version: "1.2.0",
  });
  const writesAfterSeed = files.writes;

  const entries = [
    entry("saved-base-1", "saved", "shared-belt", "1.2.0"),
    entry("imported-base-1", "imported", "shared-belt", "1.2.0"),
    entry("saved-base-2", "saved", "shared-belt", "1.2.0"),
    entry("imported-base-2", "imported", "shared-belt", "1.2.0"),
    entry("saved-build-1", "saved", "shared-belt", "1.2.0+build.1"),
    entry("imported-build-1", "imported", "shared-belt", "1.2.0+build.1"),
    entry("saved-build-2", "saved", "shared-belt", "1.2.0+build.2"),
    entry("imported-build-2", "imported", "shared-belt", "1.2.0+build.2"),
    entry("saved-other", "saved", "other-belt", "1.2.0"),
    entry("imported-other", "imported", "other-belt", "1.2.0"),
    // Delimiter collision check: ("a:b", "c") vs ("a", "b:c")
    entry("delim-left", "saved", "a:b", "c"),
    entry("delim-right", "imported", "a", "b:c"),
  ];

  const baseCache = cacheFor(files, INITIAL_AT, () => {
    throw new Error("fresh cache must not call supplier");
  });
  const instrumented = instrumentCache(baseCache);
  const now = new Date(INITIAL_AT);

  const page = await withdrawalReviewPage({
    entries,
    cache: instrumented.cache,
    now,
    maxAgeMs: MAX_AGE,
  });

  // 6 unique (beltName, version) pairs across 12 copies
  assert.equal(instrumented.calls.length, 6);
  assert.deepEqual(instrumented.calls, [
    { belt: "shared-belt", version: "1.2.0" },
    { belt: "shared-belt", version: "1.2.0+build.1" },
    { belt: "shared-belt", version: "1.2.0+build.2" },
    { belt: "other-belt", version: "1.2.0" },
    { belt: "a:b", version: "c" },
    { belt: "a", version: "b:c" },
  ]);
  assert.equal(files.writes, writesAfterSeed);

  const expected = libraryNoticeOverview({
    entries,
    saved: { list: initialList, checkedAt: INITIAL_AT },
    now,
    maxAgeMs: MAX_AGE,
  });

  assert.equal(page.stage, "overview");
  assert.equal(page.lastChecked, expected.lastChecked);
  assert.equal(page.stale, expected.stale);
  assert.equal(page.snapshotStatus, expected.snapshotStatus);
  assert.deepEqual(page.counts, expected.counts);
  assert.deepEqual(
    page.rows.map((row) => ({
      id: row.id,
      source: row.source,
      beltName: row.beltName,
      version: row.version,
      status: row.noticeCheck.status,
      reason: row.noticeCheck.notice?.reason ?? null,
    })),
    expected.rows.map((row) => ({
      id: row.id,
      source: row.source,
      beltName: row.beltName,
      version: row.version,
      status: row.noticeCheck.status,
      reason: row.noticeCheck.notice?.reason ?? null,
    })),
  );
  const html = renderNodes(page.body);
  assert.match(html, new RegExp(`Last checked: ${INITIAL_AT}`));
  assert.match(html, /Saved snapshot is current\./);
  assert.match(html, /Base version withdrawn\./);
  assert.match(html, /Build 1 held\./);
  assert.doesNotMatch(html, /name="action" value="(?:load-items|approve)"/i);
});

test("keeps each saved and imported copy independently selectable with original identity", async () => {
  const files = memoryFiles();
  const list = noticeList(INITIAL_AT, [
    {
      belt: "shared-belt",
      version: "1.2.0",
      state: "withdrawn",
      reason: "Review both copies separately.",
      at: INITIAL_AT,
    },
  ]);
  await cacheFor(files, INITIAL_AT, () => list).check({
    belt: "shared-belt",
    version: "1.2.0",
  });

  const entries = [
    entry("saved-copy", "saved", "shared-belt", "1.2.0"),
    entry("imported-copy", "imported", "shared-belt", "1.2.0"),
  ];

  const first = instrumentCache(
    cacheFor(files, INITIAL_AT, () => {
      throw new Error("fresh cache must not fetch");
    }),
  );
  const savedReview = await withdrawalReviewPage(
    {
      entries,
      cache: first.cache,
      now: new Date(INITIAL_AT),
      maxAgeMs: MAX_AGE,
    },
    { action: ["open-notice-review"], entry: ["saved-copy"] },
  );
  assert.equal(first.calls.length, 1);
  assert.equal(savedReview.stage, "notice-review");
  assert.equal(savedReview.entryId, "saved-copy");
  assert.match(
    renderNodes(savedReview.body),
    /Review both copies separately\./,
  );
  assert.doesNotMatch(
    renderNodes(savedReview.body),
    /name="action" value="(?:load-items|approve)"/i,
  );

  const second = instrumentCache(
    cacheFor(files, INITIAL_AT, () => {
      throw new Error("fresh cache must not fetch");
    }),
  );
  const importedReview = await withdrawalReviewPage(
    {
      entries,
      cache: second.cache,
      now: new Date(INITIAL_AT),
      maxAgeMs: MAX_AGE,
    },
    { action: ["open-notice-review"], entry: ["imported-copy"] },
  );
  assert.equal(second.calls.length, 1);
  assert.equal(importedReview.stage, "notice-review");
  assert.equal(importedReview.entryId, "imported-copy");
  assert.match(
    renderNodes(importedReview.body),
    /Review both copies separately\./,
  );
  assert.doesNotMatch(
    renderNodes(importedReview.body),
    /name="action" value="(?:load-items|approve)"/i,
  );
});

test("per-render grouping expires on the next action and reflects updated reason and stale status", async () => {
  const files = memoryFiles();
  const entries = [
    entry("saved-copy", "saved", "shared-belt", "1.2.0"),
    entry("imported-copy", "imported", "shared-belt", "1.2.0"),
    entry("build-copy", "saved", "shared-belt", "1.2.0+build.1"),
  ];

  const firstList = noticeList(INITIAL_AT, [
    {
      belt: "shared-belt",
      version: "1.2.0",
      state: "withdrawn",
      reason: "Initial withdrawal reason.",
      at: INITIAL_AT,
    },
  ]);
  await cacheFor(files, INITIAL_AT, () => firstList).check({
    belt: "shared-belt",
    version: "1.2.0",
  });

  const firstInstrumented = instrumentCache(
    cacheFor(files, INITIAL_AT, () => {
      throw new Error("fresh cache must not fetch");
    }),
  );
  const firstPage = await withdrawalReviewPage({
    entries,
    cache: firstInstrumented.cache,
    now: new Date(INITIAL_AT),
    maxAgeMs: MAX_AGE,
  });
  assert.equal(firstInstrumented.calls.length, 2);
  assert.equal(firstPage.stage, "overview");
  assert.equal(firstPage.stale, false);
  assert.match(renderNodes(firstPage.body), /Initial withdrawal reason\./);

  // Second render after expiry: grouping must not persist, updated reason is fetched once per unique pair
  const updatedList = noticeList(UPDATED_AT, [
    {
      belt: "shared-belt",
      version: "1.2.0",
      state: "withdrawn",
      reason: "Updated withdrawal reason.",
      at: UPDATED_AT,
    },
  ]);
  let supplierCalls = 0;
  const secondInstrumented = instrumentCache(
    cacheFor(files, UPDATED_AT, () => {
      supplierCalls += 1;
      return updatedList;
    }),
  );
  const secondPage = await withdrawalReviewPage({
    entries,
    cache: secondInstrumented.cache,
    now: new Date(UPDATED_AT),
    maxAgeMs: MAX_AGE,
  });
  assert.equal(secondInstrumented.calls.length, 2);
  assert.equal(supplierCalls, 1);
  assert.equal(secondPage.stage, "overview");
  assert.equal(secondPage.lastChecked, UPDATED_AT);
  assert.equal(secondPage.stale, false);
  assert.equal(secondPage.snapshotStatus, "current");
  assert.match(renderNodes(secondPage.body), /Updated withdrawal reason\./);
  assert.doesNotMatch(
    renderNodes(secondPage.body),
    /Initial withdrawal reason\./,
  );

  // Third render offline after expiry: shows stale status, last check date, and matches overview rules
  const staleNow = new Date(STALE_NOW);
  const thirdInstrumented = instrumentCache(
    cacheFor(files, staleNow, () => {
      throw new Error("offline");
    }),
  );
  const thirdPage = await withdrawalReviewPage({
    entries,
    cache: thirdInstrumented.cache,
    now: staleNow,
    maxAgeMs: MAX_AGE,
  });
  const expectedStale = libraryNoticeOverview({
    entries,
    saved: { list: updatedList, checkedAt: UPDATED_AT },
    now: staleNow,
    maxAgeMs: MAX_AGE,
  });
  assert.equal(thirdInstrumented.calls.length, 2);
  assert.equal(thirdPage.stage, "overview");
  assert.equal(thirdPage.lastChecked, UPDATED_AT);
  assert.equal(thirdPage.stale, true);
  assert.equal(thirdPage.snapshotStatus, "stale");
  assert.deepEqual(thirdPage.counts, expectedStale.counts);
  assert.deepEqual(
    thirdPage.rows.map((row) => row.noticeCheck.status),
    expectedStale.rows.map((row) => row.noticeCheck.status),
  );
  const staleHtml = renderNodes(thirdPage.body);
  assert.match(
    staleHtml,
    new RegExp(
      `Last checked: ${UPDATED_AT} \\(saved snapshot is out of date\\)`,
    ),
  );
  assert.match(staleHtml, /Updated withdrawal reason\./);
  assert.match(staleHtml, /Unknown \(not clear: saved list is stale\)/);
  assert.doesNotMatch(
    staleHtml,
    /name="action" value="(?:load-items|approve)"/i,
  );
});
