import test from "node:test";
import assert from "node:assert/strict";
import { compareSplitLoad } from "../packages/core/src/score-split-load-comparison.ts";

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

test("matches all five documented examples as split-load controls", () => {
  const cases = [
    [loadedTools(20, 900), { totalContext: 1_000_000 }, 14.5, "14.5", "good"],
    [loadedTools(20, 300), { totalContext: 200_000 }, 17.5, "17.5", "good"],
    [loadedTools(20, 900), { totalContext: 200_000 }, 32.5, "32.5", "warning"],
    [
      loadedTools(20, 300),
      { freeContext: 32_000 },
      56.875,
      "56.9",
      "slow-down",
    ],
    [loadedTools(20, 900), { freeContext: 60_000 }, 85, "85", "strong-warning"],
  ];

  for (const [items, context, raw, display, level] of cases) {
    const firstStep = items.slice(0, 10);
    const secondStep = items.slice(10);
    const result = compareSplitLoad({
      initial: { items: [], ...context },
      firstStep,
      secondStep,
      secondFreeContext:
        context.freeContext !== undefined
          ? context.freeContext -
            firstStep.reduce((sum, i) => sum + i.tokens, 0)
          : context.totalContext -
            firstStep.reduce((sum, i) => sum + i.tokens, 0),
    });

    assert.equal(result.singleLoad.score.rawScore, raw);
    assert.equal(result.singleLoad.display, display);
    assert.equal(result.singleLoad.level, level);

    assert.equal(result.splitUnchangedCapacity.score.rawScore, raw);
    assert.equal(result.splitUnchangedCapacity.display, display);
    assert.equal(result.splitUnchangedCapacity.level, level);

    assert.equal(result.splitWithNewReading.score.rawScore, raw);
    assert.equal(result.splitWithNewReading.display, display);
    assert.equal(result.splitWithNewReading.level, level);

    assert.equal(result.stepChangeEffect.rawScoreDelta, 0);
    assert.equal(result.stepChangeEffect.capacityDifference, 0);
    assert.equal(result.measurementEffect.rawScoreDelta, 0);
    assert.equal(result.measurementEffect.capacityDifference, 0);
    assert.equal(result.totalDifference.capacityDifference, 0);
    assert.deepEqual(result.totalDifference.crossedLevels, []);
  }
});

test("isolates the effect of an intervening free-space reading from unchanged capacity", () => {
  const result = compareSplitLoad({
    initial: { items: [], totalContext: 200_000 },
    firstStep: loadedTools(10, 900),
    secondStep: loadedTools(10, 900),
    // Suppose conversation between step 1 and step 2 consumed extra space,
    // leaving 51,000 free with 9,000 resident from step 1 (capacity = 60,000).
    secondFreeContext: 51_000,
  });

  assert.equal(result.singleLoad.score.contextCapacity, 200_000);
  assert.equal(result.singleLoad.score.rawScore, 32.5);
  assert.equal(result.singleLoad.display, "32.5");
  assert.equal(result.singleLoad.level, "warning");

  assert.equal(result.splitUnchangedCapacity.score.contextCapacity, 200_000);
  assert.equal(result.splitUnchangedCapacity.score.rawScore, 32.5);
  assert.equal(result.splitUnchangedCapacity.residentTokens, 0);

  assert.equal(result.splitWithNewReading.residentTokens, 9_000);
  assert.equal(result.splitWithNewReading.score.contextCapacity, 60_000);
  assert.equal(result.splitWithNewReading.score.rawScore, 85);
  assert.equal(result.splitWithNewReading.display, "85");
  assert.equal(result.splitWithNewReading.level, "strong-warning");

  assert.equal(result.stepChangeEffect.capacityDifference, 0);
  assert.equal(result.stepChangeEffect.rawScoreDelta, 0);

  assert.equal(result.measurementEffect.capacityDifference, -140_000);
  assert.equal(result.measurementEffect.residentTokensDelta, 9_000);
  assert.equal(result.measurementEffect.rawScoreDelta, 52.5);
  assert.equal(result.measurementEffect.displayChanged, true);
  assert.equal(result.measurementEffect.levelChanged, true);
  assert.deepEqual(result.measurementEffect.crossedLevels, [
    "slow-down",
    "strong-warning",
  ]);
});

