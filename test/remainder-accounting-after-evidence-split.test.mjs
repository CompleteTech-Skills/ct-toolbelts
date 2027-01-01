import test from "node:test";
import assert from "node:assert/strict";
import { pairEstimateMeasurements } from "../packages/core/src/estimate-measurement-pairing.ts";
import { reportEstimateErrorByRoundingRemainder } from "../packages/core/src/estimate-error-by-rounding-remainder.ts";

// Synthetic arithmetic fixtures only. These values verify accounting identities
// and source/revision isolation; they do not calibrate or claim empirical accuracy.

const SOURCE_ALPHA = "synthetic-alpha";
const SOURCE_BETA = "synthetic-beta";

function codePointLength(value) {
  let count = 0;
  for (const _codePoint of value) count += 1;
  return count;
}

function makeDelivery(source, id, revision, observationId, context) {
  return { source, id, revision, observationId, context };
}

function makeReading(delivery, measuredTokens) {
  return {
    source: delivery.source,
    id: delivery.id,
    revision: delivery.revision,
    observationId: delivery.observationId,
    measuredTokens,
  };
}

function makeKey(source, id, revision, observationId, measuredTokens) {
  return { source, id, revision, observationId, measuredTokens };
}

function buildExpectedArithmetic(deliveries, pairing) {
  const statusByKey = new Map(
    pairing.items.map((item) => [
      JSON.stringify([item.source, item.id, item.revision, item.observationId]),
      item,
    ]),
  );

  const emptyBucket = () => ({
    observationCount: 0,
    sampleCount: 0,
    missingMeasurementCount: 0,
    unmatchedDeliveryCount: 0,
    conflictingDeliveryCount: 0,
    totalSignedError: 0,
    totalAbsoluteError: 0,
    totalRoundingContribution: 0,
    totalUnderlyingRatioError: 0,
  });

  const globalBuckets = [0, 1, 2, 3].map((remainder) => ({
    remainder,
    ...emptyBucket(),
  }));
  const bySource = new Map();

  for (const delivery of deliveries) {
    const keyId = JSON.stringify([
      delivery.source,
      delivery.id,
      delivery.revision,
      delivery.observationId,
    ]);
    const item = statusByKey.get(keyId);
    assert.ok(item, `Missing pairing item for ${keyId}`);

    const cp = codePointLength(delivery.context);
    const remainder = cp % 4;
    const exactRatio = cp / 4;
    const estimated = Math.ceil(exactRatio);

    let sourceState = bySource.get(delivery.source);
    if (!sourceState) {
      sourceState = {
        source: delivery.source,
        buckets: [0, 1, 2, 3].map((r) => ({
          remainder: r,
          ...emptyBucket(),
          observations: [],
        })),
      };
      bySource.set(delivery.source, sourceState);
    }

    const gBucket = globalBuckets[remainder];
    const sBucket = sourceState.buckets[remainder];
    gBucket.observationCount += 1;
    sBucket.observationCount += 1;
    sBucket.observations.push({
      id: delivery.id,
      revision: delivery.revision,
      observationId: delivery.observationId,
      status: item.status,
    });

    if (item.status === "paired") {
      const signed = estimated - item.measuredTokens;
      const absolute = Math.abs(signed);
      const rounding = estimated - exactRatio;
      const underlying = exactRatio - item.measuredTokens;
      for (const target of [gBucket, sBucket]) {
        target.sampleCount += 1;
        target.totalSignedError += signed;
        target.totalAbsoluteError += absolute;
        target.totalRoundingContribution += rounding;
        target.totalUnderlyingRatioError += underlying;
      }
    } else if (item.status === "missing-measurement") {
      gBucket.missingMeasurementCount += 1;
      sBucket.missingMeasurementCount += 1;
    } else if (item.status === "unmatched-delivery") {
      gBucket.unmatchedDeliveryCount += 1;
      sBucket.unmatchedDeliveryCount += 1;
    } else {
      gBucket.conflictingDeliveryCount += 1;
      sBucket.conflictingDeliveryCount += 1;
    }
  }

  return { globalBuckets, bySource };
}

