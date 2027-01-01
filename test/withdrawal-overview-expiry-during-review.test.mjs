import test from "node:test";
import assert from "node:assert/strict";
import { readBeltNotices } from "../packages/core/src/belt-notices.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import {
  applyWithdrawalOverviewSnapshot,
  openWithdrawalOverview,
  transitionWithdrawalOverview,
} from "../packages/picker/src/withdrawal-overview-expiry-during-review.ts";

const DAY = 24 * 60 * 60 * 1000;
const MAX_AGE_MS = 3 * DAY;
const CHECKED_AT = "2026-12-27T10:00:00.000Z";
const CHECKED_MS = Date.parse(CHECKED_AT);
const JUST_BEFORE_EXPIRY = new Date(CHECKED_MS + MAX_AGE_MS);
const JUST_AFTER_EXPIRY = new Date(CHECKED_MS + MAX_AGE_MS + 1);
const LATER_CHECKED_AT = "2026-12-30T11:00:00.000Z";
const LATER_NOW = new Date("2026-12-30T12:00:00.000Z");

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

function makeList(notices, generated_at = CHECKED_AT) {
  return readBeltNotices({ format_version: 1, generated_at, notices });
}

function makeNotice(overrides = {}) {
  return {
    belt: "starter",
    version: "1.2.0",
    state: "withdrawn",
    reason: "A synthetic security issue was confirmed.",
    at: "2026-12-26T08:00:00.000Z",
    ...overrides,
  };
}

function makeEntries() {
  return [
    makeEntry("saved-starter-120", "saved", "starter", "1.2.0"),
    makeEntry("imported-helper-100", "imported", "helper", "1.0.0"),
    makeEntry("saved-unchecked-300", "saved", "unchecked", "3.0.0"),
  ];
}

