import test from "node:test";
import assert from "node:assert/strict";
import { compareEstimateLevels } from "../packages/core/src/estimate-level-comparison.ts";

// Helper to create synthetic context text of an exact character length so
// estimateItemSize(context) === Math.ceil(length / 4).
function syntheticText(tokens) {
  return "x".repeat(tokens * 4);
}

test("empty batch is complete with matching good levels", () => {
  const result = compareEstimateLevels({
    observations: [],
    contextWindow: 10000,
  });

  assert.equal(result.status, "complete");
  assert.equal(result.contextWindow, 10000);
  assert.equal(result.sampleCount, 0);
  assert.equal(result.unknownCount, 0);
  assert.equal(result.estimatedTokens, 0);
  assert.equal(result.measuredTokens, 0);
  assert.equal(result.signedTotalError, 0);
  assert.equal(result.totalAbsoluteError, 0);
  assert.equal(result.meanAbsoluteError, null);
  assert.equal(result.estimated.display, "0");
  assert.equal(result.estimated.level, "good");
  assert.equal(result.measured.display, "0");
  assert.equal(result.measured.level, "good");
  assert.equal(result.levelDiffers, false);
  assert.deepEqual(result.items, []);
});

test("offsetting per-item errors cancel out at the total score and level", () => {
  const contextA = syntheticText(500);
  const contextB = syntheticText(500);
  const result = compareEstimateLevels({
    observations: [
      {
        id: "synthetic-over",
        context: contextA,
        measuredTokens: 420,
        source: "synthetic:offsetting-over",
      },
      {
        id: "synthetic-under",
        context: contextB,
        measuredTokens: 580,
        source: "synthetic:offsetting-under",
      },
    ],
    contextWindow: 10000,
  });

  assert.equal(result.status, "complete");
  assert.equal(result.sampleCount, 2);
  assert.equal(result.estimatedTokens, 1000);
  assert.equal(result.measuredTokens, 1000);
  assert.equal(result.signedTotalError, 0);
  assert.equal(result.totalAbsoluteError, 160);
  assert.equal(result.meanAbsoluteError, 80);
  assert.equal(result.estimated.display, result.measured.display);
  assert.equal(result.estimated.level, result.measured.level);
  assert.equal(result.levelDiffers, false);

  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(contextA), false);
  assert.equal(serialized.includes("context"), true); // contextWindow key
  assert.equal(serialized.includes('"context"'), false);
});

test("detects underestimates and overestimates crossing each rounded threshold", () => {
  // With multiplier 5, itemCount 1, contextWindow 10000:
  // score = (1 + tokens / 20) / 2
  // 977 -> 24.925 (rounds to 24.9, good),       978 -> 24.95 (rounds to 25, warning)
  // 1977 -> 49.925 (rounds to 49.9, warning),   1978 -> 49.95 (rounds to 50, slow-down)
  // 2977 -> 74.925 (rounds to 74.9, slow-down), 2978 -> 74.95 (rounds to 75, strong-warning)
  const cases = [
    {
      name: "underestimate crosses good to warning",
      estimatedTokens: 977,
      measuredTokens: 978,
      expectedEstimatedDisplay: "24.9",
      expectedEstimatedLevel: "good",
      expectedMeasuredDisplay: "25",
      expectedMeasuredLevel: "warning",
    },
    {
      name: "overestimate crosses warning to good",
      estimatedTokens: 978,
      measuredTokens: 977,
      expectedEstimatedDisplay: "25",
      expectedEstimatedLevel: "warning",
      expectedMeasuredDisplay: "24.9",
      expectedMeasuredLevel: "good",
    },
    {
      name: "underestimate crosses warning to slow-down",
      estimatedTokens: 1977,
      measuredTokens: 1978,
      expectedEstimatedDisplay: "49.9",
      expectedEstimatedLevel: "warning",
      expectedMeasuredDisplay: "50",
      expectedMeasuredLevel: "slow-down",
    },
    {
      name: "overestimate crosses slow-down to warning",
      estimatedTokens: 1978,
      measuredTokens: 1977,
      expectedEstimatedDisplay: "50",
      expectedEstimatedLevel: "slow-down",
      expectedMeasuredDisplay: "49.9",
      expectedMeasuredLevel: "warning",
    },
    {
      name: "underestimate crosses slow-down to strong-warning",
      estimatedTokens: 2977,
      measuredTokens: 2978,
      expectedEstimatedDisplay: "74.9",
      expectedEstimatedLevel: "slow-down",
      expectedMeasuredDisplay: "75",
      expectedMeasuredLevel: "strong-warning",
    },
    {
      name: "overestimate crosses strong-warning to slow-down",
      estimatedTokens: 2978,
      measuredTokens: 2977,
      expectedEstimatedDisplay: "75",
      expectedEstimatedLevel: "strong-warning",
      expectedMeasuredDisplay: "74.9",
      expectedMeasuredLevel: "slow-down",
    },
  ];

  for (const tc of cases) {
    const result = compareEstimateLevels({
      observations: [
        {
          id: "synthetic-threshold-item",
          context: syntheticText(tc.estimatedTokens),
          measuredTokens: tc.measuredTokens,
          source: "synthetic:threshold",
        },
      ],
      contextWindow: 10000,
    });

    assert.equal(result.status, "complete", tc.name);
    assert.equal(
      result.estimated.display,
      tc.expectedEstimatedDisplay,
      tc.name,
    );
    assert.equal(result.estimated.level, tc.expectedEstimatedLevel, tc.name);
    assert.equal(result.measured.display, tc.expectedMeasuredDisplay, tc.name);
    assert.equal(result.measured.level, tc.expectedMeasuredLevel, tc.name);
    assert.equal(result.levelDiffers, true, tc.name);
    assert.equal(
      result.signedTotalError,
      tc.estimatedTokens - tc.measuredTokens,
      tc.name,
    );
  }
});

