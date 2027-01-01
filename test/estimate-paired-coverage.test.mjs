import assert from "node:assert/strict";
import test from "node:test";
import { summarizeEstimatePairedCoverage } from "../packages/core/src/estimate-paired-coverage.ts";

function independentCeilEstimate(text) {
  return Math.ceil([...text].length / 4);
}

test("empty deliveries and measurements produce empty coverage summary", () => {
  const summary = summarizeEstimatePairedCoverage([], []);

  assert.equal(summary.coverageStatus, "empty");
  assert.equal(summary.estimatedWeightCoverage, null);
  assert.equal(summary.deliveryCount, 0);
  assert.equal(summary.measurementCount, 0);
  assert.equal(summary.sampleCount, 0);
  assert.equal(summary.unknownCount, 0);
  assert.deepEqual(summary.countsByStatus, {
    paired: 0,
    missingMeasurement: 0,
    unmatchedDelivery: 0,
    conflict: 0,
  });
  assert.equal(summary.totalEstimatedTokens, 0);
  assert.equal(summary.measuredEstimatedTokens, 0);
  assert.equal(summary.unknownEstimatedTokens, 0);
  assert.deepEqual(summary.estimatedTokensByStatus, {
    paired: 0,
    missingMeasurement: 0,
    unmatchedDelivery: 0,
    conflict: 0,
  });
  assert.equal(summary.measuredTokensTotal, 0);
  assert.equal(summary.totalAbsoluteError, 0);
  assert.equal(summary.meanAbsoluteError, null);
  assert.equal(summary.unmatchedMeasurementCount, 0);
  assert.equal(summary.conflictCount, 0);
  assert.equal(summary.conflictingMeasurementOnlyKeyCount, 0);
  assert.deepEqual(summary.items, []);
  assert.deepEqual(summary.missingBySource, []);
  assert.deepEqual(summary.unpairedKeys, []);
});

test("reused item IDs across revisions match full identity in delivery order", () => {
  // Synthetic arithmetic fixture only; not empirical token accuracy data.
  const deliveries = [
    {
      source: "synthetic-harness",
      id: "tool-alpha",
      revision: "rev-2",
      observationId: "obs-b",
      context: "abcdefgh", // 8 code points -> 2
    },
    {
      source: "synthetic-harness",
      id: "tool-alpha",
      revision: "rev-1",
      observationId: "obs-a",
      context: "abcd", // 4 code points -> 1
    },
    {
      source: "synthetic-harness",
      id: "tool-alpha",
      revision: "rev-2",
      observationId: "obs-c",
      context: "abcdefghijkl", // 12 code points -> 3
    },
  ];
  const measurements = [
    {
      source: "synthetic-harness",
      id: "tool-alpha",
      revision: "rev-1",
      observationId: "obs-a",
      measuredTokens: 2,
    },
    {
      source: "synthetic-harness",
      id: "tool-alpha",
      revision: "rev-2",
      observationId: "obs-b",
      measuredTokens: 1,
    },
    {
      source: "synthetic-harness",
      id: "tool-alpha",
      revision: "rev-2",
      observationId: "obs-c",
      measuredTokens: null,
    },
  ];

  const summary = summarizeEstimatePairedCoverage(deliveries, measurements);

  assert.equal(summary.coverageStatus, "partial");
  assert.equal(summary.deliveryCount, 3);
  assert.equal(summary.measurementCount, 3);
  assert.equal(summary.sampleCount, 2);
  assert.equal(summary.unknownCount, 1);
  assert.deepEqual(
    summary.items.map((item) => ({
      source: item.source,
      id: item.id,
      revision: item.revision,
      observationId: item.observationId,
      status: item.status,
      estimatedTokens: item.estimatedTokens,
      measuredTokens: item.measuredTokens,
      absoluteError: item.absoluteError,
    })),
    [
      {
        source: "synthetic-harness",
        id: "tool-alpha",
        revision: "rev-2",
        observationId: "obs-b",
        status: "paired",
        estimatedTokens: 2,
        measuredTokens: 1,
        absoluteError: 1,
      },
      {
        source: "synthetic-harness",
        id: "tool-alpha",
        revision: "rev-1",
        observationId: "obs-a",
        status: "paired",
        estimatedTokens: 1,
        measuredTokens: 2,
        absoluteError: 1,
      },
      {
        source: "synthetic-harness",
        id: "tool-alpha",
        revision: "rev-2",
        observationId: "obs-c",
        status: "missing-measurement",
        estimatedTokens: 3,
        measuredTokens: null,
        absoluteError: null,
      },
    ],
  );
  assert.deepEqual(summary.countsByStatus, {
    paired: 2,
    missingMeasurement: 1,
    unmatchedDelivery: 0,
    conflict: 0,
  });
  assert.deepEqual(summary.estimatedTokensByStatus, {
    paired: 3,
    missingMeasurement: 3,
    unmatchedDelivery: 0,
    conflict: 0,
  });
  assert.equal(summary.totalEstimatedTokens, 6);
  assert.equal(summary.measuredEstimatedTokens, 3);
  assert.equal(summary.unknownEstimatedTokens, 3);
  assert.equal(summary.estimatedWeightCoverage, 0.5);
  assert.equal(summary.measuredTokensTotal, 3);
  assert.equal(summary.totalAbsoluteError, 2);
  assert.equal(summary.meanAbsoluteError, 1);
  assert.deepEqual(summary.unpairedKeys, [
    {
      source: "synthetic-harness",
      id: "tool-alpha",
      revision: "rev-2",
      observationId: "obs-c",
    },
  ]);
  assert.deepEqual(summary.missingBySource, [
    {
      source: "synthetic-harness",
      ids: ["tool-alpha"],
      count: 1,
      estimatedTokens: 3,
    },
  ]);
});

