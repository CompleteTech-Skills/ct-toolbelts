import test from "node:test";
import assert from "node:assert/strict";
import { readBeltNotices } from "../packages/core/src/belt-notices.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import {
  libraryNoticeOverview,
  readLibraryNoticeOverviewAction,
} from "../packages/picker/src/library-notice-overview.ts";

const NOW = new Date("2026-12-30T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const MAX_AGE_MS = 3 * DAY;
const FRESH_CHECKED_AT = "2026-12-29T10:00:00.000Z";
const STALE_CHECKED_AT = "2026-12-20T10:00:00.000Z";

const warning = describeScore(
  { display: "10", level: "good" },
  { estimate: false, personPresent: true },
);

function makeBelt(requestId, name) {
  return {
    requestId,
    name,
    description: "Synthetic belt details.",
    warning,
    items: [
      {
        id: `${requestId}-skill`,
        kind: "skill",
        name: "Writer",
        provider: "Example",
        trust: "community",
        tokens: 10,
      },
    ],
  };
}

function makeEntry(id, source, beltName, version) {
  return {
    id,
    source,
    beltName,
    version,
    belt: makeBelt(`req-${id}`, `${beltName} ${version}`),
  };
}

function makeList(notices, generated_at = "2026-12-29T09:00:00.000Z") {
  return readBeltNotices({ format_version: 1, generated_at, notices });
}

function makeNotice(overrides = {}) {
  return {
    belt: "starter",
    version: "1.2.0",
    state: "withdrawn",
    reason: "A synthetic security issue was confirmed.",
    at: "2026-12-28T08:00:00.000Z",
    ...overrides,
  };
}

test("mixed library shows saved and imported belts, last check date, and counts without load controls", () => {
  const input = {
    entries: [
      makeEntry("saved-starter-120", "saved", "starter", "1.2.0"),
      makeEntry("imported-helper-100", "imported", "helper", "1.0.0"),
      makeEntry("saved-hold-200", "saved", "hold-belt", "2.0.0"),
    ],
    saved: {
      list: makeList([
        makeNotice({ belt: "starter", version: "1.2.0", state: "withdrawn" }),
        makeNotice({
          belt: "hold-belt",
          version: null,
          state: "on-hold",
          reason: "Pending maintainer review.",
        }),
      ]),
      checkedAt: FRESH_CHECKED_AT,
    },
    now: NOW,
    maxAgeMs: MAX_AGE_MS,
  };

  const overview = libraryNoticeOverview(input);
  const html = renderNodes(overview.body);

  assert.equal(overview.stage, "overview");
  assert.equal(overview.snapshotStatus, "current");
  assert.equal(overview.stale, false);
  assert.equal(overview.lastChecked, FRESH_CHECKED_AT);
  assert.equal(overview.evaluatedAt, NOW.toISOString());
  assert.deepEqual(overview.counts, {
    total: 3,
    warn: 2,
    unknown: 0,
    clear: 1,
  });

  assert.match(html, /Last checked: 2026-12-29T10:00:00\.000Z/);
  assert.match(html, /Checked as of: 2026-12-30T12:00:00\.000Z/);
  assert.match(html, /starter \(1\.2\.0\).*Saved.*Warning: withdrawn/);
  assert.match(html, /helper \(1\.0\.0\).*Imported.*Clear/);
  assert.match(html, /hold-belt \(2\.0\.0\).*Saved.*Warning: on hold/);
  assert.match(html, /Applies to all versions/);
  assert.match(html, /read-only/i);
  assert.doesNotMatch(html, /name="action" value="load-items"/);
  assert.doesNotMatch(html, /name="confirmed"/);
});

test("navigates from a named warning to the existing review screen and back", () => {
  const input = {
    entries: [
      makeEntry("saved-starter-120", "saved", "starter", "1.2.0"),
      makeEntry("imported-helper-100", "imported", "helper", "1.0.0"),
    ],
    saved: {
      list: makeList([
        makeNotice({
          belt: "starter",
          version: "1.2.0",
          reason: "Full synthetic withdrawal explanation.",
        }),
      ]),
      checkedAt: FRESH_CHECKED_AT,
    },
    now: NOW,
    maxAgeMs: MAX_AGE_MS,
  };

  const detail = readLibraryNoticeOverviewAction(
    { action: ["open-notice-review"], entry: ["saved-starter-120"] },
    input,
  );
  assert.equal(detail.stage, "notice-review");
  assert.equal(detail.entryId, "saved-starter-120");
  assert.equal(detail.review.stage, "notice-review");

  const detailHtml = renderNodes(detail.body);
  assert.match(detailHtml, /<h2>starter \(1\.2\.0\) is withdrawn/);
  assert.match(detailHtml, /Full synthetic withdrawal explanation\./);
  assert.match(detailHtml, /Notice issued: 2026-12-28T08:00:00\.000Z/);
  assert.match(detailHtml, /Last checked: 2026-12-29T10:00:00\.000Z/);
  assert.match(detailHtml, /Back to notice overview/);
  assert.match(detailHtml, /value="back-to-overview"/);
  assert.doesNotMatch(detailHtml, /value="(?:review-notice|cancel-notice)"/);

  const back = readLibraryNoticeOverviewAction(
    { action: ["back-to-overview"] },
    input,
  );
  assert.equal(back.stage, "overview");
  assert.deepEqual(back.counts, { total: 2, warn: 1, unknown: 0, clear: 1 });

  for (const values of [
    { action: ["open-notice-review"], entry: ["imported-helper-100"] },
    { action: ["open-notice-review"], entry: ["missing-id"] },
    { action: ["open-notice-review"], entry: ["a", "b"] },
    { action: ["review-notice"], request: ["req-saved-starter-120"] },
    { action: ["load-items"], request: ["req-saved-starter-120"] },
    { action: ["cancel-notice"], request: ["req-saved-starter-120"] },
  ]) {
    const refused = readLibraryNoticeOverviewAction(values, input);
    assert.equal(refused.stage, "overview");
  }
});

test("missing snapshot marks every belt unknown and distinguishes unknown from clear", () => {
  const input = {
    entries: [
      makeEntry("saved-starter-120", "saved", "starter", "1.2.0"),
      makeEntry("imported-helper-100", "imported", "helper", "1.0.0"),
    ],
    saved: null,
    now: NOW,
    maxAgeMs: MAX_AGE_MS,
  };

  const overview = libraryNoticeOverview(input);
  const html = renderNodes(overview.body);

  assert.equal(overview.snapshotStatus, "missing");
  assert.equal(overview.lastChecked, null);
  assert.equal(overview.stale, true);
  assert.deepEqual(overview.counts, {
    total: 2,
    warn: 0,
    unknown: 2,
    clear: 0,
  });
  assert.match(html, /No saved notice snapshot is available/);
  assert.match(html, /Last checked: never/);
  assert.match(html, /unknown, not clear/i);
  assert.doesNotMatch(html, /value="open-notice-review"/);
});

test("stale snapshot preserves known warnings and marks unmatched belts unknown instead of clear", () => {
  const input = {
    entries: [
      makeEntry("saved-starter-120", "saved", "starter", "1.2.0"),
      makeEntry("saved-starter-200", "saved", "starter", "2.0.0"),
    ],
    saved: {
      list: makeList([makeNotice({ belt: "starter", version: "1.2.0" })]),
      checkedAt: STALE_CHECKED_AT,
    },
    now: NOW,
    maxAgeMs: MAX_AGE_MS,
  };

  const overview = libraryNoticeOverview(input);
  const html = renderNodes(overview.body);

  assert.equal(overview.snapshotStatus, "stale");
  assert.equal(overview.stale, true);
  assert.equal(overview.lastChecked, STALE_CHECKED_AT);
  assert.deepEqual(overview.counts, {
    total: 2,
    warn: 1,
    unknown: 1,
    clear: 0,
  });

  assert.equal(overview.rows[0].noticeCheck.status, "warn");
  assert.equal(overview.rows[0].noticeCheck.stale, true);
  assert.equal(overview.rows[1].noticeCheck.status, "unknown");
  assert.equal(overview.rows[1].noticeCheck.stale, true);

  assert.match(
    html,
    /Last checked: 2026-12-20T10:00:00\.000Z \(saved snapshot is out of date\)/,
  );
  assert.match(html, /Warning: withdrawn \(saved list is stale\)/);
  assert.match(html, /Unknown \(not clear: saved list is stale\)/);
});

test("preserves separate versions, targeted withdrawals, belt-wide notices, and duplicate saved/imported entries", () => {
  const input = {
    entries: [
      makeEntry("saved-starter-120", "saved", "starter", "1.2.0"),
      makeEntry("imported-starter-120", "imported", "starter", "1.2.0"),
      makeEntry("saved-starter-200", "saved", "starter", "2.0.0"),
      makeEntry("saved-wide-100", "saved", "wide", "1.0.0"),
      makeEntry("imported-wide-200", "imported", "wide", "2.0.0"),
    ],
    saved: {
      list: makeList([
        makeNotice({ belt: "starter", version: "1.2.0", state: "withdrawn" }),
        makeNotice({
          belt: "wide",
          version: null,
          state: "withdrawn",
          reason: "All versions affected.",
        }),
      ]),
      checkedAt: FRESH_CHECKED_AT,
    },
    now: NOW,
    maxAgeMs: MAX_AGE_MS,
  };

  const overview = libraryNoticeOverview(input);
  assert.equal(overview.rows.length, 5);
  assert.deepEqual(
    overview.rows.map((row) => [
      row.id,
      row.beltName,
      row.version,
      row.source,
      row.noticeCheck.status,
    ]),
    [
      ["saved-starter-120", "starter", "1.2.0", "saved", "warn"],
      ["imported-starter-120", "starter", "1.2.0", "imported", "warn"],
      ["saved-starter-200", "starter", "2.0.0", "saved", "clear"],
      ["saved-wide-100", "wide", "1.0.0", "saved", "warn"],
      ["imported-wide-200", "wide", "2.0.0", "imported", "warn"],
    ],
  );
});

test("uses one supplied time for the whole view and validates boundary conditions", () => {
  const exactNow = new Date(Date.parse(FRESH_CHECKED_AT) + MAX_AGE_MS);
  const oneMsLate = new Date(Date.parse(FRESH_CHECKED_AT) + MAX_AGE_MS + 1);
  const entries = [makeEntry("saved-helper-100", "saved", "helper", "1.0.0")];
  const saved = { list: makeList([]), checkedAt: FRESH_CHECKED_AT };

  const current = libraryNoticeOverview({
    entries,
    saved,
    now: exactNow,
    maxAgeMs: MAX_AGE_MS,
  });
  assert.equal(current.snapshotStatus, "current");
  assert.equal(current.rows[0].noticeCheck.status, "clear");

  const stale = libraryNoticeOverview({
    entries,
    saved,
    now: oneMsLate,
    maxAgeMs: MAX_AGE_MS,
  });
  assert.equal(stale.snapshotStatus, "stale");
  assert.equal(stale.rows[0].noticeCheck.status, "unknown");

  assert.throws(
    () =>
      libraryNoticeOverview({
        entries,
        saved,
        now: new Date("invalid"),
        maxAgeMs: MAX_AGE_MS,
      }),
    TypeError,
  );
  assert.throws(
    () =>
      libraryNoticeOverview({
        entries,
        saved,
        now: NOW,
        maxAgeMs: 0,
      }),
    TypeError,
  );
  assert.throws(
    () =>
      libraryNoticeOverview({
        entries: [
          makeEntry("dup", "saved", "helper", "1.0.0"),
          makeEntry("dup", "imported", "helper", "2.0.0"),
        ],
        saved,
        now: NOW,
        maxAgeMs: MAX_AGE_MS,
      }),
    TypeError,
  );
  assert.throws(
    () =>
      libraryNoticeOverview({
        entries: [],
        saved: {
          list: {
            format_version: 99,
            generated_at: FRESH_CHECKED_AT,
            notices: [],
          },
          checkedAt: FRESH_CHECKED_AT,
        },
        now: NOW,
        maxAgeMs: MAX_AGE_MS,
      }),
    TypeError,
  );
});

test("handles empty library cleanly", () => {
  const overview = libraryNoticeOverview({
    entries: [],
    saved: { list: makeList([]), checkedAt: FRESH_CHECKED_AT },
    now: NOW,
    maxAgeMs: MAX_AGE_MS,
  });
  assert.deepEqual(overview.counts, {
    total: 0,
    warn: 0,
    unknown: 0,
    clear: 0,
  });
  assert.match(renderNodes(overview.body), /No saved or imported belts/);
});

test("strips control and direction characters in overview and detail views", () => {
  const input = {
    entries: [
      makeEntry("unsafe-1", "saved", "re\u202Esearch\nteam", "1.2\u2066.0"),
    ],
    saved: {
      list: makeList([
        makeNotice({
          belt: "re\u202Esearch\nteam",
          version: "1.2\u2066.0",
          reason: "Safe\u202Egnisraw\nline2",
        }),
      ]),
      checkedAt: FRESH_CHECKED_AT,
    },
    now: NOW,
    maxAgeMs: MAX_AGE_MS,
  };

  const overview = libraryNoticeOverview(input);
  const overviewCombined = `${overview.view.title} ${renderNodes(overview.body)} ${overview.view.announcement}`;
  assert.doesNotMatch(overviewCombined, /[\p{Cc}\p{Cf}\u2028\u2029]/u);

  const detail = readLibraryNoticeOverviewAction(
    { action: ["open-notice-review"], entry: ["unsafe-1"] },
    input,
  );
  const detailCombined = `${detail.view.title} ${renderNodes(detail.body)} ${detail.view.announcement}`;
  assert.doesNotMatch(detailCombined, /[\p{Cc}\p{Cf}\u2028\u2029]/u);
});
