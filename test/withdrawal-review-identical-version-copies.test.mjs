import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import {
  checkBeltNotice,
  readBeltNotices,
} from "../packages/core/src/belt-notices.ts";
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

const DAY = 24 * 60 * 60 * 1000;
const MAX_AGE_MS = 3 * DAY;
const BELT_NAME = "shared-belt";
const WITHDRAWN_VERSION = "1.2.0";
const THIRD_VERSION = "2.0.0";
const T_INITIAL = "2026-12-20T10:00:00.000Z";
const T_FRESH = "2026-12-21T10:00:00.000Z";
const T_STALE = "2026-12-25T10:00:00.000Z";
const ISSUED_AT = "2026-12-19T08:00:00.000Z";
const WITHDRAWAL_REASON = "Synthetic security defect in release 1.2.0.";
const CACHE_PATH = resolve("fake-cache", "belt-notices.json");

const warning = describeScore(
  { display: "10", level: "good" },
  { estimate: false, personPresent: true },
);

function memoryFiles() {
  const values = new Map();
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
    version: WITHDRAWN_VERSION,
    state: "withdrawn",
    reason: WITHDRAWAL_REASON,
    at: ISSUED_AT,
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

function makeSavedCopy() {
  return {
    id: "saved-v120",
    source: "saved",
    beltName: BELT_NAME,
    version: WITHDRAWN_VERSION,
    belt: {
      requestId: "req-saved-v120",
      name: `${BELT_NAME} ${WITHDRAWN_VERSION}`,
      description: "Synthetic saved copy with two items.",
      warning,
      items: [
        {
          id: "saved-skill-alpha",
          kind: "skill",
          name: "Saved Alpha Skill",
          provider: "Saved Example",
          trust: "community",
          tokens: 12,
        },
        {
          id: "saved-tool-check",
          kind: "tool",
          name: "Saved Check Tool",
          provider: "Saved Example",
          trust: "community",
          tokens: 20,
        },
      ],
    },
  };
}

function makeImportedCopy() {
  return {
    id: "imported-v120",
    source: "imported",
    beltName: BELT_NAME,
    version: WITHDRAWN_VERSION,
    belt: {
      requestId: "req-imported-v120",
      name: `${BELT_NAME} ${WITHDRAWN_VERSION}`,
      description: "Synthetic imported copy with one distinct item.",
      warning,
      items: [
        {
          id: "imported-skill-beta",
          kind: "skill",
          name: "Imported Beta Skill",
          provider: "Imported Example",
          trust: "community",
          tokens: 15,
        },
      ],
    },
  };
}

function makeThirdVersionCopy() {
  return {
    id: "saved-v200",
    source: "saved",
    beltName: BELT_NAME,
    version: THIRD_VERSION,
    belt: {
      requestId: "req-saved-v200",
      name: `${BELT_NAME} ${THIRD_VERSION}`,
      description: "Synthetic third version copy.",
      warning,
      items: [
        {
          id: "v2-skill-gamma",
          kind: "skill",
          name: "Third Version Gamma Skill",
          provider: "Third Example",
          trust: "community",
          tokens: 8,
        },
      ],
    },
  };
}

test("version-specific withdrawal opens separate reviews for identical copies, cancels one, and continues the other to its own items", () => {
  const savedCopy = makeSavedCopy();
  const importedCopy = makeImportedCopy();
  const thirdCopy = makeThirdVersionCopy();
  const entries = [savedCopy, importedCopy, thirdCopy];
  const savedSnapshot = {
    list: makeSnapshot([makeNotice()], T_INITIAL),
    checkedAt: T_INITIAL,
  };
  const now = new Date(T_FRESH);

  const overviewInput = {
    entries,
    saved: savedSnapshot,
    now,
    maxAgeMs: MAX_AGE_MS,
  };
  const overview = libraryNoticeOverview(overviewInput);
  assert.equal(overview.snapshotStatus, "current");
  assert.equal(overview.stale, false);
  assert.equal(overview.lastChecked, T_INITIAL);
  assert.deepEqual(overview.counts, {
    total: 3,
    warn: 2,
    unknown: 0,
    clear: 1,
  });

  const savedRow = overview.rows.find((row) => row.id === "saved-v120");
  const importedRow = overview.rows.find((row) => row.id === "imported-v120");
  const thirdRow = overview.rows.find((row) => row.id === "saved-v200");
  assert.ok(savedRow && importedRow && thirdRow);

  // Confirm identical public name and version still have separate request ids and item lists.
  assert.equal(savedRow.beltName, importedRow.beltName);
  assert.equal(savedRow.version, importedRow.version);
  assert.notEqual(
    savedRow.reviewInput.belt.requestId,
    importedRow.reviewInput.belt.requestId,
  );
  assert.notEqual(
    savedRow.reviewInput.belt.requestId,
    thirdRow.reviewInput.belt.requestId,
  );

  // Direct read-only review navigation opens each warned copy separately.
  const savedNav = readLibraryNoticeOverviewAction(
    { action: ["open-notice-review"], entry: ["saved-v120"] },
    overviewInput,
  );
  const importedNav = readLibraryNoticeOverviewAction(
    { action: ["open-notice-review"], entry: ["imported-v120"] },
    overviewInput,
  );
  assert.equal(savedNav.stage, "notice-review");
  assert.equal(savedNav.entryId, "saved-v120");
  assert.equal(importedNav.stage, "notice-review");
  assert.equal(importedNav.entryId, "imported-v120");

  // Open both interactive review gates and confirm reason, dates, and separate request identities.
  const savedReview = withdrawalReviewScreen(savedRow.reviewInput);
  const importedReview = withdrawalReviewScreen(importedRow.reviewInput);
  const savedReviewHtml = renderNodes(savedReview.body);
  const importedReviewHtml = renderNodes(importedReview.body);

  assert.equal(savedReview.stage, "notice-review");
  assert.equal(importedReview.stage, "notice-review");
  for (const [html, requestId] of [
    [savedReviewHtml, "req-saved-v120"],
    [importedReviewHtml, "req-imported-v120"],
  ]) {
    assert.match(html, /<h2>shared-belt \(1\.2\.0\) is withdrawn<\/h2>/);
    assert.match(
      html,
      /Reason: Synthetic security defect in release 1\.2\.0\./,
    );
    assert.match(html, /Notice issued: 2026-12-19T08:00:00\.000Z/);
    assert.match(html, /Last checked: 2026-12-20T10:00:00\.000Z/);
    assert.match(html, new RegExp(`name="request" value="${requestId}"`));
    assert.doesNotMatch(html, /name="action" value="load-items"/);
  }

  // Replaying one copy's request id against the other copy is refused for both actions.
  for (const action of ["review-notice", "cancel-notice"]) {
    const replayIntoImported = readWithdrawalReviewAction(
      { action: [action], request: ["req-saved-v120"] },
      importedRow.reviewInput,
    );
    assert.equal(replayIntoImported.stage, "notice-review");
    assert.match(
      renderNodes(replayIntoImported.body),
      /name="request" value="req-imported-v120"/,
    );

    const replayIntoSaved = readWithdrawalReviewAction(
      { action: [action], request: ["req-imported-v120"] },
      savedRow.reviewInput,
    );
    assert.equal(replayIntoSaved.stage, "notice-review");
    assert.match(
      renderNodes(replayIntoSaved.body),
      /name="request" value="req-saved-v120"/,
    );
  }

  // Cancel the saved copy while leaving the imported copy open.
  const savedCancelled = readWithdrawalReviewAction(
    { action: ["cancel-notice"], request: ["req-saved-v120"] },
    savedRow.reviewInput,
  );
  assert.equal(savedCancelled.stage, "cancelled");
  const savedCancelledHtml = renderNodes(savedCancelled.body);
  assert.match(savedCancelledHtml, /Cancelled\. The belt was not loaded\./);
  assert.doesNotMatch(savedCancelledHtml, /Saved Alpha Skill/);
  assert.doesNotMatch(savedCancelledHtml, /Imported Beta Skill/);

  // Continue the imported copy to its own belt view and inspect displayed items.
  const importedContinued = readWithdrawalReviewAction(
    { action: ["review-notice"], request: ["req-imported-v120"] },
    importedRow.reviewInput,
  );
  assert.equal(importedContinued.stage, "belt");
  const importedBeltHtml = renderNodes(importedContinued.body);
  assert.match(importedBeltHtml, /Last checked: 2026-12-20T10:00:00\.000Z/);
  assert.match(
    importedBeltHtml,
    /Reviewing this notice does not approve loading/,
  );
  assert.match(importedBeltHtml, /name="request" value="req-imported-v120"/);
  assert.match(importedBeltHtml, /value="imported-skill-beta"/);
  assert.match(importedBeltHtml, /Imported Beta Skill/);
  assert.doesNotMatch(importedBeltHtml, /saved-skill-alpha/);
  assert.doesNotMatch(importedBeltHtml, /Saved Alpha Skill/);
  assert.doesNotMatch(importedBeltHtml, /saved-tool-check/);
  assert.doesNotMatch(importedBeltHtml, /Saved Check Tool/);
  assert.doesNotMatch(importedBeltHtml, /v2-skill-gamma/);
  assert.doesNotMatch(importedBeltHtml, /name="confirmed"/);

  // Continuing the saved copy with its own request id displays only the saved copy's items.
  const savedContinued = readWithdrawalReviewAction(
    { action: ["review-notice"], request: ["req-saved-v120"] },
    savedRow.reviewInput,
  );
  assert.equal(savedContinued.stage, "belt");
  const savedBeltHtml = renderNodes(savedContinued.body);
  assert.match(savedBeltHtml, /name="request" value="req-saved-v120"/);
  assert.match(savedBeltHtml, /value="saved-skill-alpha"/);
  assert.match(savedBeltHtml, /Saved Alpha Skill/);
  assert.match(savedBeltHtml, /value="saved-tool-check"/);
  assert.match(savedBeltHtml, /Saved Check Tool/);
  assert.doesNotMatch(savedBeltHtml, /imported-skill-beta/);
  assert.doesNotMatch(savedBeltHtml, /Imported Beta Skill/);
  assert.doesNotMatch(savedBeltHtml, /v2-skill-gamma/);
  assert.doesNotMatch(savedBeltHtml, /name="confirmed"/);
});

test("stale offline refresh keeps copied reason, last check date, and separate request identities without overwriting cache", async () => {
  const storage = memoryFiles();
  const clock = makeClock(T_INITIAL);
  let offline = false;

  const cache = createNoticeCacheReopen({
    path: CACHE_PATH,
    files: storage.api,
    now: clock.now,
    maxAgeMs: MAX_AGE_MS,
    supplier: () => {
      if (offline) throw new Error("synthetic offline error");
      return makeSnapshot([makeNotice()], T_INITIAL);
    },
  });

  const seeded = await cache.check({
    belt: BELT_NAME,
    version: WITHDRAWN_VERSION,
  });
  assert.equal(seeded.refreshed, true);
  assert.equal(seeded.source, "supplier");
  const writesBefore = storage.writeCount;
  const rawBefore = storage.values.get(CACHE_PATH);

  // Advance past maxAgeMs and attempt refresh while offline.
  clock.set(T_STALE);
  offline = true;
  const staleV120 = await cache.check({
    belt: BELT_NAME,
    version: WITHDRAWN_VERSION,
  });
  assert.equal(staleV120.refreshed, false);
  assert.equal(staleV120.source, "cache");
  assert.equal(staleV120.refreshError, "synthetic offline error");
  assert.equal(staleV120.saved?.checkedAt, T_INITIAL);
  assert.equal(staleV120.noticeCheck.stale, true);
  assert.equal(staleV120.noticeCheck.lastChecked, T_INITIAL);
  assert.equal(staleV120.noticeCheck.notice?.reason, WITHDRAWAL_REASON);
  assert.equal(storage.writeCount, writesBefore);
  assert.equal(storage.values.get(CACHE_PATH), rawBefore);

  const overview = libraryNoticeOverview({
    entries: [makeSavedCopy(), makeImportedCopy(), makeThirdVersionCopy()],
    saved: staleV120.saved,
    now: clock.now(),
    maxAgeMs: MAX_AGE_MS,
  });
  assert.equal(overview.snapshotStatus, "stale");
  assert.equal(overview.stale, true);
  assert.equal(overview.lastChecked, T_INITIAL);
  assert.equal(overview.evaluatedAt, T_STALE);
  assert.deepEqual(overview.counts, {
    total: 3,
    warn: 2,
    unknown: 1,
    clear: 0,
  });

  const savedRow = overview.rows.find((row) => row.id === "saved-v120");
  const importedRow = overview.rows.find((row) => row.id === "imported-v120");
  const thirdRow = overview.rows.find((row) => row.id === "saved-v200");
  assert.ok(savedRow && importedRow && thirdRow);

  for (const [row, expectedReq] of [
    [savedRow, "req-saved-v120"],
    [importedRow, "req-imported-v120"],
  ]) {
    assert.equal(row.noticeCheck.status, "warn");
    assert.equal(row.noticeCheck.stale, true);
    assert.equal(row.noticeCheck.lastChecked, T_INITIAL);
    assert.equal(row.noticeCheck.notice?.reason, WITHDRAWAL_REASON);
    const html = renderNodes(withdrawalReviewScreen(row.reviewInput).body);
    assert.match(
      html,
      /Reason: Synthetic security defect in release 1\.2\.0\./,
    );
    assert.match(html, /Notice issued: 2026-12-19T08:00:00\.000Z/);
    assert.match(
      html,
      /Last checked: 2026-12-20T10:00:00\.000Z \(saved result is stale\)/,
    );
    assert.match(html, new RegExp(`name="request" value="${expectedReq}"`));
  }

  // Cancel saved copy while continuing imported copy during stale offline state.
  assert.equal(
    readWithdrawalReviewAction(
      { action: ["cancel-notice"], request: ["req-saved-v120"] },
      savedRow.reviewInput,
    ).stage,
    "cancelled",
  );
  assert.equal(
    readWithdrawalReviewAction(
      { action: ["review-notice"], request: ["req-saved-v120"] },
      importedRow.reviewInput,
    ).stage,
    "notice-review",
  );
  const importedContinued = readWithdrawalReviewAction(
    { action: ["review-notice"], request: ["req-imported-v120"] },
    importedRow.reviewInput,
  );
  assert.equal(importedContinued.stage, "belt");
  const importedHtml = renderNodes(importedContinued.body);
  assert.match(importedHtml, /Last checked: 2026-12-20T10:00:00\.000Z/);
  assert.match(importedHtml, /value="imported-skill-beta"/);
  assert.doesNotMatch(importedHtml, /saved-skill-alpha/);
  assert.doesNotMatch(importedHtml, /saved-tool-check/);

  // Third version is unknown (not clear) when the offline snapshot is stale.
  assert.equal(thirdRow.noticeCheck.status, "unknown");
  assert.equal(thirdRow.noticeCheck.stale, true);
  assert.equal(thirdRow.noticeCheck.lastChecked, T_INITIAL);
  assert.equal(thirdRow.noticeCheck.needsPerson, false);
});

test("third version follows its own check across fresh, stale, and missing notice lists", () => {
  const entries = [makeSavedCopy(), makeImportedCopy(), makeThirdVersionCopy()];
  const freshSnapshot = {
    list: makeSnapshot([makeNotice()], T_INITIAL),
    checkedAt: T_INITIAL,
  };

  // Fresh: third version is clear and opens straight to its own belt view.
  const freshInput = {
    entries,
    saved: freshSnapshot,
    now: new Date(T_FRESH),
    maxAgeMs: MAX_AGE_MS,
  };
  const freshOverview = libraryNoticeOverview(freshInput);
  const freshThird = freshOverview.rows.find((row) => row.id === "saved-v200");
  assert.ok(freshThird);
  assert.equal(freshThird.noticeCheck.status, "clear");
  assert.equal(freshThird.noticeCheck.needsPerson, false);

  // Overview refuses opening a notice review gate for the clear third version.
  const refusedThirdReview = readLibraryNoticeOverviewAction(
    { action: ["open-notice-review"], entry: ["saved-v200"] },
    freshInput,
  );
  assert.equal(refusedThirdReview.stage, "overview");

  const thirdScreen = withdrawalReviewScreen(freshThird.reviewInput);
  assert.equal(thirdScreen.stage, "belt");
  const thirdHtml = renderNodes(thirdScreen.body);
  assert.match(thirdHtml, /name="request" value="req-saved-v200"/);
  assert.match(thirdHtml, /value="v2-skill-gamma"/);
  assert.match(thirdHtml, /Third Version Gamma Skill/);
  assert.doesNotMatch(thirdHtml, /saved-skill-alpha/);
  assert.doesNotMatch(thirdHtml, /imported-skill-beta/);
  assert.doesNotMatch(
    thirdHtml,
    /Synthetic security defect in release 1\.2\.0\./,
  );

  // Missing snapshot: all three copies are unknown with no saved check date.
  const missingOverview = libraryNoticeOverview({
    entries,
    saved: null,
    now: new Date(T_FRESH),
    maxAgeMs: MAX_AGE_MS,
  });
  assert.equal(missingOverview.snapshotStatus, "missing");
  assert.deepEqual(missingOverview.counts, {
    total: 3,
    warn: 0,
    unknown: 3,
    clear: 0,
  });
  for (const row of missingOverview.rows) {
    assert.equal(row.noticeCheck.status, "unknown");
    assert.equal(row.noticeCheck.lastChecked, null);
    assert.equal(row.noticeCheck.needsPerson, false);
  }
});

test("mutating caller-owned notice objects after checking does not alter copied review reasons", () => {
  const callerNotice = makeNotice();
  const callerList = {
    format_version: 1,
    generated_at: T_INITIAL,
    notices: [callerNotice],
  };
  const savedCheck = checkBeltNotice({
    belt: BELT_NAME,
    version: WITHDRAWN_VERSION,
    saved: { list: readBeltNotices(callerList), checkedAt: T_INITIAL },
    now: new Date(T_FRESH),
    maxAgeMs: MAX_AGE_MS,
  });
  const importedCheck = checkBeltNotice({
    belt: BELT_NAME,
    version: WITHDRAWN_VERSION,
    saved: { list: readBeltNotices(callerList), checkedAt: T_INITIAL },
    now: new Date(T_FRESH),
    maxAgeMs: MAX_AGE_MS,
  });

  // Mutate the caller's original notice object after checks were created.
  callerNotice.reason = "Overwritten caller reason.";
  callerNotice.at = "2026-12-31T23:59:59.000Z";

  const savedHtml = renderNodes(
    withdrawalReviewScreen({
      ...makeSavedCopy(),
      noticeCheck: savedCheck,
    }).body,
  );
  const importedHtml = renderNodes(
    withdrawalReviewScreen({
      ...makeImportedCopy(),
      noticeCheck: importedCheck,
    }).body,
  );

  for (const html of [savedHtml, importedHtml]) {
    assert.match(
      html,
      /Reason: Synthetic security defect in release 1\.2\.0\./,
    );
    assert.match(html, /Notice issued: 2026-12-19T08:00:00\.000Z/);
    assert.doesNotMatch(html, /Overwritten caller reason/);
  }
});