test("equal duplicate readings pair unambiguously while conflicting readings and duplicate deliveries stay in denominator", () => {
  // Synthetic arithmetic fixture only; not empirical token accuracy data.
  const deliveries = [
    {
      source: "synthetic-suite",
      id: "equal-readings",
      revision: "r1",
      observationId: "o1",
      context: "abcdefgh", // 2
    },
    {
      source: "synthetic-suite",
      id: "conflicting-readings",
      revision: "r1",
      observationId: "o2",
      context: "abcdefghijkl", // 3
    },
    {
      source: "synthetic-suite",
      id: "duplicate-same-text",
      revision: "r1",
      observationId: "o3",
      context: "abcd", // 1
    },
    {
      source: "synthetic-suite",
      id: "duplicate-same-text",
      revision: "r1",
      observationId: "o3",
      context: "abcd", // 1
    },
    {
      source: "synthetic-suite",
      id: "duplicate-diff-text",
      revision: "r1",
      observationId: "o4",
      context: "abcd", // 1
    },
    {
      source: "synthetic-suite",
      id: "duplicate-diff-text",
      revision: "r1",
      observationId: "o4",
      context: "abcdefgh", // 2
    },
    {
      source: "synthetic-suite",
      id: "unmatched-delivery",
      revision: "r1",
      observationId: "o5",
      context: "abcdef", // 2
    },
  ];
  const measurements = [
    // Equal readings: unambiguous pair
    {
      source: "synthetic-suite",
      id: "equal-readings",
      revision: "r1",
      observationId: "o1",
      measuredTokens: 3,
    },
    {
      source: "synthetic-suite",
      id: "equal-readings",
      revision: "r1",
      observationId: "o1",
      measuredTokens: 3,
    },
    // Conflicting readings: number vs null
    {
      source: "synthetic-suite",
      id: "conflicting-readings",
      revision: "r1",
      observationId: "o2",
      measuredTokens: 4,
    },
    {
      source: "synthetic-suite",
      id: "conflicting-readings",
      revision: "r1",
      observationId: "o2",
      measuredTokens: null,
    },
    // Reading for duplicate identical delivery (still excluded as duplicate-delivery)
    {
      source: "synthetic-suite",
      id: "duplicate-same-text",
      revision: "r1",
      observationId: "o3",
      measuredTokens: 1,
    },
    // Reading for duplicate differing delivery (excluded as conflicting-deliveries)
    {
      source: "synthetic-suite",
      id: "duplicate-diff-text",
      revision: "r1",
      observationId: "o4",
      measuredTokens: 2,
    },
    // Unmatched measurement reading: excluded from denominator
    {
      source: "synthetic-suite",
      id: "orphan-reading",
      revision: "r1",
      observationId: "o-orphan",
      measuredTokens: 99,
    },
    // Conflicting measurement-only key: excluded from denominator
    {
      source: "synthetic-suite",
      id: "orphan-conflict",
      revision: "r1",
      observationId: "o-orphan-2",
      measuredTokens: 10,
    },
    {
      source: "synthetic-suite",
      id: "orphan-conflict",
      revision: "r1",
      observationId: "o-orphan-2",
      measuredTokens: 12,
    },
  ];

  const summary = summarizeEstimatePairedCoverage(deliveries, measurements);

  assert.equal(summary.coverageStatus, "partial");
  assert.equal(summary.deliveryCount, 7);
  assert.equal(summary.measurementCount, 9);
  assert.equal(summary.sampleCount, 1);
  assert.equal(summary.unknownCount, 6);
  assert.deepEqual(summary.countsByStatus, {
    paired: 1,
    missingMeasurement: 0,
    unmatchedDelivery: 1,
    conflict: 5,
  });
  assert.deepEqual(summary.estimatedTokensByStatus, {
    paired: 2,
    missingMeasurement: 0,
    unmatchedDelivery: 2,
    conflict: 3 + 1 + 1 + 1 + 2,
  });
  assert.equal(summary.totalEstimatedTokens, 12);
  assert.equal(summary.measuredEstimatedTokens, 2);
  assert.equal(summary.unknownEstimatedTokens, 10);
  assert.equal(summary.estimatedWeightCoverage, 2 / 12);
  assert.equal(summary.measuredTokensTotal, 3);
  assert.equal(summary.totalAbsoluteError, 1);
  assert.equal(summary.meanAbsoluteError, 1);
  assert.equal(summary.unmatchedMeasurementCount, 1);
  assert.equal(summary.conflictCount, 4);
  assert.equal(summary.conflictingMeasurementOnlyKeyCount, 1);
  assert.equal(summary.unpairedKeys.length, 6);
});

