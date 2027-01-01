import assert from "node:assert/strict";
import test from "node:test";
import { readBeltNotices } from "../packages/core/src/belt-notices.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import { reviewWithdrawalConcurrentReasons } from "../packages/picker/src/withdrawal-concurrent-reasons.ts";
import {
  applyWithdrawalOverviewSnapshot,
  openWithdrawalOverview,
  transitionWithdrawalOverview,
} from "../packages/picker/src/withdrawal-overview-expiry-during-review.ts";

const DAY = 24 * 60 * 60 * 1000;
const MAX_AGE_MS = DAY;
const CHECKED_AT = "2026-12-29T10:00:00.000Z";
const EXPIRED_AT = "2026-12-30T10:00:00.001Z";
const FRESH_CHECKED_AT = "2026-12-30T11:00:00.000Z";
const FRESH_NOW = new Date("2026-12-30T11:30:00.000Z");
const BELT = "research";
const COPY_120 = "saved-research-120";
const COPY_200 = "saved-research-200";
const GENERAL_REASON = "General synthetic withdrawal reason.";
const VERSION_REASON = "Version specific synthetic hold reason.";

const warning = describeScore(
  { display: "10", level: "good" },
  { estimate: false, personPresent: true },
);

function entry(id, version) {
  return {
    id,
    source: "saved",
    beltName: BELT,
    version,
    belt: {
      requestId: `request-${id}`,
      name: `${BELT} ${version}`,
      description: "Synthetic belt details.",
      warning,
      items: [
        {
          id: `skill-${id}`,
          kind: "skill",
          name: "Writer",
          provider: "Example",
          trust: "community",
          tokens: 10,
        },
      ],
    },
  };
}

function notice(version, state, reason, at) {
  return { belt: BELT, version, state, reason, at };
}

function snapshot(notices, checkedAt, generatedAt = checkedAt) {
  return {
    list: readBeltNotices({
      format_version: 1,
      generated_at: generatedAt,
      notices,
    }),
    checkedAt,
  };
}

function findRow(state, id) {
  assert.equal(state.screen.stage, "overview");
  const row = state.screen.rows.find((candidate) => candidate.id === id);
  assert.ok(row, `expected overview row for ${id}`);
  return row;
}

function assertParity(state, saved, now, id, version, expectedReasons) {
  const row = findRow(state, id);
  const direct = reviewWithdrawalConcurrentReasons({
    belt: BELT,
    version,
    saved,
    now,
    maxAgeMs: MAX_AGE_MS,
  });
  assert.deepEqual(row.noticeCheck, direct.noticeCheck);
  assert.deepEqual(
    direct.matchingNotices.map(({ notice: matched }) => matched.reason),
    expectedReasons,
  );
  return direct;
}

