import test from "node:test";
import assert from "node:assert/strict";
import { analyzeEstimateReadingWithdrawals } from "../packages/core/src/estimate-reading-withdrawals.ts";
import { reportEstimateErrorsByDeliveryStage } from "../packages/core/src/estimate-error-by-delivery-stage.ts";

// Synthetic data only: verifies snapshot pairing, withdrawal accounting, and
// delivery-stage error regrouping arithmetic without making any claims about
// real tokenizer accuracy.
const UNICODE_BOUNDARY_CONTEXT = "a\u{10437}b\u{1F600}c"; // 5 code points -> estimate ceil(5/4) = 2 (7 UTF-16 code units)

function buildSyntheticFixtures() {
  const deliveries = [
    {
      source: "synthetic:skill-summary",
      id: "synthetic-shared-item",
      revision: "r1",
      observationId: "obs-summary-lost",
      stage: "skill-summary",
      context: "abcd", // 4 code points -> estimate 1
    },
    {
      source: "synthetic:skill-summary",
      id: "synthetic-shared-item",
      revision: "r2",
      observationId: "obs-summary-zero",
      stage: "skill-summary",
      context: "abcdefgh", // 8 code points -> estimate 2
    },
    {
      source: "synthetic:expanded-skill",
      id: "synthetic-shared-item",
      revision: "r2",
      observationId: "obs-expanded-recovered",
      stage: "expanded-skill",
      context: UNICODE_BOUNDARY_CONTEXT, // 5 code points -> estimate 2
    },
    {
      source: "synthetic:expanded-skill",
      id: "synthetic-shared-item",
      revision: "r1",
      observationId: "obs-expanded-conflict",
      stage: "expanded-skill",
      context: "abcdefghijkl", // 12 code points -> estimate 3
    },
    {
      source: "synthetic:tool-definition",
      id: "synthetic-tool",
      revision: "r1",
      observationId: "obs-tool-def",
      stage: "tool-definition",
      context: "a".repeat(16), // 16 code points -> estimate 4
    },
    {
      source: "synthetic:partial-lookup",
      id: "synthetic-tool",
      revision: "r2",
      observationId: "obs-partial-lookup",
      stage: "partial-lookup",
      context: "abcdef", // 6 code points -> estimate 2
    },
  ];

  const deliveryInputs = deliveries.map(({ stage: _stage, ...rest }) => rest);

  const previousReadings = [
    {
      source: "synthetic:skill-summary",
      id: "synthetic-shared-item",
      revision: "r1",
      observationId: "obs-summary-lost",
      measuredTokens: 3, // paired: |1 - 3| = 2, signed -2
    },
    {
      source: "synthetic:skill-summary",
      id: "synthetic-shared-item",
      revision: "r2",
      observationId: "obs-summary-zero",
      measuredTokens: 0, // paired measured zero: |2 - 0| = 2, signed +2
    },
    // obs-expanded-recovered is absent (unmatched-delivery) in previous snapshot.
    {
      source: "synthetic:expanded-skill",
      id: "synthetic-shared-item",
      revision: "r1",
      observationId: "obs-expanded-conflict",
      measuredTokens: 2,
    },
    {
      source: "synthetic:expanded-skill",
      id: "synthetic-shared-item",
      revision: "r1",
      observationId: "obs-expanded-conflict",
      measuredTokens: 4, // conflicting reading keeps this observation unknown
    },
    {
      source: "synthetic:tool-definition",
      id: "synthetic-tool",
      revision: "r1",
      observationId: "obs-tool-def",
      measuredTokens: 2, // paired: |4 - 2| = 2, signed +2
    },
    {
      source: "synthetic:partial-lookup",
      id: "synthetic-tool",
      revision: "r2",
      observationId: "obs-partial-lookup",
      measuredTokens: 1, // paired: |2 - 1| = 1, signed +1
    },
  ];

  const nextReadings = [
    {
      source: "synthetic:skill-summary",
      id: "synthetic-shared-item",
      revision: "r1",
      observationId: "obs-summary-lost",
      measuredTokens: null, // lost skill-summary reading
    },
    {
      source: "synthetic:skill-summary",
      id: "synthetic-shared-item",
      revision: "r2",
      observationId: "obs-summary-zero",
      measuredTokens: 0, // measured zero remains paired
    },
    {
      source: "synthetic:expanded-skill",
      id: "synthetic-shared-item",
      revision: "r2",
      observationId: "obs-expanded-recovered",
      measuredTokens: 5, // recovered expanded-skill reading: |2 - 5| = 3, signed -3
    },
    {
      source: "synthetic:expanded-skill",
      id: "synthetic-shared-item",
      revision: "r1",
      observationId: "obs-expanded-conflict",
      measuredTokens: 2,
    },
    {
      source: "synthetic:expanded-skill",
      id: "synthetic-shared-item",
      revision: "r1",
      observationId: "obs-expanded-conflict",
      measuredTokens: 4, // conflict remains unknown
    },
    {
      source: "synthetic:tool-definition",
      id: "synthetic-tool",
      revision: "r1",
      observationId: "obs-tool-def",
      measuredTokens: 2,
    },
    {
      source: "synthetic:partial-lookup",
      id: "synthetic-tool",
      revision: "r2",
      observationId: "obs-partial-lookup",
      measuredTokens: 1,
    },
  ];

  return { deliveries, deliveryInputs, previousReadings, nextReadings };
}

