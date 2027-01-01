import assert from "node:assert/strict";
import test from "node:test";
import { checkReplayScoreContract } from "../packages/connectors/src/connector-replay-score-contract.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";
import { compareConnectorReplayFieldAssociations } from "../packages/core/src/connector-replay-field-associations.ts";

const source = "synthetic-catalog";
const sharedLabel = "quality";
const fixedAddress = "https://listings.example.test/tools/shared";
const otherAddress = "https://listings.example.test/tools/other";
const endpoint = "https://saved.example.test/search";

const makeListing = (scores, overrides = {}) => ({
  source,
  name: "Shared Tool",
  listingUrl: fixedAddress,
  description: "Fixed synthetic description.",
  provider: "Synthetic Provider",
  repo: "github.com/example-org/shared-tool",
  path: "skills/shared-tool",
  sourceVersion: "1.0.0",
  official: { basis: "synthetic" },
  tags: ["offline", "synthetic"],
  categories: ["testing"],
  scores,
  ...overrides,
});

const okResult = (results, dropped = 0, more = false) => ({
  ok: true,
  results,
  dropped,
  more,
});

const score = (value, max) =>
  max === undefined
    ? { label: sharedLabel, value }
    : { label: sharedLabel, value, max };

const baseScores = () => [
  score(4, 10),
  score(8, 20),
  score(8, 20),
  score(5),
  score("verified"),
];

const replayConnector = (results) => {
  const url = `${endpoint}?page=1`;
  const fetch = createReplayFetch(
    {
      exchanges: [
        {
          request: { method: "GET", url, auth: "none" },
          response: { status: 200, body: { results } },
        },
      ],
    },
    { mode: "sequential", trackCompletion: true },
  );
  const connector = {
    source,
    async search(input) {
      const response = await fetch(`${endpoint}?page=${input.page ?? 1}`, {
        method: "GET",
        headers: {},
        redirect: "error",
      });
      const body = JSON.parse(await response.text());
      return {
        ok: true,
        results: body.results,
        more: false,
        dropped: 0,
      };
    },
  };
  return { connector, fetch };
};

test("keeps exact same-label score rows paired across listing reordering and omitted-max normalization", () => {
  const pairedNumeric = makeListing([
    score(4, 10),
    score(8, 20),
    score(8, 20),
    score(5),
    score("verified"),
  ]);
  const pairedExplicitUndefined = makeListing([
    score(4, 10),
    score(8, 20),
    score(8, 20),
    { label: sharedLabel, value: 5, max: undefined },
    score("verified"),
  ]);
  const swappedMaxima = makeListing([
    score(4, 20),
    score(8, 10),
    score(8, 20),
    score(5),
    score("verified"),
  ]);

  const expected = okResult([
    pairedNumeric,
    swappedMaxima,
    makeListing(baseScores()),
  ]);
  const actual = okResult([
    swappedMaxima,
    pairedExplicitUndefined,
    makeListing(baseScores()),
  ]);

  const report = compareConnectorReplayFieldAssociations(expected, actual);

  assert.equal(report.comparable, true);
  assert.equal(report.status, "order-changed");
  assert.equal(report.matches, true);
  assert.equal(report.associationsMatch, true);
  assert.equal(report.orderMatches, false);
  assert.equal(report.orderChanged, true);
  assert.equal(report.hasFieldMismatches, false);
  assert.equal(report.hasAmbiguousGroups, false);
  assert.equal(report.hasCountMismatches, false);
  assert.equal(report.groups.length, 1);
  assert.equal(report.groups[0].expectedCount, 3);
  assert.equal(report.groups[0].actualCount, 3);
  assert.equal(report.totals.exactMatchCount, 3);
  assert.deepEqual(
    report.groups[0].exactMatches.map(({ expectedIndex, actualIndex }) => [
      expectedIndex,
      actualIndex,
    ]),
    [
      [0, 1],
      [1, 0],
      [2, 2],
    ],
  );
});

