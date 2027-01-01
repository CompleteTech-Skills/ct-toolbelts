import test from "node:test";
import assert from "node:assert/strict";
import { compareEstimateMeasurementGranularity } from "../packages/core/src/estimate-measurement-granularity.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";

/**
 * Synthetic observations for delivery split/rejoin accounting tests.
 * No real tokenizer counts or accuracy claims are made.
 */
function buildSyntheticItems() {
  return [
    // Skill summaries with non-multiple-of-4 lengths and a repeated name across distinct IDs.
    {
      id: "skill:alpha:summary",
      context: "skill=shared-check summary: alpha", // 33 chars -> 9
      measuredTokens: 8,
    },
    {
      id: "skill:beta:summary",
      context: "skill=shared-check summary: beta!", // 33 chars -> 9
      measuredTokens: 10,
    },
    // Expanded instructions for the same repeated name under distinct IDs.
    {
      id: "skill:alpha:expanded",
      context: "skill=shared-check instructions: verify link targets step 1. ", // 61 chars -> 16
      measuredTokens: 14,
    },
    {
      id: "skill:beta:expanded",
      context: "skill=shared-check instructions: verify image alt text step 2", // 61 chars -> 16
      measuredTokens: 17,
    },
    // Revealed tool definitions sharing a tool name under distinct IDs.
    {
      id: "tool:srv-a:check_links",
      context: "tool=check_links schema={url:str}", // 33 chars -> 9
      measuredTokens: 9,
    },
    {
      id: "tool:srv-b:check_links",
      context: "tool=check_links schema={path:str,deep:bool}", // 44 chars -> 11
      measuredTokens: 12,
    },
  ];
}

function splitAt(items, cutPoints) {
  const batches = [];
  let start = 0;
  for (const cut of cutPoints) {
    batches.push(items.slice(start, cut));
    start = cut;
  }
  batches.push(items.slice(start));
  return batches;
}

function flattenItems(comparison) {
  return comparison.deliveries.flatMap((delivery) => delivery.items);
}

