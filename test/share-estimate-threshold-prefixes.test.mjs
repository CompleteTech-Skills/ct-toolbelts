import test from "node:test";
import assert from "node:assert/strict";
import { compareFirstWarningTiming } from "../packages/core/src/estimate-first-warning-timing.ts";
import { pairEstimateMeasurements } from "../packages/core/src/estimate-measurement-pairing.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const makeKey = (id, revision = "r1", observationId = `obs-${id}`) => ({
  source: "synthetic:prefix-sharing",
  id,
  revision,
  observationId,
});

const delivery = (id, context, revision = "r1") => ({
  ...makeKey(id, revision),
  context,
});

const reading = (id, measuredTokens, revision = "r1") => ({
  ...makeKey(id, revision),
  measuredTokens,
});

function replaySingleThreshold(tokens, scoreSettings, threshold) {
  let scoreCalls = 0;
  const items = [];
  for (let index = 0; index < tokens.length; index += 1) {
    items.push({ kind: "tool", tokens: tokens[index], loaded: true });
    scoreCalls += 1;
    const score = calculateLoadScore({ ...scoreSettings, items });
    if (score.display === "unknown") {
      return {
        result: { status: "unavailable-capacity", firstStep: null },
        scoreCalls,
      };
    }
    if (Number(score.display) >= threshold) {
      return {
        result: { status: "reached", firstStep: index + 1 },
        scoreCalls,
      };
    }
  }
  return {
    result: { status: "never-reached", firstStep: null },
    scoreCalls,
  };
}

function replayTiming(estimate, measured) {
  if (
    estimate.status === "incomplete-prefix" ||
    measured.status === "incomplete-prefix" ||
    estimate.status === "unavailable-capacity" ||
    measured.status === "unavailable-capacity"
  ) {
    return "undetermined";
  }
  if (estimate.status === "never-reached") {
    return measured.status === "never-reached" ? "together" : "late";
  }
  if (measured.status === "never-reached") return "early";
  if (estimate.firstStep === measured.firstStep) return "together";
  return estimate.firstStep < measured.firstStep ? "early" : "late";
}

function independentReplay(input) {
  const thresholds = input.thresholds ?? [25, 50, 75];
  const pairing = pairEstimateMeasurements(
    input.deliveries,
    input.measurements,
  );
  const estimateTokens = pairing.items.map((item) => item.estimatedTokens);
  const measuredTokens = [];
  let incompleteAtStep = null;
  for (const [index, item] of pairing.items.entries()) {
    if (item.status !== "paired") {
      incompleteAtStep = index + 1;
      break;
    }
    measuredTokens.push(item.measuredTokens);
  }

  let totalScoreCalls = 0;
  const thresholdResults = thresholds.map((threshold) => {
    const est = replaySingleThreshold(estimateTokens, input.score, threshold);
    const meas = replaySingleThreshold(measuredTokens, input.score, threshold);
    totalScoreCalls += est.scoreCalls + meas.scoreCalls;
    const measured =
      incompleteAtStep === null || meas.result.status === "reached"
        ? meas.result
        : {
            status: "incomplete-prefix",
            firstStep: null,
            incompleteAtStep,
          };
    return {
      threshold,
      estimate: est.result,
      measured,
      timing: replayTiming(est.result, measured),
    };
  });

  return {
    result: { pairing, thresholds: thresholdResults },
    totalScoreCalls,
  };
}

function countScoreReads(baseScore) {
  let reads = 0;
  const score = { ...baseScore };
  if ("totalContext" in baseScore) {
    Object.defineProperty(score, "totalContext", {
      enumerable: true,
      get() {
        reads += 1;
        return baseScore.totalContext;
      },
    });
  } else {
    Object.defineProperty(score, "freeContext", {
      enumerable: true,
      get() {
        reads += 1;
        return baseScore.freeContext;
      },
    });
  }
  return { score, getReads: () => reads };
}

