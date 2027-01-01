import assert from "node:assert/strict";
import test from "node:test";
import { compareConnectorReplayFieldAssociations } from "../packages/core/src/connector-replay-field-associations.ts";

const makeListing = (overrides = {}) => ({
  source: "site-a",
  name: "Shared Tool",
  listingUrl: "https://listings.example.test/tools/shared",
  provider: "Provider Shared",
  description: "Reusable synthetic listing",
  scores: [{ label: "quality", value: 8, max: 10 }],
  tags: ["alpha", "beta"],
  categories: ["utilities"],
  ...overrides,
});

const okResult = (results, dropped = 0, more = false) => ({
  ok: true,
  results,
  dropped,
  more,
});

const failureResult = (kind = "offline", message = "synthetic failure") => ({
  ok: false,
  kind,
  message,
});

test("consumes repeated rows in FIFO order when separated by a changed provider", () => {
  const repeated = makeListing();
  const expectedChanged = makeListing({ provider: "Provider Expected" });
  const actualChanged = makeListing({ provider: "Provider Actual" });

  const report = compareConnectorReplayFieldAssociations(
    okResult([repeated, expectedChanged, { ...repeated }, { ...repeated }]),
    okResult([
      { ...repeated },
      { ...repeated },
      actualChanged,
      { ...repeated },
    ]),
  );

  assert.equal(report.comparable, true);
  assert.equal(report.status, "mismatch");
  assert.equal(report.matches, false);
  assert.equal(report.associationsMatch, false);
  assert.equal(report.hasFieldMismatches, true);
  assert.equal(report.hasAmbiguousGroups, false);
  assert.equal(report.hasCountMismatches, false);
  assert.equal(report.groups.length, 1);

  const group = report.groups[0];
  assert.equal(group.status, "mismatch");
  assert.equal(group.expectedCount, 4);
  assert.equal(group.actualCount, 4);
  assert.deepEqual(
    group.exactMatches.map(({ expectedIndex, actualIndex }) => ({
      expectedIndex,
      actualIndex,
    })),
    [
      { expectedIndex: 0, actualIndex: 0 },
      { expectedIndex: 2, actualIndex: 1 },
      { expectedIndex: 3, actualIndex: 3 },
    ],
  );
  assert.equal(group.mismatch.expectedIndex, 1);
  assert.equal(group.mismatch.actualIndex, 2);
  assert.deepEqual(group.differingFields, ["provider"]);
  assert.deepEqual(group.mismatch.differences, [
    {
      field: "provider",
      expected: "Provider Expected",
      actual: "Provider Actual",
      expectedPresent: true,
      actualPresent: true,
    },
  ]);
  assert.deepEqual(report.totals, {
    expectedRows: 4,
    actualRows: 4,
    groupCount: 1,
    matchedGroupCount: 0,
    mismatchedGroupCount: 1,
    ambiguousGroupCount: 0,
    missingOnlyGroupCount: 0,
    extraOnlyGroupCount: 0,
    exactMatchCount: 3,
    pairedMismatchCount: 1,
    unmatchedExpectedCount: 0,
    unmatchedActualCount: 0,
  });
});

test("keeps reordered tags distinct from exact repeated occurrences", () => {
  const repeated = makeListing({ tags: ["search", "offline"] });
  const expectedTagged = makeListing({ tags: ["alpha", "beta"] });
  const actualTagged = makeListing({ tags: ["beta", "alpha"] });

  const report = compareConnectorReplayFieldAssociations(
    okResult([repeated, expectedTagged, { ...repeated }]),
    okResult([actualTagged, { ...repeated }, { ...repeated }]),
  );

  assert.equal(report.status, "mismatch");
  assert.equal(report.matches, false);
  assert.equal(report.hasFieldMismatches, true);
  assert.equal(report.groups.length, 1);

  const group = report.groups[0];
  assert.deepEqual(
    group.exactMatches.map(({ expectedIndex, actualIndex }) => ({
      expectedIndex,
      actualIndex,
    })),
    [
      { expectedIndex: 0, actualIndex: 1 },
      { expectedIndex: 2, actualIndex: 2 },
    ],
  );
  assert.equal(group.mismatch.expectedIndex, 1);
  assert.equal(group.mismatch.actualIndex, 0);
  assert.deepEqual(group.differingFields, ["tags"]);
  assert.deepEqual(group.mismatch.differences, [
    {
      field: "tags",
      expected: ["alpha", "beta"],
      actual: ["beta", "alpha"],
      expectedPresent: true,
      actualPresent: true,
    },
  ]);
});

