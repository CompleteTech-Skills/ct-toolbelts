import assert from "node:assert/strict";
import test from "node:test";
import { createNoticeCacheReopen } from "../packages/core/src/notice-cache-reopen.ts";
import { libraryNoticeOverview } from "../packages/picker/src/library-notice-overview.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import { withdrawalLibraryRefreshDiff } from "../packages/picker/src/withdrawal-library-refresh-diff.ts";
import { withdrawalReasonChangeReview } from "../packages/picker/src/withdrawal-reason-change-review.ts";
import {
  readWithdrawalReviewAction,
  withdrawalReviewScreen,
} from "../packages/picker/src/withdrawal-review-screen.ts";
import { reviewWithdrawalVersionScope } from "../packages/picker/src/withdrawal-version-scope-review.ts";

const HOUR = 60 * 60 * 1000;
const MAX_AGE_MS = 2 * HOUR;
const CALENDAR_DATE = "2026-12-20";
const CHECK_ONE_AT = `${CALENDAR_DATE}T08:00:00.000Z`;
const REOPEN_ONE_AT = `${CALENDAR_DATE}T09:00:00.000Z`;
const CHECK_TWO_AT = `${CALENDAR_DATE}T11:00:00.000Z`;
const REOPEN_TWO_AT = `${CALENDAR_DATE}T12:00:00.000Z`;
const FAILED_REFRESH_AT = `${CALENDAR_DATE}T14:00:00.000Z`;
const REOPEN_AFTER_FAILURE_AT = `${CALENDAR_DATE}T15:00:00.000Z`;

const GENERATED_ONE_AT = `${CALENDAR_DATE}T07:50:00.000Z`;
const GENERATED_TWO_AT = `${CALENDAR_DATE}T10:50:00.000Z`;
const ISSUED_ONE_AT = "2026-12-19T18:00:00.000Z";
const ISSUED_TWO_AT = `${CALENDAR_DATE}T10:30:00.000Z`;

const PRIMARY_BELT = "site-check";
const PRIMARY_VERSION = "1.2.0";
const OTHER_VERSION = "2.0.0";
const CLEARED_BELT = "release-kit";
const CLEARED_VERSION = "3.0.0";

const REASON_ONE = "First synthetic withdrawal reason reported for 1.2.0.";
const REASON_TWO = "Updated synthetic withdrawal reason replacing the first.";
const SECOND_BELT_REASON =
  "Synthetic withdrawal affecting release-kit 3.0.0 before clearing.";
const CACHE_PATH = "/synthetic/same-date-turnover/notices.json";

function makeClock(initial) {
  let current = Date.parse(initial);
  return {
    now: () => new Date(current),
    set(value) {
      current = Date.parse(value);
    },
  };
}

function memoryFiles() {
  const values = new Map();
  let writes = 0;
  return {
    get writes() {
      return writes;
    },
    api: {
      async read(path) {
        return values.get(path) ?? null;
      },
      async replace(path, text) {
        writes += 1;
        values.set(path, text);
      },
      async withLock(_path, action) {
        return action();
      },
    },
  };
}

function noticeList(notices, generatedAt) {
  return {
    format_version: 1,
    generated_at: generatedAt,
    notices,
  };
}

function beltView(id, name) {
  return {
    requestId: `request-${id}`,
    name,
    description: "Synthetic local fixture belt.",
    warning: describeScore(
      { display: "10", level: "good" },
      { estimate: false, personPresent: true },
    ),
    items: [],
  };
}

function libraryCopies() {
  return [
    {
      id: "saved-primary",
      source: "saved",
      beltName: PRIMARY_BELT,
      version: PRIMARY_VERSION,
      belt: beltView("saved-primary", `${PRIMARY_BELT} ${PRIMARY_VERSION}`),
    },
    {
      id: "imported-primary",
      source: "imported",
      beltName: PRIMARY_BELT,
      version: PRIMARY_VERSION,
      belt: beltView("imported-primary", `${PRIMARY_BELT} ${PRIMARY_VERSION}`),
    },
    {
      id: "saved-other-version",
      source: "saved",
      beltName: PRIMARY_BELT,
      version: OTHER_VERSION,
      belt: beltView("saved-other-version", `${PRIMARY_BELT} ${OTHER_VERSION}`),
    },
    {
      id: "saved-cleared",
      source: "saved",
      beltName: CLEARED_BELT,
      version: CLEARED_VERSION,
      belt: beltView("saved-cleared", `${CLEARED_BELT} ${CLEARED_VERSION}`),
    },
  ];
}