test("review opened just before expiry and revisited afterward announces staleness and retains reason", () => {
  let current = new Date(JUST_BEFORE_EXPIRY.getTime());
  const clock = () => new Date(current.getTime());

  const initial = openWithdrawalOverview({
    entries: makeEntries(),
    saved: {
      list: makeList([
        makeNotice({
          belt: "starter",
          version: "1.2.0",
          reason: "Confirmed synthetic key leak.",
        }),
      ]),
      checkedAt: CHECKED_AT,
    },
    maxAgeMs: MAX_AGE_MS,
    clock,
  });

  assert.equal(initial.screen.stage, "overview");
  assert.equal(initial.screen.snapshotStatus, "current");
  assert.equal(initial.screen.stale, false);
  assert.equal(initial.becameStale, false);
  assert.deepEqual(initial.screen.counts, {
    total: 3,
    warn: 1,
    unknown: 0,
    clear: 2,
  });
  assert.match(
    renderNodes(initial.body),
    /Last checked: 2026-12-27T10:00:00\.000Z/,
  );

  // Enter details at exact expiry boundary (still fresh under existing age rules).
  const detailFresh = transitionWithdrawalOverview(
    initial,
    { action: ["open-notice-review"], entry: ["saved-starter-120"] },
    clock,
  );
  assert.equal(detailFresh.screen.stage, "notice-review");
  assert.equal(detailFresh.screen.entryId, "saved-starter-120");
  assert.equal(detailFresh.becameStale, false);
  const detailFreshHtml = renderNodes(detailFresh.body);
  assert.match(detailFreshHtml, /Confirmed synthetic key leak\./);
  assert.match(detailFreshHtml, /Last checked: 2026-12-27T10:00:00\.000Z/);
  assert.doesNotMatch(detailFreshHtml, /value="load-items"/);
  assert.doesNotMatch(detailFreshHtml, /value="review-notice"/);

  // Clock advances 1 ms past maxAgeMs while details are open, with no new list arriving.
  current = new Date(JUST_AFTER_EXPIRY.getTime());

  // Returning to overview recomputes freshness and announces staleness.
  const returnedStale = transitionWithdrawalOverview(
    detailFresh,
    { action: ["back-to-overview"] },
    clock,
  );
  assert.equal(returnedStale.screen.stage, "overview");
  assert.equal(returnedStale.screen.snapshotStatus, "stale");
  assert.equal(returnedStale.screen.stale, true);
  assert.equal(returnedStale.becameStale, true);
  assert.deepEqual(returnedStale.staleEntryIds, [
    "saved-starter-120",
    "imported-helper-100",
    "saved-unchecked-300",
  ]);
  assert.deepEqual(returnedStale.screen.counts, {
    total: 3,
    warn: 1,
    unknown: 2,
    clear: 0,
  });
  assert.match(returnedStale.announcement, /became stale/i);
  assert.match(returnedStale.announcement, /2026-12-27T10:00:00\.000Z/);

  const returnedHtml = renderNodes(returnedStale.body);
  assert.match(returnedHtml, /Previous assessment became stale/);
  assert.match(returnedHtml, /Last checked: 2026-12-27T10:00:00\.000Z/);
  assert.match(returnedHtml, /Confirmed synthetic key leak\./);
  assert.match(returnedHtml, /Unknown \(not clear: saved list is stale\)/);

  // Revisiting details after expiry retains the original reason and shows stale last check date.
  const detailStale = transitionWithdrawalOverview(
    returnedStale,
    { action: ["open-notice-review"], entry: ["saved-starter-120"] },
    clock,
  );
  assert.equal(detailStale.screen.stage, "notice-review");
  assert.equal(detailStale.becameStale, false);
  const detailStaleHtml = renderNodes(detailStale.body);
  assert.match(detailStaleHtml, /Confirmed synthetic key leak\./);
  assert.match(
    detailStaleHtml,
    /2026-12-27T10:00:00\.000Z \(saved result is stale\)/,
  );

  // Cancel review does not load or approve anything and keeps the last check date visible.
  const cancelled = transitionWithdrawalOverview(
    detailStale,
    { action: ["cancel-notice"], entry: ["saved-starter-120"] },
    clock,
  );
  assert.equal(cancelled.screen.stage, "cancelled");
  const cancelledHtml = renderNodes(cancelled.body);
  assert.match(cancelledHtml, /Cancelled\. No belt was loaded or approved\./);
  assert.match(cancelledHtml, /Last checked: 2026-12-27T10:00:00\.000Z/);

  // Later fresh snapshot arrives externally and restores current status.
  current = new Date(LATER_NOW.getTime());
  const refreshed = applyWithdrawalOverviewSnapshot(
    cancelled,
    {
      list: makeList(
        [
          makeNotice({
            belt: "starter",
            version: "1.2.0",
            reason: "Confirmed synthetic key leak.",
          }),
        ],
        LATER_CHECKED_AT,
      ),
      checkedAt: LATER_CHECKED_AT,
    },
    clock,
  );
  assert.equal(refreshed.screen.stage, "overview");
  assert.equal(refreshed.screen.snapshotStatus, "current");
  assert.equal(refreshed.screen.stale, false);
  assert.equal(refreshed.becameStale, false);
  assert.equal(refreshed.screen.lastChecked, LATER_CHECKED_AT);
  assert.deepEqual(refreshed.screen.counts, {
    total: 3,
    warn: 1,
    unknown: 0,
    clear: 2,
  });
  const refreshedHtml = renderNodes(refreshed.body);
  assert.match(refreshedHtml, /Last checked: 2026-12-30T11:00:00\.000Z/);
  assert.doesNotMatch(refreshedHtml, /Previous assessment became stale/);
});

test("entering details after expiry announces staleness even when belt and version are unchanged", () => {
  let current = new Date(JUST_BEFORE_EXPIRY.getTime());
  const clock = () => new Date(current.getTime());

  const initial = openWithdrawalOverview({
    entries: makeEntries(),
    saved: {
      list: makeList([
        makeNotice({
          belt: "starter",
          version: "1.2.0",
          reason: "Original withdrawal reason.",
        }),
      ]),
      checkedAt: CHECKED_AT,
    },
    maxAgeMs: MAX_AGE_MS,
    clock,
  });
  assert.equal(initial.screen.stale, false);

  // Expire while sitting on the overview, then open details for the same belt/version.
  current = new Date(JUST_AFTER_EXPIRY.getTime());
  const detail = transitionWithdrawalOverview(
    initial,
    { action: ["open-notice-review"], entry: ["saved-starter-120"] },
    clock,
  );
  assert.equal(detail.screen.stage, "notice-review");
  assert.equal(detail.becameStale, true);
  assert.match(
    detail.announcement,
    /Previous assessment became stale for starter \(1\.2\.0\)/,
  );
  assert.match(
    detail.announcement,
    /Original reason retained: Original withdrawal reason\./,
  );
  assert.match(detail.announcement, /Last checked: 2026-12-27T10:00:00\.000Z/);
  assert.match(renderNodes(detail.body), /Original withdrawal reason\./);
});

