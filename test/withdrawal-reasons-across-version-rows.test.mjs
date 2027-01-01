import assert from "node:assert/strict";
import test from "node:test";
import {
  checkBeltNotice,
  readBeltNotices,
} from "../packages/core/src/belt-notices.ts";
import { pickerTableHeaderProblems } from "../packages/picker/src/picker-accessible-table-headers.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { withdrawalReasonChangeReview } from "../packages/picker/src/withdrawal-reason-change-review.ts";
import { withdrawalVersionTransitionTable } from "../packages/picker/src/withdrawal-version-transition-table.ts";

const BELT = "starter";
const INSTALLED = "1.2.0";
const OTHER_AFFECTED = "1.3.0";
const UNAFFECTED = "1.4.0";
const AVAILABLE = [OTHER_AFFECTED, UNAFFECTED];

const MAX_AGE_MS = 3_600_000;
const OLD_CHECKED_AT = "2026-12-29T10:00:00.000Z";
const NEW_CHECKED_AT = "2026-12-29T11:30:00.000Z";
const FRESH_NOW = new Date("2026-12-29T12:00:00.000Z");
const STALE_NOW = new Date("2026-12-29T12:30:00.001Z");

const SHARED_REASON = "Packaging integrity review is pending.";
const INSTALLED_REASON = "Pinned skill checksum mismatch in 1.2.0.";
const OTHER_REASON = "Unexpected tool flag added in 1.3.0.";
const HOLD_REASON = "Maintainer follow-up requested across all releases.";
const RETURN_REASON = "Replaced by a belt-wide withdrawal after triage.";

function makeSaved(notices, checkedAt = OLD_CHECKED_AT) {
  return {
    checkedAt,
    list: readBeltNotices({
      format_version: 1,
      generated_at: checkedAt,
      notices,
    }),
  };
}

function notice(overrides = {}) {
  return {
    belt: BELT,
    version: null,
    state: "withdrawn",
    reason: SHARED_REASON,
    at: "2026-12-28T09:00:00.000Z",
    ...overrides,
  };
}

function checkVersion(saved, version, now = FRESH_NOW) {
  return checkBeltNotice({
    belt: BELT,
    version,
    saved,
    now,
    maxAgeMs: MAX_AGE_MS,
  });
}

function renderTable(saved, now = FRESH_NOW) {
  const input = {
    belt: BELT,
    currentVersion: INSTALLED,
    availableVersions: AVAILABLE,
    saved,
    now,
    maxAgeMs: MAX_AGE_MS,
  };
  const before = structuredClone(input);
  const { rows, view } = withdrawalVersionTransitionTable(input);
  assert.deepEqual(input, before);
  assert.deepEqual(pickerTableHeaderProblems(view.body), []);

  const html = renderNodes(view.body);
  assert.doesNotMatch(
    html,
    /<(?:form|button|input|a)\b|\b(?:safe|recommended)\b/i,
  );

  const renderedRows = html.match(/<tr><th scope="row">.*?<\/tr>/gs) ?? [];
  assert.equal(renderedRows.length, rows.length);

  for (const [index, row] of rows.entries()) {
    const expectedCheck = checkVersion(saved, row.version, now);
    assert.deepEqual(row.noticeCheck, expectedCheck);
    assert.equal(
      row.noticeCheck.needsPerson,
      row.noticeCheck.status === "warn",
    );
    if (row.noticeCheck.status === "warn") {
      assert.match(row.noticeCheck.text, /You can still choose to load it\./);
    }
    assert.ok(renderedRows[index].includes(row.version));
    assert.ok(
      renderedRows[index].includes(
        row.noticeCheck.lastChecked ?? "Unavailable",
      ),
    );
  }

  return {
    rows,
    renderedRows,
    html,
    rowByVersion: new Map(
      rows.map((row, idx) => [row.version, { row, html: renderedRows[idx] }]),
    ),
  };
}

function renderChange(previousSaved, currentSaved, version, now = FRESH_NOW) {
  const previous = checkVersion(previousSaved, version, now);
  const current = checkVersion(currentSaved, version, now);
  const view = withdrawalReasonChangeReview({
    belt: BELT,
    version,
    previousBelt: BELT,
    previousVersion: version,
    previous,
    current,
  });
  const html = renderNodes(view.body);
  assert.doesNotMatch(
    html,
    /<(?:form|button|input|a)\b|\b(?:safe|recommended)\b/i,
  );
  return { previous, current, view, html };
}

