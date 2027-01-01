import assert from "node:assert/strict";
import test from "node:test";
import { checkBeltNotice } from "../packages/core/src/belt-notices.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { reviewWithdrawalConcurrentReasons } from "../packages/picker/src/withdrawal-concurrent-reasons.ts";
import { withdrawalCopyVersionHandoff } from "../packages/picker/src/withdrawal-copy-version-handoff.ts";

const maxAgeMs = 3 * 24 * 60 * 60 * 1000;
const beltName = "starter";
const previousVersion = "2.0.0";
const olderWithdrawnVersion = "1.0.0";

const initialNow = new Date("2026-12-30T12:00:00.000Z");
const initialGeneratedAt = "2026-12-29T09:00:00.000Z";
const initialCheckedAt = "2026-12-29T10:00:00.000Z";

const laterNow = new Date("2026-12-31T12:00:00.000Z");
const laterGeneratedAt = "2026-12-31T08:30:00.000Z";
const laterCheckedAt = "2026-12-31T09:45:00.000Z";

const beltWideNotice = {
  belt: beltName,
  version: null,
  state: "on-hold",
  reason: "Whole belt synthetic review is pending.",
  at: "2026-12-28T07:00:00.000Z",
};

const previousVersionNotice = {
  belt: beltName,
  version: previousVersion,
  state: "on-hold",
  reason: "Release 2.0.0 synthetic verification is pending.",
  at: "2026-12-28T08:00:00.000Z",
};

const olderVersionNotice = {
  belt: beltName,
  version: olderWithdrawnVersion,
  state: "withdrawn",
  reason: "Older release 1.0.0 synthetic defect.",
  at: "2026-12-27T06:00:00.000Z",
};

function makeHandoffInput(snapshot, now = initialNow) {
  return {
    beltName,
    savedCopy: {
      id: "saved-copy",
      source: "saved",
      version: previousVersion,
    },
    replacementVersion: olderWithdrawnVersion,
    otherCopies: [
      {
        id: "imported-copy",
        source: "imported",
        version: olderWithdrawnVersion,
      },
    ],
    snapshot,
    now,
    maxAgeMs,
  };
}

function makeSnapshot(checkedAt, generatedAt, notices) {
  return {
    checkedAt,
    list: {
      format_version: 1,
      generated_at: generatedAt,
      notices,
    },
  };
}

function assertMatchesAuthorities(result, input) {
  assert.equal(result.rows.length, 3);
  for (const row of result.rows) {
    const directCheck = checkBeltNotice({
      belt: input.beltName,
      version: row.version,
      saved: input.snapshot,
      now: input.now,
      maxAgeMs: input.maxAgeMs,
    });
    const concurrent = reviewWithdrawalConcurrentReasons({
      belt: input.beltName,
      version: row.version,
      saved: input.snapshot,
      now: input.now,
      maxAgeMs: input.maxAgeMs,
    });

    assert.deepEqual(row.noticeCheck, directCheck);
    assert.deepEqual(row.noticeCheck, concurrent.noticeCheck);
    assert.equal(row.status, directCheck.status);
    assert.equal(row.stale, directCheck.stale);
    assert.equal(row.lastChecked, directCheck.lastChecked);
    assert.deepEqual(row.matchingNotices, concurrent.matchingNotices);
  }
}

function assertDistinctIdentities(result) {
  assert.deepEqual(
    result.rows.map(({ id, source, role, version }) => [
      id,
      source,
      role,
      version,
    ]),
    [
      ["saved-copy", "saved", "previous", previousVersion],
      ["saved-copy", "saved", "replacement", olderWithdrawnVersion],
      ["imported-copy", "imported", "other-copy", olderWithdrawnVersion],
    ],
  );
  assert.notEqual(result.rows[1].id, result.rows[2].id);
  assert.notEqual(result.rows[1].source, result.rows[2].source);
  assert.notEqual(result.rows[1].role, result.rows[2].role);
}

function assertReadOnlyExplanation(result, html) {
  assert.match(
    html,
    /This read-only comparison does not load the belt or decide what to do\./,
  );
  assert.match(
    result.view.announcement ?? "",
    /Read-only withdrawal status comparison by saved copy version\./,
  );
  assert.doesNotMatch(
    html,
    /<(?:form|button|input|a|script)\b|load this belt|choose this version|recommended version/i,
  );
}

