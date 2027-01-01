import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBeltNotices } from "../packages/core/src/belt-notices.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { createNoticeCacheReopen } from "../packages/core/src/notice-cache-reopen.ts";
import { nodeSettingsFiles } from "../packages/core/src/settings-file.ts";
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

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_AGE_MS = 2 * DAY_MS;

const ORIGINAL_NAME = "field-belt";
const FORK_NAME = "field-belt-fork";
const ORIGINAL_VERSION = "1.2.0";
const LATER_VERSION = "2.0.0";
const FORK_VERSION = "1.0.0";

const T_INITIAL = "2026-12-20T10:00:00.000Z";
const T_BEFORE_EXPIRY = "2026-12-21T10:00:00.000Z";
const T_AFTER_EXPIRY = "2026-12-23T10:00:00.000Z";
const T_REFRESHED = "2026-12-24T10:00:00.000Z";
const ISSUED_VERSION = "2026-12-19T08:00:00.000Z";
const ISSUED_WIDE = "2026-12-23T09:00:00.000Z";

const SHARED_ITEMS = [
  {
    kind: "skill",
    name: "field-check",
    repo: "github.com/example-org/example-skills",
    path: "skills/field-check",
    commit: "a".repeat(40),
  },
  {
    kind: "tool",
    server: "field-tools",
    package: "npm:@example-org/field-tools@1.4.2",
    tools: [
      {
        name: "check_links",
        fingerprint: `sha256:${"b".repeat(64)}`,
      },
    ],
  },
];

const warning = describeScore(
  { display: "10", level: "good" },
  { estimate: false, personPresent: true },
);

function makeClock(iso) {
  let current = new Date(iso);
  return {
    now: () => new Date(current.getTime()),
    set(nextIso) {
      current = new Date(nextIso);
    },
  };
}

function makeBeltText(name, version) {
  return JSON.stringify({
    format_version: 1,
    name,
    version,
    items: SHARED_ITEMS,
  });
}

function makeNoticeList(notices, generatedAt) {
  return readBeltNotices({
    format_version: 1,
    generated_at: generatedAt,
    notices,
  });
}

const VERSION_NOTICE = {
  belt: ORIGINAL_NAME,
  version: ORIGINAL_VERSION,
  state: "withdrawn",
  reason: "Synthetic withdrawal affecting field-belt 1.2.0 only.",
  at: ISSUED_VERSION,
};

const NAME_WIDE_NOTICE = {
  belt: ORIGINAL_NAME,
  version: null,
  state: "withdrawn",
  reason: "Synthetic withdrawal affecting every version of field-belt.",
  at: ISSUED_WIDE,
};

function makeLibraryEntryView(entry) {
  return {
    id: entry.id,
    source: entry.origin,
    beltName: entry.name,
    version: entry.version,
    belt: {
      requestId: `req-${entry.id}`,
      name: `${entry.name} ${entry.version}`,
      description: "Synthetic offline belt entry.",
      warning,
      items: [],
    },
  };
}

async function setupWorkspace(t, clock) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "withdrawal-version-fork-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const cachePath = join(root, "notices.json");
  const libraryRoot = join(root, "library");

  const openLibrary = () =>
    openBeltLibrary({
      root: libraryRoot,
      now: clock.now,
      read: (text, origin) =>
        readBelt(text, origin === "imported" ? "portable" : "local"),
    });

  const openCache = (supplier) =>
    createNoticeCacheReopen({
      path: cachePath,
      files: nodeSettingsFiles(),
      now: clock.now,
      maxAgeMs: MAX_AGE_MS,
      supplier,
    });

  const writer = openLibrary();
  const original = await writer.put(
    makeBeltText(ORIGINAL_NAME, ORIGINAL_VERSION),
    "saved",
  );
  const later = await writer.put(
    makeBeltText(ORIGINAL_NAME, LATER_VERSION),
    "imported",
  );
  const fork = await writer.put(makeBeltText(FORK_NAME, FORK_VERSION), "saved");

  assert.equal(original.status, "stored");
  assert.equal(later.status, "stored");
  assert.equal(fork.status, "stored");

  // Confirm all three persisted belts carry the exact same pinned items.
  for (const stored of [original.entry, later.entry, fork.entry]) {
    const parsed = JSON.parse(stored.text);
    assert.deepEqual(parsed.items, SHARED_ITEMS);
  }

  async function readEntries() {
    const listing = await openLibrary().list();
    assert.deepEqual(listing.unreadable, []);
    assert.equal(listing.entries.length, 3);
    const byId = new Map(listing.entries.map((entry) => [entry.id, entry]));
    const originalRow = byId.get(original.entry.id);
    const laterRow = byId.get(later.entry.id);
    const forkRow = byId.get(fork.entry.id);
    assert.ok(originalRow && laterRow && forkRow);
    return {
      original: makeLibraryEntryView(originalRow),
      later: makeLibraryEntryView(laterRow),
      fork: makeLibraryEntryView(forkRow),
      all: [
        makeLibraryEntryView(originalRow),
        makeLibraryEntryView(laterRow),
        makeLibraryEntryView(forkRow),
      ],
    };
  }

  return { root, cachePath, openCache, readEntries };
}