test("belt-wide withdrawal replaced by version-specific notices updates each matching row without leaking", (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", () =>
    assert.fail("unexpected registry fetch"),
  );

  const beltWideSaved = makeSaved([notice()], OLD_CHECKED_AT);
  const splitSaved = makeSaved(
    [
      notice({ version: INSTALLED, reason: INSTALLED_REASON }),
      notice({ version: OTHER_AFFECTED, reason: OTHER_REASON }),
    ],
    NEW_CHECKED_AT,
  );

  const beforeTable = renderTable(beltWideSaved);
  for (const version of [INSTALLED, ...AVAILABLE]) {
    const entry = beforeTable.rowByVersion.get(version);
    assert.equal(entry.row.noticeCheck.status, "warn");
    assert.match(entry.html, /Withdrawn.*all versions/);
    assert.ok(entry.html.includes(SHARED_REASON));
  }

  const afterTable = renderTable(splitSaved);
  const installedRow = afterTable.rowByVersion.get(INSTALLED);
  assert.equal(installedRow.row.noticeCheck.status, "warn");
  assert.match(installedRow.html, /Current 1\.2\.0/);
  assert.match(installedRow.html, /Withdrawn.*this version/);
  assert.ok(installedRow.html.includes(INSTALLED_REASON));
  assert.ok(!installedRow.html.includes(OTHER_REASON));
  assert.ok(!installedRow.html.includes(SHARED_REASON));

  const otherRow = afterTable.rowByVersion.get(OTHER_AFFECTED);
  assert.equal(otherRow.row.noticeCheck.status, "warn");
  assert.match(otherRow.html, /Alternative 1\.3\.0/);
  assert.match(otherRow.html, /Withdrawn.*this version/);
  assert.ok(otherRow.html.includes(OTHER_REASON));
  assert.ok(!otherRow.html.includes(INSTALLED_REASON));

  const unaffectedRow = afterTable.rowByVersion.get(UNAFFECTED);
  assert.equal(unaffectedRow.row.noticeCheck.status, "clear");
  assert.match(unaffectedRow.html, /Alternative 1\.4\.0/);
  assert.match(unaffectedRow.html, /No matching notice in the saved list/);
  assert.ok(!unaffectedRow.html.includes(INSTALLED_REASON));
  assert.ok(!unaffectedRow.html.includes(OTHER_REASON));

  const installedChange = renderChange(beltWideSaved, splitSaved, INSTALLED);
  assert.match(
    installedChange.html,
    /Reason changed; the notice state is unchanged\./,
  );
  assert.match(installedChange.html, /Applies to: version 1\.2\.0/);
  assert.ok(installedChange.html.includes(INSTALLED_REASON));
  assert.ok(installedChange.html.includes(SHARED_REASON));
  assert.ok(installedChange.html.includes(OLD_CHECKED_AT));
  assert.ok(!installedChange.html.includes(OTHER_REASON));

  const otherChange = renderChange(beltWideSaved, splitSaved, OTHER_AFFECTED);
  assert.match(
    otherChange.html,
    /Reason changed; the notice state is unchanged\./,
  );
  assert.match(otherChange.html, /Applies to: version 1\.3\.0/);
  assert.ok(otherChange.html.includes(OTHER_REASON));
  assert.ok(!otherChange.html.includes(INSTALLED_REASON));

  const unaffectedChange = renderChange(beltWideSaved, splitSaved, UNAFFECTED);
  assert.match(unaffectedChange.html, /no matching notice/);
  assert.match(
    unaffectedChange.html,
    /does not establish that the earlier notice was lifted/,
  );
  assert.match(unaffectedChange.html, /Earlier saved result/);
  assert.ok(unaffectedChange.html.includes(SHARED_REASON));
  assert.ok(unaffectedChange.html.includes(OLD_CHECKED_AT));

  assert.equal(fetchMock.mock.callCount(), 0);
});