test("overlapping reasons stay on the right copy through expiry, failed refresh, and a partial fresh-list removal", () => {
  let current = new Date("2026-12-30T09:59:59.999Z");
  const clock = () => new Date(current.getTime());
  const entries = [entry(COPY_120, "1.2.0"), entry(COPY_200, "2.0.0")];
  const oldSaved = snapshot(
    [
      notice(null, "withdrawn", GENERAL_REASON, "2026-12-28T08:00:00.000Z"),
      notice("1.2.0", "on-hold", VERSION_REASON, "2026-12-29T08:00:00.000Z"),
    ],
    CHECKED_AT,
  );

  let state = openWithdrawalOverview({
    entries,
    saved: oldSaved,
    maxAgeMs: MAX_AGE_MS,
    clock,
  });
  assert.equal(state.screen.snapshotStatus, "current");
  assert.equal(state.screen.counts.warn, 2);
  const firstCopy = assertParity(state, oldSaved, current, COPY_120, "1.2.0", [
    GENERAL_REASON,
    VERSION_REASON,
  ]);
  const secondCopy = assertParity(state, oldSaved, current, COPY_200, "2.0.0", [
    GENERAL_REASON,
  ]);
  assert.deepEqual(
    firstCopy.matchingNotices.map(({ scope }) => scope),
    ["belt-wide", "exact-version"],
  );
  assert.deepEqual(
    secondCopy.matchingNotices.map(({ scope }) => scope),
    ["belt-wide"],
  );
  assert.equal(
    findRow(state, COPY_120).noticeCheck.notice.reason,
    GENERAL_REASON,
  );
  assert.equal(
    findRow(state, COPY_200).noticeCheck.notice.reason,
    GENERAL_REASON,
  );

  state = transitionWithdrawalOverview(
    state,
    { action: ["open-notice-review"], entry: [COPY_120] },
    clock,
  );
  assert.equal(state.screen.stage, "notice-review");
  assert.equal(state.screen.entryId, COPY_120);
  assert.match(
    renderNodes(state.body),
    /General synthetic withdrawal reason\./,
  );

  // A failed refresh supplies no replacement; the review retains the old cache.
  current = new Date(EXPIRED_AT);
  state = transitionWithdrawalOverview(
    state,
    { action: ["back-to-overview"] },
    clock,
  );
  assert.equal(state.screen.snapshotStatus, "stale");
  assert.equal(state.screen.lastChecked, CHECKED_AT);
  assert.equal(state.screen.counts.warn, 2);
  assert.equal(state.screen.counts.clear, 0);
  assert.match(state.announcement, /became stale/i);
  assert.match(state.announcement, /2026-12-29T10:00:00\.000Z/);
  const staleHtml = renderNodes(state.body);
  assert.match(staleHtml, /Last checked: 2026-12-29T10:00:00\.000Z/);
  assert.match(staleHtml, /General synthetic withdrawal reason\./);
  const staleFirst = assertParity(state, oldSaved, current, COPY_120, "1.2.0", [
    GENERAL_REASON,
    VERSION_REASON,
  ]);
  const staleSecond = assertParity(
    state,
    oldSaved,
    current,
    COPY_200,
    "2.0.0",
    [GENERAL_REASON],
  );
  assert.equal(staleFirst.noticeCheck.stale, true);
  assert.equal(staleSecond.noticeCheck.stale, true);
  assert.equal(staleFirst.noticeCheck.status, "warn");
  assert.equal(staleSecond.noticeCheck.status, "warn");
  assert.equal(staleSecond.noticeCheck.lastChecked, CHECKED_AT);

  state = transitionWithdrawalOverview(
    state,
    { action: ["open-notice-review"], entry: [COPY_200] },
    clock,
  );
  assert.equal(state.screen.stage, "notice-review");
  assert.equal(state.screen.entryId, COPY_200);
  const offlineHtml = renderNodes(state.body);
  assert.match(offlineHtml, /saved result is stale/);
  assert.match(offlineHtml, /2026-12-29T10:00:00\.000Z/);
  assert.match(offlineHtml, /General synthetic withdrawal reason\./);
  assert.doesNotMatch(offlineHtml, /Version specific synthetic hold reason\./);

  current = FRESH_NOW;
  const freshSaved = snapshot(
    [notice(null, "withdrawn", GENERAL_REASON, "2026-12-28T08:00:00.000Z")],
    FRESH_CHECKED_AT,
  );
  state = applyWithdrawalOverviewSnapshot(state, freshSaved, clock);
  assert.equal(state.screen.snapshotStatus, "current");
  assert.equal(state.screen.lastChecked, FRESH_CHECKED_AT);
  assert.equal(state.screen.counts.warn, 2);
  assert.equal(state.screen.counts.clear, 0);
  assert.equal(state.becameStale, false);
  assertParity(state, freshSaved, current, COPY_120, "1.2.0", [GENERAL_REASON]);
  assertParity(state, freshSaved, current, COPY_200, "2.0.0", [GENERAL_REASON]);
  assert.equal(
    findRow(state, COPY_120).noticeCheck.notice.reason,
    GENERAL_REASON,
  );
  assert.equal(
    findRow(state, COPY_200).noticeCheck.notice.reason,
    GENERAL_REASON,
  );
  const freshHtml = renderNodes(state.body);
  assert.match(freshHtml, /Last checked: 2026-12-30T11:00:00\.000Z/);
  assert.match(freshHtml, /General synthetic withdrawal reason\./);
  assert.doesNotMatch(freshHtml, /Version specific synthetic hold reason\./);
  assert.doesNotMatch(freshHtml, /Unknown \(not clear/);
});