function summarizeRows(rows, ids) {
  return ids.map((id) => {
    const row = rows.find((candidate) => candidate.id === id);
    assert.ok(row, `missing row ${id}`);
    return [
      row.beltName,
      row.version,
      row.source,
      row.noticeCheck.status,
      row.noticeCheck.stale,
      row.noticeCheck.lastChecked,
      row.scope ?? null,
    ];
  });
}

test("version-specific notice reopens offline before and after expiry across original, later version, and fork", async (t) => {
  const clock = makeClock(T_INITIAL);
  const { cachePath, openCache, readEntries } = await setupWorkspace(t, clock);
  const entries = await readEntries();
  const orderedIds = [entries.original.id, entries.later.id, entries.fork.id];

  // Seed cache with a version-specific withdrawal notice for the original belt.
  let initialCalls = 0;
  const initial = await openCache(() => {
    initialCalls += 1;
    return makeNoticeList([VERSION_NOTICE], T_INITIAL);
  }).check({ belt: ORIGINAL_NAME, version: ORIGINAL_VERSION });
  assert.equal(initialCalls, 1);
  assert.equal(initial.refreshed, true);
  assert.equal(initial.source, "supplier");
  assert.equal(initial.refreshError, null);
  assert.equal(initial.saved?.checkedAt, T_INITIAL);
  assert.equal(initial.noticeCheck.status, "warn");
  assert.equal(initial.noticeCheck.needsPerson, true);
  assert.deepEqual(initial.noticeCheck.notice, VERSION_NOTICE);

  // Reopen offline before expiry: must reuse cache without calling supplier.
  clock.set(T_BEFORE_EXPIRY);
  const freshReopen = await openCache(() => {
    throw new Error("Offline: supplier must not be called before expiry");
  }).check({ belt: ORIGINAL_NAME, version: ORIGINAL_VERSION });
  assert.equal(freshReopen.refreshed, false);
  assert.equal(freshReopen.source, "cache");
  assert.equal(freshReopen.refreshError, null);
  assert.equal(freshReopen.saved?.checkedAt, T_INITIAL);
  assert.equal(freshReopen.noticeCheck.stale, false);
  assert.equal(freshReopen.noticeCheck.lastChecked, T_INITIAL);

  const freshScope = reviewWithdrawalVersionScope({
    entries: entries.all,
    saved: freshReopen.saved,
    now: clock.now(),
    maxAgeMs: MAX_AGE_MS,
  });
  assert.deepEqual(summarizeRows(freshScope.rows, orderedIds), [
    [
      ORIGINAL_NAME,
      ORIGINAL_VERSION,
      "saved",
      "warn",
      false,
      T_INITIAL,
      "version",
    ],
    [ORIGINAL_NAME, LATER_VERSION, "imported", "clear", false, T_INITIAL, null],
    [FORK_NAME, FORK_VERSION, "saved", "clear", false, T_INITIAL, null],
  ]);

  const freshInput = {
    entries: entries.all,
    saved: freshReopen.saved,
    now: clock.now(),
    maxAgeMs: MAX_AGE_MS,
  };
  const freshOverview = libraryNoticeOverview(freshInput);
  const freshHtml = renderNodes(freshOverview.body);
  assert.equal(freshOverview.snapshotStatus, "current");
  assert.equal(freshOverview.lastChecked, T_INITIAL);
  assert.equal(freshOverview.evaluatedAt, T_BEFORE_EXPIRY);
  assert.deepEqual(freshOverview.counts, {
    total: 3,
    warn: 1,
    unknown: 0,
    clear: 2,
  });
  assert.match(freshHtml, /Applies to version 1\.2\.0/);
  assert.doesNotMatch(freshHtml, /name="action" value="load-items"/);
  assert.doesNotMatch(freshHtml, /name="confirmed"/);

  // Only the warned original opens a review screen; clear later version and fork do not.
  assert.equal(
    readLibraryNoticeOverviewAction(
      { action: ["open-notice-review"], entry: [entries.original.id] },
      freshInput,
    ).stage,
    "notice-review",
  );
  assert.equal(
    readLibraryNoticeOverviewAction(
      { action: ["open-notice-review"], entry: [entries.later.id] },
      freshInput,
    ).stage,
    "overview",
  );
  assert.equal(
    readLibraryNoticeOverviewAction(
      { action: ["open-notice-review"], entry: [entries.fork.id] },
      freshInput,
    ).stage,
    "overview",
  );

  // Reopen offline after expiry: retain last actual check date and do not manufacture clear results.
  const rawBeforeExpiry = await readFile(cachePath, "utf8");
  clock.set(T_AFTER_EXPIRY);
  const staleReopen = await openCache(() => {
    throw new Error("Offline: catalog unavailable");
  }).check({ belt: ORIGINAL_NAME, version: LATER_VERSION });
  assert.equal(staleReopen.refreshed, false);
  assert.equal(staleReopen.source, "cache");
  assert.equal(staleReopen.refreshError, "Offline: catalog unavailable");
  assert.equal(staleReopen.saved?.checkedAt, T_INITIAL);
  assert.equal(staleReopen.noticeCheck.status, "unknown");
  assert.equal(staleReopen.noticeCheck.stale, true);
  assert.equal(staleReopen.noticeCheck.lastChecked, T_INITIAL);
  assert.equal(await readFile(cachePath, "utf8"), rawBeforeExpiry);

  const staleScope = reviewWithdrawalVersionScope({
    entries: entries.all,
    saved: staleReopen.saved,
    now: clock.now(),
    maxAgeMs: MAX_AGE_MS,
  });
  assert.deepEqual(summarizeRows(staleScope.rows, orderedIds), [
    [
      ORIGINAL_NAME,
      ORIGINAL_VERSION,
      "saved",
      "warn",
      true,
      T_INITIAL,
      "version",
    ],
    [
      ORIGINAL_NAME,
      LATER_VERSION,
      "imported",
      "unknown",
      true,
      T_INITIAL,
      null,
    ],
    [FORK_NAME, FORK_VERSION, "saved", "unknown", true, T_INITIAL, null],
  ]);

  const staleInput = {
    entries: entries.all,
    saved: staleReopen.saved,
    now: clock.now(),
    maxAgeMs: MAX_AGE_MS,
  };
  const staleOverview = libraryNoticeOverview(staleInput);
  const staleHtml = renderNodes(staleOverview.body);
  assert.equal(staleOverview.snapshotStatus, "stale");
  assert.equal(staleOverview.stale, true);
  assert.equal(staleOverview.lastChecked, T_INITIAL);
  assert.equal(staleOverview.evaluatedAt, T_AFTER_EXPIRY);
  assert.deepEqual(staleOverview.counts, {
    total: 3,
    warn: 1,
    unknown: 2,
    clear: 0,
  });
  assert.match(
    staleHtml,
    /Last checked: 2026-12-20T10:00:00\.000Z \(saved snapshot is out of date\)/,
  );
  assert.match(staleHtml, /Checked as of: 2026-12-23T10:00:00\.000Z/);
  assert.match(staleHtml, /Warning: withdrawn \(saved list is stale\)/);
  assert.match(staleHtml, /Unknown \(not clear: saved list is stale\)/);
  assert.doesNotMatch(staleHtml, /— Clear/);
  assert.doesNotMatch(staleHtml, /name="action" value="load-items"/);
  assert.doesNotMatch(staleHtml, /name="confirmed"/);

  // Unknown entries must not be turned into a clear result or open review.
  for (const unknownId of [entries.later.id, entries.fork.id]) {
    assert.equal(
      readLibraryNoticeOverviewAction(
        { action: ["open-notice-review"], entry: [unknownId] },
        staleInput,
      ).stage,
      "overview",
    );
  }
});

