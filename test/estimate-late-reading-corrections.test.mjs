import test from "node:test";
import assert from "node:assert/strict";
import { analyzeLateReadingCorrections } from "../packages/core/src/estimate-late-reading-corrections.ts";
import { pairEstimateMeasurements } from "../packages/core/src/estimate-measurement-pairing.ts";

test("empty batches produce zeroed reconciliation with no changes", () => {
  const report = analyzeLateReadingCorrections([], [], []);

  assert.equal(report.becameMeasurable.length, 0);
  assert.equal(report.becameDisputed.length, 0);
  assert.equal(report.unpairedBecameConflicting.length, 0);
  assert.equal(report.unmatchedBecameMissing.length, 0);
  assert.equal(report.confirmedReadings.length, 0);
  assert.equal(report.unmatchedMeasurementChanges.length, 0);
  assert.deepEqual(report.before, pairEstimateMeasurements([], []));
  assert.deepEqual(report.after, pairEstimateMeasurements([], []));
  assert.equal(report.reconciliation.reconciled, true);
  assert.equal(report.reconciliation.sampleCountBefore, 0);
  assert.equal(report.reconciliation.sampleCountDelta, 0);
  assert.equal(report.reconciliation.sampleCountAfter, 0);
  assert.equal(report.reconciliation.totalAbsoluteErrorBefore, 0);
  assert.equal(report.reconciliation.totalAbsoluteErrorDelta, 0);
  assert.equal(report.reconciliation.totalAbsoluteErrorAfter, 0);
  assert.equal(report.reconciliation.meanAbsoluteErrorBefore, null);
  assert.equal(report.reconciliation.meanAbsoluteErrorAfter, null);
  assert.equal(report.reconciliation.lateMeasurementCount, 0);
  assert.match(report.syntheticNote, /synthetic/i);
});

