import assert from "node:assert/strict";
import test from "node:test";
import { compareConnectorReplayCombinedTrace } from "../packages/core/src/connector-replay-combined-trace.ts";
import { compareConnectorReplayFieldAssociations } from "../packages/core/src/connector-replay-field-associations.ts";

const SOURCE = "synthetic-catalog";
const SHARED_URL = "https://catalog.example.test/listings/shared";
const ANCHOR_URL = "https://catalog.example.test/listings/anchor";

const makeListing = (overrides = {}) => ({
  source: SOURCE,
  name: "Shared Listing",
  listingUrl: SHARED_URL,
  scores: [{ label: "quality", value: 8, max: 10 }],
  ...overrides,
});

const occurrenceA = makeListing({
  provider: "provider-alpha",
  sourceVersion: "1.2.0",
  tags: ["alpha", "fast"],
  categories: ["testing"],
});

const occurrenceB = makeListing({
  provider: "provider-beta",
  sourceVersion: "2.5.0",
  tags: ["beta", "thorough"],
  categories: ["auditing"],
});

const anchorListing = makeListing({
  name: "Anchor Listing",
  listingUrl: ANCHOR_URL,
  provider: "provider-anchor",
  sourceVersion: "1.0.0",
  tags: ["anchor"],
  categories: ["utilities"],
});

const okResult = (results, options = {}) => ({
  ok: true,
  results,
  more: false,
  dropped: 0,
  ...options,
});

const offlineResult = (message = "synthetic offline failure") => ({
  ok: false,
  kind: "offline",
  message,
});

test("reordering duplicate records keeps combined trace equal and marks field associations order-changed", () => {
  const expectedTrace = [okResult([occurrenceA, anchorListing, occurrenceB])];
  const reorderedTrace = [okResult([occurrenceB, occurrenceA, anchorListing])];
  const expectedSnapshot = structuredClone(expectedTrace);
  const reorderedSnapshot = structuredClone(reorderedTrace);

  assert.deepEqual(
    compareConnectorReplayCombinedTrace(expectedTrace, reorderedTrace),
    { equal: true },
  );

  const report = compareConnectorReplayFieldAssociations(
    expectedTrace[0],
    reorderedTrace[0],
  );
  assert.equal(report.comparable, true);
  assert.equal(report.status, "order-changed");
  assert.equal(report.matches, true);
  assert.equal(report.associationsMatch, true);
  assert.equal(report.orderMatches, false);
  assert.equal(report.orderChanged, true);
  assert.equal(report.hasFieldMismatches, false);
  assert.equal(report.hasAmbiguousGroups, false);
  assert.equal(report.hasCountMismatches, false);
  assert.equal(report.totals.expectedRows, 3);
  assert.equal(report.totals.actualRows, 3);
  assert.equal(report.totals.exactMatchCount, 3);

  const sharedGroup = report.groups.find(
    (group) => group.source === SOURCE && group.listingUrl === SHARED_URL,
  );
  assert.ok(sharedGroup);
  assert.equal(sharedGroup.status, "matched");
  assert.equal(sharedGroup.expectedCount, 2);
  assert.equal(sharedGroup.actualCount, 2);
  assert.equal(sharedGroup.exactMatches.length, 2);
  assert.equal(sharedGroup.ambiguous, false);
  assert.deepEqual(sharedGroup.differingFields, []);

  assert.deepEqual(expectedTrace, expectedSnapshot);
  assert.deepEqual(reorderedTrace, reorderedSnapshot);
});

test("exchanging version and category associations stays equal in combined trace but is ambiguous in field associations", () => {
  const swappedA = {
    ...occurrenceA,
    sourceVersion: occurrenceB.sourceVersion,
    categories: [...occurrenceB.categories],
  };
  const swappedB = {
    ...occurrenceB,
    sourceVersion: occurrenceA.sourceVersion,
    categories: [...occurrenceA.categories],
  };

  const expectedTrace = [okResult([occurrenceA, occurrenceB])];
  const swappedTrace = [okResult([swappedA, swappedB])];

  assert.deepEqual(
    compareConnectorReplayCombinedTrace(expectedTrace, swappedTrace),
    { equal: true },
  );

  const report = compareConnectorReplayFieldAssociations(
    expectedTrace[0],
    swappedTrace[0],
  );
  assert.equal(report.comparable, true);
  assert.equal(report.status, "ambiguous");
  assert.equal(report.matches, false);
  assert.equal(report.associationsMatch, false);
  assert.equal(report.hasAmbiguousGroups, true);
  assert.equal(report.hasFieldMismatches, false);
  assert.equal(report.hasCountMismatches, false);
  assert.equal(report.totals.expectedRows, 2);
  assert.equal(report.totals.actualRows, 2);
  assert.equal(report.ambiguousGroups.length, 1);

  const group = report.ambiguousGroups[0];
  assert.equal(group.source, SOURCE);
  assert.equal(group.listingUrl, SHARED_URL);
  assert.equal(group.status, "ambiguous");
  assert.equal(group.expectedCount, 2);
  assert.equal(group.actualCount, 2);
  assert.equal(group.exactMatches.length, 0);
  assert.equal(group.unmatchedExpected.length, 2);
  assert.equal(group.unmatchedActual.length, 2);
  assert.deepEqual(group.differingFields, [
    "provider",
    "sourceVersion",
    "tags",
    "categories",
  ]);
});