test("keeps missing occurrence separate from an extra identical listing on another site", () => {
  const sharedUrl = "https://listings.example.test/tools/same-url";
  const siteA = makeListing({ source: "site-a", listingUrl: sharedUrl });
  const siteB = makeListing({ source: "site-b", listingUrl: sharedUrl });

  const report = compareConnectorReplayFieldAssociations(
    okResult([siteA, siteB, { ...siteA }, { ...siteA }]),
    okResult([{ ...siteA }, { ...siteB }, { ...siteA }, { ...siteB }]),
  );

  assert.equal(report.status, "mismatch");
  assert.equal(report.matches, false);
  assert.equal(report.hasFieldMismatches, false);
  assert.equal(report.hasAmbiguousGroups, false);
  assert.equal(report.hasCountMismatches, true);
  assert.equal(report.groups.length, 2);

  const groupA = report.groups[0];
  assert.equal(groupA.source, "site-a");
  assert.equal(groupA.status, "missing-only");
  assert.equal(groupA.expectedCount, 3);
  assert.equal(groupA.actualCount, 2);
  assert.deepEqual(
    groupA.exactMatches.map(({ expectedIndex, actualIndex }) => ({
      expectedIndex,
      actualIndex,
    })),
    [
      { expectedIndex: 0, actualIndex: 0 },
      { expectedIndex: 2, actualIndex: 2 },
    ],
  );
  assert.deepEqual(
    groupA.unmatchedExpected.map((entry) => entry.index),
    [3],
  );
  assert.deepEqual(groupA.unmatchedActual, []);

  const groupB = report.groups[1];
  assert.equal(groupB.source, "site-b");
  assert.equal(groupB.status, "extra-only");
  assert.equal(groupB.expectedCount, 1);
  assert.equal(groupB.actualCount, 2);
  assert.deepEqual(
    groupB.exactMatches.map(({ expectedIndex, actualIndex }) => ({
      expectedIndex,
      actualIndex,
    })),
    [{ expectedIndex: 1, actualIndex: 1 }],
  );
  assert.deepEqual(groupB.unmatchedExpected, []);
  assert.deepEqual(
    groupB.unmatchedActual.map((entry) => entry.index),
    [3],
  );
});

test("distinguishes absent fields from present empty values across repeated rows", () => {
  const absentRow = makeListing({ description: undefined, tags: undefined });
  const emptyRow = makeListing({ description: "", tags: [] });

  const report = compareConnectorReplayFieldAssociations(
    okResult([absentRow, { ...absentRow }]),
    okResult([{ ...absentRow }, emptyRow]),
  );

  assert.equal(report.status, "mismatch");
  assert.equal(report.matches, false);
  assert.equal(report.hasFieldMismatches, true);

  const group = report.groups[0];
  assert.deepEqual(
    group.exactMatches.map(({ expectedIndex, actualIndex }) => ({
      expectedIndex,
      actualIndex,
    })),
    [{ expectedIndex: 0, actualIndex: 0 }],
  );
  assert.equal(group.mismatch.expectedIndex, 1);
  assert.equal(group.mismatch.actualIndex, 1);
  assert.deepEqual(group.differingFields, ["description", "tags"]);
  assert.deepEqual(group.mismatch.differences, [
    {
      field: "description",
      expected: undefined,
      actual: "",
      expectedPresent: false,
      actualPresent: true,
    },
    {
      field: "tags",
      expected: undefined,
      actual: [],
      expectedPresent: false,
      actualPresent: true,
    },
  ]);

  const reversed = compareConnectorReplayFieldAssociations(
    okResult([emptyRow, absentRow]),
    okResult([{ ...emptyRow }, emptyRow]),
  );
  assert.equal(reversed.groups[0].mismatch.expectedIndex, 1);
  assert.equal(reversed.groups[0].mismatch.actualIndex, 1);
  assert.deepEqual(reversed.groups[0].mismatch.differences, [
    {
      field: "description",
      expected: undefined,
      actual: "",
      expectedPresent: false,
      actualPresent: true,
    },
    {
      field: "tags",
      expected: undefined,
      actual: [],
      expectedPresent: false,
      actualPresent: true,
    },
  ]);
});

