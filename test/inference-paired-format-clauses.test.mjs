import assert from "node:assert/strict";
import test from "node:test";
import {
  createPairedFormatClauseFixtures,
  measurePairedFormatClauses,
} from "../packages/core/src/inference-paired-format-clauses.ts";

const findFixture = (report, id) => {
  const match = report.fixtures.find((item) => item.id === id);
  assert.ok(match, `expected fixture result for ${id}`);
  return match;
};

const findMiss = (report, id) => {
  const match = report.misses.find((item) => item.id === id);
  assert.ok(match, `expected miss record for ${id}`);
  return match;
};

test("measures paired format conversion clauses using actual inferFields outputs", () => {
  const fixtures = createPairedFormatClauseFixtures();
  const snapshot = structuredClone(fixtures);
  const report = measurePairedFormatClauses(fixtures);

  assert.equal(report.validationBasis, "supplied-synthetic-fixtures-only");
  assert.equal(report.realAccuracyClaimed, false);
  assert.equal(report.rulesChanged, false);
  assert.deepEqual(fixtures, snapshot);

  assert.deepEqual(report.counts, {
    fixtures: 15,
    eligible: 14,
    statedExcluded: 1,
    statedPreserved: 1,
    abstentions: 1,
    correctAbstentions: 1,
    exactMatches: 3,
    correctPairs: 7,
    expectedPairsTotal: 22,
    missingExpected: 15,
    unsupportedCrossPairs: 2,
    reversedDirection: 3,
    unknownGuesses: 6,
  });

  // Explicit separate clauses
  const twoSentences = findFixture(report, "separate-two-sentences");
  assert.equal(twoSentences.outcome, "exact-match");
  assert.equal(twoSentences.origin, "worked-out");
  assert.equal(twoSentences.correctPairs.length, 2);

  const commaClause = findFixture(report, "separate-comma-clause");
  assert.equal(commaClause.outcome, "partial");
  assert.equal(commaClause.correctPairs.length, 1);
  assert.equal(commaClause.missingExpected.length, 1);
  assert.deepEqual(findMiss(report, "separate-comma-clause").reasons, [
    "missing-expected",
  ]);

  const semicolonClause = findFixture(report, "separate-semicolon-clause");
  assert.equal(semicolonClause.outcome, "partial");
  assert.equal(semicolonClause.correctPairs.length, 1);
  assert.equal(semicolonClause.missingExpected.length, 1);

  const conjunction = findFixture(report, "separate-conjunction-one-clause");
  assert.equal(conjunction.outcome, "miss");
  assert.equal(conjunction.unknownGuesses.length, 1);
  assert.equal(conjunction.reversedDirection.length, 0);
  assert.equal(conjunction.unsupportedCrossPairs.length, 0);
  assert.deepEqual(
    findMiss(report, "separate-conjunction-one-clause").reasons,
    ["missing-expected", "unknown-guess"],
  );

  // Parallel lists linked by respectively
  const respectively = findFixture(report, "respectively-parallel-list");
  assert.equal(respectively.outcome, "miss");
  assert.equal(respectively.unknownGuesses.length, 1);
  assert.deepEqual(respectively.unknownGuesses, [
    { verb: "convert", object: "CSV and XML to JSON and YAML respectively" },
  ]);

  const respectivelyComma = findFixture(
    report,
    "respectively-comma-before-marker",
  );
  assert.equal(respectivelyComma.outcome, "miss");
  assert.equal(respectivelyComma.unknownGuesses.length, 1);
  assert.deepEqual(respectivelyComma.unknownGuesses, [
    { verb: "convert", object: "CSV and Markdown to JSON and HTML" },
  ]);

  const respectivelyLong = findFixture(
    report,
    "respectively-long-list-abstains",
  );
  assert.equal(respectivelyLong.outcome, "miss");
  assert.equal(respectivelyLong.abstained, false);
  assert.deepEqual(respectivelyLong.unknownGuesses, [
    { verb: "convert", object: "PNG" },
  ]);

  // Reversed ordering
  const reversedOrder = findFixture(report, "reversed-sentence-order");
  assert.equal(reversedOrder.outcome, "exact-match");
  assert.equal(reversedOrder.correctPairs.length, 2);

  const reversedBoth = findFixture(report, "reversed-both-directions");
  assert.equal(reversedBoth.outcome, "miss");
  assert.equal(reversedBoth.reversedDirection.length, 2);
  assert.equal(reversedBoth.unknownGuesses.length, 0);
  assert.deepEqual(findMiss(report, "reversed-both-directions").reasons, [
    "missing-expected",
    "reversed-direction",
  ]);

  const reversedOne = findFixture(report, "reversed-one-direction");
  assert.equal(reversedOne.outcome, "partial");
  assert.equal(reversedOne.correctPairs.length, 1);
  assert.equal(reversedOne.reversedDirection.length, 1);
  assert.equal(reversedOne.unknownGuesses.length, 0);

  const crossPaired = findFixture(report, "reversed-cross-paired");
  assert.equal(crossPaired.outcome, "miss");
  assert.equal(crossPaired.unsupportedCrossPairs.length, 2);
  assert.equal(crossPaired.reversedDirection.length, 0);
  assert.deepEqual(findMiss(report, "reversed-cross-paired").reasons, [
    "missing-expected",
    "cross-pair",
  ]);

  // Ambiguous alternatives
  const orAlternatives = findFixture(report, "ambiguous-or-alternatives");
  assert.equal(orAlternatives.outcome, "miss");
  assert.equal(orAlternatives.abstained, false);
  assert.equal(orAlternatives.unknownGuesses.length, 1);
  assert.deepEqual(findMiss(report, "ambiguous-or-alternatives").reasons, [
    "failed-to-abstain",
    "unknown-guess",
  ]);

  const noVerb = findFixture(report, "ambiguous-no-leading-verb");
  assert.equal(noVerb.outcome, "correct-abstention");
  assert.equal(noVerb.abstained, true);

  const twoOutputs = findFixture(report, "ambiguous-single-input-two-outputs");
  assert.equal(twoOutputs.outcome, "miss");
  assert.equal(twoOutputs.abstained, false);
  assert.equal(twoOutputs.unknownGuesses.length, 1);
});

