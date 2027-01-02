import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import {
  checkBeltNotice,
  readBeltNotices,
} from "../packages/core/src/belt-notices.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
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

const BELT_NAME = "offline-rollover-belt";
const WITHDRAWN_VERSION = "1.0.0";
const OTHER_VERSION = "2.0.0";

const MAX_AGE_MS = 2 * 24 * 60 * 60 * 1000;
const CHECKED_AT = "2026-12-20T09:00:00.000Z";
const FRESH_NOW = new Date("2026-12-21T09:00:00.000Z");
const FRESH_BOUNDARY_NOW = new Date("2026-12-22T09:00:00.000Z");
const STALE_NOW = new Date("2026-12-22T09:00:00.001Z");
const ISSUED_VERSION = "2026-12-19T12:00:00.000Z";
const ISSUED_BELT_WIDE = "2026-12-19T18:00:00.000Z";

const VERSION_REASON =
  "Synthetic withdrawal affecting version 1.0.0 only during offline rollover.";
const BELT_WIDE_REASON =
  "Synthetic belt-wide advisory affecting every version of offline-rollover-belt.";

const warning = describeScore(
  { display: "10", level: "good" },
  { estimate: false, personPresent: true },
);

function makeBeltText(version) {
  return JSON.stringify({
    format_version: 1,
    name: BELT_NAME,
    version,
    description: "Synthetic belt for offline withdrawal rollover testing.",
    items: [
      {
        kind: "tool",
        server: "rollover-tools",
        url: "https://example.invalid/rollover-tools",
        tools: [
          {
            name: "check_rollover",
            fingerprint: `sha256:${"c".repeat(64)}`,
          },
        ],
      },
    ],
  });
}

function readForLibrary(text, origin) {
  return readBelt(text, origin === "imported" ? "portable" : "local");
}

function makeNoticeList(notices, generatedAt = CHECKED_AT) {
  return readBeltNotices({
    format_version: 1,
    generated_at: generatedAt,
    notices,
  });
}

function versionWithdrawalNotice() {
  return {
    belt: BELT_NAME,
    version: WITHDRAWN_VERSION,
    state: "withdrawn",
    reason: VERSION_REASON,
    at: ISSUED_VERSION,
  };
}

function beltWideWithdrawalNotice() {
  return {
    belt: BELT_NAME,
    version: null,
    state: "withdrawn",
    reason: BELT_WIDE_REASON,
    at: ISSUED_BELT_WIDE,
  };
}

function makeOverviewEntries(entries) {
  return entries.map((entry) => ({
    id: entry.id,
    source: entry.origin,
    beltName: entry.name,
    version: entry.version,
    belt: {
      requestId: `req-${entry.id}`,
      name: `${entry.name} ${entry.version}`,
      description: "Synthetic offline library entry.",
      warning,
      items: [],
    },
  }));
}

function makeScopeEntries(entries) {
  return entries.map((entry) => ({
    id: entry.id,
    source: entry.origin,
    beltName: entry.name,
    version: entry.version,
  }));
}

function assertMatchesCheckBeltNotice({ overview, scopeReview, saved, now }) {
  assert.equal(scopeReview.rows.length, overview.rows.length);
  for (let i = 0; i < overview.rows.length; i += 1) {
    const row = overview.rows[i];
    const scopeRow = scopeReview.rows[i];
    const direct = checkBeltNotice({
      belt: row.beltName,
      version: row.version,
      saved,
      now,
      maxAgeMs: MAX_AGE_MS,
    });
    assert.deepEqual(row.noticeCheck, direct);
    assert.deepEqual(scopeRow.noticeCheck, direct);
    assert.equal(scopeRow.id, row.id);
    assert.equal(scopeRow.source, row.source);
    assert.equal(scopeRow.version, row.version);
    const expectedScope =
      direct.notice === null
        ? null
        : direct.notice.version === null
          ? "whole-belt"
          : "version";
    assert.equal(scopeRow.scope, expectedScope);
  }
}

