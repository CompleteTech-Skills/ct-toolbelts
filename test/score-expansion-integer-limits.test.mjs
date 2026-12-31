import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateScoreItemExpansionBudget } from "../packages/core/src/score-item-expansion-budget.ts";

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

const levelRank = {
  good: 0,
  warning: 1,
  "slow-down": 2,
  "strong-warning": 3,
};

function expandForCheck(input, itemIndex, additionalTokens) {
  const items = input.items.map((item, idx) => {
    if (idx !== itemIndex) return { ...item };
    return {
      ...item,
      tokens: item.tokens + additionalTokens,
      ...(item.resident && item.residentTokens === undefined
        ? { residentTokens: item.tokens }
        : {}),
    };
  });
  return { ...input, items };
}

function assertDistinctEndpoints(result, input, itemIndex, targetLevel) {
  assert.equal(result.status, "limited");
  assert.equal(result.targetLevel, targetLevel);
  assert.ok(Number.isSafeInteger(result.additionalTokens));
  assert.ok(result.additionalTokens >= 0);
  assert.ok(Number.isSafeInteger(result.additionalTokens + 1));

  const baseTokens = input.items[itemIndex].tokens;
  const tokensAtBudget = baseTokens + result.additionalTokens;
  const tokensAtNext = baseTokens + (result.additionalTokens + 1);
  assert.ok(Number.isFinite(tokensAtBudget));
  assert.ok(Number.isFinite(tokensAtNext));
  assert.ok(
    tokensAtNext > tokensAtBudget,
    `expected distinct expanded token counts, got ${tokensAtBudget} and ${tokensAtNext}`,
  );

  const atBudget = calculateLoadScore(
    expandForCheck(input, itemIndex, result.additionalTokens),
  );
  const atNext = calculateLoadScore(
    expandForCheck(input, itemIndex, result.additionalTokens + 1),
  );

  assert.deepEqual(result.scoreAtBudget, atBudget);
  assert.deepEqual(result.scoreAtNextToken, atNext);
  assert.ok(
    levelRank[atBudget.level] < levelRank[targetLevel],
    `expected score at ${result.additionalTokens} (${atBudget.display}, ${atBudget.level}) below ${targetLevel}`,
  );
  assert.ok(
    levelRank[atNext.level] >= levelRank[targetLevel],
    `expected score at ${result.additionalTokens + 1} (${atNext.display}, ${atNext.level}) to reach ${targetLevel}`,
  );
  assert.equal(atBudget.contextCapacity, result.currentScore.contextCapacity);
  assert.equal(atNext.contextCapacity, result.currentScore.contextCapacity);
  assert.equal(atBudget.itemCount, result.currentScore.itemCount);
  assert.equal(atNext.itemCount, result.currentScore.itemCount);
}

test("preserves the five documented scores and verifies both sides against calculateLoadScore", () => {
  const examples = [
    {
      input: { items: loadedTools(20, 900), totalContext: 1_000_000 },
      raw: 14.5,
      display: "14.5",
      level: "good",
      warningBudget: 41_799,
    },
    {
      input: { items: loadedTools(20, 300), totalContext: 200_000 },
      raw: 17.5,
      display: "17.5",
      level: "good",
      warningBudget: 5_959,
    },
    {
      input: { items: loadedTools(20, 900), totalContext: 200_000 },
      raw: 32.5,
      display: "32.5",
      level: "warning",
      slowDownBudget: 13_959,
    },
    {
      input: { items: loadedTools(20, 300), freeContext: 32_000 },
      raw: 56.875,
      display: "56.9",
      level: "slow-down",
      strongWarningBudget: 2_313,
    },
    {
      input: { items: loadedTools(20, 900), freeContext: 60_000 },
      raw: 85,
      display: "85",
      level: "strong-warning",
    },
  ];

  for (const example of examples) {
    const score = calculateLoadScore(example.input);
    assert.equal(score.rawScore, example.raw);
    assert.equal(score.display, example.display);
    assert.equal(score.level, example.level);

    if (example.warningBudget !== undefined) {
      const result = calculateScoreItemExpansionBudget(
        example.input,
        0,
        "warning",
      );
      assert.equal(result.additionalTokens, example.warningBudget);
      assertDistinctEndpoints(result, example.input, 0, "warning");
    }
    if (example.slowDownBudget !== undefined) {
      const result = calculateScoreItemExpansionBudget(
        example.input,
        0,
        "slow-down",
      );
      assert.equal(result.additionalTokens, example.slowDownBudget);
      assertDistinctEndpoints(result, example.input, 0, "slow-down");
    }
    if (example.strongWarningBudget !== undefined) {
      const result = calculateScoreItemExpansionBudget(
        example.input,
        0,
        "strong-warning",
      );
      assert.equal(result.additionalTokens, example.strongWarningBudget);
      assertDistinctEndpoints(result, example.input, 0, "strong-warning");
    }
  }
});

