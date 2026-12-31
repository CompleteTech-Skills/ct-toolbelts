import assert from "node:assert/strict";
import test from "node:test";
import { compareConnectorReplayListingRelocation } from "../packages/connectors/src/connector-replay-listing-relocation.ts";
import { compareConnectorReplayListingMultiplicity } from "../packages/core/src/connector-replay-listing-multiplicity.ts";

const SHARED_URL = "https://listings.example.test/tools/shared";
const UNIQUE_URL = "https://listings.example.test/tools/unique";

const makeListing = (overrides = {}) => ({
  source: "synthetic-a",
  name: "Shared Tool",
  listingUrl: SHARED_URL,
  path: "skills/shared-a",
  sourceVersion: "1.0.0",
  scores: [{ label: "quality", value: 8, max: 10 }],
  ...overrides,
});

const makePage = (results, overrides = {}) => ({
  ok: true,
  results,
  more: false,
  dropped: 0,
  ...overrides,
});

const makeFailure = (kind = "offline", message = "synthetic failure") => ({
  ok: false,
  kind,
  message,
});

test("reordering two variants sharing a URL around a unique listing stays ambiguous in relocation and matched as a multiset", () => {
  const variantA = makeListing({
    name: "Shared Variant A",
    path: "skills/variant-a",
  });
  const variantB = makeListing({
    name: "Shared Variant B",
    path: "skills/variant-b",
    sourceVersion: "2.0.0",
  });
  const uniqueRow = makeListing({
    name: "Unique Tool",
    listingUrl: UNIQUE_URL,
    path: "skills/unique",
  });

  const previous = makePage([variantA, uniqueRow, variantB]);
  const next = makePage([variantB, variantA, uniqueRow]);

  const relocation = compareConnectorReplayListingRelocation(previous, next);
  const multiplicity = compareConnectorReplayListingMultiplicity(
    previous,
    next,
  );

  assert.deepEqual(relocation, {
    comparable: true,
    exactOrder: false,
    reordered: true,
    matched: [
      {
        source: "synthetic-a",
        listingUrl: UNIQUE_URL,
        previousPosition: 2,
        nextPosition: 3,
        moved: true,
        changedFields: [],
        lostFields: [],
        addedFields: [],
      },
    ],
    arrivals: [],
    departures: [],
    ambiguous: [
      {
        source: "synthetic-a",
        listingUrl: SHARED_URL,
        previousPositions: [1, 3],
        nextPositions: [1, 2],
      },
    ],
    pageMetadataChanged: [],
  });

  assert.equal(multiplicity.comparable, true);
  assert.equal(multiplicity.matches, true);
  assert.equal(multiplicity.multisetMatches, true);
  assert.equal(multiplicity.orderMatches, false);
  assert.equal(multiplicity.orderChanged, true);
  assert.equal(multiplicity.droppedMatches, true);
  assert.equal(multiplicity.droppedDifference, null);
  assert.deepEqual(multiplicity.missing, []);
  assert.deepEqual(multiplicity.extra, []);
  assert.deepEqual(multiplicity.totals, {
    expectedRows: 3,
    actualRows: 3,
    missingCount: 0,
    extraCount: 0,
  });

  const sharedGroup = multiplicity.groups.find(
    (g) => g.source === "synthetic-a" && g.listingUrl === SHARED_URL,
  );
  assert.ok(sharedGroup);
  assert.equal(sharedGroup.expectedCount, 2);
  assert.equal(sharedGroup.actualCount, 2);
  assert.equal(sharedGroup.missingCount, 0);
  assert.equal(sharedGroup.extraCount, 0);
  assert.equal(sharedGroup.variants.length, 2);
  assert.deepEqual(
    sharedGroup.variants.map((v) => [
      v.expectedCount,
      v.actualCount,
      v.missingCount,
      v.extraCount,
    ]),
    [
      [1, 1, 0, 0],
      [1, 1, 0, 0],
    ],
  );

  const uniqueGroup = multiplicity.groups.find(
    (g) => g.source === "synthetic-a" && g.listingUrl === UNIQUE_URL,
  );
  assert.ok(uniqueGroup);
  assert.equal(uniqueGroup.expectedCount, 1);
  assert.equal(uniqueGroup.actualCount, 1);
  assert.equal(uniqueGroup.missingCount, 0);
  assert.equal(uniqueGroup.extraCount, 0);

  assert.deepEqual(
    multiplicity.orderChanges.map((entry) => entry.position),
    [1, 2, 3],
  );
});

