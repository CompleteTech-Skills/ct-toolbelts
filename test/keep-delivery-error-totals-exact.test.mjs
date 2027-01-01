import test from "node:test";
import assert from "node:assert/strict";
import { compareEstimateMeasurementGranularity } from "../packages/core/src/estimate-measurement-granularity.ts";

const MAX = Number.MAX_SAFE_INTEGER;
const MIN = Number.MIN_SAFE_INTEGER;

function delivery(
  deliveryId,
  measuredTokens,
  items,
  source = "synthetic:arith",
) {
  return { source, deliveryId, measuredTokens, items };
}

test("synthetic delivery and item absolute error totals preserve exact safe integer boundary", () => {
  const result = compareEstimateMeasurementGranularity([
    delivery("at-max-delivery", MAX, [
      { id: "empty", context: "", measuredTokens: MAX },
    ]),
    delivery("zero-error-delivery", 0, [
      { id: "zero", context: "", measuredTokens: 0 },
    ]),
  ]);

  assert.equal(result.deliverySampleCount, 2);
  assert.equal(result.deliveryTotalAbsoluteError, MAX);
  assert.equal(result.itemSampleCount, 2);
  assert.equal(result.itemTotalAbsoluteError, MAX);
  assert.equal(result.deliveries[0].signedError, -MAX);
  assert.equal(result.deliveries[0].absoluteError, MAX);
  assert.equal(result.deliveries[0].unexplainedDifference, 0);
  assert.equal(result.deliveries[1].unexplainedDifference, 0);
});

test("synthetic delivery total absolute error beyond safe integer throws RangeError in either order", () => {
  const secretText = "secret-delivery-context";
  const boundary = delivery("boundary", MAX, [
    { id: "empty", context: "", measuredTokens: null },
  ]);
  const plusOne = delivery("plus-one", 0, [
    { id: "one", context: "abcd", measuredTokens: null },
  ]);
  const plusTwo = delivery("plus-two", 0, [
    { id: "two", context: "abcdefgh", measuredTokens: null },
  ]);
  const withSecret = delivery("secret", 0, [
    { id: "s", context: secretText, measuredTokens: null },
  ]);

  const cases = [
    [boundary, plusOne],
    [plusOne, boundary],
    [boundary, plusTwo],
    [plusTwo, boundary],
    [boundary, withSecret],
    [withSecret, boundary],
  ];

  for (const observations of cases) {
    assert.throws(
      () => compareEstimateMeasurementGranularity(observations),
      (error) => {
        assert.ok(error instanceof RangeError);
        assert.match(error.message, /safe integer precision/i);
        assert.equal(error.message.includes(secretText), false);
        return true;
      },
    );
  }
});

test("synthetic item total absolute error beyond safe integer throws RangeError in either order", () => {
  const secretText = "secret-item-context";
  const cases = [
    [
      delivery("same-delivery-1", null, [
        { id: "max", context: "", measuredTokens: MAX },
        { id: "plus-one", context: "abcd", measuredTokens: 0 },
      ]),
    ],
    [
      delivery("same-delivery-2", null, [
        { id: "plus-one", context: "abcd", measuredTokens: 0 },
        { id: "max", context: "", measuredTokens: MAX },
      ]),
    ],
    [
      delivery("same-delivery-3", null, [
        { id: "max", context: "", measuredTokens: MAX },
        { id: "plus-two", context: "abcdefgh", measuredTokens: 0 },
      ]),
    ],
    [
      delivery("same-delivery-4", null, [
        { id: "plus-two", context: "abcdefgh", measuredTokens: 0 },
        { id: "max", context: "", measuredTokens: MAX },
      ]),
    ],
    [
      delivery("cross-a", null, [
        { id: "max", context: "", measuredTokens: MAX },
      ]),
      delivery("cross-b", null, [
        { id: "secret", context: secretText, measuredTokens: 0 },
      ]),
    ],
    [
      delivery("cross-b", null, [
        { id: "secret", context: secretText, measuredTokens: 0 },
      ]),
      delivery("cross-a", null, [
        { id: "max", context: "", measuredTokens: MAX },
      ]),
    ],
  ];

  for (const observations of cases) {
    assert.throws(
      () => compareEstimateMeasurementGranularity(observations),
      (error) => {
        assert.ok(error instanceof RangeError);
        assert.match(error.message, /safe integer precision/i);
        assert.equal(error.message.includes(secretText), false);
        return true;
      },
    );
  }
});