test("rejects budgets whose upper endpoint exceeds MAX_SAFE_INTEGER", () => {
  // With count = 1, tokens = 0, capacity = 1e18, multiplier = 5,
  // warning boundary (24.95) needs ~9.78e16 tokens, well past MAX_SAFE_INTEGER.
  const hugeCapacity = {
    items: [{ kind: "skill", tokens: 0, loaded: true }],
    totalContext: 1e18,
    multiplier: 5,
  };
  assert.throws(
    () => calculateScoreItemExpansionBudget(hugeCapacity, 0, "warning"),
    RangeError,
  );

  // Construct an input whose exact budget is exactly Number.MAX_SAFE_INTEGER.
  // For count = 1, tokens = 0, target = warning (49.9 = 24.95 * 2):
  //   1 + multiplier * (k / capacity) * 100 = 49.9 => multiplier * 100 * k / capacity = 48.9
  // With multiplier = 0.489 and capacity = Number.MAX_SAFE_INTEGER + 1 (2^53):
  //   crossing = 2^53 = Number.MAX_SAFE_INTEGER + 1, so budget = Number.MAX_SAFE_INTEGER.
  //   budget + 1 is NOT a safe integer.
  const exactMaxSafe = {
    items: [{ kind: "skill", tokens: 0, loaded: true }],
    totalContext: Number.MAX_SAFE_INTEGER + 1,
    multiplier: 0.489,
  };
  assert.throws(
    () => calculateScoreItemExpansionBudget(exactMaxSafe, 0, "warning"),
    RangeError,
  );
});

test("allows MAX_SAFE_INTEGER - 1 when both endpoints are distinct safe integers", () => {
  // With count = 1, tokens = 0, multiplier = 0.489, capacity = Number.MAX_SAFE_INTEGER:
  //   crossing = Number.MAX_SAFE_INTEGER, budget = Number.MAX_SAFE_INTEGER - 1.
  //   Both budget and budget + 1 are safe integers and distinct on targetItem.tokens.
  const input = {
    items: [{ kind: "skill", tokens: 0, loaded: true }],
    totalContext: Number.MAX_SAFE_INTEGER,
    multiplier: 0.489,
  };
  const result = calculateScoreItemExpansionBudget(input, 0, "warning");
  assert.equal(result.additionalTokens, Number.MAX_SAFE_INTEGER - 1);
  assertDistinctEndpoints(result, input, 0, "warning");
  assert.equal(result.scoreAtBudget.display, "24.9");
  assert.equal(result.scoreAtNextToken.display, "25");
});

test("handles large finite base token counts accurately and rejects collapsed steps", () => {
  // Representable: base = MAX_SAFE_INTEGER - 2, capacity = 2 * MAX_SAFE_INTEGER, multiplier = 0.489.
  // Crossing at exact total = MAX_SAFE_INTEGER => budget = 1 (base+1 = MAX_SAFE_INTEGER - 1, base+2 = MAX_SAFE_INTEGER).
  const representable = {
    items: [
      { kind: "skill", tokens: Number.MAX_SAFE_INTEGER - 2, loaded: true },
    ],
    totalContext: 2 * Number.MAX_SAFE_INTEGER,
    multiplier: 0.489,
  };
  // At base = 9007199254740989, cap = 18014398509481982, mult = 0.489:
  // 0.489 * 100 * (base + k) / cap = 48.9 iff base + k = cap / 100? No, wait:
  // Use capacity = 18014398509481982? Wait: 48.9 / (0.489 * 100) = 1.
  // So crossing is at totalTokens = capacity.
  representable.totalContext = Number.MAX_SAFE_INTEGER;
  const okResult = calculateScoreItemExpansionBudget(
    representable,
    0,
    "warning",
  );
  assert.equal(okResult.additionalTokens, 1);
  assertDistinctEndpoints(okResult, representable, 0, "warning");
  assert.equal(okResult.scoreAtBudget.display, "24.9");
  assert.equal(okResult.scoreAtNextToken.display, "25");

  // Unrepresentable: base = 2^53 (9007199254740992), adding 1 collapses back to 2^53.
  const collapsedAtBase = {
    items: [{ kind: "skill", tokens: 2 ** 53, loaded: true }],
    totalContext: 2 ** 53 + 2,
    multiplier: 0.489,
  };
  assert.throws(
    () => calculateScoreItemExpansionBudget(collapsedAtBase, 0, "warning"),
    RangeError,
  );

  // Unrepresentable: base = 1e20 where adjacent integers collapse by thousands.
  const hugeBase = {
    items: [{ kind: "skill", tokens: 1e20, loaded: true }],
    totalContext: 1e22,
    multiplier: 5,
  };
  assert.throws(
    () => calculateScoreItemExpansionBudget(hugeBase, 0, "warning"),
    RangeError,
  );
});