test("late readings make unmatched deliveries measurable and dispute earlier measurements", () => {
  const contextA = "synthetic-secret-context-alpha!!"; // 32 chars -> 8 est
  const contextB = "synthetic-secret-context-beta!!!"; // 32 chars -> 8 est
  const contextC = "synthetic-secret-context-gamma!!"; // 32 chars -> 8 est

  const deliveries = [
    {
      source: "synthetic:tools",
      id: "tool-a",
      revision: "rev-1",
      observationId: "obs-1",
      context: contextA,
    },
    {
      source: "synthetic:tools",
      id: "tool-b",
      revision: "rev-1",
      observationId: "obs-2",
      context: contextB,
    },
    {
      source: "synthetic:tools",
      id: "tool-c",
      revision: "rev-1",
      observationId: "obs-3",
      context: contextC,
    },
  ];

  const initialMeasurements = [
    {
      source: "synthetic:tools",
      id: "tool-a",
      revision: "rev-1",
      observationId: "obs-1",
      measuredTokens: 6, // est 8 -> signed +2, abs 2
    },
    {
      source: "synthetic:tools",
      id: "tool-c",
      revision: "rev-1",
      observationId: "obs-3",
      measuredTokens: 11, // est 8 -> signed -3, abs 3
    },
  ];

  const lateMeasurements = [
    {
      source: "synthetic:tools",
      id: "tool-b",
      revision: "rev-1",
      observationId: "obs-2",
      measuredTokens: 5, // becomes measurable: est 8 -> signed +3, abs 3
    },
    {
      source: "synthetic:tools",
      id: "tool-a",
      revision: "rev-1",
      observationId: "obs-1",
      measuredTokens: 9, // conflicts with 6 -> becomes disputed: sample -1, abs -2
    },
  ];

  const report = analyzeLateReadingCorrections(
    deliveries,
    initialMeasurements,
    lateMeasurements,
  );

  // Verify exact delegation to pairEstimateMeasurements before and after
  assert.deepEqual(
    report.before,
    pairEstimateMeasurements(deliveries, initialMeasurements),
  );
  assert.deepEqual(
    report.after,
    pairEstimateMeasurements(deliveries, [
      ...initialMeasurements,
      ...lateMeasurements,
    ]),
  );

  assert.deepEqual(report.becameMeasurable, [
    {
      source: "synthetic:tools",
      id: "tool-b",
      revision: "rev-1",
      observationId: "obs-2",
      previousStatus: "unmatched-delivery",
      nextStatus: "paired",
      estimatedTokens: 8,
      previousMeasuredTokens: null,
      measuredTokens: 5,
      signedError: 3,
      absoluteError: 3,
      sampleCountDelta: 1,
      totalAbsoluteErrorDelta: 3,
    },
  ]);

  assert.deepEqual(report.becameDisputed, [
    {
      source: "synthetic:tools",
      id: "tool-a",
      revision: "rev-1",
      observationId: "obs-1",
      previousStatus: "paired",
      nextStatus: "conflict",
      conflictReason: "conflicting-measurements",
      estimatedTokens: 8,
      previousMeasuredTokens: 6,
      previousSignedError: 2,
      previousAbsoluteError: 2,
      distinctMeasuredTokens: [6, 9],
      deliveryCount: 1,
      measurementCount: 2,
      sampleCountDelta: -1,
      totalAbsoluteErrorDelta: -2,
    },
  ]);

  assert.equal(report.reconciliation.reconciled, true);
  assert.equal(report.reconciliation.sampleCountBefore, 2);
  assert.equal(report.reconciliation.sampleCountDeltaFromMeasurable, 1);
  assert.equal(report.reconciliation.sampleCountDeltaFromDisputed, -1);
  assert.equal(report.reconciliation.sampleCountDelta, 0);
  assert.equal(report.reconciliation.sampleCountAfter, 2);
  assert.equal(report.reconciliation.totalAbsoluteErrorBefore, 5);
  assert.equal(report.reconciliation.totalAbsoluteErrorDeltaFromMeasurable, 3);
  assert.equal(report.reconciliation.totalAbsoluteErrorDeltaFromDisputed, -2);
  assert.equal(report.reconciliation.totalAbsoluteErrorDelta, 1);
  assert.equal(report.reconciliation.totalAbsoluteErrorAfter, 6);
  assert.equal(report.reconciliation.meanAbsoluteErrorBefore, 2.5);
  assert.equal(report.reconciliation.meanAbsoluteErrorAfter, 3);
  assert.equal(report.reconciliation.unmatchedDeliveryCountBefore, 1);
  assert.equal(report.reconciliation.unmatchedDeliveryCountDelta, -1);
  assert.equal(report.reconciliation.unmatchedDeliveryCountAfter, 0);
  assert.equal(report.reconciliation.conflictingDeliveryCountBefore, 0);
  assert.equal(report.reconciliation.conflictingDeliveryCountDelta, 1);
  assert.equal(report.reconciliation.conflictingDeliveryCountAfter, 1);
  assert.equal(report.reconciliation.conflictCountBefore, 0);
  assert.equal(report.reconciliation.conflictCountDelta, 1);
  assert.equal(report.reconciliation.conflictCountAfter, 1);

  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes(contextA), false);
  assert.equal(serialized.includes(contextB), false);
  assert.equal(serialized.includes(contextC), false);
  assert.equal(serialized.includes('"context"'), false);
});