test("removing one variant and changing a field on the survivor reports exact ambiguous positions and variant counts alongside independent unique movement", () => {
  const variantA = makeListing({
    name: "Shared Variant A",
    path: "skills/variant-a",
    sourceVersion: "1.0.0",
  });
  const variantB = makeListing({
    name: "Shared Variant B",
    path: "skills/variant-b",
    sourceVersion: "2.0.0",
  });
  const survivorChanged = makeListing({
    name: "Shared Variant A",
    path: "skills/variant-a",
    sourceVersion: "1.1.0",
  });
  const uniqueRow = makeListing({
    name: "Unique Tool",
    listingUrl: UNIQUE_URL,
    path: "skills/unique",
  });

  const previous = makePage([variantA, uniqueRow, variantB]);
  const next = makePage([uniqueRow, survivorChanged]);

  const relocation = compareConnectorReplayListingRelocation(previous, next);
  const multiplicity = compareConnectorReplayListingMultiplicity(
    previous,
    next,
  );

  assert.deepEqual(relocation, {
    comparable: true,
    exactOrder: false,
    reordered: true,
    matched: [
      {
        source: "synthetic-a",
        listingUrl: UNIQUE_URL,
        previousPosition: 2,
        nextPosition: 1,
        moved: true,
        changedFields: [],
        lostFields: [],
        addedFields: [],
      },
    ],
    arrivals: [],
    departures: [],
    ambiguous: [
      {
        source: "synthetic-a",
        listingUrl: SHARED_URL,
        previousPositions: [1, 3],
        nextPositions: [2],
      },
    ],
    pageMetadataChanged: [],
  });

  assert.equal(multiplicity.comparable, true);
  assert.equal(multiplicity.matches, false);
  assert.equal(multiplicity.multisetMatches, false);
  assert.equal(multiplicity.orderMatches, false);
  assert.equal(multiplicity.orderChanged, false);
  assert.equal(multiplicity.droppedMatches, true);
  assert.deepEqual(multiplicity.totals, {
    expectedRows: 3,
    actualRows: 2,
    missingCount: 2,
    extraCount: 1,
  });

  assert.equal(multiplicity.missing.length, 2);
  assert.deepEqual(
    multiplicity.missing
      .map((entry) => ({
        source: entry.source,
        listingUrl: entry.listingUrl,
        path: entry.row.path,
        sourceVersion: entry.row.sourceVersion,
        count: entry.count,
        expectedCount: entry.expectedCount,
        actualCount: entry.actualCount,
      }))
      .sort((a, b) => a.path.localeCompare(b.path)),
    [
      {
        source: "synthetic-a",
        listingUrl: SHARED_URL,
        path: "skills/variant-a",
        sourceVersion: "1.0.0",
        count: 1,
        expectedCount: 1,
        actualCount: 0,
      },
      {
        source: "synthetic-a",
        listingUrl: SHARED_URL,
        path: "skills/variant-b",
        sourceVersion: "2.0.0",
        count: 1,
        expectedCount: 1,
        actualCount: 0,
      },
    ],
  );

  assert.equal(multiplicity.extra.length, 1);
  assert.deepEqual(
    {
      source: multiplicity.extra[0].source,
      listingUrl: multiplicity.extra[0].listingUrl,
      path: multiplicity.extra[0].row.path,
      sourceVersion: multiplicity.extra[0].row.sourceVersion,
      count: multiplicity.extra[0].count,
      expectedCount: multiplicity.extra[0].expectedCount,
      actualCount: multiplicity.extra[0].actualCount,
    },
    {
      source: "synthetic-a",
      listingUrl: SHARED_URL,
      path: "skills/variant-a",
      sourceVersion: "1.1.0",
      count: 1,
      expectedCount: 0,
      actualCount: 1,
    },
  );

  const sharedGroup = multiplicity.groups.find(
    (g) => g.source === "synthetic-a" && g.listingUrl === SHARED_URL,
  );
  assert.ok(sharedGroup);
  assert.equal(sharedGroup.expectedCount, 2);
  assert.equal(sharedGroup.actualCount, 1);
  assert.equal(sharedGroup.missingCount, 2);
  assert.equal(sharedGroup.extraCount, 1);
  assert.equal(sharedGroup.variants.length, 3);

  const uniqueGroup = multiplicity.groups.find(
    (g) => g.source === "synthetic-a" && g.listingUrl === UNIQUE_URL,
  );
  assert.ok(uniqueGroup);
  assert.equal(uniqueGroup.expectedCount, 1);
  assert.equal(uniqueGroup.actualCount, 1);
  assert.equal(uniqueGroup.missingCount, 0);
  assert.equal(uniqueGroup.extraCount, 0);
});