test("detects varied numeric-value/max pairings and dropped duplicate entries with the same label", () => {
  const exactShared = makeListing([score(5), score("verified")]);
  const expectedVariant = makeListing([
    score(4, 10),
    score(8, 20),
    score(8, 20),
    score(5),
    score("verified"),
  ]);
  const variedMaxPairing = makeListing([
    score(4, 20),
    score(8, 10),
    score(8, 20),
    score(5),
    score("verified"),
  ]);

  const maxMismatch = compareConnectorReplayFieldAssociations(
    okResult([exactShared, expectedVariant]),
    okResult([variedMaxPairing, makeListing([score(5), score("verified")])]),
  );

  assert.equal(maxMismatch.status, "mismatch");
  assert.equal(maxMismatch.matches, false);
  assert.equal(maxMismatch.hasFieldMismatches, true);
  assert.equal(maxMismatch.hasAmbiguousGroups, false);
  assert.equal(maxMismatch.groups.length, 1);
  assert.equal(maxMismatch.groups[0].exactMatches.length, 1);
  assert.deepEqual(maxMismatch.groups[0].exactMatches[0], {
    expectedIndex: 0,
    actualIndex: 1,
    row: exactShared,
  });
  assert.deepEqual(maxMismatch.groups[0].differingFields, ["scores"]);
  assert.equal(maxMismatch.groups[0].mismatch.expectedIndex, 1);
  assert.equal(maxMismatch.groups[0].mismatch.actualIndex, 0);
  assert.deepEqual(maxMismatch.groups[0].mismatch.differences, [
    {
      field: "scores",
      expected: expectedVariant.scores,
      actual: variedMaxPairing.scores,
      expectedPresent: true,
      actualPresent: true,
    },
  ]);

  const droppedDuplicate = makeListing([
    score(4, 10),
    score(8, 20),
    score(5),
    score("verified"),
  ]);
  const multiplicityReport = compareConnectorReplayFieldAssociations(
    okResult([expectedVariant]),
    okResult([droppedDuplicate]),
  );

  assert.equal(multiplicityReport.status, "mismatch");
  assert.equal(multiplicityReport.matches, false);
  assert.equal(multiplicityReport.mismatchedGroups.length, 1);
  assert.deepEqual(multiplicityReport.mismatchedGroups[0].differingFields, [
    "scores",
  ]);
  assert.equal(
    multiplicityReport.mismatchedGroups[0].mismatch.differences[0].expected
      .length,
    5,
  );
  assert.equal(
    multiplicityReport.mismatchedGroups[0].mismatch.differences[0].actual
      .length,
    4,
  );

  const reorderedScores = makeListing([
    score(8, 20),
    score(4, 10),
    score(8, 20),
    score(5),
    score("verified"),
  ]);
  const scoreOrderReport = compareConnectorReplayFieldAssociations(
    okResult([expectedVariant]),
    okResult([reorderedScores]),
  );

  assert.equal(scoreOrderReport.status, "mismatch");
  assert.deepEqual(scoreOrderReport.mismatchedGroups[0].differingFields, [
    "scores",
  ]);
});