test("detects half-up rounding threshold crossings from a new reading", () => {
  // Choose a single load at raw score 24.94 (displays "24.9", level "good")
  // and a new reading that lifts raw score to 24.95 (rounds half-up to "25", level "warning").
  // With 1 tool of 12,400 tokens and multiplier (2 * s - 1) / 12.4:
  // Using exact decimal values: 1 tool of 980 tokens, 1 tool of 1000 tokens -> 2 items, 1980 tokens.
  // With multiplier 5: score = (2 + 5 * 1980 / C * 100) / 2 = 1 + 495000 / C.
  // For rawScore = 24.95 -> 495000 / C = 23.95 -> pick exact C via 1000-token items:
  // Better: 1 tool of 1000 tokens, multiplier = 4.9 -> score = (1 + 4.9 * 1000/C * 100) / 2.
  // Or 2 items, 958 tokens total, multiplier 5: score = 1 + 239500 / C.
  // At C = 10_000: raw = 24.95, display = "25", level = "warning".
  // At C = 10_021: raw = 24.90..., display = "24.9", level = "good".
  const result = compareSplitLoad({
    initial: { items: [], totalContext: 10_021, multiplier: 5 },
    firstStep: [{ kind: "tool", tokens: 479, loaded: true }],
    secondStep: [{ kind: "tool", tokens: 479, loaded: true }],
    // 9,521 free + 479 resident = 10,000 capacity -> exact rawScore 24.95 -> "25" warning.
    secondFreeContext: 9_521,
  });

  assert.equal(result.singleLoad.display, "24.9");
  assert.equal(result.singleLoad.level, "good");

  assert.equal(result.splitUnchangedCapacity.display, "24.9");
  assert.equal(result.splitUnchangedCapacity.level, "good");

  assert.equal(result.splitWithNewReading.score.contextCapacity, 10_000);
  assert.equal(result.splitWithNewReading.score.rawScore, 24.95);
  assert.equal(result.splitWithNewReading.display, "25");
  assert.equal(result.splitWithNewReading.level, "warning");

  assert.equal(result.measurementEffect.capacityDifference, -21);
  assert.equal(result.measurementEffect.displayChanged, true);
  assert.equal(result.measurementEffect.levelChanged, true);
  assert.deepEqual(result.measurementEffect.crossedLevels, ["warning"]);
});

test("handles a retained skill expanding between steps in both replays", () => {
  const result = compareSplitLoad({
    initial: {
      items: [
        {
          key: "guide",
          kind: "skill",
          tokens: 1_000,
          loaded: false,
          resident: true,
        },
      ],
      freeContext: 19_000,
    },
    firstStep: [{ key: "t1", kind: "tool", tokens: 2_000, loaded: true }],
    secondStep: [{ key: "t2", kind: "tool", tokens: 2_000, loaded: true }],
    betweenSteps: [{ key: "guide", tokens: 3_000 }],
    // Second reading taken after expansion: 15,000 free + (3,000 + 2,000) resident = 20,000 capacity.
    secondFreeContext: 15_000,
  });

  // Single load has no expansion: items = 3, tokens = 5,000, capacity = 20,000 (19,000 + 1,000).
  assert.equal(result.singleLoad.score.tokensUsed, 5_000);
  assert.equal(result.singleLoad.score.contextCapacity, 20_000);
  assert.equal(result.singleLoad.residentTokens, 1_000);

  // Unchanged capacity replay reflects expansion in tokensUsed, but keeps initial residentTokens = 1,000.
  assert.equal(result.splitUnchangedCapacity.score.tokensUsed, 7_000);
  assert.equal(result.splitUnchangedCapacity.residentTokens, 1_000);
  assert.equal(result.splitUnchangedCapacity.score.contextCapacity, 20_000);
  assert.ok(result.stepChangeEffect.rawScoreDelta > 0);
  assert.equal(result.stepChangeEffect.capacityDifference, 0);

  // New reading counts both the expanded retained skill (3,000) and step 1 tool (2,000) as resident.
  assert.equal(result.splitWithNewReading.score.tokensUsed, 7_000);
  assert.equal(result.splitWithNewReading.residentTokens, 5_000);
  assert.equal(result.splitWithNewReading.score.contextCapacity, 20_000);
  assert.equal(result.measurementEffect.residentTokensDelta, 4_000);
  assert.equal(result.measurementEffect.capacityDifference, 0);
  assert.equal(result.measurementEffect.rawScoreDelta, 0);
});

