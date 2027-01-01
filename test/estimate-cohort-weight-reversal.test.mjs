import test from "node:test";
import assert from "node:assert/strict";
import { compareMatchedSourceCohort } from "../packages/core/src/estimate-matched-source-cohort.ts";
import { summarizeEstimateSourceTokenCoverage } from "../packages/core/src/estimate-source-token-coverage.ts";

const ALPHA = "synthetic:source-alpha";
const BETA = "synthetic:source-beta";

const SUMMARY_1_TEXT = "synthetic short skill summary alpha00001"; // 40 chars -> 10 tokens
const SUMMARY_2_TEXT = "synthetic short skill summary beta000002"; // 40 chars -> 10 tokens
const EXPANDED_LONG_TEXT = `synthetic expanded instruction ${"x".repeat(369)}`; // 400 chars -> 100 tokens
const UNMEASURED_TOOL_TEXT = `synthetic tool definition ${"t".repeat(134)}`; // 160 chars -> 40 tokens
const EXTRA_EXPANDED_TEXT = `synthetic extra expanded note ${"e".repeat(770)}`; // 800 chars -> 200 tokens
const EXTRA_TOOL_TEXT = `synthetic extra tool schema ${"u".repeat(172)}`; // 200 chars -> 50 tokens
const ZERO_CHECK_TEXT = "synthetic zero check"; // 20 chars -> 5 tokens

function makeBaselineObservations() {
  return [
    {
      source: ALPHA,
      id: "synthetic-skill-summary-1",
      stage: "summary",
      textKind: "skill-summary",
      context: SUMMARY_1_TEXT,
      measuredTokens: 12,
    },
    {
      source: BETA,
      id: "synthetic-skill-summary-1",
      stage: "summary",
      textKind: "skill-summary",
      context: SUMMARY_1_TEXT,
      measuredTokens: 6,
    },
    {
      source: ALPHA,
      id: "synthetic-skill-summary-2",
      stage: "summary",
      textKind: "skill-summary",
      context: SUMMARY_2_TEXT,
      measuredTokens: 10,
    },
    {
      source: BETA,
      id: "synthetic-skill-summary-2",
      stage: "summary",
      textKind: "skill-summary",
      context: SUMMARY_2_TEXT,
      measuredTokens: 16,
    },
    {
      source: ALPHA,
      id: "synthetic-skill-expanded-long",
      stage: "expanded",
      textKind: "skill-instruction",
      context: EXPANDED_LONG_TEXT,
      measuredTokens: 80,
    },
    {
      source: BETA,
      id: "synthetic-tool-def-unmeasured",
      stage: "schema",
      textKind: "tool-definition",
      context: UNMEASURED_TOOL_TEXT,
      measuredTokens: null,
    },
  ];
}

function assertNoRawText(summary, rawTexts) {
  const serialized = JSON.stringify(summary);
  assert.equal(serialized.includes('"context"'), false);
  for (const text of rawTexts) {
    assert.equal(serialized.includes(text), false);
  }
}

