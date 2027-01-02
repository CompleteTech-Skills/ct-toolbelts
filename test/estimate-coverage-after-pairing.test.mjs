import assert from "node:assert/strict";
import test from "node:test";
import { analyzeEstimateCoverageAfterPairing } from "../packages/core/src/estimate-coverage-after-pairing.ts";

// Synthetic records only: these tests verify bookkeeping and reconciliation,
// not empirical token estimation accuracy.

test("empty deliveries and measurements return empty report and still validate band edges", () => {
  const report = analyzeEstimateCoverageAfterPairing([], [], [2, 5]);
  assert.equal(report.deliveryCount, 0);
  assert.equal(report.measurementCount, 0);
  assert.equal(report.sampleCount, 0);
  assert.equal(report.unknownCount, 0);
  assert.deepEqual(report.unmeasuredCountsByReason, {
    missingMeasurement: 0,
    unmatchedDelivery: 0,
    conflict: 0,
  });
  assert.deepEqual(report.unmeasuredEstimatedTokensByReason, {
    missingMeasurement: 0,
    unmatchedDelivery: 0,
    conflict: 0,
  });
  assert.equal(report.unmatchedMeasurementCount, 0);
  assert.equal(report.conflictCount, 0);
  assert.equal(report.conflictingMeasurementOnlyKeyCount, 0);
  assert.equal(report.totalAbsoluteError, 0);
  assert.equal(report.meanAbsoluteError, null);
  assert.deepEqual(report.bySource, []);

  assert.throws(
    () => analyzeEstimateCoverageAfterPairing([], [], [5, 5]),
    RangeError,
  );
  assert.throws(
    () => analyzeEstimateCoverageAfterPairing([], [], [-1]),
    RangeError,
  );
});

test("reconciles unmeasured totals by reason across sources and bands while excluding measurement-only keys", () => {
  const deliveries = [
    {
      source: "synthetic:alpha",
      id: "small-paired",
      revision: "r1",
      observationId: "o1",
      context: "a".repeat(4), // 1 token
    },
    {
      source: "synthetic:alpha",
      id: "mid-missing",
      revision: "r1",
      observationId: "o2",
      context: "b".repeat(12), // 3 tokens
    },
    {
      source: "synthetic:alpha",
      id: "large-unmatched",
      revision: "r1",
      observationId: "o3",
      context: "c".repeat(24), // 6 tokens
    },
    {
      source: "synthetic:alpha",
      id: "large-conflict",
      revision: "r1",
      observationId: "o4",
      context: "d".repeat(28), // 7 tokens
    },
  ];
  const measurements = [
    {
      source: "synthetic:alpha",
      id: "small-paired",
      revision: "r1",
      observationId: "o1",
      measuredTokens: 2,
    },
    {
      source: "synthetic:alpha",
      id: "mid-missing",
      revision: "r1",
      observationId: "o2",
      measuredTokens: null,
    },
    {
      source: "synthetic:alpha",
      id: "large-conflict",
      revision: "r1",
      observationId: "o4",
      measuredTokens: 7,
    },
    {
      source: "synthetic:alpha",
      id: "large-conflict",
      revision: "r1",
      observationId: "o4",
      measuredTokens: 9,
    },
    // Measurement-only unmatched reading (excluded from delivery bands).
    {
      source: "synthetic:alpha",
      id: "ghost-unmatched",
      revision: "r1",
      observationId: "o9",
      measuredTokens: 4,
    },
    // Measurement-only conflicting readings (excluded from delivery bands).
    {
      source: "synthetic:alpha",
      id: "ghost-conflict",
      revision: "r1",
      observationId: "o10",
      measuredTokens: 1,
    },
    {
      source: "synthetic:alpha",
      id: "ghost-conflict",
      revision: "r1",
      observationId: "o10",
      measuredTokens: 5,
    },
  ];

  const report = analyzeEstimateCoverageAfterPairing(
    deliveries,
    measurements,
    [2, 5],
  );

  assert.equal(report.deliveryCount, 4);
  assert.equal(report.sampleCount, 1);
  assert.equal(report.unknownCount, 3);
  assert.equal(report.unmatchedMeasurementCount, 1);
  assert.equal(report.conflictCount, 2);
  assert.equal(report.conflictingMeasurementOnlyKeyCount, 1);
  // Only small-paired (est 1, meas 2) enters measured error.
  assert.equal(report.totalAbsoluteError, 1);
  assert.equal(report.meanAbsoluteError, 1);

  assert.deepEqual(report.unmeasuredCountsByReason, {
    missingMeasurement: 1,
    unmatchedDelivery: 1,
    conflict: 1,
  });
  assert.deepEqual(report.unmeasuredEstimatedTokensByReason, {
    missingMeasurement: 3,
    unmatchedDelivery: 6,
    conflict: 7,
  });

  const alpha = report.bySource[0];
  assert.equal(alpha.source, "synthetic:alpha");
  assert.equal(alpha.unmeasuredCountReconciled, true);
  assert.equal(alpha.unmeasuredEstimatedTokensReconciled, true);
  assert.equal(alpha.measured.itemCount, 1);
  assert.equal(alpha.unmeasured.itemCount, 3);
  assert.equal(alpha.measured.estimatedTokens, 1);
  assert.equal(alpha.unmeasured.estimatedTokens, 16);
  assert.equal(alpha.estimatedTokenMeasurementShare, 1 / 17);
  assert.equal(alpha.measuredTokensTotal, 2);
  assert.equal(alpha.totalAbsoluteError, 1);
  assert.equal(alpha.meanAbsoluteError, 1);

  assert.deepEqual(alpha.bands, [
    {
      lowerInclusive: 0,
      upperExclusive: 2,
      measuredCount: 1,
      unmeasuredCount: 0,
      missingMeasurementCount: 0,
      unmatchedDeliveryCount: 0,
      conflictCount: 0,
      measuredEstimatedTokens: 1,
      unmeasuredEstimatedTokens: 0,
      missingMeasurementEstimatedTokens: 0,
      unmatchedDeliveryEstimatedTokens: 0,
      conflictEstimatedTokens: 0,
      hasMeasuredExample: true,
      lacksUsableMeasurement: false,
    },
    {
      lowerInclusive: 2,
      upperExclusive: 5,
      measuredCount: 0,
      unmeasuredCount: 1,
      missingMeasurementCount: 1,
      unmatchedDeliveryCount: 0,
      conflictCount: 0,
      measuredEstimatedTokens: 0,
      unmeasuredEstimatedTokens: 3,
      missingMeasurementEstimatedTokens: 3,
      unmatchedDeliveryEstimatedTokens: 0,
      conflictEstimatedTokens: 0,
      hasMeasuredExample: false,
      lacksUsableMeasurement: true,
    },
    {
      lowerInclusive: 5,
      upperExclusive: null,
      measuredCount: 0,
      unmeasuredCount: 2,
      missingMeasurementCount: 0,
      unmatchedDeliveryCount: 1,
      conflictCount: 1,
      measuredEstimatedTokens: 0,
      unmeasuredEstimatedTokens: 13,
      missingMeasurementEstimatedTokens: 0,
      unmatchedDeliveryEstimatedTokens: 6,
      conflictEstimatedTokens: 7,
      hasMeasuredExample: false,
      lacksUsableMeasurement: true,
    },
  ]);
});