test("keeps another source sharing the same URL independent in both relocation and multiplicity reports", () => {
  const sourceAVariant1 = makeListing({
    source: "synthetic-a",
    name: "A One",
    path: "skills/a-one",
  });
  const sourceAVariant2 = makeListing({
    source: "synthetic-a",
    name: "A Two",
    path: "skills/a-two",
  });
  const sourceASurvivor = makeListing({
    source: "synthetic-a",
    name: "A One",
    path: "skills/a-one",
    scores: [{ label: "quality", value: 9, max: 10 }],
  });
  const sourceBUnique = makeListing({
    source: "synthetic-b",
    name: "B Unique",
    path: "skills/b-only",
  });
  const sourceBVariant1 = makeListing({
    source: "synthetic-b",
    name: "B One",
    path: "skills/b-one",
  });
  const sourceBVariant2 = makeListing({
    source: "synthetic-b",
    name: "B Two",
    path: "skills/b-two",
  });
  const uniqueRow = makeListing({
    source: "synthetic-a",
    name: "Unique Tool",
    listingUrl: UNIQUE_URL,
    path: "skills/unique",
  });

  // Case 1: source-b has a single row at SHARED_URL while source-a is ambiguous.
  const prevSingleB = makePage([
    sourceAVariant1,
    sourceBUnique,
    uniqueRow,
    sourceAVariant2,
  ]);
  const nextSingleB = makePage([
    uniqueRow,
    sourceASurvivor,
    { ...sourceBUnique, description: "updated on source-b" },
  ]);

  const relSingleB = compareConnectorReplayListingRelocation(
    prevSingleB,
    nextSingleB,
  );
  const multSingleB = compareConnectorReplayListingMultiplicity(
    prevSingleB,
    nextSingleB,
  );

  assert.deepEqual(relSingleB, {
    comparable: true,
    exactOrder: false,
    reordered: true,
    matched: [
      {
        source: "synthetic-b",
        listingUrl: SHARED_URL,
        previousPosition: 2,
        nextPosition: 3,
        moved: true,
        changedFields: ["description"],
        lostFields: [],
        addedFields: ["description"],
      },
      {
        source: "synthetic-a",
        listingUrl: UNIQUE_URL,
        previousPosition: 3,
        nextPosition: 1,
        moved: true,
        changedFields: [],
        lostFields: [],
        addedFields: [],
      },
    ],
    arrivals: [],
    departures: [],
    ambiguous: [
      {
        source: "synthetic-a",
        listingUrl: SHARED_URL,
        previousPositions: [1, 4],
        nextPositions: [2],
      },
    ],
    pageMetadataChanged: [],
  });

  assert.equal(multSingleB.comparable, true);
  assert.equal(multSingleB.matches, false);
  assert.deepEqual(multSingleB.totals, {
    expectedRows: 4,
    actualRows: 3,
    missingCount: 3,
    extraCount: 2,
  });
  assert.deepEqual(
    multSingleB.groups.map((g) => ({
      source: g.source,
      listingUrl: g.listingUrl,
      expectedCount: g.expectedCount,
      actualCount: g.actualCount,
      missingCount: g.missingCount,
      extraCount: g.extraCount,
    })),
    [
      {
        source: "synthetic-a",
        listingUrl: SHARED_URL,
        expectedCount: 2,
        actualCount: 1,
        missingCount: 2,
        extraCount: 1,
      },
      {
        source: "synthetic-a",
        listingUrl: UNIQUE_URL,
        expectedCount: 1,
        actualCount: 1,
        missingCount: 0,
        extraCount: 0,
      },
      {
        source: "synthetic-b",
        listingUrl: SHARED_URL,
        expectedCount: 1,
        actualCount: 1,
        missingCount: 1,
        extraCount: 1,
      },
    ],
  );

  // Case 2: source-b also repeats SHARED_URL; both sources remain separate ambiguous entries.
  const prevDupB = makePage([
    sourceAVariant1,
    sourceBVariant1,
    uniqueRow,
    sourceAVariant2,
    sourceBVariant2,
  ]);
  const nextDupB = makePage([
    sourceBVariant2,
    uniqueRow,
    sourceASurvivor,
    sourceBVariant1,
  ]);

  const relDupB = compareConnectorReplayListingRelocation(prevDupB, nextDupB);
  const multDupB = compareConnectorReplayListingMultiplicity(
    prevDupB,
    nextDupB,
  );

  assert.deepEqual(relDupB.ambiguous, [
    {
      source: "synthetic-a",
      listingUrl: SHARED_URL,
      previousPositions: [1, 4],
      nextPositions: [3],
    },
    {
      source: "synthetic-b",
      listingUrl: SHARED_URL,
      previousPositions: [2, 5],
      nextPositions: [1, 4],
    },
  ]);
  assert.deepEqual(relDupB.matched, [
    {
      source: "synthetic-a",
      listingUrl: UNIQUE_URL,
      previousPosition: 3,
      nextPosition: 2,
      moved: true,
      changedFields: [],
      lostFields: [],
      addedFields: [],
    },
  ]);

  const groupB = multDupB.groups.find(
    (g) => g.source === "synthetic-b" && g.listingUrl === SHARED_URL,
  );
  assert.ok(groupB);
  assert.equal(groupB.expectedCount, 2);
  assert.equal(groupB.actualCount, 2);
  assert.equal(groupB.missingCount, 0);
  assert.equal(groupB.extraCount, 0);

  const groupA = multDupB.groups.find(
    (g) => g.source === "synthetic-a" && g.listingUrl === SHARED_URL,
  );
  assert.ok(groupA);
  assert.equal(groupA.expectedCount, 2);
  assert.equal(groupA.actualCount, 1);
  assert.equal(groupA.missingCount, 2);
  assert.equal(groupA.extraCount, 1);
});

