import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateScoreJointExpansion } from "../packages/core/src/score-joint-expansion.ts";

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

test("uses all five decisions examples as exact rounded baselines", () => {
  const examples = [
    [{ items: loadedTools(20, 900), totalContext: 1_000_000 }, "14.5", "good"],
    [{ items: loadedTools(20, 300), totalContext: 200_000 }, "17.5", "good"],
    [{ items: loadedTools(20, 900), totalContext: 200_000 }, "32.5", "warning"],
    [{ items: loadedTools(20, 300), freeContext: 32_000 }, "56.9", "slow-down"],
    [
      { items: loadedTools(20, 900), freeContext: 60_000 },
      "85",
      "strong-warning",
    ],
  ];

  for (const [input, display, level] of examples) {
    const result = calculateScoreJointExpansion(input, []);
    assert.deepEqual(result.baseline, calculateLoadScore(input));
    assert.equal(result.baseline.display, display);
    assert.equal(result.baseline.level, level);
    assert.deepEqual(result.finalScore, result.baseline);
    assert.equal(result.firstCrossing, null);
  }
});

test("finds the first crossing after individually safe ordered expansions", () => {
  const input = { items: loadedTools(20, 900), totalContext: 1_000_000 };
  const result = calculateScoreJointExpansion(input, [
    { itemIndex: 0, additionalTokens: 22_000 },
    { itemIndex: 1, additionalTokens: 22_000 },
  ]);

  assert.equal(result.steps[0].score.level, "good");
  assert.equal(result.steps[1].score.display, "25.5");
  assert.equal(result.steps[1].score.level, "warning");
  assert.deepEqual(result.firstCrossing, {
    step: 2,
    itemIndex: 1,
    from: "good",
    to: "warning",
    score: result.steps[1].score,
  });
  assert.equal(result.finalScore.tokensUsed, 62_000);
  assert.equal(result.finalScore.contextCapacity, 1_000_000);
});

test("preserves decimal token sums at a half-up crossing boundary", () => {
  const input = {
    items: [{ kind: "skill", tokens: 0.1, loaded: true }],
    totalContext: 800,
    multiplier: 489,
  };
  const result = calculateScoreJointExpansion(input, [
    { itemIndex: 0, additionalTokens: 0.7 },
  ]);

  assert.equal(result.finalScore.tokensUsed, 0.8);
  assert.equal(result.finalScore.display, "25");
  assert.equal(result.finalScore.level, "warning");
  assert.deepEqual(result.steps[0].score, result.finalScore);
  assert.deepEqual(result.firstCrossing, {
    step: 1,
    itemIndex: 0,
    from: "good",
    to: "warning",
    score: result.finalScore,
  });
});

test("keeps fractional totals exact across ordered item expansions", () => {
  const input = {
    items: [
      { kind: "skill", tokens: 0.1, loaded: true },
      { kind: "tool", tokens: 0.2, loaded: true },
    ],
  };
  const result = calculateScoreJointExpansion(input, [
    { itemIndex: 0, additionalTokens: 0.2 },
    { itemIndex: 1, additionalTokens: 0.1 },
  ]);

  assert.equal(result.steps[0].score.tokensUsed, 0.5);
  assert.equal(result.finalScore.tokensUsed, 0.6);
});

test("keeps measured capacity fixed and counts retained residents once", () => {
  const input = {
    items: [
      { kind: "skill", tokens: 100, loaded: true },
      {
        kind: "skill",
        tokens: 300,
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 300,
      },
    ],
    freeContext: 9_600,
  };
  const result = calculateScoreJointExpansion(input, [
    { itemIndex: 0, additionalTokens: 50 },
  ]);

  assert.equal(result.baseline.contextCapacity, 9_900);
  assert.equal(result.baseline.itemCount, 2);
  assert.equal(result.baseline.tokensUsed, 400);
  assert.equal(result.finalScore.contextCapacity, 9_900);
  assert.equal(result.finalScore.tokensUsed, 450);
});

test("reports unknown capacity and accepts zero growth", () => {
  const unknown = calculateScoreJointExpansion({ items: loadedTools(1, 100) }, [
    { itemIndex: 0, additionalTokens: 12 },
  ]);
  assert.equal(unknown.baseline.display, "unknown");
  assert.equal(unknown.finalScore.display, "unknown");
  assert.equal(unknown.firstCrossing, null);

  const zero = calculateScoreJointExpansion(
    { items: loadedTools(1, 100), totalContext: 10_000 },
    [{ itemIndex: 0, additionalTokens: 0 }],
  );
  assert.deepEqual(zero.finalScore, zero.baseline);
  assert.equal(zero.steps.length, 1);
  assert.equal(zero.firstCrossing, null);
});

test("rejects duplicate indices and invalid or uncounted targets", () => {
  const input = {
    items: [
      { kind: "skill", tokens: 100, loaded: true },
      { kind: "skill", tokens: 100, loaded: false },
    ],
    totalContext: 10_000,
  };
  assert.throws(
    () =>
      calculateScoreJointExpansion(input, [
        { itemIndex: 0, additionalTokens: 1 },
        { itemIndex: 0, additionalTokens: 2 },
      ]),
    RangeError,
  );
  for (const itemIndex of [-1, 0.5, 1, 2]) {
    assert.throws(
      () =>
        calculateScoreJointExpansion(input, [
          { itemIndex, additionalTokens: 1 },
        ]),
      RangeError,
    );
  }
  for (const additionalTokens of [-1, Infinity, NaN]) {
    assert.throws(
      () =>
        calculateScoreJointExpansion(input, [
          { itemIndex: 0, additionalTokens },
        ]),
      RangeError,
    );
  }
});