function assertIndependentReconciliation(report, deliveries, pairing) {
  const { globalBuckets, bySource } = buildExpectedArithmetic(
    deliveries,
    pairing,
  );

  assert.deepEqual(report.groups, globalBuckets);
  assert.equal(report.deliveryCount, deliveries.length);

  const sortedSources = [...bySource.keys()].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  assert.deepEqual(
    report.sources.map((s) => s.source),
    sortedSources,
  );

  for (const actualSource of report.sources) {
    const expectedSource = bySource.get(actualSource.source);
    assert.deepEqual(actualSource.groups, expectedSource.buckets);

    const sum = (field) =>
      actualSource.groups.reduce((acc, g) => acc + g[field], 0);
    assert.equal(actualSource.pairedSampleCount, sum("sampleCount"));
    assert.equal(
      actualSource.missingMeasurementCount,
      sum("missingMeasurementCount"),
    );
    assert.equal(
      actualSource.unmatchedDeliveryCount,
      sum("unmatchedDeliveryCount"),
    );
    assert.equal(
      actualSource.conflictingDeliveryCount,
      sum("conflictingDeliveryCount"),
    );
    assert.equal(actualSource.totalSignedError, sum("totalSignedError"));
    assert.equal(actualSource.totalAbsoluteError, sum("totalAbsoluteError"));
    assert.equal(
      actualSource.totalRoundingContribution,
      sum("totalRoundingContribution"),
    );
    assert.equal(
      actualSource.totalUnderlyingRatioError,
      sum("totalUnderlyingRatioError"),
    );
    assert.equal(
      actualSource.totalSignedError,
      actualSource.totalRoundingContribution +
        actualSource.totalUnderlyingRatioError,
    );
  }

  const sumSources = (field) =>
    report.sources.reduce((acc, s) => acc + s[field], 0);
  assert.equal(report.pairedSampleCount, sumSources("pairedSampleCount"));
  assert.equal(
    report.missingMeasurementCount,
    sumSources("missingMeasurementCount"),
  );
  assert.equal(
    report.unmatchedDeliveryCount,
    sumSources("unmatchedDeliveryCount"),
  );
  assert.equal(
    report.conflictingDeliveryCount,
    sumSources("conflictingDeliveryCount"),
  );
  assert.equal(report.totalSignedError, sumSources("totalSignedError"));
  assert.equal(report.totalAbsoluteError, sumSources("totalAbsoluteError"));
  assert.equal(
    report.totalRoundingContribution,
    sumSources("totalRoundingContribution"),
  );
  assert.equal(
    report.totalUnderlyingRatioError,
    sumSources("totalUnderlyingRatioError"),
  );
  assert.equal(
    report.totalSignedError,
    report.totalRoundingContribution + report.totalUnderlyingRatioError,
  );
  assert.equal(
    report.deliveryCount,
    report.pairedSampleCount +
      report.missingMeasurementCount +
      report.unmatchedDeliveryCount +
      report.conflictingDeliveryCount,
  );

  // Delivered context text must never appear in the report.
  const serialized = JSON.stringify(report);
  for (const delivery of deliveries) {
    if (delivery.context.length > 0) {
      assert.equal(serialized.includes(delivery.context), false);
    }
  }
}

