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
import { createNoticeCacheReopen } from "../packages/core/src/notice-cache-reopen.ts";
import { nodeSettingsFiles } from "../packages/core/src/settings-file.ts";
import {
  libraryNoticeOverview,
  readLibraryNoticeOverviewAction,
} from "../packages/picker/src/library-notice-overview.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";

const belt = "synthetic-builds";
const bare = "2.4.0-rc.1";
const first = "2.4.0-rc.1+build.7";
const second = "2.4.0-rc.1+build.70";
const checked = "2026-12-20T10:00:00.000Z";
const offline = "2026-12-22T11:00:00.000Z";
const refreshed = "2026-12-23T12:00:00.000Z";
const maxAgeMs = 24 * 60 * 60 * 1000;

function withdrawal(version, reason, at = "2026-12-18T08:00:00.000Z") {
  return { belt, version, reason, at, state: "withdrawn" };
}

function list(notices, generated_at = "2026-12-19T09:00:00.000Z") {
  return readBeltNotices({ format_version: 1, generated_at, notices });
}

function copy(id, source, version) {
  return {
    id,
    source,
    version,
    beltName: belt,
    belt: {
      requestId: id,
      name: belt,
      items: [],
      warning: describeScore(
        { display: "10", level: "good" },
        { estimate: false, personPresent: true },
      ),
    },
  };
}

function assertCopies(entries, saved, now, expected, stale = false) {
  const input = { entries, saved, now: new Date(now), maxAgeMs };
  const overview = libraryNoticeOverview(input);
  const html = renderNodes(overview.body);
  assert.equal(overview.snapshotStatus, stale ? "stale" : "current");
  assert.ok(html.includes(`Last checked: ${saved.checkedAt}`));
  const rows = html.match(/<li>.*?<\/li>/gs) ?? [];
  assert.equal(rows.length, entries.length);

  for (const [index, { id, source, version }] of entries.entries()) {
    const notice = expected[source];
    const check = checkBeltNotice({
      belt,
      version,
      saved,
      now: input.now,
      maxAgeMs,
    });
    assert.equal(
      check.status,
      notice ? "warn" : stale ? "unknown" : "clear",
      version,
    );
    assert.equal(check.stale, stale);
    assert.equal(check.lastChecked, saved.checkedAt);
    assert.equal(check.needsPerson, notice !== null);
    assert.deepEqual(check.notice, notice);
    const row = overview.rows[index];
    assert.deepEqual([row.id, row.source, row.version], [id, source, version]);
    assert.deepEqual(row.noticeCheck, check);

    const label = `${belt} (${version})`;
    const origin = source === "saved" ? "Saved" : "Imported";
    const rendered = rows[index];
    assert.ok(rendered.includes(label));
    assert.ok(rendered.includes(`— ${origin} — `));
    assert.equal(rendered.includes("saved list is stale"), stale);
    for (const other of saved.list.notices) {
      if (other.reason !== notice?.reason) {
        assert.ok(!rendered.includes(other.reason));
      }
    }
    const screen = readLibraryNoticeOverviewAction(
      { action: ["open-notice-review"], entry: [id] },
      input,
    );
    if (!notice) {
      assert.equal(screen.stage, "overview");
      assert.match(rendered, stale ? /— Unknown/ : /— Clear/);
      assert.doesNotMatch(rendered, /Review warning|Applies to/);
      continue;
    }

    const scope =
      notice.version === null ? "all versions" : `version ${version}`;
    assert.match(rendered, /Warning: withdrawn/);
    assert.ok(rendered.includes(`${notice.reason} (Applies to ${scope})`));
    assert.equal(screen.stage, "notice-review");
    assert.equal(screen.entryId, id);
    const review = renderNodes(screen.body);
    assert.ok(review.includes(`${label} is withdrawn`));
    assert.ok(review.includes(`Reason: ${notice.reason}`));
    assert.ok(review.includes(`Notice issued: ${notice.at}`));
    assert.ok(review.includes(`Last checked: ${saved.checkedAt}`));
    assert.equal(review.includes("saved result is stale"), stale);
    assert.doesNotMatch(review, /review-notice|cancel-notice/);
  }
  return html;
}

const firstNotice = withdrawal(first, "Missing release file.");
const secondNotice = withdrawal(second, "Unexpected release file.");
const wide = withdrawal(null, "All packages need review.");
const other = withdrawal("2.4.0-rc.10+build.7", "Later candidate only.");
const untagged = withdrawal(bare, "Candidate without build metadata.");

