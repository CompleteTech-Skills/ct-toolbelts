import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { readBeltNotices } from "../packages/core/src/belt-notices.ts";
import { createNoticeCacheReopen } from "../packages/core/src/notice-cache-reopen.ts";
import {
  libraryNoticeOverview,
  readLibraryNoticeOverviewAction,
} from "../packages/picker/src/library-notice-overview.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import {
  readWithdrawalReviewAction,
  withdrawalReviewScreen,
} from "../packages/picker/src/withdrawal-review-screen.ts";
import { reviewWithdrawalVersionScope } from "../packages/picker/src/withdrawal-version-scope-review.ts";

const DAY = 24 * 60 * 60 * 1000;
const MAX_AGE_MS = 3 * DAY;
const BELT_NAME = "shared-belt";
const T_INITIAL = "2026-12-20T10:00:00.000Z";
const T_REOPEN = "2026-12-21T10:00:00.000Z";
const T_STALE = "2026-12-25T10:00:00.000Z";
const T_REFRESHED = "2026-12-26T10:00:00.000Z";
const ISSUED_VERSION = "2026-12-19T08:00:00.000Z";
const ISSUED_WIDE = "2026-12-25T09:00:00.000Z";
const CACHE_PATH = resolve("fake-cache", "belt-notices.json");

const warning = describeScore(
  { display: "10", level: "good" },
  { estimate: false, personPresent: true },
);

function memoryFiles(initial = new Map()) {
  const values = new Map(initial);
  const locks = new Map();
  let writeCount = 0;
  return {
    values,
    get writeCount() {
      return writeCount;
    },
    api: {
      async read(path) {
        return values.has(path) ? values.get(path) : null;
      },
      async replace(path, text) {
        writeCount += 1;
        values.set(path, text);
      },
      async withLock(path, action) {
        const previous = locks.get(path) ?? Promise.resolve();
        let release;
        const current = new Promise((res) => {
          release = res;
        });
        locks.set(path, current);
        await previous;
        try {
          return await action();
        } finally {
          if (locks.get(path) === current) locks.delete(path);
          release();
        }
      },
    },
  };
}

function makeClock(iso) {
  let current = new Date(iso);
  return {
    now: () => new Date(current.getTime()),
    set(nextIso) {
      current = new Date(nextIso);
    },
  };
}

function makeNotice(overrides = {}) {
  return {
    belt: BELT_NAME,
    version: "1.2.0",
    state: "withdrawn",
    reason: "Synthetic security issue in version 1.2.0.",
    at: ISSUED_VERSION,
    ...overrides,
  };
}

function makeSnapshot(notices, generatedAt = T_INITIAL) {
  return readBeltNotices({
    format_version: 1,
    generated_at: generatedAt,
    notices,
  });
}

function makeEntry(id, source, version, beltName = BELT_NAME) {
  const requestId = `req-${id}`;
  return {
    id,
    source,
    beltName,
    version,
    belt: {
      requestId,
      name: `${beltName} ${version}`,
      description: "Synthetic belt details for offline review.",
      warning,
      items: [
        {
          id: `${id}-skill`,
          kind: "skill",
          name: "Helper",
          provider: "Example",
          trust: "community",
          tokens: 10,
        },
      ],
    },
  };
}

function twinLibrary(savedVersion = "1.2.0", importedVersion = "2.0.0") {
  return [
    makeEntry("saved-shared", "saved", savedVersion),
    makeEntry("imported-shared", "imported", importedVersion),
  ];
}

function makeCache(storage, clock, supplier) {
  return createNoticeCacheReopen({
    path: CACHE_PATH,
    files: storage.api,
    now: clock.now,
    maxAgeMs: MAX_AGE_MS,
    supplier,
  });
}