test("when one duplicate stays exact, changing version and categories on the other isolates those fields", () => {
  const updatedB = {
    ...occurrenceB,
    sourceVersion: "2.6.0",
    categories: ["review"],
  };

  const expectedTrace = [okResult([occurrenceA, occurrenceB])];
  const actualTrace = [okResult([occurrenceA, updatedB])];

  assert.deepEqual(
    compareConnectorReplayCombinedTrace(expectedTrace, actualTrace),
    { equal: true },
  );

  const report = compareConnectorReplayFieldAssociations(
    expectedTrace[0],
    actualTrace[0],
  );
  assert.equal(report.comparable, true);
  assert.equal(report.status, "mismatch");
  assert.equal(report.matches, false);
  assert.equal(report.associationsMatch, false);
  assert.equal(report.hasFieldMismatches, true);
  assert.equal(report.hasAmbiguousGroups, false);
  assert.equal(report.hasCountMismatches, false);
  assert.equal(report.mismatchedGroups.length, 1);

  const group = report.mismatchedGroups[0];
  assert.equal(group.exactMatches.length, 1);
  assert.deepEqual(group.exactMatches[0].row, occurrenceA);
  assert.ok(group.mismatch);
  assert.equal(group.mismatch.expectedIndex, 1);
  assert.equal(group.mismatch.actualIndex, 1);
  assert.deepEqual(group.differingFields, ["sourceVersion", "categories"]);
  assert.deepEqual(group.mismatch.differences, [
    {
      field: "sourceVersion",
      expected: "2.5.0",
      actual: "2.6.0",
      expectedPresent: true,
      actualPresent: true,
    },
    {
      field: "categories",
      expected: ["auditing"],
      actual: ["review"],
      expectedPresent: true,
      actualPresent: true,
    },
  ]);
});

test("identical repeats match exactly and dropping one reports multiplicity and missing-only mismatch", () => {
  const repeatedTrace = [okResult([occurrenceA, occurrenceA])];
  const exactCopyTrace = [
    okResult([occurrenceA, structuredClone(occurrenceA)]),
  ];

  assert.deepEqual(
    compareConnectorReplayCombinedTrace(repeatedTrace, exactCopyTrace),
    { equal: true },
  );

  const exactReport = compareConnectorReplayFieldAssociations(
    repeatedTrace[0],
    exactCopyTrace[0],
  );
  assert.equal(exactReport.comparable, true);
  assert.equal(exactReport.status, "match");
  assert.equal(exactReport.matches, true);
  assert.equal(exactReport.orderMatches, true);
  assert.equal(exactReport.orderChanged, false);
  assert.equal(exactReport.totals.exactMatchCount, 2);

  const droppedRepeatTrace = [okResult([occurrenceA])];
  assert.deepEqual(
    compareConnectorReplayCombinedTrace(repeatedTrace, droppedRepeatTrace),
    {
      equal: false,
      difference: { request: 1, fields: ["listings"] },
    },
  );

  const droppedRepeatReport = compareConnectorReplayFieldAssociations(
    repeatedTrace[0],
    droppedRepeatTrace[0],
  );
  assert.equal(droppedRepeatReport.comparable, true);
  assert.equal(droppedRepeatReport.status, "mismatch");
  assert.equal(droppedRepeatReport.hasCountMismatches, true);
  assert.equal(droppedRepeatReport.hasFieldMismatches, false);
  assert.equal(droppedRepeatReport.hasAmbiguousGroups, false);
  assert.equal(droppedRepeatReport.groups[0].status, "missing-only");
  assert.equal(droppedRepeatReport.groups[0].expectedCount, 2);
  assert.equal(droppedRepeatReport.groups[0].actualCount, 1);
  assert.equal(droppedRepeatReport.groups[0].exactMatches.length, 1);
  assert.equal(droppedRepeatReport.groups[0].unmatchedExpected.length, 1);
  assert.equal(droppedRepeatReport.groups[0].unmatchedExpected[0].index, 1);

  const distinctTrace = [okResult([occurrenceA, occurrenceB])];
  const droppedDistinctTrace = [okResult([occurrenceA])];
  assert.deepEqual(
    compareConnectorReplayCombinedTrace(distinctTrace, droppedDistinctTrace),
    {
      equal: false,
      difference: { request: 1, fields: ["listings"] },
    },
  );

  const droppedDistinctReport = compareConnectorReplayFieldAssociations(
    distinctTrace[0],
    droppedDistinctTrace[0],
  );
  assert.equal(droppedDistinctReport.status, "mismatch");
  assert.equal(droppedDistinctReport.hasCountMismatches, true);
  assert.equal(droppedDistinctReport.groups[0].status, "missing-only");
  assert.deepEqual(
    droppedDistinctReport.groups[0].exactMatches[0].row,
    occurrenceA,
  );
  assert.deepEqual(
    droppedDistinctReport.groups[0].unmatchedExpected[0].row,
    occurrenceB,
  );
  assert.equal(droppedDistinctReport.groups[0].unmatchedExpected[0].index, 1);
  assert.equal(droppedDistinctReport.groups[0].unmatchedActual.length, 0);
});