test("reconciles equal estimates across remainders through evidence split and correction", () => {
  // All four non-empty texts estimate to 2 tokens under ceil(codePoints / 4),
  // while occupying different remainder buckets and using supplementary characters.
  const rem0Text = "😀😀😀😀abcd"; // 8 code points (12 UTF-16 units) -> rem 0, est 2
  const rem1Text = "😀😀abc"; // 5 code points (7 UTF-16 units) -> rem 1, est 2
  const rem2Text = "😀😀😀abc"; // 6 code points (9 UTF-16 units) -> rem 2, est 2
  const rem3Text = "😀😀😀abcd"; // 7 code points (10 UTF-16 units) -> rem 3, est 2
  const emptyText = ""; // 0 code points -> rem 0, est 0

  assert.equal(codePointLength(rem0Text), 8);
  assert.equal(codePointLength(rem1Text), 5);
  assert.equal(codePointLength(rem2Text), 6);
  assert.equal(codePointLength(rem3Text), 7);
  assert.equal(codePointLength(emptyText), 0);
  for (const text of [rem0Text, rem1Text, rem2Text, rem3Text]) {
    assert.equal(Math.ceil(codePointLength(text) / 4), 2);
  }

  // Interleave beta before alpha and reuse identical observationId/id/revision
  // across both sources.
  const betaRem0 = makeDelivery(
    SOURCE_BETA,
    "shared-item",
    "r1",
    "obs-rem0",
    rem0Text,
  );
  const alphaRem0 = makeDelivery(
    SOURCE_ALPHA,
    "shared-item",
    "r1",
    "obs-rem0",
    rem0Text,
  );
  const alphaRem1 = makeDelivery(
    SOURCE_ALPHA,
    "shared-item",
    "r1",
    "obs-rem1",
    rem1Text,
  );
  const betaRem1 = makeDelivery(
    SOURCE_BETA,
    "shared-item",
    "r1",
    "obs-rem1",
    rem1Text,
  );
  const alphaRem2 = makeDelivery(
    SOURCE_ALPHA,
    "shared-item",
    "r2",
    "obs-rem2",
    rem2Text,
  );
  const betaRem3 = makeDelivery(
    SOURCE_BETA,
    "shared-item",
    "r2",
    "obs-rem3",
    rem3Text,
  );
  const alphaEmpty = makeDelivery(
    SOURCE_ALPHA,
    "shared-item",
    "r2",
    "obs-empty",
    emptyText,
  );
  const betaEmpty = makeDelivery(
    SOURCE_BETA,
    "shared-item",
    "r2",
    "obs-empty",
    emptyText,
  );

  const deliveries = [
    betaRem0,
    alphaRem0,
    alphaRem1,
    betaRem1,
    alphaRem2,
    betaRem3,
    alphaEmpty,
    betaEmpty,
  ];

  // Stage 1: Baseline — all paired, opposite signed errors cancel globally
  // and inside remainder buckets 0 and 1, while absolute error remains non-zero.
  const baselineReadings = [
    makeReading(alphaRem0, 1), // signed +1, abs 1
    makeReading(betaRem0, 3), // signed -1, abs 1
    makeReading(alphaRem1, 3), // signed -1, abs 1
    makeReading(betaRem1, 1), // signed +1, abs 1
    makeReading(alphaRem2, 2), // signed  0, abs 0
    makeReading(betaRem3, 2), // signed  0, abs 0
    makeReading(alphaEmpty, 0), // signed  0, abs 0
    makeReading(betaEmpty, 0), // signed  0, abs 0
  ];
  const baselinePairing = pairEstimateMeasurements(
    deliveries,
    baselineReadings,
  );
  const baselineReport = reportEstimateErrorByRoundingRemainder(
    deliveries,
    baselinePairing,
  );

  assertIndependentReconciliation(baselineReport, deliveries, baselinePairing);
  assert.equal(baselineReport.pairedSampleCount, 8);
  assert.equal(baselineReport.totalSignedError, 0);
  assert.equal(baselineReport.totalAbsoluteError, 4);
  assert.equal(baselineReport.totalRoundingContribution, 2.25);
  assert.equal(baselineReport.totalUnderlyingRatioError, -2.25);
  assert.equal(baselineReport.groups[0].totalSignedError, 0);
  assert.equal(baselineReport.groups[0].totalAbsoluteError, 2);
  assert.equal(baselineReport.groups[1].totalSignedError, 0);
  assert.equal(baselineReport.groups[1].totalAbsoluteError, 2);
  assert.equal(baselineReport.conflictingMeasurementOnlyKeyCount, 0);
  assert.equal(baselineReport.unmatchedMeasurementCount, 0);

  // Stage 2: Evidence split — conflicting measurement only for alpha's obs-rem1,
  // remove beta's obs-rem0 reading, and add a measurement-only conflict plus an
  // unmatched measurement.
  const splitReadings = [
    makeReading(alphaRem0, 1), // paired
    // betaRem0 intentionally removed -> unmatched-delivery
    makeReading(alphaRem1, 3), // conflict (with reading below)
    makeReading(alphaRem1, 4), // conflict
    makeReading(betaRem1, 1), // still paired despite alphaRem1 conflict
    makeReading(alphaRem2, 2), // paired
    makeReading(betaRem3, 2), // paired
    makeReading(alphaEmpty, 0), // paired (zero distinct from missing)
    makeReading(betaEmpty, 0), // paired
    makeKey(SOURCE_ALPHA, "orphan-item", "r3", "obs-orphan-conflict", 1),
    makeKey(SOURCE_ALPHA, "orphan-item", "r3", "obs-orphan-conflict", 5),
    makeKey(SOURCE_BETA, "orphan-item", "r3", "obs-orphan-unmatched", 7),
  ];
  const splitPairing = pairEstimateMeasurements(deliveries, splitReadings);
  const splitReport = reportEstimateErrorByRoundingRemainder(
    deliveries,
    splitPairing,
  );

  assertIndependentReconciliation(splitReport, deliveries, splitPairing);
  assert.equal(splitReport.deliveryCount, 8);
  assert.equal(splitReport.pairedSampleCount, 6);
  assert.equal(splitReport.missingMeasurementCount, 0);
  assert.equal(splitReport.unmatchedDeliveryCount, 1);
  assert.equal(splitReport.conflictingDeliveryCount, 1);
  assert.equal(splitReport.conflictingMeasurementOnlyKeyCount, 1);
  assert.equal(splitReport.unmatchedMeasurementCount, 1);

  const [alphaSplit, betaSplit] = splitReport.sources;
  assert.equal(alphaSplit.source, SOURCE_ALPHA);
  assert.equal(alphaSplit.pairedSampleCount, 3);
  assert.equal(alphaSplit.conflictingDeliveryCount, 1);
  assert.equal(alphaSplit.unmatchedDeliveryCount, 0);
  assert.equal(alphaSplit.totalSignedError, 1);
  assert.equal(alphaSplit.totalAbsoluteError, 1);
  assert.equal(alphaSplit.totalRoundingContribution, 0.5);
  assert.equal(alphaSplit.totalUnderlyingRatioError, 0.5);

  assert.equal(betaSplit.source, SOURCE_BETA);
  assert.equal(betaSplit.pairedSampleCount, 3);
  assert.equal(betaSplit.conflictingDeliveryCount, 0);
  assert.equal(betaSplit.unmatchedDeliveryCount, 1);
  assert.equal(betaSplit.totalSignedError, 1);
  assert.equal(betaSplit.totalAbsoluteError, 1);
  assert.equal(betaSplit.totalRoundingContribution, 1);
  assert.equal(betaSplit.totalUnderlyingRatioError, 0);

  // Removing betaRem0 and conflicting alphaRem1 exposes the remaining +1/+1
  // signed errors so global signed error matches absolute error at 2.
  assert.equal(splitReport.totalSignedError, 2);
  assert.equal(splitReport.totalAbsoluteError, 2);
  assert.equal(splitReport.totalRoundingContribution, 1.5);
  assert.equal(splitReport.totalUnderlyingRatioError, 0.5);

  // Verify measurement-only conflict and unmatched measurement stay outside all
  // source and global delivery buckets.
  const allBucketObservations = splitReport.sources.flatMap((source) =>
    source.groups.flatMap((group) => group.observations),
  );
  assert.equal(allBucketObservations.length, deliveries.length);
  assert.equal(
    allBucketObservations.some((obs) => obs.id === "orphan-item"),
    false,
  );
  assert.equal(
    splitReport.groups.reduce((sum, group) => sum + group.observationCount, 0),
    deliveries.length,
  );

  // Stage 3: Correction — resolve alphaRem1 conflict and restore betaRem0,
  // keeping the measurement-only conflict to verify it stays excluded.
  const correctedReadings = [
    ...baselineReadings,
    makeKey(SOURCE_ALPHA, "orphan-item", "r3", "obs-orphan-conflict", 1),
    makeKey(SOURCE_ALPHA, "orphan-item", "r3", "obs-orphan-conflict", 5),
  ];
  const correctedPairing = pairEstimateMeasurements(
    deliveries,
    correctedReadings,
  );
  const correctedReport = reportEstimateErrorByRoundingRemainder(
    deliveries,
    correctedPairing,
  );

  assertIndependentReconciliation(
    correctedReport,
    deliveries,
    correctedPairing,
  );
  assert.deepEqual(correctedReport.groups, baselineReport.groups);
  assert.deepEqual(correctedReport.sources, baselineReport.sources);
  assert.equal(correctedReport.totalSignedError, 0);
  assert.equal(correctedReport.totalAbsoluteError, 4);
  assert.equal(correctedReport.totalRoundingContribution, 2.25);
  assert.equal(correctedReport.totalUnderlyingRatioError, -2.25);
  assert.equal(correctedReport.conflictingDeliveryCount, 0);
  assert.equal(correctedReport.unmatchedDeliveryCount, 0);
  assert.equal(correctedReport.conflictingMeasurementOnlyKeyCount, 1);
  assert.equal(correctedReport.unmatchedMeasurementCount, 0);
});