test("matches independent replay with unsorted, repeated thresholds and late gaps", () => {
  const deliveries = [
    delivery("a", "x".repeat(40)),
    delivery("b", "x".repeat(120)),
    delivery("c", "x".repeat(80)),
    delivery("gap", "x".repeat(400)),
    delivery("after-gap", "x".repeat(400)),
  ];
  const measurements = [
    reading("a", 0),
    reading("b", 40),
    reading("c", 60),
    reading("after-gap", 100),
    reading("unmatched-only", 25),
  ];
  const score = { totalContext: 200 };
  const thresholds = [80, 25, 50, 25, 100, 50, 0, 80];

  const counted = countScoreReads(score);
  const actual = compareFirstWarningTiming({
    deliveries,
    measurements,
    score: counted.score,
    thresholds,
  });
  const expected = independentReplay({
    deliveries,
    measurements,
    score,
    thresholds,
  });

  assert.deepEqual(actual, expected.result);
  assert.deepEqual(
    actual.thresholds.map((entry) => entry.threshold),
    thresholds,
  );
  // Distinct result objects are returned for duplicate thresholds.
  assert.notEqual(actual.thresholds[1].estimate, actual.thresholds[3].estimate);
  assert.notEqual(actual.thresholds[1].measured, actual.thresholds[3].measured);

  // Reduced repeated work: estimates reach 100 at step 4 (4 calls),
  // measured only has 3 paired items before gap (3 calls) => 7 total.
  assert.equal(counted.getReads(), 7);
  assert.ok(counted.getReads() < expected.totalScoreCalls);
});

test("stops early once all requested crossings are resolved", () => {
  const deliveries = Array.from({ length: 20 }, (_, i) =>
    delivery(`d${i}`, "x".repeat(400)),
  );
  const measurements = Array.from({ length: 20 }, (_, i) =>
    reading(`d${i}`, 100),
  );
  const score = { totalContext: 100 };
  const thresholds = [50, 25, 50, 10];

  const counted = countScoreReads(score);
  const actual = compareFirstWarningTiming({
    deliveries,
    measurements,
    score: counted.score,
    thresholds,
  });
  const expected = independentReplay({
    deliveries,
    measurements,
    score,
    thresholds,
  });

  assert.deepEqual(actual, expected.result);
  // Step 1 already displays 250.5, resolving every requested threshold for both series.
  assert.equal(counted.getReads(), 2);
  assert.equal(expected.totalScoreCalls, 8);
});

test("shares unavailable capacity result across all thresholds with one check per series", () => {
  const deliveries = [
    delivery("a", "x".repeat(40)),
    delivery("b", "x".repeat(40)),
  ];
  const measurements = [reading("a", 10), reading("b", 10)];
  const thresholds = [75, 25, 50, 25, 0];

  for (const score of [{ totalContext: 0 }, { freeContext: 0 }]) {
    const counted = countScoreReads(score);
    const actual = compareFirstWarningTiming({
      deliveries,
      measurements,
      score: counted.score,
      thresholds,
    });
    const expected = independentReplay({
      deliveries,
      measurements,
      score,
      thresholds,
    });

    assert.deepEqual(actual, expected.result);
    assert.equal(counted.getReads(), 2);
    assert.equal(expected.totalScoreCalls, thresholds.length * 2);
  }
});

test("handles empty threshold requests and empty deliveries without scoring", () => {
  const countedEmptyThresholds = countScoreReads({ totalContext: 100 });
  const emptyThresholds = compareFirstWarningTiming({
    deliveries: [delivery("a", "x".repeat(100))],
    measurements: [reading("a", 25)],
    score: countedEmptyThresholds.score,
    thresholds: [],
  });
  assert.deepEqual(emptyThresholds.thresholds, []);
  assert.equal(countedEmptyThresholds.getReads(), 0);

  const countedEmptyDeliveries = countScoreReads({ totalContext: 0 });
  const emptyDeliveries = compareFirstWarningTiming({
    deliveries: [],
    measurements: [],
    score: countedEmptyDeliveries.score,
    thresholds: [50, 25],
  });
  const expected = independentReplay({
    deliveries: [],
    measurements: [],
    score: { totalContext: 0 },
    thresholds: [50, 25],
  });
  assert.deepEqual(emptyDeliveries, expected.result);
  assert.equal(countedEmptyDeliveries.getReads(), 0);
});