test("repeated item across revisions pairs each revision independently", () => {
  const deliveries = [
    {
      source: "synthetic:rev",
      id: "tool-x",
      revision: "rev-1",
      observationId: "obs-1",
      context: "a".repeat(8), // 2 tokens
    },
    {
      source: "synthetic:rev",
      id: "tool-x",
      revision: "rev-2",
      observationId: "obs-1",
      context: "a".repeat(20), // 5 tokens
    },
    {
      source: "synthetic:rev",
      id: "tool-x",
      revision: "rev-3",
      observationId: "obs-1",
      context: "a".repeat(24), // 6 tokens
    },
  ];
  const measurements = [
    {
      source: "synthetic:rev",
      id: "tool-x",
      revision: "rev-1",
      observationId: "obs-1",
      measuredTokens: 2,
    },
    {
      source: "synthetic:rev",
      id: "tool-x",
      revision: "rev-2",
      observationId: "obs-1",
      measuredTokens: null,
    },
    // rev-3 intentionally unmatched.
  ];

  const report = analyzeEstimateCoverageAfterPairing(
    deliveries,
    measurements,
    [4],
  );
  assert.equal(report.sampleCount, 1);
  assert.equal(report.unknownCount, 2);
  assert.deepEqual(
    report.items.map((item) => item.status),
    ["paired", "missing-measurement", "unmatched-delivery"],
  );
  const src = report.bySource[0];
  assert.equal(src.bands[0].measuredCount, 1);
  assert.equal(src.bands[0].lacksUsableMeasurement, false);
  assert.equal(src.bands[1].unmeasuredCount, 2);
  assert.equal(src.bands[1].missingMeasurementCount, 1);
  assert.equal(src.bands[1].unmatchedDeliveryCount, 1);
  assert.equal(src.bands[1].lacksUsableMeasurement, true);
  assert.equal(src.totalAbsoluteError, 0);
  assert.equal(src.meanAbsoluteError, 0);
});

