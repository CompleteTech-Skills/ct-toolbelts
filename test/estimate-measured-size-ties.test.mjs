import test from "node:test";
import assert from "node:assert/strict";
import { estimateMeasuredSizeTies } from "../packages/core/src/estimate-measured-size-ties.ts";

test("same estimates count distinct item pairs and retain repeated observations", () => {
  const result = estimateMeasuredSizeTies([
    { id: "a", source: "synthetic:one", context: "abcd", measuredTokens: 0 },
    { id: "a", source: "synthetic:one", context: "wxyz", measuredTokens: 9 },
    { id: "b", source: "synthetic:one", context: "1234", measuredTokens: 0 },
    { id: "c", source: "synthetic:one", context: "5678", measuredTokens: 5 },
    { id: "d", source: "synthetic:one", context: "abcd" },
  ]);

  assert.deepEqual(result, [
    {
      source: "synthetic:one",
      estimatedTokens: 1,
      observationCount: 5,
      distinctItemCount: 4,
      equalMeasuredPairCount: 1,
      unequalMeasuredPairCount: 4,
      unresolvedPairCount: 4,
      largestMeasuredDifference: {
        difference: 9,
        leftItemId: "a",
        rightItemId: "b",
        leftObservationIndex: 1,
        rightObservationIndex: 2,
      },
    },
  ]);
});

test("sources and estimates form independent groups, including Unicode lengths", () => {
  const result = estimateMeasuredSizeTies([
    {
      id: "before",
      source: "synthetic:skill",
      context: "abcd",
      measuredTokens: 2,
    },
    {
      id: "peer",
      source: "synthetic:skill",
      context: "wxyz",
      measuredTokens: 4,
    },
    {
      id: "expanded",
      source: "synthetic:skill",
      context: "😀😀😀😀😀",
      measuredTokens: 7,
    },
    {
      id: "same-estimate-other-source",
      source: "synthetic:other",
      context: "abcd",
      measuredTokens: 8,
    },
  ]);

  assert.deepEqual(
    result.map(
      ({
        source,
        estimatedTokens,
        observationCount,
        unequalMeasuredPairCount,
      }) => [
        source,
        estimatedTokens,
        observationCount,
        unequalMeasuredPairCount,
      ],
    ),
    [
      ["synthetic:other", 1, 1, 0],
      ["synthetic:skill", 1, 2, 1],
      ["synthetic:skill", 2, 1, 0],
    ],
  );
  assert.equal(result[1].largestMeasuredDifference.difference, 2);
});

test("equal readings, measured zero, and absent readings are distinguished", () => {
  const result = estimateMeasuredSizeTies([
    {
      id: "zero",
      source: "synthetic:readings",
      context: "",
      measuredTokens: 0,
    },
    {
      id: "also-zero",
      source: "synthetic:readings",
      context: "",
      measuredTokens: 0,
    },
    { id: "unknown", source: "synthetic:readings", context: "" },
    {
      id: "null",
      source: "synthetic:readings",
      context: "",
      measuredTokens: null,
    },
  ]);

  assert.deepEqual(result[0], {
    source: "synthetic:readings",
    estimatedTokens: 0,
    observationCount: 4,
    distinctItemCount: 4,
    equalMeasuredPairCount: 1,
    unequalMeasuredPairCount: 0,
    unresolvedPairCount: 5,
    largestMeasuredDifference: {
      difference: 0,
      leftItemId: "zero",
      rightItemId: "also-zero",
      leftObservationIndex: 0,
      rightObservationIndex: 1,
    },
  });
});

test("invalid observations are rejected by the shared comparison", () => {
  assert.throws(
    () =>
      estimateMeasuredSizeTies([
        {
          id: "bad",
          source: "synthetic:invalid",
          context: "abcd",
          measuredTokens: -1,
        },
      ]),
    RangeError,
  );
});
