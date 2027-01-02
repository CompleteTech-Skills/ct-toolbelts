import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { createNoticeCacheReopen } from "../packages/core/src/notice-cache-reopen.ts";
import { nodeSettingsFiles } from "../packages/core/src/settings-file.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import { withdrawalReviewPage } from "../packages/picker/src/withdrawal-review-page.ts";

const HOUR = 60 * 60 * 1000;
const MAX_AGE = 24 * HOUR;
const NAME = "swap-review-belt";
const VERSION_A = "1.2.0";
const VERSION_B = "1.3.0";
const FIRST_CHECKED_AT = "2026-12-20T08:00:00.000Z";
const AFTER_SWAP_FRESH = "2026-12-20T09:00:00.000Z";
const AFTER_EXPIRY = "2026-12-21T08:00:00.001Z";
const LATER_CHECKED_AT = "2026-12-21T12:00:00.000Z";
const REASON_A = "Synthetic withdrawal affecting version 1.2.0.";
const REASON_A_UPDATED =
  "Synthetic updated withdrawal affecting version 1.2.0.";
const REASON_B = "Synthetic separate withdrawal affecting version 1.3.0.";

function beltText(version) {
  return JSON.stringify({
    format_version: 1,
    name: NAME,
    version,
    description: "Synthetic belt for an offline copy-origin swap test.",
    license: "CC-BY-4.0",
    tasks: ["check a local fixture"],
    category: "testing-and-quality",
    items: [
      {
        kind: "skill",
        name: "local-check",
        repo: "github.com/example-org/example-skills",
        path: "skills/local-check",
        commit: "a".repeat(40),
      },
    ],
  });
}

function libraryOptions(root, now) {
  return {
    root,
    now,
    read: (text, origin) =>
      readBelt(text, origin === "imported" ? "portable" : "local"),
  };
}

function pageEntry(entry) {
  return {
    id: entry.id,
    source: entry.origin,
    beltName: entry.name,
    version: entry.version,
    belt: {
      requestId: `request-${entry.id}`,
      name: entry.name,
      description: "Synthetic local belt.",
      warning: describeScore(
        { display: "10", level: "good" },
        { estimate: false, personPresent: true },
      ),
      items: [],
    },
  };
}

function noticeList(generatedAt, notices) {
  return {
    format_version: 1,
    generated_at: generatedAt,
    notices,
  };
}

function assertAdvisoryOnly(html, stage) {
  assert.doesNotMatch(
    html,
    /name="action" value="(?!open-notice-review"|back-to-overview")/i,
  );
  if (stage === "notice-review") {
    assert.doesNotMatch(html, /load-items|approve/i);
  } else {
    assert.match(html, /does not load or approve any belt/i);
  }
}