test("withdrawal review tracks offline library version rollover and stale cache aging", async (t) => {
  const base = await realpath(tmpdir());
  const root = await realpath(
    await mkdtemp(join(base, "belt-offline-rollover-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  let libraryTime = "2026-12-20T10:00:00.000Z";
  const library = openBeltLibrary({
    root,
    read: readForLibrary,
    now: () => new Date(libraryTime),
  });

  const savedV1 = await library.put(makeBeltText(WITHDRAWN_VERSION), "saved");
  const importedV1 = await library.put(
    makeBeltText(WITHDRAWN_VERSION),
    "imported",
  );
  assert.equal(savedV1.status, "stored");
  assert.equal(importedV1.status, "stored");

  const savedSnapshot = {
    list: makeNoticeList([versionWithdrawalNotice()]),
    checkedAt: CHECKED_AT,
  };
  const originalSnapshotJson = JSON.stringify(savedSnapshot);

  // Step 1: Two copies match a version-specific withdrawal while the cached list is fresh.
  const initialListing = (await library.list()).entries;
  assert.equal(initialListing.length, 2);
  const initialInput = {
    entries: makeOverviewEntries(initialListing),
    saved: savedSnapshot,
    now: FRESH_NOW,
    maxAgeMs: MAX_AGE_MS,
  };
  const initialOverview = libraryNoticeOverview(initialInput);
  const initialScope = reviewWithdrawalVersionScope({
    entries: makeScopeEntries(initialListing),
    saved: savedSnapshot,
    now: FRESH_NOW,
    maxAgeMs: MAX_AGE_MS,
  });

  assertMatchesCheckBeltNotice({
    overview: initialOverview,
    scopeReview: initialScope,
    saved: savedSnapshot,
    now: FRESH_NOW,
  });
  assert.equal(initialOverview.snapshotStatus, "current");
  assert.equal(initialOverview.stale, false);
  assert.equal(initialOverview.lastChecked, CHECKED_AT);
  assert.deepEqual(initialOverview.counts, {
    total: 2,
    warn: 2,
    unknown: 0,
    clear: 0,
  });

  const initialHtml = renderNodes(initialOverview.body);
  assert.match(initialHtml, new RegExp(VERSION_REASON));
  assert.match(initialHtml, /Applies to version 1\.0\.0/);
  assert.match(initialHtml, new RegExp(`Last checked: ${CHECKED_AT}`));
  assert.match(initialHtml, /Saved snapshot is current\./);
  assert.match(
    initialHtml,
    /Opening a warning does not load or approve any belt\./,
  );

  // Step 2: Replace the saved copy with a different version while the list is still fresh.
  libraryTime = "2026-12-21T10:00:00.000Z";
  const savedV2 = await library.put(makeBeltText(OTHER_VERSION), "saved", {
    replace: true,
  });
  assert.equal(savedV2.status, "stored");

  const replacedListing = (await library.list()).entries;
  assert.equal(replacedListing.length, 2);
  const freshAfterReplaceInput = {
    entries: makeOverviewEntries(replacedListing),
    saved: savedSnapshot,
    now: FRESH_BOUNDARY_NOW,
    maxAgeMs: MAX_AGE_MS,
  };
  const freshAfterReplace = libraryNoticeOverview(freshAfterReplaceInput);
  const freshAfterReplaceScope = reviewWithdrawalVersionScope({
    entries: makeScopeEntries(replacedListing),
    saved: savedSnapshot,
    now: FRESH_BOUNDARY_NOW,
    maxAgeMs: MAX_AGE_MS,
  });

  assertMatchesCheckBeltNotice({
    overview: freshAfterReplace,
    scopeReview: freshAfterReplaceScope,
    saved: savedSnapshot,
    now: FRESH_BOUNDARY_NOW,
  });
  assert.equal(freshAfterReplace.snapshotStatus, "current");
  assert.equal(freshAfterReplace.stale, false);
  assert.equal(freshAfterReplace.lastChecked, CHECKED_AT);
  assert.deepEqual(freshAfterReplace.counts, {
    total: 2,
    warn: 1,
    unknown: 0,
    clear: 1,
  });

  const savedV2FreshRow = freshAfterReplace.rows.find(
    (row) => row.source === "saved",
  );
  const importedV1FreshRow = freshAfterReplace.rows.find(
    (row) => row.source === "imported",
  );
  assert.ok(savedV2FreshRow && importedV1FreshRow);
  assert.equal(savedV2FreshRow.version, OTHER_VERSION);
  assert.equal(savedV2FreshRow.noticeCheck.status, "clear");
  assert.equal(savedV2FreshRow.noticeCheck.stale, false);
  assert.equal(importedV1FreshRow.version, WITHDRAWN_VERSION);
  assert.equal(importedV1FreshRow.noticeCheck.status, "warn");
  assert.equal(importedV1FreshRow.noticeCheck.stale, false);
  assert.equal(importedV1FreshRow.noticeCheck.notice?.reason, VERSION_REASON);

  const freshReplaceHtml = renderNodes(freshAfterReplace.body);
  assert.match(freshReplaceHtml, /Saved — Clear/);
  assert.match(freshReplaceHtml, /Imported — Warning: withdrawn/);
  assert.doesNotMatch(freshReplaceHtml, /saved list is out of date/i);

  // Step 3: Let the cached notice list age past its freshness limit while offline.
  const staleAfterReplaceInput = {
    entries: makeOverviewEntries(replacedListing),
    saved: savedSnapshot,
    now: STALE_NOW,
    maxAgeMs: MAX_AGE_MS,
  };
  const staleAfterReplace = libraryNoticeOverview(staleAfterReplaceInput);
  const staleAfterReplaceScope = reviewWithdrawalVersionScope({
    entries: makeScopeEntries(replacedListing),
    saved: savedSnapshot,
    now: STALE_NOW,
    maxAgeMs: MAX_AGE_MS,
  });

  assertMatchesCheckBeltNotice({
    overview: staleAfterReplace,
    scopeReview: staleAfterReplaceScope,
    saved: savedSnapshot,
    now: STALE_NOW,
  });
  assert.equal(staleAfterReplace.snapshotStatus, "stale");
  assert.equal(staleAfterReplace.stale, true);
  assert.equal(staleAfterReplace.lastChecked, CHECKED_AT);
  assert.deepEqual(staleAfterReplace.counts, {
    total: 2,
    warn: 1,
    unknown: 1,
    clear: 0,
  });

  const savedV2StaleRow = staleAfterReplace.rows.find(
    (row) => row.source === "saved",
  );
  const importedV1StaleRow = staleAfterReplace.rows.find(
    (row) => row.source === "imported",
  );
  assert.ok(savedV2StaleRow && importedV1StaleRow);
  assert.equal(savedV2StaleRow.noticeCheck.status, "unknown");
  assert.equal(savedV2StaleRow.noticeCheck.stale, true);
  assert.equal(savedV2StaleRow.noticeCheck.lastChecked, CHECKED_AT);
  assert.equal(importedV1StaleRow.noticeCheck.status, "warn");
  assert.equal(importedV1StaleRow.noticeCheck.stale, true);
  assert.equal(importedV1StaleRow.noticeCheck.lastChecked, CHECKED_AT);
  assert.equal(importedV1StaleRow.noticeCheck.notice?.reason, VERSION_REASON);

  const staleReplaceHtml = renderNodes(staleAfterReplace.body);
  assert.match(staleReplaceHtml, /Unknown \(not clear: saved list is stale\)/);
  assert.match(staleReplaceHtml, /Warning: withdrawn \(saved list is stale\)/);
  assert.match(
    staleReplaceHtml,
    new RegExp(
      `Last checked: ${CHECKED_AT} \\(saved snapshot is out of date\\)`,
    ),
  );
  assert.notEqual(
    staleAfterReplace.view.announcement,
    freshAfterReplace.view.announcement,
  );
  assert.doesNotMatch(staleReplaceHtml, /Saved — Clear/);
  assert.match(staleAfterReplace.view.announcement ?? "", /unknown, not clear/);

  // Step 4: Bring back the original withdrawn version under the other origin while stale.
  libraryTime = "2026-12-22T12:00:00.000Z";
  const savedRestored = await library.put(
    makeBeltText(WITHDRAWN_VERSION),
    "saved",
    { replace: true },
  );
  assert.equal(savedRestored.status, "stored");

  const restoredListing = (await library.list()).entries;
  assert.equal(restoredListing.length, 2);
  const restoredInput = {
    entries: makeOverviewEntries(restoredListing),
    saved: savedSnapshot,
    now: STALE_NOW,
    maxAgeMs: MAX_AGE_MS,
  };
  const restoredOverview = libraryNoticeOverview(restoredInput);
  const restoredScope = reviewWithdrawalVersionScope({
    entries: makeScopeEntries(restoredListing),
    saved: savedSnapshot,
    now: STALE_NOW,
    maxAgeMs: MAX_AGE_MS,
  });

  assertMatchesCheckBeltNotice({
    overview: restoredOverview,
    scopeReview: restoredScope,
    saved: savedSnapshot,
    now: STALE_NOW,
  });
  assert.equal(restoredOverview.snapshotStatus, "stale");
  assert.equal(restoredOverview.stale, true);
  assert.equal(restoredOverview.lastChecked, CHECKED_AT);
  assert.deepEqual(restoredOverview.counts, {
    total: 2,
    warn: 2,
    unknown: 0,
    clear: 0,
  });

  // Opening the review screen for the restored copy keeps reason, scope, stale date, and makes no load decision.
  const restoredSavedRow = restoredOverview.rows.find(
    (row) => row.source === "saved",
  );
  assert.ok(restoredSavedRow);
  const reviewScreen = readLibraryNoticeOverviewAction(
    {
      action: ["open-notice-review"],
      entry: [restoredSavedRow.id],
    },
    restoredInput,
  );
  assert.equal(reviewScreen.stage, "notice-review");
  assert.equal(reviewScreen.entryId, restoredSavedRow.id);
  const reviewHtml = renderNodes(reviewScreen.body);
  assert.match(reviewHtml, new RegExp(VERSION_REASON));
  assert.match(reviewHtml, new RegExp(`Notice issued: ${ISSUED_VERSION}`));
  assert.match(
    reviewHtml,
    new RegExp(`Last checked: ${CHECKED_AT} \\(saved result is stale\\)`),
  );
  assert.match(
    reviewHtml,
    /A person must review this warning before the belt form is available\./,
  );

  // Confirming or cancelling the review gate never modifies notices or approves loading.
  const continued = readWithdrawalReviewAction(
    {
      action: ["review-notice"],
      request: [restoredSavedRow.reviewInput.belt.requestId],
    },
    restoredSavedRow.reviewInput,
  );
  assert.equal(continued.stage, "belt");
  assert.match(
    renderNodes(continued.body),
    /Reviewing this notice does not approve loading\./,
  );

  const cancelled = readWithdrawalReviewAction(
    {
      action: ["cancel-notice"],
      request: [restoredSavedRow.reviewInput.belt.requestId],
    },
    restoredSavedRow.reviewInput,
  );
  assert.equal(cancelled.stage, "cancelled");
  assert.match(
    renderNodes(cancelled.body),
    /Cancelled\. The belt was not loaded\./,
  );

  // Review screen directly matches checkBeltNotice output for the restored copy.
  const directReview = withdrawalReviewScreen(restoredSavedRow.reviewInput);
  assert.equal(directReview.stage, "notice-review");
  assert.match(renderNodes(directReview.body), new RegExp(VERSION_REASON));

  // Fixture notice list was never mutated.
  assert.equal(JSON.stringify(savedSnapshot), originalSnapshotJson);
});

test("belt-wide advisory and version-specific withdrawal differ across versions and freshness states", async (t) => {
  const base = await realpath(tmpdir());
  const root = await realpath(
    await mkdtemp(join(base, "belt-offline-rollover-scope-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const library = openBeltLibrary({
    root,
    read: readForLibrary,
    now: () => new Date("2026-12-20T10:00:00.000Z"),
  });

  const savedV2 = await library.put(makeBeltText(OTHER_VERSION), "saved");
  const importedV1 = await library.put(
    makeBeltText(WITHDRAWN_VERSION),
    "imported",
  );
  assert.equal(savedV2.status, "stored");
  assert.equal(importedV1.status, "stored");

  const entries = (await library.list()).entries;
  const overviewEntries = makeOverviewEntries(entries);
  const scopeEntries = makeScopeEntries(entries);

  const versionSnapshot = {
    list: makeNoticeList([versionWithdrawalNotice()]),
    checkedAt: CHECKED_AT,
  };
  const beltWideSnapshot = {
    list: makeNoticeList([beltWideWithdrawalNotice()]),
    checkedAt: CHECKED_AT,
  };

  for (const [label, now, expectedStale] of [
    ["fresh", FRESH_NOW, false],
    ["stale", STALE_NOW, true],
  ]) {
    const versionOverview = libraryNoticeOverview({
      entries: overviewEntries,
      saved: versionSnapshot,
      now,
      maxAgeMs: MAX_AGE_MS,
    });
    const versionScope = reviewWithdrawalVersionScope({
      entries: scopeEntries,
      saved: versionSnapshot,
      now,
      maxAgeMs: MAX_AGE_MS,
    });
    assertMatchesCheckBeltNotice({
      overview: versionOverview,
      scopeReview: versionScope,
      saved: versionSnapshot,
      now,
    });

    const wideOverview = libraryNoticeOverview({
      entries: overviewEntries,
      saved: beltWideSnapshot,
      now,
      maxAgeMs: MAX_AGE_MS,
    });
    const wideScope = reviewWithdrawalVersionScope({
      entries: scopeEntries,
      saved: beltWideSnapshot,
      now,
      maxAgeMs: MAX_AGE_MS,
    });
    assertMatchesCheckBeltNotice({
      overview: wideOverview,
      scopeReview: wideScope,
      saved: beltWideSnapshot,
      now,
    });

    const versionV2 = versionOverview.rows.find(
      (row) => row.version === OTHER_VERSION,
    );
    const versionV1 = versionOverview.rows.find(
      (row) => row.version === WITHDRAWN_VERSION,
    );
    assert.ok(versionV2 && versionV1);
    assert.equal(
      versionV2.noticeCheck.status,
      expectedStale ? "unknown" : "clear",
    );
    assert.equal(versionV2.noticeCheck.stale, expectedStale);
    assert.equal(versionV1.noticeCheck.status, "warn");
    assert.equal(versionV1.noticeCheck.stale, expectedStale);
    assert.match(
      renderNodes(versionOverview.body),
      /Applies to version 1\.0\.0/,
    );

    const wideV2 = wideOverview.rows.find(
      (row) => row.version === OTHER_VERSION,
    );
    const wideV1 = wideOverview.rows.find(
      (row) => row.version === WITHDRAWN_VERSION,
    );
    assert.ok(wideV2 && wideV1);
    assert.equal(wideV2.noticeCheck.status, "warn", `${label} belt-wide 2.0.0`);
    assert.equal(wideV1.noticeCheck.status, "warn", `${label} belt-wide 1.0.0`);
    assert.equal(wideV2.noticeCheck.stale, expectedStale);
    assert.equal(wideV1.noticeCheck.stale, expectedStale);
    assert.equal(wideV2.noticeCheck.notice?.reason, BELT_WIDE_REASON);
    assert.equal(wideV1.noticeCheck.notice?.reason, BELT_WIDE_REASON);
    assert.equal(wideScope.rows[0].scope, "whole-belt");
    assert.equal(wideScope.rows[1].scope, "whole-belt");
    assert.match(renderNodes(wideOverview.body), /Applies to all versions/);
    assert.match(renderNodes(wideOverview.body), new RegExp(BELT_WIDE_REASON));
  }

  // Missing saved list also stays distinguishable from a fresh clear result.
  const missingOverview = libraryNoticeOverview({
    entries: overviewEntries,
    saved: null,
    now: FRESH_NOW,
    maxAgeMs: MAX_AGE_MS,
  });
  const missingScope = reviewWithdrawalVersionScope({
    entries: scopeEntries,
    saved: null,
    now: FRESH_NOW,
    maxAgeMs: MAX_AGE_MS,
  });
  assertMatchesCheckBeltNotice({
    overview: missingOverview,
    scopeReview: missingScope,
    saved: null,
    now: FRESH_NOW,
  });
  assert.equal(missingOverview.snapshotStatus, "missing");
  assert.equal(missingOverview.stale, true);
  assert.equal(missingOverview.lastChecked, null);
  assert.deepEqual(missingOverview.counts, {
    total: 2,
    warn: 0,
    unknown: 2,
    clear: 0,
  });
  assert.match(
    renderNodes(missingOverview.body),
    /Unknown \(not clear: no saved check\)/,
  );
  assert.match(renderNodes(missingOverview.body), /Last checked: never\./);
});
