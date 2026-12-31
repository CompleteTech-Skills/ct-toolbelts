import assert from "node:assert/strict";
import test from "node:test";
import { reconcileWithdrawalPublicList } from "../packages/core/src/withdrawal-public-list-reconciliation.ts";

const NOW = new Date("2026-12-31T12:00:00.000Z");
const CHECKED_AT = "2026-12-31T11:00:00.000Z";
const WITHDRAWN_AT = "2026-12-30T09:00:00.000Z";
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

function notice(version = "1.0.0") {
  return {
    belt: "sample-belt",
    version,
    state: "withdrawn",
    reason: "A verified security issue affects this release.",
    at: WITHDRAWN_AT,
  };
}

function input(overrides = {}) {
  return {
    library: [
      {
        id: "saved-copy",
        origin: "saved",
        name: "sample-belt",
        version: "1.0.0",
      },
      {
        id: "imported-copy",
        origin: "imported",
        name: "sample-belt",
        version: "2.0.0",
      },
    ],
    publicList: {
      entries: [{ name: "sample-belt", version: "1.0.0" }],
      refreshFailed: false,
    },
    notices: {
      list: {
        format_version: 1,
        generated_at: CHECKED_AT,
        notices: [notice()],
      },
      checkedAt: CHECKED_AT,
    },
    now: NOW,
    maxAgeMs: MAX_AGE_MS,
    ...overrides,
  };
}

test("matches notices per saved and imported copy version, independent of public presence", () => {
  const result = reconcileWithdrawalPublicList(input());
  assert.deepEqual(
    result.rows.map((row) => [
      row.id,
      row.publicStatus,
      row.noticeCheck.status,
    ]),
    [
      ["saved-copy", "present", "warn"],
      ["imported-copy", "reappeared-different-version", "clear"],
    ],
  );
  assert.equal(
    result.rows[0].reason,
    "A verified security issue affects this release.",
  );
  assert.equal(result.rows[0].lastChecked, CHECKED_AT);
  assert.equal(result.rows[0].noticeCheck.needsPerson, true);
  assert.equal(result.rows[1].reason, null);
});

test("removal alone does not infer a withdrawal", () => {
  const result = reconcileWithdrawalPublicList(
    input({
      publicList: { entries: [], refreshFailed: false },
      notices: {
        list: { format_version: 1, generated_at: CHECKED_AT, notices: [] },
        checkedAt: CHECKED_AT,
      },
    }),
  );
  assert.equal(result.rows[0].publicStatus, "absent");
  assert.equal(result.rows[0].noticeCheck.status, "clear");
  assert.equal(result.rows[0].reason, null);
});

test("reappearance at another version does not clear an older version notice", () => {
  const result = reconcileWithdrawalPublicList(
    input({
      publicList: {
        entries: [{ name: "sample-belt", version: "3.0.0" }],
        refreshFailed: false,
      },
    }),
  );
  assert.equal(result.rows[0].publicStatus, "reappeared-different-version");
  assert.equal(result.rows[0].noticeCheck.status, "warn");
  assert.equal(result.rows[0].reason, notice().reason);
});

test("failed refresh and stale offline notice snapshot retain warning reason and last check", () => {
  const staleCheckedAt = "2026-12-20T11:00:00.000Z";
  const result = reconcileWithdrawalPublicList(
    input({
      publicList: { entries: [], refreshFailed: true },
      notices: {
        list: {
          format_version: 1,
          generated_at: staleCheckedAt,
          notices: [notice()],
        },
        checkedAt: staleCheckedAt,
      },
    }),
  );
  assert.equal(result.rows[0].publicStatus, "unavailable");
  assert.equal(result.rows[0].noticeCheck.status, "warn");
  assert.equal(result.rows[0].noticeCheck.stale, true);
  assert.equal(result.rows[0].reason, notice().reason);
  assert.equal(result.rows[0].lastChecked, staleCheckedAt);
});