test("repeated identical readings stay distinct from conflicting counts", () => {
  const deliveries = [
    {
      source: "synthetic:skills",
      id: "skill-same",
      revision: "rev-1",
      observationId: "obs-1",
      context: "abcdefgh", // 8 chars -> 2 est
    },
    {
      source: "synthetic:skills",
      id: "skill-missing",
      revision: "rev-1",
      observationId: "obs-2",
      context: "abcdefgh", // 8 chars -> 2 est
    },
    {
      source: "synthetic:skills",
      id: "skill-conflict",
      revision: "rev-1",
      observationId: "obs-3",
      context: "abcdefgh", // 8 chars -> 2 est
    },
  ];

  const initialMeasurements = [
    {
      source: "synthetic:skills",
      id: "skill-same",
      revision: "rev-1",
      observationId: "obs-1",
      measuredTokens: 4,
    },
    {
      source: "synthetic:skills",
      id: "skill-missing",
      revision: "rev-1",
      observationId: "obs-2",
      measuredTokens: null,
    },
    {
      source: "synthetic:skills",
      id: "skill-conflict",
      revision: "rev-1",
      observationId: "obs-3",
      measuredTokens: 4,
    },
  ];

  const lateMeasurements = [
    {
      source: "synthetic:skills",
      id: "skill-same",
      revision: "rev-1",
      observationId: "obs-1",
      measuredTokens: 4, // identical repeat -> confirmed, NOT disputed
    },
    {
      source: "synthetic:skills",
      id: "skill-missing",
      revision: "rev-1",
      observationId: "obs-2",
      measuredTokens: undefined, // normalized to null -> identical missing repeat
    },
    {
      source: "synthetic:skills",
      id: "skill-conflict",
      revision: "rev-1",
      observationId: "obs-3",
      measuredTokens: 5, // different count -> disputed
    },
  ];

  const report = analyzeLateReadingCorrections(
    deliveries,
    initialMeasurements,
    lateMeasurements,
  );

  assert.equal(report.becameMeasurable.length, 0);
  assert.equal(report.becameDisputed.length, 1);
  assert.equal(report.becameDisputed[0].id, "skill-conflict");
  assert.deepEqual(report.becameDisputed[0].distinctMeasuredTokens, [4, 5]);

  assert.deepEqual(report.confirmedReadings, [
    {
      source: "synthetic:skills",
      id: "skill-same",
      revision: "rev-1",
      observationId: "obs-1",
      status: "paired",
      previousMeasurementCount: 1,
      nextMeasurementCount: 2,
      addedReadingCount: 1,
      measuredTokens: 4,
      sampleCountDelta: 0,
      totalAbsoluteErrorDelta: 0,
    },
    {
      source: "synthetic:skills",
      id: "skill-missing",
      revision: "rev-1",
      observationId: "obs-2",
      status: "missing-measurement",
      previousMeasurementCount: 1,
      nextMeasurementCount: 2,
      addedReadingCount: 1,
      measuredTokens: null,
      sampleCountDelta: 0,
      totalAbsoluteErrorDelta: 0,
    },
  ]);

  assert.equal(report.reconciliation.reconciled, true);
  assert.equal(report.reconciliation.sampleCountBefore, 2);
  assert.equal(report.reconciliation.sampleCountAfter, 1);
  assert.equal(report.reconciliation.sampleCountDelta, -1);
  assert.equal(report.reconciliation.totalAbsoluteErrorBefore, 4);
  assert.equal(report.reconciliation.totalAbsoluteErrorAfter, 2);
  assert.equal(report.reconciliation.totalAbsoluteErrorDelta, -2);
  assert.equal(report.reconciliation.missingMeasurementCountBefore, 1);
  assert.equal(report.reconciliation.missingMeasurementCountAfter, 1);
  assert.equal(report.reconciliation.conflictCountBefore, 0);
  assert.equal(report.reconciliation.conflictCountAfter, 1);
});

