import assert from "node:assert/strict";
import test from "node:test";
import { reportEstimateLengthCalibration } from "../packages/core/src/estimate-length-calibration.ts";
import { compareItemEstimateSelection } from "../packages/core/src/estimate-measurement-selection.ts";
import { compareItemEstimates } from "../packages/core/src/item-estimate-comparison.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";

// Synthetic readings test arithmetic only and support no conclusions about real tokenizer accuracy.

const BAND_EDGES = [4, 8];

const SYNTHETIC_TEXT = {
  alphaShortSkill: "skill", // 5 code points -> ceil(5 / 4) = 2
  betaShortSkill: "skilldoc", // 8 code points -> ceil(8 / 4) = 2
  alphaToolPartial: "tool desc part 1!", // 17 code points -> ceil(17 / 4) = 5
  betaToolPartial: "tool desc part 20000", // 20 code points -> ceil(20 / 4) = 5
  alphaExpandedSkill: "expanded synthetic skill body 123", // 33 code points -> ceil(33 / 4) = 9
  betaExpandedSkill: "expanded synthetic skill body 123456", // 36 code points -> ceil(36 / 4) = 9
};

function codePointCount(text) {
  let count = 0;
  for (const _ of text) {
    count += 1;
  }
  return count;
}

function makeFixture(readings) {
  return [
    {
      id: "alpha-short-skill",
      source: "synthetic:alpha",
      context: SYNTHETIC_TEXT.alphaShortSkill,
      measuredTokens: readings.alphaShort,
    },
    {
      id: "alpha-partial-tool",
      source: "synthetic:alpha",
      context: SYNTHETIC_TEXT.alphaToolPartial,
      measuredTokens: readings.alphaTool,
    },
    {
      id: "alpha-expanded-skill",
      source: "synthetic:alpha",
      context: SYNTHETIC_TEXT.alphaExpandedSkill,
      measuredTokens: readings.alphaExpanded,
    },
    {
      id: "beta-short-skill",
      source: "synthetic:beta",
      context: SYNTHETIC_TEXT.betaShortSkill,
      measuredTokens: readings.betaShort,
    },
    {
      id: "beta-partial-tool",
      source: "synthetic:beta",
      context: SYNTHETIC_TEXT.betaToolPartial,
      measuredTokens: readings.betaTool,
    },
    {
      id: "beta-expanded-skill",
      source: "synthetic:beta",
      context: SYNTHETIC_TEXT.betaExpandedSkill,
      measuredTokens: readings.betaExpanded,
    },
  ];
}

function globalTotals(observations) {
  const summary = compareItemEstimates(observations);
  const measured = summary.items.filter((item) => item.status === "measured");
  const unknown = summary.items.filter((item) => item.status === "unknown");
  const measuredEstimatedSum = measured.reduce(
    (sum, item) => sum + item.estimatedTokens,
    0,
  );
  const unknownEstimatedSum = unknown.reduce(
    (sum, item) => sum + item.estimatedTokens,
    0,
  );
  const measuredTokenSum = measured.reduce(
    (sum, item) => sum + item.measuredTokens,
    0,
  );
  return {
    itemCount: summary.items.length,
    sampleCount: summary.sampleCount,
    unknownCount: summary.unknownCount,
    totalEstimatedTokens: measuredEstimatedSum + unknownEstimatedSum,
    measuredEstimatedSum,
    unknownEstimatedSum,
    measuredTokenSum,
    signedBias:
      measured.length === 0
        ? null
        : (measuredEstimatedSum - measuredTokenSum) / measured.length,
    totalAbsoluteError: summary.totalAbsoluteError,
    meanAbsoluteError: summary.meanAbsoluteError,
    estimatedDistribution: summary.items
      .map((item) => item.estimatedTokens)
      .sort((a, b) => a - b),
  };
}

