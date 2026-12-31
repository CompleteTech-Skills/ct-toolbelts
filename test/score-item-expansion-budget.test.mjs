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

function assertFiniteBudget(result, input, itemIndex, targetLevel, expected) {
  assert.equal(result.status, "limited");
  assert.equal(result.targetLevel, targetLevel);
  assert.equal(result.additionalTokens, expected);
  assert.ok(Number.isInteger(result.additionalTokens));
  assert.ok(result.additionalTokens >= 0);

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
    `expected score at ${result.additionalTokens} (${atBudget.display}, ${atBudget.level}) to be below ${targetLevel}`,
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

test("covers all five decisions.md examples and checks both sides of every finite answer", () => {
  const examples = [
    {
      name: "14.5 (20 tools of 900, 1M at start)",
      input: { items: loadedTools(20, 900), totalContext: 1_000_000 },
      expectedDisplay: "14.5",
      expectedLevel: "good",
      targets: {
        warning: { status: "limited", tokens: 41_799, exactTie: true },
        "slow-down": { status: "limited", tokens: 141_799, exactTie: true },
        "strong-warning": {
          status: "limited",
          tokens: 241_799,
          exactTie: true,
        },
      },
    },
    {
      name: "17.5 (20 tools of 300, 200K at start)",
      input: { items: loadedTools(20, 300), totalContext: 200_000 },
      expectedDisplay: "17.5",
      expectedLevel: "good",
      targets: {
        warning: { status: "limited", tokens: 5_959, exactTie: true },
        "slow-down": { status: "limited", tokens: 25_959, exactTie: true },
        "strong-warning": {
          status: "limited",
          tokens: 45_959,
          exactTie: true,
        },
      },
    },
    {
      name: "32.5 (20 tools of 900, 200K at start)",
      input: { items: loadedTools(20, 900), totalContext: 200_000 },
      expectedDisplay: "32.5",
      expectedLevel: "warning",
      targets: {
        warning: { status: "already-reached" },
        "slow-down": { status: "limited", tokens: 13_959, exactTie: true },
        "strong-warning": {
          status: "limited",
          tokens: 33_959,
          exactTie: true,
        },
      },
    },
    {
      name: "56.9 (20 tools of 300, 32K free)",
      input: { items: loadedTools(20, 300), freeContext: 32_000 },
      expectedDisplay: "56.9",
      expectedLevel: "slow-down",
      targets: {
        warning: { status: "already-reached" },
        "slow-down": { status: "already-reached" },
        "strong-warning": {
          status: "limited",
          tokens: 2_313,
          exactTie: false,
        },
      },
    },
    {
      name: "85 (20 tools of 900, 60K free)",
      input: { items: loadedTools(20, 900), freeContext: 60_000 },
      expectedDisplay: "85",
      expectedLevel: "strong-warning",
      targets: {
        warning: { status: "already-reached" },
        "slow-down": { status: "already-reached" },
        "strong-warning": { status: "already-reached" },
      },
    },
  ];

  for (const example of examples) {
    const baseline = calculateLoadScore(example.input);
    assert.equal(baseline.display, example.expectedDisplay, example.name);
    assert.equal(baseline.level, example.expectedLevel, example.name);

    for (const [targetLevel, spec] of Object.entries(example.targets)) {
      const result = calculateScoreItemExpansionBudget(
        example.input,
        0,
        targetLevel,
      );
      assert.deepEqual(result.currentScore, baseline, example.name);

      if (spec.status === "already-reached") {
        assert.equal(result.status, "already-reached", example.name);
        assert.equal(result.additionalTokens, 0, example.name);
        assert.equal(result.targetLevel, targetLevel, example.name);
      } else {
        assertFiniteBudget(result, example.input, 0, targetLevel, spec.tokens);
        if (spec.exactTie) {
          const boundaryRaw =
            targetLevel === "warning"
              ? 24.95
              : targetLevel === "slow-down"
                ? 49.95
                : 74.95;
          assert.ok(
            Math.abs(result.scoreAtNextToken.rawScore - boundaryRaw) < 1e-12,
            `${example.name} @ ${targetLevel}: expected exact half-up tie ${boundaryRaw}, got ${result.scoreAtNextToken.rawScore}`,
          );
          assert.equal(
            result.scoreAtBudget.display,
            targetLevel === "warning"
              ? "24.9"
              : targetLevel === "slow-down"
                ? "49.9"
                : "74.9",
          );
          assert.equal(
            result.scoreAtNextToken.display,
            targetLevel === "warning"
              ? "25"
              : targetLevel === "slow-down"
                ? "50"
                : "75",
          );
        }
      }
    }
  }
});

test("preserves measurement-time residency when expanding a resident item", () => {
  // 1000 free + 200 resident skill = 1200 context capacity.
  // With multiplier 5 and count 1, warning boundary (24.95):
  // (1 + 5 * (200 + k) / 1200 * 100) / 2 = 24.95 => 200 + k = 117.36
  // Already at (1 + 5 * 200/1200 * 100)/2 = 42.1667 (warning).
  // Slow-down (49.95): (1 + 5 * (200 + k) / 1200 * 100) / 2 = 49.95
  //   5 * (200 + k) * 100 / 1200 = 98.9 => 200 + k = 237.36 => k_cross = 38, k = 37.
  const input = {
    items: [{ kind: "skill", tokens: 200, loaded: true, resident: true }],
    freeContext: 1_000,
  };
  const result = calculateScoreItemExpansionBudget(input, 0, "slow-down");
  assertFiniteBudget(result, input, 0, "slow-down", 37);
  assert.equal(result.currentScore.contextCapacity, 1_200);
  assert.equal(result.scoreAtBudget.contextCapacity, 1_200);
  assert.equal(result.scoreAtNextToken.contextCapacity, 1_200);

  // Also test when residentTokens is explicitly lower than current tokens.
  const measuredEarlier = {
    items: [
      {
        kind: "skill",
        tokens: 200,
        loaded: true,
        resident: true,
        residentTokens: 100,
      },
    ],
    freeContext: 1_100,
  };
  const earlierResult = calculateScoreItemExpansionBudget(
    measuredEarlier,
    0,
    "slow-down",
  );
  assertFiniteBudget(earlierResult, measuredEarlier, 0, "slow-down", 37);
  assert.equal(earlierResult.currentScore.contextCapacity, 1_200);
});

test("handles retained neighbors and hidden code-mode definitions accurately", () => {
  const input = {
    items: [
      // Target skill being expanded
      { kind: "skill", tokens: 100, loaded: true },
      // Retained unloaded neighbor (still in context, still counted)
      {
        kind: "skill",
        tokens: 300,
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 300,
      },
      // Hidden code-mode tool definition (not counted, residentTokens: 0)
      {
        kind: "tool",
        tokens: 5_000,
        loaded: true,
        definitionInContext: false,
        resident: true,
        residentTokens: 0,
      },
      // Unloaded tool removed from context (not counted, residentTokens: 0)
      {
        kind: "tool",
        tokens: 2_000,
        loaded: false,
        inContext: false,
      },
    ],
    freeContext: 9_700,
  };
  // Capacity = 9700 + 300 = 10000. Count = 2, Tokens = 400.
  // Current score = (2 + 5 * 4) / 2 = 11 (good).
  // Warning (24.95): (2 + 5 * (400 + k) / 10000 * 100) / 2 = 24.95
  //   => 2 + (400 + k) / 20 = 49.9 => 400 + k = 958 => k_cross = 558, k = 557.
  const result = calculateScoreItemExpansionBudget(input, 0, "warning");
  assertFiniteBudget(result, input, 0, "warning", 557);
  assert.equal(result.currentScore.contextCapacity, 10_000);
  assert.equal(result.currentScore.itemCount, 2);
  assert.equal(result.currentScore.tokensUsed, 400);
  assert.equal(result.scoreAtNextToken.rawScore, 24.95);
  assert.equal(result.scoreAtNextToken.display, "25");
});

test("distinguishes unknown capacity, zero multiplier, and already-reached level", () => {
  // Unknown capacity: omitted context
  const omitted = calculateScoreItemExpansionBudget(
    { items: loadedTools(1, 100) },
    0,
    "warning",
  );
  assert.equal(omitted.status, "unknown-capacity");
  assert.equal(omitted.additionalTokens, null);
  assert.equal(omitted.currentScore.display, "unknown");

  // Unknown capacity: zero context
  const zeroCap = calculateScoreItemExpansionBudget(
    { items: loadedTools(1, 100), freeContext: 0 },
    0,
    "warning",
  );
  assert.equal(zeroCap.status, "unknown-capacity");
  assert.equal(zeroCap.additionalTokens, null);

  // Zero multiplier while below target level -> zero-multiplier
  const zeroMultBelow = calculateScoreItemExpansionBudget(
    { items: loadedTools(10, 100), totalContext: 10_000, multiplier: 0 },
    0,
    "warning",
  );
  assert.equal(zeroMultBelow.status, "zero-multiplier");
  assert.equal(zeroMultBelow.additionalTokens, null);
  assert.equal(zeroMultBelow.currentScore.display, "5");
  assert.equal(zeroMultBelow.currentScore.level, "good");

  // Zero multiplier when item count alone reaches target level -> already-reached
  const zeroMultReached = calculateScoreItemExpansionBudget(
    { items: loadedTools(50, 100), totalContext: 10_000, multiplier: 0 },
    0,
    "warning",
  );
  assert.equal(zeroMultReached.status, "already-reached");
  assert.equal(zeroMultReached.additionalTokens, 0);
  assert.equal(zeroMultReached.currentScore.display, "25");
  assert.equal(zeroMultReached.currentScore.level, "warning");
});

test("allows zero additional tokens when one more token reaches the warning level", () => {
  // 20 tools of 900 at 1M has exact tie at k_cross = 41800, so starting at 42699
  // leaves room for 0 additional tokens.
  const items = loadedTools(20, 900);
  items[0] = { kind: "tool", tokens: 42_699, loaded: true };
  const input = { items, totalContext: 1_000_000 };
  const result = calculateScoreItemExpansionBudget(input, 0, "warning");
  assertFiniteBudget(result, input, 0, "warning", 0);
  assert.equal(result.scoreAtBudget.display, "24.9");
  assert.equal(result.scoreAtNextToken.display, "25");
});

test("supports custom positive multiplier and fractional token inputs without mutating input", () => {
  const input = Object.freeze({
    items: Object.freeze([
      Object.freeze({ kind: "skill", tokens: 0.5, loaded: true }),
      Object.freeze({ kind: "skill", tokens: 1.5, loaded: true }),
    ]),
    totalContext: 100,
    multiplier: 2,
  });
  // Count = 2, tokens = 2, capacity = 100, multiplier = 2
  // (2 + 2 * (2 + k) / 100 * 100) / 2 = 24.95 => 2 + 2 * (2 + k) = 49.9
  // 2 * (2 + k) = 47.9 => 2 + k = 23.95 => k_cross = 22, k = 21.
  const result = calculateScoreItemExpansionBudget(input, 0, "warning");
  assertFiniteBudget(result, input, 0, "warning", 21);
  assert.equal(input.items[0].tokens, 0.5);
});

test("rejects invalid item indices, uncounted target items, and invalid target levels", () => {
  const input = {
    items: [
      { kind: "skill", tokens: 100, loaded: true },
      { kind: "skill", tokens: 100, loaded: false },
      {
        kind: "tool",
        tokens: 100,
        loaded: true,
        definitionInContext: false,
      },
      {
        kind: "skill",
        tokens: 100,
        loaded: true,
        inContext: false,
      },
    ],
    totalContext: 10_000,
  };

  assert.throws(
    () => calculateScoreItemExpansionBudget(input, -1, "warning"),
    RangeError,
  );
  assert.throws(
    () => calculateScoreItemExpansionBudget(input, 4, "warning"),
    RangeError,
  );
  assert.throws(
    () => calculateScoreItemExpansionBudget(input, 0.5, "warning"),
    RangeError,
  );
  assert.throws(
    () => calculateScoreItemExpansionBudget(input, 1, "warning"),
    RangeError,
  );
  assert.throws(
    () => calculateScoreItemExpansionBudget(input, 2, "warning"),
    RangeError,
  );
  assert.throws(
    () => calculateScoreItemExpansionBudget(input, 3, "warning"),
    RangeError,
  );
  assert.throws(
    () => calculateScoreItemExpansionBudget(input, 0, "good"),
    RangeError,
  );
});