test("reconciles missing values, previously unmatched readings, and late conflicts", () => {
  const deliveries = [
    {
      source: "synthetic:tools",
      id: "missing-then-numeric",
      revision: "rev-1",
      observationId: "obs-1",
      context: "abcd", // 4 chars -> 1 est
    },
    {
      source: "synthetic:tools",
      id: "unmatched-then-missing",
      revision: "rev-1",
      observationId: "obs-2",
      context: "abcd", // 4 chars -> 1 est
    },
    {
      source: "synthetic:tools",
      id: "unmatched-then-late-conflict",
      revision: "rev-1",
      observationId: "obs-3",
      context: "abcd", // 4 chars -> 1 est
    },
  ];

  const initialMeasurements = [
    {
      source: "synthetic:tools",
      id: "missing-then-numeric",
      revision: "rev-1",
      observationId: "obs-1",
      measuredTokens: null,
    },
    {
      source: "synthetic:tools",
      id: "orphan-confirmed",
      revision: "rev-1",
      observationId: "obs-x",
      measuredTokens: 7,
    },
    {
      source: "synthetic:tools",
      id: "orphan-disputed",
      revision: "rev-1",
      observationId: "obs-y",
      measuredTokens: 3,
    },
  ];

  const lateMeasurements = [
    {
      source: "synthetic:tools",
      id: "missing-then-numeric",
      revision: "rev-1",
      observationId: "obs-1",
      measuredTokens: 4, // {null, 4} -> conflicting-measurements
    },
    {
      source: "synthetic:tools",
      id: "unmatched-then-missing",
      revision: "rev-1",
      observationId: "obs-2",
      measuredTokens: null, // unmatched-delivery -> missing-measurement
    },
    {
      source: "synthetic:tools",
      id: "unmatched-then-late-conflict",
      revision: "rev-1",
      observationId: "obs-3",
      measuredTokens: 2,
    },
    {
      source: "synthetic:tools",
      id: "unmatched-then-late-conflict",
      revision: "rev-1",
      observationId: "obs-3",
      measuredTokens: 5, // conflicts within late batch itself
    },
    {
      source: "synthetic:tools",
      id: "orphan-confirmed",
      revision: "rev-1",
      observationId: "obs-x",
      measuredTokens: 7, // repeated identical orphan
    },
    {
      source: "synthetic:tools",
      id: "orphan-disputed",
      revision: "rev-1",
      observationId: "obs-y",
      measuredTokens: null, // {3, null} -> orphan becomes conflicting
    },
    {
      source: "synthetic:tools",
      id: "orphan-new",
      revision: "rev-1",
      observationId: "obs-z",
      measuredTokens: 0, // brand new unmatched zero reading
    },
    {
      source: "synthetic:tools",
      id: "orphan-new-conflict",
      revision: "rev-1",
      observationId: "obs-w",
      measuredTokens: 1,
    },
    {
      source: "synthetic:tools",
      id: "orphan-new-conflict",
      revision: "rev-1",
      observationId: "obs-w",
      measuredTokens: 2,
    },
  ];

  const report = analyzeLateReadingCorrections(
    deliveries,
    initialMeasurements,
    lateMeasurements,
  );

  assert.equal(report.becameMeasurable.length, 0);
  assert.equal(report.becameDisputed.length, 0);

  assert.deepEqual(report.unpairedBecameConflicting, [
    {
      source: "synthetic:tools",
      id: "missing-then-numeric",
      revision: "rev-1",
      observationId: "obs-1",
      previousStatus: "missing-measurement",
      nextStatus: "conflict",
      conflictReason: "conflicting-measurements",
      estimatedTokens: 1,
      distinctMeasuredTokens: [4, null],
      deliveryCount: 1,
      measurementCount: 2,
      sampleCountDelta: 0,
      totalAbsoluteErrorDelta: 0,
    },
    {
      source: "synthetic:tools",
      id: "unmatched-then-late-conflict",
      revision: "rev-1",
      observationId: "obs-3",
      previousStatus: "unmatched-delivery",
      nextStatus: "conflict",
      conflictReason: "conflicting-measurements",
      estimatedTokens: 1,
      distinctMeasuredTokens: [2, 5],
      deliveryCount: 1,
      measurementCount: 2,
      sampleCountDelta: 0,
      totalAbsoluteErrorDelta: 0,
    },
  ]);

  assert.deepEqual(report.unmatchedBecameMissing, [
    {
      source: "synthetic:tools",
      id: "unmatched-then-missing",
      revision: "rev-1",
      observationId: "obs-2",
      previousStatus: "unmatched-delivery",
      nextStatus: "missing-measurement",
      estimatedTokens: 1,
      sampleCountDelta: 0,
      totalAbsoluteErrorDelta: 0,
    },
  ]);

  assert.deepEqual(report.unmatchedMeasurementChanges, [
    {
      source: "synthetic:tools",
      id: "orphan-confirmed",
      revision: "rev-1",
      observationId: "obs-x",
      kind: "confirmed",
      previousMeasurementStatus: "measured",
      nextMeasurementStatus: "measured",
      previousReadingCount: 1,
      nextReadingCount: 2,
      addedReadingCount: 1,
      measuredTokens: 7,
      distinctMeasuredTokens: [7],
    },
    {
      source: "synthetic:tools",
      id: "orphan-disputed",
      revision: "rev-1",
      observationId: "obs-y",
      kind: "became-conflicting",
      previousMeasurementStatus: "measured",
      nextMeasurementStatus: "conflict",
      previousReadingCount: 1,
      nextReadingCount: 2,
      addedReadingCount: 1,
      measuredTokens: null,
      distinctMeasuredTokens: [3, null],
    },
    {
      source: "synthetic:tools",
      id: "orphan-new",
      revision: "rev-1",
      observationId: "obs-z",
      kind: "added",
      previousMeasurementStatus: "absent",
      nextMeasurementStatus: "measured",
      previousReadingCount: 0,
      nextReadingCount: 1,
      addedReadingCount: 1,
      measuredTokens: 0,
      distinctMeasuredTokens: [0],
    },
    {
      source: "synthetic:tools",
      id: "orphan-new-conflict",
      revision: "rev-1",
      observationId: "obs-w",
      kind: "added",
      previousMeasurementStatus: "absent",
      nextMeasurementStatus: "conflict",
      previousReadingCount: 0,
      nextReadingCount: 2,
      addedReadingCount: 2,
      measuredTokens: null,
      distinctMeasuredTokens: [1, 2],
    },
  ]);

  assert.equal(report.reconciliation.reconciled, true);
  assert.equal(report.reconciliation.sampleCountBefore, 0);
  assert.equal(report.reconciliation.sampleCountAfter, 0);
  assert.equal(report.reconciliation.missingMeasurementCountBefore, 1);
  assert.equal(report.reconciliation.missingMeasurementCountAfter, 1);
  assert.equal(report.reconciliation.unmatchedDeliveryCountBefore, 2);
  assert.equal(report.reconciliation.unmatchedDeliveryCountAfter, 0);
  assert.equal(report.reconciliation.conflictingDeliveryCountBefore, 0);
  assert.equal(report.reconciliation.conflictingDeliveryCountAfter, 2);
  assert.equal(report.reconciliation.unmatchedMeasurementCountBefore, 2);
  assert.equal(report.reconciliation.unmatchedMeasurementCountAfter, 2);
  assert.equal(report.reconciliation.conflictCountBefore, 0);
  assert.equal(report.reconciliation.conflictCountAfter, 4);
});