test("synthetic texts have distinct code-point counts rounding to equal token estimates", () => {
  assert.equal(codePointCount(SYNTHETIC_TEXT.alphaShortSkill), 5);
  assert.equal(codePointCount(SYNTHETIC_TEXT.betaShortSkill), 8);
  assert.equal(estimateItemSize(SYNTHETIC_TEXT.alphaShortSkill), 2);
  assert.equal(estimateItemSize(SYNTHETIC_TEXT.betaShortSkill), 2);

  assert.equal(codePointCount(SYNTHETIC_TEXT.alphaToolPartial), 17);
  assert.equal(codePointCount(SYNTHETIC_TEXT.betaToolPartial), 20);
  assert.equal(estimateItemSize(SYNTHETIC_TEXT.alphaToolPartial), 5);
  assert.equal(estimateItemSize(SYNTHETIC_TEXT.betaToolPartial), 5);

  assert.equal(codePointCount(SYNTHETIC_TEXT.alphaExpandedSkill), 33);
  assert.equal(codePointCount(SYNTHETIC_TEXT.betaExpandedSkill), 36);
  assert.equal(estimateItemSize(SYNTHETIC_TEXT.alphaExpandedSkill), 9);
  assert.equal(estimateItemSize(SYNTHETIC_TEXT.betaExpandedSkill), 9);
});

