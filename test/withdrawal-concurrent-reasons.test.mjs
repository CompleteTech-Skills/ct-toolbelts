import assert from "node:assert/strict";
import test from "node:test";
import {
  checkBeltNotice,
  readBeltNotices,
} from "../packages/core/src/belt-notices.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";
import { reviewWithdrawalConcurrentReasons } from "../packages/picker/src/withdrawal-concurrent-reasons.ts";

const NOW = new Date("2026-12-30T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const FRESH_CHECK = "2026-12-30T10:00:00.000Z";
const STALE_CHECK = "2026-12-20T10:00:00.000Z";

function makeNotice(overrides = {}) {
  return {
    belt: "research",
    version: "1.2.0",
    state: "on-hold",
    reason: "Synthetic review hold pending verification.",
    at: "2026-12-28T09:00:00.000Z",
    ...overrides,
  };
}

function makeSaved(notices, checkedAt = FRESH_CHECK) {
  return {
    list: readBeltNotices({
      format_version: 1,
      generated_at: "2026-12-30T09:00:00.000Z",
      notices,
    }),
    checkedAt,
  };
}

function run(notices, overrides = {}) {
  const saved =
    notices === null
      ? null
      : makeSaved(notices, overrides.checkedAt ?? FRESH_CHECK);
  return reviewWithdrawalConcurrentReasons({
    belt: overrides.belt ?? "research",
    version: overrides.version ?? "1.2.0",
    saved,
    now: overrides.now ?? NOW,
    maxAgeMs: overrides.maxAgeMs ?? DAY,
  });
}

test("overlapping hold and withdrawal keep checkBeltNotice authority and list both", () => {
  const hold = makeNotice({
    version: "1.2.0",
    state: "on-hold",
    reason: "Version hold for metadata review.",
    at: "2026-12-27T08:00:00.000Z",
  });
  const withdrawal = makeNotice({
    version: null,
    state: "withdrawn",
    reason: "Belt-wide withdrawal for unsafe instruction.",
    at: "2026-12-28T10:00:00.000Z",
  });
  const input = {
    belt: "research",
    version: "1.2.0",
    saved: makeSaved([hold, withdrawal]),
    now: NOW,
    maxAgeMs: DAY,
  };

  const direct = checkBeltNotice(input);
  const result = reviewWithdrawalConcurrentReasons(input);

  assert.deepEqual(result.noticeCheck, direct);
  assert.equal(result.noticeCheck.status, "warn");
  assert.equal(result.noticeCheck.notice?.state, "withdrawn");
  assert.equal(result.noticeCheck.needsPerson, true);
  assert.equal(result.noticeCheck.stale, false);
  assert.equal(result.noticeCheck.lastChecked, FRESH_CHECK);

  assert.equal(result.matchingNotices.length, 2);
  assert.equal(result.otherNotices.length, 1);
  assert.equal(result.matchingNotices[0].primary, true);
  assert.equal(result.matchingNotices[0].scope, "belt-wide");
  assert.deepEqual(result.matchingNotices[0].notice, withdrawal);
  assert.equal(result.matchingNotices[1].primary, false);
  assert.equal(result.matchingNotices[1].scope, "exact-version");
  assert.deepEqual(result.matchingNotices[1].notice, hold);

  assert.ok(result.section !== null);
  const sectionHtml = renderNodes([result.section]);
  assert.match(sectionHtml, /Primary/);
  assert.match(sectionHtml, /Belt-wide \(all versions\)/);
  assert.match(sectionHtml, /Exact version \(1\.2\.0\)/);
  assert.match(sectionHtml, /withdrawn/);
  assert.match(sectionHtml, /on hold/);
  assert.match(sectionHtml, /2026-12-28T10:00:00\.000Z/);
  assert.match(sectionHtml, /2026-12-27T08:00:00\.000Z/);
  assert.match(sectionHtml, /Belt-wide withdrawal for unsafe instruction\./);
  assert.match(sectionHtml, /Version hold for metadata review\./);

  // Read-only: no forms, buttons, or inputs anywhere in the view.
  const pageHtml = renderPage(result.view);
  assert.doesNotMatch(pageHtml, /<form\b/i);
  assert.doesNotMatch(pageHtml, /<button\b/i);
  assert.doesNotMatch(pageHtml, /<input\b/i);
});

test("two withdrawals with different reasons on the same date preserve both distinct reasons", () => {
  const sharedDate = "2026-12-29T12:00:00.000Z";
  const first = makeNotice({
    version: null,
    state: "withdrawn",
    reason: "First synthetic reason for withdrawal.",
    at: sharedDate,
  });
  const second = makeNotice({
    version: "1.2.0",
    state: "withdrawn",
    reason: "Second distinct synthetic reason for withdrawal.",
    at: sharedDate,
  });

  const result = run([first, second]);

  assert.deepEqual(result.noticeCheck.notice, first);
  assert.equal(result.matchingNotices.length, 2);
  assert.equal(result.matchingNotices[0].primary, true);
  assert.equal(result.matchingNotices[1].primary, false);
  assert.equal(
    result.matchingNotices[0].notice.reason,
    "First synthetic reason for withdrawal.",
  );
  assert.equal(
    result.matchingNotices[1].notice.reason,
    "Second distinct synthetic reason for withdrawal.",
  );

  assert.ok(result.section !== null);
  const html = renderNodes([result.section]);
  assert.match(html, /First synthetic reason for withdrawal\./);
  assert.match(html, /Second distinct synthetic reason for withdrawal\./);
  const dateMatches = html.match(/2026-12-29T12:00:00\.000Z/g) ?? [];
  assert.equal(dateMatches.length, 2);
});

test("unrelated version and other belt notices are excluded", () => {
  const matching = makeNotice({
    version: "1.2.0",
    state: "on-hold",
    reason: "Exact match for requested version.",
  });
  const otherVersion = makeNotice({
    version: "9.9.9",
    state: "withdrawn",
    reason: "Unrelated version withdrawal.",
  });
  const otherBelt = makeNotice({
    belt: "other-belt",
    version: null,
    state: "withdrawn",
    reason: "Unrelated belt withdrawal.",
  });

  const result = run([matching, otherVersion, otherBelt]);

  assert.equal(result.matchingNotices.length, 1);
  assert.equal(result.otherNotices.length, 0);
  assert.equal(result.section, null);
  const html = renderNodes(result.view.body);
  assert.match(html, /Exact match for requested version\./);
  assert.doesNotMatch(html, /Unrelated version withdrawal\./);
  assert.doesNotMatch(html, /Unrelated belt withdrawal\./);
});

test("stale offline data preserves staleness, lastChecked, needsPerson, and all matching notices", () => {
  const hold = makeNotice({
    version: "1.2.0",
    state: "on-hold",
    reason: "Offline hold reason.",
    at: "2026-12-18T08:00:00.000Z",
  });
  const withdrawal = makeNotice({
    version: null,
    state: "withdrawn",
    reason: "Offline withdrawal reason.",
    at: "2026-12-19T08:00:00.000Z",
  });

  const result = run([hold, withdrawal], { checkedAt: STALE_CHECK });

  assert.equal(result.noticeCheck.status, "warn");
  assert.equal(result.noticeCheck.stale, true);
  assert.equal(result.noticeCheck.lastChecked, STALE_CHECK);
  assert.equal(result.noticeCheck.needsPerson, true);
  assert.equal(result.noticeCheck.notice?.state, "withdrawn");
  assert.equal(result.matchingNotices.length, 2);
  assert.ok(result.section !== null);

  const html = renderNodes(result.view.body);
  assert.match(html, /out of date/i);
  assert.match(html, /2026-12-20T10:00:00\.000Z/);
  assert.match(html, /Offline withdrawal reason\./);
  assert.match(html, /Offline hold reason\./);
});

test("absent saved list reports unknown status with no concurrent section", () => {
  const input = {
    belt: "research",
    version: "1.2.0",
    saved: null,
    now: NOW,
    maxAgeMs: DAY,
  };
  const direct = checkBeltNotice(input);
  const result = reviewWithdrawalConcurrentReasons(input);

  assert.deepEqual(result.noticeCheck, direct);
  assert.equal(result.noticeCheck.status, "unknown");
  assert.equal(result.noticeCheck.lastChecked, null);
  assert.equal(result.noticeCheck.stale, true);
  assert.equal(result.noticeCheck.needsPerson, false);
  assert.deepEqual(result.matchingNotices, []);
  assert.deepEqual(result.otherNotices, []);
  assert.equal(result.section, null);

  const html = renderNodes(result.view.body);
  assert.match(html, /never checked/i);
  assert.match(html, /No saved check is available\./);
});

test("single matching notice is not repeated in an extra section", () => {
  const only = makeNotice({
    version: null,
    state: "withdrawn",
    reason: "Only applicable withdrawal reason.",
  });

  const result = run([only]);

  assert.equal(result.matchingNotices.length, 1);
  assert.equal(result.otherNotices.length, 0);
  assert.equal(result.section, null);

  const html = renderNodes(result.view.body);
  const reasonCount =
    html.match(/Only applicable withdrawal reason\./g)?.length ?? 0;
  assert.equal(reasonCount, 1);
  assert.doesNotMatch(html, /All applicable belt notices/);
});

test("rendered text sanitizes control characters, escapes HTML, and isolates RTL text", () => {
  const first = makeNotice({
    belt: "research",
    version: null,
    state: "withdrawn",
    reason: "Unsafe <script>alert(1)</script>\u202e\nline",
    at: "2026-12-28T09:00:00.000Z",
  });
  const second = makeNotice({
    belt: "research",
    version: "1.2.0",
    state: "on-hold",
    reason: "ملاحظة \u0007 إضافية",
    at: "2026-12-28T09:00:00.000Z",
  });

  const result = run([first, second]);
  assert.ok(result.section !== null);

  const pageHtml = renderPage(result.view);
  assert.doesNotMatch(pageHtml, /<script>alert\(1\)<\/script>/);
  assert.match(pageHtml, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(pageHtml, /\u202e/);
  assert.doesNotMatch(pageHtml, /\u0007/);
  assert.match(pageHtml, /dir="auto"/);
});