test("zero counts remain distinct from missing values and -0 normalizes to 0", () => {
  const deliveries = [
    {
      source: "synthetic:tools",
      id: "zero-item",
      revision: "rev-1",
      observationId: "obs-1",
      context: "", // 0 chars -> 0 est
    },
    {
      source: "synthetic:tools",
      id: "zero-vs-missing",
      revision: "rev-1",
      observationId: "obs-2",
      context: "abcd", // 4 chars -> 1 est
    },
  ];

  const initialMeasurements = [
    {
      source: "synthetic:tools",
      id: "zero-item",
      revision: "rev-1",
      observationId: "obs-1",
      measuredTokens: 0,
    },
    {
      source: "synthetic:tools",
      id: "zero-vs-missing",
      revision: "rev-1",
      observationId: "obs-2",
      measuredTokens: 0,
    },
  ];

  const lateMeasurements = [
    {
      source: "synthetic:tools",
      id: "zero-item",
      revision: "rev-1",
      observationId: "obs-1",
      measuredTokens: -0, // normalizes to 0 -> identical repeat
    },
    {
      source: "synthetic:tools",
      id: "zero-vs-missing",
      revision: "rev-1",
      observationId: "obs-2",
      measuredTokens: null, // 0 vs null -> conflict
    },
  ];

  const report = analyzeLateReadingCorrections(
    deliveries,
    initialMeasurements,
    lateMeasurements,
  );

  assert.equal(report.becameDisputed.length, 1);
  assert.equal(report.becameDisputed[0].id, "zero-vs-missing");
  assert.equal(report.becameDisputed[0].previousMeasuredTokens, 0);
  assert.equal(report.becameDisputed[0].previousAbsoluteError, 1);
  assert.equal(report.becameDisputed[0].totalAbsoluteErrorDelta, -1);
  assert.deepEqual(report.becameDisputed[0].distinctMeasuredTokens, [0, null]);

  assert.equal(report.confirmedReadings.length, 1);
  assert.equal(report.confirmedReadings[0].id, "zero-item");
  assert.equal(Object.is(report.confirmedReadings[0].measuredTokens, 0), true);

  assert.equal(report.reconciliation.reconciled, true);
  assert.equal(report.reconciliation.sampleCountBefore, 2);
  assert.equal(report.reconciliation.sampleCountAfter, 1);
  assert.equal(report.reconciliation.totalAbsoluteErrorBefore, 1);
  assert.equal(report.reconciliation.totalAbsoluteErrorAfter, 0);
  assert.equal(report.reconciliation.meanAbsoluteErrorAfter, 0);
});

