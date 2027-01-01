import assert from "node:assert/strict";
import test from "node:test";
import { readBeltNotices } from "../packages/core/src/belt-notices.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { reviewWithdrawalConcurrentReasons } from "../packages/picker/src/withdrawal-concurrent-reasons.ts";
import { withdrawalNoticeReasonOrderStability } from "../packages/picker/src/notice-reason-order-stability.ts";

const NOW = new Date("2026-12-30T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const checkedAt = (day) => `2026-12-${day}T10:00:00.000Z`;
const notice = (overrides = {}) => ({
  belt: "research",
  version: "1.2.0",
  state: "withdrawn",
  reason: "Synthetic withdrawal reason.",
  at: "2026-12-28T09:00:00.000Z",
  ...overrides,
});

function view(notices, checked = checkedAt("30")) {
  return reviewWithdrawalConcurrentReasons({
    belt: "research",
    version: "1.2.0",
    saved: {
      list: readBeltNotices({
        format_version: 1,
        generated_at: "2026-12-30T09:00:00.000Z",
        notices,
      }),
      checkedAt: checked,
    },
    now: NOW,
    maxAgeMs: DAY,
  });
}

const compare = (previous, current) =>
  renderNodes([withdrawalNoticeReasonOrderStability({ previous, current })]);

test("swapped exact and belt-wide withdrawals report only a moved highlight", () => {
  const exact = notice({ reason: "Exact-version withdrawal." });
  const wide = notice({ version: null, reason: "Belt-wide withdrawal." });
  const html = compare(view([exact, wide]), view([wide, exact]));

  assert.match(html, /All matching reasons remain present/);
  assert.match(html, /highlighted reason moved/);
  assert.match(html, /Belt-wide withdrawal/);
  assert.match(html, /Exact-version withdrawal/);
  assert.doesNotMatch(
    html,
    /reason was added|reason was removed|reason was replaced/,
  );
});

test("equal reason text on different issue dates is a removal and addition", () => {
  const before = notice({ at: "2026-12-27T09:00:00.000Z" });
  const after = notice({ at: "2026-12-28T09:00:00.000Z" });
  const html = compare(view([before]), view([after]));

  assert.match(html, /reason was replaced/);
  assert.match(html, /2026-12-27T09:00:00.000Z/);
  assert.match(html, /2026-12-28T09:00:00.000Z/);
});

test("a withdrawal added alongside a hold is reported without changing core priority", () => {
  const hold = notice({
    state: "on-hold",
    reason: "Synthetic hold reason.",
  });
  const withdrawal = notice({ reason: "Synthetic withdrawal reason." });
  const previous = view([hold]);
  const current = view([hold, withdrawal]);
  const html = compare(previous, current);

  assert.equal(previous.noticeCheck.notice?.state, "on-hold");
  assert.equal(current.noticeCheck.notice?.state, "withdrawn");
  assert.match(html, /reason was added/);
  assert.match(html, /highlighted reason also changed/);
  assert.match(html, /Synthetic hold reason/);
  assert.match(html, /Synthetic withdrawal reason/);
});

test("multiplicity changes are retained even when duplicate reasons look alike", () => {
  const repeated = notice();
  const html = compare(view([repeated]), view([repeated, repeated]));

  assert.match(html, /reason was added/);
  assert.match(html, /current matching notices: 2/);
});

test("last check date and stale status remain visible when notices are unchanged", () => {
  const same = notice();
  const html = compare(
    view([same], checkedAt("20")),
    view([same], checkedAt("29")),
  );

  assert.match(html, /No reason content changed/);
  assert.match(html, /Previous check:.*2026-12-20.*out of date/);
  assert.match(html, /Current check:.*2026-12-29/);
});

test("offline reuse keeps the saved check date and stale marker visible", () => {
  const stale = view([notice()], checkedAt("20"));
  const html = compare(stale, stale);

  assert.match(html, /Previous check:.*2026-12-20.*out of date/);
  assert.match(html, /Current check:.*2026-12-20.*out of date/);
  assert.match(html, /No reason content changed/);
});
