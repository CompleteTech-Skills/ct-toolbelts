import test from "node:test";
import assert from "node:assert/strict";
import { reportEstimateLengthCalibration } from "../packages/core/src/estimate-length-calibration.ts";

test("groups per source and estimated-token interval, keeping adjacent Unicode lengths apart", () => {
  const result = reportEstimateLengthCalibration(
    [
      {
        id: "four-code-points",
        context: "a𐐷bc",
        measuredTokens: 2,
        source: "synthetic:alpha",
      },
      {
        id: "five-code-points",
        context: "a𐐷bcd",
        measuredTokens: 1,
        source: "synthetic:alpha",
      },
      {
        id: "other-source",
        context: "abcd",
        measuredTokens: null,
        source: "synthetic:beta",
      },
    ],
    [2, 3],
  );

  assert.deepEqual(result, {
    cutPoints: [2, 3],
    intervals: [
      { startInclusive: 0, endExclusive: 2 },
      { startInclusive: 2, endExclusive: 3 },
      { startInclusive: 3, endExclusive: null },
    ],
    sources: [
      {
        source: "synthetic:alpha",
        intervals: [
          {
            startInclusive: 0,
            endExclusive: 2,
            measuredCount: 1,
            missingCount: 0,
            averageEstimatedTokens: 1,
            averageMeasuredTokens: 2,
            signedBias: -1,
          },
          {
            startInclusive: 2,
            endExclusive: 3,
            measuredCount: 1,
            missingCount: 0,
            averageEstimatedTokens: 2,
            averageMeasuredTokens: 1,
            signedBias: 1,
          },
          {
            startInclusive: 3,
            endExclusive: null,
            measuredCount: 0,
            missingCount: 0,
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
            endExclusive: 2,
            measuredCount: 0,
            missingCount: 1,
            averageEstimatedTokens: null,
            averageMeasuredTokens: null,
            signedBias: null,
          },
          {
            startInclusive: 2,
            endExclusive: 3,
            measuredCount: 0,
            missingCount: 0,
            averageEstimatedTokens: null,
            averageMeasuredTokens: null,
            signedBias: null,
          },
          {
            startInclusive: 3,
            endExclusive: null,
            measuredCount: 0,
            missingCount: 0,
            averageEstimatedTokens: null,
            averageMeasuredTokens: null,
            signedBias: null,
          },
        ],
      },
    ],
  });
});

test("reports opposite interval errors even when overall signed bias is zero", () => {
  const result = reportEstimateLengthCalibration(
    [
      {
        id: "short-over",
        context: "abcd",
        measuredTokens: 0,
        source: "synthetic:mixed",
      },
      {
        id: "long-under",
        context: "abcdefgh",
        measuredTokens: 3,
        source: "synthetic:mixed",
      },
    ],
    [2],
  );

  assert.deepEqual(
    result.sources[0].intervals.map(({ measuredCount, signedBias }) => ({
      measuredCount,
      signedBias,
    })),
    [
      { measuredCount: 1, signedBias: 1 },
      { measuredCount: 1, signedBias: -1 },
    ],
  );
});

test("keeps measured zero distinct from missing measurements", () => {
  const result = reportEstimateLengthCalibration(
    [
      {
        id: "zero-measured",
        context: "",
        measuredTokens: 0,
        source: "synthetic:zero",
      },
      {
        id: "missing-null",
        context: "",
        measuredTokens: null,
        source: "synthetic:zero",
      },
      {
        id: "missing-omitted",
        context: "",
        source: "synthetic:zero",
      },
    ],
    [1],
  );

  assert.deepEqual(result.sources[0].intervals[0], {
    startInclusive: 0,
    endExclusive: 1,
    measuredCount: 1,
    missingCount: 2,
    averageEstimatedTokens: 0,
    averageMeasuredTokens: 0,
    signedBias: 0,
  });
});

test("returns no source groups for no observations and rejects invalid cut points", () => {
  assert.deepEqual(reportEstimateLengthCalibration([], [2, 4]), {
    cutPoints: [2, 4],
    intervals: [
      { startInclusive: 0, endExclusive: 2 },
      { startInclusive: 2, endExclusive: 4 },
      { startInclusive: 4, endExclusive: null },
    ],
    sources: [],
  });

  for (const cutPoints of [
    null,
    "2",
    [0],
    [-1],
    [2, 2],
    [3, 2],
    [1.5],
    [Number.MAX_SAFE_INTEGER + 1],
  ]) {
    assert.throws(() => reportEstimateLengthCalibration([], cutPoints));
  }
});

test("does not include context text in returned results", () => {
  const context = "synthetic private context fixture";
  const result = reportEstimateLengthCalibration(
    [
      {
        id: "redacted",
        context,
        measuredTokens: 5,
        source: "synthetic:redacted",
      },
    ],
    [10],
  );

  assert.equal(JSON.stringify(result).includes(context), false);
});
