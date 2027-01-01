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
const INITIAL_CHECKED_AT = "2026-12-27T10:00:00.000Z";
const INITIAL_CHECKED_MS = Date.parse(INITIAL_CHECKED_AT);
const BEFORE_LIMIT = new Date(INITIAL_CHECKED_MS + MAX_AGE_MS - 1);
const AT_LIMIT = new Date(INITIAL_CHECKED_MS + MAX_AGE_MS);
const AFTER_LIMIT = new Date(INITIAL_CHECKED_MS + MAX_AGE_MS + 1);
const REPLACEMENT_CHECKED_AT = "2026-12-30T10:05:00.000Z";
const REPLACEMENT_NOW = new Date("2026-12-30T10:10:00.000Z");

const OLD_REASON = "Old synthetic withdrawal reason for starter 1.2.0.";
const NEW_REASON = "New synthetic withdrawal reason for starter 1.3.0.";

const warning = describeScore(
  { display: "10", level: "good" },
  { estimate: false, personPresent: true },
);

function makeBelt(requestId, name) {
  return {
    requestId,
    name,
    description: "Synthetic fixture belt details.",
    warning,
    items: [
      {
        id: `${requestId}-skill`,
        kind: "skill",
        name: "Fixture Writer",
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

function makeEntries() {
  return [
    makeEntry("saved-starter-120", "saved", "starter", "1.2.0"),
    makeEntry("imported-starter-130", "imported", "starter", "1.3.0"),
    makeEntry("imported-helper-200", "imported", "helper", "2.0.0"),
  ];
}

function makeList(notices, generated_at) {
  return readBeltNotices({ format_version: 1, generated_at, notices });
}

function makeNotice(overrides = {}) {
  return {
    belt: "starter",
    version: "1.2.0",
    state: "withdrawn",
    reason: OLD_REASON,
    at: "2026-12-26T09:00:00.000Z",
    ...overrides,
  };
}

function rowById(overview, id) {
  const row = overview.rows.find((candidate) => candidate.id === id);
  assert.ok(row, `expected row ${id}`);
  return row;
}

function assertNoLoadOrApproveActions(html) {
  assert.doesNotMatch(html, /value="load-items"/);
  assert.doesNotMatch(html, /value="review-notice"/);
  assert.doesNotMatch(html, /value="approve"/);
}

test("cancelling a detail review before, at, and after expiry preserves copy identity and last checked date", () => {
  const cases = [
    {
      label: "immediately before configured age limit",
      cancelAt: BEFORE_LIMIT,
      expectStale: false,
      expectStaleEntryIds: [],
    },
    {
      label: "at configured age limit",
      cancelAt: AT_LIMIT,
      expectStale: false,
      expectStaleEntryIds: [],
    },
    {
      label: "immediately after configured age limit",
      cancelAt: AFTER_LIMIT,
      expectStale: true,
      expectStaleEntryIds: [
        "saved-starter-120",
        "imported-starter-130",
        "imported-helper-200",
      ],
    },
  ];

  for (const scenario of cases) {
    let current = new Date(BEFORE_LIMIT.getTime());
    const clock = () => new Date(current.getTime());
    const entries = makeEntries();
    const initialSnapshot = {
      list: makeList([makeNotice()], INITIAL_CHECKED_AT),
      checkedAt: INITIAL_CHECKED_AT,
    };

    const overview = openWithdrawalOverview({
      entries,
      saved: initialSnapshot,
      maxAgeMs: MAX_AGE_MS,
      clock,
    });

    assert.equal(overview.screen.stage, "overview", scenario.label);
    assert.equal(overview.screen.snapshotStatus, "current", scenario.label);
    assert.equal(overview.screen.stale, false, scenario.label);
    assert.equal(overview.screen.lastChecked, INITIAL_CHECKED_AT);
    assert.deepEqual(overview.screen.counts, {
      total: 3,
      warn: 1,
      unknown: 0,
      clear: 2,
    });
    assert.equal(rowById(overview.screen, "saved-starter-120").source, "saved");
    assert.equal(
      rowById(overview.screen, "imported-starter-130").source,
      "imported",
    );
    assert.equal(
      rowById(overview.screen, "imported-helper-200").source,
      "imported",
    );
    assertNoLoadOrApproveActions(renderNodes(overview.body));

    const detail = transitionWithdrawalOverview(
      overview,
      { action: ["open-notice-review"], entry: ["saved-starter-120"] },
      clock,
    );
    assert.equal(detail.screen.stage, "notice-review", scenario.label);
    assert.equal(detail.screen.entryId, "saved-starter-120", scenario.label);
    assert.equal(detail.becameStale, false, scenario.label);
    const detailHtml = renderNodes(detail.body);
    assert.match(
      detailHtml,
      /Old synthetic withdrawal reason for starter 1\.2\.0\./,
    );
    assert.match(detailHtml, /Last checked: 2026-12-27T10:00:00\.000Z/);
    assertNoLoadOrApproveActions(detailHtml);

    current = new Date(scenario.cancelAt.getTime());
    const cancelled = transitionWithdrawalOverview(
      detail,
      { action: ["cancel-notice"], entry: ["saved-starter-120"] },
      clock,
    );

    assert.equal(cancelled.screen.stage, "cancelled", scenario.label);
    assert.equal(cancelled.screen.entryId, "saved-starter-120", scenario.label);
    assert.equal(
      cancelled.screen.evaluatedAt,
      scenario.cancelAt.toISOString(),
      scenario.label,
    );
    assert.equal(
      cancelled.screen.lastChecked,
      INITIAL_CHECKED_AT,
      scenario.label,
    );
    assert.equal(cancelled.screen.stale, scenario.expectStale, scenario.label);
    assert.equal(cancelled.becameStale, scenario.expectStale, scenario.label);
    assert.deepEqual(
      cancelled.staleEntryIds,
      scenario.expectStaleEntryIds,
      scenario.label,
    );

    const cancelledHtml = renderNodes(cancelled.body);
    assert.match(
      cancelledHtml,
      /Cancelled\. No belt was loaded or approved\./,
      scenario.label,
    );
    assert.match(
      cancelledHtml,
      /Last checked: 2026-12-27T10:00:00\.000Z/,
      scenario.label,
    );
    assert.match(
      cancelled.announcement,
      /Review cancelled\. No belt was loaded or approved\./,
      scenario.label,
    );
    assert.match(
      cancelled.announcement,
      /Last checked: 2026-12-27T10:00:00\.000Z/,
      scenario.label,
    );
    assertNoLoadOrApproveActions(cancelledHtml);

    if (scenario.expectStale) {
      assert.match(
        cancelled.announcement,
        /Previous assessment became stale for starter \(1\.2\.0\)\./,
        scenario.label,
      );
      assert.match(
        cancelled.announcement,
        /aged past the freshness limit without a new list arriving\./,
        scenario.label,
      );
      assert.match(
        cancelled.announcement,
        /Original reason retained: Old synthetic withdrawal reason for starter 1\.2\.0\./,
        scenario.label,
      );
      assert.match(
        cancelledHtml,
        /Previous assessment became stale for starter \(1\.2\.0\)\./,
        scenario.label,
      );
    } else {
      assert.doesNotMatch(
        cancelled.announcement,
        /became stale/i,
        scenario.label,
      );
      assert.doesNotMatch(
        cancelledHtml,
        /Previous assessment became stale/i,
        scenario.label,
      );
    }

    // Entries were never modified, removed, or replaced during the flow.
    assert.deepEqual(
      entries.map((entry) => ({
        id: entry.id,
        source: entry.source,
        beltName: entry.beltName,
        version: entry.version,
      })),
      [
        {
          id: "saved-starter-120",
          source: "saved",
          beltName: "starter",
          version: "1.2.0",
        },
        {
          id: "imported-starter-130",
          source: "imported",
          beltName: "starter",
          version: "1.3.0",
        },
        {
          id: "imported-helper-200",
          source: "imported",
          beltName: "helper",
          version: "2.0.0",
        },
      ],
    );
  }
});

test("replacement snapshot withdrawing a different version clears old reason from previously selected row", () => {
  let current = new Date(AT_LIMIT.getTime());
  const clock = () => new Date(current.getTime());
  const entries = makeEntries();

  const initial = openWithdrawalOverview({
    entries,
    saved: {
      list: makeList([makeNotice()], INITIAL_CHECKED_AT),
      checkedAt: INITIAL_CHECKED_AT,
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

  // Expire immediately when the user cancels the detail review.
  current = new Date(AFTER_LIMIT.getTime());
  const cancelled = transitionWithdrawalOverview(
    detail,
    { action: ["cancel-notice"], entry: ["saved-starter-120"] },
    clock,
  );
  assert.equal(cancelled.screen.stage, "cancelled");
  assert.equal(cancelled.becameStale, true);
  assert.equal(cancelled.screen.lastChecked, INITIAL_CHECKED_AT);
  assert.deepEqual(cancelled.staleEntryIds, [
    "saved-starter-120",
    "imported-starter-130",
    "imported-helper-200",
  ]);
  assert.match(cancelled.announcement, /starter \(1\.2\.0\)/);
  assert.match(cancelled.announcement, /Old synthetic withdrawal reason/);

  // Replacement snapshot arrives before revisiting the overview and withdraws 1.3.0 instead.
  current = new Date(REPLACEMENT_NOW.getTime());
  const refreshed = applyWithdrawalOverviewSnapshot(
    cancelled,
    {
      list: makeList(
        [
          makeNotice({
            belt: "starter",
            version: "1.3.0",
            reason: NEW_REASON,
            at: "2026-12-30T10:00:00.000Z",
          }),
        ],
        REPLACEMENT_CHECKED_AT,
      ),
      checkedAt: REPLACEMENT_CHECKED_AT,
    },
    clock,
  );

  assert.equal(refreshed.screen.stage, "overview");
  assert.equal(refreshed.screen.snapshotStatus, "current");
  assert.equal(refreshed.screen.stale, false);
  assert.equal(refreshed.becameStale, false);
  assert.deepEqual(refreshed.staleEntryIds, []);
  assert.equal(refreshed.screen.lastChecked, REPLACEMENT_CHECKED_AT);
  assert.deepEqual(refreshed.screen.counts, {
    total: 3,
    warn: 1,
    unknown: 0,
    clear: 2,
  });

  const savedOldRow = rowById(refreshed.screen, "saved-starter-120");
  assert.equal(savedOldRow.source, "saved");
  assert.equal(savedOldRow.version, "1.2.0");
  assert.equal(savedOldRow.noticeCheck.status, "clear");
  assert.equal(savedOldRow.noticeCheck.notice, null);
  assert.equal(savedOldRow.noticeCheck.stale, false);

  const importedNewRow = rowById(refreshed.screen, "imported-starter-130");
  assert.equal(importedNewRow.source, "imported");
  assert.equal(importedNewRow.version, "1.3.0");
  assert.equal(importedNewRow.noticeCheck.status, "warn");
  assert.equal(importedNewRow.noticeCheck.notice?.reason, NEW_REASON);
  assert.equal(importedNewRow.noticeCheck.stale, false);

  const helperRow = rowById(refreshed.screen, "imported-helper-200");
  assert.equal(helperRow.noticeCheck.status, "clear");

  const overviewHtml = renderNodes(refreshed.body);
  assert.match(overviewHtml, /Last checked: 2026-12-30T10:05:00\.000Z/);
  assert.match(
    overviewHtml,
    /New synthetic withdrawal reason for starter 1\.3\.0\./,
  );
  assert.doesNotMatch(
    overviewHtml,
    /Old synthetic withdrawal reason for starter 1\.2\.0\./,
  );
  assert.doesNotMatch(
    refreshed.announcement,
    /Old synthetic withdrawal reason/,
  );
  assert.doesNotMatch(refreshed.announcement, /became stale/i);
  assertNoLoadOrApproveActions(overviewHtml);

  // Previously selected row is now clear and cannot reopen with the old reason.
  const reopenOld = transitionWithdrawalOverview(
    refreshed,
    { action: ["open-notice-review"], entry: ["saved-starter-120"] },
    clock,
  );
  assert.equal(reopenOld.screen.stage, "overview");
  assert.doesNotMatch(
    renderNodes(reopenOld.body),
    /Old synthetic withdrawal reason/,
  );

  // Opening the newly withdrawn imported copy shows only the new reason.
  const openNew = transitionWithdrawalOverview(
    refreshed,
    { action: ["open-notice-review"], entry: ["imported-starter-130"] },
    clock,
  );
  assert.equal(openNew.screen.stage, "notice-review");
  assert.equal(openNew.screen.entryId, "imported-starter-130");
  assert.equal(openNew.becameStale, false);
  const newDetailHtml = renderNodes(openNew.body);
  assert.match(
    newDetailHtml,
    /New synthetic withdrawal reason for starter 1\.3\.0\./,
  );
  assert.doesNotMatch(
    newDetailHtml,
    /Old synthetic withdrawal reason for starter 1\.2\.0\./,
  );
  assert.match(newDetailHtml, /Last checked: 2026-12-30T10:05:00\.000Z/);
  assertNoLoadOrApproveActions(newDetailHtml);
});

test("without a prior snapshot, overview stays unknown across boundary times until replacement arrives", () => {
  let current = new Date(BEFORE_LIMIT.getTime());
  const clock = () => new Date(current.getTime());
  const entries = makeEntries();

  const initial = openWithdrawalOverview({
    entries,
    saved: null,
    maxAgeMs: MAX_AGE_MS,
    clock,
  });

  for (const timestamp of [BEFORE_LIMIT, AT_LIMIT, AFTER_LIMIT]) {
    current = new Date(timestamp.getTime());
    const revisited = transitionWithdrawalOverview(
      initial,
      { action: ["back-to-overview"] },
      clock,
    );
    assert.equal(revisited.screen.stage, "overview");
    assert.equal(revisited.screen.snapshotStatus, "missing");
    assert.equal(revisited.screen.stale, true);
    assert.equal(revisited.screen.lastChecked, null);
    assert.equal(revisited.becameStale, false);
    assert.deepEqual(revisited.staleEntryIds, []);
    assert.deepEqual(revisited.screen.counts, {
      total: 3,
      warn: 0,
      unknown: 3,
      clear: 0,
    });
    const html = renderNodes(revisited.body);
    assert.match(html, /Last checked: never\./);
    assert.doesNotMatch(html, /Previous assessment became stale/i);
    assertNoLoadOrApproveActions(html);

    const refusedOpen = transitionWithdrawalOverview(
      revisited,
      { action: ["open-notice-review"], entry: ["saved-starter-120"] },
      clock,
    );
    assert.equal(refusedOpen.screen.stage, "overview");

    const refusedCancel = transitionWithdrawalOverview(
      revisited,
      { action: ["cancel-notice"], entry: ["saved-starter-120"] },
      clock,
    );
    assert.equal(refusedCancel.screen.stage, "overview");
  }

  // First replacement snapshot arrives withdrawing only imported starter 1.3.0.
  current = new Date(REPLACEMENT_NOW.getTime());
  const refreshed = applyWithdrawalOverviewSnapshot(
    initial,
    {
      list: makeList(
        [
          makeNotice({
            belt: "starter",
            version: "1.3.0",
            reason: NEW_REASON,
            at: "2026-12-30T10:00:00.000Z",
          }),
        ],
        REPLACEMENT_CHECKED_AT,
      ),
      checkedAt: REPLACEMENT_CHECKED_AT,
    },
    clock,
  );

  assert.equal(refreshed.screen.stage, "overview");
  assert.equal(refreshed.screen.snapshotStatus, "current");
  assert.equal(refreshed.screen.stale, false);
  assert.equal(refreshed.becameStale, false);
  assert.deepEqual(refreshed.staleEntryIds, []);
  assert.equal(refreshed.screen.lastChecked, REPLACEMENT_CHECKED_AT);
  assert.deepEqual(refreshed.screen.counts, {
    total: 3,
    warn: 1,
    unknown: 0,
    clear: 2,
  });

  assert.equal(
    rowById(refreshed.screen, "saved-starter-120").noticeCheck.status,
    "clear",
  );
  assert.equal(
    rowById(refreshed.screen, "imported-starter-130").noticeCheck.status,
    "warn",
  );
  assert.equal(
    rowById(refreshed.screen, "imported-helper-200").noticeCheck.status,
    "clear",
  );
  const refreshedHtml = renderNodes(refreshed.body);
  assert.match(refreshedHtml, /Last checked: 2026-12-30T10:05:00\.000Z/);
  assert.match(
    refreshedHtml,
    /New synthetic withdrawal reason for starter 1\.3\.0\./,
  );
  assert.doesNotMatch(refreshedHtml, /Old synthetic withdrawal reason/);
  assertNoLoadOrApproveActions(refreshedHtml);

  const detail = transitionWithdrawalOverview(
    refreshed,
    { action: ["open-notice-review"], entry: ["imported-starter-130"] },
    clock,
  );
  assert.equal(detail.screen.stage, "notice-review");
  assert.equal(detail.screen.entryId, "imported-starter-130");
  const cancelled = transitionWithdrawalOverview(
    detail,
    { action: ["cancel-notice"], entry: ["imported-starter-130"] },
    clock,
  );
  assert.equal(cancelled.screen.stage, "cancelled");
  assert.equal(cancelled.screen.entryId, "imported-starter-130");
  assert.equal(cancelled.becameStale, false);
  assert.match(
    renderNodes(cancelled.body),
    /Cancelled\. No belt was loaded or approved\./,
  );
});

test("cancelling with wrong entry id returns safely to overview without stale reason carry-over", () => {
  let current = new Date(BEFORE_LIMIT.getTime());
  const clock = () => new Date(current.getTime());

  const initial = openWithdrawalOverview({
    entries: makeEntries(),
    saved: {
      list: makeList([makeNotice()], INITIAL_CHECKED_AT),
      checkedAt: INITIAL_CHECKED_AT,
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

  current = new Date(AFTER_LIMIT.getTime());
  const mismatchedCancel = transitionWithdrawalOverview(
    detail,
    { action: ["cancel-notice"], entry: ["imported-starter-130"] },
    clock,
  );
  assert.equal(mismatchedCancel.screen.stage, "overview");
  assert.equal(mismatchedCancel.becameStale, true);
  assert.deepEqual(mismatchedCancel.staleEntryIds, [
    "saved-starter-120",
    "imported-starter-130",
    "imported-helper-200",
  ]);
  assert.equal(
    rowById(mismatchedCancel.screen, "imported-starter-130").noticeCheck.status,
    "unknown",
  );
  assert.equal(
    rowById(mismatchedCancel.screen, "imported-starter-130").noticeCheck.notice,
    null,
  );
});