test("rejects when a small budget added to a near-limit base overflows distinct steps", () => {
  // base = Number.MAX_SAFE_INTEGER, crossing at Number.MAX_SAFE_INTEGER + 10.
  // Even though budget = 9 is tiny, base + 9 and base + 10 collapse/skip past MAX_SAFE_INTEGER.
  const input = {
    items: [{ kind: "skill", tokens: Number.MAX_SAFE_INTEGER, loaded: true }],
    totalContext: Number.MAX_SAFE_INTEGER + 10,
    multiplier: 0.489,
  };
  assert.throws(
    () => calculateScoreItemExpansionBudget(input, 0, "warning"),
    RangeError,
  );
});

test("handles decimal multipliers and exact half-up transitions", () => {
  // Count = 1, tokens = 100, capacity = 1000, multiplier = 2.445.
  // Score = (1 + 2.445 * (100 + k) / 1000 * 100) / 2 = (1 + 0.2445 * (100 + k)) / 2
  // Crossing at 24.95 => 0.2445 * (100 + k) = 48.9 => 100 + k = 200 => k_cross = 100, budget = 99.
  const input = {
    items: [{ kind: "skill", tokens: 100, loaded: true }],
    totalContext: 1_000,
    multiplier: 2.445,
  };
  const result = calculateScoreItemExpansionBudget(input, 0, "warning");
  assert.equal(result.additionalTokens, 99);
  assertDistinctEndpoints(result, input, 0, "warning");
  assert.equal(result.scoreAtBudget.display, "24.8");
  assert.equal(result.scoreAtNextToken.display, "25");
  assert.equal(result.scoreAtNextToken.rawScore, 24.95);
});

test("preserves free space plus measured residents when residentTokens differs from current tokens and text is retained", () => {
  const input = {
    items: [
      // Target resident skill whose measured size (50) differs from current size (100).
      {
        kind: "skill",
        tokens: 100,
        loaded: true,
        resident: true,
        residentTokens: 50,
      },
      // Unloaded skill whose text is still retained in context (measured at 150, now 200).
      {
        kind: "skill",
        tokens: 200,
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 150,
      },
      // Hidden code-mode tool definition (not counted, measured 0).
      {
        kind: "tool",
        tokens: 5_000,
        loaded: true,
        definitionInContext: false,
        resident: true,
        residentTokens: 0,
      },
    ],
    // freeContext (800) + measured residents (50 + 150 + 0) = 1000 capacity.
    freeContext: 800,
    multiplier: 2.445,
  };
  // Count = 2, current tokens = 100 + 200 = 300, capacity = 1000.
  // Warning (49.9 = 24.95 * 2):
  //   2 + 0.2445 * (300 + k) = 49.9 => 0.2445 * (300 + k) = 47.9
  //   300 + k = 47.9 / 0.2445 = 195.91... (already reached!)
  // Slow-down (99.9 = 49.95 * 2):
  //   2 + 0.2445 * (300 + k) = 99.9 => 0.2445 * (300 + k) = 97.9
  //   300 + k = 97.9 / 0.2445 = 400.4089... => k_cross = 101, budget = 100.
  const result = calculateScoreItemExpansionBudget(input, 0, "slow-down");
  assert.equal(result.additionalTokens, 100);
  assertDistinctEndpoints(result, input, 0, "slow-down");
  assert.equal(result.currentScore.contextCapacity, 1_000);
  assert.equal(result.scoreAtBudget.contextCapacity, 1_000);
  assert.equal(result.scoreAtNextToken.contextCapacity, 1_000);
  assert.equal(result.currentScore.itemCount, 2);
  assert.equal(result.currentScore.tokensUsed, 300);
  assert.equal(result.scoreAtBudget.tokensUsed, 400);
  assert.equal(result.scoreAtNextToken.tokensUsed, 401);
});

test("uses exact token sums when currentScore.tokensUsed rounds differently from exact total", () => {
  // Large capacity and exact half-up transition with decimal freeContext + residentTokens.
  const input = {
    items: [
      {
        kind: "skill",
        tokens: 0.1,
        loaded: true,
        resident: true,
        residentTokens: 0.2,
      },
      {
        kind: "skill",
        tokens: 0.2,
        loaded: true,
      },
    ],
    freeContext: 999.8,
    multiplier: 2.395,
  };
  // Capacity = 999.8 + 0.2 = 1000. Count = 2. Exact tokens = 0.3.
  // Warning (49.9): 2 + 0.2395 * (0.3 + k) = 49.9 => 0.3 + k = 47.9 / 0.2395 = 200.
  //   k_cross = 200 => budget = 199.
  const result = calculateScoreItemExpansionBudget(input, 0, "warning");
  assert.equal(result.additionalTokens, 199);
  assertDistinctEndpoints(result, input, 0, "warning");
  assert.equal(result.currentScore.contextCapacity, 1_000);
});