test("scores estimates and paired readings separately when measured prefix is incomplete at step 1", () => {
  const deliveries = [
    delivery("a", "x".repeat(80)),
    delivery("b", "x".repeat(80)),
  ];
  const measurements = [reading("a", null), reading("b", 20)];
  const score = { totalContext: 100 };
  const thresholds = [50, 25, 10];

  const counted = countScoreReads(score);
  const actual = compareFirstWarningTiming({
    deliveries,
    measurements,
    score: counted.score,
    thresholds,
  });
  const expected = independentReplay({
    deliveries,
    measurements,
    score,
    thresholds,
  });

  assert.deepEqual(actual, expected.result);
  // Step 1 estimate score is (1 + 5*20/100*100)/2 = 50.5, resolving all thresholds in 1 call.
  // Measured has 0 paired items before the step-1 gap, so 0 score calls.
  assert.equal(counted.getReads(), 1);
  assert.ok(counted.getReads() < expected.totalScoreCalls);
});

test("preserves displayed score rounding boundaries and per-item Unicode rounding", () => {
  // Exact decimal check:
  // item tokens = 10, totalContext = 1000, multiplier = 5 =>
  // rawScore = (1 + 5 * 10 / 1000 * 100) / 2 = (1 + 5) / 2 = 3.
  // Use tokens = 1, totalContext = 1000, multiplier = 5 =>
  // rawScore = (1 + 0.5) / 2 = 0.75 => display "0.8" (half-up rounding to tenths).
  const deliveries = [
    delivery("emoji", "🚀"), // 2 UTF-16 code units -> ceil(2/4) = 1 estimated token
    delivery("cjk", "漢字語"), // 3 UTF-16 code units -> ceil(3/4) = 1 estimated token
  ];
  const measurements = [reading("emoji", 1), reading("cjk", 1)];
  const score = { totalContext: 1000, multiplier: 5 };
  // At step 1: rawScore = 0.75, display = "0.8". Threshold 0.8 matches, 0.9 does not.
  // At step 2: rawScore = (2 + 1.0) / 2 = 1.5, display = "1.5".
  const thresholds = [1.5, 0.9, 0.8, 0.75];

  const actual = compareFirstWarningTiming({
    deliveries,
    measurements,
    score,
    thresholds,
  });
  const expected = independentReplay({
    deliveries,
    measurements,
    score,
    thresholds,
  });

  assert.deepEqual(actual, expected.result);
  assert.deepEqual(
    actual.pairing.items.map((item) => item.estimatedTokens),
    [1, 1],
  );
  assert.deepEqual(
    actual.thresholds.map((entry) => [
      entry.threshold,
      entry.estimate.firstStep,
      entry.measured.firstStep,
      entry.timing,
    ]),
    [
      [1.5, 2, 2, "together"],
      [0.9, 2, 2, "together"],
      [0.8, 1, 1, "together"],
      [0.75, 1, 1, "together"],
    ],
  );
});

test("preserves pairing conflict exclusion and first incomplete measurement rule", () => {
  const deliveries = [
    delivery("ok", "x".repeat(40)),
    delivery("conflict", "x".repeat(400)),
    delivery("after", "x".repeat(400)),
  ];
  const measurements = [
    reading("ok", 10),
    reading("conflict", 10),
    reading("conflict", 20),
    reading("after", 100),
  ];
  const score = { totalContext: 100 };
  const thresholds = [60, 25];

  const counted = countScoreReads(score);
  const actual = compareFirstWarningTiming({
    deliveries,
    measurements,
    score: counted.score,
    thresholds,
  });
  const expected = independentReplay({
    deliveries,
    measurements,
    score,
    thresholds,
  });

  assert.deepEqual(actual, expected.result);
  assert.deepEqual(actual.thresholds[0].measured, {
    status: "incomplete-prefix",
    firstStep: null,
    incompleteAtStep: 2,
  });
  assert.deepEqual(actual.thresholds[1].measured, {
    status: "reached",
    firstStep: 1,
  });
  assert.equal(actual.pairing.conflictCount, 1);
  // Estimates reach 60 at step 2 (2 calls); measured has 1 paired item before conflict (1 call).
  assert.equal(counted.getReads(), 3);
  assert.ok(counted.getReads() < expected.totalScoreCalls);
});
