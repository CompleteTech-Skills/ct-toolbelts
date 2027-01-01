import test from "node:test";
import assert from "node:assert/strict";
import { readBeltNotices } from "../packages/core/src/belt-notices.ts";
import {
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import { announceWithdrawalOfflineDate } from "../packages/picker/src/withdrawal-offline-date-announcement.ts";

const NOW = new Date("2026-12-30T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const MAX_AGE_MS = 3 * DAY;
const CHECKED_AT = "2026-12-29T10:00:00.000Z";
const OLD_CHECKED_AT = "2026-12-20T10:00:00.000Z";
const LATER_CHECKED_AT = "2026-12-30T11:30:00.000Z";
const ISSUED_AT = "2026-12-28T08:00:00.000Z";

function makeList(notices, generatedAt = "2026-12-29T09:00:00.000Z") {
  return readBeltNotices({
    format_version: 1,
    generated_at: generatedAt,
    notices,
  });
}

function makeNotice(overrides = {}) {
  return {
    belt: "starter",
    version: "1.2.0",
    state: "withdrawn",
    reason: "A synthetic revision issue.",
    at: ISSUED_AT,
    ...overrides,
  };
}

function makeEntry(id, source, version, beltName = "starter") {
  return { id, source, beltName, version };
}

function countOccurrences(haystack, needle) {
  let count = 0;
  let offset = 0;
  while (true) {
    const index = haystack.indexOf(needle, offset);
    if (index === -1) return count;
    count += 1;
    offset = index + needle.length;
  }
}

test("announces the saved check date once for two versions of the same belt and keeps reason and scope visible", () => {
  const result = announceWithdrawalOfflineDate({
    entries: [
      makeEntry("saved-old", "saved", "1.2.0"),
      makeEntry("imported-old", "imported", "1.2.0"),
      makeEntry("saved-current", "saved", "2.0.0"),
    ],
    saved: {
      list: makeList([makeNotice()]),
      checkedAt: CHECKED_AT,
    },
    now: NOW,
    maxAgeMs: MAX_AGE_MS,
  });

  assert.equal(result.snapshotStatus, "current");
  assert.equal(result.stale, false);
  assert.equal(result.lastChecked, CHECKED_AT);
  assert.equal(result.evaluatedAt, NOW.toISOString());
  assert.deepEqual(result.counts, {
    total: 3,
    affected: 2,
    warn: 2,
    unknown: 0,
    clear: 1,
  });
  assert.deepEqual(
    result.affectedRows.map((row) => [
      row.id,
      row.source,
      row.version,
      row.scope,
    ]),
    [
      ["saved-old", "saved", "1.2.0", "version"],
      ["imported-old", "imported", "1.2.0", "version"],
    ],
  );

  assert.equal(countOccurrences(result.announcement, CHECKED_AT), 1);
  assert.match(result.announcement, /saved starter 1\.2\.0/i);
  assert.match(result.announcement, /imported starter 1\.2\.0/i);
  assert.doesNotMatch(result.announcement, /starter 2\.0\.0/);
  assert.equal(result.view.announcement, result.announcement);

  const update = renderUpdate(result.view);
  assert.equal(countOccurrences(update.main, CHECKED_AT), 1);
  assert.equal(countOccurrences(update.main, "A synthetic revision issue."), 2);
  assert.equal(countOccurrences(update.main, "Version 1.2.0 only"), 2);
  assert.match(update.main, /You can still decide/);
  assert.match(update.main, /does not refresh, load, or hold/i);

  const page = renderPage(result.view);
  assert.match(page, /aria-live="polite" aria-atomic="true"/);
});

test("whole-belt notice identifies every saved and imported copy as whole belt with reason visible", () => {
  const result = announceWithdrawalOfflineDate({
    entries: [
      makeEntry("saved-v1", "saved", "1.0.0", "maintenance"),
      makeEntry("imported-v2", "imported", "2.4.0", "maintenance"),
    ],
    saved: {
      list: makeList([
        makeNotice({
          belt: "maintenance",
          version: null,
          state: "on-hold",
          reason: "Pending review across the belt.",
        }),
      ]),
      checkedAt: CHECKED_AT,
    },
    now: NOW,
    maxAgeMs: MAX_AGE_MS,
  });

  assert.equal(result.counts.affected, 2);
  assert.equal(countOccurrences(result.announcement, CHECKED_AT), 1);
  assert.match(
    result.announcement,
    /saved maintenance 1\.0\.0 \(on hold, whole belt\)/i,
  );
  assert.match(
    result.announcement,
    /imported maintenance 2\.4\.0 \(on hold, whole belt\)/i,
  );

  const update = renderUpdate(result.view);
  assert.equal(
    countOccurrences(update.main, "Whole belt (applies to all versions)"),
    2,
  );
  assert.equal(
    countOccurrences(update.main, "Pending review across the belt."),
    2,
  );
  assert.match(update.main, /You can still decide/);
});

test("expired saved list retains matching notices, marks the result stale, and announces the old check date once", () => {
  const result = announceWithdrawalOfflineDate({
    entries: [
      makeEntry("saved-old", "saved", "1.2.0"),
      makeEntry("imported-current", "imported", "2.0.0"),
    ],
    saved: {
      list: makeList([makeNotice()]),
      checkedAt: OLD_CHECKED_AT,
    },
    now: NOW,
    maxAgeMs: MAX_AGE_MS,
  });

  assert.equal(result.snapshotStatus, "stale");
  assert.equal(result.stale, true);
  assert.equal(result.lastChecked, OLD_CHECKED_AT);
  assert.deepEqual(result.counts, {
    total: 2,
    affected: 1,
    warn: 1,
    unknown: 1,
    clear: 0,
  });
  assert.equal(countOccurrences(result.announcement, OLD_CHECKED_AT), 1);
  assert.match(result.announcement, /out of date/i);
  assert.match(
    result.announcement,
    /saved starter 1\.2\.0 \(withdrawn, version only\)/i,
  );
  assert.match(result.announcement, /1 copy unknown, not clear/i);

  const update = renderUpdate(result.view);
  assert.equal(countOccurrences(update.main, OLD_CHECKED_AT), 1);
  assert.match(update.main, /A synthetic revision issue\./);
  assert.match(update.main, /Version 1\.2\.0 only/);
  assert.match(update.main, /Unknown \(not clear: saved list is out of date\)/);
});

test("distinguishes missing cache from a dated stale result when there are no matching notices", () => {
  const entries = [
    makeEntry("saved-a", "saved", "1.0.0"),
    makeEntry("imported-b", "imported", "2.0.0"),
  ];

  const missing = announceWithdrawalOfflineDate({
    entries,
    saved: null,
    now: NOW,
    maxAgeMs: MAX_AGE_MS,
  });
  assert.equal(missing.snapshotStatus, "missing");
  assert.equal(missing.stale, true);
  assert.equal(missing.lastChecked, null);
  assert.equal(missing.counts.affected, 0);
  assert.equal(missing.counts.unknown, 2);
  assert.match(missing.announcement, /no saved check date is available/i);
  assert.match(missing.announcement, /unknown, not clear/i);
  assert.doesNotMatch(missing.announcement, /last checked on/i);

  const datedStale = announceWithdrawalOfflineDate({
    entries,
    saved: {
      list: makeList([]),
      checkedAt: OLD_CHECKED_AT,
    },
    now: NOW,
    maxAgeMs: MAX_AGE_MS,
  });
  assert.equal(datedStale.snapshotStatus, "stale");
  assert.equal(datedStale.stale, true);
  assert.equal(datedStale.lastChecked, OLD_CHECKED_AT);
  assert.equal(datedStale.counts.affected, 0);
  assert.equal(datedStale.counts.unknown, 2);
  assert.equal(countOccurrences(datedStale.announcement, OLD_CHECKED_AT), 1);
  assert.match(datedStale.announcement, /out of date/i);
  assert.match(datedStale.announcement, /no matching notices/i);
  assert.match(datedStale.announcement, /unknown, not clear/i);
  assert.notEqual(datedStale.announcement, missing.announcement);

  const missingHtml = renderUpdate(missing.view).main;
  const staleHtml = renderUpdate(datedStale.view).main;
  assert.match(missingHtml, /No saved check date is available/i);
  assert.match(staleHtml, new RegExp(OLD_CHECKED_AT));
  assert.match(missingHtml, /Unknown \(not clear: no saved check\)/);
  assert.match(staleHtml, /Unknown \(not clear: saved list is out of date\)/);
});

test("later successful snapshot replaces stale status and updates affected versions cleanly", () => {
  const entries = [
    makeEntry("saved-old", "saved", "1.2.0"),
    makeEntry("imported-current", "imported", "2.0.0"),
  ];

  const earlier = announceWithdrawalOfflineDate({
    entries,
    saved: {
      list: makeList([
        makeNotice({
          version: null,
          state: "on-hold",
          reason: "Earlier broad hold.",
        }),
      ]),
      checkedAt: OLD_CHECKED_AT,
    },
    now: NOW,
    maxAgeMs: MAX_AGE_MS,
  });
  assert.equal(earlier.snapshotStatus, "stale");
  assert.equal(earlier.counts.affected, 2);
  assert.equal(countOccurrences(earlier.announcement, OLD_CHECKED_AT), 1);

  const later = announceWithdrawalOfflineDate({
    entries,
    saved: {
      list: makeList(
        [
          makeNotice({
            version: "1.2.0",
            state: "withdrawn",
            reason: "Only 1.2.0 is withdrawn.",
          }),
        ],
        LATER_CHECKED_AT,
      ),
      checkedAt: LATER_CHECKED_AT,
    },
    now: NOW,
    maxAgeMs: MAX_AGE_MS,
  });
  assert.equal(later.snapshotStatus, "current");
  assert.equal(later.stale, false);
  assert.equal(later.lastChecked, LATER_CHECKED_AT);
  assert.deepEqual(later.counts, {
    total: 2,
    affected: 1,
    warn: 1,
    unknown: 0,
    clear: 1,
  });
  assert.equal(countOccurrences(later.announcement, LATER_CHECKED_AT), 1);
  assert.doesNotMatch(later.announcement, new RegExp(OLD_CHECKED_AT));
  assert.doesNotMatch(later.announcement, /out of date/i);
  assert.match(
    later.announcement,
    /saved starter 1\.2\.0 \(withdrawn, version only\)/i,
  );
  assert.match(later.announcement, /1 copy clear/i);

  const update = renderUpdate(later.view);
  assert.match(update.main, /Only 1\.2\.0 is withdrawn\./);
  assert.match(update.main, /Version 1\.2\.0 only/);
  assert.match(update.main, /Clear/);
});

test("empty entry list still distinguishes missing cache from dated stale and current checks", () => {
  const missing = announceWithdrawalOfflineDate({
    entries: [],
    saved: null,
    now: NOW,
    maxAgeMs: MAX_AGE_MS,
  });
  assert.equal(missing.snapshotStatus, "missing");
  assert.equal(missing.counts.total, 0);
  assert.match(missing.announcement, /no saved check date is available/i);
  assert.match(missing.announcement, /no library copies to review/i);

  const stale = announceWithdrawalOfflineDate({
    entries: [],
    saved: { list: makeList([]), checkedAt: OLD_CHECKED_AT },
    now: NOW,
    maxAgeMs: MAX_AGE_MS,
  });
  assert.equal(stale.snapshotStatus, "stale");
  assert.equal(countOccurrences(stale.announcement, OLD_CHECKED_AT), 1);
  assert.match(stale.announcement, /out of date/i);
  assert.match(stale.announcement, /no library copies to review/i);
});

test("sanitizes control and bidi characters and rejects duplicate ids or invalid snapshots", () => {
  const sanitized = announceWithdrawalOfflineDate({
    entries: [makeEntry("saved-1", "saved", "1.0.0\u0007", "starter\u202e")],
    saved: {
      list: makeList([
        makeNotice({
          belt: "starter\u202e",
          version: "1.0.0\u0007",
          reason: "Line\nbreak\u2028reason",
        }),
      ]),
      checkedAt: CHECKED_AT,
    },
    now: NOW,
    maxAgeMs: MAX_AGE_MS,
  });
  assert.doesNotMatch(sanitized.announcement, /[\u0007\u202e\u2028]/);
  const update = renderUpdate(sanitized.view);
  assert.doesNotMatch(update.main, /[\u0007\u202e\u2028]/);

  assert.throws(
    () =>
      announceWithdrawalOfflineDate({
        entries: [
          makeEntry("dup", "saved", "1.0.0"),
          makeEntry("dup", "imported", "2.0.0"),
        ],
        saved: null,
        now: NOW,
        maxAgeMs: MAX_AGE_MS,
      }),
    /Duplicate library belt entry id/,
  );

  assert.throws(
    () =>
      announceWithdrawalOfflineDate({
        entries: [makeEntry("saved-1", "saved", "1.0.0")],
        saved: { list: makeList([]), checkedAt: CHECKED_AT },
        now: new Date("invalid"),
        maxAgeMs: MAX_AGE_MS,
      }),
    /now must be a valid date/i,
  );
});

test("handles saved snapshot with invalid checkedAt without claiming a missing cache or inventing a date", () => {
  const result = announceWithdrawalOfflineDate({
    entries: [makeEntry("saved-old", "saved", "1.2.0")],
    saved: {
      list: makeList([makeNotice()]),
      checkedAt: "not-a-date",
    },
    now: NOW,
    maxAgeMs: MAX_AGE_MS,
  });

  assert.equal(result.snapshotStatus, "stale");
  assert.equal(result.stale, true);
  assert.equal(result.lastChecked, null);
  assert.equal(result.counts.affected, 1);
  assert.match(result.announcement, /saved check date is unavailable/i);
  assert.doesNotMatch(result.announcement, /not-a-date/);
});

test("does not mutate caller entries or saved snapshot objects", () => {
  const entries = [makeEntry("saved-old", "saved", "1.2.0")];
  const savedList = makeList([makeNotice()]);
  const saved = { list: savedList, checkedAt: CHECKED_AT };
  const snapshotBefore = structuredClone({ entries, saved });

  const result = announceWithdrawalOfflineDate({
    entries,
    saved,
    now: NOW,
    maxAgeMs: MAX_AGE_MS,
  });
  saved.list.notices[0].reason = "Mutated later.";

  assert.deepEqual(entries, snapshotBefore.entries);
  assert.equal(
    result.affectedRows[0].noticeCheck.notice?.reason,
    "A synthetic revision issue.",
  );
});
