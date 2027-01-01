import test from "node:test";
import assert from "node:assert/strict";
import { pairEstimateMeasurements } from "../packages/core/src/estimate-measurement-pairing.ts";
import { reportEstimateErrorByRoundingRemainder } from "../packages/core/src/estimate-error-by-rounding-remainder.ts";
import { reportEstimateLengthCalibration } from "../packages/core/src/estimate-length-calibration.ts";

// All counts, lengths, and token readings in this file are synthetic test fixtures.
// No accuracy claims are made about any model, tokenizer, or real workload.

function codePointCount(text) {
  let count = 0;
  for (const _codePoint of text) {
    count += 1;
  }
  return count;
}

function toCalibrationObservations(deliveries, pairing) {
  return deliveries.map((delivery, index) => {
    const item = pairing.items[index];
    return {
      source: delivery.source,
      id: delivery.id,
      context: delivery.context,
      measuredTokens: item.status === "paired" ? item.measuredTokens : null,
    };
  });
}

function reconcileSource(calibrationSource, remainderSource) {
  const measuredCount = calibrationSource.intervals.reduce(
    (sum, interval) => sum + interval.measuredCount,
    0,
  );
  const missingCount = calibrationSource.intervals.reduce(
    (sum, interval) => sum + interval.missingCount,
    0,
  );
  const signedTotalFromMeans = calibrationSource.intervals.reduce(
    (sum, interval) =>
      sum +
      (interval.measuredCount === 0
        ? 0
        : interval.measuredCount * interval.signedBias),
    0,
  );

  assert.equal(measuredCount, remainderSource.pairedSampleCount);
  assert.equal(
    missingCount,
    remainderSource.missingMeasurementCount +
      remainderSource.unmatchedDeliveryCount +
      remainderSource.conflictingDeliveryCount,
  );
  assert.equal(signedTotalFromMeans, remainderSource.totalSignedError);
  assert.equal(
    remainderSource.totalRoundingContribution +
      remainderSource.totalUnderlyingRatioError,
    remainderSource.totalSignedError,
  );
  return { measuredCount, missingCount, signedTotalFromMeans };
}