test("refreshing from an in-memory name-wide notice widens version coverage without altering the fork or removing person decisions", async (t) => {
  const clock = makeClock(T_INITIAL);
  const { openCache, readEntries } = await setupWorkspace(t, clock);
  const entries = await readEntries();
  const orderedIds = [entries.original.id, entries.later.id, entries.fork.id];

  // Seed with a version-specific notice.
  await openCache(() => makeNoticeList([VERSION_NOTICE], T_INITIAL)).check({
    belt: ORIGINAL_NAME,
    version: ORIGINAL_VERSION,
  });

  // Expire and refresh from an in-memory list with a name-wide notice.
  clock.set(T_REFRESHED);
  const refreshed = await openCache(() =>
    makeNoticeList([NAME_WIDE_NOTICE], T_REFRESHED),
  ).check({ belt: ORIGINAL_NAME, version: LATER_VERSION });
  assert.equal(refreshed.refreshed, true);
  assert.equal(refreshed.source, "supplier");
  assert.equal(refreshed.refreshError, null);
  assert.equal(refreshed.saved?.checkedAt, T_REFRESHED);
  assert.equal(refreshed.noticeCheck.status, "warn");
  assert.equal(refreshed.noticeCheck.stale, false);
  assert.deepEqual(refreshed.noticeCheck.notice, NAME_WIDE_NOTICE);

  const scope = reviewWithdrawalVersionScope({
    entries: entries.all,
    saved: refreshed.saved,
    now: clock.now(),
    maxAgeMs: MAX_AGE_MS,
  });
  assert.deepEqual(summarizeRows(scope.rows, orderedIds), [
    [
      ORIGINAL_NAME,
      ORIGINAL_VERSION,
      "saved",
      "warn",
      false,
      T_REFRESHED,
      "whole-belt",
    ],
    [
      ORIGINAL_NAME,
      LATER_VERSION,
      "imported",
      "warn",
      false,
      T_REFRESHED,
      "whole-belt",
    ],
    [FORK_NAME, FORK_VERSION, "saved", "clear", false, T_REFRESHED, null],
  ]);

  const overviewInput = {
    entries: entries.all,
    saved: refreshed.saved,
    now: clock.now(),
    maxAgeMs: MAX_AGE_MS,
  };
  const overview = libraryNoticeOverview(overviewInput);
  const overviewHtml = renderNodes(overview.body);
  assert.equal(overview.snapshotStatus, "current");
  assert.equal(overview.lastChecked, T_REFRESHED);
  assert.deepEqual(overview.counts, {
    total: 3,
    warn: 2,
    unknown: 0,
    clear: 1,
  });
  assert.match(overviewHtml, /Applies to all versions/);
  assert.ok(!overviewHtml.includes(VERSION_NOTICE.reason));
  assert.ok(overviewHtml.includes(NAME_WIDE_NOTICE.reason));
  assert.match(overviewHtml, /field-belt-fork \(1\.0\.0\).*Saved.*Clear/);
  assert.doesNotMatch(overviewHtml, /name="action" value="load-items"/);
  assert.doesNotMatch(overviewHtml, /name="confirmed"/);

  const originalRow = overview.rows.find(
    (row) => row.id === entries.original.id,
  );
  const laterRow = overview.rows.find((row) => row.id === entries.later.id);
  assert.ok(originalRow && laterRow);

  // Direct review/cancel/load actions against the overview are refused.
  for (const action of ["review-notice", "cancel-notice", "load-items"]) {
    assert.equal(
      readLibraryNoticeOverviewAction(
        { action: [action], request: [originalRow.reviewInput.belt.requestId] },
        overviewInput,
      ).stage,
      "overview",
    );
  }

  // Reviewing the original only advances the original and never approves loading.
  const originalReviewed = readWithdrawalReviewAction(
    {
      action: ["review-notice"],
      request: [originalRow.reviewInput.belt.requestId],
    },
    originalRow.reviewInput,
  );
  assert.equal(originalReviewed.stage, "belt");
  const originalReviewedHtml = renderNodes(originalReviewed.body);
  assert.match(
    originalReviewedHtml,
    /Reviewing this notice does not approve loading/,
  );
  assert.doesNotMatch(originalReviewedHtml, /name="confirmed"/);

  // Replaying the original's request id against the later version is refused.
  for (const action of ["review-notice", "cancel-notice"]) {
    const replay = readWithdrawalReviewAction(
      {
        action: [action],
        request: [originalRow.reviewInput.belt.requestId],
      },
      laterRow.reviewInput,
    );
    assert.equal(replay.stage, "notice-review");
  }

  // Cancelling the original leaves the later version waiting on the person.
  assert.equal(
    readWithdrawalReviewAction(
      {
        action: ["cancel-notice"],
        request: [originalRow.reviewInput.belt.requestId],
      },
      originalRow.reviewInput,
    ).stage,
    "cancelled",
  );
  assert.equal(
    withdrawalReviewScreen(laterRow.reviewInput).stage,
    "notice-review",
  );

  // Only the later version's own request id advances its review gate.
  assert.equal(
    readWithdrawalReviewAction(
      {
        action: ["review-notice"],
        request: [laterRow.reviewInput.belt.requestId],
      },
      laterRow.reviewInput,
    ).stage,
    "belt",
  );
});