test("conflicting readings corrected on a second pass move from conflict to measured", () => {
  const deliveries = [
    {
      source: "synthetic:fix",
      id: "item-1",
      revision: "r1",
      observationId: "o1",
      context: "x".repeat(4), // 1 token
    },
    {
      source: "synthetic:fix",
      id: "item-2",
      revision: "r1",
      observationId: "o2",
      context: "y".repeat(24), // 6 tokens
    },
  ];

  const firstPass = analyzeEstimateCoverageAfterPairing(
    deliveries,
    [
      {
        source: "synthetic:fix",
        id: "item-1",
        revision: "r1",
        observationId: "o1",
        measuredTokens: 1,
      },
      {
        source: "synthetic:fix",
        id: "item-2",
        revision: "r1",
        observationId: "o2",
        measuredTokens: 4,
      },
      {
        source: "synthetic:fix",
        id: "item-2",
        revision: "r1",
        observationId: "o2",
        measuredTokens: 8,
      },
    ],
    [4],
  );

  assert.equal(firstPass.sampleCount, 1);
  assert.equal(firstPass.unknownCount, 1);
  assert.equal(firstPass.unmeasuredCountsByReason.conflict, 1);
  assert.equal(firstPass.totalAbsoluteError, 0);
  assert.equal(firstPass.bySource[0].bands[1].lacksUsableMeasurement, true);
  assert.equal(firstPass.bySource[0].bands[1].conflictCount, 1);

  const secondPass = analyzeEstimateCoverageAfterPairing(
    deliveries,
    [
      {
        source: "synthetic:fix",
        id: "item-1",
        revision: "r1",
        observationId: "o1",
        measuredTokens: 1,
      },
      {
        source: "synthetic:fix",
        id: "item-2",
        revision: "r1",
        observationId: "o2",
        measuredTokens: 8,
      },
    ],
    [4],
  );

  assert.equal(secondPass.sampleCount, 2);
  assert.equal(secondPass.unknownCount, 0);
  assert.equal(secondPass.conflictCount, 0);
  assert.equal(secondPass.totalAbsoluteError, 2);
  assert.equal(secondPass.meanAbsoluteError, 1);
  assert.equal(secondPass.bySource[0].bands[1].hasMeasuredExample, true);
  assert.equal(secondPass.bySource[0].bands[1].lacksUsableMeasurement, false);
  assert.equal(secondPass.bySource[0].bands[1].conflictCount, 0);
  assert.equal(secondPass.bySource[0].unmeasuredCountReconciled, true);
});

test("identical text from different sources stays isolated per source", () => {
  const sharedText = "z".repeat(20); // 5 tokens
  const deliveries = [
    {
      source: "synthetic:b",
      id: "shared",
      revision: "r1",
      observationId: "o1",
      context: sharedText,
    },
    {
      source: "synthetic:a",
      id: "shared",
      revision: "r1",
      observationId: "o1",
      context: sharedText,
    },
  ];
  const measurements = [
    {
      source: "synthetic:a",
      id: "shared",
      revision: "r1",
      observationId: "o1",
      measuredTokens: 4,
    },
    // synthetic:b has no reading.
  ];

  const report = analyzeEstimateCoverageAfterPairing(
    deliveries,
    measurements,
    [5],
  );
  assert.deepEqual(
    report.bySource.map((entry) => entry.source),
    ["synthetic:a", "synthetic:b"],
  );
  assert.equal(report.bySource[0].measured.itemCount, 1);
  assert.equal(report.bySource[0].bands[1].hasMeasuredExample, true);
  assert.equal(report.bySource[0].totalAbsoluteError, 1);
  assert.equal(report.bySource[1].measured.itemCount, 0);
  assert.equal(
    report.bySource[1].unmeasuredCountsByReason.unmatchedDelivery,
    1,
  );
  assert.equal(report.bySource[1].bands[1].lacksUsableMeasurement, true);
  assert.equal(report.bySource[1].meanAbsoluteError, null);
});