function regroupSnapshotByStage(deliveries, snapshot) {
  const deliveryByKey = new Map(
    deliveries.map((delivery) => [
      JSON.stringify([
        delivery.source,
        delivery.id,
        delivery.revision,
        delivery.observationId,
      ]),
      delivery,
    ]),
  );

  return reportEstimateErrorsByDeliveryStage(
    snapshot.items.map((item) => {
      const key = JSON.stringify([
        item.source,
        item.id,
        item.revision,
        item.observationId,
      ]);
      const delivery = deliveryByKey.get(key);
      assert.ok(delivery, `missing delivery for ${key}`);
      return {
        id: `${item.id}@${item.revision}:${item.observationId}`,
        stage: delivery.stage,
        context: delivery.context,
        measuredTokens: item.status === "paired" ? item.measuredTokens : null,
      };
    }),
  );
}

test("exchanging a lost skill-summary reading for a recovered expanded-skill reading shifts stage errors while holding sample count constant", () => {
  const { deliveries, deliveryInputs, previousReadings, nextReadings } =
    buildSyntheticFixtures();

  const withdrawal = analyzeEstimateReadingWithdrawals(
    deliveryInputs,
    previousReadings,
    nextReadings,
  );

  // Confirm synthetic-only labelling.
  assert.match(withdrawal.syntheticNote, /synthetic/i);
  assert.match(withdrawal.syntheticNote, /arithmetic only/i);

  // Confirm the exchange kept the overall paired sample count constant.
  assert.deepEqual(withdrawal.reconciliation, {
    deliveryCount: 6,
    measurementCountBefore: 6,
    measurementCountDelta: 1,
    measurementCountAfter: 7,
    sampleCountBefore: 4,
    sampleCountDelta: 0,
    sampleCountAfter: 4,
    totalAbsoluteErrorBefore: 7,
    totalAbsoluteErrorDelta: 1,
    totalAbsoluteErrorAfter: 8,
    meanAbsoluteErrorBefore: 7 / 4,
    meanAbsoluteErrorAfter: 8 / 4,
    reconciled: true,
  });

  // Confirm exact lost and recovered entries across repeated item IDs and revisions.
  assert.deepEqual(withdrawal.lostEvidence, [
    {
      source: "synthetic:skill-summary",
      id: "synthetic-shared-item",
      revision: "r1",
      observationId: "obs-summary-lost",
      previousStatus: "paired",
      nextStatus: "missing-measurement",
      estimatedTokens: 1,
      previousMeasuredTokens: 3,
      previousAbsoluteError: 2,
      sampleCountDelta: -1,
      totalAbsoluteErrorDelta: -2,
    },
  ]);

  assert.deepEqual(withdrawal.becameMeasurable, [
    {
      source: "synthetic:expanded-skill",
      id: "synthetic-shared-item",
      revision: "r2",
      observationId: "obs-expanded-recovered",
      previousStatus: "unmatched-delivery",
      nextStatus: "paired",
      estimatedTokens: 2,
      measuredTokens: 5,
      absoluteError: 3,
      sampleCountDelta: 1,
      totalAbsoluteErrorDelta: 3,
    },
  ]);

  assert.deepEqual(withdrawal.bySource, [
    {
      source: "synthetic:expanded-skill",
      sampleCountBefore: 0,
      sampleCountDelta: 1,
      sampleCountAfter: 1,
      totalAbsoluteErrorBefore: 0,
      totalAbsoluteErrorDelta: 3,
      totalAbsoluteErrorAfter: 3,
    },
    {
      source: "synthetic:partial-lookup",
      sampleCountBefore: 1,
      sampleCountDelta: 0,
      sampleCountAfter: 1,
      totalAbsoluteErrorBefore: 1,
      totalAbsoluteErrorDelta: 0,
      totalAbsoluteErrorAfter: 1,
    },
    {
      source: "synthetic:skill-summary",
      sampleCountBefore: 2,
      sampleCountDelta: -1,
      sampleCountAfter: 1,
      totalAbsoluteErrorBefore: 4,
      totalAbsoluteErrorDelta: -2,
      totalAbsoluteErrorAfter: 2,
    },
    {
      source: "synthetic:tool-definition",
      sampleCountBefore: 1,
      sampleCountDelta: 0,
      sampleCountAfter: 1,
      totalAbsoluteErrorBefore: 2,
      totalAbsoluteErrorDelta: 0,
      totalAbsoluteErrorAfter: 2,
    },
  ]);

  // Verify statuses of measured zero and conflict observations in both snapshots.
  const statusByObs = (snapshot) =>
    Object.fromEntries(
      snapshot.items.map((item) => [item.observationId, item.status]),
    );
  assert.deepEqual(statusByObs(withdrawal.previous), {
    "obs-summary-lost": "paired",
    "obs-summary-zero": "paired",
    "obs-expanded-recovered": "unmatched-delivery",
    "obs-expanded-conflict": "conflict",
    "obs-tool-def": "paired",
    "obs-partial-lookup": "paired",
  });
  assert.deepEqual(statusByObs(withdrawal.next), {
    "obs-summary-lost": "missing-measurement",
    "obs-summary-zero": "paired",
    "obs-expanded-recovered": "paired",
    "obs-expanded-conflict": "conflict",
    "obs-tool-def": "paired",
    "obs-partial-lookup": "paired",
  });

  // Independently regroup each snapshot by delivery stage.
  const beforeByStage = regroupSnapshotByStage(deliveries, withdrawal.previous);
  const afterByStage = regroupSnapshotByStage(deliveries, withdrawal.next);

  assert.deepEqual(beforeByStage, {
    stages: {
      "skill-summary": {
        totalObservations: 2,
        sampleCount: 2,
        unknownCount: 0,
        sampleCoverage: 1,
        totalMeasuredTokens: 3,
        totalAbsoluteError: 4,
        totalSignedError: 0,
        absoluteErrorRatio: 4 / 3,
        signedBias: 0,
      },
      "expanded-skill": {
        totalObservations: 2,
        sampleCount: 0,
        unknownCount: 2,
        sampleCoverage: 0,
        totalMeasuredTokens: 0,
        totalAbsoluteError: 0,
        totalSignedError: 0,
        absoluteErrorRatio: null,
        signedBias: null,
      },
      "tool-definition": {
        totalObservations: 1,
        sampleCount: 1,
        unknownCount: 0,
        sampleCoverage: 1,
        totalMeasuredTokens: 2,
        totalAbsoluteError: 2,
        totalSignedError: 2,
        absoluteErrorRatio: 1,
        signedBias: 1,
      },
      "partial-lookup": {
        totalObservations: 1,
        sampleCount: 1,
        unknownCount: 0,
        sampleCoverage: 1,
        totalMeasuredTokens: 1,
        totalAbsoluteError: 1,
        totalSignedError: 1,
        absoluteErrorRatio: 1,
        signedBias: 1,
      },
    },
    overall: {
      totalObservations: 6,
      sampleCount: 4,
      unknownCount: 2,
      sampleCoverage: 4 / 6,
      totalMeasuredTokens: 6,
      totalAbsoluteError: 7,
      totalSignedError: 3,
      absoluteErrorRatio: 7 / 6,
      signedBias: 3 / 6,
    },
  });

  assert.deepEqual(afterByStage, {
    stages: {
      "skill-summary": {
        totalObservations: 2,
        sampleCount: 1,
        unknownCount: 1,
        sampleCoverage: 0.5,
        // Measured zero remains counted as sampled, so ratios become null instead of dividing by zero.
        totalMeasuredTokens: 0,
        totalAbsoluteError: 2,
        totalSignedError: 2,
        absoluteErrorRatio: null,
        signedBias: null,
      },
      "expanded-skill": {
        totalObservations: 2,
        sampleCount: 1,
        unknownCount: 1,
        sampleCoverage: 0.5,
        totalMeasuredTokens: 5,
        totalAbsoluteError: 3,
        totalSignedError: -3,
        absoluteErrorRatio: 3 / 5,
        signedBias: -3 / 5,
      },
      "tool-definition": {
        totalObservations: 1,
        sampleCount: 1,
        unknownCount: 0,
        sampleCoverage: 1,
        totalMeasuredTokens: 2,
        totalAbsoluteError: 2,
        totalSignedError: 2,
        absoluteErrorRatio: 1,
        signedBias: 1,
      },
      "partial-lookup": {
        totalObservations: 1,
        sampleCount: 1,
        unknownCount: 0,
        sampleCoverage: 1,
        totalMeasuredTokens: 1,
        totalAbsoluteError: 1,
        totalSignedError: 1,
        absoluteErrorRatio: 1,
        signedBias: 1,
      },
    },
    overall: {
      totalObservations: 6,
      sampleCount: 4,
      unknownCount: 2,
      sampleCoverage: 4 / 6,
      totalMeasuredTokens: 8,
      totalAbsoluteError: 8,
      totalSignedError: 2,
      absoluteErrorRatio: 1,
      signedBias: 2 / 8,
    },
  });

  // Pooled totals match the withdrawal reconciliation snapshot for snapshot.
  assert.equal(
    beforeByStage.overall.sampleCount,
    withdrawal.reconciliation.sampleCountBefore,
  );
  assert.equal(
    afterByStage.overall.sampleCount,
    withdrawal.reconciliation.sampleCountAfter,
  );
  assert.equal(
    beforeByStage.overall.totalAbsoluteError,
    withdrawal.reconciliation.totalAbsoluteErrorBefore,
  );
  assert.equal(
    afterByStage.overall.totalAbsoluteError,
    withdrawal.reconciliation.totalAbsoluteErrorAfter,
  );

  // Confirm raw delivery context strings never leak into any serialized report.
  const serialized = JSON.stringify({
    withdrawal,
    beforeByStage,
    afterByStage,
  });
  assert.equal(serialized.includes('"context"'), false);
  assert.equal(serialized.includes(UNICODE_BOUNDARY_CONTEXT), false);
  assert.equal(serialized.includes("abcdefghijkl"), false);
});