test("overlapping belt-wide and version-specific reasons stay scoped to matching versions", () => {
  const overlappingSaved = makeSaved(
    [
      notice({ state: "on-hold", version: null, reason: HOLD_REASON }),
      notice({
        state: "withdrawn",
        version: INSTALLED,
        reason: INSTALLED_REASON,
      }),
      notice({
        state: "withdrawn",
        version: OTHER_AFFECTED,
        reason: OTHER_REASON,
      }),
    ],
    NEW_CHECKED_AT,
  );

  const table = renderTable(overlappingSaved);

  const installedRow = table.rowByVersion.get(INSTALLED);
  assert.equal(installedRow.row.noticeCheck.status, "warn");
  assert.equal(installedRow.row.matchingNotices.length, 2);
  assert.match(installedRow.html, /Withdrawn.*this version/);
  assert.ok(installedRow.html.includes(INSTALLED_REASON));
  assert.match(installedRow.html, /On hold.*all versions/);
  assert.ok(installedRow.html.includes(HOLD_REASON));
  assert.ok(!installedRow.html.includes(OTHER_REASON));

  const otherRow = table.rowByVersion.get(OTHER_AFFECTED);
  assert.equal(otherRow.row.matchingNotices.length, 2);
  assert.match(otherRow.html, /Withdrawn.*this version/);
  assert.ok(otherRow.html.includes(OTHER_REASON));
  assert.match(otherRow.html, /On hold.*all versions/);
  assert.ok(otherRow.html.includes(HOLD_REASON));
  assert.ok(!otherRow.html.includes(INSTALLED_REASON));

  const unaffectedRow = table.rowByVersion.get(UNAFFECTED);
  assert.equal(unaffectedRow.row.matchingNotices.length, 1);
  assert.match(unaffectedRow.html, /On hold.*all versions/);
  assert.ok(unaffectedRow.html.includes(HOLD_REASON));
  assert.ok(!unaffectedRow.html.includes(INSTALLED_REASON));
  assert.ok(!unaffectedRow.html.includes(OTHER_REASON));

  const holdOnlySaved = makeSaved(
    [notice({ state: "on-hold", version: null, reason: HOLD_REASON })],
    OLD_CHECKED_AT,
  );
  const installedEscalation = renderChange(
    holdOnlySaved,
    overlappingSaved,
    INSTALLED,
  );
  assert.match(
    installedEscalation.html,
    /State changed from on hold to withdrawn\./,
  );
  assert.match(installedEscalation.html, /Applies to: version 1\.2\.0/);
  assert.ok(installedEscalation.html.includes(INSTALLED_REASON));
  assert.ok(installedEscalation.html.includes(HOLD_REASON));
});

test("unchanged reason text moving between scopes is distinct from a new reason across a return to belt-wide scope", () => {
  const beltWideSaved = makeSaved(
    [notice({ version: null, reason: SHARED_REASON })],
    OLD_CHECKED_AT,
  );
  const exactSameTextSameDate = makeSaved(
    [notice({ version: INSTALLED, reason: SHARED_REASON })],
    OLD_CHECKED_AT,
  );
  const exactSameTextNewDate = makeSaved(
    [notice({ version: INSTALLED, reason: SHARED_REASON })],
    NEW_CHECKED_AT,
  );
  const exactNewTextNewDate = makeSaved(
    [notice({ version: INSTALLED, reason: INSTALLED_REASON })],
    NEW_CHECKED_AT,
  );
  const returnSameTextNewDate = makeSaved(
    [notice({ version: null, reason: SHARED_REASON })],
    NEW_CHECKED_AT,
  );
  const returnNewTextNewDate = makeSaved(
    [notice({ version: null, reason: RETURN_REASON })],
    NEW_CHECKED_AT,
  );

  // Moving unchanged text from belt-wide to exact version with same timestamp.
  const sameDateMove = renderChange(
    beltWideSaved,
    exactSameTextSameDate,
    INSTALLED,
  );
  assert.match(
    sameDateMove.html,
    /No notice change was found in these saved results\./,
  );
  assert.doesNotMatch(sameDateMove.html, /Reason changed/);
  assert.match(sameDateMove.html, /Applies to: version 1\.2\.0/);

  // Moving unchanged text from belt-wide to exact version with newer timestamp.
  const newDateMove = renderChange(
    beltWideSaved,
    exactSameTextNewDate,
    INSTALLED,
  );
  assert.match(
    newDateMove.html,
    /Freshness changed; the notice content and state are unchanged\./,
  );
  assert.doesNotMatch(newDateMove.html, /Reason changed/);
  assert.match(newDateMove.html, /Applies to: version 1\.2\.0/);

  // Contrast with a genuinely new reason text at the same scope.
  const newReason = renderChange(beltWideSaved, exactNewTextNewDate, INSTALLED);
  assert.match(
    newReason.html,
    /Reason changed; the notice state is unchanged\./,
  );
  assert.match(newReason.html, /Applies to: version 1\.2\.0/);

  // Returning unchanged text from exact version back to belt-wide scope.
  const returnSameText = renderChange(
    exactSameTextSameDate,
    returnSameTextNewDate,
    INSTALLED,
  );
  assert.match(
    returnSameText.html,
    /Freshness changed; the notice content and state are unchanged\./,
  );
  assert.doesNotMatch(returnSameText.html, /Reason changed/);
  assert.match(returnSameText.html, /Applies to: all versions/);

  // Returning with a new belt-wide reason updates all version rows again.
  const returnTable = renderTable(returnNewTextNewDate);
  for (const version of [INSTALLED, ...AVAILABLE]) {
    const entry = returnTable.rowByVersion.get(version);
    assert.equal(entry.row.noticeCheck.status, "warn");
    assert.match(entry.html, /Withdrawn.*all versions/);
    assert.ok(entry.html.includes(RETURN_REASON));
  }
  const returnUnaffectedChange = renderChange(
    exactSameTextSameDate,
    returnNewTextNewDate,
    UNAFFECTED,
  );
  assert.match(
    returnUnaffectedChange.html,
    /A new notice applies to all versions\./,
  );
});