test("tracks version-specific withdrawal across saved and imported origin swap, missing copy, and dual withdrawal", async (t) => {
  t.mock.method(globalThis, "fetch", () => {
    throw new Error("unexpected network request");
  });

  let now = new Date(FIRST_CHECKED_AT);
  const root = await realpath(
    await mkdtemp(join(await realpath(tmpdir()), "withdrawal-origin-swap-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const libraryRoot = join(root, "library");
  const cachePath = join(root, "cache", "notices.json");
  const openLibrary = () =>
    openBeltLibrary(libraryOptions(libraryRoot, () => now));
  const openCache = (supplier) =>
    createNoticeCacheReopen({
      path: cachePath,
      files: nodeSettingsFiles(),
      now: () => now,
      maxAgeMs: MAX_AGE,
      supplier,
    });

  // Seed library: saved holds withdrawn VERSION_A, imported holds VERSION_B.
  const library = openLibrary();
  const savedPut = await library.put(beltText(VERSION_A), "saved");
  const importedPut = await library.put(beltText(VERSION_B), "imported");
  assert.equal(savedPut.status, "stored");
  assert.equal(importedPut.status, "stored");
  if (savedPut.status !== "stored" || importedPut.status !== "stored") return;
  const savedId = savedPut.entry.id;
  const importedId = importedPut.entry.id;

  // Seed offline notice cache with a version-specific withdrawal for VERSION_A.
  const seed = await openCache(() =>
    noticeList(FIRST_CHECKED_AT, [
      {
        belt: NAME,
        version: VERSION_A,
        state: "withdrawn",
        reason: REASON_A,
        at: FIRST_CHECKED_AT,
      },
    ]),
  ).check({ belt: NAME, version: VERSION_A });
  assert.equal(seed.noticeCheck.status, "warn");
  assert.equal(seed.saved?.checkedAt, FIRST_CHECKED_AT);

  const offlineSupplier = () => {
    throw new Error("public notice list is offline");
  };

  // Before swap: saved (1.2.0) is warned, imported (1.3.0) is clear.
  const initialListing = await openLibrary().list();
  assert.deepEqual(initialListing.unreadable, []);
  const initialEntries = initialListing.entries.map(pageEntry);
  const beforeOverview = await withdrawalReviewPage({
    entries: initialEntries,
    cache: openCache(offlineSupplier),
    now,
    maxAgeMs: MAX_AGE,
  });
  assert.equal(beforeOverview.stage, "overview");
  assert.equal(beforeOverview.lastChecked, FIRST_CHECKED_AT);
  assert.equal(beforeOverview.snapshotStatus, "current");
  assert.equal(beforeOverview.stale, false);
  assert.deepEqual(beforeOverview.counts, {
    total: 2,
    warn: 1,
    unknown: 0,
    clear: 1,
  });

  const beforeSavedRow = beforeOverview.rows.find((row) => row.id === savedId);
  const beforeImportedRow = beforeOverview.rows.find(
    (row) => row.id === importedId,
  );
  assert.equal(beforeSavedRow?.source, "saved");
  assert.equal(beforeSavedRow?.version, VERSION_A);
  assert.equal(beforeSavedRow?.noticeCheck.status, "warn");
  assert.equal(beforeSavedRow?.noticeCheck.notice?.reason, REASON_A);
  assert.equal(beforeImportedRow?.source, "imported");
  assert.equal(beforeImportedRow?.version, VERSION_B);
  assert.equal(beforeImportedRow?.noticeCheck.status, "clear");

  const beforeHtml = renderNodes(beforeOverview.body);
  assert.match(beforeHtml, /Saved — Warning: withdrawn/);
  assert.match(beforeHtml, /Imported — Clear/);
  assert.match(beforeHtml, new RegExp(REASON_A));
  assert.match(beforeHtml, /Last checked: 2026-12-20T08:00:00\.000Z/);
  assertAdvisoryOnly(beforeHtml, "overview");

  // Navigation before swap: warned saved copy opens review; clear imported stays on overview.
  const beforeSavedReview = await withdrawalReviewPage(
    {
      entries: initialEntries,
      cache: openCache(offlineSupplier),
      now,
      maxAgeMs: MAX_AGE,
    },
    { action: ["open-notice-review"], entry: [savedId] },
  );
  assert.equal(beforeSavedReview.stage, "notice-review");
  assert.equal(beforeSavedReview.entryId, savedId);
  const beforeSavedReviewHtml = renderNodes(beforeSavedReview.body);
  assert.match(beforeSavedReviewHtml, new RegExp(REASON_A));
  assert.match(
    beforeSavedReviewHtml,
    /Last checked: 2026-12-20T08:00:00\.000Z/,
  );
  assertAdvisoryOnly(beforeSavedReviewHtml, "notice-review");

  const beforeImportedReview = await withdrawalReviewPage(
    {
      entries: initialEntries,
      cache: openCache(offlineSupplier),
      now,
      maxAgeMs: MAX_AGE,
    },
    { action: ["open-notice-review"], entry: [importedId] },
  );
  assert.equal(beforeImportedReview.stage, "overview");

  const beforeBack = await withdrawalReviewPage(
    {
      entries: initialEntries,
      cache: openCache(offlineSupplier),
      now,
      maxAgeMs: MAX_AGE,
    },
    { action: ["back-to-overview"] },
  );
  assert.equal(beforeBack.stage, "overview");
  assert.equal(beforeBack.lastChecked, FIRST_CHECKED_AT);

  // Swap the two versions between saved and imported copies, keeping public list offline.
  now = new Date(AFTER_SWAP_FRESH);
  const swapHandle = openLibrary();
  const savedBeforeSwap = await swapHandle.get(savedId);
  const importedBeforeSwap = await swapHandle.get(importedId);
  assert.ok(savedBeforeSwap);
  assert.ok(importedBeforeSwap);
  const savedSwapped = await swapHandle.replaceIfUnchanged(
    savedId,
    savedBeforeSwap.text,
    beltText(VERSION_B),
    "saved",
  );
  const importedSwapped = await swapHandle.replaceIfUnchanged(
    importedId,
    importedBeforeSwap.text,
    beltText(VERSION_A),
    "imported",
  );
  assert.equal(savedSwapped.status, "stored");
  assert.equal(importedSwapped.status, "stored");

  const swappedListing = await openLibrary().list();
  assert.deepEqual(swappedListing.unreadable, []);
  const swappedEntries = swappedListing.entries.map(pageEntry);
  const savedTextAfterSwap = (await openLibrary().get(savedId))?.text;
  const importedTextAfterSwap = (await openLibrary().get(importedId))?.text;

  // Library refresh alone (while cache is still fresh) switches warning to imported without advancing date.
  const freshAfterSwap = await withdrawalReviewPage({
    entries: swappedEntries,
    cache: openCache(offlineSupplier),
    now,
    maxAgeMs: MAX_AGE,
  });
  assert.equal(freshAfterSwap.stage, "overview");
  assert.equal(freshAfterSwap.lastChecked, FIRST_CHECKED_AT);
  assert.equal(freshAfterSwap.evaluatedAt, AFTER_SWAP_FRESH);
  assert.equal(freshAfterSwap.snapshotStatus, "current");
  assert.deepEqual(freshAfterSwap.counts, {
    total: 2,
    warn: 1,
    unknown: 0,
    clear: 1,
  });

  const freshSavedRow = freshAfterSwap.rows.find((row) => row.id === savedId);
  const freshImportedRow = freshAfterSwap.rows.find(
    (row) => row.id === importedId,
  );
  assert.equal(freshSavedRow?.source, "saved");
  assert.equal(freshSavedRow?.version, VERSION_B);
  assert.equal(freshSavedRow?.noticeCheck.status, "clear");
  assert.equal(freshImportedRow?.source, "imported");
  assert.equal(freshImportedRow?.version, VERSION_A);
  assert.equal(freshImportedRow?.noticeCheck.status, "warn");
  assert.equal(freshImportedRow?.noticeCheck.notice?.reason, REASON_A);

  const freshAfterSwapHtml = renderNodes(freshAfterSwap.body);
  assert.match(freshAfterSwapHtml, /Saved — Clear/);
  assert.match(freshAfterSwapHtml, /Imported — Warning: withdrawn/);
  assert.match(freshAfterSwapHtml, new RegExp(REASON_A));
  assert.match(freshAfterSwapHtml, /Last checked: 2026-12-20T08:00:00\.000Z/);
  assertAdvisoryOnly(freshAfterSwapHtml, "overview");

  // Navigation after swap: saved stays on overview; imported opens review.
  const afterSwapSavedNav = await withdrawalReviewPage(
    {
      entries: swappedEntries,
      cache: openCache(offlineSupplier),
      now,
      maxAgeMs: MAX_AGE,
    },
    { action: ["open-notice-review"], entry: [savedId] },
  );
  assert.equal(afterSwapSavedNav.stage, "overview");

  const afterSwapImportedReview = await withdrawalReviewPage(
    {
      entries: swappedEntries,
      cache: openCache(offlineSupplier),
      now,
      maxAgeMs: MAX_AGE,
    },
    { action: ["open-notice-review"], entry: [importedId] },
  );
  assert.equal(afterSwapImportedReview.stage, "notice-review");
  assert.equal(afterSwapImportedReview.entryId, importedId);
  const afterSwapImportedHtml = renderNodes(afterSwapImportedReview.body);
  assert.match(afterSwapImportedHtml, new RegExp(REASON_A));
  assert.match(
    afterSwapImportedHtml,
    /Last checked: 2026-12-20T08:00:00\.000Z/,
  );
  assertAdvisoryOnly(afterSwapImportedHtml, "notice-review");

  // After expiry with public list still offline: library refresh cannot advance date or clear withdrawal.
  now = new Date(AFTER_EXPIRY);
  let offlineAttempts = 0;
  const countingOfflineSupplier = () => {
    offlineAttempts += 1;
    throw new Error("public notice list is offline");
  };
  const staleAfterSwap = await withdrawalReviewPage({
    entries: (await openLibrary().list()).entries.map(pageEntry),
    cache: openCache(countingOfflineSupplier),
    now,
    maxAgeMs: MAX_AGE,
  });
  assert.ok(offlineAttempts >= 1);
  assert.equal(staleAfterSwap.stage, "overview");
  assert.equal(staleAfterSwap.lastChecked, FIRST_CHECKED_AT);
  assert.equal(staleAfterSwap.snapshotStatus, "stale");
  assert.equal(staleAfterSwap.stale, true);
  assert.deepEqual(staleAfterSwap.counts, {
    total: 2,
    warn: 1,
    unknown: 1,
    clear: 0,
  });

  const staleSavedRow = staleAfterSwap.rows.find((row) => row.id === savedId);
  const staleImportedRow = staleAfterSwap.rows.find(
    (row) => row.id === importedId,
  );
  assert.equal(staleSavedRow?.noticeCheck.status, "unknown");
  assert.equal(staleImportedRow?.noticeCheck.status, "warn");
  assert.equal(staleImportedRow?.noticeCheck.stale, true);
  assert.equal(staleImportedRow?.noticeCheck.notice?.reason, REASON_A);

  const staleHtml = renderNodes(staleAfterSwap.body);
  assert.match(
    staleHtml,
    /Last checked: 2026-12-20T08:00:00\.000Z \(saved snapshot is out of date\)/,
  );
  assert.match(staleHtml, /Saved — Unknown \(not clear: saved list is stale\)/);
  assert.match(
    staleHtml,
    /Imported — Warning: withdrawn \(saved list is stale\)/,
  );
  assertAdvisoryOnly(staleHtml, "overview");

  const staleReview = await withdrawalReviewPage(
    {
      entries: swappedEntries,
      cache: openCache(offlineSupplier),
      now,
      maxAgeMs: MAX_AGE,
    },
    { action: ["open-notice-review"], entry: [importedId] },
  );
  assert.equal(staleReview.stage, "notice-review");
  const staleReviewHtml = renderNodes(staleReview.body);
  assert.match(staleReviewHtml, new RegExp(REASON_A));
  assert.match(
    staleReviewHtml,
    /Last checked: 2026-12-20T08:00:00\.000Z \(saved result is stale\)/,
  );
  assertAdvisoryOnly(staleReviewHtml, "notice-review");

  // Refresh where one copy disappears from the supplied listing while still offline.
  const onlyImportedEntries = swappedEntries.filter(
    (entry) => entry.id === importedId,
  );
  const missingCopyOverview = await withdrawalReviewPage({
    entries: onlyImportedEntries,
    cache: openCache(offlineSupplier),
    now,
    maxAgeMs: MAX_AGE,
  });
  assert.equal(missingCopyOverview.stage, "overview");
  assert.equal(missingCopyOverview.lastChecked, FIRST_CHECKED_AT);
  assert.equal(missingCopyOverview.snapshotStatus, "stale");
  assert.deepEqual(missingCopyOverview.counts, {
    total: 1,
    warn: 1,
    unknown: 0,
    clear: 0,
  });
  assert.equal(missingCopyOverview.rows[0]?.id, importedId);
  assert.equal(missingCopyOverview.rows[0]?.noticeCheck.status, "warn");
  assert.equal(
    missingCopyOverview.rows[0]?.noticeCheck.notice?.reason,
    REASON_A,
  );

  // Navigating to the disappeared copy returns overview instead of opening a stale review.
  const missingCopyNav = await withdrawalReviewPage(
    {
      entries: onlyImportedEntries,
      cache: openCache(offlineSupplier),
      now,
      maxAgeMs: MAX_AGE,
    },
    { action: ["open-notice-review"], entry: [savedId] },
  );
  assert.equal(missingCopyNav.stage, "overview");

  // Later successful check withdraws both versions for different reasons.
  now = new Date(LATER_CHECKED_AT);
  const dualSupplier = () =>
    noticeList(LATER_CHECKED_AT, [
      {
        belt: NAME,
        version: VERSION_A,
        state: "withdrawn",
        reason: REASON_A_UPDATED,
        at: LATER_CHECKED_AT,
      },
      {
        belt: NAME,
        version: VERSION_B,
        state: "withdrawn",
        reason: REASON_B,
        at: LATER_CHECKED_AT,
      },
    ]);
  const dualOverview = await withdrawalReviewPage({
    entries: swappedEntries,
    cache: openCache(dualSupplier),
    now,
    maxAgeMs: MAX_AGE,
  });
  assert.equal(dualOverview.stage, "overview");
  assert.equal(dualOverview.lastChecked, LATER_CHECKED_AT);
  assert.equal(dualOverview.snapshotStatus, "current");
  assert.equal(dualOverview.stale, false);
  assert.deepEqual(dualOverview.counts, {
    total: 2,
    warn: 2,
    unknown: 0,
    clear: 0,
  });

  const dualSavedRow = dualOverview.rows.find((row) => row.id === savedId);
  const dualImportedRow = dualOverview.rows.find(
    (row) => row.id === importedId,
  );
  assert.equal(dualSavedRow?.version, VERSION_B);
  assert.equal(dualSavedRow?.noticeCheck.status, "warn");
  assert.equal(dualSavedRow?.noticeCheck.notice?.reason, REASON_B);
  assert.equal(dualImportedRow?.version, VERSION_A);
  assert.equal(dualImportedRow?.noticeCheck.status, "warn");
  assert.equal(dualImportedRow?.noticeCheck.notice?.reason, REASON_A_UPDATED);

  const dualSavedReview = await withdrawalReviewPage(
    {
      entries: swappedEntries,
      cache: openCache(offlineSupplier),
      now,
      maxAgeMs: MAX_AGE,
    },
    { action: ["open-notice-review"], entry: [savedId] },
  );
  assert.equal(dualSavedReview.stage, "notice-review");
  assert.equal(dualSavedReview.entryId, savedId);
  const dualSavedHtml = renderNodes(dualSavedReview.body);
  assert.match(dualSavedHtml, new RegExp(REASON_B));
  assert.doesNotMatch(dualSavedHtml, new RegExp(REASON_A_UPDATED));
  assert.doesNotMatch(dualSavedHtml, new RegExp(REASON_A));
  assert.match(dualSavedHtml, /Last checked: 2026-12-21T12:00:00\.000Z/);
  assertAdvisoryOnly(dualSavedHtml, "notice-review");

  const dualImportedReview = await withdrawalReviewPage(
    {
      entries: swappedEntries,
      cache: openCache(offlineSupplier),
      now,
      maxAgeMs: MAX_AGE,
    },
    { action: ["open-notice-review"], entry: [importedId] },
  );
  assert.equal(dualImportedReview.stage, "notice-review");
  assert.equal(dualImportedReview.entryId, importedId);
  const dualImportedHtml = renderNodes(dualImportedReview.body);
  assert.match(dualImportedHtml, new RegExp(REASON_A_UPDATED));
  assert.doesNotMatch(dualImportedHtml, new RegExp(REASON_B));
  assert.doesNotMatch(dualImportedHtml, new RegExp(REASON_A));
  assert.match(dualImportedHtml, /Last checked: 2026-12-21T12:00:00\.000Z/);
  assertAdvisoryOnly(dualImportedHtml, "notice-review");

  // Confirm review operations did not modify or load stored library entries.
  const finalSaved = await openLibrary().get(savedId);
  const finalImported = await openLibrary().get(importedId);
  assert.ok(finalSaved);
  assert.ok(finalImported);
  assert.equal(finalSaved.origin, "saved");
  assert.equal(finalImported.origin, "imported");
  assert.equal(finalSaved.text, savedTextAfterSwap);
  assert.equal(finalImported.text, importedTextAfterSwap);
  assert.equal(readBelt(finalSaved.text, "local").belt.version, VERSION_B);
  assert.equal(
    readBelt(finalImported.text, "portable").belt.version,
    VERSION_A,
  );
});