test("version-specific notice follows only its matching twin through cache reopen, overview, and review", async () => {
  const storage = memoryFiles();
  const clock = makeClock(T_INITIAL);
  const entries = twinLibrary("1.2.0", "2.0.0");

  let initialCalls = 0;
  const writer = makeCache(storage, clock, () => {
    initialCalls += 1;
    return makeSnapshot([makeNotice()], T_INITIAL);
  });
  const initialCheck = await writer.check({
    belt: BELT_NAME,
    version: "1.2.0",
  });
  assert.equal(initialCalls, 1);
  assert.equal(storage.writeCount, 1);
  assert.equal(initialCheck.refreshed, true);
  assert.equal(initialCheck.source, "supplier");
  assert.equal(initialCheck.saved?.checkedAt, T_INITIAL);

  // Reopen the cache from the same fake storage while still fresh.
  clock.set(T_REOPEN);
  let reopenCalls = 0;
  const reopened = makeCache(storage, clock, () => {
    reopenCalls += 1;
    throw new Error("should reuse fresh cached snapshot");
  });
  const savedCheck = await reopened.check({
    belt: BELT_NAME,
    version: "1.2.0",
  });
  assert.equal(reopenCalls, 0);
  assert.equal(storage.writeCount, 1);
  assert.equal(savedCheck.refreshed, false);
  assert.equal(savedCheck.source, "cache");
  assert.equal(savedCheck.noticeCheck.lastChecked, T_INITIAL);

  const overviewInput = {
    entries,
    saved: savedCheck.saved,
    now: clock.now(),
    maxAgeMs: MAX_AGE_MS,
  };
  const overview = libraryNoticeOverview(overviewInput);
  const overviewHtml = renderNodes(overview.body);

  assert.equal(overview.snapshotStatus, "current");
  assert.equal(overview.stale, false);
  assert.equal(overview.lastChecked, T_INITIAL);
  assert.equal(overview.evaluatedAt, T_REOPEN);
  assert.deepEqual(overview.counts, {
    total: 2,
    warn: 1,
    unknown: 0,
    clear: 1,
  });

  const savedRow = overview.rows.find((row) => row.id === "saved-shared");
  const importedRow = overview.rows.find((row) => row.id === "imported-shared");
  assert.ok(savedRow && importedRow);
  assert.equal(savedRow.source, "saved");
  assert.equal(savedRow.version, "1.2.0");
  assert.equal(savedRow.noticeCheck.status, "warn");
  assert.equal(savedRow.noticeCheck.needsPerson, true);
  assert.equal(importedRow.source, "imported");
  assert.equal(importedRow.version, "2.0.0");
  assert.equal(importedRow.noticeCheck.status, "clear");
  assert.equal(importedRow.noticeCheck.needsPerson, false);

  assert.match(
    overviewHtml,
    /shared-belt \(1\.2\.0\).*Saved.*Warning: withdrawn/,
  );
  assert.match(overviewHtml, /Applies to version 1\.2\.0/);
  assert.match(overviewHtml, /shared-belt \(2\.0\.0\).*Imported.*Clear/);
  assert.match(overviewHtml, /Last checked: 2026-12-20T10:00:00\.000Z/);
  assert.doesNotMatch(overviewHtml, /name="action" value="load-items"/);
  assert.doesNotMatch(overviewHtml, /name="confirmed"/);

  const scope = reviewWithdrawalVersionScope({
    entries: entries.map(({ id, source, beltName, version }) => ({
      id,
      source,
      beltName,
      version,
    })),
    saved: savedCheck.saved,
    now: clock.now(),
    maxAgeMs: MAX_AGE_MS,
  });
  assert.deepEqual(
    scope.rows.map((row) => [row.id, row.noticeCheck.status, row.scope]),
    [
      ["saved-shared", "warn", "version"],
      ["imported-shared", "clear", null],
    ],
  );

  // Opening review works for the warned saved copy and is refused for the clear imported sibling.
  const opened = readLibraryNoticeOverviewAction(
    { action: ["open-notice-review"], entry: ["saved-shared"] },
    overviewInput,
  );
  assert.equal(opened.stage, "notice-review");
  assert.equal(opened.entryId, "saved-shared");
  const openedHtml = renderNodes(opened.body);
  assert.match(openedHtml, /<h2>shared-belt \(1\.2\.0\) is withdrawn/);
  assert.match(openedHtml, /Notice issued: 2026-12-19T08:00:00\.000Z/);
  assert.match(openedHtml, /Last checked: 2026-12-20T10:00:00\.000Z/);
  assert.doesNotMatch(openedHtml, /name="action" value="load-items"/);

  const refusedSibling = readLibraryNoticeOverviewAction(
    { action: ["open-notice-review"], entry: ["imported-shared"] },
    overviewInput,
  );
  assert.equal(refusedSibling.stage, "overview");
});