test("measured zero remains distinct from missing measurement", () => {
  // Synthetic arithmetic fixture only; not empirical token accuracy data.
  const deliveries = [
    {
      source: "synthetic-zero",
      id: "measured-zero",
      revision: "r1",
      observationId: "o1",
      context: "abcd", // 1
    },
    {
      source: "synthetic-zero",
      id: "missing-null",
      revision: "r1",
      observationId: "o2",
      context: "abcdefgh", // 2
    },
    {
      source: "synthetic-zero",
      id: "missing-undefined",
      revision: "r1",
      observationId: "o3",
      context: "abcdefghijkl", // 3
    },
  ];
  const measurements = [
    {
      source: "synthetic-zero",
      id: "measured-zero",
      revision: "r1",
      observationId: "o1",
      measuredTokens: 0,
    },
    {
      source: "synthetic-zero",
      id: "missing-null",
      revision: "r1",
      observationId: "o2",
      measuredTokens: null,
    },
    {
      source: "synthetic-zero",
      id: "missing-undefined",
      revision: "r1",
      observationId: "o3",
    },
  ];

  const summary = summarizeEstimatePairedCoverage(deliveries, measurements);

  assert.equal(summary.coverageStatus, "partial");
  assert.equal(summary.sampleCount, 1);
  assert.equal(summary.unknownCount, 2);
  assert.deepEqual(summary.countsByStatus, {
    paired: 1,
    missingMeasurement: 2,
    unmatchedDelivery: 0,
    conflict: 0,
  });
  assert.equal(summary.measuredEstimatedTokens, 1);
  assert.equal(summary.unknownEstimatedTokens, 5);
  assert.equal(summary.totalEstimatedTokens, 6);
  assert.equal(summary.estimatedWeightCoverage, 1 / 6);
  assert.equal(summary.measuredTokensTotal, 0);
  assert.equal(summary.totalAbsoluteError, 1);
  assert.equal(summary.meanAbsoluteError, 1);
  assert.equal(summary.items[0].status, "paired");
  assert.equal(summary.items[0].measuredTokens, 0);
  assert.equal(summary.items[1].status, "missing-measurement");
  assert.equal(summary.items[1].measuredTokens, null);
  assert.equal(summary.items[2].status, "missing-measurement");
  assert.equal(summary.items[2].measuredTokens, null);
});

