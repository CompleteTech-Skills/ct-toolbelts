import assert from "node:assert/strict";
import test from "node:test";
import { createNoticeCacheReopen } from "../packages/core/src/notice-cache-reopen.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { withdrawalReasonChangeReview } from "../packages/picker/src/withdrawal-reason-change-review.ts";
import { reviewWithdrawalVersionScope } from "../packages/picker/src/withdrawal-version-scope-review.ts";

const DAY = 24 * 60 * 60 * 1000;
const MAX_AGE = DAY;
const BELT = "sample-belt";
const WITHDRAWN_VERSION = "1.2.0";
const UNAFFECTED_VERSION = "2.0.0";
const REASON_A = "Synthetic issue A remains under review.";
const REASON_B = "Synthetic issue B was reported.";
const CHECK_A = "2026-12-20T08:00:00.000Z";
const CHECK_B = "2026-12-22T08:00:00.000Z";
const CHECK_A_RETURN = "2026-12-24T08:00:00.000Z";

function makeClock(initial) {
  let current = Date.parse(initial);
  return {
    now: () => new Date(current),
    set(value) {
      current = Date.parse(value);
    },
  };
}

function memoryFiles() {
  const values = new Map();
  let writes = 0;
  return {
    get writes() {
      return writes;
    },
    api: {
      async read(path) {
        return values.get(path) ?? null;
      },
      async replace(path, text) {
        writes += 1;
        values.set(path, text);
      },
      async withLock(_path, action) {
        return action();
      },
    },
  };
}

function list(notices, generatedAt) {
  return { format_version: 1, generated_at: generatedAt, notices };
}

function withdrawal(reason, version = WITHDRAWN_VERSION) {
  return {
    belt: BELT,
    version,
    state: "withdrawn",
    reason,
    at: "2026-12-19T07:00:00.000Z",
  };
}

function review(entries, saved, now) {
  return reviewWithdrawalVersionScope({
    entries,
    saved,
    now,
    maxAgeMs: MAX_AGE,
  });
}

function compare(previous, current, version = WITHDRAWN_VERSION) {
  const view = withdrawalReasonChangeReview({
    belt: BELT,
    version,
    previousBelt: BELT,
    previousVersion: version,
    previous,
    current,
  });
  return renderNodes(view.body);
}