test("synthetic large intermediate item sum preserves exact small residual", () => {
  const largeFirst = compareEstimateMeasurementGranularity([
    delivery("cancel-minus-three-large-first", MAX, [
      { id: "large", context: "", measuredTokens: MAX },
      { id: "a", context: "abcd", measuredTokens: 1 },
      { id: "b", context: "abcd", measuredTokens: 1 },
      { id: "c", context: "abcd", measuredTokens: 1 },
    ]),
  ]);
  const reordered = compareEstimateMeasurementGranularity([
    delivery("cancel-minus-three-reordered", MAX, [
      { id: "a", context: "abcd", measuredTokens: 1 },
      { id: "b", context: "abcd", measuredTokens: 1 },
      { id: "c", context: "abcd", measuredTokens: 1 },
      { id: "large", context: "", measuredTokens: MAX },
    ]),
  ]);
  const exactMin = compareEstimateMeasurementGranularity([
    delivery("exact-min-safe", 0, [
      { id: "large", context: "", measuredTokens: MAX },
    ]),
  ]);
  const exactMax = compareEstimateMeasurementGranularity([
    delivery("exact-max-safe", MAX, [
      { id: "zero", context: "", measuredTokens: 0 },
    ]),
  ]);

  assert.equal(largeFirst.deliveries[0].unexplainedDifference, -3);
  assert.equal(largeFirst.itemTotalAbsoluteError, MAX);
  assert.equal(reordered.deliveries[0].unexplainedDifference, -3);
  assert.equal(reordered.itemTotalAbsoluteError, MAX);
  assert.equal(exactMin.deliveries[0].unexplainedDifference, MIN);
  assert.equal(exactMax.deliveries[0].unexplainedDifference, MAX);
});

test("synthetic unexplained difference beyond safe integer throws RangeError in either order", () => {
  const cases = [
    [
      delivery("below-min-1", 0, [
        { id: "large", context: "", measuredTokens: MAX },
        { id: "one", context: "abcd", measuredTokens: 1 },
      ]),
    ],
    [
      delivery("below-min-2", 0, [
        { id: "one", context: "abcd", measuredTokens: 1 },
        { id: "large", context: "", measuredTokens: MAX },
      ]),
    ],
  ];

  for (const observations of cases) {
    assert.throws(
      () => compareEstimateMeasurementGranularity(observations),
      (error) => {
        assert.ok(error instanceof RangeError);
        assert.equal(
          error.message,
          "Unexplained difference exceeds safe integer precision",
        );
        return true;
      },
    );
  }
});

test("synthetic missing readings stay unknown beside measured zero and do not leak residuals", () => {
  const result = compareEstimateMeasurementGranularity([
    delivery("missing-item-with-large-sum", MAX, [
      { id: "zero", context: "", measuredTokens: 0 },
      { id: "large", context: "", measuredTokens: MAX },
      {
        id: "missing",
        context: "synthetic-hidden-item",
        measuredTokens: undefined,
      },
    ]),
    delivery("missing-delivery-with-zero-and-null", null, [
      { id: "zero", context: "", measuredTokens: 0 },
      {
        id: "missing-null",
        context: "synthetic-hidden-null",
        measuredTokens: null,
      },
    ]),
  ]);

  assert.equal(result.deliveries[0].unexplainedDifference, null);
  assert.equal(result.deliveries[0].items[0].measuredTokens, 0);
  assert.equal(result.deliveries[0].items[2].measuredTokens, null);
  assert.equal(result.deliveries[0].items[2].signedError, null);
  assert.equal(result.deliveries[0].items[2].absoluteError, null);

  assert.equal(result.deliveries[1].measuredTokens, null);
  assert.equal(result.deliveries[1].signedError, null);
  assert.equal(result.deliveries[1].absoluteError, null);
  assert.equal(result.deliveries[1].unexplainedDifference, null);
  assert.equal(result.deliveries[1].items[0].measuredTokens, 0);
  assert.equal(result.deliveries[1].items[1].measuredTokens, null);

  assert.equal(result.deliverySampleCount, 1);
  assert.equal(result.itemSampleCount, 3);
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes("synthetic-hidden-item"), false);
  assert.equal(serialized.includes("synthetic-hidden-null"), false);
});

test("synthetic repeated item ids use final text and reading and preserve supplementary character rounding", () => {
  const earlyText = "synthetic-early-🧪";
  const finalText = "🧪ab"; // 3 Unicode code points (4 UTF-16 code units) -> 1 token
  const secondText = "🧪abcd"; // 5 Unicode code points (6 UTF-16 code units) -> 2 tokens

  const result = compareEstimateMeasurementGranularity([
    delivery("repeated-and-unicode", 3, [
      { id: "item-1", context: earlyText, measuredTokens: MAX },
      { id: "item-1", context: finalText, measuredTokens: 1 },
      { id: "item-2", context: secondText, measuredTokens: 2 },
    ]),
  ]);

  assert.deepEqual(result.deliveries[0].items, [
    {
      id: "item-1",
      estimatedTokens: 1,
      measuredTokens: 1,
      signedError: 0,
      absoluteError: 0,
    },
    {
      id: "item-2",
      estimatedTokens: 2,
      measuredTokens: 2,
      signedError: 0,
      absoluteError: 0,
    },
  ]);
  assert.equal(result.deliveries[0].estimatedTokens, 3);
  assert.equal(result.deliveries[0].signedError, 0);
  assert.equal(result.deliveries[0].unexplainedDifference, 0);
  assert.equal(result.itemSampleCount, 2);
  assert.equal(result.itemTotalAbsoluteError, 0);

  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(earlyText), false);
  assert.equal(serialized.includes(finalText), false);
  assert.equal(serialized.includes(secondText), false);
  assert.equal(serialized.includes("🧪"), false);
});