test("per-item rounding and total item error stay stable across single delivery and uneven batch splits", () => {
  const items = buildSyntheticItems();
  const singleMeasuredAggregate = 75;

  // Verify every item's estimate uses individual ceil(codePoints / 4) rounding.
  const expectedPerItemEstimates = items.map((item) =>
    estimateItemSize(item.context),
  );
  const sumOfRoundedItems = expectedPerItemEstimates.reduce((a, b) => a + b, 0);
  const totalCodePoints = items.reduce(
    (sum, item) => sum + [...item.context].length,
    0,
  );
  assert.notEqual(
    sumOfRoundedItems,
    Math.ceil(totalCodePoints / 4),
    "fixture should expose the difference between per-item and combined rounding",
  );

  const single = compareEstimateMeasurementGranularity([
    {
      source: "synthetic:split-rejoin",
      deliveryId: "all-in-one",
      measuredTokens: singleMeasuredAggregate,
      items,
    },
  ]);

  // Split 1: uneven batches [1, 2, 3] cutting between repeated item names with distinct IDs.
  // Batch 1: [skill:alpha:summary]
  // Batch 2: [skill:beta:summary, skill:alpha:expanded]
  // Batch 3: [skill:beta:expanded, tool:srv-a:check_links, tool:srv-b:check_links]
  const splitOneBatches = splitAt(items, [1, 3]);
  const splitOneAggregates = [10, 26, 39]; // sums to 75
  const splitOne = compareEstimateMeasurementGranularity(
    splitOneBatches.map((batchItems, index) => ({
      source: "synthetic:split-rejoin",
      deliveryId: `split-1-batch-${index + 1}`,
      measuredTokens: splitOneAggregates[index],
      items: batchItems,
    })),
  );

  // Split 2: different uneven batches [2, 1, 2, 1] moving boundaries across repeated names.
  // Batch 1: [skill:alpha:summary, skill:beta:summary]
  // Batch 2: [skill:alpha:expanded]
  // Batch 3: [skill:beta:expanded, tool:srv-a:check_links]
  // Batch 4: [tool:srv-b:check_links]
  const splitTwoBatches = splitAt(items, [2, 3, 5]);
  const splitTwoAggregates = [19, 15, 28, 13]; // sums to 75
  const splitTwo = compareEstimateMeasurementGranularity(
    splitTwoBatches.map((batchItems, index) => ({
      source: "synthetic:split-rejoin",
      deliveryId: `split-2-batch-${index + 1}`,
      measuredTokens: splitTwoAggregates[index],
      items: batchItems,
    })),
  );

  // Per-item results (including IDs, rounding, and errors) are unchanged across all layouts.
  assert.deepEqual(flattenItems(splitOne), flattenItems(single));
  assert.deepEqual(flattenItems(splitTwo), flattenItems(single));
  assert.deepEqual(
    flattenItems(splitOne).map((item) => item.estimatedTokens),
    expectedPerItemEstimates,
  );

  // Sum of batch estimates equals single delivery estimate.
  assert.equal(single.deliveries[0].estimatedTokens, sumOfRoundedItems);
  assert.equal(
    splitOne.deliveries.reduce((sum, d) => sum + d.estimatedTokens, 0),
    sumOfRoundedItems,
  );
  assert.equal(
    splitTwo.deliveries.reduce((sum, d) => sum + d.estimatedTokens, 0),
    sumOfRoundedItems,
  );

  // Total item sample count and absolute error remain identical.
  assert.equal(splitOne.itemSampleCount, single.itemSampleCount);
  assert.equal(splitOne.itemTotalAbsoluteError, single.itemTotalAbsoluteError);
  assert.equal(splitTwo.itemSampleCount, single.itemSampleCount);
  assert.equal(splitTwo.itemTotalAbsoluteError, single.itemTotalAbsoluteError);

  // Complete readings expose matching summed residuals and signed errors.
  assert.equal(
    splitOne.deliveries.reduce((sum, d) => sum + d.signedError, 0),
    single.deliveries[0].signedError,
  );
  assert.equal(
    splitOne.deliveries.reduce((sum, d) => sum + d.unexplainedDifference, 0),
    single.deliveries[0].unexplainedDifference,
  );
  assert.equal(
    splitTwo.deliveries.reduce((sum, d) => sum + d.unexplainedDifference, 0),
    single.deliveries[0].unexplainedDifference,
  );

  // Context text is never included in the serialized output.
  const serialized = JSON.stringify({ single, splitOne, splitTwo });
  for (const item of items) {
    assert.equal(serialized.includes(item.context), false);
  }
});

test("missing individual readings keep corresponding residual unknown even when every batch has an aggregate", () => {
  const baseItems = buildSyntheticItems();
  // Remove individual readings for one expanded skill (undefined) and one tool (null).
  const itemsWithGaps = baseItems.map((item) => {
    if (item.id === "skill:alpha:expanded") {
      const { measuredTokens: _removed, ...rest } = item;
      return rest;
    }
    if (item.id === "tool:srv-b:check_links") {
      return { ...item, measuredTokens: null };
    }
    return item;
  });

  const single = compareEstimateMeasurementGranularity([
    {
      source: "synthetic:missing-item",
      deliveryId: "all-in-one",
      measuredTokens: 74,
      items: itemsWithGaps,
    },
  ]);

  // Uneven split:
  // Batch 1: [skill:alpha:summary] (complete)
  // Batch 2: [skill:beta:summary, skill:alpha:expanded] (missing undefined reading)
  // Batch 3: [skill:beta:expanded, tool:srv-a:check_links, tool:srv-b:check_links] (missing null reading)
  const batches = splitAt(itemsWithGaps, [1, 3]);
  const batchAggregates = [10, 25, 39];
  const batched = compareEstimateMeasurementGranularity(
    batches.map((batchItems, index) => ({
      source: "synthetic:missing-item",
      deliveryId: `batch-${index + 1}`,
      measuredTokens: batchAggregates[index],
      items: batchItems,
    })),
  );

  // Every delivery has a recorded aggregate reading and error.
  assert.equal(single.deliverySampleCount, 1);
  assert.equal(batched.deliverySampleCount, 3);
  for (const delivery of batched.deliveries) {
    assert.equal(typeof delivery.measuredTokens, "number");
    assert.equal(typeof delivery.signedError, "number");
    assert.equal(typeof delivery.absoluteError, "number");
  }

  // Single delivery has missing items, so its residual is unknown.
  assert.equal(single.deliveries[0].unexplainedDifference, null);

  // Only the complete batch exposes a numeric residual; batches with missing items stay null.
  assert.equal(batched.deliveries[0].unexplainedDifference, 2); // 10 - 8
  assert.equal(batched.deliveries[1].unexplainedDifference, null);
  assert.equal(batched.deliveries[2].unexplainedDifference, null);

  // Missing items stay null and receive no allocated share of the residual.
  const flattened = flattenItems(batched);
  assert.deepEqual(flattened, flattenItems(single));
  for (const missingId of ["skill:alpha:expanded", "tool:srv-b:check_links"]) {
    const missing = flattened.find((item) => item.id === missingId);
    assert.equal(missing.measuredTokens, null);
    assert.equal(missing.signedError, null);
    assert.equal(missing.absoluteError, null);
  }

  // Item sample count and total absolute error exclude missing items and stay stable across splits.
  assert.equal(single.itemSampleCount, 4);
  assert.equal(batched.itemSampleCount, 4);
  assert.equal(batched.itemTotalAbsoluteError, single.itemTotalAbsoluteError);
});