test("offline stale and missing copies preserve check dates and uncertainty wording", (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", () =>
    assert.fail("unexpected registry fetch"),
  );

  const freshBeltWide = makeSaved([notice()], OLD_CHECKED_AT);
  const staleSplit = makeSaved(
    [
      notice({ version: INSTALLED, reason: INSTALLED_REASON }),
      notice({ version: OTHER_AFFECTED, reason: OTHER_REASON }),
    ],
    NEW_CHECKED_AT,
  );

  const staleTable = renderTable(staleSplit, STALE_NOW);
  const installedStale = staleTable.rowByVersion.get(INSTALLED);
  assert.equal(installedStale.row.noticeCheck.status, "warn");
  assert.equal(installedStale.row.noticeCheck.stale, true);
  assert.equal(installedStale.row.noticeCheck.lastChecked, NEW_CHECKED_AT);
  assert.match(installedStale.html, /Withdrawn.*this version.*stale/i);
  assert.ok(installedStale.html.includes(NEW_CHECKED_AT));

  const unaffectedStale = staleTable.rowByVersion.get(UNAFFECTED);
  assert.equal(unaffectedStale.row.noticeCheck.status, "unknown");
  assert.equal(unaffectedStale.row.noticeCheck.stale, true);
  assert.equal(unaffectedStale.row.noticeCheck.lastChecked, NEW_CHECKED_AT);
  assert.match(unaffectedStale.html, /Unknown.*stale/i);
  assert.doesNotMatch(unaffectedStale.html, /No matching notice/);
  assert.ok(unaffectedStale.html.includes(NEW_CHECKED_AT));

  // Change review offline: previous fresh belt-wide vs stale split.
  const previousInstalled = checkVersion(freshBeltWide, INSTALLED, FRESH_NOW);
  const currentInstalled = checkVersion(staleSplit, INSTALLED, STALE_NOW);
  const installedReview = withdrawalReasonChangeReview({
    belt: BELT,
    version: INSTALLED,
    previousBelt: BELT,
    previousVersion: INSTALLED,
    previous: previousInstalled,
    current: currentInstalled,
  });
  const installedHtml = renderNodes(installedReview.body);
  assert.match(
    installedHtml,
    /Reason changed; the notice state is unchanged\./,
  );
  assert.match(installedHtml, /out of date/);
  assert.ok(installedHtml.includes(currentInstalled.lastChecked));
  assert.ok(installedHtml.includes(previousInstalled.lastChecked));

  const previousUnaffected = checkVersion(freshBeltWide, UNAFFECTED, FRESH_NOW);
  const currentUnaffected = checkVersion(staleSplit, UNAFFECTED, STALE_NOW);
  const unaffectedReview = withdrawalReasonChangeReview({
    belt: BELT,
    version: UNAFFECTED,
    previousBelt: BELT,
    previousVersion: UNAFFECTED,
    previous: previousUnaffected,
    current: currentUnaffected,
  });
  const unaffectedHtml = renderNodes(unaffectedReview.body);
  assert.match(unaffectedHtml, /The current status is unknown\./);
  assert.match(
    unaffectedHtml,
    /We cannot confirm that the earlier notice was lifted while offline\./,
  );
  assert.match(unaffectedHtml, /out of date/);
  assert.ok(unaffectedHtml.includes(currentUnaffected.lastChecked));
  assert.ok(unaffectedHtml.includes(previousUnaffected.lastChecked));
  assert.match(unaffectedHtml, /Earlier saved result/);

  // Missing saved copy leaves every version unknown and unavailable.
  const missingTable = renderTable(null, STALE_NOW);
  for (const version of [INSTALLED, ...AVAILABLE]) {
    const entry = missingTable.rowByVersion.get(version);
    assert.equal(entry.row.noticeCheck.status, "unknown");
    assert.equal(entry.row.noticeCheck.lastChecked, null);
    assert.match(entry.html, /Unknown.*Unavailable/);
  }

  assert.equal(fetchMock.mock.callCount(), 0);
});
