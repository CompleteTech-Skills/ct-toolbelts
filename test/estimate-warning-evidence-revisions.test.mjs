import test from "node:test";
import assert from "node:assert/strict";
import { analyzeEstimateWarningEvidenceRevisions } from "../packages/core/src/estimate-warning-evidence-revisions.ts";

const delivery = (source, id, context) => ({
  source,
  id,
  revision: "r1",
  observationId: `obs-${id}`,
  context,
});
const reading = (source, id, measuredTokens) => ({
  source,
  id,
  revision: "r1",
  observationId: `obs-${id}`,
  measuredTokens,
});
const score = { totalContext: 100 };

test("tracks an early withdrawal, an unresolved repeat, and later unrelated corrections", () => {
  const deliveries = [
    delivery("source:a", "first", "x".repeat(100)),
    delivery("source:b", "first", "x".repeat(100)),
    delivery("source:a", "repeat", "x".repeat(100)),
    delivery("source:a", "later", "x".repeat(100)),
  ];
  const before = [
    reading("source:a", "first", 0),
    reading("source:b", "first", 100),
    reading("source:a", "repeat", 100),
    reading("source:a", "later", 0),
  ];
  const after = [
    reading("source:a", "first", null),
    reading("source:b", "first", 100),
    reading("source:a", "repeat", 100),
    reading("source:a", "repeat", 200),
    reading("source:a", "later", 100),
  ];

  const result = analyzeEstimateWarningEvidenceRevisions({
    deliveries,
    previousReadings: before,
    nextReadings: after,
    score,
    thresholds: [25, 50],
  });

  assert.deepEqual(
    result.revisions.map(({ id, deliveryIndex }) => [id, deliveryIndex]),
    [
      ["first", 1],
      ["repeat", 3],
      ["later", 4],
    ],
  );
  assert.equal(result.revisions[0].estimatedTokens, 25);
  assert.equal(result.revisions[0].nextStatus, "missing-measurement");
  assert.deepEqual(result.thresholds[0].measuredBefore, {
    status: "reached",
    firstStep: 2,
  });
  assert.deepEqual(result.thresholds[0].measuredAfter, {
    status: "incomplete-prefix",
    firstStep: null,
    incompleteAtStep: 1,
  });
  assert.equal(result.thresholds[0].change, "became-indeterminate");
  assert.deepEqual(
    result.thresholds[0].revisions.map(({ id, relevance }) => [id, relevance]),
    [
      ["first", "up-to-crossing"],
      ["repeat", "after-crossing"],
      ["later", "after-crossing"],
    ],
  );
  assert.equal(result.thresholds[1].change, "became-indeterminate");
  assert.equal(result.withdrawalAnalysis.reconciliation.reconciled, true);
  assert.match(result.syntheticNote, /Synthetic data/);
});

test("shows a crossing move and a crossing becoming supportable again", () => {
  const deliveries = [
    delivery("source", "a", "x".repeat(40)),
    delivery("source", "b", "x".repeat(40)),
  ];
  const result = analyzeEstimateWarningEvidenceRevisions({
    deliveries,
    previousReadings: [reading("source", "a", 0), reading("source", "b", 100)],
    nextReadings: [reading("source", "a", 100), reading("source", "b", 100)],
    score,
    thresholds: [25],
  });
  assert.equal(result.thresholds[0].change, "moved");
  assert.equal(result.thresholds[0].measuredBefore.firstStep, 2);
  assert.equal(result.thresholds[0].measuredAfter.firstStep, 1);

  const recovered = analyzeEstimateWarningEvidenceRevisions({
    deliveries,
    previousReadings: [
      reading("source", "a", null),
      reading("source", "b", 100),
    ],
    nextReadings: [reading("source", "a", 100), reading("source", "b", 100)],
    score,
    thresholds: [25],
  });
  assert.equal(recovered.thresholds[0].change, "supportable-again");
  assert.equal(recovered.thresholds[0].measuredAfter.firstStep, 1);
});

test("labels lost, newly known absent, and newly appeared crossings", () => {
  const deliveries = [
    delivery("source", "a", "x".repeat(40)),
    delivery("source", "b", "x".repeat(40)),
  ];
  const cases = [
    {
      before: [reading("source", "a", 100), reading("source", "b", 0)],
      after: [reading("source", "a", 0), reading("source", "b", 0)],
      change: "crossing-lost",
    },
    {
      before: [reading("source", "a", null), reading("source", "b", 0)],
      after: [reading("source", "a", 0), reading("source", "b", 0)],
      change: "became-unreached",
    },
    {
      before: [reading("source", "a", 0), reading("source", "b", 0)],
      after: [reading("source", "a", 100), reading("source", "b", 0)],
      change: "crossing-appeared",
    },
  ];

  for (const { before, after, change } of cases) {
    const result = analyzeEstimateWarningEvidenceRevisions({
      deliveries,
      previousReadings: before,
      nextReadings: after,
      score,
      thresholds: [25],
    });
    assert.equal(result.thresholds[0].change, change);
  }
});
