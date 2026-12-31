import test from "node:test";
import assert from "node:assert/strict";
import { readBeltNotices } from "../packages/core/src/belt-notices.ts";
import { reviewWithdrawalVersionScope } from "../packages/picker/src/withdrawal-version-scope-review.ts";

const NOW = new Date("2026-12-30T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const CHECKED_AT = "2026-12-29T10:00:00.000Z";
const OLD_CHECKED_AT = "2026-12-20T10:00:00.000Z";

function list(notices) {
  return readBeltNotices({
    format_version: 1,
    generated_at: "2026-12-29T09:00:00.000Z",
    notices,
  });
}

function notice(overrides = {}) {
  return {
    belt: "starter",
    version: "1.2.0",
    state: "withdrawn",
    reason: "A synthetic revision issue.",
    at: "2026-12-28T08:00:00.000Z",
    ...overrides,
  };
}

function entry(id, source, version, beltName = "starter") {
  return { id, source, beltName, version };
}

function review(entries, saved) {
  return reviewWithdrawalVersionScope({
    entries,
    saved,
    now: NOW,
    maxAgeMs: 3 * DAY,
  });
}

test("checks each revision separately and distinguishes a whole-belt hold from a withdrawal", () => {
  const result = review(
    [
      entry("saved-old", "saved", "1.2.0"),
      entry("imported-old", "imported", "1.2.0"),
      entry("saved-current", "saved", "2.0.0"),
      entry("saved-other", "saved", "1.0.0", "maintenance"),
      entry("imported-other", "imported", "3.0.0", "maintenance"),
    ],
    {
      list: list([
        notice(),
        notice({
          belt: "maintenance",
          version: null,
          state: "on-hold",
          reason: "Pending review across the belt.",
        }),
      ]),
      checkedAt: CHECKED_AT,
    },
  );

  assert.deepEqual(
    result.rows.map(({ id, source, noticeCheck, scope }) => ({
      id,
      source,
      status: noticeCheck.status,
      version: noticeCheck.notice?.version ?? null,
      state: noticeCheck.notice?.state ?? null,
      reason: noticeCheck.notice?.reason ?? null,
      at: noticeCheck.notice?.at ?? null,
      checkedAt: noticeCheck.lastChecked,
      stale: noticeCheck.stale,
      scope,
    })),
    [
      {
        id: "saved-old",
        source: "saved",
        status: "warn",
        version: "1.2.0",
        state: "withdrawn",
        reason: "A synthetic revision issue.",
        at: "2026-12-28T08:00:00.000Z",
        checkedAt: CHECKED_AT,
        stale: false,
        scope: "version",
      },
      {
        id: "imported-old",
        source: "imported",
        status: "warn",
        version: "1.2.0",
        state: "withdrawn",
        reason: "A synthetic revision issue.",
        at: "2026-12-28T08:00:00.000Z",
        checkedAt: CHECKED_AT,
        stale: false,
        scope: "version",
      },
      {
        id: "saved-current",
        source: "saved",
        status: "clear",
        version: null,
        state: null,
        reason: null,
        at: null,
        checkedAt: CHECKED_AT,
        stale: false,
        scope: null,
      },
      {
        id: "saved-other",
        source: "saved",
        status: "warn",
        version: null,
        state: "on-hold",
        reason: "Pending review across the belt.",
        at: "2026-12-28T08:00:00.000Z",
        checkedAt: CHECKED_AT,
        stale: false,
        scope: "whole-belt",
      },
      {
        id: "imported-other",
        source: "imported",
        status: "warn",
        version: null,
        state: "on-hold",
        reason: "Pending review across the belt.",
        at: "2026-12-28T08:00:00.000Z",
        checkedAt: CHECKED_AT,
        stale: false,
        scope: "whole-belt",
      },
    ],
  );
});

test("missing cached data is unknown for every supplied copy", () => {
  const result = review(
    [entry("saved", "saved", "1.2.0"), entry("imported", "imported", "2.0.0")],
    null,
  );
  assert.deepEqual(
    result.rows.map(({ source, noticeCheck, scope }) => [
      source,
      noticeCheck.status,
      noticeCheck.lastChecked,
      noticeCheck.stale,
      scope,
    ]),
    [
      ["saved", "unknown", null, true, null],
      ["imported", "unknown", null, true, null],
    ],
  );
});

test("an expired offline copy retains a matching warning and its stale evidence", () => {
  const result = review([entry("saved-old", "saved", "1.2.0")], {
    list: list([notice()]),
    checkedAt: OLD_CHECKED_AT,
  });
  const row = result.rows[0];
  assert.equal(row.noticeCheck.status, "warn");
  assert.equal(row.noticeCheck.stale, true);
  assert.equal(row.noticeCheck.lastChecked, OLD_CHECKED_AT);
  assert.equal(row.noticeCheck.notice?.reason, "A synthetic revision issue.");
  assert.equal(row.noticeCheck.notice?.at, "2026-12-28T08:00:00.000Z");
  assert.equal(row.scope, "version");
});

test("a later list that narrows a whole-belt warning applies only to the named revision", () => {
  const entries = [
    entry("saved-old", "saved", "1.2.0"),
    entry("imported-current", "imported", "2.0.0"),
  ];
  const earlier = review(entries, {
    list: list([
      notice({
        version: null,
        reason: "Earlier broad hold.",
        state: "on-hold",
      }),
    ]),
    checkedAt: "2026-12-28T10:00:00.000Z",
  });
  assert.deepEqual(
    earlier.rows.map((row) => row.noticeCheck.status),
    ["warn", "warn"],
  );

  const later = review(entries, {
    list: list([notice({ reason: "Narrowed revision withdrawal." })]),
    checkedAt: CHECKED_AT,
  });
  assert.deepEqual(
    later.rows.map((row) => [row.noticeCheck.status, row.scope]),
    [
      ["warn", "version"],
      ["clear", null],
    ],
  );
  assert.equal(
    later.rows[0].noticeCheck.notice?.reason,
    "Narrowed revision withdrawal.",
  );
  assert.equal(later.rows[0].noticeCheck.lastChecked, CHECKED_AT);
  assert.equal(later.rows[1].source, "imported");
});