test("reordered batches produce identical final pairing and reconciliation", () => {
  const deliveries = [
    {
      source: "synthetic:tools",
      id: "alpha",
      revision: "rev-1",
      observationId: "obs-1",
      context: "abcdefgh", // 2 est
    },
    {
      source: "synthetic:tools",
      id: "beta",
      revision: "rev-1",
      observationId: "obs-2",
      context: "abcdefghijkl", // 3 est
    },
    {
      source: "synthetic:tools",
      id: "gamma",
      revision: "rev-1",
      observationId: "obs-3",
      context: "abcd", // 1 est
    },
  ];

  const initialMeasurements = [
    {
      source: "synthetic:tools",
      id: "alpha",
      revision: "rev-1",
      observationId: "obs-1",
      measuredTokens: 4,
    },
    {
      source: "synthetic:tools",
      id: "beta",
      revision: "rev-1",
      observationId: "obs-2",
      measuredTokens: 5,
    },
  ];

  const lateBatchForward = [
    {
      source: "synthetic:tools",
      id: "gamma",
      revision: "rev-1",
      observationId: "obs-3",
      measuredTokens: 3,
    },
    {
      source: "synthetic:tools",
      id: "alpha",
      revision: "rev-1",
      observationId: "obs-1",
      measuredTokens: 6,
    },
    {
      source: "synthetic:tools",
      id: "beta",
      revision: "rev-1",
      observationId: "obs-2",
      measuredTokens: 5,
    },
    {
      source: "synthetic:tools",
      id: "orphan",
      revision: "rev-1",
      observationId: "obs-9",
      measuredTokens: 8,
    },
  ];

  const lateBatchReversed = [...lateBatchForward].reverse();

  const forward = analyzeLateReadingCorrections(
    deliveries,
    initialMeasurements,
    lateBatchForward,
  );
  const reversed = analyzeLateReadingCorrections(
    deliveries,
    initialMeasurements,
    lateBatchReversed,
  );

  assert.deepEqual(reversed.after, forward.after);
  assert.deepEqual(reversed.becameMeasurable, forward.becameMeasurable);
  assert.deepEqual(reversed.becameDisputed, forward.becameDisputed);
  assert.deepEqual(reversed.confirmedReadings, forward.confirmedReadings);
  assert.deepEqual(
    reversed.unmatchedMeasurementChanges,
    forward.unmatchedMeasurementChanges,
  );
  assert.deepEqual(reversed.reconciliation, forward.reconciliation);
});

test("duplicate deliveries stay excluded and never become measurable or disputed", () => {
  const deliveries = [
    {
      source: "synthetic:tools",
      id: "dup-same",
      revision: "rev-1",
      observationId: "obs-1",
      context: "abcd",
    },
    {
      source: "synthetic:tools",
      id: "dup-same",
      revision: "rev-1",
      observationId: "obs-1",
      context: "abcd",
    },
    {
      source: "synthetic:tools",
      id: "dup-diff",
      revision: "rev-1",
      observationId: "obs-2",
      context: "abcd",
    },
    {
      source: "synthetic:tools",
      id: "dup-diff",
      revision: "rev-1",
      observationId: "obs-2",
      context: "abcdefgh",
    },
  ];

  const initialMeasurements = [
    {
      source: "synthetic:tools",
      id: "dup-same",
      revision: "rev-1",
      observationId: "obs-1",
      measuredTokens: 2,
    },
  ];

  const lateMeasurements = [
    {
      source: "synthetic:tools",
      id: "dup-same",
      revision: "rev-1",
      observationId: "obs-1",
      measuredTokens: 9, // upgrades duplicate-delivery to conflicting-measurements, still conflict
    },
    {
      source: "synthetic:tools",
      id: "dup-diff",
      revision: "rev-1",
      observationId: "obs-2",
      measuredTokens: 2, // stays conflicting-deliveries
    },
  ];

  const report = analyzeLateReadingCorrections(
    deliveries,
    initialMeasurements,
    lateMeasurements,
  );

  assert.equal(report.becameMeasurable.length, 0);
  assert.equal(report.becameDisputed.length, 0);
  assert.equal(report.unpairedBecameConflicting.length, 0);
  assert.equal(report.confirmedReadings.length, 0);
  assert.equal(report.unmatchedMeasurementChanges.length, 0);
  assert.equal(report.before.conflictingDeliveryCount, 4);
  assert.equal(report.after.conflictingDeliveryCount, 4);
  assert.equal(report.reconciliation.reconciled, true);
  assert.equal(report.reconciliation.sampleCountBefore, 0);
  assert.equal(report.reconciliation.sampleCountAfter, 0);
  assert.equal(report.reconciliation.totalAbsoluteErrorBefore, 0);
  assert.equal(report.reconciliation.totalAbsoluteErrorAfter, 0);
  assert.equal(
    report.after.items[0].conflictReason,
    "conflicting-measurements",
  );
  assert.equal(report.after.items[2].conflictReason, "conflicting-deliveries");
});

