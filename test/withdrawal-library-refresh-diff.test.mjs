import test from "node:test";
import assert from "node:assert/strict";
import { libraryNoticeOverview } from "../packages/picker/src/library-notice-overview.ts";
import { withdrawalLibraryRefreshDiff } from "../packages/picker/src/withdrawal-library-refresh-diff.ts";

const NOW = new Date("2026-12-30T12:00:00.000Z");
const MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;
const CHECKED_BEFORE = "2026-12-29T10:00:00.000Z";
const CHECKED_NOW = "2026-12-30T11:00:00.000Z";

function entry(id, source, beltName = "starter", version = "1.0.0") {
  return {
    id,
    source,
    beltName,
    version,
    belt: { requestId: `request-${id}`, name: `${beltName} ${version}` },
  };
}

function snapshot(notices, checkedAt) {
  return {
    list: {
      format_version: 1,
      generated_at: checkedAt,
      notices: notices.map((notice) => ({
        belt: "starter",
        version: null,
        state: "withdrawn",
        reason: "Synthetic global withdrawal reason.",
        at: "2026-12-28T08:00:00.000Z",
        ...notice,
      })),
    },
    checkedAt,
  };
}

function overview(entries, saved) {
  return libraryNoticeOverview({
    entries,
    saved,
    now: NOW,
    maxAgeMs: MAX_AGE_MS,
  });
}

test("compares each saved and imported copy by entry id and version", () => {
  const entries = [
    entry("saved-one", "saved", "starter", "1.0.0"),
    entry("imported-one", "imported", "starter", "1.0.0"),
    entry("saved-two", "saved", "starter", "2.0.0"),
  ];
  const previous = overview(
    entries,
    snapshot([{ version: null }], CHECKED_BEFORE),
  );
  const current = overview(
    entries,
    snapshot(
      [{ version: "1.0.0", reason: "Narrowed version-specific reason." }],
      CHECKED_NOW,
    ),
  );

  const diff = withdrawalLibraryRefreshDiff({
    previous,
    current,
    refresh: "succeeded",
  });
  assert.deepEqual(
    diff.newlyWarned.map((row) => row.id),
    [],
  );
  assert.deepEqual(
    diff.noLongerPresent.map((row) => row.id),
    ["saved-two"],
  );
  assert.deepEqual(diff.uncertain, []);
  assert.deepEqual(
    diff.rows.map((row) => [
      row.id,
      row.version,
      row.current.noticeCheck.status,
    ]),
    [
      ["saved-one", "1.0.0", "warn"],
      ["imported-one", "1.0.0", "warn"],
      ["saved-two", "2.0.0", "clear"],
    ],
  );
  assert.equal(
    diff.rows[0].previous.noticeCheck.notice.reason,
    "Synthetic global withdrawal reason.",
  );
  assert.equal(
    diff.rows[0].current.noticeCheck.notice.reason,
    "Narrowed version-specific reason.",
  );
  assert.equal(diff.rows[0].previous.noticeCheck.lastChecked, CHECKED_BEFORE);
  assert.equal(diff.rows[0].current.noticeCheck.lastChecked, CHECKED_NOW);
  assert.equal(
    diff.noLongerPresent[0].previous.noticeCheck.notice.version,
    null,
  );
});

test("marks a newly added warned copy as newly warned while keeping namesakes separate", () => {
  const previous = overview(
    [entry("saved-name", "saved")],
    snapshot([], CHECKED_BEFORE),
  );
  const current = overview(
    [
      entry("saved-name", "saved"),
      entry("imported-name", "imported"),
      entry("saved-new-copy", "saved", "starter", "2.0.0"),
    ],
    snapshot(
      [{ version: null, reason: "Newly published synthetic notice." }],
      CHECKED_NOW,
    ),
  );

  const diff = withdrawalLibraryRefreshDiff({
    previous,
    current,
    refresh: "succeeded",
  });
  assert.deepEqual(
    diff.newlyWarned.map((row) => row.id),
    ["saved-name", "imported-name", "saved-new-copy"],
  );
  assert.equal(diff.newlyWarned[1].source, "imported");
  assert.equal(diff.newlyWarned[2].version, "2.0.0");
  assert.equal(
    diff.newlyWarned[2].current.noticeCheck.notice.reason,
    "Newly published synthetic notice.",
  );
});