test("cancelling a review after expiry announces staleness without loading", () => {
  let current = new Date(JUST_BEFORE_EXPIRY.getTime());
  const clock = () => new Date(current.getTime());

  const initial = openWithdrawalOverview({
    entries: makeEntries(),
    saved: {
      list: makeList([makeNotice({ belt: "starter", version: "1.2.0" })]),
      checkedAt: CHECKED_AT,
    },
    maxAgeMs: MAX_AGE_MS,
    clock,
  });
  const detail = transitionWithdrawalOverview(
    initial,
    { action: ["open-notice-review"], entry: ["saved-starter-120"] },
    clock,
  );
  assert.equal(detail.screen.stage, "notice-review");

  current = new Date(JUST_AFTER_EXPIRY.getTime());
  const cancelled = transitionWithdrawalOverview(
    detail,
    { action: ["cancel-notice"], entry: ["saved-starter-120"] },
    clock,
  );
  assert.equal(cancelled.screen.stage, "cancelled");
  assert.equal(cancelled.becameStale, true);
  assert.match(cancelled.announcement, /Previous assessment became stale/i);
  assert.match(cancelled.announcement, /No belt was loaded or approved/);
});

test("missing snapshot treats entries as unchecked unknown and refuses detail navigation", () => {
  const clock = () => new Date(JUST_BEFORE_EXPIRY.getTime());
  const initial = openWithdrawalOverview({
    entries: makeEntries(),
    saved: null,
    maxAgeMs: MAX_AGE_MS,
    clock,
  });

  assert.equal(initial.screen.snapshotStatus, "missing");
  assert.equal(initial.screen.stale, true);
  assert.equal(initial.screen.lastChecked, null);
  assert.deepEqual(initial.screen.counts, {
    total: 3,
    warn: 0,
    unknown: 3,
    clear: 0,
  });

  const refused = transitionWithdrawalOverview(
    initial,
    { action: ["open-notice-review"], entry: ["saved-unchecked-300"] },
    clock,
  );
  assert.equal(refused.screen.stage, "overview");
  assert.equal(refused.becameStale, false);
});

test("future checkedAt is treated as stale under existing age rules", () => {
  const futureChecked = "2026-12-30T14:00:00.000Z";
  const clock = () => new Date("2026-12-30T12:00:00.000Z");

  const state = openWithdrawalOverview({
    entries: makeEntries(),
    saved: {
      list: makeList([makeNotice()], futureChecked),
      checkedAt: futureChecked,
    },
    maxAgeMs: MAX_AGE_MS,
    clock,
  });
  assert.equal(state.screen.snapshotStatus, "stale");
  assert.equal(state.screen.stale, true);
  assert.equal(state.screen.counts.warn, 1);
  assert.equal(state.screen.counts.unknown, 2);
});

test("staleness announcement explains replacement, removal, and clock rollback accurately", () => {
  const start = new Date("2026-12-30T12:00:00.000Z");
  let current = new Date(start);
  const clock = () => new Date(current);
  const saved = {
    list: makeList([makeNotice()], "2026-12-30T12:00:00.000Z"),
    checkedAt: "2026-12-30T12:00:00.000Z",
  };
  const initial = openWithdrawalOverview({
    entries: makeEntries(),
    saved,
    maxAgeMs: 60_000,
    clock,
  });

  const replacement = applyWithdrawalOverviewSnapshot(
    initial,
    {
      list: makeList(
        [makeNotice({ reason: "Replacement list." })],
        "2026-12-30T12:01:00.000Z",
      ),
      checkedAt: "2026-12-30T12:01:00.000Z",
    },
    clock,
  );
  assert.equal(replacement.screen.snapshotStatus, "stale");
  assert.match(
    replacement.announcement,
    /current saved notice list is out of date/i,
  );
  assert.doesNotMatch(
    replacement.announcement,
    /aged past the freshness limit/i,
  );

  const removed = applyWithdrawalOverviewSnapshot(initial, null, clock);
  assert.equal(removed.screen.snapshotStatus, "missing");
  assert.match(
    removed.announcement,
    /saved notice list is no longer available/i,
  );
  assert.doesNotMatch(removed.announcement, /aged past the freshness limit/i);

  current = new Date("2026-12-30T11:59:00.000Z");
  const rolledBack = transitionWithdrawalOverview(
    initial,
    { action: ["back-to-overview"] },
    clock,
  );
  assert.equal(rolledBack.screen.snapshotStatus, "stale");
  assert.match(
    rolledBack.announcement,
    /current saved notice list is out of date/i,
  );
  assert.doesNotMatch(
    rolledBack.announcement,
    /aged past the freshness limit/i,
  );
});

