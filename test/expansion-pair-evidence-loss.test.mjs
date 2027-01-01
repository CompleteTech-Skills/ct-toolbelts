import test from "node:test";
import assert from "node:assert/strict";
import { pairEstimateMeasurements } from "../packages/core/src/estimate-measurement-pairing.ts";
import { analyzeEstimateReadingWithdrawals } from "../packages/core/src/estimate-reading-withdrawals.ts";
import { compareExpansionErrors } from "../packages/core/src/estimate-expansion-error.ts";

test("synthetic expansion evidence loss preserves trial identity and usable pair counts", () => {
  const trials = [
    {
      trial: "synthetic-alpha",
      source: "synthetic:source-a",
      id: "synthetic-shared-skill",
      beforeRevision: "rev-1",
      afterRevision: "rev-2",
      beforeObservationId: "alpha-before",
      afterObservationId: "alpha-after",
      beforeContext: "abcd", // estimate 1
      afterContext: "abcde", // estimate 2 across the four-character boundary
      beforeMeasuredTokens: 1,
      afterMeasuredTokens: 3,
    },
    {
      trial: "synthetic-beta",
      source: "synthetic:source-b",
      id: "synthetic-shared-skill",
      beforeRevision: "rev-8",
      afterRevision: "rev-9",
      beforeObservationId: "beta-before",
      afterObservationId: "beta-after",
      beforeContext: "abcdefgh", // estimate 2
      afterContext: "abcdefghijkl", // estimate 3
      beforeMeasuredTokens: 2,
      afterMeasuredTokens: 1,
    },
    {
      trial: "synthetic-gamma",
      source: "synthetic:source-a",
      id: "synthetic-shared-skill",
      beforeRevision: "rev-4",
      afterRevision: "rev-5",
      beforeObservationId: "gamma-before",
      afterObservationId: "gamma-after",
      beforeContext: "", // measured zero is known, not missing
      afterContext: "😀😀😀😀😀", // five Unicode code points -> estimate 2
      beforeMeasuredTokens: 0,
      afterMeasuredTokens: 2,
    },
    {
      trial: "synthetic-delta",
      source: "synthetic:source-c",
      id: "synthetic-shared-skill",
      beforeRevision: "rev-2",
      afterRevision: "rev-3",
      beforeObservationId: "delta-before",
      afterObservationId: "delta-after",
      beforeContext: "abcd", // estimate 1
      afterContext: "abcdefgh", // estimate 2
      beforeMeasuredTokens: 1,
      afterMeasuredTokens: 4,
    },
  ];

  const deliveries = trials.flatMap((trial) => [
    {
      source: trial.source,
      id: trial.id,
      revision: trial.beforeRevision,
      observationId: trial.beforeObservationId,
      context: trial.beforeContext,
    },
    {
      source: trial.source,
      id: trial.id,
      revision: trial.afterRevision,
      observationId: trial.afterObservationId,
      context: trial.afterContext,
    },
  ]);
  const reading = (trial, stage, measuredTokens) => ({
    source: trial.source,
    id: trial.id,
    revision: stage === "before" ? trial.beforeRevision : trial.afterRevision,
    observationId:
      stage === "before" ? trial.beforeObservationId : trial.afterObservationId,
    measuredTokens,
  });

  // The earlier snapshot has lost alpha's after endpoint and beta's before endpoint.
  const previousReadings = [
    reading(trials[0], "before", trials[0].beforeMeasuredTokens),
    reading(trials[1], "after", trials[1].afterMeasuredTokens),
    reading(trials[2], "before", trials[2].beforeMeasuredTokens),
    reading(trials[2], "after", trials[2].afterMeasuredTokens),
    reading(trials[3], "before", trials[3].beforeMeasuredTokens),
    reading(trials[3], "after", trials[3].afterMeasuredTokens),
  ];
  // Restore alpha's endpoint only; beta remains incomplete and delta's after reading conflicts.
  const nextReadings = [
    ...previousReadings,
    reading(trials[0], "after", trials[0].afterMeasuredTokens),
    reading(trials[3], "after", trials[3].afterMeasuredTokens + 1),
  ];

  const withdrawal = analyzeEstimateReadingWithdrawals(
    deliveries,
    previousReadings,
    nextReadings,
  );
  assert.equal(withdrawal.reconciliation.reconciled, true);
  assert.deepEqual(
    withdrawal.becameMeasurable.map(({ source, observationId }) => [
      source,
      observationId,
    ]),
    [["synthetic:source-a", "alpha-after"]],
  );
  assert.deepEqual(
    withdrawal.lostEvidence.map(({ source, observationId, nextStatus }) => [
      source,
      observationId,
      nextStatus,
    ]),
    [["synthetic:source-c", "delta-after", "conflict"]],
  );

  const paired = pairEstimateMeasurements(deliveries, nextReadings);
  assert.equal(paired.measurementCount, 8);
  assert.equal(paired.deliveryCount, 8);
  assert.equal(paired.sampleCount, 6);
  assert.equal(paired.unknownCount, 2);
  assert.deepEqual(
    paired.items.map(({ source, observationId, status }) => [
      source,
      observationId,
      status,
    ]),
    [
      ["synthetic:source-a", "alpha-before", "paired"],
      ["synthetic:source-a", "alpha-after", "paired"],
      ["synthetic:source-b", "beta-before", "unmatched-delivery"],
      ["synthetic:source-b", "beta-after", "paired"],
      ["synthetic:source-a", "gamma-before", "paired"],
      ["synthetic:source-a", "gamma-after", "paired"],
      ["synthetic:source-c", "delta-before", "paired"],
      ["synthetic:source-c", "delta-after", "conflict"],
    ],
  );

  const trialByEndpoint = new Map(
    trials.flatMap((trial) => [
      [trial.beforeObservationId, [trial, "before"]],
      [trial.afterObservationId, [trial, "after"]],
    ]),
  );
  const expansion = compareExpansionErrors(
    paired.items.map((item) => {
      const [trial, stage] = trialByEndpoint.get(item.observationId);
      return {
        trial: trial.trial,
        stage,
        id: item.id,
        source: item.source,
        context: stage === "before" ? trial.beforeContext : trial.afterContext,
        measuredTokens: item.status === "paired" ? item.measuredTokens : null,
      };
    }),
  );

  assert.deepEqual(
    expansion.trials.map((item) => [item.trial, item.status]),
    [
      ["synthetic-alpha", "measured"],
      ["synthetic-beta", "unknown"],
      ["synthetic-gamma", "measured"],
      ["synthetic-delta", "unknown"],
    ],
  );
  assert.equal(expansion.sampleCount, 2);
  assert.equal(expansion.unknownCount, 2);
  assert.equal(expansion.trials[0].estimatedDeltaTokens, 1);
  assert.equal(expansion.trials[0].measuredDeltaTokens, 2);
  assert.equal(expansion.trials[0].signedError, -1);
  assert.equal(expansion.trials[2].beforeMeasuredTokens, 0);
  assert.equal(expansion.trials[2].afterMeasuredTokens, 2);
  assert.equal(expansion.trials[2].signedError, 0);
  assert.equal(expansion.trials[1].beforeMeasuredTokens, null);
  assert.equal(expansion.trials[1].afterMeasuredTokens, 1);
  assert.equal(expansion.trials[3].beforeMeasuredTokens, 1);
  assert.equal(expansion.trials[3].afterMeasuredTokens, null);
  assert.equal(expansion.totalAbsoluteError, 1);
  assert.equal(expansion.meanAbsoluteError, 0.5);
  assert.equal(
    JSON.stringify({ withdrawal, paired, expansion }).includes("😀😀😀😀😀"),
    false,
  );
});