test("keeps reused observationIds isolated across revisions within the same source", () => {
  // Same source, id, and observationId reused across r1 and r2 with different
  // remainder buckets and opposite signed errors.
  const r1 = makeDelivery(SOURCE_ALPHA, "item-a", "r1", "obs-reused", "😀abc"); // 4 cp, rem 0, est 1
  const r2 = makeDelivery(SOURCE_ALPHA, "item-a", "r2", "obs-reused", "😀abcd"); // 5 cp, rem 1, est 2
  const r2Beta = makeDelivery(
    SOURCE_BETA,
    "item-a",
    "r2",
    "obs-reused",
    "😀abcd",
  ); // 5 cp, rem 1, est 2
  const deliveries = [r1, r2, r2Beta];

  const readings = [
    makeReading(r1, 0), // signed +1, abs 1, round 0, underlying +1
    makeReading(r2, 3), // signed -1, abs 1, round 0.75, underlying -1.75
    makeReading(r2Beta, 2), // signed 0, abs 0, round 0.75, underlying -0.75
  ];
  const pairing = pairEstimateMeasurements(deliveries, readings);
  const report = reportEstimateErrorByRoundingRemainder(deliveries, pairing);

  assertIndependentReconciliation(report, deliveries, pairing);
  assert.equal(report.sources[0].source, SOURCE_ALPHA);
  assert.equal(report.sources[0].totalSignedError, 0);
  assert.equal(report.sources[0].totalAbsoluteError, 2);
  assert.equal(report.sources[0].totalRoundingContribution, 0.75);
  assert.equal(report.sources[0].totalUnderlyingRatioError, -0.75);
  assert.equal(report.totalSignedError, 0);
  assert.equal(report.totalAbsoluteError, 2);
});