test("supports explicit pre-expansion residentTokens on a between-step skill growth", () => {
  const result = compareSplitLoad({
    initial: {
      items: [
        {
          key: "guide",
          kind: "skill",
          tokens: 1_000,
          loaded: true,
          resident: true,
        },
      ],
      freeContext: 9_000,
    },
    firstStep: [],
    secondStep: [],
    betweenSteps: [{ key: "guide", tokens: 3_000, residentTokens: 1_000 }],
    secondFreeContext: 9_000,
  });

  // Reading happened before expansion completed, so actual residentTokens stays 1,000.
  assert.equal(result.splitWithNewReading.score.tokensUsed, 3_000);
  assert.equal(result.splitWithNewReading.residentTokens, 1_000);
  assert.equal(result.splitWithNewReading.score.contextCapacity, 10_000);
  assert.equal(result.measurementEffect.residentTokensDelta, 0);
  assert.equal(result.measurementEffect.capacityDifference, 0);
});

test("excludes unseen code-mode tool definitions from counts, tokens, and resident capacity", () => {
  const result = compareSplitLoad({
    initial: { items: [], totalContext: 100_000 },
    firstStep: [
      { key: "visible", kind: "tool", tokens: 1_000, loaded: true },
      {
        key: "hidden",
        kind: "tool",
        tokens: 5_000,
        loaded: true,
        definitionInContext: false,
      },
    ],
    secondStep: [
      {
        kind: "tool",
        tokens: 4_000,
        loaded: true,
        definitionInContext: false,
      },
    ],
    secondFreeContext: 49_000,
  });

  // Only "visible" counts in items, tokens, and resident capacity.
  assert.equal(result.singleLoad.score.itemCount, 1);
  assert.equal(result.singleLoad.score.tokensUsed, 1_000);

  assert.equal(result.splitWithNewReading.score.itemCount, 1);
  assert.equal(result.splitWithNewReading.score.tokensUsed, 1_000);
  assert.equal(result.splitWithNewReading.residentTokens, 1_000);
  assert.equal(result.splitWithNewReading.score.contextCapacity, 50_000);
  assert.equal(result.measurementEffect.capacityDifference, -50_000);
});