test("reports score withdrawal from one row and return on another row without losing multiplicity", () => {
  const withdrawnScore = score(8, 20);
  const donorExpected = makeListing(baseScores());
  const recipientExpected = makeListing(
    [score(4, 10), score(5), score("verified")],
    { listingUrl: otherAddress },
  );
  const unchangedExact = makeListing(
    [score(9, 10), score(9, 10), score("verified")],
    { listingUrl: "https://listings.example.test/tools/unchanged" },
  );

  const donorActual = makeListing([
    score(4, 10),
    score(8, 20),
    score(5),
    score("verified"),
  ]);
  const recipientActual = makeListing(
    [score(4, 10), score(5), score("verified"), withdrawnScore],
    { listingUrl: otherAddress },
  );

  const distinctReport = compareConnectorReplayFieldAssociations(
    okResult([donorExpected, unchangedExact, recipientExpected]),
    okResult([
      recipientActual,
      donorActual,
      makeListing(unchangedExact.scores, {
        listingUrl: unchangedExact.listingUrl,
      }),
    ]),
  );

  assert.equal(distinctReport.status, "mismatch");
  assert.equal(distinctReport.matches, false);
  assert.equal(distinctReport.hasFieldMismatches, true);
  assert.equal(distinctReport.hasAmbiguousGroups, false);
  assert.equal(distinctReport.hasCountMismatches, false);
  assert.equal(distinctReport.totals.exactMatchCount, 1);
  assert.equal(distinctReport.totals.pairedMismatchCount, 2);
  assert.deepEqual(
    distinctReport.mismatchedGroups.map(({ listingUrl, differingFields }) => [
      listingUrl,
      differingFields,
    ]),
    [
      [otherAddress, ["scores"]],
      [fixedAddress, ["scores"]],
    ],
  );
  assert.deepEqual(distinctReport.mismatchedGroups[0].mismatch.differences[0], {
    field: "scores",
    expected: recipientExpected.scores,
    actual: recipientActual.scores,
    expectedPresent: true,
    actualPresent: true,
  });
  assert.deepEqual(distinctReport.mismatchedGroups[1].mismatch.differences[0], {
    field: "scores",
    expected: donorExpected.scores,
    actual: donorActual.scores,
    expectedPresent: true,
    actualPresent: true,
  });

  const sameAddressRecipientExpected = makeListing([
    score(4, 10),
    score(5),
    score("verified"),
  ]);
  const sameAddressRecipientActual = makeListing([
    score(4, 10),
    score(5),
    score("verified"),
    withdrawnScore,
  ]);
  const exactDuplicate = makeListing([score(5), score("verified")]);

  const sameAddressReport = compareConnectorReplayFieldAssociations(
    okResult([donorExpected, exactDuplicate, sameAddressRecipientExpected]),
    okResult([
      sameAddressRecipientActual,
      makeListing([score(5), score("verified")]),
      donorActual,
    ]),
  );

  assert.equal(sameAddressReport.status, "ambiguous");
  assert.equal(sameAddressReport.matches, false);
  assert.equal(sameAddressReport.hasAmbiguousGroups, true);
  assert.equal(sameAddressReport.hasCountMismatches, false);
  assert.equal(sameAddressReport.groups.length, 1);
  assert.equal(sameAddressReport.groups[0].exactMatches.length, 1);
  assert.equal(sameAddressReport.groups[0].exactMatches[0].expectedIndex, 1);
  assert.equal(sameAddressReport.groups[0].exactMatches[0].actualIndex, 1);
  assert.equal(sameAddressReport.groups[0].unmatchedExpected.length, 2);
  assert.equal(sameAddressReport.groups[0].unmatchedActual.length, 2);
  assert.deepEqual(sameAddressReport.groups[0].differingFields, ["scores"]);
});

test("identifies nested same-label score field paths via offline replay without mutating inputs", async () => {
  const donorExpected = makeListing(baseScores());
  const recipientExpected = makeListing(
    [score(4, 10), score(5), score("verified")],
    { listingUrl: otherAddress },
  );
  const donorActual = makeListing([
    score(4, 20),
    score(8, 20),
    score(5),
    score("verified"),
  ]);
  const recipientActual = makeListing(
    [score(4, 10), score(5), score("verified"), score(8, 20)],
    { listingUrl: otherAddress },
  );

  const expectedResult = okResult([donorExpected, recipientExpected]);
  const actualResult = okResult([donorActual, recipientActual]);

  const associationReport = compareConnectorReplayFieldAssociations(
    expectedResult,
    actualResult,
  );
  assert.equal(associationReport.status, "mismatch");
  associationReport.mismatchedGroups[0].mismatch.expected.scores.push(
    score("mutated"),
  );
  assert.equal(recipientExpected.scores.length, 3);
  assert.equal(donorExpected.scores.length, 5);

  const replay = replayConnector([donorActual, recipientActual]);
  const scoreReport = await checkReplayScoreContract(replay.connector, [
    {
      id: "same-label-nested-scores",
      input: { text: "synthetic", page: 1 },
      expected: {
        ok: true,
        listings: [donorExpected, recipientExpected],
      },
    },
  ]);

  assert.equal(scoreReport.ok, false);
  assert.deepEqual(
    scoreReport.differences.map(({ listing, field, expected, actual }) => ({
      listing,
      field,
      expected,
      actual,
    })),
    [
      {
        listing: fixedAddress,
        field: "scores[0].max",
        expected: 10,
        actual: 20,
      },
      {
        listing: fixedAddress,
        field: "scores[2].value",
        expected: 8,
        actual: 5,
      },
      {
        listing: fixedAddress,
        field: "scores[2].max",
        expected: 20,
        actual: undefined,
      },
      {
        listing: fixedAddress,
        field: "scores[3].value",
        expected: 5,
        actual: "verified",
      },
      {
        listing: fixedAddress,
        field: "scores[4]",
        expected: { label: sharedLabel, value: "verified" },
        actual: undefined,
      },
      {
        listing: otherAddress,
        field: "scores[3]",
        expected: undefined,
        actual: { label: sharedLabel, value: 8, max: 20 },
      },
    ],
  );
  replay.fetch.assertComplete();
});
