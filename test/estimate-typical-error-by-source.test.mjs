import test from "node:test";
import assert from "node:assert/strict";
import { pairEstimateMeasurements } from "../packages/core/src/estimate-measurement-pairing.ts";
import { reportTypicalEstimateErrorBySource } from "../packages/core/src/estimate-typical-error-by-source.ts";

function observation(
  source,
  id,
  revision,
  context,
  measuredTokens,
  observationId = "obs",
) {
  return {
    delivery: { source, id, revision, observationId, context },
    measurement: { source, id, revision, observationId, measuredTokens },
  };
}

function report(observations) {
  return reportTypicalEstimateErrorBySource(
    pairEstimateMeasurements(
      observations.map(({ delivery }) => delivery),
      observations.flatMap(({ measurement }) =>
        measurement ? [measurement] : [],
      ),
    ),
  );
}

test("uses individual pairs for pooled quantiles across uneven source sizes", () => {
  const result = report([
    observation("a", "large-miss", "r1", "abcd", 101), // error -100
    observation("b", "b1", "r1", "abcd", 3), // error -2
    observation("b", "b2", "r1", "abcd", 4), // error -3
    observation("b", "b3", "r1", "abcd", 5), // error -4
  ]);

  assert.deepEqual(result.overall, {
    pairedCount: 4,
    missingCount: 0,
    conflictingCount: 0,
    medianSignedError: -3.5,
    medianAbsoluteError: 3.5,
    absoluteErrorMiddleHalf: { lowerQuartile: 2.75, upperQuartile: 28 },
  });
  assert.equal(result.sources[0].medianAbsoluteError, 100);
  assert.equal(result.sources[1].medianAbsoluteError, 3);
});

test("handles ties, measured zero, and repeated IDs at distinct revisions", () => {
  const result = report([
    observation("s", "same", "r1", "abcd", 0), // error 1, zero is measured
    observation("s", "same", "r2", "abcdefgh", 6), // error -4
    observation("s", "third", "r1", "abcd", 6), // error -5
    observation("s", "fourth", "r1", "abcd", 6), // error -5 (tie)
  ]);

  assert.equal(result.overall.pairedCount, 4);
  assert.equal(result.overall.medianSignedError, -4.5);
  assert.equal(result.overall.medianAbsoluteError, 4.5);
  assert.deepEqual(result.overall.absoluteErrorMiddleHalf, {
    lowerQuartile: 3.25,
    upperQuartile: 5,
  });
});

test("keeps missing and conflicting counts when no pairs are valid and omits context", () => {
  const deliveries = [
    {
      source: "missing",
      id: "m",
      revision: "r1",
      observationId: "o1",
      context: "SECRET CONTEXT",
    },
    {
      source: "conflict",
      id: "c",
      revision: "r1",
      observationId: "o2",
      context: "OTHER SECRET",
    },
  ];
  const measurements = [
    {
      source: "missing",
      id: "m",
      revision: "r1",
      observationId: "o1",
      measuredTokens: null,
    },
    {
      source: "conflict",
      id: "c",
      revision: "r1",
      observationId: "o2",
      measuredTokens: 2,
    },
    {
      source: "conflict",
      id: "c",
      revision: "r1",
      observationId: "o2",
      measuredTokens: 3,
    },
  ];
  const result = reportTypicalEstimateErrorBySource(
    pairEstimateMeasurements(deliveries, measurements),
  );

  assert.deepEqual(result.overall, {
    pairedCount: 0,
    missingCount: 1,
    conflictingCount: 1,
    medianSignedError: null,
    medianAbsoluteError: null,
    absoluteErrorMiddleHalf: null,
  });
  assert.deepEqual(
    result.sources.map(({ source, missingCount, conflictingCount }) => ({
      source,
      missingCount,
      conflictingCount,
    })),
    [
      { source: "conflict", missingCount: 0, conflictingCount: 1 },
      { source: "missing", missingCount: 1, conflictingCount: 0 },
    ],
  );
  assert.equal(JSON.stringify(result).includes("SECRET"), false);
});
