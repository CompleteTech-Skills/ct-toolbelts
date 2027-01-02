import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateScoreMinimumMissingSize } from "../packages/core/src/score-minimum-missing-size.ts";

const levels = ["warning", "slow-down", "strong-warning"];
const rank = { good: 0, warning: 1, "slow-down": 2, "strong-warning": 3 };

function inputs(count, each, capacity, options = {}) {
  const items = Array.from({ length: count }, (_, index) => ({
    kind: "tool",
    tokens: index === count - 1 ? 0 : each,
    loaded: true,
    ...(index === count - 1 ? { inContext: true } : {}),
  }));
  return {
    score: { items, ...capacity, ...options },
    missingItems: [
      { itemIndex: count - 1, minTokens: 0, maxTokens: 2_000_000 },
    ],
  };
}

function replaceMissingSize(input, tokens) {
  const index = input.missingItems[0].itemIndex;
  return {
    ...input.score,
    items: input.score.items.map((item, i) =>
      i === index ? { ...item, tokens } : item,
    ),
  };
}

test("withholds one size from each of the five documented score examples", () => {
  const examples = [
    [900, { totalContext: 1_000_000 }, "14.5"],
    [300, { totalContext: 200_000 }, "17.5"],
    [900, { totalContext: 200_000 }, "32.5"],
    [300, { freeContext: 32_000 }, "56.9"],
    [900, { freeContext: 60_000 }, "85"],
  ];
  for (const [each, capacity, display] of examples) {
    const input = inputs(20, each, capacity);
    assert.equal(
      calculateLoadScore(replaceMissingSize(input, each)).display,
      display,
    );
    const result = calculateScoreMinimumMissingSize(input);
    assert.ok(result.possibleLevels);
    for (const level of result.levels) {
      if (level.status === "reachable") {
        const size = level.minimumAdditionalTokens;
        const atBoundary = calculateLoadScore(replaceMissingSize(input, size));
        const beforeBoundary = calculateLoadScore(
          replaceMissingSize(input, size - 1),
        );
        assert.ok(rank[atBoundary.level] >= rank[level.targetLevel]);
        assert.ok(rank[beforeBoundary.level] < rank[level.targetLevel]);
      }
    }
  }
});

test("combines multiple ranges and counts visible zero-token items", () => {
  const input = {
    score: {
      items: [
        { kind: "skill", tokens: 0, loaded: true },
        { kind: "tool", tokens: 0, loaded: true, inContext: true },
        { kind: "tool", tokens: 0, loaded: true, definitionInContext: false },
      ],
      totalContext: 100,
    },
    missingItems: [
      { itemIndex: 0, minTokens: 2, maxTokens: 4 },
      { itemIndex: 1, minTokens: 3, maxTokens: 6 },
    ],
  };
  const result = calculateScoreMinimumMissingSize(input);
  assert.equal(result.scoreAtMinimumSizes.itemCount, 2);
  assert.equal(result.scoreAtMinimumSizes.tokensUsed, 5);
  assert.equal(
    result.levels[0].minimumCombinedTokens,
    5 + result.levels[0].minimumAdditionalTokens,
  );
  assert.equal(result.levels[2].status, "unreachable");
});

test("keeps zero multiplier and unknown capacity unresolved or unreachable", () => {
  const zero = calculateScoreMinimumMissingSize({
    ...inputs(1, 0, { totalContext: 100 }),
    score: { ...inputs(1, 0, { totalContext: 100 }).score, multiplier: 0 },
  });
  assert.ok(zero.levels.every((level) => level.status === "unreachable"));

  const unknown = calculateScoreMinimumMissingSize(inputs(1, 0, {}));
  assert.equal(unknown.scoreAtMinimumSizes.level, null);
  assert.ok(
    unknown.levels.every((level) => level.status === "unknown-capacity"),
  );
});

test("holds measured resident contribution fixed and leaves unknown resident measurement unresolved", () => {
  const fixed = {
    score: {
      items: [
        {
          kind: "skill",
          tokens: 0,
          loaded: true,
          resident: true,
          residentTokens: 200,
        },
      ],
      freeContext: 1_000,
    },
    missingItems: [{ itemIndex: 0, minTokens: 0, maxTokens: 10_000 }],
  };
  const result = calculateScoreMinimumMissingSize(fixed);
  assert.equal(result.scoreAtMinimumSizes.contextCapacity, 1_200);
  assert.equal(result.scoreAtMinimumSizes.itemCount, 1);

  const unknown = calculateScoreMinimumMissingSize({
    score: {
      items: [{ kind: "skill", tokens: 0, loaded: true, resident: true }],
      freeContext: 1_000,
    },
    missingItems: [{ itemIndex: 0, minTokens: 0, maxTokens: 10_000 }],
  });
  assert.equal(unknown.scoreAtMinimumSizes.contextCapacity, null);
  assert.ok(
    unknown.levels.every((level) => level.status === "unknown-capacity"),
  );
});

test("retained text counts and a hidden tool definition does not", () => {
  const input = {
    score: {
      items: [
        { kind: "skill", tokens: 0, loaded: false, inContext: true },
        { kind: "tool", tokens: 0, loaded: true, definitionInContext: false },
      ],
      totalContext: 100,
    },
    missingItems: [{ itemIndex: 0, minTokens: 0, maxTokens: 10_000 }],
  };
  const result = calculateScoreMinimumMissingSize(input);
  assert.equal(result.scoreAtMinimumSizes.itemCount, 1);
});

test("lists only warning levels attained by an integer size in the range", () => {
  const result = calculateScoreMinimumMissingSize({
    score: {
      items: [{ kind: "skill", tokens: 0, loaded: true }],
      totalContext: 1,
      multiplier: 100,
    },
    missingItems: [{ itemIndex: 0, minTokens: 0, maxTokens: 1 }],
  });
  assert.deepEqual(result.possibleLevels, ["good", "strong-warning"]);
});