for (const [title, notices, saved, imported] of [
  ["exact build suffix", [firstNotice], firstNotice, null],
  [
    "separate reasons for both builds",
    [secondNotice, firstNotice],
    firstNotice,
    secondNotice,
  ],
  ["belt-wide withdrawal", [wide], wide, wide],
  ["different prerelease with the same build", [other], null, null],
  ["version without metadata", [untagged], null, null],
  ["empty list", [], null, null],
]) {
  test(`saved and imported copies with equal SemVer precedence — ${title}`, () => {
    const entries = [
      copy("local", "saved", first),
      copy("incoming", "imported", second),
    ];
    assertCopies(
      entries,
      { list: list(notices), checkedAt: checked },
      checked,
      { saved, imported },
    );
  });
}

function beltText(version) {
  return JSON.stringify({
    format_version: 1,
    name: belt,
    version,
    items: [
      {
        kind: "skill",
        name: "sample",
        repo: "github.com/example-org/example-skills",
        path: "skills/sample",
        commit: "a".repeat(40),
      },
    ],
  });
}

test("offline reopen keeps the dated warning until refresh moves it to the other build", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "withdrawal-builds-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  let time = checked;
  const now = () => new Date(time);
  const library = () =>
    openBeltLibrary({
      root: join(root, "library"),
      now,
      read: (text, origin) =>
        readBelt(text, origin === "imported" ? "portable" : "local"),
    });
  const cache = (supplier) =>
    createNoticeCacheReopen({
      path: join(root, "notices.json"),
      files: nodeSettingsFiles(),
      now,
      maxAgeMs,
      supplier,
    });
  const writer = library();
  const local = await writer.put(beltText(first), "saved");
  const incoming = await writer.put(beltText(second), "imported");
  assert.equal(local.status, "stored");
  assert.equal(incoming.status, "stored");

  async function reopen(importedVersion) {
    const { entries, unreadable } = await library().list();
    assert.deepEqual(unreadable, []);
    assert.equal(entries.length, 2);
    assert.equal(entries.find((e) => e.id === local.entry.id)?.version, first);
    assert.equal(
      entries.find((e) => e.id === incoming.entry.id)?.version,
      importedVersion,
    );
    return entries.map((e) => copy(e.id, e.origin, e.version));
  }

  const initial = await cache(() => list([firstNotice])).check({
    belt,
    version: first,
  });
  assert.equal(initial.refreshed, true);
  assert.equal(initial.saved.checkedAt, checked);
  const initialMatches = { saved: firstNotice, imported: null };
  assertCopies(await reopen(second), initial.saved, time, initialMatches);

  time = offline;
  const failed = await cache(() => {
    throw new Error("Offline");
  }).check({ belt, version: second });
  assert.equal(failed.source, "cache");
  assert.equal(failed.refreshed, false);
  assert.equal(failed.refreshError, "Offline");
  assert.equal(failed.noticeCheck.status, "unknown");
  assert.deepEqual(failed.saved, initial.saved);
  assertCopies(await reopen(second), failed.saved, time, initialMatches, true);

  time = refreshed;
  const next = withdrawal(
    second,
    "Incorrect package contents.",
    "2026-12-21T08:00:00.000Z",
  );
  const updated = await cache(() =>
    list([next], "2026-12-22T09:00:00.000Z"),
  ).check({ belt, version: second });
  assert.equal(updated.refreshed, true);
  assert.equal(updated.saved.checkedAt, refreshed);
  assert.deepEqual(updated.noticeCheck.notice, next);
  const html = assertCopies(await reopen(second), updated.saved, time, {
    saved: null,
    imported: next,
  });
  assert.ok(!html.includes(firstNotice.reason));
  assert.ok(!html.includes(checked));

  time = "2026-12-23T13:00:00.000Z";
  const replacement = await library().replaceIfUnchanged(
    incoming.entry.id,
    incoming.entry.text,
    beltText(bare),
    "imported",
  );
  assert.equal(replacement.status, "stored");
  const entries = await reopen(bare);
  const reused = await cache(() =>
    assert.fail("Fresh list should be reused"),
  ).check({ belt, version: bare });
  assert.equal(reused.source, "cache");
  assert.equal(reused.refreshError, null);
  assert.equal(reused.noticeCheck.status, "clear");
  assert.deepEqual(reused.saved, updated.saved);
  assertCopies(entries, reused.saved, time, { saved: null, imported: null });
  time = "2026-12-25T10:00:00.000Z";
  const latest = await cache(() =>
    list([untagged], "2026-12-24T09:00:00.000Z"),
  ).check({ belt, version: bare });
  assert.equal(latest.refreshed, true);
  assert.equal(latest.saved.checkedAt, time);
  assertCopies(entries, latest.saved, time, {
    saved: null,
    imported: untagged,
  });
});