test("name-wide notice reaches both twins and reviewing one cannot answer for its sibling", async () => {
  const storage = memoryFiles();
  const clock = makeClock(T_REFRESHED);
  const entries = twinLibrary("1.2.0", "2.0.0");

  const cache = makeCache(storage, clock, () =>
    makeSnapshot(
      [
        makeNotice({
          version: null,
          state: "on-hold",
          reason: "Synthetic hold covering every version.",
          at: ISSUED_WIDE,
        }),
      ],
      T_REFRESHED,
    ),
  );
  const cached = await cache.check({ belt: BELT_NAME, version: "1.2.0" });
  assert.equal(cached.refreshed, true);
  assert.equal(cached.source, "supplier");

  const overviewInput = {
    entries,
    saved: cached.saved,
    now: clock.now(),
    maxAgeMs: MAX_AGE_MS,
  };
  const overview = libraryNoticeOverview(overviewInput);
  const overviewHtml = renderNodes(overview.body);

  assert.equal(overview.snapshotStatus, "current");
  assert.deepEqual(overview.counts, {
    total: 2,
    warn: 2,
    unknown: 0,
    clear: 0,
  });
  assert.match(
    overviewHtml,
    /shared-belt \(1\.2\.0\).*Saved.*Warning: on hold/,
  );
  assert.match(
    overviewHtml,
    /shared-belt \(2\.0\.0\).*Imported.*Warning: on hold/,
  );
  assert.match(overviewHtml, /Applies to all versions/);

  const savedRow = overview.rows.find((row) => row.id === "saved-shared");
  const importedRow = overview.rows.find((row) => row.id === "imported-shared");
  assert.ok(savedRow && importedRow);

  // Both rows open their own read-only review screen independently.
  const savedDetail = readLibraryNoticeOverviewAction(
    { action: ["open-notice-review"], entry: ["saved-shared"] },
    overviewInput,
  );
  const importedDetail = readLibraryNoticeOverviewAction(
    { action: ["open-notice-review"], entry: ["imported-shared"] },
    overviewInput,
  );
  assert.equal(savedDetail.stage, "notice-review");
  assert.equal(savedDetail.entryId, "saved-shared");
  assert.match(
    renderNodes(savedDetail.body),
    /<h2>shared-belt \(1\.2\.0\) is on hold/,
  );
  assert.equal(importedDetail.stage, "notice-review");
  assert.equal(importedDetail.entryId, "imported-shared");
  assert.match(
    renderNodes(importedDetail.body),
    /<h2>shared-belt \(2\.0\.0\) is on hold/,
  );

  // Direct review/cancel/load actions against the overview are refused.
  for (const action of ["review-notice", "cancel-notice", "load-items"]) {
    const refused = readLibraryNoticeOverviewAction(
      { action: [action], request: [savedRow.reviewInput.belt.requestId] },
      overviewInput,
    );
    assert.equal(refused.stage, "overview");
  }

  // Reviewing the saved copy only advances the saved copy, never granting approval.
  const savedReviewed = readWithdrawalReviewAction(
    { action: ["review-notice"], request: ["req-saved-shared"] },
    savedRow.reviewInput,
  );
  assert.equal(savedReviewed.stage, "belt");
  const savedReviewedHtml = renderNodes(savedReviewed.body);
  assert.match(
    savedReviewedHtml,
    /Reviewing this notice does not approve loading/,
  );
  assert.doesNotMatch(savedReviewedHtml, /name="confirmed"/);

  // Replaying the saved copy's review or cancel form against the imported sibling is refused.
  for (const action of ["review-notice", "cancel-notice"]) {
    const replay = readWithdrawalReviewAction(
      { action: [action], request: ["req-saved-shared"] },
      importedRow.reviewInput,
    );
    assert.equal(replay.stage, "notice-review");
    assert.match(
      renderNodes(replay.body),
      /<h2>shared-belt \(2\.0\.0\) is on hold/,
    );
  }

  // Cancelling the saved copy cannot cancel or dismiss the imported sibling either.
  const savedCancelled = readWithdrawalReviewAction(
    { action: ["cancel-notice"], request: ["req-saved-shared"] },
    savedRow.reviewInput,
  );
  assert.equal(savedCancelled.stage, "cancelled");
  const importedStillWaiting = withdrawalReviewScreen(importedRow.reviewInput);
  assert.equal(importedStillWaiting.stage, "notice-review");

  // Only the imported sibling's own request id advances its review gate.
  const importedReviewed = readWithdrawalReviewAction(
    { action: ["review-notice"], request: ["req-imported-shared"] },
    importedRow.reviewInput,
  );
  assert.equal(importedReviewed.stage, "belt");
});