test("preserves stated tasks and provenance on otherwise identical listing", () => {
  const fixtures = createPairedFormatClauseFixtures();
  const report = measurePairedFormatClauses(fixtures);

  assert.deepEqual(report.statedFixtureIds, ["separate-two-sentences-stated"]);
  const stated = findFixture(report, "separate-two-sentences-stated");
  const unstated = findFixture(report, "separate-two-sentences");
  assert.equal(stated.outcome, "excluded-stated");
  assert.equal(stated.origin, "stated");
  assert.equal(stated.statedPreserved, true);
  assert.deepEqual(stated.actualTasks, [
    { verb: "convert", object: "CSV files to JSON objects" },
    { verb: "convert", object: "Markdown notes to HTML pages" },
  ]);
  assert.equal(unstated.origin, "worked-out");
  assert.deepEqual(unstated.actualTasks, [
    { verb: "convert", object: "CSV to JSON" },
    { verb: "convert", object: "Markdown to HTML" },
  ]);
});

test("validates fixture identities, patterns, and task pairs", () => {
  const [valid] = createPairedFormatClauseFixtures();
  assert.ok(valid);

  assert.throws(
    () => measurePairedFormatClauses([valid, valid]),
    /duplicate fixture id/u,
  );
  assert.throws(
    () => measurePairedFormatClauses([{ ...valid, id: "  " }]),
    /non-empty string/u,
  );
  assert.throws(
    () => measurePairedFormatClauses([{ ...valid, pattern: "unknown" }]),
    /invalid pattern/u,
  );
  assert.throws(
    () =>
      measurePairedFormatClauses([
        { ...valid, entry: { ...valid.entry, id: "other" } },
      ]),
    /entry id mismatch/u,
  );
  assert.throws(
    () =>
      measurePairedFormatClauses([
        {
          ...valid,
          expectedPairs: [
            {
              input: "",
              output: "JSON",
              task: { verb: "convert", object: "x" },
            },
          ],
        },
      ]),
    /non-empty input, output, verb, and object/u,
  );
});