test("failed or stale refresh leaves a former warning uncertain and never calls it cleared", () => {
  const entries = [entry("saved-one", "saved")];
  const previous = overview(
    entries,
    snapshot([{ reason: "Earlier warning reason." }], CHECKED_BEFORE),
  );
  const current = overview(entries, snapshot([], CHECKED_BEFORE));

  const diff = withdrawalLibraryRefreshDiff({
    previous,
    current,
    refresh: "failed",
  });
  assert.deepEqual(diff.noLongerPresent, []);
  assert.deepEqual(diff.newlyWarned, []);
  assert.equal(diff.uncertain.length, 1);
  assert.equal(
    diff.uncertain[0].previous.noticeCheck.notice.reason,
    "Earlier warning reason.",
  );
  assert.equal(diff.uncertain[0].current.noticeCheck.status, "clear");
  assert.match(diff.uncertain[0].message, /failed/i);

  const stale = withdrawalLibraryRefreshDiff({
    previous,
    current: overview(entries, snapshot([], "2026-12-20T10:00:00.000Z")),
    refresh: "succeeded",
  });
  assert.equal(stale.noLongerPresent.length, 0);
  assert.equal(stale.uncertain.length, 1);
});

test("an older clear snapshot after a failed refresh is not described as fresh clearance", () => {
  const entries = [entry("saved-clear", "saved")];
  const previous = overview(entries, snapshot([], CHECKED_BEFORE));
  const current = overview(entries, snapshot([], CHECKED_BEFORE));
  const diff = withdrawalLibraryRefreshDiff({
    previous,
    current,
    refresh: "failed",
  });

  assert.equal(diff.noLongerPresent.length, 0);
  assert.equal(diff.uncertain.length, 1);
  assert.match(diff.uncertain[0].message, /not confirmed/i);
  assert.doesNotMatch(diff.summary, /freshly cleared|cleared/i);
});

test("a warned copy missing from a fresh list is no longer present", () => {
  const previous = overview(
    [entry("gone", "saved"), entry("kept", "imported")],
    snapshot([{ reason: "Prior warning." }], CHECKED_BEFORE),
  );
  const current = overview(
    [entry("kept", "imported")],
    snapshot([{ reason: "Prior warning." }], CHECKED_NOW),
  );
  const diff = withdrawalLibraryRefreshDiff({
    previous,
    current,
    refresh: "succeeded",
  });
  assert.deepEqual(
    diff.noLongerPresent.map((row) => row.id),
    ["gone"],
  );
  assert.equal(diff.noLongerPresent[0].previous.noticeCheck.status, "warn");
  assert.equal(diff.noLongerPresent[0].current, null);
  assert.match(diff.summary, /1 notices no longer present/);
});

test("a missing warned copy stays uncertain when refresh is failed or stale", () => {
  const previous = overview(
    [entry("gone", "saved")],
    snapshot([{ reason: "Prior warning." }], CHECKED_BEFORE),
  );
  const staleCurrent = overview([], snapshot([], CHECKED_BEFORE));
  for (const [refresh, current] of [
    ["failed", staleCurrent],
    ["succeeded", overview([], snapshot([], "2026-12-20T10:00:00.000Z"))],
  ]) {
    const diff = withdrawalLibraryRefreshDiff({ previous, current, refresh });
    assert.deepEqual(diff.noLongerPresent, []);
    assert.equal(diff.uncertain.length, 1);
    assert.equal(diff.uncertain[0].current, null);
  }
});

test("a successful refresh with a regressed snapshot leaves changed rows uncertain", () => {
  const entries = [entry("saved-one", "saved")];
  const previousWarning = overview(
    entries,
    snapshot([{ reason: "Earlier warning reason." }], CHECKED_NOW),
  );
  const currentClear = overview(entries, snapshot([], CHECKED_BEFORE));
  const lostWarning = withdrawalLibraryRefreshDiff({
    previous: previousWarning,
    current: currentClear,
    refresh: "succeeded",
  });
  assert.deepEqual(lostWarning.newlyWarned, []);
  assert.deepEqual(lostWarning.noLongerPresent, []);
  assert.equal(lostWarning.uncertain.length, 1);
  assert.equal(lostWarning.uncertain[0].previous.noticeCheck.status, "warn");

  const previousClear = overview(entries, snapshot([], CHECKED_NOW));
  const currentWarning = overview(
    entries,
    snapshot([{ reason: "New warning reason." }], CHECKED_BEFORE),
  );
  const unconfirmedWarning = withdrawalLibraryRefreshDiff({
    previous: previousClear,
    current: currentWarning,
    refresh: "succeeded",
  });
  assert.deepEqual(unconfirmedWarning.newlyWarned, []);
  assert.deepEqual(unconfirmedWarning.noLongerPresent, []);
  assert.equal(unconfirmedWarning.uncertain.length, 1);
  assert.equal(
    unconfirmedWarning.uncertain[0].current.noticeCheck.status,
    "warn",
  );
});