test("reverses source MAE ranking between common cohort and all synthetic observations while reconciling token coverage", () => {
  // Synthetic fixture lengths (all ASCII multiples of 4; no real accuracy claim).
  assert.equal(SUMMARY_1_TEXT.length, 40);
  assert.equal(SUMMARY_2_TEXT.length, 40);
  assert.equal(EXPANDED_LONG_TEXT.length, 400);
  assert.equal(UNMEASURED_TOOL_TEXT.length, 160);

  const observations = makeBaselineObservations();
  const cohort = compareMatchedSourceCohort(observations, [ALPHA, BETA]);
  const coverage = summarizeEstimateSourceTokenCoverage(observations);

  // Hand calculation for common cohort (2 shared short summaries, est = 10 each):
  //   alpha: signed = [10 - 12, 10 - 10] = [-2, 0] -> MAE = (2 + 0) / 2 = 1, MSE = -1
  //   beta:  signed = [10 - 6, 10 - 16] = [4, -6]  -> MAE = (4 + 6) / 2 = 5, MSE = -1
  // Hand calculation for all observations:
  //   alpha: adds expanded (est 100, meas 80, signed +20) -> MAE = (2 + 0 + 20) / 3 = 22 / 3, MSE = 6
  //   beta:  tool def is null (unknownCount = 1)          -> MAE = (4 + 6) / 2 = 5, MSE = -1
  assert.deepEqual(cohort, {
    sources: [
      {
        source: ALPHA,
        commonCohort: {
          itemCount: 2,
          meanAbsoluteError: 1,
          meanSignedError: -1,
        },
        allObservations: {
          sampleCount: 3,
          unknownCount: 0,
          meanAbsoluteError: 22 / 3,
          meanSignedError: 6,
        },
      },
      {
        source: BETA,
        commonCohort: {
          itemCount: 2,
          meanAbsoluteError: 5,
          meanSignedError: -1,
        },
        allObservations: {
          sampleCount: 2,
          unknownCount: 1,
          meanAbsoluteError: 5,
          meanSignedError: -1,
        },
      },
    ],
    excluded: [
      { id: "synthetic-skill-expanded-long", reason: "missing-measurement" },
      { id: "synthetic-tool-def-unmeasured", reason: "missing-measurement" },
    ],
  });

  const alphaCohort = cohort.sources[0];
  const betaCohort = cohort.sources[1];
  assert.ok(
    alphaCohort.commonCohort.meanAbsoluteError <
      betaCohort.commonCohort.meanAbsoluteError,
  );
  assert.ok(
    alphaCohort.allObservations.meanAbsoluteError >
      betaCohort.allObservations.meanAbsoluteError,
  );

  // Hand calculation for token coverage:
  //   alpha: totalEst = 10 + 10 + 100 = 120, measEst = 120, unknownEst = 0, weightCov = 1, sampleCov = 1
  //          measuredTokensTotal = 12 + 10 + 80 = 102, totalSignedError = -2 + 0 + 20 = 18
  //   beta:  totalEst = 10 + 10 + 40 = 60, measEst = 20, unknownEst = 40, weightCov = 1/3, sampleCov = 2/3
  //          measuredTokensTotal = 6 + 16 = 22, totalSignedError = 4 + (-6) = -2
  //   total: totalEst = 180, measEst = 140, unknownEst = 40, weightCov = 7/9, sampleCov = 5/6
  //          measuredTokensTotal = 124
  assert.deepEqual(coverage, {
    coverageStatus: "partial",
    totalObservations: 6,
    sampleCount: 5,
    unknownCount: 1,
    totalEstimatedTokens: 180,
    measuredEstimatedTokens: 140,
    unknownEstimatedTokens: 40,
    estimatedWeightCoverage: 7 / 9,
    sampleCoverage: 5 / 6,
    measuredTokensTotal: 124,
    sources: [
      {
        source: ALPHA,
        totalObservations: 3,
        sampleCount: 3,
        unknownCount: 0,
        totalEstimatedTokens: 120,
        measuredEstimatedTokens: 120,
        unknownEstimatedTokens: 0,
        estimatedWeightCoverage: 1,
        sampleCoverage: 1,
        measuredTokensTotal: 102,
        totalSignedError: 18,
      },
      {
        source: BETA,
        totalObservations: 3,
        sampleCount: 2,
        unknownCount: 1,
        totalEstimatedTokens: 60,
        measuredEstimatedTokens: 20,
        unknownEstimatedTokens: 40,
        estimatedWeightCoverage: 1 / 3,
        sampleCoverage: 2 / 3,
        measuredTokensTotal: 22,
        totalSignedError: -2,
      },
    ],
  });

  const rawTexts = [
    SUMMARY_1_TEXT,
    SUMMARY_2_TEXT,
    EXPANDED_LONG_TEXT,
    UNMEASURED_TOOL_TEXT,
  ];
  assertNoRawText(cohort, rawTexts);
  assertNoRawText(coverage, rawTexts);
});

