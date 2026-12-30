import test from "node:test";
import assert from "node:assert/strict";
import { compareItemEstimates } from "../packages/core/src/item-estimate-comparison.ts";
import {
  PERCENTILE_METHOD,
  formatErrorDistributionReport,
  summarizeErrorDistribution,
} from "../experiments/estimate-error-distribution.ts";

function makeMeasuredObservation(id, estimatedTokens, measuredTokens) {
  return {
    id,
    context: "a".repeat(estimatedTokens * 4),
    measuredTokens,
    source: "synthetic:test",
  };
}

test("empty comparison returns zero counts and null distribution statistics", () => {
  const comparison = compareItemEstimates([]);
  const summary = summarizeErrorDistribution(comparison);

  assert.deepEqual(summary, {
    sampleCount: 0,
    missingCount: 0,
    meanAbsoluteError: null,
    medianAbsoluteError: null,
    p95AbsoluteError: null,
    maxAbsoluteError: null,
    unit: "tokens",
    percentileMethod: PERCENTILE_METHOD,
  });
});

test("all-unknown comparison keeps sampleCount at zero and excludes unknowns from denominators", () => {
  const comparison = compareItemEstimates([
    {
      id: "unknown-null",
      context: "synthetic context one",
      measuredTokens: null,
      source: "synthetic:unknown",
    },
    {
      id: "unknown-omitted",
      context: "synthetic context two",
      source: "synthetic:unknown",
    },
  ]);

  const summary = summarizeErrorDistribution(comparison);

  assert.deepEqual(summary, {
    sampleCount: 0,
    missingCount: 2,
    meanAbsoluteError: null,
    medianAbsoluteError: null,
    p95AbsoluteError: null,
    maxAbsoluteError: null,
    unit: "tokens",
    percentileMethod: "nearest-rank",
  });
});

test("singleton measured sample sets mean, median, p95, and max to its absolute error", () => {
  const comparison = compareItemEstimates([
    makeMeasuredObservation("single", 5, 2),
  ]);

  const summary = summarizeErrorDistribution(comparison);

  assert.deepEqual(summary, {
    sampleCount: 1,
    missingCount: 0,
    meanAbsoluteError: 3,
    medianAbsoluteError: 3,
    p95AbsoluteError: 3,
    maxAbsoluteError: 3,
    unit: "tokens",
    percentileMethod: "nearest-rank",
  });
});

test("keeps measured zero in the denominator while excluding unknown measurements", () => {
  const comparison = compareItemEstimates([
    makeMeasuredObservation("measured-zero", 1, 0),
    makeMeasuredObservation("exact-zero-error", 2, 2),
    {
      id: "unknown-null",
      context: "ignored context",
      measuredTokens: null,
      source: "synthetic:unknown",
    },
    {
      id: "unknown-omitted",
      context: "also ignored",
      source: "synthetic:unknown",
    },
  ]);

  const summary = summarizeErrorDistribution(comparison);

  // Absolute errors are [0, 1]; the 2 unknowns are excluded from every denominator.
  assert.deepEqual(summary, {
    sampleCount: 2,
    missingCount: 2,
    meanAbsoluteError: 0.5,
    medianAbsoluteError: 0,
    p95AbsoluteError: 1,
    maxAbsoluteError: 1,
    unit: "tokens",
    percentileMethod: "nearest-rank",
  });
});

test("repeated absolute errors produce expected nearest-rank statistics", () => {
  const comparison = compareItemEstimates([
    makeMeasuredObservation("r1", 3, 1), // abs error 2
    makeMeasuredObservation("r2", 3, 1), // abs error 2
    makeMeasuredObservation("r3", 3, 1), // abs error 2
    makeMeasuredObservation("r4", 3, 1), // abs error 2
  ]);

  const summary = summarizeErrorDistribution(comparison);

  assert.equal(summary.sampleCount, 4);
  assert.equal(summary.missingCount, 0);
  assert.equal(summary.meanAbsoluteError, 2);
  assert.equal(summary.medianAbsoluteError, 2);
  assert.equal(summary.p95AbsoluteError, 2);
  assert.equal(summary.maxAbsoluteError, 2);
});

test("uneven sample sizes follow the integer nearest-rank convention", () => {
  // 21 measured items with absolute errors 0..20.
  // median rank = ceil(50 * 21 / 100) = 11 -> value 10
  // p95 rank    = ceil(95 * 21 / 100) = ceil(19.95) = 20 -> value 19
  const observations = [];
  for (let i = 0; i <= 20; i += 1) {
    observations.push(makeMeasuredObservation(`u-${i}`, i, 0));
  }
  const summary21 = summarizeErrorDistribution(
    compareItemEstimates(observations),
  );
  assert.equal(summary21.sampleCount, 21);
  assert.equal(summary21.meanAbsoluteError, 10);
  assert.equal(summary21.medianAbsoluteError, 10);
  assert.equal(summary21.p95AbsoluteError, 19);
  assert.equal(summary21.maxAbsoluteError, 20);

  // 20 measured items with absolute errors 1..20.
  // median rank = ceil(50 * 20 / 100) = 10 -> value 10
  // p95 rank    = ceil(95 * 20 / 100) = 19 -> value 19
  const obs20 = [];
  for (let i = 1; i <= 20; i += 1) {
    obs20.push(makeMeasuredObservation(`v-${i}`, i, 0));
  }
  const summary20 = summarizeErrorDistribution(compareItemEstimates(obs20));
  assert.equal(summary20.sampleCount, 20);
  assert.equal(summary20.medianAbsoluteError, 10);
  assert.equal(summary20.p95AbsoluteError, 19);
  assert.equal(summary20.maxAbsoluteError, 20);

  // 60 measured items with absolute errors 1..60 (exact integer arithmetic avoids 0.95 * 60 drift).
  // p95 rank = ceil(95 * 60 / 100) = 57 -> value 57
  const obs60 = [];
  for (let i = 1; i <= 60; i += 1) {
    obs60.push(makeMeasuredObservation(`w-${i}`, i, 0));
  }
  const summary60 = summarizeErrorDistribution(compareItemEstimates(obs60));
  assert.equal(summary60.p95AbsoluteError, 57);
  assert.equal(summary60.medianAbsoluteError, 30);
  assert.equal(summary60.maxAbsoluteError, 60);
});