test("withdrawal reason returning after expiry keeps dates and version scope visible", async () => {
  const files = memoryFiles();
  const clock = makeClock(CHECK_A);
  const path = "/synthetic/withdrawal-notices.json";
  const entries = [
    {
      id: "saved-copy",
      source: "saved",
      beltName: BELT,
      version: WITHDRAWN_VERSION,
    },
    {
      id: "imported-copy",
      source: "imported",
      beltName: BELT,
      version: WITHDRAWN_VERSION,
    },
    {
      id: "saved-other-version",
      source: "saved",
      beltName: BELT,
      version: UNAFFECTED_VERSION,
    },
    {
      id: "imported-other-version",
      source: "imported",
      beltName: BELT,
      version: UNAFFECTED_VERSION,
    },
  ];

  const cache = (supplier) =>
    createNoticeCacheReopen({
      path,
      files: files.api,
      now: clock.now,
      maxAgeMs: MAX_AGE,
      supplier,
    });

  const first = await cache(() =>
    list([withdrawal(REASON_A, null)], "2026-12-20T07:00:00.000Z"),
  ).check({ belt: BELT, version: WITHDRAWN_VERSION });
  assert.equal(first.refreshed, true);
  assert.equal(first.saved.checkedAt, CHECK_A);
  assert.equal(first.noticeCheck.notice?.reason, REASON_A);

  const firstScope = review(entries, first.saved, clock.now());
  assert.deepEqual(
    firstScope.rows.map((row) => [row.source, row.version, row.scope]),
    [
      ["saved", WITHDRAWN_VERSION, "whole-belt"],
      ["imported", WITHDRAWN_VERSION, "whole-belt"],
      ["saved", UNAFFECTED_VERSION, "whole-belt"],
      ["imported", UNAFFECTED_VERSION, "whole-belt"],
    ],
  );

  clock.set("2026-12-22T08:00:00.000Z");
  const failed = await cache(() => {
    throw new Error("synthetic offline refresh failure");
  }).check({ belt: BELT, version: WITHDRAWN_VERSION });
  assert.equal(failed.refreshed, false);
  assert.match(failed.refreshError, /synthetic offline refresh failure/);
  assert.equal(failed.saved.checkedAt, CHECK_A);
  assert.equal(failed.noticeCheck.stale, true);
  assert.equal(failed.noticeCheck.lastChecked, CHECK_A);
  assert.equal(failed.noticeCheck.notice?.reason, REASON_A);
  const staleHtml = compare(first.noticeCheck, failed.noticeCheck);
  assert.match(staleHtml, /Freshness changed/);
  assert.match(staleHtml, new RegExp(CHECK_A));
  assert.match(staleHtml, /out of date/);
  assert.equal(files.writes, 1);

  clock.set(CHECK_B);
  const second = await cache(() =>
    list([withdrawal(REASON_B)], "2026-12-22T07:00:00.000Z"),
  ).check({ belt: BELT, version: WITHDRAWN_VERSION });
  assert.equal(second.refreshed, true);
  assert.equal(second.saved.checkedAt, CHECK_B);
  assert.equal(second.noticeCheck.notice?.reason, REASON_B);
  const secondScope = review(entries, second.saved, clock.now());
  assert.deepEqual(
    secondScope.rows.map((row) => [row.source, row.version, row.scope]),
    [
      ["saved", WITHDRAWN_VERSION, "version"],
      ["imported", WITHDRAWN_VERSION, "version"],
      ["saved", UNAFFECTED_VERSION, null],
      ["imported", UNAFFECTED_VERSION, null],
    ],
  );
  for (const row of secondScope.rows) {
    assert.equal(row.noticeCheck.lastChecked, CHECK_B);
  }
  const scopeChangeHtml = compare(first.noticeCheck, second.noticeCheck);
  assert.match(scopeChangeHtml, /Applies to: version 1\.2\.0/);
  assert.match(scopeChangeHtml, /Reason changed/);
  assert.match(scopeChangeHtml, new RegExp(REASON_A));
  assert.match(scopeChangeHtml, new RegExp(REASON_B));

  clock.set(CHECK_A_RETURN);
  const returned = await cache(() =>
    list([withdrawal(REASON_A)], "2026-12-24T07:00:00.000Z"),
  ).check({ belt: BELT, version: WITHDRAWN_VERSION });
  assert.equal(returned.refreshed, true);
  assert.equal(returned.saved.checkedAt, CHECK_A_RETURN);
  assert.equal(returned.noticeCheck.notice?.reason, REASON_A);
  const returnedScope = review(entries, returned.saved, clock.now());
  assert.deepEqual(
    returnedScope.rows.map((row) => [row.source, row.version, row.scope]),
    [
      ["saved", WITHDRAWN_VERSION, "version"],
      ["imported", WITHDRAWN_VERSION, "version"],
      ["saved", UNAFFECTED_VERSION, null],
      ["imported", UNAFFECTED_VERSION, null],
    ],
  );
  for (const row of returnedScope.rows) {
    assert.equal(row.noticeCheck.lastChecked, CHECK_A_RETURN);
  }

  const returnHtml = compare(second.noticeCheck, returned.noticeCheck);
  assert.match(returnHtml, /Reason changed/);
  assert.match(returnHtml, new RegExp(`Checked: ${CHECK_B}`));
  assert.match(returnHtml, new RegExp(`last checked on ${CHECK_A_RETURN}`));
  assert.match(returnHtml, new RegExp(REASON_A));
  assert.match(returnHtml, new RegExp(REASON_B));
  assert.equal(files.writes, 3);
});