test("exchanging readings between equal-estimate sources shifts medians, shares, missing counts, and signed bias while global totals stay fixed", () => {
  const before = makeFixture({
    alphaShort: 1,
    alphaTool: 7,
    alphaExpanded: null,
    betaShort: null,
    betaTool: null,
    betaExpanded: 12,
  });

  const after = makeFixture({
    alphaShort: null,
    alphaTool: null,
    alphaExpanded: 12,
    betaShort: 1,
    betaTool: 7,
    betaExpanded: null,
  });

  const expectedGlobal = {
    itemCount: 6,
    sampleCount: 3,
    unknownCount: 3,
    totalEstimatedTokens: 32,
    measuredEstimatedSum: 16,
    unknownEstimatedSum: 16,
    measuredTokenSum: 20,
    signedBias: -4 / 3,
    totalAbsoluteError: 6,
    meanAbsoluteError: 2,
    estimatedDistribution: [2, 2, 5, 5, 9, 9],
  };

  assert.deepEqual(globalTotals(before), expectedGlobal);
  assert.deepEqual(globalTotals(after), expectedGlobal);

  const selectionBefore = compareItemEstimateSelection(before, BAND_EDGES);
  const selectionAfter = compareItemEstimateSelection(after, BAND_EDGES);

  assert.deepEqual(selectionBefore, {
    bySource: [
      {
        source: "synthetic:alpha",
        measured: {
          itemCount: 2,
          estimatedTokens: 7,
          medianEstimatedTokens: 3.5,
          maximumEstimatedTokens: 5,
        },
        unmeasured: {
          itemCount: 1,
          estimatedTokens: 9,
          medianEstimatedTokens: 9,
          maximumEstimatedTokens: 9,
        },
        estimatedTokenMeasurementShare: 7 / 16,
        bands: [
          {
            lowerInclusive: 0,
            upperExclusive: 4,
            measuredCount: 1,
            unmeasuredCount: 0,
            hasMeasuredExample: true,
          },
          {
            lowerInclusive: 4,
            upperExclusive: 8,
            measuredCount: 1,
            unmeasuredCount: 0,
            hasMeasuredExample: true,
          },
          {
            lowerInclusive: 8,
            upperExclusive: null,
            measuredCount: 0,
            unmeasuredCount: 1,
            hasMeasuredExample: false,
          },
        ],
      },
      {
        source: "synthetic:beta",
        measured: {
          itemCount: 1,
          estimatedTokens: 9,
          medianEstimatedTokens: 9,
          maximumEstimatedTokens: 9,
        },
        unmeasured: {
          itemCount: 2,
          estimatedTokens: 7,
          medianEstimatedTokens: 3.5,
          maximumEstimatedTokens: 5,
        },
        estimatedTokenMeasurementShare: 9 / 16,
        bands: [
          {
            lowerInclusive: 0,
            upperExclusive: 4,
            measuredCount: 0,
            unmeasuredCount: 1,
            hasMeasuredExample: false,
          },
          {
            lowerInclusive: 4,
            upperExclusive: 8,
            measuredCount: 0,
            unmeasuredCount: 1,
            hasMeasuredExample: false,
          },
          {
            lowerInclusive: 8,
            upperExclusive: null,
            measuredCount: 1,
            unmeasuredCount: 0,
            hasMeasuredExample: true,
          },
        ],
      },
    ],
  });

  assert.deepEqual(selectionAfter, {
    bySource: [
      {
        source: "synthetic:alpha",
        measured: {
          itemCount: 1,
          estimatedTokens: 9,
          medianEstimatedTokens: 9,
          maximumEstimatedTokens: 9,
        },
        unmeasured: {
          itemCount: 2,
          estimatedTokens: 7,
          medianEstimatedTokens: 3.5,
          maximumEstimatedTokens: 5,
        },
        estimatedTokenMeasurementShare: 9 / 16,
        bands: [
          {
            lowerInclusive: 0,
            upperExclusive: 4,
            measuredCount: 0,
            unmeasuredCount: 1,
            hasMeasuredExample: false,
          },
          {
            lowerInclusive: 4,
            upperExclusive: 8,
            measuredCount: 0,
            unmeasuredCount: 1,
            hasMeasuredExample: false,
          },
          {
            lowerInclusive: 8,
            upperExclusive: null,
            measuredCount: 1,
            unmeasuredCount: 0,
            hasMeasuredExample: true,
          },
        ],
      },
      {
        source: "synthetic:beta",
        measured: {
          itemCount: 2,
          estimatedTokens: 7,
          medianEstimatedTokens: 3.5,
          maximumEstimatedTokens: 5,
        },
        unmeasured: {
          itemCount: 1,
          estimatedTokens: 9,
          medianEstimatedTokens: 9,
          maximumEstimatedTokens: 9,
        },
        estimatedTokenMeasurementShare: 7 / 16,
        bands: [
          {
            lowerInclusive: 0,
            upperExclusive: 4,
            measuredCount: 1,
            unmeasuredCount: 0,
            hasMeasuredExample: true,
          },
          {
            lowerInclusive: 4,
            upperExclusive: 8,
            measuredCount: 1,
            unmeasuredCount: 0,
            hasMeasuredExample: true,
          },
          {
            lowerInclusive: 8,
            upperExclusive: null,
            measuredCount: 0,
            unmeasuredCount: 1,
            hasMeasuredExample: false,
          },
        ],
      },
    ],
  });

  const calibrationBefore = reportEstimateLengthCalibration(before, BAND_EDGES);
  const calibrationAfter = reportEstimateLengthCalibration(after, BAND_EDGES);

  assert.deepEqual(calibrationBefore, {
    cutPoints: [4, 8],
    intervals: [
      { startInclusive: 0, endExclusive: 4 },
      { startInclusive: 4, endExclusive: 8 },
      { startInclusive: 8, endExclusive: null },
    ],
    sources: [
      {
        source: "synthetic:alpha",
        intervals: [
          {
            startInclusive: 0,
            endExclusive: 4,
            measuredCount: 1,
            missingCount: 0,
            averageEstimatedTokens: 2,
            averageMeasuredTokens: 1,
            signedBias: 1,
          },
          {
            startInclusive: 4,
            endExclusive: 8,
            measuredCount: 1,
            missingCount: 0,
            averageEstimatedTokens: 5,
            averageMeasuredTokens: 7,
            signedBias: -2,
          },
          {
            startInclusive: 8,
            endExclusive: null,
            measuredCount: 0,
            missingCount: 1,
            averageEstimatedTokens: null,
            averageMeasuredTokens: null,
            signedBias: null,
          },
        ],
      },
      {
        source: "synthetic:beta",
        intervals: [
          {
            startInclusive: 0,
            endExclusive: 4,
            measuredCount: 0,
            missingCount: 1,
            averageEstimatedTokens: null,
            averageMeasuredTokens: null,
            signedBias: null,
          },
          {
            startInclusive: 4,
            endExclusive: 8,
            measuredCount: 0,
            missingCount: 1,
            averageEstimatedTokens: null,
            averageMeasuredTokens: null,
            signedBias: null,
          },
          {
            startInclusive: 8,
            endExclusive: null,
            measuredCount: 1,
            missingCount: 0,
            averageEstimatedTokens: 9,
            averageMeasuredTokens: 12,
            signedBias: -3,
          },
        ],
      },
    ],
  });

  assert.deepEqual(calibrationAfter, {
    cutPoints: [4, 8],
    intervals: [
      { startInclusive: 0, endExclusive: 4 },
      { startInclusive: 4, endExclusive: 8 },
      { startInclusive: 8, endExclusive: null },
    ],
    sources: [
      {
        source: "synthetic:alpha",
        intervals: [
          {
            startInclusive: 0,
            endExclusive: 4,
            measuredCount: 0,
            missingCount: 1,
            averageEstimatedTokens: null,
            averageMeasuredTokens: null,
            signedBias: null,
          },
          {
            startInclusive: 4,
            endExclusive: 8,
            measuredCount: 0,
            missingCount: 1,
            averageEstimatedTokens: null,
            averageMeasuredTokens: null,
            signedBias: null,
          },
          {
            startInclusive: 8,
            endExclusive: null,
            measuredCount: 1,
            missingCount: 0,
            averageEstimatedTokens: 9,
            averageMeasuredTokens: 12,
            signedBias: -3,
          },
        ],
      },
      {
        source: "synthetic:beta",
        intervals: [
          {
            startInclusive: 0,
            endExclusive: 4,
            measuredCount: 1,
            missingCount: 0,
            averageEstimatedTokens: 2,
            averageMeasuredTokens: 1,
            signedBias: 1,
          },
          {
            startInclusive: 4,
            endExclusive: 8,
            measuredCount: 1,
            missingCount: 0,
            averageEstimatedTokens: 5,
            averageMeasuredTokens: 7,
            signedBias: -2,
          },
          {
            startInclusive: 8,
            endExclusive: null,
            measuredCount: 0,
            missingCount: 1,
            averageEstimatedTokens: null,
            averageMeasuredTokens: null,
            signedBias: null,
          },
        ],
      },
    ],
  });

  // Selection and calibration agree on every per-source band count before and after.
  for (const [selection, calibration] of [
    [selectionBefore, calibrationBefore],
    [selectionAfter, calibrationAfter],
  ]) {
    for (
      let sourceIndex = 0;
      sourceIndex < selection.bySource.length;
      sourceIndex += 1
    ) {
      const selSource = selection.bySource[sourceIndex];
      const calSource = calibration.sources[sourceIndex];
      assert.equal(selSource.source, calSource.source);
      assert.deepEqual(
        selSource.bands.map((band) => ({
          measuredCount: band.measuredCount,
          missingCount: band.unmeasuredCount,
        })),
        calSource.intervals.map((interval) => ({
          measuredCount: interval.measuredCount,
          missingCount: interval.missingCount,
        })),
      );
    }
  }
});