test("empty text produces zero-estimated-weight and stays distinct from zero-coverage", () => {
  // Synthetic arithmetic fixture only; not empirical token accuracy data.
  const zeroWeight = summarizeEstimatePairedCoverage(
    [
      {
        source: "synthetic-empty",
        id: "empty-paired",
        revision: "r1",
        observationId: "o1",
        context: "",
      },
      {
        source: "synthetic-empty",
        id: "empty-missing",
        revision: "r1",
        observationId: "o2",
        context: "",
      },
    ],
    [
      {
        source: "synthetic-empty",
        id: "empty-paired",
        revision: "r1",
        observationId: "o1",
        measuredTokens: 0,
      },
      {
        source: "synthetic-empty",
        id: "empty-missing",
        revision: "r1",
        observationId: "o2",
        measuredTokens: null,
      },
    ],
  );

  assert.equal(zeroWeight.coverageStatus, "zero-estimated-weight");
  assert.equal(zeroWeight.estimatedWeightCoverage, null);
  assert.equal(zeroWeight.sampleCount, 1);
  assert.equal(zeroWeight.unknownCount, 1);
  assert.equal(zeroWeight.totalEstimatedTokens, 0);
  assert.equal(zeroWeight.measuredEstimatedTokens, 0);
  assert.equal(zeroWeight.unknownEstimatedTokens, 0);
  assert.equal(zeroWeight.measuredTokensTotal, 0);
  assert.equal(zeroWeight.totalAbsoluteError, 0);
  assert.equal(zeroWeight.meanAbsoluteError, 0);

  const zeroCoverage = summarizeEstimatePairedCoverage(
    [
      {
        source: "synthetic-empty",
        id: "empty-paired",
        revision: "r1",
        observationId: "o1",
        context: "",
      },
      {
        source: "synthetic-empty",
        id: "non-empty-unmatched",
        revision: "r1",
        observationId: "o2",
        context: "abcd",
      },
    ],
    [
      {
        source: "synthetic-empty",
        id: "empty-paired",
        revision: "r1",
        observationId: "o1",
        measuredTokens: 0,
      },
    ],
  );

  assert.equal(zeroCoverage.coverageStatus, "zero-coverage");
  assert.equal(zeroCoverage.estimatedWeightCoverage, 0);
  assert.equal(zeroCoverage.totalEstimatedTokens, 1);
  assert.equal(zeroCoverage.measuredEstimatedTokens, 0);
  assert.equal(zeroCoverage.unknownEstimatedTokens, 1);
});

test("supplementary characters count as single Unicode code points and reconcile with independent ceilings", () => {
  // Synthetic arithmetic fixture only; not empirical token accuracy data.
  const deliveries = [
    {
      source: "synthetic-unicode",
      id: "four-emoji",
      revision: "r1",
      observationId: "o1",
      context: "😀😀😀😀", // 4 code points, 8 UTF-16 code units -> ceil(4/4) = 1
    },
    {
      source: "synthetic-unicode",
      id: "five-emoji",
      revision: "r1",
      observationId: "o2",
      context: "🚀🌟🎯🔥💡", // 5 code points, 10 UTF-16 code units -> ceil(5/4) = 2
    },
    {
      source: "synthetic-unicode",
      id: "mixed-empty",
      revision: "r1",
      observationId: "o3",
      context: "", // 0 code points -> 0
    },
    {
      source: "synthetic-unicode",
      id: "unmatched-unicode",
      revision: "r1",
      observationId: "o4",
      context: "a😀b😀c", // 5 code points -> 2
    },
  ];
  const measurements = [
    {
      source: "synthetic-unicode",
      id: "four-emoji",
      revision: "r1",
      observationId: "o1",
      measuredTokens: 2,
    },
    {
      source: "synthetic-unicode",
      id: "five-emoji",
      revision: "r1",
      observationId: "o2",
      measuredTokens: 2,
    },
    {
      source: "synthetic-unicode",
      id: "mixed-empty",
      revision: "r1",
      observationId: "o3",
      measuredTokens: 0,
    },
  ];

  const summary = summarizeEstimatePairedCoverage(deliveries, measurements);

  const expectedCeilings = deliveries.map((d) =>
    independentCeilEstimate(d.context),
  );
  const expectedTotal = expectedCeilings.reduce((acc, value) => acc + value, 0);
  const expectedPaired =
    expectedCeilings[0] + expectedCeilings[1] + expectedCeilings[2];
  const expectedUnmatched = expectedCeilings[3];

  assert.deepEqual(expectedCeilings, [1, 2, 0, 2]);
  assert.equal(summary.totalEstimatedTokens, expectedTotal);
  assert.equal(summary.measuredEstimatedTokens, expectedPaired);
  assert.equal(summary.unknownEstimatedTokens, expectedUnmatched);
  assert.equal(summary.estimatedTokensByStatus.paired, expectedPaired);
  assert.equal(
    summary.estimatedTokensByStatus.unmatchedDelivery,
    expectedUnmatched,
  );
  assert.equal(
    summary.totalEstimatedTokens,
    summary.estimatedTokensByStatus.paired +
      summary.estimatedTokensByStatus.missingMeasurement +
      summary.estimatedTokensByStatus.unmatchedDelivery +
      summary.estimatedTokensByStatus.conflict,
  );
  assert.equal(summary.sampleCount, 3);
  assert.equal(summary.estimatedWeightCoverage, expectedPaired / expectedTotal);
  assert.equal(summary.measuredTokensTotal, 4);
  assert.equal(summary.totalAbsoluteError, 1);
  assert.equal(summary.meanAbsoluteError, 1 / 3);
});

