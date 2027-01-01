import test from "node:test";
import assert from "node:assert/strict";
import { compareFirstWarningTiming } from "../packages/core/src/estimate-first-warning-timing.ts";

const key = (id) => ({
  source: "synthetic:unknown-capacity",
  id,
  revision: "r1",
  observationId: `obs-${id}`,
});

const delivery = (id, context = "") => ({ ...key(id), context });
const reading = (id, measuredTokens) => ({ ...key(id), measuredTokens });

test("zero total capacity leaves both warning timings undetermined", () => {
  const result = compareFirstWarningTiming({
    deliveries: [delivery("a", "x".repeat(100))],
    measurements: [reading("a", 100)],
    score: { totalContext: 0 },
    thresholds: [0, 25],
  });

  assert.deepEqual(
    result.thresholds.map(({ estimate, measured, timing }) => [
      estimate,
      measured,
      timing,
    ]),
    [
      [
        { status: "unavailable-capacity", firstStep: null },
        { status: "unavailable-capacity", firstStep: null },
        "undetermined",
      ],
      [
        { status: "unavailable-capacity", firstStep: null },
        { status: "unavailable-capacity", firstStep: null },
        "undetermined",
      ],
    ],
  );
});

test("zero free space without resident tokens is unavailable", () => {
  const result = compareFirstWarningTiming({
    deliveries: [delivery("a", "x".repeat(100))],
    measurements: [reading("a", 100)],
    score: { freeContext: 0 },
    thresholds: [25],
  });

  assert.equal(result.thresholds[0].estimate.status, "unavailable-capacity");
  assert.equal(result.thresholds[0].measured.status, "unavailable-capacity");
  assert.equal(result.thresholds[0].timing, "undetermined");
});

test("zero free space with resident tokens remains scoreable", () => {
  const result = compareFirstWarningTiming({
    deliveries: [delivery("a")],
    measurements: [reading("a", 0)],
    score: { freeContext: 0, residentTokens: 100, residentCount: 1 },
    thresholds: [2],
  });

  assert.deepEqual(result.thresholds[0], {
    threshold: 2,
    estimate: { status: "reached", firstStep: 1 },
    measured: { status: "reached", firstStep: 1 },
    timing: "together",
  });
});

test("valid scores below every threshold remain never reached", () => {
  const result = compareFirstWarningTiming({
    deliveries: [delivery("a")],
    measurements: [reading("a", 0)],
    score: { totalContext: 1000 },
    thresholds: [25, 50, 75],
  });

  assert.deepEqual(
    result.thresholds.map(({ estimate, measured, timing }) => [
      estimate.status,
      measured.status,
      timing,
    ]),
    [
      ["never-reached", "never-reached", "together"],
      ["never-reached", "never-reached", "together"],
      ["never-reached", "never-reached", "together"],
    ],
  );
});

test("keeps a measured crossing before a missing measurement gap", () => {
  const result = compareFirstWarningTiming({
    deliveries: [delivery("crossing", "x".repeat(100)), delivery("gap")],
    measurements: [reading("crossing", 100)],
    score: { totalContext: 100 },
    thresholds: [25],
  });

  assert.deepEqual(result.thresholds[0].measured, {
    status: "reached",
    firstStep: 1,
  });
  assert.equal(result.thresholds[0].timing, "together");
});
