import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { readBeltNotices } from "../packages/core/src/belt-notices.ts";
import {
  libraryNoticeOverview,
  readLibraryNoticeOverviewAction,
} from "../packages/picker/src/library-notice-overview.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";

const CHECKED_AT = "2026-12-29T10:00:00.000Z";
const NOW = new Date("2026-12-30T12:00:00.000Z");
const MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;
const warning = describeScore(
  { display: "10", level: "good" },
  { estimate: false, personPresent: true },
);

function beltText(version) {
  return JSON.stringify({
    format_version: 1,
    name: "same-name",
    version,
    description: "Synthetic belt for withdrawal replacement tests.",
    items: [
      {
        kind: "tool",
        server: "synthetic-tools",
        url: "https://example.invalid/tools",
        tools: [
          {
            name: "synthetic_tool",
            fingerprint: `sha256:${"a".repeat(64)}`,
          },
        ],
      },
    ],
  });
}

function readForLibrary(text, origin) {
  return readBelt(text, origin === "imported" ? "portable" : "local");
}

function entryView(entry) {
  return {
    id: `request-${entry.id}`,
    name: `${entry.name} ${entry.version}`,
    description: "Synthetic belt details.",
    warning,
    items: [],
  };
}

function overviewEntries(entries) {
  return entries.map((entry) => ({
    id: entry.id,
    source: entry.origin,
    beltName: entry.name,
    version: entry.version,
    belt: entryView(entry),
  }));
}

function makeOverview(entries, notices) {
  return libraryNoticeOverview({
    entries: overviewEntries(entries),
    saved: { list: notices, checkedAt: CHECKED_AT },
    now: NOW,
    maxAgeMs: MAX_AGE_MS,
  });
}

function withdrawal(version) {
  return {
    belt: "same-name",
    version,
    state: "withdrawn",
    reason: "Synthetic withdrawal for this test.",
    at: "2026-12-28T08:00:00.000Z",
  };
}

test("withdrawal warnings follow replaced library versions and keep cached review dates", async (t) => {
  const base = await realpath(tmpdir());
  const root = await realpath(
    await mkdtemp(join(base, "belt-withdrawal-replace-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const openLibrary = () =>
    openBeltLibrary({
      root,
      read: readForLibrary,
      now: () => new Date("2026-12-30T11:00:00.000Z"),
    });
  const writer = openLibrary();
  const saved = await writer.put(beltText("2.0.0"), "saved");
  const imported = await writer.put(beltText("1.0.0"), "imported");
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");

  const versionNotice = readBeltNotices({
    format_version: 1,
    generated_at: CHECKED_AT,
    notices: [withdrawal("2.0.0")],
  });
  const before = makeOverview([saved.entry, imported.entry], versionNotice);
  assert.equal(before.lastChecked, CHECKED_AT);
  assert.deepEqual(
    before.rows
      .map(({ id, source, version, noticeCheck }) => [
        id,
        source,
        version,
        noticeCheck.status,
      ])
      .sort((left, right) => left[1].localeCompare(right[1])),
    [
      [imported.entry.id, "imported", "1.0.0", "clear"],
      [saved.entry.id, "saved", "2.0.0", "warn"],
    ],
  );

  const replacement = await writer.replaceIfUnchanged(
    imported.entry.id,
    imported.entry.text,
    beltText("2.0.0"),
    "imported",
  );
  assert.equal(replacement.status, "stored");
  assert.equal(replacement.entry.id, imported.entry.id);
  assert.equal(replacement.entry.origin, "imported");

  const reopenedEntries = (await openLibrary().list()).entries;
  assert.equal(reopenedEntries.length, 2);
  const afterVersionReplacement = makeOverview(reopenedEntries, versionNotice);
  assert.equal(afterVersionReplacement.lastChecked, CHECKED_AT);
  assert.deepEqual(
    afterVersionReplacement.rows
      .map(({ id, source, version, noticeCheck }) => [
        id,
        source,
        version,
        noticeCheck.status,
      ])
      .sort((left, right) => left[1].localeCompare(right[1])),
    [
      [imported.entry.id, "imported", "2.0.0", "warn"],
      [saved.entry.id, "saved", "2.0.0", "warn"],
    ],
  );

  const nameWideNotice = readBeltNotices({
    format_version: 1,
    generated_at: CHECKED_AT,
    notices: [withdrawal(null)],
  });
  const wideOverview = makeOverview(reopenedEntries, nameWideNotice);
  assert.equal(wideOverview.lastChecked, CHECKED_AT);
  for (const row of wideOverview.rows) {
    assert.equal(row.noticeCheck.status, "warn");
    const review = readLibraryNoticeOverviewAction(
      {
        action: ["open-notice-review"],
        entry: [row.id],
      },
      {
        entries: overviewEntries(reopenedEntries),
        saved: { list: nameWideNotice, checkedAt: CHECKED_AT },
        now: NOW,
        maxAgeMs: MAX_AGE_MS,
      },
    );
    assert.equal(review.stage, "notice-review");
    assert.equal(review.entryId, row.id);
    assert.match(
      renderNodes(review.body),
      new RegExp(`same-name \\(${row.version}\\) is withdrawn`),
    );
    assert.match(
      renderNodes(review.body),
      new RegExp(`Last checked: ${CHECKED_AT.replace(/\\./g, "\\\\.")}`),
    );
  }
});
