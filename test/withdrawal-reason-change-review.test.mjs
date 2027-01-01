import test from "node:test";
import assert from "node:assert/strict";
import {
  checkBeltNotice,
  readBeltNotices,
} from "../packages/core/src/belt-notices.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { withdrawalReasonChangeReview } from "../packages/picker/src/withdrawal-reason-change-review.ts";

const NOW = new Date("2026-12-30T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const notice = (overrides = {}) => ({
  belt: "starter",
  version: "1.2.0",
  state: "on-hold",
  reason: "A synthetic review is pending.",
  at: "2026-12-28T08:00:00.000Z",
  ...overrides,
});
const list = (notices) =>
  readBeltNotices({
    format_version: 1,
    generated_at: "2026-12-29T09:00:00.000Z",
    notices,
  });
const check = (
  notices,
  checkedAt = "2026-12-29T10:00:00.000Z",
  version = "1.2.0",
) =>
  checkBeltNotice({
    belt: "starter",
    version,
    saved: notices === null ? null : { list: list(notices), checkedAt },
    now: NOW,
    maxAgeMs: 3 * DAY,
  });
const view = (previous, current, overrides = {}) =>
  withdrawalReasonChangeReview({
    belt: "starter",
    version: "1.2.0",
    previousBelt: "starter",
    previousVersion: "1.2.0",
    previous,
    current,
    ...overrides,
  });

test("explains a revised reason when the state is unchanged", () => {
  const result = view(
    check([notice()]),
    check([notice({ reason: "The synthetic review found a second issue." })]),
  );
  const html = renderNodes(result.body);
  assert.match(html, /Reason changed/);
  assert.match(html, /The synthetic review found a second issue\./);
  assert.match(html, /Earlier saved result/);
  assert.match(html, /A synthetic review is pending\./);
  assert.match(html, /2026-12-29T10:00:00\.000Z/);
});

test("explains a transition from hold to withdrawal", () => {
  const result = view(
    check([notice()]),
    check([
      notice({
        state: "withdrawn",
        reason: "A synthetic issue was confirmed.",
      }),
    ]),
  );
  const html = renderNodes(result.body);
  assert.match(html, /State changed from on hold to withdrawn/);
  assert.match(html, /A synthetic issue was confirmed\./);
  assert.match(html, /Earlier saved result/);
});

test("identifies a newly applicable version-specific notice", () => {
  const result = view(
    check([notice({ version: "2.0.0" })]),
    check([notice({ reason: "This version has a new synthetic notice." })]),
  );
  assert.match(
    renderNodes(result.body),
    /New version-specific notice applies to 1\.2\.0/,
  );
});

test("identifies a newly added all-versions notice even when freshness changes", () => {
  const result = view(
    check([], "2026-12-20T10:00:00.000Z"),
    check([notice({ version: null })], "2026-12-29T10:00:00.000Z"),
  );
  const html = renderNodes(result.body);
  assert.match(html, /A new notice applies to all versions/);
  assert.doesNotMatch(html, /Freshness changed/);
});

test("reports a missing matching notice before its newer check date", () => {
  const result = view(
    check([notice()], "2026-12-20T10:00:00.000Z"),
    check([], "2026-12-29T10:00:00.000Z"),
  );
  const html = renderNodes(result.body);
  assert.match(html, /no matching notice/);
  assert.match(html, /does not establish that the earlier notice was lifted/);
  assert.doesNotMatch(html, /Freshness changed/);
});

test("calls out freshness-only updates without claiming the notice changed", () => {
  const result = view(
    check([notice()], "2026-12-20T10:00:00.000Z"),
    check([notice()], "2026-12-29T10:00:00.000Z"),
  );
  const html = renderNodes(result.body);
  assert.match(html, /Freshness changed/);
  assert.match(html, /Current notice/);
  assert.match(html, /out of date/);
});

test("unknown offline status keeps the previous notice historical, not lifted", () => {
  const result = view(check([notice()]), check(null));
  const html = renderNodes(result.body);
  assert.match(html, /status is unknown/);
  assert.match(html, /cannot confirm that the earlier notice was lifted/);
  assert.match(html, /Earlier saved result/);
});

test("different belt selection is not compared and current status stays prominent", () => {
  const result = view(
    check([notice()]),
    check([notice({ state: "withdrawn" })]),
    {
      belt: "different-belt",
      previousBelt: "starter",
    },
  );
  const html = renderNodes(result.body);
  assert.match(html, /different belt selection/);
  assert.match(html, /Current notice status/);
  assert.doesNotMatch(html, /State changed from/);
});