test("stale snapshot offline retains the actual last check date and marks unmatched sibling unknown", async () => {
  const storage = memoryFiles();
  const clock = makeClock(T_INITIAL);
  const entries = twinLibrary("1.2.0", "2.0.0");

  // Seed cache with a fresh version-specific notice.
  let offline = false;
  const cache = makeCache(storage, clock, () => {
    if (offline) throw new Error("synthetic offline error");
    return makeSnapshot([makeNotice()], T_INITIAL);
  });
  await cache.check({ belt: BELT_NAME, version: "1.2.0" });
  const writesBefore = storage.writeCount;
  const rawBefore = storage.values.get(CACHE_PATH);

  // Advance clock past maxAgeMs and reopen while offline.
  clock.set(T_STALE);
  offline = true;
  const staleResult = await cache.check({
    belt: BELT_NAME,
    version: "1.2.0",
  });
  assert.equal(staleResult.refreshed, false);
  assert.equal(staleResult.source, "cache");
  assert.equal(staleResult.refreshError, "synthetic offline error");
  assert.equal(staleResult.saved?.checkedAt, T_INITIAL);
  assert.equal(staleResult.noticeCheck.lastChecked, T_INITIAL);
  assert.equal(staleResult.noticeCheck.stale, true);
  assert.equal(storage.writeCount, writesBefore);
  assert.equal(storage.values.get(CACHE_PATH), rawBefore);

  const overviewInput = {
    entries,
    saved: staleResult.saved,
    now: clock.now(),
    maxAgeMs: MAX_AGE_MS,
  };
  const overview = libraryNoticeOverview(overviewInput);
  const overviewHtml = renderNodes(overview.body);

  assert.equal(overview.snapshotStatus, "stale");
  assert.equal(overview.stale, true);
  assert.equal(overview.lastChecked, T_INITIAL);
  assert.equal(overview.evaluatedAt, T_STALE);
  assert.deepEqual(overview.counts, {
    total: 2,
    warn: 1,
    unknown: 1,
    clear: 0,
  });

  const savedRow = overview.rows.find((row) => row.id === "saved-shared");
  const importedRow = overview.rows.find((row) => row.id === "imported-shared");
  assert.ok(savedRow && importedRow);
  assert.equal(savedRow.noticeCheck.status, "warn");
  assert.equal(savedRow.noticeCheck.stale, true);
  assert.equal(savedRow.noticeCheck.lastChecked, T_INITIAL);
  assert.equal(importedRow.noticeCheck.status, "unknown");
  assert.equal(importedRow.noticeCheck.stale, true);
  assert.equal(importedRow.noticeCheck.lastChecked, T_INITIAL);

  assert.match(
    overviewHtml,
    /Last checked: 2026-12-20T10:00:00\.000Z \(saved snapshot is out of date\)/,
  );
  assert.match(overviewHtml, /Checked as of: 2026-12-25T10:00:00\.000Z/);
  assert.match(overviewHtml, /Warning: withdrawn \(saved list is stale\)/);
  assert.match(overviewHtml, /Unknown \(not clear: saved list is stale\)/);

  const savedReview = readLibraryNoticeOverviewAction(
    { action: ["open-notice-review"], entry: ["saved-shared"] },
    overviewInput,
  );
  assert.equal(savedReview.stage, "notice-review");
  const savedReviewHtml = renderNodes(savedReview.body);
  assert.match(savedReviewHtml, /Notice issued: 2026-12-19T08:00:00\.000Z/);
  assert.match(
    savedReviewHtml,
    /Last checked: 2026-12-20T10:00:00\.000Z \(saved result is stale\)/,
  );

  // Unknown sibling cannot open a review gate while stale.
  assert.equal(
    readLibraryNoticeOverviewAction(
      { action: ["open-notice-review"], entry: ["imported-shared"] },
      overviewInput,
    ).stage,
    "overview",
  );
});