function reviewInput(entry, noticeCheck) {
  return {
    belt: entry.belt,
    beltName: entry.beltName,
    version: entry.version,
    noticeCheck,
  };
}

function compareHtml(belt, version, previous, current) {
  const view = withdrawalReasonChangeReview({
    belt,
    version,
    previousBelt: belt,
    previousVersion: version,
    previous,
    current,
  });
  return renderNodes(view.body);
}

test("same-date list checks replace the withdrawal reason and clear the second belt across offline reopens", async () => {
  assert.equal(CHECK_ONE_AT.slice(0, 10), CALENDAR_DATE);
  assert.equal(CHECK_TWO_AT.slice(0, 10), CALENDAR_DATE);
  assert.equal(FAILED_REFRESH_AT.slice(0, 10), CALENDAR_DATE);
  assert.notEqual(CHECK_ONE_AT, CHECK_TWO_AT);

  const files = memoryFiles();
  const clock = makeClock(CHECK_ONE_AT);
  const copies = libraryCopies();
  let supplierCalls = 0;

  const cache = (supplier) =>
    createNoticeCacheReopen({
      path: CACHE_PATH,
      files: files.api,
      now: clock.now,
      maxAgeMs: MAX_AGE_MS,
      supplier: () => {
        supplierCalls += 1;
        return supplier();
      },
    });

  // First successful check on 2026-12-20: both belts withdrawn.
  const firstPrimary = await cache(() =>
    noticeList(
      [
        {
          belt: PRIMARY_BELT,
          version: PRIMARY_VERSION,
          state: "withdrawn",
          reason: REASON_ONE,
          at: ISSUED_ONE_AT,
        },
        {
          belt: CLEARED_BELT,
          version: CLEARED_VERSION,
          state: "withdrawn",
          reason: SECOND_BELT_REASON,
          at: ISSUED_ONE_AT,
        },
      ],
      GENERATED_ONE_AT,
    ),
  ).check({ belt: PRIMARY_BELT, version: PRIMARY_VERSION });

  assert.equal(firstPrimary.refreshed, true);
  assert.equal(firstPrimary.source, "supplier");
  assert.equal(firstPrimary.saved.checkedAt, CHECK_ONE_AT);
  assert.equal(firstPrimary.noticeCheck.status, "warn");
  assert.equal(firstPrimary.noticeCheck.stale, false);
  assert.equal(firstPrimary.noticeCheck.notice.reason, REASON_ONE);
  assert.equal(supplierCalls, 1);
  assert.equal(files.writes, 1);

  // Reopen offline after the first success within the freshness window.
  clock.set(REOPEN_ONE_AT);
  const offlineSupplier = () => {
    throw new Error("offline: connection unavailable");
  };
  const reopenOnePrimary = await cache(offlineSupplier).check({
    belt: PRIMARY_BELT,
    version: PRIMARY_VERSION,
  });
  const reopenOneCleared = await cache(offlineSupplier).check({
    belt: CLEARED_BELT,
    version: CLEARED_VERSION,
  });

  assert.equal(supplierCalls, 1);
  for (const result of [reopenOnePrimary, reopenOneCleared]) {
    assert.equal(result.refreshed, false);
    assert.equal(result.source, "cache");
    assert.equal(result.refreshError, null);
    assert.equal(result.noticeCheck.status, "warn");
    assert.equal(result.noticeCheck.stale, false);
    assert.equal(result.noticeCheck.lastChecked, CHECK_ONE_AT);
    assert.equal(result.noticeCheck.needsPerson, true);
  }
  assert.equal(reopenOnePrimary.noticeCheck.notice.reason, REASON_ONE);
  assert.equal(reopenOneCleared.noticeCheck.notice.reason, SECOND_BELT_REASON);

  const firstOverview = libraryNoticeOverview({
    entries: copies,
    saved: reopenOnePrimary.saved,
    now: clock.now(),
    maxAgeMs: MAX_AGE_MS,
  });
  assert.deepEqual(
    firstOverview.rows.map((row) => [
      row.id,
      row.noticeCheck.status,
      row.noticeCheck.lastChecked,
    ]),
    [
      ["saved-primary", "warn", CHECK_ONE_AT],
      ["imported-primary", "warn", CHECK_ONE_AT],
      ["saved-other-version", "clear", CHECK_ONE_AT],
      ["saved-cleared", "warn", CHECK_ONE_AT],
    ],
  );
  const firstScope = reviewWithdrawalVersionScope({
    entries: copies,
    saved: reopenOnePrimary.saved,
    now: clock.now(),
    maxAgeMs: MAX_AGE_MS,
  });
  assert.deepEqual(
    firstScope.rows.map((row) => [row.id, row.scope]),
    [
      ["saved-primary", "version"],
      ["imported-primary", "version"],
      ["saved-other-version", null],
      ["saved-cleared", "version"],
    ],
  );

  // Second successful check on the same calendar date: reason replaced and second belt cleared.
  clock.set(CHECK_TWO_AT);
  const secondPrimary = await cache(() =>
    noticeList(
      [
        {
          belt: PRIMARY_BELT,
          version: PRIMARY_VERSION,
          state: "withdrawn",
          reason: REASON_TWO,
          at: ISSUED_TWO_AT,
        },
      ],
      GENERATED_TWO_AT,
    ),
  ).check({ belt: PRIMARY_BELT, version: PRIMARY_VERSION });

  assert.equal(secondPrimary.refreshed, true);
  assert.equal(secondPrimary.source, "supplier");
  assert.equal(secondPrimary.saved.checkedAt, CHECK_TWO_AT);
  assert.notEqual(secondPrimary.saved.checkedAt, firstPrimary.saved.checkedAt);
  assert.equal(
    secondPrimary.saved.checkedAt.slice(0, 10),
    firstPrimary.saved.checkedAt.slice(0, 10),
  );
  assert.equal(secondPrimary.noticeCheck.status, "warn");
  assert.equal(secondPrimary.noticeCheck.stale, false);
  assert.equal(secondPrimary.noticeCheck.notice.reason, REASON_TWO);
  assert.equal(supplierCalls, 2);
  assert.equal(files.writes, 2);

  // Reopen offline after the second success within the freshness window.
  clock.set(REOPEN_TWO_AT);
  const reopenTwoPrimary = await cache(offlineSupplier).check({
    belt: PRIMARY_BELT,
    version: PRIMARY_VERSION,
  });
  const reopenTwoCleared = await cache(offlineSupplier).check({
    belt: CLEARED_BELT,
    version: CLEARED_VERSION,
  });

  assert.equal(supplierCalls, 2);
  assert.equal(reopenTwoPrimary.refreshed, false);
  assert.equal(reopenTwoPrimary.source, "cache");
  assert.equal(reopenTwoPrimary.noticeCheck.status, "warn");
  assert.equal(reopenTwoPrimary.noticeCheck.stale, false);
  assert.equal(reopenTwoPrimary.noticeCheck.lastChecked, CHECK_TWO_AT);
  assert.equal(reopenTwoPrimary.noticeCheck.notice.reason, REASON_TWO);

  assert.equal(reopenTwoCleared.refreshed, false);
  assert.equal(reopenTwoCleared.source, "cache");
  assert.equal(reopenTwoCleared.noticeCheck.status, "clear");
  assert.equal(reopenTwoCleared.noticeCheck.stale, false);
  assert.equal(reopenTwoCleared.noticeCheck.needsPerson, false);
  assert.equal(reopenTwoCleared.noticeCheck.notice, null);
  assert.equal(reopenTwoCleared.noticeCheck.lastChecked, CHECK_TWO_AT);

  // Review screen shows the new reason and exact timestamp, and clears the second belt.
  const primaryReviewInput = reviewInput(
    copies[0],
    reopenTwoPrimary.noticeCheck,
  );
  const primaryScreen = withdrawalReviewScreen(primaryReviewInput);
  assert.equal(primaryScreen.stage, "notice-review");
  const primaryHtml = renderNodes(primaryScreen.body);
  assert.match(primaryHtml, new RegExp(REASON_TWO));
  assert.doesNotMatch(primaryHtml, new RegExp(REASON_ONE));
  assert.match(primaryHtml, new RegExp(`Last checked: ${CHECK_TWO_AT}`));
  assert.doesNotMatch(primaryHtml, /saved result is stale/);

  const cancelled = readWithdrawalReviewAction(
    { action: ["cancel-notice"], request: [copies[0].belt.requestId] },
    primaryReviewInput,
  );
  assert.equal(cancelled.stage, "cancelled");

  const clearedScreen = withdrawalReviewScreen(
    reviewInput(copies[3], reopenTwoCleared.noticeCheck),
  );
  assert.equal(clearedScreen.stage, "belt");
  const clearedHtml = renderNodes(clearedScreen.body);
  assert.match(clearedHtml, /No withdrawn or on-hold notice/);
  assert.doesNotMatch(clearedHtml, new RegExp(SECOND_BELT_REASON));
  assert.match(clearedHtml, new RegExp(`Last checked: ${CHECK_TWO_AT}`));

  // Reason change comparison preserves both exact same-date check timestamps.
  const primaryDiffHtml = compareHtml(
    PRIMARY_BELT,
    PRIMARY_VERSION,
    reopenOnePrimary.noticeCheck,
    reopenTwoPrimary.noticeCheck,
  );
  assert.match(primaryDiffHtml, /Reason changed/);
  assert.match(primaryDiffHtml, new RegExp(REASON_TWO));
  assert.match(primaryDiffHtml, new RegExp(REASON_ONE));
  assert.match(primaryDiffHtml, new RegExp(`Checked: ${CHECK_ONE_AT}`));
  assert.match(primaryDiffHtml, new RegExp(`last checked on ${CHECK_TWO_AT}`));

  const clearedDiffHtml = compareHtml(
    CLEARED_BELT,
    CLEARED_VERSION,
    reopenOneCleared.noticeCheck,
    reopenTwoCleared.noticeCheck,
  );
  assert.match(clearedDiffHtml, /no matching notice/);
  assert.match(
    clearedDiffHtml,
    /does not establish that the earlier notice was lifted/,
  );
  assert.match(clearedDiffHtml, new RegExp(SECOND_BELT_REASON));
  assert.match(clearedDiffHtml, new RegExp(`Checked: ${CHECK_ONE_AT}`));

  // Overview and diff reflect affected copies at Check 2 without keeping the cleared belt warned.
  const secondOverview = libraryNoticeOverview({
    entries: copies,
    saved: reopenTwoPrimary.saved,
    now: clock.now(),
    maxAgeMs: MAX_AGE_MS,
  });
  assert.deepEqual(
    secondOverview.rows.map((row) => [
      row.id,
      row.noticeCheck.status,
      row.noticeCheck.lastChecked,
    ]),
    [
      ["saved-primary", "warn", CHECK_TWO_AT],
      ["imported-primary", "warn", CHECK_TWO_AT],
      ["saved-other-version", "clear", CHECK_TWO_AT],
      ["saved-cleared", "clear", CHECK_TWO_AT],
    ],
  );
  const secondScope = reviewWithdrawalVersionScope({
    entries: copies,
    saved: reopenTwoPrimary.saved,
    now: clock.now(),
    maxAgeMs: MAX_AGE_MS,
  });
  assert.deepEqual(
    secondScope.rows.map((row) => [row.id, row.scope]),
    [
      ["saved-primary", "version"],
      ["imported-primary", "version"],
      ["saved-other-version", null],
      ["saved-cleared", null],
    ],
  );

  const turnoverDiff = withdrawalLibraryRefreshDiff({
    previous: firstOverview,
    current: secondOverview,
    refresh: "succeeded",
  });
  assert.deepEqual(turnoverDiff.newlyWarned, []);
  assert.deepEqual(turnoverDiff.uncertain, []);
  assert.deepEqual(
    turnoverDiff.noLongerPresent.map((row) => row.id),
    ["saved-cleared"],
  );
  for (const row of turnoverDiff.rows) {
    assert.equal(row.previous.noticeCheck.lastChecked, CHECK_ONE_AT);
    assert.equal(row.current.noticeCheck.lastChecked, CHECK_TWO_AT);
  }
  assert.equal(
    turnoverDiff.rows[0].current.noticeCheck.notice.reason,
    REASON_TWO,
  );
  assert.equal(
    turnoverDiff.rows[1].current.noticeCheck.notice.reason,
    REASON_TWO,
  );

  // Failed refresh after expiry on the same calendar date keeps Check 2 intact.
  clock.set(FAILED_REFRESH_AT);
  const failedPrimary = await cache(offlineSupplier).check({
    belt: PRIMARY_BELT,
    version: PRIMARY_VERSION,
  });
  const failedCleared = await cache(offlineSupplier).check({
    belt: CLEARED_BELT,
    version: CLEARED_VERSION,
  });

  assert.equal(supplierCalls, 4);
  assert.equal(files.writes, 2);
  for (const result of [failedPrimary, failedCleared]) {
    assert.equal(result.refreshed, false);
    assert.equal(result.source, "cache");
    assert.match(result.refreshError, /offline: connection unavailable/);
    assert.equal(result.noticeCheck.stale, true);
    assert.equal(result.noticeCheck.lastChecked, CHECK_TWO_AT);
    assert.equal(result.saved.checkedAt, CHECK_TWO_AT);
  }
  assert.equal(failedPrimary.noticeCheck.status, "warn");
  assert.equal(failedPrimary.noticeCheck.notice.reason, REASON_TWO);
  assert.equal(failedCleared.noticeCheck.status, "unknown");
  assert.equal(failedCleared.noticeCheck.notice, null);
  assert.equal(failedCleared.noticeCheck.needsPerson, false);

  // Reopen offline again after the failed refresh.
  clock.set(REOPEN_AFTER_FAILURE_AT);
  const reopenFailedPrimary = await cache(offlineSupplier).check({
    belt: PRIMARY_BELT,
    version: PRIMARY_VERSION,
  });
  const reopenFailedCleared = await cache(offlineSupplier).check({
    belt: CLEARED_BELT,
    version: CLEARED_VERSION,
  });

  assert.equal(files.writes, 2);
  assert.equal(reopenFailedPrimary.saved.checkedAt, CHECK_TWO_AT);
  assert.equal(reopenFailedPrimary.noticeCheck.status, "warn");
  assert.equal(reopenFailedPrimary.noticeCheck.stale, true);
  assert.equal(reopenFailedPrimary.noticeCheck.notice.reason, REASON_TWO);

  assert.equal(reopenFailedCleared.saved.checkedAt, CHECK_TWO_AT);
  assert.equal(reopenFailedCleared.noticeCheck.status, "unknown");
  assert.equal(reopenFailedCleared.noticeCheck.stale, true);
  assert.equal(reopenFailedCleared.noticeCheck.notice, null);

  const stalePrimaryHtml = renderNodes(
    withdrawalReviewScreen(
      reviewInput(copies[0], reopenFailedPrimary.noticeCheck),
    ).body,
  );
  assert.match(stalePrimaryHtml, new RegExp(REASON_TWO));
  assert.doesNotMatch(stalePrimaryHtml, new RegExp(REASON_ONE));
  assert.match(
    stalePrimaryHtml,
    new RegExp(`Last checked: ${CHECK_TWO_AT} \\(saved result is stale\\)`),
  );

  const staleClearedScreen = withdrawalReviewScreen(
    reviewInput(copies[3], reopenFailedCleared.noticeCheck),
  );
  assert.equal(staleClearedScreen.stage, "belt");
  const staleClearedHtml = renderNodes(staleClearedScreen.body);
  assert.match(staleClearedHtml, /status for release-kit is unknown/);
  assert.doesNotMatch(staleClearedHtml, new RegExp(SECOND_BELT_REASON));
  assert.match(staleClearedHtml, new RegExp(`Last checked: ${CHECK_TWO_AT}`));

  const failedOverview = libraryNoticeOverview({
    entries: copies,
    saved: reopenFailedPrimary.saved,
    now: clock.now(),
    maxAgeMs: MAX_AGE_MS,
  });
  const failedDiff = withdrawalLibraryRefreshDiff({
    previous: secondOverview,
    current: failedOverview,
    refresh: "failed",
  });
  assert.deepEqual(failedDiff.newlyWarned, []);
  assert.deepEqual(failedDiff.noLongerPresent, []);
  assert.equal(failedDiff.uncertain.length, 4);
  const failedClearedRow = failedDiff.rows.find(
    (row) => row.id === "saved-cleared",
  );
  assert.equal(failedClearedRow.current.noticeCheck.status, "unknown");
  assert.equal(failedClearedRow.current.noticeCheck.notice, null);

  const staleCompareHtml = compareHtml(
    PRIMARY_BELT,
    PRIMARY_VERSION,
    reopenTwoPrimary.noticeCheck,
    reopenFailedPrimary.noticeCheck,
  );
  assert.match(staleCompareHtml, /Freshness changed/);
  assert.match(staleCompareHtml, new RegExp(REASON_TWO));
  assert.doesNotMatch(staleCompareHtml, new RegExp(REASON_ONE));
  assert.match(staleCompareHtml, /out of date/);
});