test("keeps measured zero distinct from missing readings across cohort membership and coverage", () => {
  assert.equal(ZERO_CHECK_TEXT.length, 20); // 5 estimated tokens

  const base = makeBaselineObservations();
  const withMeasuredZero = [
    ...base,
    {
      source: ALPHA,
      id: "synthetic-zero-check",
      stage: "summary",
      textKind: "skill-summary",
      context: ZERO_CHECK_TEXT,
      measuredTokens: 0,
    },
    {
      source: BETA,
      id: "synthetic-zero-check",
      stage: "summary",
      textKind: "skill-summary",
      context: ZERO_CHECK_TEXT,
      measuredTokens: 0,
    },
  ];
  const withMissingReading = [
    ...base,
    {
      source: ALPHA,
      id: "synthetic-zero-check",
      stage: "summary",
      textKind: "skill-summary",
      context: ZERO_CHECK_TEXT,
      measuredTokens: 0,
    },
    {
      source: BETA,
      id: "synthetic-zero-check",
      stage: "summary",
      textKind: "skill-summary",
      context: ZERO_CHECK_TEXT,
      measuredTokens: null,
    },
  ];
  const withUndefinedReading = [
    ...base,
    {
      source: ALPHA,
      id: "synthetic-zero-check",
      stage: "summary",
      textKind: "skill-summary",
      context: ZERO_CHECK_TEXT,
      measuredTokens: 0,
    },
    {
      source: BETA,
      id: "synthetic-zero-check",
      stage: "summary",
      textKind: "skill-summary",
      context: ZERO_CHECK_TEXT,
      measuredTokens: undefined,
    },
  ];

  // With measured zero on both sides, synthetic-zero-check enters the common cohort (est 5, meas 0 -> signed +5):
  //   alpha common: (2 + 0 + 5) / 3 = 7/3, MSE = (-2 + 0 + 5) / 3 = 1
  //   beta  common: (4 + 6 + 5) / 3 = 5,   MSE = (4 - 6 + 5) / 3 = 1
  const zeroCohort = compareMatchedSourceCohort(withMeasuredZero, [
    ALPHA,
    BETA,
  ]);
  const zeroCoverage = summarizeEstimateSourceTokenCoverage(withMeasuredZero);

  assert.deepEqual(
    zeroCohort.sources.map((entry) => entry.commonCohort),
    [
      { itemCount: 3, meanAbsoluteError: 7 / 3, meanSignedError: 1 },
      { itemCount: 3, meanAbsoluteError: 5, meanSignedError: 1 },
    ],
  );
  assert.deepEqual(
    zeroCohort.excluded.map((entry) => entry.id),
    ["synthetic-skill-expanded-long", "synthetic-tool-def-unmeasured"],
  );
  assert.equal(zeroCoverage.sampleCount, 7);
  assert.equal(zeroCoverage.unknownCount, 1);
  assert.equal(zeroCoverage.totalEstimatedTokens, 190);
  assert.equal(zeroCoverage.measuredEstimatedTokens, 150);
  assert.equal(zeroCoverage.estimatedWeightCoverage, 15 / 19);
  assert.equal(zeroCoverage.sources[1].measuredTokensTotal, 22);
  assert.equal(zeroCoverage.sources[1].totalSignedError, 3);

  // With missing (null or undefined) on beta, synthetic-zero-check is excluded and beta keeps sampleCount = 2.
  for (const variant of [withMissingReading, withUndefinedReading]) {
    const cohort = compareMatchedSourceCohort(variant, [ALPHA, BETA]);
    const coverage = summarizeEstimateSourceTokenCoverage(variant);

    assert.deepEqual(
      cohort.sources.map((entry) => entry.commonCohort),
      [
        { itemCount: 2, meanAbsoluteError: 1, meanSignedError: -1 },
        { itemCount: 2, meanAbsoluteError: 5, meanSignedError: -1 },
      ],
    );
    assert.deepEqual(cohort.excluded, [
      { id: "synthetic-skill-expanded-long", reason: "missing-measurement" },
      { id: "synthetic-tool-def-unmeasured", reason: "missing-measurement" },
      { id: "synthetic-zero-check", reason: "missing-measurement" },
    ]);
    assert.equal(cohort.sources[0].allObservations.sampleCount, 4);
    assert.equal(cohort.sources[0].allObservations.unknownCount, 0);
    assert.equal(cohort.sources[1].allObservations.sampleCount, 2);
    assert.equal(cohort.sources[1].allObservations.unknownCount, 2);

    assert.equal(coverage.sampleCount, 6);
    assert.equal(coverage.unknownCount, 2);
    assert.equal(coverage.totalEstimatedTokens, 190);
    assert.equal(coverage.measuredEstimatedTokens, 145);
    assert.equal(coverage.unknownEstimatedTokens, 45);
    assert.equal(coverage.estimatedWeightCoverage, 145 / 190);
    assert.equal(coverage.sampleCoverage, 6 / 8);
    assert.equal(coverage.sources[1].measuredTokensTotal, 22);
    assert.equal(coverage.sources[1].totalSignedError, -2);
    assert.equal(coverage.sources[1].estimatedWeightCoverage, 20 / 65);
    assert.equal(coverage.sources[1].sampleCoverage, 2 / 4);

    assertNoRawText(cohort, [ZERO_CHECK_TEXT]);
    assertNoRawText(coverage, [ZERO_CHECK_TEXT]);
  }
});