function createFixtureDataset() {
  // Four adjacent Unicode code point lengths (5, 6, 7, 8) all share rounded estimate 2
  // while occupying distinct remainder buckets (1, 2, 3, 0). Each includes supplementary
  // code points so UTF-16 length differs from Unicode code point length.
  const skillSummary5 = "s\u{1F600}m\u{10437}a"; // 5 code points (7 UTF-16 units), rem 1, est 2
  const partialTool6 = "{t\u{1F600}:\u{10437}}"; // 6 code points (8 UTF-16 units), rem 2, est 2
  const expandedSkill7 = "i\u{1F600}n\u{10437}s\u{1F680}!"; // 7 code points (10 UTF-16 units), rem 3, est 2
  const expandedSkill8 = "i\u{1F600}n\u{10437}s\u{1F680}!!"; // 8 code points (11 UTF-16 units), rem 0, est 2
  const partialTool4 = "{a\u{1F600}}"; // 4 code points (5 UTF-16 units), rem 0, est 1
  const expandedSkill9 = "e\u{1F600}x\u{10437}p\u{1F680}xyz"; // 9 code points (12 UTF-16 units), rem 1, est 3

  assert.equal(codePointCount(skillSummary5), 5);
  assert.equal(codePointCount(partialTool6), 6);
  assert.equal(codePointCount(expandedSkill7), 7);
  assert.equal(codePointCount(expandedSkill8), 8);
  assert.equal(codePointCount(partialTool4), 4);
  assert.equal(codePointCount(expandedSkill9), 9);

  // Confirm supplementary code points make UTF-16 length differ from code point count.
  assert.notEqual(skillSummary5.length, codePointCount(skillSummary5));
  assert.notEqual(partialTool6.length, codePointCount(partialTool6));
  assert.notEqual(expandedSkill7.length, codePointCount(expandedSkill7));
  assert.notEqual(expandedSkill8.length, codePointCount(expandedSkill8));

  const deliveries = [
    // Paired skill summary, length 5 -> rem 1, est 2, genuine numeric zero measurement
    {
      source: "fixture:skills",
      id: "shared-item",
      revision: "rev-summary",
      observationId: "obs-zero",
      context: skillSummary5,
    },
    // Paired expanded instructions, length 7 -> rem 3, est 2, measured 4 (signed error -2)
    {
      source: "fixture:skills",
      id: "shared-item",
      revision: "rev-expanded",
      observationId: "obs-1",
      context: expandedSkill7,
    },
    // Paired expanded instructions, length 9 -> rem 1, est 3, measured 1 (signed error +2)
    {
      source: "fixture:skills",
      id: "shared-item",
      revision: "rev-expanded",
      observationId: "obs-2",
      context: expandedSkill9,
    },
    // Missing reading on skill summary (null), excluded from paired totals
    {
      source: "fixture:skills",
      id: "shared-item",
      revision: "rev-summary",
      observationId: "obs-missing",
      context: partialTool6,
    },
    // Conflicting measurement pair on expanded skill, excluded from paired totals
    {
      source: "fixture:skills",
      id: "shared-item",
      revision: "rev-expanded",
      observationId: "obs-conflict",
      context: expandedSkill8,
    },
    // Paired partial tool definition, length 6 -> rem 2, est 2, measured 3 (signed error -1)
    {
      source: "fixture:tools",
      id: "shared-item",
      revision: "rev-partial",
      observationId: "obs-1",
      context: partialTool6,
    },
    // Paired partial tool definition, length 8 -> rem 0, est 2, measured 2 (signed error 0)
    {
      source: "fixture:tools",
      id: "shared-item",
      revision: "rev-partial",
      observationId: "obs-2",
      context: expandedSkill8,
    },
    // Paired partial tool definition, length 4 -> rem 0, est 1, measured 0 (genuine numeric zero)
    {
      source: "fixture:tools",
      id: "shared-item",
      revision: "rev-partial",
      observationId: "obs-zero",
      context: partialTool4,
    },
    // Unmatched delivery on partial tool definition, excluded from paired totals
    {
      source: "fixture:tools",
      id: "shared-item",
      revision: "rev-partial",
      observationId: "obs-unmatched",
      context: expandedSkill7,
    },
  ];

  const measurements = [
    {
      source: "fixture:skills",
      id: "shared-item",
      revision: "rev-summary",
      observationId: "obs-zero",
      measuredTokens: 0,
    },
    {
      source: "fixture:skills",
      id: "shared-item",
      revision: "rev-expanded",
      observationId: "obs-1",
      measuredTokens: 4,
    },
    {
      source: "fixture:skills",
      id: "shared-item",
      revision: "rev-expanded",
      observationId: "obs-2",
      measuredTokens: 1,
    },
    {
      source: "fixture:skills",
      id: "shared-item",
      revision: "rev-summary",
      observationId: "obs-missing",
      measuredTokens: null,
    },
    {
      source: "fixture:skills",
      id: "shared-item",
      revision: "rev-expanded",
      observationId: "obs-conflict",
      measuredTokens: 1,
    },
    {
      source: "fixture:skills",
      id: "shared-item",
      revision: "rev-expanded",
      observationId: "obs-conflict",
      measuredTokens: 5,
    },
    {
      source: "fixture:tools",
      id: "shared-item",
      revision: "rev-partial",
      observationId: "obs-1",
      measuredTokens: 3,
    },
    {
      source: "fixture:tools",
      id: "shared-item",
      revision: "rev-partial",
      observationId: "obs-2",
      measuredTokens: 2,
    },
    {
      source: "fixture:tools",
      id: "shared-item",
      revision: "rev-partial",
      observationId: "obs-zero",
      measuredTokens: 0,
    },
  ];

  return {
    texts: {
      skillSummary5,
      partialTool6,
      expandedSkill7,
      expandedSkill8,
      partialTool4,
      expandedSkill9,
    },
    deliveries,
    measurements,
  };
}