test("preserves a real zero reading as measured and distinct from missing data", () => {
  const deliveries = [
    {
      source: "synthetic:zero",
      id: "zero-measured",
      revision: "r1",
      observationId: "o1",
      context: "", // 0 tokens
    },
    {
      source: "synthetic:zero",
      id: "nonempty-zero-reading",
      revision: "r1",
      observationId: "o2",
      context: "abcd", // 1 token
    },
    {
      source: "synthetic:zero",
      id: "missing-reading",
      revision: "r1",
      observationId: "o3",
      context: "efgh", // 1 token
    },
  ];
  const measurements = [
    {
      source: "synthetic:zero",
      id: "zero-measured",
      revision: "r1",
      observationId: "o1",
      measuredTokens: -0,
    },
    {
      source: "synthetic:zero",
      id: "nonempty-zero-reading",
      revision: "r1",
      observationId: "o2",
      measuredTokens: 0,
    },
    {
      source: "synthetic:zero",
      id: "missing-reading",
      revision: "r1",
      observationId: "o3",
      measuredTokens: undefined,
    },
  ];

  const report = analyzeEstimateCoverageAfterPairing(
    deliveries,
    measurements,
    [1],
  );
  assert.equal(report.sampleCount, 2);
  assert.equal(report.unknownCount, 1);
  assert.equal(report.totalAbsoluteError, 1);
  assert.equal(report.meanAbsoluteError, 0.5);

  const src = report.bySource[0];
  assert.equal(src.measuredTokensTotal, 0);
  assert.equal(src.bands[0].measuredCount, 1);
  assert.equal(src.bands[0].hasMeasuredExample, true);
  assert.equal(src.bands[0].lacksUsableMeasurement, false);
  assert.equal(src.bands[1].measuredCount, 1);
  assert.equal(src.bands[1].missingMeasurementCount, 1);
  assert.equal(src.bands[1].hasMeasuredExample, true);
  assert.equal(src.bands[1].lacksUsableMeasurement, false);
  assert.equal(Object.is(report.items[0].measuredTokens, 0), true);
  assert.equal(report.items[2].measuredTokens, null);
});

test("character counts across rounding boundaries land in exact bands", () => {
  const deliveries = [
    // 0 chars -> 0 tokens (band 0: [0, 2))
    {
      source: "synthetic:round",
      id: "len-0",
      revision: "r1",
      observationId: "o0",
      context: "",
    },
    // 4 chars -> 1 token (band 0: [0, 2))
    {
      source: "synthetic:round",
      id: "len-4",
      revision: "r1",
      observationId: "o4",
      context: "abcd",
    },
    // 5 chars -> 2 tokens (band 1: [2, 3))
    {
      source: "synthetic:round",
      id: "len-5",
      revision: "r1",
      observationId: "o5",
      context: "abcde",
    },
    // 8 chars -> 2 tokens (band 1: [2, 3))
    {
      source: "synthetic:round",
      id: "len-8",
      revision: "r1",
      observationId: "o8",
      context: "abcdefgh",
    },
    // 9 chars -> 3 tokens (band 2: [3, null))
    {
      source: "synthetic:round",
      id: "len-9",
      revision: "r1",
      observationId: "o9",
      context: "abcdefghi",
    },
  ];
  const measurements = [
    {
      source: "synthetic:round",
      id: "len-0",
      revision: "r1",
      observationId: "o0",
      measuredTokens: 0,
    },
    {
      source: "synthetic:round",
      id: "len-4",
      revision: "r1",
      observationId: "o4",
      measuredTokens: 1,
    },
    {
      source: "synthetic:round",
      id: "len-5",
      revision: "r1",
      observationId: "o5",
      measuredTokens: null,
    },
    {
      source: "synthetic:round",
      id: "len-8",
      revision: "r1",
      observationId: "o8",
      measuredTokens: 2,
    },
    {
      source: "synthetic:round",
      id: "len-9",
      revision: "r1",
      observationId: "o9",
      measuredTokens: null,
    },
  ];

  const report = analyzeEstimateCoverageAfterPairing(
    deliveries,
    measurements,
    [2, 3],
  );
  const bands = report.bySource[0].bands;
  assert.equal(bands[0].measuredCount, 2);
  assert.equal(bands[0].unmeasuredCount, 0);
  assert.equal(bands[1].measuredCount, 1);
  assert.equal(bands[1].unmeasuredCount, 1);
  assert.equal(bands[1].lacksUsableMeasurement, false);
  assert.equal(bands[2].measuredCount, 0);
  assert.equal(bands[2].unmeasuredCount, 1);
  assert.equal(bands[2].lacksUsableMeasurement, true);
});

test("result contains no supplied context text", () => {
  const secretContext = "private-synthetic-context-value";
  const report = analyzeEstimateCoverageAfterPairing(
    [
      {
        source: "synthetic:privacy",
        id: "item-secret",
        revision: "r1",
        observationId: "o1",
        context: secretContext,
      },
    ],
    [
      {
        source: "synthetic:privacy",
        id: "item-secret",
        revision: "r1",
        observationId: "o1",
        measuredTokens: 4,
      },
    ],
    [4],
  );
  assert.equal(JSON.stringify(report).includes(secretContext), false);
});