test("errors within the same rounded level report levelDiffers false", () => {
  const result = compareEstimateLevels({
    observations: [
      {
        id: "synthetic-same-level",
        context: syntheticText(976),
        measuredTokens: 977,
        source: "synthetic:same-level",
      },
    ],
    contextWindow: 10000,
  });

  assert.equal(result.status, "complete");
  assert.equal(result.estimated.display, "24.9");
  assert.equal(result.estimated.level, "good");
  assert.equal(result.measured.display, "24.9");
  assert.equal(result.measured.level, "good");
  assert.equal(result.signedTotalError, -1);
  assert.equal(result.levelDiffers, false);
});

test("incomplete batch retains estimate and marks comparison incomplete", () => {
  const secretContext = syntheticText(978);
  const result = compareEstimateLevels({
    observations: [
      {
        id: "synthetic-known",
        context: secretContext,
        measuredTokens: 900,
        source: "synthetic:known",
      },
      {
        id: "synthetic-missing-null",
        context: syntheticText(200),
        measuredTokens: null,
        source: "synthetic:missing-null",
      },
      {
        id: "synthetic-missing-undefined",
        context: syntheticText(100),
        source: "synthetic:missing-undefined",
      },
    ],
    contextWindow: 10000,
  });

  assert.equal(result.status, "incomplete");
  assert.equal(result.sampleCount, 1);
  assert.equal(result.unknownCount, 2);
  assert.equal(result.estimatedTokens, 1278);
  assert.equal(result.measuredTokens, null);
  assert.equal(result.signedTotalError, null);
  assert.equal(result.totalAbsoluteError, 78);
  assert.equal(result.meanAbsoluteError, 78);
  assert.equal(result.estimated.itemCount, 3);
  assert.equal(result.estimated.tokensUsed, 1278);
  assert.equal(result.estimated.level, "warning");
  assert.equal(result.measured, null);
  assert.equal(result.levelDiffers, null);

  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(secretContext), false);
  assert.equal(serialized.includes('"context"'), false);
});

test("keeps measured zero distinct from missing measurements", () => {
  const result = compareEstimateLevels({
    observations: [
      {
        id: "synthetic-measured-zero",
        context: syntheticText(978),
        measuredTokens: 0,
        source: "synthetic:measured-zero",
      },
    ],
    contextWindow: 10000,
  });

  assert.equal(result.status, "complete");
  assert.equal(result.sampleCount, 1);
  assert.equal(result.unknownCount, 0);
  assert.equal(result.estimatedTokens, 978);
  assert.equal(result.measuredTokens, 0);
  assert.equal(result.signedTotalError, 978);
  assert.equal(result.estimated.display, "25");
  assert.equal(result.estimated.level, "warning");
  assert.equal(result.measured.itemCount, 1);
  assert.equal(result.measured.tokensUsed, 0);
  assert.equal(result.measured.display, "0.5");
  assert.equal(result.measured.level, "good");
  assert.equal(result.levelDiffers, true);
});

test("normalizes negative zero measuredTokens in totals and item records", () => {
  const result = compareEstimateLevels({
    observations: [
      {
        id: "synthetic-neg-zero",
        context: "",
        measuredTokens: -0,
        source: "synthetic:neg-zero",
      },
    ],
    contextWindow: 10000,
  });

  assert.equal(result.status, "complete");
  assert.equal(Object.is(result.measuredTokens, 0), true);
  assert.equal(Object.is(result.signedTotalError, 0), true);
  assert.equal(Object.is(result.items[0].measuredTokens, 0), true);
});

test("rejects duplicate observation identities without leaking context text", () => {
  const secretContext = "do-not-leak-duplicate-context";
  assert.throws(
    () =>
      compareEstimateLevels({
        observations: [
          {
            id: "dup-id",
            context: secretContext,
            measuredTokens: 10,
            source: "synthetic:dup-1",
          },
          {
            id: "dup-id",
            context: "abcd",
            measuredTokens: 10,
            source: "synthetic:dup-2",
          },
        ],
        contextWindow: 10000,
      }),
    (error) => {
      assert.ok(error instanceof TypeError);
      assert.equal(error.message.includes(secretContext), false);
      return true;
    },
  );
});

test("rejects invalid input and contextWindow values", () => {
  assert.throws(() => compareEstimateLevels(null), TypeError);
  assert.throws(
    () => compareEstimateLevels({ observations: [], contextWindow: "10000" }),
    TypeError,
  );
  for (const contextWindow of [
    0,
    -1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ]) {
    assert.throws(
      () => compareEstimateLevels({ observations: [], contextWindow }),
      RangeError,
    );
  }
});

test("does not mutate frozen input objects", () => {
  const entry = Object.freeze({
    id: "synthetic-frozen",
    context: syntheticText(100),
    measuredTokens: 100,
    source: "synthetic:frozen",
  });
  const observations = Object.freeze([entry]);
  const input = Object.freeze({ observations, contextWindow: 10000 });

  const result = compareEstimateLevels(input);

  assert.equal(result.status, "complete");
  assert.equal(result.levelDiffers, false);
});