test("single reading transfer leaves one band without a reading and keeps measured zero distinct from missing", () => {
  // Move the sole reading of 0 on beta-short-skill to alpha-short-skill (where it replaces null).
  // Meanwhile beta-partial-tool stays measured (7) and alpha-partial-tool stays missing (undefined).
  const before = makeFixture({
    alphaShort: null,
    alphaTool: undefined,
    alphaExpanded: 6,
    betaShort: 0,
    betaTool: 7,
    betaExpanded: null,
  });

  const after = makeFixture({
    alphaShort: 0,
    alphaTool: undefined,
    alphaExpanded: 6,
    betaShort: null,
    betaTool: 7,
    betaExpanded: null,
  });

  const expectedGlobal = {
    itemCount: 6,
    sampleCount: 3,
    unknownCount: 3,
    totalEstimatedTokens: 32,
    measuredEstimatedSum: 16,
    unknownEstimatedSum: 16,
    measuredTokenSum: 13,
    signedBias: 1, // (16 - 13) / 3 = 1
    totalAbsoluteError: 7, // |2-0| + |5-7| + |9-6| = 2 + 2 + 3
    meanAbsoluteError: 7 / 3,
    estimatedDistribution: [2, 2, 5, 5, 9, 9],
  };

  assert.deepEqual(globalTotals(before), expectedGlobal);
  assert.deepEqual(globalTotals(after), expectedGlobal);

  const selectionBefore = compareItemEstimateSelection(before, BAND_EDGES);
  const selectionAfter = compareItemEstimateSelection(after, BAND_EDGES);

  // Alpha gains the measured-zero reading: median moves from 9 to (2 + 9) / 2 = 5.5; share 9/16 -> 11/16.
  assert.equal(selectionBefore.bySource[0].measured.medianEstimatedTokens, 9);
  assert.equal(selectionAfter.bySource[0].measured.medianEstimatedTokens, 5.5);
  assert.equal(
    selectionBefore.bySource[0].estimatedTokenMeasurementShare,
    9 / 16,
  );
  assert.equal(
    selectionAfter.bySource[0].estimatedTokenMeasurementShare,
    11 / 16,
  );
  assert.equal(selectionBefore.bySource[0].bands[0].hasMeasuredExample, false);
  assert.equal(selectionAfter.bySource[0].bands[0].hasMeasuredExample, true);

  // Beta loses its last reading in [0, 4): median moves from (2 + 5) / 2 = 3.5 to 5; share 7/16 -> 5/16.
  assert.equal(selectionBefore.bySource[1].measured.medianEstimatedTokens, 3.5);
  assert.equal(selectionAfter.bySource[1].measured.medianEstimatedTokens, 5);
  assert.equal(
    selectionBefore.bySource[1].estimatedTokenMeasurementShare,
    7 / 16,
  );
  assert.equal(
    selectionAfter.bySource[1].estimatedTokenMeasurementShare,
    5 / 16,
  );
  assert.equal(selectionBefore.bySource[1].bands[0].hasMeasuredExample, true);
  assert.equal(selectionAfter.bySource[1].bands[0].hasMeasuredExample, false);
  assert.equal(selectionAfter.bySource[1].bands[0].measuredCount, 0);
  assert.equal(selectionAfter.bySource[1].bands[0].unmeasuredCount, 1);

  const calibrationBefore = reportEstimateLengthCalibration(before, BAND_EDGES);
  const calibrationAfter = reportEstimateLengthCalibration(after, BAND_EDGES);

  // Beta's [0, 4) interval loses its last measured zero reading and becomes uncalibrated (null bias).
  assert.deepEqual(calibrationBefore.sources[1].intervals[0], {
    startInclusive: 0,
    endExclusive: 4,
    measuredCount: 1,
    missingCount: 0,
    averageEstimatedTokens: 2,
    averageMeasuredTokens: 0,
    signedBias: 2,
  });
  assert.deepEqual(calibrationAfter.sources[1].intervals[0], {
    startInclusive: 0,
    endExclusive: 4,
    measuredCount: 0,
    missingCount: 1,
    averageEstimatedTokens: null,
    averageMeasuredTokens: null,
    signedBias: null,
  });

  // Alpha's [0, 4) interval gains the measured zero reading (distinct from missing).
  assert.deepEqual(calibrationAfter.sources[0].intervals[0], {
    startInclusive: 0,
    endExclusive: 4,
    measuredCount: 1,
    missingCount: 0,
    averageEstimatedTokens: 2,
    averageMeasuredTokens: 0,
    signedBias: 2,
  });
});

test("reports omit observation context text and leave input arrays unchanged", () => {
  const observations = makeFixture({
    alphaShort: 1,
    alphaTool: null,
    alphaExpanded: 9,
    betaShort: null,
    betaTool: 5,
    betaExpanded: null,
  });
  const snapshot = structuredClone(observations);

  const selection = compareItemEstimateSelection(observations, BAND_EDGES);
  const calibration = reportEstimateLengthCalibration(observations, BAND_EDGES);

  assert.deepEqual(observations, snapshot);

  const serializedSelection = JSON.stringify(selection);
  const serializedCalibration = JSON.stringify(calibration);
  for (const text of Object.values(SYNTHETIC_TEXT)) {
    assert.equal(serializedSelection.includes(text), false);
    assert.equal(serializedCalibration.includes(text), false);
  }
});
