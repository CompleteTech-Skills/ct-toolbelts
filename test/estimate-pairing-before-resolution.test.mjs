import test from "node:test";
import assert from "node:assert/strict";
import { pairEstimateMeasurements } from "../packages/core/src/estimate-measurement-pairing.ts";
import { reportEstimateMeasurementResolution } from "../packages/core/src/estimate-measurement-resolution.ts";

function codePointCount(text) {
  return [...text].length;
}

function estimate(text) {
  return Math.ceil(codePointCount(text) / 4);
}

test("synthetic readings are paired before equally sized item disagreement is resolved", () => {
  // Every fixture value below is synthetic; this is not an empirical accuracy claim.
  const deliveries = [
    {
      source: "synthetic:alpha",
      id: "shared-item",
      revision: "rev-1",
      observationId: "alpha-shared-r1",
      context: "a😀b𐐷", // 4 code points => estimate 1
    },
    {
      source: "synthetic:alpha",
      id: "alpha-peer",
      revision: "rev-1",
      observationId: "alpha-peer-r1",
      context: "wxyz", // 4 code points => estimate 1
    },
    {
      source: "synthetic:alpha",
      id: "shared-item",
      revision: "rev-2",
      observationId: "alpha-shared-r2",
      context: "12345678", // 8 code points => estimate 2
    },
    {
      source: "synthetic:alpha",
      id: "alpha-missing",
      revision: "rev-1",
      observationId: "alpha-missing-r1",
      context: "mnop", // 4 code points => estimate 1
    },
    {
      source: "synthetic:beta",
      id: "shared-item",
      revision: "rev-1",
      observationId: "beta-shared-r1",
      context: "qrst", // 4 code points => estimate 1
    },
    {
      source: "synthetic:beta",
      id: "beta-peer",
      revision: "rev-1",
      observationId: "beta-peer-r1",
      context: "uvwx", // 4 code points => estimate 1
    },
  ];
  // Readings arrive in an order independent of deliveries; the disputed pair
  // is separated by unrelated observations.
  const measurements = [
    {
      source: "synthetic:beta",
      id: "beta-peer",
      revision: "rev-1",
      observationId: "beta-peer-r1",
      measuredTokens: 5,
    },
    {
      source: "synthetic:beta",
      id: "shared-item",
      revision: "rev-1",
      observationId: "beta-shared-r1",
      measuredTokens: 2,
    },
    {
      source: "synthetic:alpha",
      id: "alpha-missing",
      revision: "rev-1",
      observationId: "alpha-missing-r1",
      measuredTokens: null,
    },
    {
      source: "synthetic:alpha",
      id: "shared-item",
      revision: "rev-2",
      observationId: "alpha-shared-r2",
      measuredTokens: 3,
    },
    {
      source: "synthetic:alpha",
      id: "alpha-peer",
      revision: "rev-1",
      observationId: "alpha-peer-r1",
      measuredTokens: 0,
    },
    {
      source: "synthetic:alpha",
      id: "shared-item",
      revision: "rev-1",
      observationId: "alpha-shared-r1",
      measuredTokens: 7,
    },
    {
      source: "synthetic:alpha",
      id: "shared-item",
      revision: "rev-1",
      observationId: "alpha-shared-r1",
      measuredTokens: 1,
    },
  ];

  for (const delivery of deliveries) {
    assert.equal(
      estimate(delivery.context),
      Math.ceil(codePointCount(delivery.context) / 4),
    );
  }

  const pairing = pairEstimateMeasurements(deliveries, measurements);
  assert.equal(pairing.deliveryCount, 6);
  assert.equal(pairing.measurementCount, 7);
  assert.equal(pairing.sampleCount, 4);
  assert.equal(pairing.unknownCount, 2);
  assert.equal(pairing.missingMeasurementCount, 1);
  assert.equal(pairing.conflictingDeliveryCount, 1);
  assert.equal(pairing.conflictCount, 1);
  assert.deepEqual(
    pairing.items.map(({ status, measuredTokens }) => [status, measuredTokens]),
    [
      ["conflict", null],
      ["paired", 0],
      ["paired", 3],
      ["missing-measurement", null],
      ["paired", 2],
      ["paired", 5],
    ],
  );
  assert.deepEqual(pairing.conflicts, [
    {
      source: "synthetic:alpha",
      id: "shared-item",
      revision: "rev-1",
      observationId: "alpha-shared-r1",
      reason: "conflicting-measurements",
      hasDelivery: true,
      deliveryCount: 1,
      measurementCount: 2,
      distinctMeasuredTokens: [1, 7],
    },
  ]);

  // Showing both disputed values as observations would create a misleading
  // alpha estimate-1 disagreement with alpha-peer's zero reading.
  const beforeExcludingConflict = reportEstimateMeasurementResolution([
    {
      id: "shared-item",
      source: "synthetic:alpha",
      context: deliveries[0].context,
      measuredTokens: 1,
    },
    {
      id: "shared-item",
      source: "synthetic:alpha",
      context: deliveries[0].context,
      measuredTokens: 7,
    },
    {
      id: "alpha-peer",
      source: "synthetic:alpha",
      context: deliveries[1].context,
      measuredTokens: 0,
    },
  ]);
  assert.equal(beforeExcludingConflict.groups[0].distinctItemsDisagree, true);

  const resolution = reportEstimateMeasurementResolution(
    deliveries.map((delivery, index) => ({
      id: delivery.id,
      source: delivery.source,
      context: delivery.context,
      measuredTokens:
        pairing.items[index].status === "paired"
          ? pairing.items[index].measuredTokens
          : null,
    })),
  );

  // Hand-worked table: (source, estimate) | items | known / unknown | range.
  // alpha, 1 | alpha-missing: unknown; alpha-peer: 0; shared-item: conflict
  // beta, 1  | beta-peer: 5; shared-item: 2
  assert.deepEqual(resolution, {
    observationCount: 6,
    knownCount: 4,
    unknownCount: 2,
    groups: [
      {
        source: "synthetic:alpha",
        estimatedTokens: 1,
        itemCount: 3,
        knownCount: 1,
        unknownCount: 2,
        measuredRange: { min: 0, max: 0 },
        measurementsDisagree: false,
        distinctItemsDisagree: false,
        items: [
          {
            id: "alpha-missing",
            knownCount: 0,
            unknownCount: 1,
            measuredRange: null,
            measurementsDisagree: false,
          },
          {
            id: "alpha-peer",
            knownCount: 1,
            unknownCount: 0,
            measuredRange: { min: 0, max: 0 },
            measurementsDisagree: false,
          },
          {
            id: "shared-item",
            knownCount: 0,
            unknownCount: 1,
            measuredRange: null,
            measurementsDisagree: false,
          },
        ],
      },
      {
        source: "synthetic:beta",
        estimatedTokens: 1,
        itemCount: 2,
        knownCount: 2,
        unknownCount: 0,
        measuredRange: { min: 2, max: 5 },
        measurementsDisagree: true,
        distinctItemsDisagree: true,
        items: [
          {
            id: "beta-peer",
            knownCount: 1,
            unknownCount: 0,
            measuredRange: { min: 5, max: 5 },
            measurementsDisagree: false,
          },
          {
            id: "shared-item",
            knownCount: 1,
            unknownCount: 0,
            measuredRange: { min: 2, max: 2 },
            measurementsDisagree: false,
          },
        ],
      },
    ],
  });
});