test("rollback to an older withdrawn version with an imported twin keeps distinct identities and matches authorities", () => {
  const snapshot = makeSnapshot(initialCheckedAt, initialGeneratedAt, [
    beltWideNotice,
    previousVersionNotice,
    olderVersionNotice,
  ]);
  const input = makeHandoffInput(snapshot, initialNow);
  const before = structuredClone(input);

  const result = withdrawalCopyVersionHandoff(input);
  const html = renderNodes(result.view.body);

  assert.deepEqual(input, before);
  assertDistinctIdentities(result);
  assertMatchesAuthorities(result, input);
  assertReadOnlyExplanation(result, html);

  assert.deepEqual(
    result.rows.map(({ status, stale, lastChecked }) => [
      status,
      stale,
      lastChecked,
    ]),
    [
      ["warn", false, initialCheckedAt],
      ["warn", false, initialCheckedAt],
      ["warn", false, initialCheckedAt],
    ],
  );

  // Previous 2.0.0 matches its own exact-version notice and the belt-wide notice.
  assert.equal(result.rows[0].matchingNotices.length, 2);
  assert.deepEqual(
    result.rows[0].matchingNotices.map((entry) => entry.scope),
    ["belt-wide", "exact-version"],
  );

  // Both 1.0.0 copies match the exact withdrawn notice first, then the belt-wide notice.
  for (const row of [result.rows[1], result.rows[2]]) {
    assert.deepEqual(
      row.matchingNotices.map(({ notice, scope, primary }) => [
        notice.state,
        notice.version,
        scope,
        primary,
      ]),
      [
        ["withdrawn", olderWithdrawnVersion, "exact-version", true],
        ["on-hold", null, "belt-wide", false],
      ],
    );
  }

  assert.match(html, /Previous version 2\.0\.0/);
  assert.match(html, /Replacement version 1\.0\.0/);
  assert.match(html, /Imported copy 1\.0\.0/);
  assert.match(html, /Whole belt synthetic review is pending\./);
  assert.match(html, /Older release 1\.0\.0 synthetic defect\./);
  assert.match(
    html,
    /Earlier version reason.*Release 2\.0\.0 synthetic verification is pending\./,
  );
  assert.match(
    html,
    /This reason does not match the replacement version\. The version change does not establish that the earlier notice was lifted\./,
  );
  assert.equal(html.match(/<td>2026-12-29T10:00:00\.000Z<\/td>/g)?.length, 3);
  assert.doesNotMatch(html, /2026-12-29T09:00:00\.000Z/);
  assert.doesNotMatch(html, /2026-12-28T07:00:00\.000Z/);
  assert.doesNotMatch(html, /2026-12-28T08:00:00\.000Z/);
  assert.doesNotMatch(html, /2026-12-27T06:00:00\.000Z/);
});

