import test from "node:test";
import assert from "node:assert/strict";
import { compareFirstWarningTiming } from "../packages/core/src/estimate-first-warning-timing.ts";

const key = (id) => ({
  source: "synthetic:timing",
  id,
  revision: "r1",
  observationId: `obs-${id}`,
});

const delivery = (id, context) => ({ ...key(id), context });
const reading = (id, measuredTokens) => ({ ...key(id), measuredTokens });
const capacity = { totalContext: 100 };

test("reports first estimated and measured threshold steps and timing", () => {
  const result = compareFirstWarningTiming({
    deliveries: [delivery("a", "x".repeat(32)), delivery("b", "x".repeat(32))],
    measurements: [reading("a", 0), reading("b", 16)],
    score: capacity,
    thresholds: [20, 40],
  });

  assert.deepEqual(result.thresholds, [
    {
      threshold: 20,
      estimate: { status: "reached", firstStep: 1 },
      measured: { status: "reached", firstStep: 2 },
      timing: "early",
    },
    {
      threshold: 40,
      estimate: { status: "reached", firstStep: 2 },
      measured: { status: "reached", firstStep: 2 },
      timing: "together",
    },
  ]);
  assert.equal(result.pairing.sampleCount, 2);
});

test("distinguishes missing and conflicting readings from a measured zero", () => {
  const result = compareFirstWarningTiming({
    deliveries: [
      delivery("zero", ""),
      delivery("missing", ""),
      delivery("conflict", ""),
    ],
    measurements: [
      reading("zero", 0),
      reading("missing", null),
      { ...reading("conflict", 1) },
      { ...reading("conflict", 2) },
    ],
    score: capacity,
    thresholds: [25],
  });

  assert.deepEqual(
    result.pairing.items.map(({ status }) => status),
    ["paired", "missing-measurement", "conflict"],
  );
  assert.deepEqual(result.thresholds[0].measured, {
    status: "incomplete-prefix",
    firstStep: null,
    incompleteAtStep: 2,
  });
  assert.equal(result.thresholds[0].timing, "undetermined");
});

test("keeps a reached measured threshold when a later prefix is incomplete", () => {
  const result = compareFirstWarningTiming({
    deliveries: [delivery("large", "x".repeat(100)), delivery("unknown", "")],
    measurements: [reading("large", 100)],
    score: capacity,
    thresholds: [25],
  });

  assert.deepEqual(result.thresholds[0].measured, {
    status: "reached",
    firstStep: 1,
  });
});

test("reports late timing when the measured prefix crosses first", () => {
  const result = compareFirstWarningTiming({
    deliveries: [
      delivery("small-estimate", ""),
      delivery("large-estimate", ""),
    ],
    measurements: [
      reading("small-estimate", 100),
      reading("large-estimate", 0),
    ],
    score: capacity,
    thresholds: [25],
  });

  assert.deepEqual(result.thresholds[0], {
    threshold: 25,
    estimate: { status: "never-reached", firstStep: null },
    measured: { status: "reached", firstStep: 1 },
    timing: "late",
  });
});

test("finds an earlier crossing hidden by cancelling per-item errors", () => {
  const result = compareFirstWarningTiming({
    deliveries: [
      delivery("over", "x".repeat(100)),
      delivery("under", "x".repeat(300)),
    ],
    measurements: [reading("over", 0), reading("under", 100)],
    score: capacity,
    thresholds: [25],
  });

  assert.equal(result.pairing.totalAbsoluteError, 50);
  assert.equal(result.thresholds[0].estimate.firstStep, 1);
  assert.equal(
    result.pairing.items.reduce(
      (sum, item) => sum + (item.signedError ?? 0),
      0,
    ),
    0,
  );
  assert.deepEqual(result.thresholds[0].measured, {
    status: "reached",
    firstStep: 2,
  });
  assert.equal(result.thresholds[0].timing, "early");
});

test("reports a threshold never reached and simultaneous level jumps", () => {
  const result = compareFirstWarningTiming({
    deliveries: [
      delivery("first", "x".repeat(4000)),
      delivery("jump", "x".repeat(4000)),
    ],
    measurements: [reading("first", 1000), reading("jump", 1000)],
    score: { totalContext: 10000 },
    thresholds: [25, 50, 75],
  });

  assert.deepEqual(
    result.thresholds.map(({ estimate, measured, timing }) => [
      estimate.status,
      estimate.firstStep,
      measured.status,
      measured.firstStep,
      timing,
    ]),
    [
      ["reached", 1, "reached", 1, "together"],
      ["reached", 2, "reached", 2, "together"],
      ["never-reached", null, "never-reached", null, "together"],
    ],
  );
});