test("distinguishes unsuccessful responses from empty successful pages in both reports", () => {
  const emptySuccess = makePage([]);
  const failureOffline = makeFailure("offline", "synthetic network outage");
  const failureLimit = makeFailure("limit-reached", "synthetic rate limit");
  const populated = makePage([
    makeListing({ path: "skills/one" }),
    makeListing({ path: "skills/two" }),
  ]);

  const emptyRelocation = compareConnectorReplayListingRelocation(
    emptySuccess,
    emptySuccess,
  );
  const emptyMultiplicity = compareConnectorReplayListingMultiplicity(
    emptySuccess,
    emptySuccess,
  );

  assert.deepEqual(emptyRelocation, {
    comparable: true,
    exactOrder: true,
    reordered: false,
    matched: [],
    arrivals: [],
    departures: [],
    ambiguous: [],
    pageMetadataChanged: [],
  });
  assert.equal(emptyMultiplicity.comparable, true);
  assert.equal(emptyMultiplicity.matches, true);
  assert.equal(emptyMultiplicity.multisetMatches, true);
  assert.equal(emptyMultiplicity.orderMatches, true);
  assert.deepEqual(emptyMultiplicity.expected, {
    outcome: "ok",
    rowCount: 0,
    dropped: 0,
  });
  assert.deepEqual(emptyMultiplicity.actual, {
    outcome: "ok",
    rowCount: 0,
    dropped: 0,
  });
  assert.deepEqual(emptyMultiplicity.totals, {
    expectedRows: 0,
    actualRows: 0,
    missingCount: 0,
    extraCount: 0,
  });

  // Empty success vs failure
  const emptyVsFailRel = compareConnectorReplayListingRelocation(
    emptySuccess,
    failureOffline,
  );
  const emptyVsFailMult = compareConnectorReplayListingMultiplicity(
    emptySuccess,
    failureOffline,
  );

  assert.deepEqual(emptyVsFailRel, {
    comparable: false,
    reason: "failed-result",
    previousOk: true,
    nextOk: false,
  });
  assert.equal(emptyVsFailMult.comparable, false);
  assert.equal(emptyVsFailMult.matches, false);
  assert.equal(emptyVsFailMult.multisetMatches, false);
  assert.deepEqual(emptyVsFailMult.expected, {
    outcome: "ok",
    rowCount: 0,
    dropped: 0,
  });
  assert.deepEqual(emptyVsFailMult.actual, {
    outcome: "failure",
    failureKind: "offline",
    rowCount: null,
    dropped: null,
  });
  assert.deepEqual(emptyVsFailMult.groups, []);
  assert.deepEqual(emptyVsFailMult.missing, []);
  assert.deepEqual(emptyVsFailMult.extra, []);
  assert.deepEqual(emptyVsFailMult.totals, {
    expectedRows: 0,
    actualRows: null,
    missingCount: 0,
    extraCount: 0,
  });

  // Populated duplicates vs failure leaves inputs untouched and reports unavailable
  const populatedSnapshot = structuredClone(populated);
  const failVsPopRel = compareConnectorReplayListingRelocation(
    failureOffline,
    populated,
  );
  const failVsPopMult = compareConnectorReplayListingMultiplicity(
    failureOffline,
    populated,
  );

  assert.deepEqual(failVsPopRel, {
    comparable: false,
    reason: "failed-result",
    previousOk: false,
    nextOk: true,
  });
  assert.equal(failVsPopMult.comparable, false);
  assert.equal(failVsPopMult.matches, false);
  assert.deepEqual(failVsPopMult.expected, {
    outcome: "failure",
    failureKind: "offline",
    rowCount: null,
    dropped: null,
  });
  assert.deepEqual(failVsPopMult.actual, {
    outcome: "ok",
    rowCount: 2,
    dropped: 0,
  });
  assert.deepEqual(failVsPopMult.groups, []);
  assert.deepEqual(populated, populatedSnapshot);

  // Two failures: unavailable in both, matching only when failure kind matches
  const sameFailRel = compareConnectorReplayListingRelocation(
    failureOffline,
    makeFailure("offline", "second outage"),
  );
  const sameFailMult = compareConnectorReplayListingMultiplicity(
    failureOffline,
    makeFailure("offline", "second outage"),
  );
  assert.deepEqual(sameFailRel, {
    comparable: false,
    reason: "failed-result",
    previousOk: false,
    nextOk: false,
  });
  assert.equal(sameFailMult.comparable, false);
  assert.equal(sameFailMult.matches, true);

  const diffFailMult = compareConnectorReplayListingMultiplicity(
    failureOffline,
    failureLimit,
  );
  assert.equal(diffFailMult.comparable, false);
  assert.equal(diffFailMult.matches, false);
});