test("later offline snapshot with only the older withdrawn reason updates the date and clears prior unmatched rows", () => {
  const initialSnapshot = makeSnapshot(initialCheckedAt, initialGeneratedAt, [
    beltWideNotice,
    previousVersionNotice,
    olderVersionNotice,
  ]);
  const initialInput = makeHandoffInput(initialSnapshot, initialNow);
  const initialBefore = structuredClone(initialInput);
  const initialResult = withdrawalCopyVersionHandoff(initialInput);
  assert.deepEqual(initialInput, initialBefore);

  const laterSnapshot = makeSnapshot(laterCheckedAt, laterGeneratedAt, [
    olderVersionNotice,
  ]);
  const laterInput = makeHandoffInput(laterSnapshot, laterNow);
  const laterBefore = structuredClone(laterInput);
  const laterResult = withdrawalCopyVersionHandoff(laterInput);
  const laterHtml = renderNodes(laterResult.view.body);

  assert.deepEqual(laterInput, laterBefore);
  assert.deepEqual(initialInput, initialBefore);
  assert.equal(initialResult.rows[0].matchingNotices.length, 2);

  assertDistinctIdentities(laterResult);
  assertMatchesAuthorities(laterResult, laterInput);
  assertReadOnlyExplanation(laterResult, laterHtml);

  assert.deepEqual(
    laterResult.rows.map(({ status, stale, lastChecked }) => [
      status,
      stale,
      lastChecked,
    ]),
    [
      ["clear", false, laterCheckedAt],
      ["warn", false, laterCheckedAt],
      ["warn", false, laterCheckedAt],
    ],
  );
  assert.equal(laterResult.rows[0].matchingNotices.length, 0);
  assert.equal(laterResult.rows[1].matchingNotices.length, 1);
  assert.equal(laterResult.rows[2].matchingNotices.length, 1);
  assert.deepEqual(
    laterResult.rows[1].matchingNotices[0].notice,
    olderVersionNotice,
  );
  assert.deepEqual(
    laterResult.rows[2].matchingNotices[0].notice,
    olderVersionNotice,
  );

  assert.match(laterHtml, /No matching notice in the saved snapshot\./);
  assert.match(laterHtml, /Older release 1\.0\.0 synthetic defect\./);
  assert.doesNotMatch(laterHtml, /Whole belt synthetic review is pending\./);
  assert.doesNotMatch(
    laterHtml,
    /Release 2\.0\.0 synthetic verification is pending\./,
  );
  assert.doesNotMatch(laterHtml, /Earlier version reason/);
  assert.equal(
    laterHtml.match(/<td>2026-12-31T09:45:00\.000Z<\/td>/g)?.length,
    3,
  );
  assert.doesNotMatch(laterHtml, /2026-12-29T10:00:00\.000Z/);
  assert.doesNotMatch(laterHtml, /2026-12-31T08:30:00\.000Z/);
  assert.doesNotMatch(laterHtml, /2026-12-27T06:00:00\.000Z/);
});

test("absent snapshot reports unknown status for every row without inventing a check date", () => {
  const input = makeHandoffInput(null, laterNow);
  const before = structuredClone(input);

  const result = withdrawalCopyVersionHandoff(input);
  const html = renderNodes(result.view.body);

  assert.deepEqual(input, before);
  assertDistinctIdentities(result);
  assertMatchesAuthorities(result, input);
  assertReadOnlyExplanation(result, html);

  assert.deepEqual(
    result.rows.map(({ status, stale, lastChecked }) => [
      status,
      stale,
      lastChecked,
    ]),
    [
      ["unknown", true, null],
      ["unknown", true, null],
      ["unknown", true, null],
    ],
  );
  for (const row of result.rows) {
    assert.deepEqual(row.matchingNotices, []);
  }

  assert.equal(
    html.match(/Status is unknown in the saved notice snapshot\./g)?.length,
    3,
  );
  assert.equal(html.match(/<td>Unavailable \(stale\)<\/td>/g)?.length, 3);
  assert.doesNotMatch(html, /Earlier version reason/);
  assert.doesNotMatch(html, /2026-12-29T10:00:00\.000Z/);
  assert.doesNotMatch(html, /2026-12-31T09:45:00\.000Z/);
  assert.doesNotMatch(html, /synthetic defect|review is pending/i);
});

test("stale later snapshot with only the older withdrawn reason leaves previous unknown and keeps check date", () => {
  const staleCheckedAt = "2026-12-20T10:00:00.000Z";
  const staleGeneratedAt = "2026-12-20T09:00:00.000Z";
  const snapshot = makeSnapshot(staleCheckedAt, staleGeneratedAt, [
    olderVersionNotice,
  ]);
  const input = makeHandoffInput(snapshot, initialNow);
  const before = structuredClone(input);

  const result = withdrawalCopyVersionHandoff(input);
  const html = renderNodes(result.view.body);

  assert.deepEqual(input, before);
  assertDistinctIdentities(result);
  assertMatchesAuthorities(result, input);
  assertReadOnlyExplanation(result, html);

  assert.deepEqual(
    result.rows.map(({ status, stale, lastChecked }) => [
      status,
      stale,
      lastChecked,
    ]),
    [
      ["unknown", true, staleCheckedAt],
      ["warn", true, staleCheckedAt],
      ["warn", true, staleCheckedAt],
    ],
  );
  assert.equal(
    html.match(/<td>2026-12-20T10:00:00\.000Z \(stale\)<\/td>/g)?.length,
    3,
  );
  assert.doesNotMatch(html, /2026-12-20T09:00:00\.000Z/);
  assert.match(html, /Status is unknown in the saved notice snapshot\./);
  assert.match(html, /Older release 1\.0\.0 synthetic defect\./);
});