test("reports ambiguous field sets and preserves original remaining order after canceling duplicates", () => {
  const shared = makeListing({ provider: "Shared" });
  const expFirst = makeListing({ provider: "One", tags: ["a", "b"] });
  const expSecond = makeListing({ provider: "Two", tags: ["c", "d"] });
  const actFirst = makeListing({ provider: "Two", tags: ["b", "a"] });
  const actSecond = makeListing({ provider: "One", tags: ["d", "c"] });

  const report = compareConnectorReplayFieldAssociations(
    okResult([shared, expFirst, { ...shared }, expSecond]),
    okResult([actFirst, { ...shared }, actSecond, { ...shared }]),
  );

  assert.equal(report.status, "ambiguous");
  assert.equal(report.matches, false);
  assert.equal(report.associationsMatch, false);
  assert.equal(report.hasAmbiguousGroups, true);
  assert.equal(report.ambiguousGroups.length, 1);

  const group = report.ambiguousGroups[0];
  assert.equal(group.status, "ambiguous");
  assert.equal(group.ambiguous, true);
  assert.equal(group.mismatch, null);
  assert.deepEqual(
    group.exactMatches.map(({ expectedIndex, actualIndex }) => ({
      expectedIndex,
      actualIndex,
    })),
    [
      { expectedIndex: 0, actualIndex: 1 },
      { expectedIndex: 2, actualIndex: 3 },
    ],
  );
  assert.deepEqual(
    group.unmatchedExpected.map((entry) => entry.index),
    [1, 3],
  );
  assert.deepEqual(
    group.unmatchedActual.map((entry) => entry.index),
    [0, 2],
  );
  assert.deepEqual(group.differingFields, ["provider", "tags"]);
});

test("preserves failure summaries separately from empty successful pages", () => {
  const failureVsEmpty = compareConnectorReplayFieldAssociations(
    failureResult("offline"),
    okResult([], 0),
  );
  assert.equal(failureVsEmpty.comparable, false);
  assert.equal(failureVsEmpty.status, "outcome-mismatch");
  assert.equal(failureVsEmpty.matches, false);
  assert.deepEqual(failureVsEmpty.expected, {
    outcome: "failure",
    failureKind: "offline",
    rowCount: null,
    dropped: null,
  });
  assert.deepEqual(failureVsEmpty.actual, {
    outcome: "ok",
    rowCount: 0,
    dropped: 0,
  });

  const emptyVsFailure = compareConnectorReplayFieldAssociations(
    okResult([], 2),
    failureResult("sign-in-needed"),
  );
  assert.equal(emptyVsFailure.comparable, false);
  assert.equal(emptyVsFailure.status, "outcome-mismatch");
  assert.equal(emptyVsFailure.matches, false);
  assert.deepEqual(emptyVsFailure.expected, {
    outcome: "ok",
    rowCount: 0,
    dropped: 2,
  });
  assert.deepEqual(emptyVsFailure.actual, {
    outcome: "failure",
    failureKind: "sign-in-needed",
    rowCount: null,
    dropped: null,
  });

  const sameFailure = compareConnectorReplayFieldAssociations(
    failureResult("limit-reached", "first"),
    failureResult("limit-reached", "second"),
  );
  assert.equal(sameFailure.comparable, false);
  assert.equal(sameFailure.status, "failure-match");
  assert.equal(sameFailure.matches, true);

  const differentFailure = compareConnectorReplayFieldAssociations(
    failureResult("offline"),
    failureResult("bad-response"),
  );
  assert.equal(differentFailure.comparable, false);
  assert.equal(differentFailure.status, "failure-mismatch");
  assert.equal(differentFailure.matches, false);
});

test("handles a long run of identical listings while preserving FIFO match indexes and diffs", () => {
  const runLength = 5000;
  const repeated = makeListing();
  const expectedVariant = makeListing({
    provider: "Provider Before",
    tags: ["one", "two"],
  });
  const actualVariant = makeListing({
    provider: "Provider After",
    tags: ["two", "one"],
  });

  const expectedRows = [];
  const actualRows = [];
  for (let i = 0; i < runLength; i += 1) {
    expectedRows.push(repeated);
    actualRows.push(repeated);
  }
  expectedRows.push(expectedVariant);
  actualRows.push(actualVariant);

  const report = compareConnectorReplayFieldAssociations(
    okResult(expectedRows),
    okResult(actualRows),
  );

  assert.equal(report.status, "mismatch");
  assert.equal(report.matches, false);
  assert.equal(report.totals.exactMatchCount, runLength);
  assert.equal(report.totals.pairedMismatchCount, 1);

  const group = report.groups[0];
  assert.equal(group.exactMatches.length, runLength);
  for (let i = 0; i < runLength; i += 1) {
    assert.equal(group.exactMatches[i].expectedIndex, i);
    assert.equal(group.exactMatches[i].actualIndex, i);
  }
  assert.equal(group.mismatch.expectedIndex, runLength);
  assert.equal(group.mismatch.actualIndex, runLength);
  assert.deepEqual(group.differingFields, ["provider", "tags"]);
});
