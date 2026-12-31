import test from "node:test";
import assert from "node:assert/strict";
import { compareEstimateBatchCancellation } from "../packages/core/src/estimate-batch-cancellation.ts";

const observation = (id, context, measuredTokens) => ({
  id,
  context,
  measuredTokens,
  source: `synthetic:${id}`,
});

test("shows opposing item errors cancelling in a fully measured load", () => {
  const [result] = compareEstimateBatchCancellation([
    {
      id: "offset",
      observations: [
        observation("under", "abcdefghijkl", 5), // estimate 3, error -2
        observation("over", "abcdefghijkl", 1), // estimate 3, error +2
      ],
    },
  ]);

  assert.equal(result.coverage, 1);
  assert.deepEqual(result.fullLoad, {
    signedTotalError: 0,
    totalErrorMagnitude: 0,
    sumAbsoluteItemErrors: 4,
  });
  assert.deepEqual(result.measuredOnly, result.fullLoad);
});

test("reports one-sided errors without cancellation", () => {
  const [result] = compareEstimateBatchCancellation([
    {
      id: "one-sided",
      observations: [
        observation("a", "abcdefghijkl", 1),
        observation("b", "abcdefgh", 0),
      ],
    },
  ]);

  assert.deepEqual(result.fullLoad, {
    signedTotalError: 4,
    totalErrorMagnitude: 4,
    sumAbsoluteItemErrors: 4,
  });
});

test("partial evidence reports coverage and measured-only figures, not a full load error", () => {
  const [result] = compareEstimateBatchCancellation([
    {
      id: "partial",
      observations: [
        observation("measured", "abcdefghijkl", 5),
        observation("missing-null", "abcd", null),
        { id: "missing-omitted", context: "abcdefgh", source: "synthetic" },
        observation("measured-zero", "abcd", 0),
      ],
    },
  ]);

  assert.equal(result.measuredItems, 2);
  assert.equal(result.unknownItems, 2);
  assert.equal(result.coverage, 0.5);
  assert.equal(result.fullLoad, null);
  assert.deepEqual(result.measuredOnly, {
    signedTotalError: -1,
    totalErrorMagnitude: 1,
    sumAbsoluteItemErrors: 3,
  });
});

test("uses each item's rounded estimate and includes measured zero", () => {
  const [result] = compareEstimateBatchCancellation([
    {
      id: "per-item",
      observations: [
        observation("three-characters", "abc", 0),
        observation("three-more", "def", 0),
      ],
    },
  ]);

  assert.equal(result.measuredItems, 2);
  assert.deepEqual(result.fullLoad, {
    signedTotalError: 2,
    totalErrorMagnitude: 2,
    sumAbsoluteItemErrors: 2,
  });
});

test("handles empty groups and an empty batch list", () => {
  assert.deepEqual(compareEstimateBatchCancellation([]), []);
  assert.deepEqual(
    compareEstimateBatchCancellation([{ id: "empty", observations: [] }]),
    [
      {
        id: "empty",
        totalItems: 0,
        measuredItems: 0,
        unknownItems: 0,
        coverage: null,
        fullLoad: {
          signedTotalError: 0,
          totalErrorMagnitude: 0,
          sumAbsoluteItemErrors: 0,
        },
        measuredOnly: {
          signedTotalError: 0,
          totalErrorMagnitude: 0,
          sumAbsoluteItemErrors: 0,
        },
      },
    ],
  );
});

test("returns independent comparisons for each supplied group", () => {
  const result = compareEstimateBatchCancellation([
    { id: "first", observations: [observation("a", "abcd", 0)] },
    { id: "second", observations: [observation("b", "abcd", 1)] },
  ]);

  assert.equal(result[0].fullLoad.signedTotalError, 1);
  assert.equal(result[1].fullLoad.signedTotalError, 0);
});
