import test from "node:test";
import assert from "node:assert/strict";
import { analyzeEstimateReadingWithdrawals } from "../packages/core/src/estimate-reading-withdrawals.ts";
import { pairEstimateMeasurements } from "../packages/core/src/estimate-measurement-pairing.ts";

const delivery = (
  source,
  id,
  revision,
  observationId,
  context = "abcdefgh",
) => ({
  source,
  id,
  revision,
  observationId,
  context,
});

const reading = (source, id, revision, observationId, measuredTokens) => ({
  source,
  id,
  revision,
  observationId,
  measuredTokens,
});

test("compares complete snapshots and reconciles lost and recovered evidence", () => {
  const deliveries = [
    delivery("synthetic:a", "lost", "r1", "o1"),
    delivery("synthetic:a", "zero", "r1", "o2"),
    delivery("synthetic:b", "resolved", "r1", "o3"),
    delivery("synthetic:b", "same-id", "r1", "o4"),
    delivery("synthetic:b", "same-id", "r2", "o4"),
    delivery("synthetic:b", "absent", "r1", "o5"),
    delivery("synthetic:b", "missing", "r1", "o6"),
    delivery("synthetic:b", "unmatched", "r1", "o7"),
  ];
  const previousReadings = [
    reading("synthetic:a", "lost", "r1", "o1", 3),
    reading("synthetic:a", "zero", "r1", "o2", 0),
    reading("synthetic:b", "resolved", "r1", "o3", 2),
    reading("synthetic:b", "resolved", "r1", "o3", 5),
    reading("synthetic:b", "same-id", "r1", "o4", 1),
    reading("synthetic:b", "missing", "r1", "o6", null),
  ];
  const nextReadings = [
    reading("synthetic:a", "lost", "r1", "o1", null),
    reading("synthetic:a", "zero", "r1", "o2", 0),
    reading("synthetic:b", "resolved", "r1", "o3", 2),
    reading("synthetic:b", "same-id", "r2", "o4", 4),
    reading("synthetic:b", "missing", "r1", "o6", 2),
    reading("synthetic:b", "unmatched", "r1", "o7", 3),
  ];

  const report = analyzeEstimateReadingWithdrawals(
    deliveries,
    previousReadings,
    nextReadings,
  );

  assert.deepEqual(
    report.previous,
    pairEstimateMeasurements(deliveries, previousReadings),
  );
  assert.deepEqual(
    report.next,
    pairEstimateMeasurements(deliveries, nextReadings),
  );
  assert.deepEqual(
    report.lostEvidence.map(
      ({ id, previousStatus, nextStatus, previousMeasuredTokens }) => ({
        id,
        previousStatus,
        nextStatus,
        previousMeasuredTokens,
      }),
    ),
    [
      {
        id: "lost",
        previousStatus: "paired",
        nextStatus: "missing-measurement",
        previousMeasuredTokens: 3,
      },
      {
        id: "same-id",
        previousStatus: "paired",
        nextStatus: "unmatched-delivery",
        previousMeasuredTokens: 1,
      },
    ],
  );
  assert.deepEqual(
    report.becameMeasurable.map(
      ({ id, revision, previousStatus, measuredTokens, absoluteError }) => ({
        id,
        revision,
        previousStatus,
        measuredTokens,
        absoluteError,
      }),
    ),
    [
      {
        id: "resolved",
        revision: "r1",
        previousStatus: "conflict",
        measuredTokens: 2,
        absoluteError: 0,
      },
      {
        id: "same-id",
        revision: "r2",
        previousStatus: "unmatched-delivery",
        measuredTokens: 4,
        absoluteError: 2,
      },
      {
        id: "missing",
        revision: "r1",
        previousStatus: "missing-measurement",
        measuredTokens: 2,
        absoluteError: 0,
      },
      {
        id: "unmatched",
        revision: "r1",
        previousStatus: "unmatched-delivery",
        measuredTokens: 3,
        absoluteError: 1,
      },
    ],
  );
  assert.equal(report.previous.items[1].measuredTokens, 0);
  assert.equal(report.next.items[1].measuredTokens, 0);
  assert.equal(report.reconciliation.sampleCountBefore, 3);
  assert.equal(report.reconciliation.sampleCountDelta, 2);
  assert.equal(report.reconciliation.sampleCountAfter, 5);
  assert.equal(report.reconciliation.totalAbsoluteErrorBefore, 4);
  assert.equal(report.reconciliation.totalAbsoluteErrorDelta, 1);
  assert.equal(report.reconciliation.totalAbsoluteErrorAfter, 5);
  assert.equal(report.reconciliation.reconciled, true);
  assert.deepEqual(report.bySource, [
    {
      source: "synthetic:a",
      sampleCountBefore: 2,
      sampleCountDelta: -1,
      sampleCountAfter: 1,
      totalAbsoluteErrorBefore: 3,
      totalAbsoluteErrorDelta: -1,
      totalAbsoluteErrorAfter: 2,
    },
    {
      source: "synthetic:b",
      sampleCountBefore: 1,
      sampleCountDelta: 3,
      sampleCountAfter: 4,
      totalAbsoluteErrorBefore: 1,
      totalAbsoluteErrorDelta: 2,
      totalAbsoluteErrorAfter: 3,
    },
  ]);

  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes('"context"'), false);
  assert.equal(serialized.includes("abcdefgh"), false);
});

test("identical duplicate readings remain usable and unchanged sources are reconciled", () => {
  const deliveries = [delivery("synthetic", "duplicate", "r1", "o1")];
  const readings = [
    reading("synthetic", "duplicate", "r1", "o1", 2),
    reading("synthetic", "duplicate", "r1", "o1", 2),
  ];
  const report = analyzeEstimateReadingWithdrawals(
    deliveries,
    readings,
    readings,
  );

  assert.equal(report.previous.items[0].status, "paired");
  assert.deepEqual(report.lostEvidence, []);
  assert.deepEqual(report.becameMeasurable, []);
  assert.equal(report.reconciliation.measurementCountDelta, 0);
  assert.equal(report.reconciliation.reconciled, true);
});

test("rejects malformed snapshots through the pairing boundary", () => {
  assert.throws(
    () => analyzeEstimateReadingWithdrawals([], null, []),
    TypeError,
  );
  assert.throws(
    () => analyzeEstimateReadingWithdrawals([], [], [{ source: "x" }]),
    TypeError,
  );
});