test("intervening offline response keeps a later mismatch attached to its own request", () => {
  const swappedA = {
    ...occurrenceA,
    sourceVersion: occurrenceB.sourceVersion,
    categories: [...occurrenceB.categories],
  };
  const swappedB = {
    ...occurrenceB,
    sourceVersion: occurrenceA.sourceVersion,
    categories: [...occurrenceA.categories],
  };

  const expectedTrace = [
    okResult([occurrenceA, occurrenceB]),
    offlineResult("request 2 offline"),
    okResult([occurrenceA, occurrenceB]),
  ];
  const droppedLaterTrace = [
    okResult([occurrenceA, occurrenceB]),
    offlineResult("request 2 offline"),
    okResult([occurrenceA]),
  ];

  assert.deepEqual(
    compareConnectorReplayCombinedTrace(expectedTrace, droppedLaterTrace),
    {
      equal: false,
      difference: { request: 3, fields: ["listings"] },
    },
  );

  const offlineVsEmptyTrace = [
    okResult([occurrenceA, occurrenceB]),
    okResult([]),
    okResult([occurrenceA]),
  ];
  assert.deepEqual(
    compareConnectorReplayCombinedTrace(expectedTrace, offlineVsEmptyTrace),
    {
      equal: false,
      difference: { request: 2, fields: ["outcome"] },
    },
  );

  const swappedLaterTrace = [
    okResult([occurrenceA, occurrenceB]),
    offlineResult("request 2 offline"),
    okResult([swappedA, swappedB]),
  ];
  assert.deepEqual(
    compareConnectorReplayCombinedTrace(expectedTrace, swappedLaterTrace),
    { equal: true },
  );

  const request2Report = compareConnectorReplayFieldAssociations(
    expectedTrace[1],
    swappedLaterTrace[1],
  );
  assert.equal(request2Report.comparable, false);
  assert.equal(request2Report.status, "failure-match");
  assert.equal(request2Report.matches, true);
  assert.equal(request2Report.associationsMatch, false);

  const outcomeReport = compareConnectorReplayFieldAssociations(
    expectedTrace[1],
    offlineVsEmptyTrace[1],
  );
  assert.equal(outcomeReport.comparable, false);
  assert.equal(outcomeReport.status, "outcome-mismatch");
  assert.equal(outcomeReport.matches, false);
  assert.equal(outcomeReport.associationsMatch, false);

  const request3Report = compareConnectorReplayFieldAssociations(
    expectedTrace[2],
    swappedLaterTrace[2],
  );
  assert.equal(request3Report.comparable, true);
  assert.equal(request3Report.status, "ambiguous");
  assert.equal(request3Report.hasAmbiguousGroups, true);
  assert.deepEqual(request3Report.ambiguousGroups[0].differingFields, [
    "provider",
    "sourceVersion",
    "tags",
    "categories",
  ]);
});