test("reconciles length calibration and rounding remainder reports over the same synthetic fixtures", () => {
  const { texts, deliveries, measurements } = createFixtureDataset();
  const cutPoints = [2, 3];

  const pairing = pairEstimateMeasurements(deliveries, measurements);
  const remainderReport = reportEstimateErrorByRoundingRemainder(
    deliveries,
    pairing,
  );
  const calibrationReport = reportEstimateLengthCalibration(
    toCalibrationObservations(deliveries, pairing),
    cutPoints,
  );

  // Pairing distinguishes genuine numeric zero, missing reading, conflicting pair, and unmatched delivery.
  assert.equal(pairing.sampleCount, 6);
  assert.equal(pairing.missingMeasurementCount, 1);
  assert.equal(pairing.conflictingDeliveryCount, 1);
  assert.equal(pairing.unmatchedDeliveryCount, 1);

  assert.equal(remainderReport.pairedSampleCount, 6);
  assert.equal(remainderReport.missingMeasurementCount, 1);
  assert.equal(remainderReport.conflictingDeliveryCount, 1);
  assert.equal(remainderReport.unmatchedDeliveryCount, 1);

  // Every source in calibration aligns with the same source in remainder report.
  assert.deepEqual(
    calibrationReport.sources.map((entry) => entry.source),
    ["fixture:skills", "fixture:tools"],
  );
  assert.deepEqual(
    remainderReport.sources.map((entry) => entry.source),
    ["fixture:skills", "fixture:tools"],
  );

  let overallMeasured = 0;
  let overallMissing = 0;
  let overallSignedTotal = 0;
  for (let i = 0; i < calibrationReport.sources.length; i += 1) {
    const summary = reconcileSource(
      calibrationReport.sources[i],
      remainderReport.sources[i],
    );
    overallMeasured += summary.measuredCount;
    overallMissing += summary.missingCount;
    overallSignedTotal += summary.signedTotalFromMeans;
  }

  // Overall reconciliation across all eligible fixture rows.
  assert.equal(overallMeasured, remainderReport.pairedSampleCount);
  assert.equal(
    overallMissing,
    remainderReport.missingMeasurementCount +
      remainderReport.unmatchedDeliveryCount +
      remainderReport.conflictingDeliveryCount,
  );
  assert.equal(overallSignedTotal, remainderReport.totalSignedError);
  assert.equal(overallSignedTotal, 2); // skills: (+2 - 2 + 2) = +2, tools: (-1 + 0 + 1) = 0
  assert.equal(
    remainderReport.totalRoundingContribution +
      remainderReport.totalUnderlyingRatioError,
    remainderReport.totalSignedError,
  );

  // Fixture text must never appear in pairing, remainder, or calibration reports.
  const serialized = JSON.stringify({
    pairing,
    remainderReport,
    calibrationReport,
  });
  for (const text of Object.values(texts)) {
    assert.equal(serialized.includes(text), false);
  }
});