test("shuffled input order produces identical distribution statistics", () => {
  const ordered = [
    makeMeasuredObservation("a", 0, 0), // 0
    makeMeasuredObservation("b", 2, 1), // 1
    makeMeasuredObservation("c", 5, 2), // 3
    makeMeasuredObservation("d", 10, 4), // 6
    makeMeasuredObservation("e", 20, 10), // 10
    {
      id: "u1",
      context: "missing measurement",
      measuredTokens: null,
      source: "synthetic:unknown",
    },
  ];
  const shuffled = [
    ordered[3],
    ordered[5],
    ordered[1],
    ordered[4],
    ordered[0],
    ordered[2],
  ];

  const orderedSummary = summarizeErrorDistribution(
    compareItemEstimates(ordered),
  );
  const shuffledSummary = summarizeErrorDistribution(
    compareItemEstimates(shuffled),
  );

  assert.deepEqual(shuffledSummary, orderedSummary);
});

test("single large outlier shows small mean concealing large p95 and max error", () => {
  // 19 items with absolute error 0 and 1 item with absolute error 100.
  const observations = [];
  for (let i = 0; i < 19; i += 1) {
    observations.push(makeMeasuredObservation(`exact-${i}`, 4, 4));
  }
  observations.push(makeMeasuredObservation("outlier", 104, 4));

  const summary = summarizeErrorDistribution(
    compareItemEstimates(observations),
  );

  assert.equal(summary.sampleCount, 20);
  assert.equal(summary.missingCount, 0);
  assert.equal(summary.meanAbsoluteError, 5);
  assert.equal(summary.medianAbsoluteError, 0);
  assert.equal(summary.p95AbsoluteError, 0);
  assert.equal(summary.maxAbsoluteError, 100);
});

test("keeps context text out of both summary object and formatted report", () => {
  const secretContext = "DO-NOT-LEAK-CONTEXT-TOKEN-TEXT";
  const comparison = compareItemEstimates([
    {
      id: "secret-measured",
      context: secretContext,
      measuredTokens: 2,
      source: "synthetic:secret",
    },
    {
      id: "secret-unknown",
      context: `${secretContext}-UNKNOWN`,
      measuredTokens: null,
      source: "synthetic:secret",
    },
  ]);

  const summary = summarizeErrorDistribution(comparison);
  const report = formatErrorDistributionReport(summary);

  const serialized = JSON.stringify(summary);
  assert.equal(serialized.includes(secretContext), false);
  assert.equal(serialized.includes("context"), false);
  assert.equal(serialized.includes("secret-measured"), false);
  assert.equal(report.includes(secretContext), false);
  assert.equal(report.includes("context"), false);
  assert.equal(report.includes("nearest-rank"), true);
  assert.equal(report.includes("tokens"), true);
  assert.equal(report.includes("Unknown measurements"), true);
});

test("formatErrorDistributionReport formats empty summaries without fake numbers", () => {
  const summary = summarizeErrorDistribution(compareItemEstimates([]));
  const report = formatErrorDistributionReport(summary);

  assert.equal(report.includes("Sample count: 0"), true);
  assert.equal(report.includes("Missing count: 0"), true);
  assert.equal(report.includes("Mean absolute error: n/a"), true);
  assert.equal(report.includes("Median absolute error: n/a"), true);
  assert.equal(report.includes("P95 absolute error: n/a"), true);
  assert.equal(report.includes("Max absolute error: n/a"), true);
});

test("does not mutate frozen comparison input", () => {
  const comparison = compareItemEstimates([
    makeMeasuredObservation("f1", 5, 1),
    makeMeasuredObservation("f2", 2, 0),
  ]);
  for (const item of comparison.items) {
    Object.freeze(item);
  }
  Object.freeze(comparison.items);
  Object.freeze(comparison);

  const summary = summarizeErrorDistribution(comparison);
  assert.equal(summary.sampleCount, 2);
  assert.equal(summary.medianAbsoluteError, 2);
  assert.equal(summary.p95AbsoluteError, 4);
  assert.equal(summary.maxAbsoluteError, 4);
});

test("rejects malformed comparison summaries and items", () => {
  assert.throws(() => summarizeErrorDistribution(null), TypeError);
  assert.throws(() => summarizeErrorDistribution({}), TypeError);
  assert.throws(() => summarizeErrorDistribution({ items: [null] }), TypeError);
  assert.throws(
    () => summarizeErrorDistribution({ items: [{ status: "other" }] }),
    TypeError,
  );
  assert.throws(
    () =>
      summarizeErrorDistribution({
        items: [{ status: "measured", absoluteError: -1 }],
      }),
    RangeError,
  );
  assert.throws(
    () =>
      summarizeErrorDistribution({
        items: [{ status: "measured", absoluteError: 1.5 }],
      }),
    RangeError,
  );
  assert.throws(
    () =>
      summarizeErrorDistribution({
        items: [{ status: "measured", absoluteError: Number.NaN }],
      }),
    RangeError,
  );
});