test("Unicode rounding boundary on recovered expanded-skill reading uses code points, not UTF-16 length", () => {
  assert.equal(UNICODE_BOUNDARY_CONTEXT.length, 7);
  assert.equal([...UNICODE_BOUNDARY_CONTEXT].length, 5);

  const { deliveries, deliveryInputs, previousReadings, nextReadings } =
    buildSyntheticFixtures();
  const withdrawal = analyzeEstimateReadingWithdrawals(
    deliveryInputs,
    previousReadings,
    nextReadings,
  );
  const recovered = withdrawal.becameMeasurable[0];
  // ceil(5 / 4) = 2 (whereas ceil(7 / 4) would still be 2, assert exact code-point estimate = 2).
  assert.equal(recovered.estimatedTokens, 2);
  assert.equal(recovered.absoluteError, 3);

  // Adding a single extra BMP character gives 6 code points (still estimate 2);
  // removing one non-BMP character to reach 4 code points drops estimate to 1.
  const fourCodePoints = "a\u{10437}bc"; // 4 code points, 5 UTF-16 code units -> ceil(4/4) = 1
  assert.equal(fourCodePoints.length, 5);
  assert.equal([...fourCodePoints].length, 4);

  const stageReport = reportEstimateErrorsByDeliveryStage([
    {
      id: "synthetic-unicode-4",
      stage: "expanded-skill",
      context: fourCodePoints,
      measuredTokens: 5, // |1 - 5| = 4
    },
    {
      id: "synthetic-unicode-5",
      stage: "expanded-skill",
      context: UNICODE_BOUNDARY_CONTEXT,
      measuredTokens: 5, // |2 - 5| = 3
    },
  ]);

  assert.equal(stageReport.stages["expanded-skill"].totalAbsoluteError, 7);
  assert.equal(stageReport.stages["expanded-skill"].totalSignedError, -7);
  assert.equal(stageReport.overall.sampleCount, 2);
  assert.equal(deliveries.length, 6);
});
