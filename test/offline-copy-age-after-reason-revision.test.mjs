import assert from "node:assert/strict";
import test from "node:test";
import {
  checkBeltNotice,
  readBeltNotices,
} from "../packages/core/src/belt-notices.ts";
import {
  renderNodes,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import { reviewWithdrawalOfflineCopyAge } from "../packages/picker/src/withdrawal-offline-copy-age.ts";
import { withdrawalReasonChangeReview } from "../packages/picker/src/withdrawal-reason-change-review.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const BELT = "sample-belt";

const OLD_CHECKED_AT = "2026-12-22T12:00:00.000Z";
const OLD_NOTICE_AT = "2026-12-20T09:00:00.000Z";
const SAVED_STORED_AT = "2026-12-22T18:00:00.000Z";

const UPDATED_CHECKED_AT = "2026-12-24T12:00:00.000Z";
const UPDATED_NOTICE_AT = "2026-12-24T09:00:00.000Z";
const IMPORTED_STORED_AT = "2026-12-24T18:00:00.000Z";
const HOLD_STORED_AT = "2026-12-23T10:00:00.000Z";
const UNAFFECTED_STORED_AT = "2026-12-24T19:00:00.000Z";

const OLD_REASON = "Initial synthetic withdrawal reason pending review.";
const REVISED_REASON =
  "Revised synthetic withdrawal reason after follow-up check.";
const HOLD_REASON = "Version 1.1.0 remains on hold for synthetic testing.";

function makeSnapshot(checkedAt, generatedAt, notices) {
  return {
    checkedAt,
    list: readBeltNotices({
      format_version: 1,
      generated_at: generatedAt,
      notices,
    }),
  };
}

function firstSnapshot() {
  return makeSnapshot(OLD_CHECKED_AT, "2026-12-22T11:00:00.000Z", [
    {
      belt: BELT,
      version: "1.0.0",
      state: "withdrawn",
      reason: OLD_REASON,
      at: OLD_NOTICE_AT,
    },
    {
      belt: BELT,
      version: "1.1.0",
      state: "on-hold",
      reason: HOLD_REASON,
      at: OLD_NOTICE_AT,
    },
  ]);
}

function secondSnapshot() {
  return makeSnapshot(UPDATED_CHECKED_AT, "2026-12-24T11:00:00.000Z", [
    {
      belt: BELT,
      version: "1.0.0",
      state: "withdrawn",
      reason: REVISED_REASON,
      at: UPDATED_NOTICE_AT,
    },
    {
      belt: BELT,
      version: "1.1.0",
      state: "on-hold",
      reason: HOLD_REASON,
      at: OLD_NOTICE_AT,
    },
  ]);
}

function localCopies() {
  return [
    {
      id: "saved-v1",
      origin: "saved",
      name: BELT,
      version: "1.0.0",
      storedAt: SAVED_STORED_AT,
    },
    {
      id: "imported-v1",
      origin: "imported",
      name: BELT,
      version: "1.0.0",
      storedAt: IMPORTED_STORED_AT,
    },
    {
      id: "saved-v1-1",
      origin: "saved",
      name: BELT,
      version: "1.1.0",
      storedAt: HOLD_STORED_AT,
    },
    {
      id: "saved-v2",
      origin: "saved",
      name: BELT,
      version: "2.0.0",
      storedAt: UNAFFECTED_STORED_AT,
    },
  ];
}

test("withdrawalReasonChangeReview separates old and revised reasons and their check dates", () => {
  const now = new Date("2026-12-24T18:00:00.000Z");
  const prev = checkBeltNotice({
    belt: BELT,
    version: "1.0.0",
    saved: firstSnapshot(),
    now,
    maxAgeMs: DAY_MS,
  });
  const curr = checkBeltNotice({
    belt: BELT,
    version: "1.0.0",
    saved: secondSnapshot(),
    now,
    maxAgeMs: DAY_MS,
  });

  const view = withdrawalReasonChangeReview({
    belt: BELT,
    version: "1.0.0",
    previousBelt: BELT,
    previousVersion: "1.0.0",
    previous: prev,
    current: curr,
  });
  const html = renderNodes(view.body);

  assert.match(html, /Reason changed; the notice state is unchanged\./);
  assert.ok(html.includes(REVISED_REASON));
  assert.ok(html.includes(UPDATED_NOTICE_AT));
  assert.ok(html.includes(UPDATED_CHECKED_AT));
  assert.match(html, /Earlier saved result \(historical\)/);
  assert.ok(html.includes(OLD_REASON));
  assert.ok(html.includes(OLD_CHECKED_AT));
  assert.match(html, /saved result is out of date/);
  assert.match(html, /You can still choose to load it\./);
  assert.match(view.announcement, /Reason changed/);
  assert.ok(view.announcement.includes(UPDATED_CHECKED_AT));
  assert.doesNotMatch(html, /<(form|button|input|a)\b/i);

  const unchangedHoldPrev = checkBeltNotice({
    belt: BELT,
    version: "1.1.0",
    saved: firstSnapshot(),
    now,
    maxAgeMs: DAY_MS,
  });
  const unchangedHoldCurr = checkBeltNotice({
    belt: BELT,
    version: "1.1.0",
    saved: secondSnapshot(),
    now,
    maxAgeMs: DAY_MS,
  });
  const holdView = withdrawalReasonChangeReview({
    belt: BELT,
    version: "1.1.0",
    previousBelt: BELT,
    previousVersion: "1.1.0",
    previous: unchangedHoldPrev,
    current: unchangedHoldCurr,
  });
  const holdHtml = renderNodes(holdView.body);
  assert.match(
    holdHtml,
    /Freshness changed; the notice content and state are unchanged\./,
  );
  assert.ok(holdHtml.includes(HOLD_REASON));
  assert.doesNotMatch(
    holdHtml,
    new RegExp(REVISED_REASON.replaceAll(".", "\\.")),
  );

  const mismatched = withdrawalReasonChangeReview({
    belt: BELT,
    version: "2.0.0",
    previousBelt: BELT,
    previousVersion: "1.0.0",
    previous: prev,
    current: checkBeltNotice({
      belt: BELT,
      version: "2.0.0",
      saved: secondSnapshot(),
      now,
      maxAgeMs: DAY_MS,
    }),
  });
  assert.match(
    renderNodes(mismatched.body),
    /different belt selection was made/,
  );
});

test("reviewWithdrawalOfflineCopyAge handles copies on opposite sides of the update across cache expiry", () => {
  const entries = localCopies();
  const updated = secondSnapshot();
  const beforeEntries = structuredClone(entries);
  const beforeUpdated = structuredClone(updated);

  const atBoundary = new Date(Date.parse(UPDATED_CHECKED_AT) + DAY_MS);
  const fresh = reviewWithdrawalOfflineCopyAge({
    entries,
    saved: updated,
    now: atBoundary,
    maxAgeMs: DAY_MS,
  });

  assert.deepEqual(entries, beforeEntries);
  assert.deepEqual(updated, beforeUpdated);
  assert.equal(fresh.lastChecked, UPDATED_CHECKED_AT);
  assert.equal(fresh.stale, false);
  assert.deepEqual(
    fresh.rows.map((r) => [r.id, r.origin, r.timing, r.noticeCheck.status]),
    [
      ["saved-v1", "saved", "earlier", "warn"],
      ["imported-v1", "imported", "later", "warn"],
      ["saved-v1-1", "saved", "earlier", "warn"],
      ["saved-v2", "saved", "later", "clear"],
    ],
  );
  assert.equal(fresh.rows[0].noticeCheck.notice?.reason, REVISED_REASON);
  assert.equal(fresh.rows[1].noticeCheck.notice?.reason, REVISED_REASON);
  assert.equal(fresh.rows[2].noticeCheck.notice?.reason, HOLD_REASON);
  assert.equal(fresh.rows[3].noticeCheck.notice, null);

  for (const [i, entry] of entries.entries()) {
    assert.deepEqual(
      fresh.rows[i].noticeCheck,
      checkBeltNotice({
        belt: entry.name,
        version: entry.version,
        saved: updated,
        now: atBoundary,
        maxAgeMs: DAY_MS,
      }),
    );
  }

  const freshRendered = renderUpdate(fresh.view);
  assert.ok(freshRendered.main.includes(UPDATED_CHECKED_AT));
  assert.ok(freshRendered.announcement.includes(UPDATED_CHECKED_AT));
  assert.doesNotMatch(freshRendered.main, /out of date/i);
  assert.doesNotMatch(
    freshRendered.main,
    new RegExp(OLD_REASON.replaceAll(".", "\\.")),
  );
  assert.match(freshRendered.main, /You decide whether to use each copy\./);
  assert.doesNotMatch(freshRendered.main, /<(form|button|input|a)\b/i);

  const freshTableRows = freshRendered.main.match(/<tr>.*?<\/tr>/g).slice(1);
  assert.ok(freshTableRows[0].includes(SAVED_STORED_AT));
  assert.match(freshTableRows[0], /earlier than the last check/);
  assert.ok(freshTableRows[0].includes(REVISED_REASON));
  assert.ok(freshTableRows[1].includes(IMPORTED_STORED_AT));
  assert.match(freshTableRows[1], /later than the last check/);
  assert.ok(freshTableRows[1].includes(REVISED_REASON));
  assert.ok(freshTableRows[2].includes(HOLD_STORED_AT));
  assert.ok(freshTableRows[2].includes(HOLD_REASON));
  assert.ok(freshTableRows[3].includes(UNAFFECTED_STORED_AT));
  assert.match(freshTableRows[3], /No matching notice in the saved list/);

  const pastBoundary = new Date(atBoundary.getTime() + 1);
  const expired = reviewWithdrawalOfflineCopyAge({
    entries,
    saved: updated,
    now: pastBoundary,
    maxAgeMs: DAY_MS,
  });

  assert.equal(expired.lastChecked, UPDATED_CHECKED_AT);
  assert.equal(expired.stale, true);
  assert.deepEqual(
    expired.rows.map((r) => [
      r.id,
      r.timing,
      r.noticeCheck.status,
      r.noticeCheck.needsPerson,
    ]),
    [
      ["saved-v1", "earlier", "warn", true],
      ["imported-v1", "later", "warn", true],
      ["saved-v1-1", "earlier", "warn", true],
      ["saved-v2", "later", "unknown", false],
    ],
  );
  assert.equal(expired.rows[0].noticeCheck.notice?.reason, REVISED_REASON);
  assert.equal(expired.rows[1].noticeCheck.notice?.reason, REVISED_REASON);
  assert.equal(expired.rows[2].noticeCheck.notice?.reason, HOLD_REASON);

  const expiredRendered = renderUpdate(expired.view);
  assert.ok(expiredRendered.main.includes(UPDATED_CHECKED_AT));
  assert.match(expiredRendered.main, /The saved list is out of date\./);
  assert.match(expiredRendered.announcement, /1 unknown/);
  assert.match(expiredRendered.main, /2 stored earlier, 2 stored later/);
  assert.match(expiredRendered.main, /You decide whether to use each copy\./);

  const expiredTableRows = expiredRendered.main
    .match(/<tr>.*?<\/tr>/g)
    .slice(1);
  assert.ok(expiredTableRows[0].includes(SAVED_STORED_AT));
  assert.ok(expiredTableRows[1].includes(IMPORTED_STORED_AT));
  assert.ok(expiredTableRows[2].includes(HOLD_STORED_AT));
  assert.ok(expiredTableRows[3].includes(UNAFFECTED_STORED_AT));
  assert.match(expiredTableRows[3], /Unknown/);
});

test("repeated offline reviews preserve check date, reasons, and user choice as cache ages", () => {
  const entries = localCopies();
  const prevSnap = firstSnapshot();
  const currSnap = secondSnapshot();
  const before = Date.parse(UPDATED_CHECKED_AT) + DAY_MS;

  for (const [offsetMs, expectedStale] of [
    [0, false],
    [1, true],
    [DAY_MS, true],
  ]) {
    const now = new Date(before + offsetMs);
    const offline = reviewWithdrawalOfflineCopyAge({
      entries,
      saved: currSnap,
      now,
      maxAgeMs: DAY_MS,
    });
    assert.equal(offline.stale, expectedStale);
    assert.equal(offline.lastChecked, UPDATED_CHECKED_AT);
    assert.ok(offline.lastChecked !== now.toISOString());

    const prevCheck = checkBeltNotice({
      belt: BELT,
      version: "1.0.0",
      saved: prevSnap,
      now,
      maxAgeMs: DAY_MS,
    });
    const currCheck = offline.rows[1].noticeCheck;
    assert.equal(currCheck.needsPerson, true);
    assert.match(currCheck.text, /You can still choose to load it\./);

    const comparison = withdrawalReasonChangeReview({
      belt: BELT,
      version: "1.0.0",
      previousBelt: BELT,
      previousVersion: "1.0.0",
      previous: prevCheck,
      current: currCheck,
    });
    const html = renderNodes(comparison.body);
    assert.match(html, /Reason changed; the notice state is unchanged\./);
    assert.ok(html.includes(REVISED_REASON));
    assert.ok(html.includes(OLD_REASON));
    assert.ok(html.includes(UPDATED_CHECKED_AT));
    assert.ok(html.includes(OLD_CHECKED_AT));
    if (expectedStale) {
      assert.match(html, /The saved list is out of date\./);
    }
  }
});

test("missing check date, missing list, and unsafe revised reason text remain safe offline", () => {
  const entries = localCopies();
  const now = new Date("2026-12-25T12:00:00.000Z");

  const undated = secondSnapshot();
  undated.checkedAt = "not-a-date";
  const undatedResult = reviewWithdrawalOfflineCopyAge({
    entries,
    saved: undated,
    now,
    maxAgeMs: DAY_MS,
  });
  assert.equal(undatedResult.lastChecked, null);
  assert.equal(undatedResult.stale, true);
  assert.ok(undatedResult.rows.every((r) => r.timing === "indeterminate"));
  assert.match(
    renderUpdate(undatedResult.view).main,
    /check date is unavailable/i,
  );
  assert.equal(
    undatedResult.rows[0].noticeCheck.notice?.reason,
    REVISED_REASON,
  );
  assert.equal(undatedResult.rows[3].noticeCheck.status, "unknown");

  const missingResult = reviewWithdrawalOfflineCopyAge({
    entries,
    saved: null,
    now,
    maxAgeMs: DAY_MS,
  });
  assert.equal(missingResult.lastChecked, null);
  assert.equal(missingResult.stale, true);
  assert.ok(
    missingResult.rows.every(
      (r) => r.timing === "indeterminate" && r.noticeCheck.status === "unknown",
    ),
  );
  assert.match(
    renderUpdate(missingResult.view).main,
    /No saved check is available\./,
  );

  const unsafeSnap = makeSnapshot(
    UPDATED_CHECKED_AT,
    "2026-12-24T11:00:00.000Z",
    [
      {
        belt: BELT,
        version: "1.0.0",
        state: "withdrawn",
        reason: "Revised\u202e <script>alert(1)</script> reason.",
        at: UPDATED_NOTICE_AT,
      },
    ],
  );
  const unsafeResult = reviewWithdrawalOfflineCopyAge({
    entries: entries.slice(0, 2),
    saved: unsafeSnap,
    now,
    maxAgeMs: DAY_MS,
  });
  const html = renderUpdate(unsafeResult.view).main;
  assert.doesNotMatch(html, /<script>/i);
  assert.doesNotMatch(html, /\u202e/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});
