import test from "node:test";
import assert from "node:assert/strict";
import { compareEstimateMeasurementGranularity } from "../packages/core/src/estimate-measurement-granularity.ts";

test("synthetic expanded skill and partial tool readings stay at separate levels", () => {
  const largeCurrentSkill = "synthetic expanded skill text ".repeat(4); // 120 code points -> 30
  const currentToolDefinition = "synthetic tool definition"; // 25 code points -> 7
  const summary = compareEstimateMeasurementGranularity([
    {
      source: "synthetic:adapter-a",
      deliveryId: "delivery-1",
      measuredTokens: 39,
      items: [
        { id: "skill", context: largeCurrentSkill, measuredTokens: 34 },
        { id: "tool-a", context: "synthetic short tool", measuredTokens: 5 },
        { id: "tool-b", context: currentToolDefinition },
      ],
    },
  ]);

  assert.deepEqual(summary.deliveries[0], {
    source: "synthetic:adapter-a",
    deliveryId: "delivery-1",
    estimatedTokens: 42,
    measuredTokens: 39,
    signedError: 3,
    absoluteError: 3,
    items: [
      {
        id: "skill",
        estimatedTokens: 30,
        measuredTokens: 34,
        signedError: -4,
        absoluteError: 4,
      },
      {
        id: "tool-a",
        estimatedTokens: 5,
        measuredTokens: 5,
        signedError: 0,
        absoluteError: 0,
      },
      {
        id: "tool-b",
        estimatedTokens: 7,
        measuredTokens: null,
        signedError: null,
        absoluteError: null,
      },
    ],
    unexplainedDifference: null,
  });
  assert.equal(summary.deliverySampleCount, 1);
  assert.equal(summary.deliveryTotalAbsoluteError, 3);
  assert.equal(summary.itemSampleCount, 2);
  assert.equal(summary.itemTotalAbsoluteError, 4);
  assert.equal(JSON.stringify(summary).includes(largeCurrentSkill), false);
  assert.equal(JSON.stringify(summary).includes(currentToolDefinition), false);
});

test("synthetic zero readings differ from absent readings and complete totals expose a residual", () => {
  const summary = compareEstimateMeasurementGranularity([
    {
      source: "synthetic:adapter",
      deliveryId: "all-readings",
      measuredTokens: 8,
      items: [
        { id: "zero", context: "", measuredTokens: 0 },
        { id: "one", context: "abcd", measuredTokens: 3 },
      ],
    },
    {
      source: "synthetic:adapter",
      deliveryId: "missing-aggregate",
      items: [{ id: "absent", context: "abcd" }],
    },
  ]);

  assert.equal(summary.deliveries[0].unexplainedDifference, 5);
  assert.equal(summary.deliveries[0].items[0].measuredTokens, 0);
  assert.equal(summary.deliveries[1].measuredTokens, null);
  assert.equal(summary.deliveries[1].signedError, null);
  assert.equal(summary.deliveries[1].items[0].measuredTokens, null);
  assert.equal(summary.deliveries[1].unexplainedDifference, null);
});

test("synthetic repeated delivery IDs from different sources remain independent", () => {
  const summary = compareEstimateMeasurementGranularity([
    {
      source: "synthetic:source-a",
      deliveryId: "shared",
      measuredTokens: 1,
      items: [{ id: "same-item", context: "abcd", measuredTokens: 1 }],
    },
    {
      source: "synthetic:source-b",
      deliveryId: "shared",
      measuredTokens: 4,
      items: [{ id: "same-item", context: "abcdefgh", measuredTokens: 2 }],
    },
  ]);

  assert.deepEqual(
    summary.deliveries.map(({ source, signedError }) => [source, signedError]),
    [
      ["synthetic:source-a", 0],
      ["synthetic:source-b", -2],
    ],
  );
});

test("synthetic repeated item IDs use the last context and reading once", () => {
  const summary = compareEstimateMeasurementGranularity([
    {
      source: "synthetic:expanded-item",
      deliveryId: "expansion",
      measuredTokens: 10,
      items: [
        { id: "skill", context: "abcd", measuredTokens: 1 },
        {
          id: "skill",
          context: "a".repeat(42),
          measuredTokens: 10,
        },
      ],
    },
  ]);

  assert.deepEqual(summary.deliveries[0].items, [
    {
      id: "skill",
      estimatedTokens: 11,
      measuredTokens: 10,
      signedError: 1,
      absoluteError: 1,
    },
  ]);
  assert.equal(summary.deliveries[0].estimatedTokens, 11);
  assert.equal(summary.deliveries[0].signedError, 1);
  assert.equal(summary.deliveries[0].unexplainedDifference, 0);
  assert.equal(summary.itemSampleCount, 1);
});

test("synthetic conflicting aggregate and complete item totals do not allocate residuals", () => {
  const summary = compareEstimateMeasurementGranularity([
    {
      source: "synthetic:conflicting-total",
      deliveryId: "conflict",
      measuredTokens: 12,
      items: [
        { id: "measured", context: "abcd", measuredTokens: 2 },
        { id: "unmeasured", context: "abcdefgh", measuredTokens: undefined },
      ],
    },
  ]);

  assert.equal(summary.deliveries[0].unexplainedDifference, null);
  assert.equal(summary.deliveries[0].items[1].measuredTokens, null);
  assert.equal(summary.deliveries[0].items[1].signedError, null);
  assert.equal(summary.itemSampleCount, 1);
});

test("synthetic invalid counts and duplicate source delivery IDs are rejected", () => {
  const delivery = {
    source: "synthetic:validation",
    deliveryId: "same",
    measuredTokens: 0,
    items: [{ id: "item", context: "abcd", measuredTokens: 0 }],
  };
  assert.throws(
    () =>
      compareEstimateMeasurementGranularity([
        { ...delivery, measuredTokens: -1 },
      ]),
    RangeError,
  );
  assert.throws(
    () => compareEstimateMeasurementGranularity([delivery, delivery]),
    TypeError,
  );
});
