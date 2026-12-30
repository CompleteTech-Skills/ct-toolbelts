import test from "node:test";
import assert from "node:assert/strict";
import {
  checkBeltNotice,
  readBeltNotices,
} from "../packages/core/src/belt-notices.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  withdrawalReviewScreen,
  readWithdrawalReviewAction,
} from "../packages/picker/src/withdrawal-review-screen.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";

const NOW = new Date("2026-12-30T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const list = (notices, generated_at = "2026-12-29T09:00:00.000Z") =>
  readBeltNotices({ format_version: 1, generated_at, notices });
const notice = (overrides = {}) => ({
  belt: "starter",
  version: "1.2.0",
  state: "withdrawn",
  reason: "A synthetic security issue was confirmed.",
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
    saved: notices === null ? null : { list: notices, checkedAt },
    now: NOW,
    maxAgeMs: 3 * DAY,
  });
const warning = describeScore(
  { display: "10", level: "good" },
  { estimate: false, personPresent: true },
);
function input(noticeCheck, overrides = {}) {
  return {
    belt: {
      requestId: "request-1",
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
    version: "1.2.0",
    noticeCheck,
    ...overrides,
  };
}

test("notice warning is a separate review-or-cancel step before the ordinary belt form", () => {
  const result = withdrawalReviewScreen(input(check(list([notice()]))));
  const html = renderNodes(result.body);
  assert.equal(result.stage, "notice-review");
  assert.match(html, /<h2>starter \(1\.2\.0\) is withdrawn/);
  assert.match(html, /A synthetic security issue was confirmed\./);
  assert.match(html, /Notice issued: 2026-12-28T08:00:00\.000Z/);
  assert.match(html, /Last checked: 2026-12-29T10:00:00\.000Z/);
  assert.match(html, /Review notice and continue/);
  assert.match(html, /Cancel/);
  assert.doesNotMatch(html, /name="action" value="load-items"/);
  assert.equal(
    readWithdrawalReviewAction(
      { action: ["review-notice"], request: ["request-1"] },
      input(check(list([notice()]))),
    ).stage,
    "belt",
  );
  assert.equal(
    readWithdrawalReviewAction(
      { action: ["cancel-notice"], request: ["request-1"] },
      input(check(list([notice()]))),
    ).stage,
    "cancelled",
  );
});

test("review continuation shows ordinary form and never converts acknowledgement into approval", () => {
  const result = readWithdrawalReviewAction(
    { action: ["review-notice"], request: ["request-1"] },
    input(check(list([notice()]))),
  );
  const html = renderNodes(result.view.body);
  assert.equal(result.stage, "belt");
  assert.match(html, /Load/);
  assert.match(html, /Reviewing this notice does not approve loading/);
  assert.doesNotMatch(html, /name="confirmed"/);
});

test("matches exact versions and all-version notices, and ignores another belt", () => {
  assert.equal(check(list([notice()]), undefined, "2.0.0").status, "clear");
  assert.equal(
    check(list([notice({ version: null })]), undefined, "2.0.0").status,
    "warn",
  );
  const other = checkBeltNotice({
    belt: "different",
    version: "1.2.0",
    saved: { list: list([notice()]), checkedAt: "2026-12-29T10:00:00.000Z" },
    now: NOW,
    maxAgeMs: 3 * DAY,
  });
  assert.equal(other.status, "clear");
});

test("offline stale and missing data distinguish last check from notice issue date", () => {
  const stale = check(list([notice()]), "2026-12-20T10:00:00.000Z");
  const staleHtml = renderNodes(withdrawalReviewScreen(input(stale)).body);
  assert.match(staleHtml, /Last checked: 2026-12-20T10:00:00\.000Z/);
  assert.match(staleHtml, /Notice issued: 2026-12-28T08:00:00\.000Z/);
  const missing = check(null);
  assert.equal(missing.status, "unknown");
  assert.match(
    renderNodes(withdrawalReviewScreen(input(missing)).body),
    /No saved check/,
  );
});

test("clear and unknown notices retain belt view and do not add a review gate", () => {
  for (const noticeCheck of [check(list([])), check(null)]) {
    const result = withdrawalReviewScreen(input(noticeCheck));
    assert.equal(result.stage, "belt");
    const html = renderNodes(result.body);
    assert.match(html, /Writer/);
    assert.match(html, /name="action" value="load-items"/);
    assert.doesNotMatch(html, /Review notice and continue/);
  }
});

test("review screen strips control and direction characters from notice display fields", () => {
  const unsafe = input(check(list([notice()])), {
    beltName: "re\u202Esearch\nteam",
    version: "1.2\u2066.0",
    noticeCheck: {
      ...check(list([notice()])),
      notice: notice({
        reason: "Safe\u202Egnisraw\nline2",
        at: "2026-12-28\u202E08:00:00Z",
      }),
      lastChecked: "2026-12-29\u202E10:00:00Z",
      text: "warning\u202Etext\nline",
    },
  });
  const result = withdrawalReviewScreen(unsafe);
  const rendered = renderNodes(result.body);
  const combined = `${result.view.title} ${rendered} ${result.view.announcement}`;

  assert.equal(result.view.title, "Review notice for re search team");
  assert.match(rendered, /re search team \(1\.2 .0\) is withdrawn/);
  assert.match(rendered, /Reason: Safe gnisraw line2/);
  assert.match(rendered, /Notice issued: 2026-12-28 08:00:00Z/);
  assert.match(rendered, /Last checked: 2026-12-29 10:00:00Z/);
  assert.match(result.view.announcement, /Safe gnisraw line2/);
  assert.doesNotMatch(combined, /[\p{Cc}\p{Cf}\u2028\u2029]/u);

  const continued = readWithdrawalReviewAction(
    { action: ["review-notice"], request: ["request-1"] },
    unsafe,
  );
  assert.doesNotMatch(
    `${renderNodes(continued.body)} ${continued.view.announcement}`,
    /[\p{Cc}\p{Cf}\u2028\u2029]/u,
  );
});