test("corrected delivery moving between length buckets with same rounded estimate stays reconciled", () => {
  const { texts, deliveries, measurements } = createFixtureDataset();
  const cutPoints = [2, 3];

  const beforePairing = pairEstimateMeasurements(deliveries, measurements);
  const beforeRemainder = reportEstimateErrorByRoundingRemainder(
    deliveries,
    beforePairing,
  );
  const beforeCalibration = reportEstimateLengthCalibration(
    toCalibrationObservations(deliveries, beforePairing),
    cutPoints,
  );

  // Correct two paired deliveries without changing their rounded estimate (2):
  // 1) fixture:skills obs-zero moves from length 5 (rem 1) -> length 8 (rem 0)
  // 2) fixture:tools obs-1 moves from length 6 (rem 2) -> length 7 (rem 3)
  const correctedDeliveries = deliveries.map((delivery) => {
    if (
      delivery.source === "fixture:skills" &&
      delivery.revision === "rev-summary" &&
      delivery.observationId === "obs-zero"
    ) {
      return { ...delivery, context: texts.expandedSkill8 };
    }
    if (
      delivery.source === "fixture:tools" &&
      delivery.revision === "rev-partial" &&
      delivery.observationId === "obs-1"
    ) {
      return { ...delivery, context: texts.expandedSkill7 };
    }
    return delivery;
  });

  const afterPairing = pairEstimateMeasurements(
    correctedDeliveries,
    measurements,
  );
  const afterRemainder = reportEstimateErrorByRoundingRemainder(
    correctedDeliveries,
    afterPairing,
  );
  const afterCalibration = reportEstimateLengthCalibration(
    toCalibrationObservations(correctedDeliveries, afterPairing),
    cutPoints,
  );

  // Length calibration intervals and statistics are unchanged because rounded estimates stayed identical.
  assert.deepEqual(afterCalibration, beforeCalibration);

  // Remainder bucket membership and rounding decomposition changed for the moved rows.
  assert.equal(beforeRemainder.groups[1].sampleCount, 2); // skills 5 + skills 9
  assert.equal(afterRemainder.groups[1].sampleCount, 1); // skills 9 only
  assert.equal(beforeRemainder.groups[0].sampleCount, 2); // tools 8 + tools 4
  assert.equal(afterRemainder.groups[0].sampleCount, 3); // + skills 8
  assert.equal(beforeRemainder.groups[2].sampleCount, 1); // tools 6
  assert.equal(afterRemainder.groups[2].sampleCount, 0);
  assert.equal(beforeRemainder.groups[3].sampleCount, 1); // skills 7
  assert.equal(afterRemainder.groups[3].sampleCount, 2); // + tools 7

  // Rounding contribution dropped by 0.75 (rem 1 -> rem 0) and 0.25 (rem 2 -> rem 3) = -1.0 total.
  assert.equal(
    afterRemainder.totalRoundingContribution -
      beforeRemainder.totalRoundingContribution,
    -1,
  );
  // Underlying ratio error shifted by +1.0 to keep total signed error unchanged.
  assert.equal(
    afterRemainder.totalUnderlyingRatioError -
      beforeRemainder.totalUnderlyingRatioError,
    1,
  );
  assert.equal(
    afterRemainder.totalSignedError,
    beforeRemainder.totalSignedError,
  );
  assert.equal(
    afterRemainder.totalAbsoluteError,
    beforeRemainder.totalAbsoluteError,
  );

  // Reconcile every source after correction as well.
  for (let i = 0; i < afterCalibration.sources.length; i += 1) {
    reconcileSource(afterCalibration.sources[i], afterRemainder.sources[i]);
  }
});

test("conflicting delivery pair is excluded from both reports without leaking context text", () => {
  const originalText = "p\u{1F600}a\u{10437}r"; // 5 code points, rem 1, est 2
  const conflictingText = "p\u{1F600}a\u{10437}r!"; // 6 code points, rem 2, est 2
  const zeroText = "z\u{1F600}e\u{10437}r"; // 5 code points, rem 1, est 2

  const deliveries = [
    {
      source: "fixture:conflict-delivery",
      id: "item-1",
      revision: "r1",
      observationId: "obs-dup",
      context: originalText,
    },
    {
      source: "fixture:conflict-delivery",
      id: "item-1",
      revision: "r1",
      observationId: "obs-dup",
      context: conflictingText,
    },
    {
      source: "fixture:conflict-delivery",
      id: "item-1",
      revision: "r1",
      observationId: "obs-zero",
      context: zeroText,
    },
  ];
  const measurements = [
    {
      source: "fixture:conflict-delivery",
      id: "item-1",
      revision: "r1",
      observationId: "obs-dup",
      measuredTokens: 2,
    },
    {
      source: "fixture:conflict-delivery",
      id: "item-1",
      revision: "r1",
      observationId: "obs-zero",
      measuredTokens: 0,
    },
  ];

  const pairing = pairEstimateMeasurements(deliveries, measurements);
  const remainderReport = reportEstimateErrorByRoundingRemainder(
    deliveries,
    pairing,
  );
  const calibrationReport = reportEstimateLengthCalibration(
    toCalibrationObservations(deliveries, pairing),
    [2],
  );

  assert.equal(pairing.sampleCount, 1);
  assert.equal(pairing.conflictingDeliveryCount, 2);
  assert.equal(remainderReport.pairedSampleCount, 1);
  assert.equal(remainderReport.conflictingDeliveryCount, 2);

  reconcileSource(calibrationReport.sources[0], remainderReport.sources[0]);
  assert.equal(remainderReport.totalSignedError, 2); // obs-zero: est 2 - measured 0

  const serialized = JSON.stringify({
    pairing,
    remainderReport,
    calibrationReport,
  });
  assert.equal(serialized.includes(originalText), false);
  assert.equal(serialized.includes(conflictingText), false);
  assert.equal(serialized.includes(zeroText), false);
});
