import assert from "node:assert/strict";
import test from "node:test";
import { readBeltNotices } from "../packages/core/src/belt-notices.ts";
import {
  renderNodes,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import { reviewWithdrawalConcurrentReasons } from "../packages/picker/src/withdrawal-concurrent-reasons.ts";
import { reviewWithdrawalOfflineCopyAge } from "../packages/picker/src/withdrawal-offline-copy-age.ts";

const CHECKED_AT = "2026-12-28T12:00:00.000Z";
const BEFORE_CHECK = "2026-12-28T11:59:59.999Z";
const AT_CHECK = "2026-12-28T12:00:00.000Z";
const AFTER_CHECK = "2026-12-28T12:00:00.001Z";
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const FRESH_NOW = new Date(Date.parse(CHECKED_AT) + MAX_AGE_MS);
const STALE_NOW = new Date(Date.parse(CHECKED_AT) + MAX_AGE_MS + 1);

const BELT_WIDE_WITHDRAWAL = {
  belt: "sample-belt",
  version: null,
  state: "withdrawn",
  reason: "Synthetic belt-wide withdrawal for unsafe default guidance.",
  at: "2026-12-26T09:00:00.000Z",
};

const VERSION_WITHDRAWAL = {
  belt: "sample-belt",
  version: "1.0.0",
  state: "withdrawn",
  reason: "Synthetic version 1.0.0 withdrawal for broken pin.",
  at: "2026-12-27T10:00:00.000Z",
};

function makeSaved(notices = [BELT_WIDE_WITHDRAWAL, VERSION_WITHDRAWAL]) {
  return {
    checkedAt: CHECKED_AT,
    list: readBeltNotices({
      format_version: 1,
      generated_at: "2026-12-28T11:00:00.000Z",
      notices,
    }),
  };
}

function makeCopies() {
  return [
    {
      id: "copy-before",
      origin: "saved",
      name: "sample-belt",
      version: "1.0.0",
      storedAt: BEFORE_CHECK,
    },
    {
      id: "copy-equal",
      origin: "imported",
      name: "sample-belt",
      version: "1.0.0",
      storedAt: AT_CHECK,
    },
    {
      id: "copy-after",
      origin: "saved",
      name: "sample-belt",
      version: "1.0.0",
      storedAt: AFTER_CHECK,
    },
    {
      id: "copy-missing-date",
      origin: "imported",
      name: "sample-belt",
      version: "1.0.0",
    },
    {
      id: "copy-other-version",
      origin: "saved",
      name: "sample-belt",
      version: "2.0.0",
      storedAt: AT_CHECK,
    },
    {
      id: "copy-other-belt",
      origin: "saved",
      name: "other-belt",
      version: "1.0.0",
      storedAt: AT_CHECK,
    },
  ];
}

function extractTableRows(html) {
  return html.match(/<tr>.*?<\/tr>/g)?.slice(1) ?? [];
}

function assertMatchesConcurrentReview(row, entry, saved, now) {
  const concurrent = reviewWithdrawalConcurrentReasons({
    belt: entry.name,
    version: entry.version,
    saved,
    now,
    maxAgeMs: MAX_AGE_MS,
  });

  assert.deepEqual(row.noticeCheck, concurrent.noticeCheck);
  assert.deepEqual(row.matchingNotices, concurrent.matchingNotices);
  assert.equal(row.noticeCheck.lastChecked, CHECKED_AT);
  assert.equal(concurrent.noticeCheck.lastChecked, CHECKED_AT);

  const concurrentHtml = renderNodes(concurrent.view.body);
  assert.ok(concurrentHtml.includes(CHECKED_AT));
  assert.doesNotMatch(concurrentHtml, /<(form|button|input|a)\b/i);

  return concurrent;
}

test("copies before, at, after, and without a date agree with concurrent withdrawal review", () => {
  const saved = makeSaved();
  const entries = makeCopies();
  const request = { entries, saved, now: FRESH_NOW, maxAgeMs: MAX_AGE_MS };
  const snapshot = structuredClone(request);

  const offline = reviewWithdrawalOfflineCopyAge(request);
  assert.deepEqual(request, snapshot);
  assert.equal(offline.lastChecked, CHECKED_AT);
  assert.equal(offline.stale, false);
  assert.equal(offline.rows.length, entries.length);

  assert.deepEqual(
    offline.rows.map((row) => [row.id, row.storedAt, row.timing]),
    [
      ["copy-before", BEFORE_CHECK, "earlier"],
      ["copy-equal", AT_CHECK, "indeterminate"],
      ["copy-after", AFTER_CHECK, "later"],
      ["copy-missing-date", null, "indeterminate"],
      ["copy-other-version", AT_CHECK, "indeterminate"],
      ["copy-other-belt", AT_CHECK, "indeterminate"],
    ],
  );

  for (const [index, entry] of entries.entries()) {
    const row = offline.rows[index];
    const concurrent = assertMatchesConcurrentReview(
      row,
      entry,
      saved,
      FRESH_NOW,
    );

    if (entry.name === "sample-belt" && entry.version === "1.0.0") {
      assert.equal(row.noticeCheck.status, "warn");
      assert.equal(row.noticeCheck.needsPerson, true);
      assert.equal(row.noticeCheck.stale, false);
      assert.equal(row.matchingNotices.length, 2);
      assert.equal(concurrent.otherNotices.length, 1);

      const primary = row.matchingNotices.find((item) => item.primary);
      const additional = row.matchingNotices.find((item) => !item.primary);
      assert.ok(primary !== undefined);
      assert.ok(additional !== undefined);
      assert.equal(primary.scope, "belt-wide");
      assert.equal(primary.notice.version, null);
      assert.equal(primary.notice.state, "withdrawn");
      assert.equal(primary.notice.reason, BELT_WIDE_WITHDRAWAL.reason);
      assert.equal(additional.scope, "exact-version");
      assert.equal(additional.notice.version, "1.0.0");
      assert.equal(additional.notice.state, "withdrawn");
      assert.equal(additional.notice.reason, VERSION_WITHDRAWAL.reason);
    } else if (entry.name === "sample-belt" && entry.version === "2.0.0") {
      assert.equal(row.noticeCheck.status, "warn");
      assert.equal(row.noticeCheck.needsPerson, true);
      assert.equal(row.matchingNotices.length, 1);
      assert.equal(concurrent.otherNotices.length, 0);
      assert.equal(row.matchingNotices[0].primary, true);
      assert.equal(row.matchingNotices[0].scope, "belt-wide");
      assert.equal(row.matchingNotices[0].notice.version, null);
      assert.equal(
        row.matchingNotices[0].notice.reason,
        BELT_WIDE_WITHDRAWAL.reason,
      );
    } else {
      assert.equal(row.noticeCheck.status, "clear");
      assert.equal(row.noticeCheck.needsPerson, false);
      assert.deepEqual(row.matchingNotices, []);
      assert.deepEqual(concurrent.otherNotices, []);
    }
  }

  const { main, announcement } = renderUpdate(offline.view);
  assert.ok(main.includes(CHECKED_AT));
  assert.ok(announcement.includes(CHECKED_AT));
  assert.doesNotMatch(main, /out of date/i);
  assert.match(
    announcement,
    /1 stored earlier, 1 stored later, 4 with unknown order/i,
  );
  assert.match(main, /you decide/i);
  assert.doesNotMatch(main, /<(form|button|input|a)\b/i);

  const tableRows = extractTableRows(main);
  assert.equal(tableRows.length, entries.length);

  assert.match(tableRows[0], /earlier than the last check/i);
  assert.ok(tableRows[0].includes(BEFORE_CHECK));
  assert.match(tableRows[1], /same timestamp as the check\. Order unknown\./i);
  assert.ok(tableRows[1].includes(AT_CHECK));
  assert.match(tableRows[2], /later than the last check/i);
  assert.ok(tableRows[2].includes(AFTER_CHECK));
  assert.match(tableRows[3], /Storage time unavailable\. Order unknown\./i);

  for (const rowHtml of tableRows.slice(0, 4)) {
    assert.ok(rowHtml.includes("(all versions)"));
    assert.ok(rowHtml.includes("(this version)"));
    assert.ok(rowHtml.includes(BELT_WIDE_WITHDRAWAL.reason));
    assert.ok(rowHtml.includes(VERSION_WITHDRAWAL.reason));
  }

  assert.ok(tableRows[4].includes("(all versions)"));
  assert.ok(tableRows[4].includes(BELT_WIDE_WITHDRAWAL.reason));
  assert.ok(!tableRows[4].includes(VERSION_WITHDRAWAL.reason));
  assert.match(tableRows[5], /No matching notice in the saved list/i);
  assert.ok(!tableRows[5].includes(BELT_WIDE_WITHDRAWAL.reason));
  assert.ok(!tableRows[5].includes(VERSION_WITHDRAWAL.reason));
});

test("advancing the injected clock past maxAgeMs marks the same list stale without inventing checks or withdrawals", () => {
  const saved = makeSaved();
  const entries = makeCopies();
  const fresh = reviewWithdrawalOfflineCopyAge({
    entries,
    saved,
    now: FRESH_NOW,
    maxAgeMs: MAX_AGE_MS,
  });
  const stale = reviewWithdrawalOfflineCopyAge({
    entries,
    saved,
    now: STALE_NOW,
    maxAgeMs: MAX_AGE_MS,
  });

  assert.equal(fresh.stale, false);
  assert.equal(stale.stale, true);
  assert.equal(fresh.lastChecked, CHECKED_AT);
  assert.equal(stale.lastChecked, CHECKED_AT);

  for (const [index, entry] of entries.entries()) {
    const freshRow = fresh.rows[index];
    const staleRow = stale.rows[index];
    assertMatchesConcurrentReview(staleRow, entry, saved, STALE_NOW);

    assert.equal(staleRow.storedAt, freshRow.storedAt);
    assert.equal(staleRow.timing, freshRow.timing);
    assert.equal(staleRow.noticeCheck.stale, true);
    assert.equal(staleRow.noticeCheck.lastChecked, CHECKED_AT);
    assert.deepEqual(staleRow.matchingNotices, freshRow.matchingNotices);

    if (entry.name === "other-belt") {
      assert.equal(freshRow.noticeCheck.status, "clear");
      assert.equal(staleRow.noticeCheck.status, "unknown");
      assert.equal(staleRow.noticeCheck.needsPerson, false);
      assert.equal(staleRow.noticeCheck.notice, null);
      assert.deepEqual(staleRow.matchingNotices, []);
    } else {
      assert.equal(staleRow.noticeCheck.status, "warn");
      assert.equal(staleRow.noticeCheck.needsPerson, true);
    }
  }

  const freshRendered = renderUpdate(fresh.view);
  const staleRendered = renderUpdate(stale.view);
  assert.doesNotMatch(freshRendered.main, /out of date/i);
  assert.match(staleRendered.main, /out of date/i);
  assert.match(staleRendered.announcement, /out of date/i);
  assert.ok(staleRendered.main.includes(CHECKED_AT));
  assert.ok(staleRendered.announcement.includes(CHECKED_AT));
  assert.match(
    staleRendered.announcement,
    /5 with warnings, 1 unknown, 0 without a matching notice/i,
  );

  const staleRows = extractTableRows(staleRendered.main);
  assert.match(staleRows[1], /same timestamp as the check\. Order unknown\./i);
  assert.match(staleRows[5], /other-belt.*Unknown/i);
  assert.ok(!staleRows[5].includes(BELT_WIDE_WITHDRAWAL.reason));
  assert.ok(!staleRows[5].includes(VERSION_WITHDRAWAL.reason));
  assert.doesNotMatch(staleRendered.main, /<(form|button|input|a)\b/i);
});

test("belt-wide withdrawal stays primary over exact-version hold across the copy-time boundary", () => {
  const versionHold = {
    belt: "sample-belt",
    version: "1.0.0",
    state: "on-hold",
    reason: "Synthetic exact-version hold pending review.",
    at: "2026-12-27T11:30:00.000Z",
  };
  const saved = makeSaved([versionHold, BELT_WIDE_WITHDRAWAL]);
  const entry = {
    id: "copy-at-boundary",
    origin: "saved",
    name: "sample-belt",
    version: "1.0.0",
    storedAt: AT_CHECK,
  };

  const offline = reviewWithdrawalOfflineCopyAge({
    entries: [entry],
    saved,
    now: FRESH_NOW,
    maxAgeMs: MAX_AGE_MS,
  });
  assert.equal(offline.rows.length, 1);
  const row = offline.rows[0];
  const concurrent = assertMatchesConcurrentReview(
    row,
    entry,
    saved,
    FRESH_NOW,
  );

  assert.equal(row.timing, "indeterminate");
  assert.equal(row.noticeCheck.status, "warn");
  assert.equal(row.noticeCheck.notice?.state, "withdrawn");
  assert.equal(row.matchingNotices.length, 2);
  assert.equal(concurrent.otherNotices.length, 1);
  assert.equal(row.matchingNotices[0].primary, true);
  assert.equal(row.matchingNotices[0].scope, "belt-wide");
  assert.equal(row.matchingNotices[0].notice.state, "withdrawn");
  assert.equal(row.matchingNotices[1].primary, false);
  assert.equal(row.matchingNotices[1].scope, "exact-version");
  assert.equal(row.matchingNotices[1].notice.state, "on-hold");
  assert.equal(row.matchingNotices[1].notice.reason, versionHold.reason);

  const { main } = renderUpdate(offline.view);
  assert.match(main, /Withdrawn.*\(all versions\)/);
  assert.match(main, /On hold.*\(this version\)/);
  assert.ok(main.includes(BELT_WIDE_WITHDRAWAL.reason));
  assert.ok(main.includes(versionHold.reason));
  assert.match(main, /same timestamp as the check\. Order unknown\./i);
});
