import test from "node:test";
import assert from "node:assert/strict";
import { analyzeEstimateWarningEvidenceRevisions } from "../packages/core/src/estimate-warning-evidence-revisions.ts";
import { pairEstimateMeasurements } from "../packages/core/src/estimate-measurement-pairing.ts";
import { summarizeEstimateMeasurementCoverage } from "../packages/core/src/estimate-measurement-coverage.ts";

const source = "synthetic:arithmetic-example";
const observation = (id, context) => ({
  source,
  id,
  revision: "revision-1",
  observationId: `observation-${id}`,
  context,
});
const reading = (id, measuredTokens) => ({
  source,
  id,
  revision: "revision-1",
  observationId: `observation-${id}`,
  measuredTokens,
});
const estimatedTokens = (text) => Math.ceil([...text].length / 4);

test("equal estimated-weight coverage does not prove the first measured warning crossing", () => {
  // These are arithmetic examples, not measurements or claims about real agents.
  const expandedInstructions = "🧭abcde"; // 6 Unicode code points -> 2 estimated tokens
  const lookedUpText = "界xyz12"; // 6 Unicode code points -> 2 estimated tokens
  const laterExpandedInstructions = "🪶mnopq"; // 6 Unicode code points -> 2 estimated tokens
  const shortLookup = "λab"; // 3 Unicode code points -> 1 estimated token
  const deliveries = [
    observation("before-crossing", expandedInstructions),
    observation("crossing", lookedUpText),
    observation("after-crossing", laterExpandedInstructions),
    observation("measured-zero", shortLookup),
  ];
  const previousReadings = [
    reading("before-crossing", 0),
    reading("crossing", 30),
    reading("measured-zero", 0),
  ];
  const withdrawnAndReplacedReadings = [
    reading("before-crossing", null),
    reading("crossing", 30),
    reading("after-crossing", 0),
    reading("measured-zero", 0),
  ];
  const restoredReadings = [
    reading("before-crossing", 0),
    reading("crossing", 30),
    reading("measured-zero", 0),
  ];

  assert.deepEqual(
    deliveries.map(({ context }) => estimatedTokens(context)),
    [2, 2, 2, 1],
  );
  assert.equal(estimatedTokens(expandedInstructions), 2);
  assert.equal(estimatedTokens(lookedUpText), 2);
  assert.equal(estimatedTokens(laterExpandedInstructions), 2);
  assert.equal(estimatedTokens(shortLookup), 1);

  const analyze = (beforeReadings, nextReadings) =>
    analyzeEstimateWarningEvidenceRevisions({
      deliveries,
      previousReadings: beforeReadings,
      nextReadings,
      score: { totalContext: 100 },
      thresholds: [25],
    });
  const withdrawn = analyze(previousReadings, withdrawnAndReplacedReadings);

  assert.deepEqual(
    withdrawn.revisions.map(
      ({
        id,
        revision,
        observationId,
        deliveryIndex,
        previousStatus,
        nextStatus,
      }) => ({
        id,
        revision,
        observationId,
        deliveryIndex,
        previousStatus,
        nextStatus,
      }),
    ),
    [
      {
        id: "before-crossing",
        revision: "revision-1",
        observationId: "observation-before-crossing",
        deliveryIndex: 1,
        previousStatus: "paired",
        nextStatus: "missing-measurement",
      },
      {
        id: "after-crossing",
        revision: "revision-1",
        observationId: "observation-after-crossing",
        deliveryIndex: 3,
        previousStatus: "unmatched-delivery",
        nextStatus: "paired",
      },
    ],
  );
  assert.deepEqual(withdrawn.thresholds[0].measuredBefore, {
    status: "reached",
    firstStep: 2,
  });
  assert.deepEqual(withdrawn.thresholds[0].measuredAfter, {
    status: "incomplete-prefix",
    firstStep: null,
    incompleteAtStep: 1,
  });
  assert.equal(withdrawn.thresholds[0].change, "became-indeterminate");
  assert.deepEqual(
    withdrawn.withdrawalAnalysis.lostEvidence.map(({ id }) => id),
    ["before-crossing"],
  );
  assert.deepEqual(
    withdrawn.withdrawalAnalysis.becameMeasurable.map(({ id }) => id),
    ["after-crossing"],
  );

  const coverageFor = (measurements) => {
    const paired = pairEstimateMeasurements(deliveries, measurements);
    return summarizeEstimateMeasurementCoverage(
      deliveries.map((delivery, index) => ({
        source: delivery.source,
        id: delivery.id,
        context: delivery.context,
        measuredTokens: paired.items[index].measuredTokens,
      })),
    );
  };
  const beforeCoverage = coverageFor(previousReadings);
  const afterCoverage = coverageFor(withdrawnAndReplacedReadings);
  assert.equal(beforeCoverage.totalEstimatedTokens, 7);
  assert.equal(afterCoverage.totalEstimatedTokens, 7);
  assert.equal(beforeCoverage.measuredEstimatedTokens, 5);
  assert.equal(afterCoverage.measuredEstimatedTokens, 5);
  assert.equal(beforeCoverage.estimatedWeightCoverage, 5 / 7);
  assert.equal(afterCoverage.estimatedWeightCoverage, 5 / 7);
  assert.equal(beforeCoverage.unknownCount, 1);
  assert.equal(afterCoverage.unknownCount, 1);

  const beforePairing = pairEstimateMeasurements(deliveries, previousReadings);
  const afterPairing = pairEstimateMeasurements(
    deliveries,
    withdrawnAndReplacedReadings,
  );
  assert.deepEqual(
    beforePairing.items.map(({ id, status, measuredTokens }) => [
      id,
      status,
      measuredTokens,
    ]),
    [
      ["before-crossing", "paired", 0],
      ["crossing", "paired", 30],
      ["after-crossing", "unmatched-delivery", null],
      ["measured-zero", "paired", 0],
    ],
  );
  assert.deepEqual(
    afterPairing.items.map(({ id, status, measuredTokens }) => [
      id,
      status,
      measuredTokens,
    ]),
    [
      ["before-crossing", "missing-measurement", null],
      ["crossing", "paired", 30],
      ["after-crossing", "paired", 0],
      ["measured-zero", "paired", 0],
    ],
  );
  assert.equal(withdrawn.syntheticNote.includes("Synthetic data"), true);

  const restored = analyze(withdrawnAndReplacedReadings, restoredReadings);
  assert.deepEqual(restored.thresholds[0].measuredAfter, {
    status: "reached",
    firstStep: 2,
  });
  assert.equal(restored.thresholds[0].change, "supportable-again");
  assert.deepEqual(
    restored.revisions.map(({ id, previousStatus, nextStatus }) => [
      id,
      previousStatus,
      nextStatus,
    ]),
    [
      ["before-crossing", "missing-measurement", "paired"],
      ["after-crossing", "paired", "unmatched-delivery"],
    ],
  );
});