test("complete coverage reports fraction 1 without exposing context text", () => {
  // Synthetic arithmetic fixture only; not empirical token accuracy data.
  const secretText = "SENTINEL_PRIVATE_CONTEXT_987654321";
  const deliveries = [
    {
      source: "synthetic-complete",
      id: "item-1",
      revision: "r1",
      observationId: "o1",
      context: secretText,
    },
  ];
  const measurements = [
    {
      source: "synthetic-complete",
      id: "item-1",
      revision: "r1",
      observationId: "o1",
      measuredTokens: 8,
    },
  ];

  const summary = summarizeEstimatePairedCoverage(deliveries, measurements);

  assert.equal(summary.coverageStatus, "complete");
  assert.equal(summary.estimatedWeightCoverage, 1);
  assert.equal(summary.sampleCount, 1);
  assert.equal(summary.unknownCount, 0);
  assert.equal(
    summary.items[0].estimatedTokens,
    independentCeilEstimate(secretText),
  );
  assert.equal(summary.items[0].measuredTokens, 8);
  assert.equal(JSON.stringify(summary).includes(secretText), false);
});

test("rejects invalid inputs without echoing context text or mutating inputs", () => {
  const secretText = "DO_NOT_ECHO_CONTEXT_VALUE";
  const deliveries = [
    {
      source: "synthetic-invalid",
      id: "item-1",
      revision: "r1",
      observationId: "o1",
      context: secretText,
    },
  ];
  const invalidMeasurements = [
    {
      source: "synthetic-invalid",
      id: "item-1",
      revision: "r1",
      observationId: "o1",
      measuredTokens: -1,
    },
  ];

  assert.throws(() => summarizeEstimatePairedCoverage(null, []), TypeError);
  assert.throws(() => summarizeEstimatePairedCoverage([], null), TypeError);
  assert.throws(
    () => summarizeEstimatePairedCoverage(deliveries, invalidMeasurements),
    (error) => {
      assert.ok(error instanceof RangeError);
      assert.equal(error.message.includes(secretText), false);
      return true;
    },
  );
  assert.throws(
    () =>
      summarizeEstimatePairedCoverage(
        [
          {
            source: "synthetic-invalid",
            id: "   ",
            revision: "r1",
            observationId: "o1",
            context: secretText,
          },
        ],
        [],
      ),
    (error) => {
      assert.ok(error instanceof TypeError);
      assert.equal(error.message.includes(secretText), false);
      return true;
    },
  );

  // Inputs remain unmodified after valid execution.
  const validMeasurements = [
    {
      source: "synthetic-invalid",
      id: "item-1",
      revision: "r1",
      observationId: "o1",
      measuredTokens: 6,
    },
  ];
  const deliveriesSnapshot = structuredClone(deliveries);
  const measurementsSnapshot = structuredClone(validMeasurements);
  const summary = summarizeEstimatePairedCoverage(
    deliveries,
    validMeasurements,
  );
  assert.equal(summary.sampleCount, 1);
  assert.deepEqual(deliveries, deliveriesSnapshot);
  assert.deepEqual(validMeasurements, measurementsSnapshot);
});