test("rejected refresh after expiry preserves the previous check date and refuses to invent a clear result", async (t) => {
  const clock = makeClock(T_INITIAL);
  const { cachePath, openCache, readEntries } = await setupWorkspace(t, clock);
  const entries = await readEntries();

  await openCache(() => makeNoticeList([VERSION_NOTICE], T_INITIAL)).check({
    belt: ORIGINAL_NAME,
    version: ORIGINAL_VERSION,
  });
  const savedBytes = await readFile(cachePath, "utf8");

  clock.set(T_AFTER_EXPIRY);
  const olderEdition = await openCache(() =>
    makeNoticeList([], "2026-12-18T00:00:00.000Z"),
  ).check({ belt: FORK_NAME, version: FORK_VERSION });
  assert.equal(olderEdition.refreshed, false);
  assert.equal(olderEdition.source, "cache");
  assert.equal(
    olderEdition.refreshError,
    "Notice list refresh returned an older publication.",
  );
  assert.equal(olderEdition.saved?.checkedAt, T_INITIAL);
  assert.equal(olderEdition.noticeCheck.status, "unknown");
  assert.equal(olderEdition.noticeCheck.stale, true);
  assert.equal(olderEdition.noticeCheck.lastChecked, T_INITIAL);
  assert.equal(await readFile(cachePath, "utf8"), savedBytes);

  const malformed = await openCache(() => ({ format_version: 99 })).check({
    belt: ORIGINAL_NAME,
    version: LATER_VERSION,
  });
  assert.equal(malformed.refreshed, false);
  assert.equal(malformed.source, "cache");
  assert.ok(malformed.refreshError);
  assert.equal(malformed.saved?.checkedAt, T_INITIAL);
  assert.equal(malformed.noticeCheck.status, "unknown");
  assert.equal(malformed.noticeCheck.stale, true);
  assert.equal(malformed.noticeCheck.lastChecked, T_INITIAL);
  assert.equal(await readFile(cachePath, "utf8"), savedBytes);

  const overview = libraryNoticeOverview({
    entries: entries.all,
    saved: malformed.saved,
    now: clock.now(),
    maxAgeMs: MAX_AGE_MS,
  });
  assert.equal(overview.snapshotStatus, "stale");
  assert.equal(overview.lastChecked, T_INITIAL);
  assert.deepEqual(overview.counts, {
    total: 3,
    warn: 1,
    unknown: 2,
    clear: 0,
  });
});

test("missing notice cache reports all three copies unknown without writing a file", async (t) => {
  const clock = makeClock(T_INITIAL);
  const { cachePath, openCache, readEntries } = await setupWorkspace(t, clock);
  const entries = await readEntries();

  const missing = await openCache(() => {
    throw new Error("Offline: no cached list");
  }).check({ belt: FORK_NAME, version: FORK_VERSION });
  assert.equal(missing.refreshed, false);
  assert.equal(missing.source, "none");
  assert.equal(missing.saved, null);
  assert.equal(missing.noticeCheck.status, "unknown");
  assert.equal(missing.noticeCheck.stale, true);
  assert.equal(missing.noticeCheck.lastChecked, null);
  await assert.rejects(readFile(cachePath, "utf8"));

  const overview = libraryNoticeOverview({
    entries: entries.all,
    saved: missing.saved,
    now: clock.now(),
    maxAgeMs: MAX_AGE_MS,
  });
  assert.equal(overview.snapshotStatus, "missing");
  assert.equal(overview.lastChecked, null);
  assert.deepEqual(overview.counts, {
    total: 3,
    warn: 0,
    unknown: 3,
    clear: 0,
  });
});
