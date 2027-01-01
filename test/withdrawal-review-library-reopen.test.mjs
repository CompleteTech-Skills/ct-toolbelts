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

const DAY = 24 * 60 * 60 * 1000;
const MAX_AGE = DAY;
const NAME = "review-reopen-belt";
const WITHDRAWN_VERSION = "1.2.0";
const OTHER_VERSION = "1.3.0";
const CHECKED_AT = "2026-12-20T08:00:00.000Z";
const AFTER_EXPIRY = "2026-12-21T08:00:00.001Z";
const REASON = "Synthetic issue affecting version 1.2.0 only.";

function beltText(version) {
  return JSON.stringify({
    format_version: 1,
    name: NAME,
    version,
    description: "Synthetic belt for an offline review test.",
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

function fixtureNotices(generatedAt) {
  return {
    format_version: 1,
    generated_at: generatedAt,
    notices: [
      {
        belt: NAME,
        version: WITHDRAWN_VERSION,
        state: "withdrawn",
        reason: REASON,
        at: CHECKED_AT,
      },
    ],
  };
}

test("withdrawal review follows reopened saved and imported library copies", async (t) => {
  let now = new Date(CHECKED_AT);
  const root = await realpath(
    await mkdtemp(join(await realpath(tmpdir()), "withdrawal-review-reopen-")),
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

  const firstHandle = openLibrary();
  const saved = await firstHandle.put(beltText(WITHDRAWN_VERSION), "saved");
  const imported = await firstHandle.put(beltText(OTHER_VERSION), "imported");
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");
  if (saved.status !== "stored" || imported.status !== "stored") return;

  const cacheSeed = await openCache(() => fixtureNotices(CHECKED_AT)).check({
    belt: NAME,
    version: WITHDRAWN_VERSION,
  });
  assert.equal(cacheSeed.noticeCheck.status, "warn");
  assert.equal(cacheSeed.saved?.checkedAt, CHECKED_AT);

  const secondHandle = openLibrary();
  const beforeReplace = await secondHandle.get(imported.entry.id);
  assert.ok(beforeReplace);
  const replaced = await secondHandle.replaceIfUnchanged(
    imported.entry.id,
    beforeReplace.text,
    beltText(WITHDRAWN_VERSION),
    "imported",
  );
  assert.equal(replaced.status, "stored");

  const reopened = openLibrary();
  const listing = await reopened.list();
  assert.deepEqual(listing.unreadable, []);
  assert.equal(listing.entries.length, 2);
  const entries = listing.entries.map(pageEntry);
  const textById = new Map(
    await Promise.all(
      listing.entries.map(async (entry) => [
        entry.id,
        (await reopened.get(entry.id))?.text,
      ]),
    ),
  );
  assert.deepEqual(
    entries.map(({ id, source, beltName, version }) => ({
      id,
      source,
      beltName,
      version,
    })),
    [
      {
        id: saved.entry.id,
        source: "saved",
        beltName: NAME,
        version: WITHDRAWN_VERSION,
      },
      {
        id: imported.entry.id,
        source: "imported",
        beltName: NAME,
        version: WITHDRAWN_VERSION,
      },
    ],
  );

  const reviewed = await withdrawalReviewPage(
    {
      entries,
      cache: openCache(() => {
        throw new Error("fresh fixture cache should be reused");
      }),
      now,
      maxAgeMs: MAX_AGE,
    },
    { action: ["open-notice-review"], entry: [imported.entry.id] },
  );
  assert.equal(reviewed.stage, "notice-review");
  assert.equal(reviewed.entryId, imported.entry.id);
  assert.match(renderNodes(reviewed.body), new RegExp(REASON));

  now = new Date(AFTER_EXPIRY);
  const offlineReview = await withdrawalReviewPage(
    {
      entries: (await openLibrary().list()).entries.map(pageEntry),
      cache: openCache(() => {
        throw new Error("offline fixture cache");
      }),
      now,
      maxAgeMs: MAX_AGE,
    },
    { action: ["open-notice-review"], entry: [saved.entry.id] },
  );
  assert.equal(offlineReview.stage, "notice-review");
  const offlineHtml = renderNodes(offlineReview.body);
  assert.match(offlineHtml, new RegExp(REASON));
  assert.match(
    offlineHtml,
    /Last checked: 2026-12-20T08:00:00\.000Z \(saved result is stale\)/,
  );

  const afterReview = await openLibrary().list();
  assert.equal(afterReview.entries.length, 2);
  const savedAfter = await openLibrary().get(saved.entry.id);
  const importedAfter = await openLibrary().get(imported.entry.id);
  assert.ok(savedAfter);
  assert.ok(importedAfter);
  assert.equal(
    readBelt(savedAfter.text, "local").belt.version,
    WITHDRAWN_VERSION,
  );
  assert.equal(
    readBelt(importedAfter.text, "portable").belt.version,
    WITHDRAWN_VERSION,
  );
  assert.equal(savedAfter.origin, "saved");
  assert.equal(importedAfter.origin, "imported");
  assert.equal(savedAfter.text, textById.get(saved.entry.id));
  assert.equal(importedAfter.text, textById.get(imported.entry.id));
});