test("complete individual counts with a missing aggregate keep delivery error and residual unknown", () => {
  const items = buildSyntheticItems().map((item, index) =>
    // Use an explicit zero reading on one item to ensure zero is not treated as absent.
    index === 0 ? { ...item, measuredTokens: 0 } : item,
  );

  const single = compareEstimateMeasurementGranularity([
    {
      source: "synthetic:missing-aggregate",
      deliveryId: "all-in-one",
      items,
    },
  ]);

  // Uneven split across repeated names:
  // Batch 1: aggregate omitted (undefined)
  // Batch 2: aggregate explicitly null
  // Batch 3: aggregate present (numeric) to contrast alongside missing ones
  const batches = splitAt(items, [1, 3]);
  const batched = compareEstimateMeasurementGranularity([
    {
      source: "synthetic:missing-aggregate",
      deliveryId: "batch-undefined-aggregate",
      items: batches[0],
    },
    {
      source: "synthetic:missing-aggregate",
      deliveryId: "batch-null-aggregate",
      measuredTokens: null,
      items: batches[1],
    },
    {
      source: "synthetic:missing-aggregate",
      deliveryId: "batch-present-aggregate",
      measuredTokens: 40,
      items: batches[2],
    },
  ]);

  // Single delivery has all item readings, zero included, but no aggregate.
  assert.equal(single.deliverySampleCount, 0);
  assert.equal(single.deliveryTotalAbsoluteError, 0);
  assert.equal(single.deliveries[0].measuredTokens, null);
  assert.equal(single.deliveries[0].signedError, null);
  assert.equal(single.deliveries[0].absoluteError, null);
  assert.equal(single.deliveries[0].unexplainedDifference, null);

  // Missing-aggregate batches keep delivery error and residual null.
  for (const delivery of batched.deliveries.slice(0, 2)) {
    assert.equal(delivery.measuredTokens, null);
    assert.equal(delivery.signedError, null);
    assert.equal(delivery.absoluteError, null);
    assert.equal(delivery.unexplainedDifference, null);
  }

  // The batch with both complete items and a numeric aggregate reports its own error and residual.
  assert.equal(batched.deliverySampleCount, 1);
  assert.equal(batched.deliveries[2].measuredTokens, 40);
  assert.equal(batched.deliveries[2].unexplainedDifference, 2); // 40 - (17 + 9 + 12)

  // Every item reading (including zero) is preserved and totals stay stable across splits.
  assert.deepEqual(flattenItems(batched), flattenItems(single));
  assert.equal(flattenItems(batched)[0].measuredTokens, 0);
  assert.equal(single.itemSampleCount, items.length);
  assert.equal(batched.itemSampleCount, items.length);
  assert.equal(batched.itemTotalAbsoluteError, single.itemTotalAbsoluteError);
});