test("reused item IDs across revisions remain isolated", () => {
  const deliveries = [
    {
      source: "synthetic:skills",
      id: "shared-item",
      revision: "rev-1",
      observationId: "obs-1",
      context: "abcdefgh", // 2 est
    },
    {
      source: "synthetic:skills",
      id: "shared-item",
      revision: "rev-2",
      observationId: "obs-1",
      context: "abcdefghijkl", // 3 est
    },
  ];

  const initialMeasurements = [
    {
      source: "synthetic:skills",
      id: "shared-item",
      revision: "rev-1",
      observationId: "obs-1",
      measuredTokens: 4, // rev-1 paired: est 2, abs 2
    },
  ];

  const lateMeasurements = [
    {
      source: "synthetic:skills",
      id: "shared-item",
      revision: "rev-2",
      observationId: "obs-1",
      measuredTokens: 2, // rev-2 becomes measurable: est 3, abs 1; must NOT conflict with rev-1
    },
  ];

  const report = analyzeLateReadingCorrections(
    deliveries,
    initialMeasurements,
    lateMeasurements,
  );

  assert.equal(report.becameDisputed.length, 0);
  assert.equal(report.becameMeasurable.length, 1);
  assert.equal(report.becameMeasurable[0].revision, "rev-2");
  assert.equal(report.becameMeasurable[0].measuredTokens, 2);
  assert.equal(report.becameMeasurable[0].signedError, 1);
  assert.equal(report.becameMeasurable[0].absoluteError, 1);
  assert.equal(report.reconciliation.reconciled, true);
  assert.equal(report.reconciliation.sampleCountBefore, 1);
  assert.equal(report.reconciliation.sampleCountAfter, 2);
  assert.equal(report.reconciliation.totalAbsoluteErrorBefore, 2);
  assert.equal(report.reconciliation.totalAbsoluteErrorAfter, 3);
  assert.equal(report.reconciliation.conflictCountAfter, 0);
});

test("invalid inputs throw without mutating inputs", () => {
  const deliveries = [
    {
      source: "synthetic:tools",
      id: "tool-1",
      revision: "rev-1",
      observationId: "obs-1",
      context: "sensitive-input-context",
    },
  ];
  const initialMeasurements = [
    {
      source: "synthetic:tools",
      id: "tool-1",
      revision: "rev-1",
      observationId: "obs-1",
      measuredTokens: 2,
    },
  ];

  assert.throws(
    () => analyzeLateReadingCorrections(null, initialMeasurements, []),
    TypeError,
  );
  assert.throws(
    () => analyzeLateReadingCorrections(deliveries, null, []),
    TypeError,
  );
  assert.throws(
    () => analyzeLateReadingCorrections(deliveries, initialMeasurements, null),
    TypeError,
  );
  assert.throws(
    () =>
      analyzeLateReadingCorrections(deliveries, initialMeasurements, [
        {
          source: "synthetic:tools",
          id: "tool-1",
          revision: "rev-1",
          observationId: "obs-1",
          measuredTokens: -1,
        },
      ]),
    (error) => {
      assert.ok(error instanceof RangeError);
      assert.equal(error.message.includes("sensitive-input-context"), false);
      return true;
    },
  );
  assert.equal(initialMeasurements.length, 1);
});
