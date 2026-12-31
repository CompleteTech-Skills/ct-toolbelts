import test from "node:test";
import assert from "node:assert/strict";
import { compareFirstWarningTiming } from "../packages/core/src/estimate-first-warning-timing.ts";

const key = (id, revision = "r1") => ({
  source: "synthetic:bookkeeping",
  id,
  revision,
  observationId: `obs-${id}`,
});

const deliveries = [
  { ...key("known-first"), context: "a".repeat(4) },
  { ...key("late-middle"), context: "b".repeat(5) },
  { ...key("known-last"), context: "c".repeat(9) },
];
const initiallyKnown = [
  { ...key("known-first"), measuredTokens: 20 },
  { ...key("known-last"), measuredTokens: 20 },
];
const suppliedMiddle = { ...key("late-middle"), measuredTokens: 5 };
const conflictingMiddle = { ...key("late-middle"), measuredTokens: 8 };
const unrelatedZero = { ...key("orphan", "r2"), measuredTokens: 0 };
const score = { totalContext: 100 };
const thresholds = [40, 60];

test("late corrections change measured warning evidence without moving estimates", () => {
  const missing = compareFirstWarningTiming({
    deliveries,
    measurements: initiallyKnown,
    score,
    thresholds,
  });

  assert.deepEqual(
    missing.pairing.items.map(({ estimatedTokens }) => estimatedTokens),
    [1, 2, 3],
  );
  assert.deepEqual(
    missing.thresholds.map(({ estimate, measured, timing }) => [
      estimate,
      measured,
      timing,
    ]),
    [
      [
        { status: "never-reached", firstStep: null },
        { status: "reached", firstStep: 1 },
        "late",
      ],
      [
        { status: "never-reached", firstStep: null },
        { status: "incomplete-prefix", firstStep: null, incompleteAtStep: 2 },
        "undetermined",
      ],
    ],
  );

  const completed = compareFirstWarningTiming({
    deliveries,
    measurements: [...initiallyKnown, suppliedMiddle],
    score,
    thresholds,
  });
  assert.deepEqual(
    completed.pairing.items.map(({ status, measuredTokens }) => [
      status,
      measuredTokens,
    ]),
    [
      ["paired", 20],
      ["paired", 5],
      ["paired", 20],
    ],
  );
  assert.deepEqual(
    completed.thresholds.map(({ estimate, measured, timing }) => [
      estimate,
      measured,
      timing,
    ]),
    [
      [
        { status: "never-reached", firstStep: null },
        { status: "reached", firstStep: 1 },
        "late",
      ],
      [
        { status: "never-reached", firstStep: null },
        { status: "reached", firstStep: 2 },
        "late",
      ],
    ],
  );

  const disputed = compareFirstWarningTiming({
    deliveries,
    measurements: [
      ...initiallyKnown,
      suppliedMiddle,
      conflictingMiddle,
      unrelatedZero,
    ],
    score,
    thresholds,
  });
  assert.deepEqual(
    disputed.pairing.items.map(({ status, measuredTokens }) => [
      status,
      measuredTokens,
    ]),
    [
      ["paired", 20],
      ["conflict", null],
      ["paired", 20],
    ],
  );
  assert.deepEqual(disputed.pairing.unmatchedMeasurements, [
    {
      ...key("orphan", "r2"),
      readingCount: 1,
      measurementStatus: "measured",
      measuredTokens: 0,
    },
  ]);
  assert.deepEqual(
    disputed.thresholds.map(({ estimate, measured, timing }) => [
      estimate,
      measured,
      timing,
    ]),
    [
      [
        { status: "never-reached", firstStep: null },
        { status: "reached", firstStep: 1 },
        "late",
      ],
      [
        { status: "never-reached", firstStep: null },
        { status: "incomplete-prefix", firstStep: null, incompleteAtStep: 2 },
        "undetermined",
      ],
    ],
  );
  assert.deepEqual(
    disputed.thresholds.map(({ estimate }) => estimate),
    completed.thresholds.map(({ estimate }) => estimate),
  );
  assert.equal(disputed.pairing.sampleCount, 2);
});
