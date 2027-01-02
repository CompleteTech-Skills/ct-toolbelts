import test from "node:test";
import assert from "node:assert/strict";
import {
  checkBeltNotice,
  readBeltNotices,
} from "../packages/core/src/belt-notices.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { recheckWithdrawalReviewAction } from "../packages/picker/src/recheck-withdrawal-review.ts";
import { withdrawalReviewScreen } from "../packages/picker/src/withdrawal-review-screen.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";

const NOW = new Date("2026-12-30T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const warning = describeScore(
  { display: "10", level: "good" },
  { estimate: false, personPresent: true },
);
const notice = (overrides = {}) => ({
  belt: "starter",
  version: "1.2.0",
  state: "on-hold",
  reason: "Review is pending.",
  at: "2026-12-28T08:00:00.000Z",
  ...overrides,
});
const check = (
  notices,
  checkedAt = "2026-12-29T10:00:00.000Z",
  version = "1.2.0",
) =>
  checkBeltNotice({
    belt: "starter",
    version,
    saved: {
      list: readBeltNotices({
        format_version: 1,
        generated_at: checkedAt,
        notices,
      }),
      checkedAt,
    },
    now: NOW,
    maxAgeMs: 3 * DAY,
  });
function input(noticeCheck, version = "1.2.0", requestId = "request-1") {
  return {
    belt: {
      requestId,
      name: "Starter belt",
      description: "Synthetic belt details.",
      warning,
      items: [
        {
          id: "skill-1",
          kind: "skill",
          name: "Writer",
          provider: "Example",
          trust: "community",
          tokens: 10,
        },
      ],
    },
    beltName: "starter",
    version,
    noticeCheck,
  };
}
const continueAction = {
  action: ["review-notice"],
  request: ["request-1"],
};
const shown = () => input(check([notice()]));
const html = (result) => renderNodes(result.body);

test("an on-hold notice becoming withdrawn requires reviewing the new notice", () => {
  const fresh = input(
    check([
      notice({
        state: "withdrawn",
        reason: "The issue was confirmed.",
        at: "2026-12-29T08:00:00.000Z",
      }),
    ]),
  );
  const result = recheckWithdrawalReviewAction(continueAction, shown(), fresh);
  assert.equal(result.stage, "notice-review");
  assert.match(html(result), /is withdrawn/);
  assert.match(html(result), /The issue was confirmed\./);
  assert.doesNotMatch(html(result), /name="action" value="load-items"/);
});

test("an all-version notice replacing a version-specific notice requires a new review", () => {
  const fresh = input(check([notice({ version: null })]));
  const result = recheckWithdrawalReviewAction(continueAction, shown(), fresh);
  assert.equal(result.stage, "notice-review");
  assert.match(html(result), /Review notice and continue/);
  assert.doesNotMatch(html(result), /name="action" value="load-items"/);
});

test("an unchanged notice after refresh continues to the ordinary belt view", () => {
  const fresh = input(check([notice()], "2026-12-30T11:00:00.000Z"));
  const result = recheckWithdrawalReviewAction(continueAction, shown(), fresh);
  assert.equal(result.stage, "belt");
  assert.match(html(result), /Last checked: 2026-12-30T11:00:00\.000Z/);
  assert.match(html(result), /Reviewing this notice does not approve loading/);
});

test("same belt name with a different belt version requires fresh review", () => {
  const nextNotice = notice({ version: "2.0.0" });
  const fresh = input(
    check([nextNotice], "2026-12-30T11:00:00.000Z", "2.0.0"),
    "2.0.0",
  );
  const result = recheckWithdrawalReviewAction(continueAction, shown(), fresh);
  assert.equal(result.stage, "notice-review");
  assert.match(html(result), /starter \(2\.0\.0\) is on hold/);
});

test("cancellation remains available while the fresh result is stale", () => {
  const stale = check([notice()], "2026-12-20T10:00:00.000Z");
  const fresh = input(stale);
  const result = recheckWithdrawalReviewAction(
    { action: ["cancel-notice"], request: ["request-1"] },
    shown(),
    fresh,
  );
  assert.equal(result.stage, "cancelled");
  assert.match(
    html(withdrawalReviewScreen(fresh)),
    /Last checked: 2026-12-20T10:00:00\.000Z \(saved result is stale\)/,
  );
});
