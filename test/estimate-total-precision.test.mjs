import test from "node:test";
import assert from "node:assert/strict";
import { compareItemEstimates } from "../packages/core/src/item-estimate-comparison.ts";

const MAX = Number.MAX_SAFE_INTEGER;

function observation(id, context, measuredTokens) {
  return {
    id,
    context,
    measuredTokens,
    source: `synthetic:${id}`,
  };
}

test("keeps the exact safe integer boundary and calculates the ordinary mean", () => {
  const result = compareItemEstimates([
    observation("boundary", "", MAX),
    observation("unknown", "🧪", null),
  ]);

  assert.equal(result.totalAbsoluteError, MAX);
  assert.equal(result.sampleCount, 1);
  assert.equal(result.unknownCount, 1);
  assert.equal(result.meanAbsoluteError, MAX);
});

test("uses absolute errors instead of measured counts for the total", () => {
  const result = compareItemEstimates([
    observation("large-measurement", "abcd", MAX),
  ]);

  assert.equal(result.items[0].measuredTokens, MAX);
  assert.equal(result.items[0].estimatedTokens, 1);
  assert.equal(result.totalAbsoluteError, MAX - 1);
});

test("rejects totals one or two tokens above the safe range in either order", () => {
  const cases = [
    [observation("boundary", "", MAX), observation("plus-one", "abcd", 0)],
    [observation("plus-one", "abcd", 0), observation("boundary", "", MAX)],
    [observation("boundary", "", MAX), observation("plus-two", "abcdefgh", 0)],
    [observation("plus-two", "abcdefgh", 0), observation("boundary", "", MAX)],
  ];

  for (const observations of cases) {
    assert.throws(
      () => compareItemEstimates(observations),
      (error) => {
        assert.ok(error instanceof RangeError);
        assert.equal(
          error.message,
          "Aggregate absolute error exceeds safe integer precision",
        );
        assert.equal(error.message.includes("abcd"), false);
        return true;
      },
    );
  }
});

test("guards absolute errors while preserving unknown, zero, signed, and Unicode comparisons", () => {
  const result = compareItemEstimates([
    observation("unicode-under", "🧪ab", 2),
    observation("unicode-over", "🧪abcdefg", 1),
    observation("zero", "", 0),
    observation("unknown", "🧪", undefined),
  ]);

  assert.equal(result.sampleCount, 3);
  assert.equal(result.unknownCount, 1);
  assert.deepEqual(
    result.items.map(({ signedError, absoluteError }) => ({
      signedError,
      absoluteError,
    })),
    [
      { signedError: -1, absoluteError: 1 },
      { signedError: 1, absoluteError: 1 },
      { signedError: 0, absoluteError: 0 },
      { signedError: null, absoluteError: null },
    ],
  );
  assert.equal(result.totalAbsoluteError, 2);
  assert.equal(result.meanAbsoluteError, 2 / 3);
  assert.equal(JSON.stringify(result).includes("🧪"), false);
});
