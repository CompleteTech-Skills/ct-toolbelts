import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBeltNotices } from "../packages/core/src/belt-notices.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { offerBeltUpdate } from "../packages/core/src/belt-update-offer.ts";
import { createNoticeCacheReopen } from "../packages/core/src/notice-cache-reopen.ts";
import { nodeSettingsFiles } from "../packages/core/src/settings-file.ts";
import {
  libraryNoticeOverview,
  readLibraryNoticeOverviewAction,
} from "../packages/picker/src/library-notice-overview.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import {
  UPDATE_BELT_ACTION,
  submitUpdateBelt,
  updateBeltView,
} from "../packages/picker/src/update-belt-screen.ts";
import { reviewWithdrawalVersionScope } from "../packages/picker/src/withdrawal-version-scope-review.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_AGE_MS = 2 * DAY_MS;

const ORIGINAL_NAME = "sample-belt";
const ORIGINAL_VERSION = "1.2.0";
const UPDATED_VERSION = "1.3.0";
const FORK_NAME = "sample-belt-fork";
const FORK_VERSION = "1.0.0";

const T_STORED = "2026-12-20T09:00:00.000Z";
const T_CHECKED = "2026-12-20T10:00:00.000Z";
const T_FRESH = "2026-12-21T10:00:00.000Z";
const T_STALE = "2026-12-23T10:00:00.000Z";
const ISSUED_VERSION = "2026-12-19T08:00:00.000Z";
const ISSUED_WIDE = "2026-12-20T09:30:00.000Z";

const VERSION_REASON = "Synthetic withdrawal affecting sample-belt 1.2.0 only.";
const WIDE_REASON =
  "Synthetic withdrawal affecting all versions of sample-belt.";

const BASE_ITEMS = [
  {
    kind: "skill",
    name: "local-check",
    repo: "github.com/example-org/example-skills",
    path: "skills/local-check",
    commit: "a".repeat(40),
  },
];

const ADDED_ITEMS = [
  {
    kind: "skill",
    name: "extra-check",
    repo: "github.com/example-org/example-skills",
    path: "skills/extra-check",
    commit: "b".repeat(40),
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
    description: "Synthetic belt for forked update withdrawal test.",
    license: "CC-BY-4.0",
    tasks: ["check a local fixture"],
    category: "testing-and-quality",
    items: BASE_ITEMS,
  });
}

function makeNoticeList(notices, generatedAt = T_CHECKED) {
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
  reason: VERSION_REASON,
  at: ISSUED_VERSION,
};

const NAME_WIDE_NOTICE = {
  belt: ORIGINAL_NAME,
  version: null,
  state: "withdrawn",
  reason: WIDE_REASON,
  at: ISSUED_WIDE,
};

function readForLibrary(text, origin) {
  return readBelt(text, origin === "imported" ? "portable" : "local");
}

function makeEntryView(entry) {
  return {
    id: entry.id,
    source: entry.origin,
    beltName: entry.name,
    version: entry.version,
    belt: {
      requestId: `req-${entry.id}`,
      name: `${entry.name} ${entry.version}`,
      description: "Synthetic local belt entry.",
      warning,
      items: [],
    },
  };
}

async function readAllEntries(libraryRoot, now) {
  const lib = openBeltLibrary({ root: libraryRoot, now, read: readForLibrary });
  const listing = await lib.list();
  assert.deepEqual(listing.unreadable, []);
  const entries = [];
  const textsById = new Map();
  for (const row of listing.entries) {
    const full = await lib.get(row.id);
    assert.ok(full, `missing stored entry ${row.id}`);
    entries.push(full);
    textsById.set(row.id, full.text);
  }
  entries.sort((left, right) => left.name.localeCompare(right.name));
  return { entries, textsById };
}

function summarize(rows) {
  return rows
    .map((row) => [
      row.beltName,
      row.version,
      row.source,
      row.noticeCheck.status,
      row.noticeCheck.stale,
      row.noticeCheck.lastChecked,
      row.scope ?? null,
      row.noticeCheck.notice?.reason ?? null,
    ])
    .sort((left, right) => left[0].localeCompare(right[0]));
}

function makeOffer(entry) {
  const parsed = readBelt(entry.text, "local");
  assert.equal(parsed.ok, true);
  const offer = offerBeltUpdate(entry, parsed.belt, ADDED_ITEMS);
  assert.ok(offer, "expected update offer for added item");
  assert.equal(offer.nextVersion, UPDATED_VERSION);
  assert.ok(offer.choices.includes("update"));
  assert.ok(offer.choices.includes("save-as-new"));
  return { belt: parsed.belt, offer };
}