test("replacing one copy rechecks against the cache before responding and keeps sibling responses isolated", async () => {
  const storage = memoryFiles();
  const clock = makeClock(T_INITIAL);
  let supplierCalls = 0;

  const cache = makeCache(storage, clock, () => {
    supplierCalls += 1;
    return makeSnapshot([makeNotice()], T_INITIAL);
  });

  // Initial state: saved 1.2.0 is warned, imported 2.0.0 is clear.
  const firstCheck = await cache.check({
    belt: BELT_NAME,
    version: "1.2.0",
  });
  assert.equal(supplierCalls, 1);

  const beforeEntries = twinLibrary("1.2.0", "2.0.0");
  const beforeOverview = libraryNoticeOverview({
    entries: beforeEntries,
    saved: firstCheck.saved,
    now: clock.now(),
    maxAgeMs: MAX_AGE_MS,
  });
  assert.deepEqual(
    beforeOverview.rows.map((row) => [
      row.id,
      row.source,
      row.version,
      row.noticeCheck.status,
    ]),
    [
      ["saved-shared", "saved", "1.2.0", "warn"],
      ["imported-shared", "imported", "2.0.0", "clear"],
    ],
  );

  // Replace the imported copy with version 1.2.0 (same entry id and origin).
  clock.set(T_REOPEN);
  const afterReplaceEntries = twinLibrary("1.2.0", "1.2.0");

  // Recheck the replaced copy through the reopened cache before responding.
  const reopened = makeCache(storage, clock, () => {
    supplierCalls += 1;
    throw new Error("should reuse fresh cache during recheck");
  });
  const rechecked = await reopened.check({
    belt: BELT_NAME,
    version: "1.2.0",
  });
  assert.equal(supplierCalls, 1);
  assert.equal(rechecked.source, "cache");
  assert.equal(rechecked.noticeCheck.status, "warn");
  assert.equal(rechecked.noticeCheck.lastChecked, T_INITIAL);

  const afterOverviewInput = {
    entries: afterReplaceEntries,
    saved: rechecked.saved,
    now: clock.now(),
    maxAgeMs: MAX_AGE_MS,
  };
  const afterOverview = libraryNoticeOverview(afterOverviewInput);
  assert.deepEqual(
    afterOverview.rows.map((row) => [
      row.id,
      row.source,
      row.version,
      row.noticeCheck.status,
    ]),
    [
      ["saved-shared", "saved", "1.2.0", "warn"],
      ["imported-shared", "imported", "1.2.0", "warn"],
    ],
  );
  assert.deepEqual(afterOverview.counts, {
    total: 2,
    warn: 2,
    unknown: 0,
    clear: 0,
  });

  // Even though both twins now share the exact same name and version,
  // reviewing the saved twin cannot respond for the replaced imported twin.
  const savedRow = afterOverview.rows.find((row) => row.id === "saved-shared");
  const importedRow = afterOverview.rows.find(
    (row) => row.id === "imported-shared",
  );
  assert.ok(savedRow && importedRow);
  assert.notEqual(
    savedRow.reviewInput.belt.requestId,
    importedRow.reviewInput.belt.requestId,
  );

  const savedResponse = readWithdrawalReviewAction(
    { action: ["review-notice"], request: ["req-saved-shared"] },
    savedRow.reviewInput,
  );
  assert.equal(savedResponse.stage, "belt");

  const leakedResponse = readWithdrawalReviewAction(
    { action: ["review-notice"], request: ["req-saved-shared"] },
    importedRow.reviewInput,
  );
  assert.equal(leakedResponse.stage, "notice-review");

  const ownResponse = readWithdrawalReviewAction(
    { action: ["review-notice"], request: ["req-imported-shared"] },
    importedRow.reviewInput,
  );
  assert.equal(ownResponse.stage, "belt");

  // Replacing the saved copy to a clean version clears only that copy on fresh recheck.
  const cleanedEntries = twinLibrary("3.0.0", "1.2.0");
  const cleanedRecheck = await reopened.check({
    belt: BELT_NAME,
    version: "3.0.0",
  });
  assert.equal(cleanedRecheck.source, "cache");
  assert.equal(cleanedRecheck.noticeCheck.status, "clear");

  const cleanedOverview = libraryNoticeOverview({
    entries: cleanedEntries,
    saved: cleanedRecheck.saved,
    now: clock.now(),
    maxAgeMs: MAX_AGE_MS,
  });
  assert.deepEqual(
    cleanedOverview.rows.map((row) => [
      row.id,
      row.version,
      row.noticeCheck.status,
    ]),
    [
      ["saved-shared", "3.0.0", "clear"],
      ["imported-shared", "1.2.0", "warn"],
    ],
  );
});

test("no saved snapshot marks both twins unknown without writing to storage", async () => {
  const storage = memoryFiles();
  const clock = makeClock(T_INITIAL);
  const cache = makeCache(storage, clock, () => {
    throw new Error("no fixture available");
  });

  const missing = await cache.check({ belt: BELT_NAME, version: "1.2.0" });
  assert.equal(missing.source, "none");
  assert.equal(missing.saved, null);
  assert.equal(missing.refreshed, false);
  assert.equal(storage.writeCount, 0);

  const overview = libraryNoticeOverview({
    entries: twinLibrary("1.2.0", "2.0.0"),
    saved: missing.saved,
    now: clock.now(),
    maxAgeMs: MAX_AGE_MS,
  });
  const html = renderNodes(overview.body);

  assert.equal(overview.snapshotStatus, "missing");
  assert.equal(overview.lastChecked, null);
  assert.deepEqual(overview.counts, {
    total: 2,
    warn: 0,
    unknown: 2,
    clear: 0,
  });
  assert.match(html, /Last checked: never/);
  assert.match(html, /unknown, not clear/i);
  assert.doesNotMatch(html, /value="open-notice-review"/);
});
