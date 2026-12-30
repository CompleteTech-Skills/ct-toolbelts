import assert from "node:assert/strict";
import test from "node:test";
import {
  checkBeltNotice,
  readBeltNotices,
} from "../packages/core/src/belt-notices.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  readWithdrawalReviewAction,
  withdrawalReviewScreen,
} from "../packages/picker/src/withdrawal-review-screen.ts";

const now = new Date("2026-12-30T12:00:00.000Z");
const freshCheckedAt = "2026-12-30T11:00:00.000Z";
const staleCheckedAt = "2026-12-20T11:00:00.000Z";
const DAY = 24 * 60 * 60 * 1000;

const notice = (overrides = {}) => ({
  belt: "research",
  version: null,
  state: "on-hold",
  reason: "A maintainer is reviewing a report.",
  at: "2026-12-28T09:00:00.000Z",
  ...overrides,
});

const beltWideWithdrawal = notice({
  state: "withdrawn",
  reason: "The publisher confirmed a harmful instruction.",
  at: "2026-12-27T08:00:00.000Z",
});
const exactHold = notice({ version: "2.0.0" });
const overlappingNotices = [beltWideWithdrawal, exactHold];

function saved(notices, checkedAt = freshCheckedAt) {
  return {
    list: readBeltNotices({
      format_version: 1,
      generated_at: freshCheckedAt,
      notices,
    }),
    checkedAt,
  };
}

function check(
  version,
  notices,
  checkedAt = freshCheckedAt,
  belt = "research",
) {
  return checkBeltNotice({
    belt,
    version,
    saved: saved(notices, checkedAt),
    now,
    maxAgeMs: DAY,
  });
}

function outcome(result) {
  return {
    state: result.notice?.state ?? null,
    reason: result.notice?.reason ?? null,
    issuedAt: result.notice?.at ?? null,
    needsPerson: result.needsPerson,
  };
}

const beltView = {
  requestId: "request-1",
  name: "research",
  items: [],
  warning: { estimate: false, personPresent: true },
};

test("overlapping belt and exact notices are order independent and stay belt scoped", () => {
  const forward = [
    check("2.0.0", overlappingNotices),
    check("2.1.0", overlappingNotices),
  ];
  const reversed = [
    check("2.0.0", [...overlappingNotices].reverse()),
    check("2.1.0", [...overlappingNotices].reverse()),
  ];

  assert.deepEqual(forward.map(outcome), reversed.map(outcome));
  assert.deepEqual(outcome(forward[0]), {
    state: "withdrawn",
    reason: beltWideWithdrawal.reason,
    issuedAt: beltWideWithdrawal.at,
    needsPerson: true,
  });
  assert.deepEqual(outcome(forward[1]), outcome(forward[0]));

  const otherBeltOnly = check("2.0.0", [
    notice({
      belt: "another-belt",
      version: null,
      state: "withdrawn",
      reason: "Do not borrow this reason.",
    }),
  ]);
  assert.equal(otherBeltOnly.status, "clear");
  assert.equal(otherBeltOnly.notice, null);
  assert.equal(otherBeltOnly.needsPerson, false);
  assert.doesNotMatch(otherBeltOnly.text, /Do not borrow this reason/);
});

test("stale overlapping notices keep the same warning and require a person", () => {
  for (const notices of [
    overlappingNotices,
    [...overlappingNotices].reverse(),
  ]) {
    for (const version of ["2.0.0", "2.1.0"]) {
      const result = check(version, notices, staleCheckedAt);
      assert.deepEqual(outcome(result), {
        state: "withdrawn",
        reason: beltWideWithdrawal.reason,
        issuedAt: beltWideWithdrawal.at,
        needsPerson: true,
      });
      assert.equal(result.status, "warn");
      assert.equal(result.stale, true);
      assert.equal(result.lastChecked, staleCheckedAt);
    }
  }
});

test("a replacement list with only the hold reports its own reason and dates", () => {
  const replacement = [exactHold];
  for (const notices of [replacement, [...replacement].reverse()]) {
    const affected = check("2.0.0", notices);
    assert.deepEqual(outcome(affected), {
      state: "on-hold",
      reason: exactHold.reason,
      issuedAt: exactHold.at,
      needsPerson: true,
    });
    assert.equal(affected.status, "warn");
    assert.equal(affected.stale, false);
    assert.equal(affected.lastChecked, freshCheckedAt);

    const sibling = check("2.1.0", notices);
    assert.deepEqual(outcome(sibling), {
      state: null,
      reason: null,
      issuedAt: null,
      needsPerson: false,
    });
    assert.equal(sibling.status, "clear");
    assert.equal(sibling.stale, false);
  }
});

test("the picker leaves the decision with the person", () => {
  const noticeCheck = check("2.0.0", [exactHold]);
  const input = {
    belt: beltView,
    beltName: "research",
    version: "2.0.0",
    noticeCheck,
  };

  const screen = withdrawalReviewScreen(input);
  assert.equal(screen.stage, "notice-review");
  const html = renderNodes(screen.body);
  assert.match(html, /research \(2\.0\.0\) is on hold/);
  assert.match(html, /A maintainer is reviewing a report\./);
  assert.match(html, /Review notice and continue/);
  assert.match(html, /Cancel/);

  const reviewed = readWithdrawalReviewAction(
    { action: ["review-notice"], request: ["request-1"] },
    input,
  );
  assert.equal(reviewed.stage, "belt");
  const cancelled = readWithdrawalReviewAction(
    { action: ["cancel-notice"], request: ["request-1"] },
    input,
  );
  assert.equal(cancelled.stage, "cancelled");
});