test("returns unknown when second capacity is omitted without inferring free space", () => {
  const result = compareSplitLoad({
    initial: { items: [], totalContext: 200_000 },
    firstStep: loadedTools(10, 900),
    secondStep: loadedTools(10, 900),
    // secondFreeContext intentionally omitted
  });

  assert.equal(result.singleLoad.score.contextCapacity, 200_000);
  assert.equal(result.singleLoad.display, "32.5");
  assert.equal(result.singleLoad.level, "warning");

  assert.equal(result.splitUnchangedCapacity.score.contextCapacity, 200_000);
  assert.equal(result.splitUnchangedCapacity.display, "32.5");

  assert.equal(result.splitWithNewReading.score.contextCapacity, null);
  assert.equal(result.splitWithNewReading.score.rawScore, null);
  assert.equal(result.splitWithNewReading.display, "unknown");
  assert.equal(result.splitWithNewReading.level, null);
  // Resident tokens from step 1 are still reported accurately.
  assert.equal(result.splitWithNewReading.residentTokens, 9_000);

  assert.equal(result.measurementEffect.capacityDifference, null);
  assert.equal(result.measurementEffect.rawScoreDelta, null);
  assert.equal(result.measurementEffect.displayChanged, true);
  assert.equal(result.measurementEffect.levelChanged, true);
  assert.deepEqual(result.measurementEffect.crossedLevels, []);
  assert.equal(result.totalDifference.capacityDifference, null);
});

test("treats secondFreeContext of 0 as a known measurement", () => {
  const result = compareSplitLoad({
    initial: { items: [], totalContext: 100_000 },
    firstStep: loadedTools(2, 5_000),
    secondStep: loadedTools(1, 5_000),
    secondFreeContext: 0,
  });

  assert.equal(result.splitWithNewReading.residentTokens, 10_000);
  assert.equal(result.splitWithNewReading.score.contextCapacity, 10_000);
  assert.notEqual(result.splitWithNewReading.display, "unknown");
  assert.equal(result.measurementEffect.capacityDifference, -90_000);
});

test("preserves unlisted resident items without double counting", () => {
  const result = compareSplitLoad({
    initial: {
      items: [],
      freeContext: 20_000,
      residentCount: 5,
      residentTokens: 5_000,
    },
    firstStep: loadedTools(2, 1_000),
    secondStep: loadedTools(2, 1_000),
    secondFreeContext: 18_000,
  });

  assert.equal(result.singleLoad.residentTokens, 5_000);
  assert.equal(result.singleLoad.score.contextCapacity, 25_000);
  assert.equal(result.splitWithNewReading.residentTokens, 7_000);
  assert.equal(result.splitWithNewReading.score.contextCapacity, 25_000);
  assert.equal(result.measurementEffect.capacityDifference, 0);
  assert.equal(result.measurementEffect.residentTokensDelta, 2_000);
});

test("validates inputs, does not mutate input objects, and never recommends a load", () => {
  const input = {
    initial: {
      items: [
        { key: "s1", kind: "skill", tokens: 500, loaded: true, resident: true },
      ],
      freeContext: 10_000,
    },
    firstStep: [{ key: "t1", kind: "tool", tokens: 500, loaded: true }],
    secondStep: [{ kind: "tool", tokens: 500, loaded: true }],
    betweenSteps: [{ key: "s1", tokens: 800 }],
    secondFreeContext: 9_200,
  };
  const snapshot = JSON.stringify(input);
  const result = compareSplitLoad(input);
  assert.equal(JSON.stringify(input), snapshot);

  const keys = Object.keys(result).join(",").toLowerCase();
  assert.equal(keys.includes("recommend"), false);
  assert.equal(keys.includes("prefer"), false);
  assert.equal(keys.includes("choose"), false);

  assert.throws(
    () => compareSplitLoad({ ...input, secondFreeContext: -1 }),
    RangeError,
  );
  assert.throws(
    () => compareSplitLoad({ ...input, secondFreeContext: Number.NaN }),
    RangeError,
  );
  assert.throws(
    () =>
      compareSplitLoad({
        ...input,
        betweenSteps: [{ key: "missing", tokens: 100 }],
      }),
    RangeError,
  );
  assert.throws(
    () =>
      compareSplitLoad({
        ...input,
        firstStep: [{ key: "s1", kind: "tool", tokens: 100, loaded: true }],
      }),
    RangeError,
  );
  assert.throws(
    () =>
      compareSplitLoad({
        ...input,
        betweenSteps: [{ key: "s1", tokens: 100, loaded: "yes" }],
      }),
    TypeError,
  );
});
