import test from "node:test";
import assert from "node:assert/strict";
import { reportEstimateRelativeSizeBias } from "../packages/core/src/estimate-relative-size-bias.ts";

test("groups measured tokens into half-open ranges at exact cut points", () => {
  const result = reportEstimateRelativeSizeBias(
    [
      {
        id: "synthetic-zero-volume-overcount",
        context: "abcd", // estimate 1; measured volume is zero
        measuredTokens: 0,
        source: "synthetic:range-boundaries",
      },
      {
        id: "synthetic-below-cut",
        context: "a".repeat(36), // estimate 9
        measuredTokens: 9,
        source: "synthetic:range-boundaries",
      },
      {
        id: "synthetic-at-first-cut",
        context: "a".repeat(80), // estimate 20
        measuredTokens: 10,
        source: "synthetic:range-boundaries",
      },
      {
        id: "synthetic-at-second-cut",
        context: "abcd", // estimate 1
        measuredTokens: 20,
        source: "synthetic:range-boundaries",
      },
    ],
    [10, 20],
  );

  assert.deepEqual(result, {
    ranges: [
      {
        lowerInclusive: 0,
        upperExclusive: 10,
        sampleCount: 2,
        overcounts: 1,
        undercounts: 0,
        exactMatches: 1,
        totalEstimatedTokens: 10,
        totalMeasuredTokens: 9,
        totalSignedError: 1,
        signedErrorRatio: 1 / 9,
      },
      {
        lowerInclusive: 10,
        upperExclusive: 20,
        sampleCount: 1,
        overcounts: 1,
        undercounts: 0,
        exactMatches: 0,
        totalEstimatedTokens: 20,
        totalMeasuredTokens: 10,
        totalSignedError: 10,
        signedErrorRatio: 1,
      },
      {
        lowerInclusive: 20,
        upperExclusive: null,
        sampleCount: 1,
        overcounts: 0,
        undercounts: 1,
        exactMatches: 0,
        totalEstimatedTokens: 1,
        totalMeasuredTokens: 20,
        totalSignedError: -19,
        signedErrorRatio: -19 / 20,
      },
    ],
    unknown: { sampleCount: 0, totalEstimatedTokens: 0 },
  });
});

test("reports counts and measured-volume ratio independently of sample count", () => {
  const result = reportEstimateRelativeSizeBias(
    [
      {
        id: "synthetic-large-overcount",
        context: "a".repeat(80), // estimate 20; error +10
        measuredTokens: 10,
        source: "synthetic:unequal-volume",
      },
      {
        id: "synthetic-large-undercount",
        context: "abcd", // estimate 1; error -19
        measuredTokens: 20,
        source: "synthetic:unequal-volume",
      },
      {
        id: "synthetic-exact",
        context: "a".repeat(48), // estimate 12
        measuredTokens: 12,
        source: "synthetic:unequal-volume",
      },
    ],
    [10, 20],
  );

  assert.deepEqual(result.ranges[1], {
    lowerInclusive: 10,
    upperExclusive: 20,
    sampleCount: 2,
    overcounts: 1,
    undercounts: 0,
    exactMatches: 1,
    totalEstimatedTokens: 32,
    totalMeasuredTokens: 22,
    totalSignedError: 10,
    signedErrorRatio: 10 / 22,
  });
  assert.deepEqual(result.ranges[2], {
    lowerInclusive: 20,
    upperExclusive: null,
    sampleCount: 1,
    overcounts: 0,
    undercounts: 1,
    exactMatches: 0,
    totalEstimatedTokens: 1,
    totalMeasuredTokens: 20,
    totalSignedError: -19,
    signedErrorRatio: -19 / 20,
  });
});

test("keeps empty ranges and unknown measurements separate", () => {
  const result = reportEstimateRelativeSizeBias(
    [
      {
        id: "synthetic-unknown-null",
        context: "abcdefgh", // estimate 2
        measuredTokens: null,
        source: "synthetic:unknown",
      },
      {
        id: "synthetic-unknown-omitted",
        context: "abcd", // estimate 1
        source: "synthetic:unknown",
      },
      {
        id: "synthetic-zero-exact",
        context: "", // estimate 0; measured zero is known
        measuredTokens: 0,
        source: "synthetic:unknown",
      },
    ],
    [5, 10],
  );

  assert.deepEqual(result.ranges, [
    {
      lowerInclusive: 0,
      upperExclusive: 5,
      sampleCount: 1,
      overcounts: 0,
      undercounts: 0,
      exactMatches: 1,
      totalEstimatedTokens: 0,
      totalMeasuredTokens: 0,
      totalSignedError: 0,
      signedErrorRatio: null,
    },
    {
      lowerInclusive: 5,
      upperExclusive: 10,
      sampleCount: 0,
      overcounts: 0,
      undercounts: 0,
      exactMatches: 0,
      totalEstimatedTokens: 0,
      totalMeasuredTokens: 0,
      totalSignedError: 0,
      signedErrorRatio: null,
    },
    {
      lowerInclusive: 10,
      upperExclusive: null,
      sampleCount: 0,
      overcounts: 0,
      undercounts: 0,
      exactMatches: 0,
      totalEstimatedTokens: 0,
      totalMeasuredTokens: 0,
      totalSignedError: 0,
      signedErrorRatio: null,
    },
  ]);
  assert.deepEqual(result.unknown, { sampleCount: 2, totalEstimatedTokens: 3 });
});

test("supports no cut points and empty observations", () => {
  assert.deepEqual(reportEstimateRelativeSizeBias([], []), {
    ranges: [
      {
        lowerInclusive: 0,
        upperExclusive: null,
        sampleCount: 0,
        overcounts: 0,
        undercounts: 0,
        exactMatches: 0,
        totalEstimatedTokens: 0,
        totalMeasuredTokens: 0,
        totalSignedError: 0,
        signedErrorRatio: null,
      },
    ],
    unknown: { sampleCount: 0, totalEstimatedTokens: 0 },
  });
});

test("rejects invalid cut points", () => {
  for (const cutPoints of [
    10,
    [0],
    [-1],
    [1.5],
    [Number.NaN],
    [Infinity],
    [10, 10],
    [20, 10],
    [Number.MAX_SAFE_INTEGER + 1],
  ]) {
    assert.throws(
      () => reportEstimateRelativeSizeBias([], cutPoints),
      (error) => error instanceof TypeError || error instanceof RangeError,
    );
  }
  assert.throws(() => reportEstimateRelativeSizeBias([], null), TypeError);
});

test("does not return supplied context text", () => {
  const context = "synthetic-private-context-sentinel";
  const result = reportEstimateRelativeSizeBias(
    [
      {
        id: "synthetic-private-context",
        context,
        measuredTokens: 3,
        source: "synthetic:no-text",
      },
    ],
    [],
  );

  assert.equal(JSON.stringify(result).includes(context), false);
  assert.equal(JSON.stringify(result).includes("context"), false);
});