test("changing unmatched volume changes full-sample averages and coverage without changing common cohort errors", () => {
  assert.equal(EXTRA_EXPANDED_TEXT.length, 800); // 200 estimated tokens
  assert.equal(EXTRA_TOOL_TEXT.length, 200); // 50 estimated tokens

  const baseline = makeBaselineObservations();
  const expanded = [
    ...baseline,
    {
      source: ALPHA,
      id: "synthetic-skill-expanded-extra",
      stage: "expanded",
      textKind: "skill-instruction",
      context: EXTRA_EXPANDED_TEXT,
      measuredTokens: 100, // signed +100, abs 100
    },
    {
      source: BETA,
      id: "synthetic-tool-def-extra-1",
      stage: "schema",
      textKind: "tool-definition",
      context: EXTRA_TOOL_TEXT,
      measuredTokens: null,
    },
    {
      source: BETA,
      id: "synthetic-tool-def-extra-2",
      stage: "schema",
      textKind: "tool-definition",
      context: EXTRA_TOOL_TEXT,
      measuredTokens: null,
    },
  ];

  const baseCohort = compareMatchedSourceCohort(baseline, [ALPHA, BETA]);
  const extraCohort = compareMatchedSourceCohort(expanded, [ALPHA, BETA]);
  const extraCoverage = summarizeEstimateSourceTokenCoverage(expanded);

  // Common cohort errors are strictly invariant to unmatched volume.
  assert.deepEqual(
    extraCohort.sources.map((entry) => entry.commonCohort),
    baseCohort.sources.map((entry) => entry.commonCohort),
  );
  assert.deepEqual(extraCohort.excluded, [
    { id: "synthetic-skill-expanded-extra", reason: "missing-measurement" },
    { id: "synthetic-skill-expanded-long", reason: "missing-measurement" },
    { id: "synthetic-tool-def-extra-1", reason: "missing-measurement" },
    { id: "synthetic-tool-def-extra-2", reason: "missing-measurement" },
    { id: "synthetic-tool-def-unmeasured", reason: "missing-measurement" },
  ]);

  // All-observations MAE for alpha shifts from 22/3 to (2 + 0 + 20 + 100) / 4 = 30.5.
  assert.deepEqual(extraCohort.sources[0].allObservations, {
    sampleCount: 4,
    unknownCount: 0,
    meanAbsoluteError: 30.5,
    meanSignedError: 29.5,
  });
  // Beta all-observations MAE stays 5 with 3 unknown tool definitions.
  assert.deepEqual(extraCohort.sources[1].allObservations, {
    sampleCount: 2,
    unknownCount: 3,
    meanAbsoluteError: 5,
    meanSignedError: -1,
  });

  // Coverage shifts:
  //   alpha: totalEst = 320, measEst = 320, unknownEst = 0, weightCov = 1, measuredTokensTotal = 202, totalSignedError = 118
  //   beta:  totalEst = 160, measEst = 20, unknownEst = 140, weightCov = 1/8, sampleCov = 2/5
  //   total: totalEst = 480, measEst = 340, unknownEst = 140, weightCov = 17/24, sampleCov = 6/9 = 2/3
  assert.equal(extraCoverage.totalObservations, 9);
  assert.equal(extraCoverage.sampleCount, 6);
  assert.equal(extraCoverage.unknownCount, 3);
  assert.equal(extraCoverage.totalEstimatedTokens, 480);
  assert.equal(extraCoverage.measuredEstimatedTokens, 340);
  assert.equal(extraCoverage.unknownEstimatedTokens, 140);
  assert.equal(extraCoverage.estimatedWeightCoverage, 17 / 24);
  assert.equal(extraCoverage.sampleCoverage, 2 / 3);
  assert.equal(extraCoverage.measuredTokensTotal, 224);
  assert.equal(extraCoverage.sources[0].totalSignedError, 118);
  assert.equal(extraCoverage.sources[1].estimatedWeightCoverage, 1 / 8);
  assert.equal(extraCoverage.sources[1].sampleCoverage, 2 / 5);

  assertNoRawText(extraCohort, [EXTRA_EXPANDED_TEXT, EXTRA_TOOL_TEXT]);
  assertNoRawText(extraCoverage, [EXTRA_EXPANDED_TEXT, EXTRA_TOOL_TEXT]);
});