test("refuses unauthorized or malformed actions without side effects", () => {
  const clock = () => new Date(JUST_BEFORE_EXPIRY.getTime());
  const saved = {
    list: makeList([makeNotice({ belt: "starter", version: "1.2.0" })]),
    checkedAt: CHECKED_AT,
  };
  const initial = openWithdrawalOverview({
    entries: makeEntries(),
    saved,
    maxAgeMs: MAX_AGE_MS,
    clock,
  });

  for (const values of [
    { action: ["open-notice-review"], entry: ["imported-helper-100"] },
    { action: ["open-notice-review"], entry: ["missing-id"] },
    { action: ["open-notice-review"], entry: ["a", "b"] },
    { action: ["cancel-notice"], entry: ["saved-starter-120"] },
    { action: ["review-notice"], entry: ["saved-starter-120"] },
    { action: ["load-items"], entry: ["saved-starter-120"] },
    { action: ["approve"], entry: ["saved-starter-120"] },
  ]) {
    const next = transitionWithdrawalOverview(initial, values, clock);
    assert.equal(next.screen.stage, "overview");
    assert.equal(next.screen.counts.warn, 1);
    assert.equal(next.screen.counts.clear, 2);
  }

  // Wrong entry on cancel-notice while reviewing returns to overview safely.
  const detail = transitionWithdrawalOverview(
    initial,
    { action: ["open-notice-review"], entry: ["saved-starter-120"] },
    clock,
  );
  const wrongCancel = transitionWithdrawalOverview(
    detail,
    { action: ["cancel-notice"], entry: ["imported-helper-100"] },
    clock,
  );
  assert.equal(wrongCancel.screen.stage, "overview");
});

test("copies caller snapshot on open and validates clock and age inputs", () => {
  const list = makeList([makeNotice({ belt: "starter", version: "1.2.0" })]);
  const saved = { list, checkedAt: CHECKED_AT };
  const clock = () => new Date(JUST_BEFORE_EXPIRY.getTime());

  const state = openWithdrawalOverview({
    entries: makeEntries(),
    saved,
    maxAgeMs: MAX_AGE_MS,
    clock,
  });

  // Mutating caller-owned objects must not affect the open overview state.
  list.notices[0].reason = "Mutated reason";
  saved.checkedAt = "2020-01-01T00:00:00.000Z";

  const detail = transitionWithdrawalOverview(
    state,
    { action: ["open-notice-review"], entry: ["saved-starter-120"] },
    clock,
  );
  const html = renderNodes(detail.body);
  assert.match(html, /A synthetic security issue was confirmed\./);
  assert.doesNotMatch(html, /Mutated reason/);
  assert.match(html, /2026-12-27T10:00:00\.000Z/);

  assert.throws(
    () =>
      openWithdrawalOverview({
        entries: makeEntries(),
        saved: null,
        maxAgeMs: MAX_AGE_MS,
        clock: /** @type {any} */ (null),
      }),
    TypeError,
  );
  assert.throws(
    () =>
      openWithdrawalOverview({
        entries: makeEntries(),
        saved: null,
        maxAgeMs: 0,
        clock,
      }),
    TypeError,
  );
  assert.throws(
    () =>
      openWithdrawalOverview({
        entries: makeEntries(),
        saved: null,
        maxAgeMs: MAX_AGE_MS,
        clock: () => new Date("invalid"),
      }),
    TypeError,
  );
});

test("strips control and direction characters in stale announcements and views", () => {
  let current = new Date(JUST_BEFORE_EXPIRY.getTime());
  const clock = () => new Date(current.getTime());

  const initial = openWithdrawalOverview({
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
      checkedAt: CHECKED_AT,
    },
    maxAgeMs: MAX_AGE_MS,
    clock,
  });

  current = new Date(JUST_AFTER_EXPIRY.getTime());
  const detail = transitionWithdrawalOverview(
    initial,
    { action: ["open-notice-review"], entry: ["unsafe-1"] },
    clock,
  );
  const combined = `${detail.view.title} ${renderNodes(detail.body)} ${detail.announcement}`;
  assert.doesNotMatch(combined, /[\p{Cc}\p{Cf}\u2028\u2029]/u);
});