test("withdrawal warnings follow forked and in-place belt updates across fresh, name-wide, and stale offline lists", async (t) => {
  const base = await realpath(tmpdir());
  const root = await realpath(
    await mkdtemp(join(base, "withdrawal-after-forked-update-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const updateLibRoot = join(root, "update-branch");
  const forkLibRoot = join(root, "fork-branch");
  const versionCachePath = join(root, "cache", "version-notices.json");
  const wideCachePath = join(root, "cache", "wide-notices.json");

  const clock = makeClock(T_STORED);
  const initialText = makeBeltText(ORIGINAL_NAME, ORIGINAL_VERSION);

  const openUpdateLib = () =>
    openBeltLibrary({
      root: updateLibRoot,
      now: clock.now,
      read: readForLibrary,
    });
  const openForkLib = () =>
    openBeltLibrary({
      root: forkLibRoot,
      now: clock.now,
      read: readForLibrary,
    });

  // 1. Start from identical stored copies in separate temporary libraries.
  const initialUpdate = await openUpdateLib().put(initialText, "saved");
  const initialFork = await openForkLib().put(initialText, "saved");
  assert.equal(initialUpdate.status, "stored");
  assert.equal(initialFork.status, "stored");
  assert.equal(initialUpdate.entry.id, initialFork.entry.id);
  assert.equal(initialUpdate.entry.name, ORIGINAL_NAME);
  assert.equal(initialUpdate.entry.version, ORIGINAL_VERSION);
  assert.equal(initialUpdate.entry.text, initialFork.entry.text);

  const versionList = makeNoticeList([VERSION_NOTICE], T_CHECKED);
  const wideList = makeNoticeList([NAME_WIDE_NOTICE], T_CHECKED);

  // Confirm both identical starting copies initially show the version-specific reason.
  clock.set(T_FRESH);
  const freshSnapshot = { list: versionList, checkedAt: T_CHECKED };
  for (const entry of [initialUpdate.entry, initialFork.entry]) {
    const startOverview = libraryNoticeOverview({
      entries: [makeEntryView(entry)],
      saved: freshSnapshot,
      now: clock.now(),
      maxAgeMs: MAX_AGE_MS,
    });
    assert.equal(startOverview.snapshotStatus, "current");
    assert.equal(startOverview.lastChecked, T_CHECKED);
    assert.deepEqual(startOverview.counts, {
      total: 1,
      warn: 1,
      unknown: 0,
      clear: 0,
    });
    assert.ok(renderNodes(startOverview.body).includes(VERSION_REASON));
  }

  // 2. Use the update screen to raise the original version in one branch
  //    and save a newly named belt in the other.
  const updateCtx = makeOffer(initialUpdate.entry);
  const forkCtx = makeOffer(initialFork.entry);

  const updateViewHtml = renderNodes(updateBeltView(updateCtx.offer).body);
  assert.match(updateViewHtml, /value="update"/);
  assert.match(updateViewHtml, /value="save-as-new"/);

  const updatedBranch = await submitUpdateBelt(
    updateCtx.offer,
    updateCtx.belt,
    { action: [UPDATE_BELT_ACTION], choice: ["update"] },
    openUpdateLib(),
  );
  assert.equal(updatedBranch.result.status, "updated");
  assert.equal(updatedBranch.result.entry.name, ORIGINAL_NAME);
  assert.equal(updatedBranch.result.entry.version, UPDATED_VERSION);
  assert.equal(updatedBranch.result.entry.id, initialUpdate.entry.id);

  const forkedBranch = await submitUpdateBelt(
    forkCtx.offer,
    forkCtx.belt,
    {
      action: [UPDATE_BELT_ACTION],
      choice: ["save-as-new"],
      name: [FORK_NAME],
    },
    openForkLib(),
  );
  assert.equal(forkedBranch.result.status, "saved");
  assert.equal(forkedBranch.result.entry.name, FORK_NAME);
  assert.equal(forkedBranch.result.entry.version, FORK_VERSION);
  assert.notEqual(forkedBranch.result.entry.id, initialFork.entry.id);

  // 3. Reopen each library and inspect the actual resulting names and versions.
  const updateState = await readAllEntries(updateLibRoot, clock.now);
  const forkState = await readAllEntries(forkLibRoot, clock.now);

  assert.deepEqual(
    updateState.entries.map(({ name, version, origin }) => [
      name,
      version,
      origin,
    ]),
    [[ORIGINAL_NAME, UPDATED_VERSION, "saved"]],
  );
  assert.deepEqual(
    forkState.entries.map(({ name, version, origin }) => [
      name,
      version,
      origin,
    ]),
    [
      [ORIGINAL_NAME, ORIGINAL_VERSION, "saved"],
      [FORK_NAME, FORK_VERSION, "saved"],
    ],
  );

  const updateViews = updateState.entries.map(makeEntryView);
  const forkViews = forkState.entries.map(makeEntryView);
  const forkOriginalView = forkViews.find((e) => e.beltName === ORIGINAL_NAME);
  const forkCopyView = forkViews.find((e) => e.beltName === FORK_NAME);
  assert.ok(forkOriginalView && forkCopyView);

  // 4. Apply the same version-specific notice list to both reopened libraries.
  const updateVersionScope = reviewWithdrawalVersionScope({
    entries: updateViews,
    saved: freshSnapshot,
    now: clock.now(),
    maxAgeMs: MAX_AGE_MS,
  });
  assert.deepEqual(summarize(updateVersionScope.rows), [
    [
      ORIGINAL_NAME,
      UPDATED_VERSION,
      "saved",
      "clear",
      false,
      T_CHECKED,
      null,
      null,
    ],
  ]);

  const forkVersionScope = reviewWithdrawalVersionScope({
    entries: forkViews,
    saved: freshSnapshot,
    now: clock.now(),
    maxAgeMs: MAX_AGE_MS,
  });
  assert.deepEqual(summarize(forkVersionScope.rows), [
    [
      ORIGINAL_NAME,
      ORIGINAL_VERSION,
      "saved",
      "warn",
      false,
      T_CHECKED,
      "version",
      VERSION_REASON,
    ],
    [FORK_NAME, FORK_VERSION, "saved", "clear", false, T_CHECKED, null, null],
  ]);

  const updateVersionOverview = libraryNoticeOverview({
    entries: updateViews,
    saved: freshSnapshot,
    now: clock.now(),
    maxAgeMs: MAX_AGE_MS,
  });
  const updateVersionHtml = renderNodes(updateVersionOverview.body);
  assert.equal(updateVersionOverview.snapshotStatus, "current");
  assert.equal(updateVersionOverview.lastChecked, T_CHECKED);
  assert.deepEqual(updateVersionOverview.counts, {
    total: 1,
    warn: 0,
    unknown: 0,
    clear: 1,
  });
  assert.ok(!updateVersionHtml.includes(VERSION_REASON));
  assert.doesNotMatch(updateVersionHtml, /name="action" value="load-items"/);
  assert.doesNotMatch(updateVersionHtml, /name="confirmed"/);

  const forkVersionInput = {
    entries: forkViews,
    saved: freshSnapshot,
    now: clock.now(),
    maxAgeMs: MAX_AGE_MS,
  };
  const forkVersionOverview = libraryNoticeOverview(forkVersionInput);
  const forkVersionHtml = renderNodes(forkVersionOverview.body);
  assert.equal(forkVersionOverview.snapshotStatus, "current");
  assert.equal(forkVersionOverview.lastChecked, T_CHECKED);
  assert.deepEqual(forkVersionOverview.counts, {
    total: 2,
    warn: 1,
    unknown: 0,
    clear: 1,
  });
  assert.ok(forkVersionHtml.includes(VERSION_REASON));
  assert.match(forkVersionHtml, /Applies to version 1\.2\.0/);
  assert.doesNotMatch(forkVersionHtml, /name="action" value="load-items"/);
  assert.doesNotMatch(forkVersionHtml, /name="confirmed"/);

  // Only the warned copy opens a review screen; clear copies do not.
  assert.equal(
    readLibraryNoticeOverviewAction(
      { action: ["open-notice-review"], entry: [forkOriginalView.id] },
      forkVersionInput,
    ).stage,
    "notice-review",
  );
  assert.equal(
    readLibraryNoticeOverviewAction(
      { action: ["open-notice-review"], entry: [forkCopyView.id] },
      forkVersionInput,
    ).stage,
    "overview",
  );
  assert.equal(
    readLibraryNoticeOverviewAction(
      { action: ["open-notice-review"], entry: [updateViews[0].id] },
      {
        entries: updateViews,
        saved: freshSnapshot,
        now: clock.now(),
        maxAgeMs: MAX_AGE_MS,
      },
    ).stage,
    "overview",
  );

  // 5. Repeat with a name-wide withdrawal list.
  const wideSnapshot = { list: wideList, checkedAt: T_CHECKED };
  const updateWideScope = reviewWithdrawalVersionScope({
    entries: updateViews,
    saved: wideSnapshot,
    now: clock.now(),
    maxAgeMs: MAX_AGE_MS,
  });
  assert.deepEqual(summarize(updateWideScope.rows), [
    [
      ORIGINAL_NAME,
      UPDATED_VERSION,
      "saved",
      "warn",
      false,
      T_CHECKED,
      "whole-belt",
      WIDE_REASON,
    ],
  ]);

  const forkWideScope = reviewWithdrawalVersionScope({
    entries: forkViews,
    saved: wideSnapshot,
    now: clock.now(),
    maxAgeMs: MAX_AGE_MS,
  });
  assert.deepEqual(summarize(forkWideScope.rows), [
    [
      ORIGINAL_NAME,
      ORIGINAL_VERSION,
      "saved",
      "warn",
      false,
      T_CHECKED,
      "whole-belt",
      WIDE_REASON,
    ],
    [FORK_NAME, FORK_VERSION, "saved", "clear", false, T_CHECKED, null, null],
  ]);

  const updateWideOverview = libraryNoticeOverview({
    entries: updateViews,
    saved: wideSnapshot,
    now: clock.now(),
    maxAgeMs: MAX_AGE_MS,
  });
  const updateWideHtml = renderNodes(updateWideOverview.body);
  assert.equal(updateWideOverview.lastChecked, T_CHECKED);
  assert.ok(updateWideHtml.includes(WIDE_REASON));
  assert.ok(!updateWideHtml.includes(VERSION_REASON));
  assert.match(updateWideHtml, /Applies to all versions/);

  const forkWideOverview = libraryNoticeOverview({
    entries: forkViews,
    saved: wideSnapshot,
    now: clock.now(),
    maxAgeMs: MAX_AGE_MS,
  });
  const forkWideHtml = renderNodes(forkWideOverview.body);
  assert.equal(forkWideOverview.lastChecked, T_CHECKED);
  assert.ok(forkWideHtml.includes(WIDE_REASON));
  assert.ok(!forkWideHtml.includes(VERSION_REASON));
  assert.match(forkWideHtml, /Applies to all versions/);
  assert.deepEqual(forkWideOverview.counts, {
    total: 2,
    warn: 1,
    unknown: 0,
    clear: 1,
  });

  // 6. Seed offline notice caches and repeat both lists after expiry (stale offline).
  clock.set(T_CHECKED);
  const openVersionCache = (supplier) =>
    createNoticeCacheReopen({
      path: versionCachePath,
      files: nodeSettingsFiles(),
      now: clock.now,
      maxAgeMs: MAX_AGE_MS,
      supplier,
    });
  const openWideCache = (supplier) =>
    createNoticeCacheReopen({
      path: wideCachePath,
      files: nodeSettingsFiles(),
      now: clock.now,
      maxAgeMs: MAX_AGE_MS,
      supplier,
    });

  await openVersionCache(() => versionList).check({
    belt: ORIGINAL_NAME,
    version: ORIGINAL_VERSION,
  });
  await openWideCache(() => wideList).check({
    belt: ORIGINAL_NAME,
    version: UPDATED_VERSION,
  });

  const versionCacheBytes = await readFile(versionCachePath, "utf8");
  const wideCacheBytes = await readFile(wideCachePath, "utf8");

  clock.set(T_STALE);

  const staleVersionCache = await openVersionCache(() => {
    throw new Error("Offline: version notice list unavailable");
  }).check({ belt: ORIGINAL_NAME, version: UPDATED_VERSION });
  assert.equal(staleVersionCache.refreshed, false);
  assert.equal(staleVersionCache.source, "cache");
  assert.equal(staleVersionCache.saved?.checkedAt, T_CHECKED);
  assert.equal(staleVersionCache.noticeCheck.stale, true);
  assert.equal(staleVersionCache.noticeCheck.lastChecked, T_CHECKED);
  assert.equal(staleVersionCache.noticeCheck.status, "unknown");
  assert.equal(await readFile(versionCachePath, "utf8"), versionCacheBytes);

  const staleUpdateVersion = libraryNoticeOverview({
    entries: updateViews,
    saved: staleVersionCache.saved,
    now: clock.now(),
    maxAgeMs: MAX_AGE_MS,
  });
  const staleUpdateVersionHtml = renderNodes(staleUpdateVersion.body);
  assert.equal(staleUpdateVersion.snapshotStatus, "stale");
  assert.equal(staleUpdateVersion.lastChecked, T_CHECKED);
  assert.deepEqual(staleUpdateVersion.counts, {
    total: 1,
    warn: 0,
    unknown: 1,
    clear: 0,
  });
  assert.match(staleUpdateVersionHtml, /2026-12-20T10:00:00\.000Z/);
  assert.match(staleUpdateVersionHtml, /out of date/);
  assert.ok(!staleUpdateVersionHtml.includes(VERSION_REASON));

  const staleForkVersion = libraryNoticeOverview({
    entries: forkViews,
    saved: staleVersionCache.saved,
    now: clock.now(),
    maxAgeMs: MAX_AGE_MS,
  });
  const staleForkVersionHtml = renderNodes(staleForkVersion.body);
  assert.equal(staleForkVersion.snapshotStatus, "stale");
  assert.equal(staleForkVersion.lastChecked, T_CHECKED);
  assert.deepEqual(staleForkVersion.counts, {
    total: 2,
    warn: 1,
    unknown: 1,
    clear: 0,
  });
  assert.ok(staleForkVersionHtml.includes(VERSION_REASON));
  assert.match(staleForkVersionHtml, /2026-12-20T10:00:00\.000Z/);
  assert.match(staleForkVersionHtml, /out of date/);

  const staleWideCache = await openWideCache(() => {
    throw new Error("Offline: name-wide notice list unavailable");
  }).check({ belt: FORK_NAME, version: FORK_VERSION });
  assert.equal(staleWideCache.refreshed, false);
  assert.equal(staleWideCache.source, "cache");
  assert.equal(staleWideCache.saved?.checkedAt, T_CHECKED);
  assert.equal(staleWideCache.noticeCheck.stale, true);
  assert.equal(staleWideCache.noticeCheck.lastChecked, T_CHECKED);
  assert.equal(staleWideCache.noticeCheck.status, "unknown");
  assert.equal(await readFile(wideCachePath, "utf8"), wideCacheBytes);

  const staleUpdateWide = libraryNoticeOverview({
    entries: updateViews,
    saved: staleWideCache.saved,
    now: clock.now(),
    maxAgeMs: MAX_AGE_MS,
  });
  const staleUpdateWideHtml = renderNodes(staleUpdateWide.body);
  assert.equal(staleUpdateWide.snapshotStatus, "stale");
  assert.equal(staleUpdateWide.lastChecked, T_CHECKED);
  assert.deepEqual(staleUpdateWide.counts, {
    total: 1,
    warn: 1,
    unknown: 0,
    clear: 0,
  });
  assert.ok(staleUpdateWideHtml.includes(WIDE_REASON));
  assert.match(staleUpdateWideHtml, /2026-12-20T10:00:00\.000Z/);
  assert.match(staleUpdateWideHtml, /out of date/);

  const staleForkWide = libraryNoticeOverview({
    entries: forkViews,
    saved: staleWideCache.saved,
    now: clock.now(),
    maxAgeMs: MAX_AGE_MS,
  });
  const staleForkWideHtml = renderNodes(staleForkWide.body);
  assert.equal(staleForkWide.snapshotStatus, "stale");
  assert.equal(staleForkWide.lastChecked, T_CHECKED);
  assert.deepEqual(staleForkWide.counts, {
    total: 2,
    warn: 1,
    unknown: 1,
    clear: 0,
  });
  assert.ok(staleForkWideHtml.includes(WIDE_REASON));
  assert.match(staleForkWideHtml, /2026-12-20T10:00:00\.000Z/);
  assert.match(staleForkWideHtml, /out of date/);

  // 7. Reopen both libraries and confirm no stored belt was removed or changed.
  const finalUpdateState = await readAllEntries(updateLibRoot, clock.now);
  const finalForkState = await readAllEntries(forkLibRoot, clock.now);

  assert.equal(finalUpdateState.entries.length, 1);
  assert.equal(finalForkState.entries.length, 2);
  assert.deepEqual(finalUpdateState.textsById, updateState.textsById);
  assert.deepEqual(finalForkState.textsById, forkState.textsById);
});
