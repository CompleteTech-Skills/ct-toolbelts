import test from "node:test";
import assert from "node:assert/strict";
import { pairEstimateMeasurements } from "../packages/core/src/estimate-measurement-pairing.ts";
import { reportEstimateErrorByRoundingRemainder } from "../packages/core/src/estimate-error-by-rounding-remainder.ts";

function entry(observationId, context) {
  return {
    source: "synthetic",
    id: observationId,
    revision: "r1",
    observationId,
    context,
  };
}

function measured(delivery, measuredTokens) {
  return {
    source: delivery.source,
    id: delivery.id,
    revision: delivery.revision,
    observationId: delivery.observationId,
    measuredTokens,
  };
}

test("groups paired errors by all four Unicode code point remainders", () => {
  const deliveries = [
    entry("multiple", "abcd"), // rem 0, estimate 1, measurement 2
    entry("one", "abcde"), // rem 1, estimate 2, measurement 2
    entry("two", "abcdef"), // rem 2, estimate 2, measurement 1
    entry("three", "abcdefg"), // rem 3, estimate 2, measurement 3
    entry("supplementary", "😀😀😀😀x"), // five code points, rem 1
    entry("empty", ""),
  ];
  const readings = [
    measured(deliveries[0], 2),
    measured(deliveries[1], 2),
    measured(deliveries[2], 1),
    measured(deliveries[3], 3),
    measured(deliveries[4], 0),
    measured(deliveries[5], 0),
  ];
  const report = reportEstimateErrorByRoundingRemainder(
    deliveries,
    pairEstimateMeasurements(deliveries, readings),
  );

  assert.deepEqual(report.groups, [
    {
      remainder: 0,
      observationCount: 2,
      sampleCount: 2,
      missingMeasurementCount: 0,
      unmatchedDeliveryCount: 0,
      conflictingDeliveryCount: 0,
      totalSignedError: -1,
      totalAbsoluteError: 1,
      totalRoundingContribution: 0,
      totalUnderlyingRatioError: -1,
    },
    {
      remainder: 1,
      observationCount: 2,
      sampleCount: 2,
      missingMeasurementCount: 0,
      unmatchedDeliveryCount: 0,
      conflictingDeliveryCount: 0,
      totalSignedError: 2,
      totalAbsoluteError: 2,
      totalRoundingContribution: 1.5,
      totalUnderlyingRatioError: 0.5,
    },
    {
      remainder: 2,
      observationCount: 1,
      sampleCount: 1,
      missingMeasurementCount: 0,
      unmatchedDeliveryCount: 0,
      conflictingDeliveryCount: 0,
      totalSignedError: 1,
      totalAbsoluteError: 1,
      totalRoundingContribution: 0.5,
      totalUnderlyingRatioError: 0.5,
    },
    {
      remainder: 3,
      observationCount: 1,
      sampleCount: 1,
      missingMeasurementCount: 0,
      unmatchedDeliveryCount: 0,
      conflictingDeliveryCount: 0,
      totalSignedError: -1,
      totalAbsoluteError: 1,
      totalRoundingContribution: 0.25,
      totalUnderlyingRatioError: -1.25,
    },
  ]);
  assert.equal(report.pairedSampleCount, 6);
  assert.equal(report.totalSignedError, 1);
  assert.equal(report.totalAbsoluteError, 5);
  assert.equal(report.totalRoundingContribution, 2.25);
  assert.equal(report.totalUnderlyingRatioError, -1.25);
  assert.equal(JSON.stringify(report).includes("😀😀😀😀x"), false);
});

test("counts missing, unmatched, and conflicting observations apart from paired totals", () => {
  const deliveries = [
    entry("missing", "a"),
    entry("unmatched", "ab"),
    entry("conflict", "abc"),
    entry("paired-a", "abcd"),
    entry("paired-b", "abcd"),
  ];
  const readings = [
    measured(deliveries[0], null),
    measured(deliveries[2], 1),
    measured(deliveries[2], 2),
    measured(deliveries[3], 0),
    measured(deliveries[4], 2),
    {
      source: "synthetic",
      id: "measurement-only-conflict",
      revision: "r1",
      observationId: "measurement-only-conflict",
      measuredTokens: 1,
    },
    {
      source: "synthetic",
      id: "measurement-only-conflict",
      revision: "r1",
      observationId: "measurement-only-conflict",
      measuredTokens: 2,
    },
  ];
  const pairing = pairEstimateMeasurements(deliveries, readings);
  const report = reportEstimateErrorByRoundingRemainder(deliveries, pairing);

  assert.deepEqual(report, {
    groups: [
      {
        remainder: 0,
        observationCount: 2,
        sampleCount: 2,
        missingMeasurementCount: 0,
        unmatchedDeliveryCount: 0,
        conflictingDeliveryCount: 0,
        totalSignedError: 0,
        totalAbsoluteError: 2,
        totalRoundingContribution: 0,
        totalUnderlyingRatioError: 0,
      },
      {
        remainder: 1,
        observationCount: 1,
        sampleCount: 0,
        missingMeasurementCount: 1,
        unmatchedDeliveryCount: 0,
        conflictingDeliveryCount: 0,
        totalSignedError: 0,
        totalAbsoluteError: 0,
        totalRoundingContribution: 0,
        totalUnderlyingRatioError: 0,
      },
      {
        remainder: 2,
        observationCount: 1,
        sampleCount: 0,
        missingMeasurementCount: 0,
        unmatchedDeliveryCount: 1,
        conflictingDeliveryCount: 0,
        totalSignedError: 0,
        totalAbsoluteError: 0,
        totalRoundingContribution: 0,
        totalUnderlyingRatioError: 0,
      },
      {
        remainder: 3,
        observationCount: 1,
        sampleCount: 0,
        missingMeasurementCount: 0,
        unmatchedDeliveryCount: 0,
        conflictingDeliveryCount: 1,
        totalSignedError: 0,
        totalAbsoluteError: 0,
        totalRoundingContribution: 0,
        totalUnderlyingRatioError: 0,
      },
    ],
    deliveryCount: 5,
    pairedSampleCount: 2,
    missingMeasurementCount: 1,
    unmatchedDeliveryCount: 1,
    conflictingDeliveryCount: 1,
    unmatchedMeasurementCount: 0,
    conflictingMeasurementOnlyKeyCount: 1,
    totalSignedError: 0,
    totalAbsoluteError: 2,
    totalRoundingContribution: 0,
    totalUnderlyingRatioError: 0,
  });
});

test("rejects a pairing summary that is not aligned with the delivered observations", () => {
  const deliveries = [entry("first", "abc")];
  const summary = pairEstimateMeasurements(deliveries, []);
  assert.throws(
    () =>
      reportEstimateErrorByRoundingRemainder(
        [entry("different", "abc")],
        summary,
      ),
    /Pairing summary delivery keys must match in order/,
  );
});
