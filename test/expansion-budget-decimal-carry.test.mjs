import test from "node:test";
import assert from "node:assert/strict";
import {
  addDecimalNumbers,
  calculateLoadScore,
} from "../packages/core/src/load-score.ts";
import { calculateScoreItemExpansionBudget } from "../packages/core/src/score-item-expansion-budget.ts";
import { calculateScoreJointExpansion } from "../packages/core/src/score-joint-expansion.ts";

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

function assertAgreesWithJointExpansion(
  result,
  input,
  itemIndex,
  targetLevel,
  expectedBudget,
) {
  assert.equal(result.status, "limited");
  assert.equal(result.targetLevel, targetLevel);
  assert.equal(result.additionalTokens, expectedBudget);
  assert.ok(Number.isSafeInteger(result.additionalTokens));
  assert.ok(result.additionalTokens >= 0);

  const jointAtBudget = calculateScoreJointExpansion(input, [
    { itemIndex, additionalTokens: result.additionalTokens },
  ]);
  const jointAtNext = calculateScoreJointExpansion(input, [
    { itemIndex, additionalTokens: result.additionalTokens + 1 },
  ]);

  assert.deepEqual(result.currentScore, jointAtBudget.baseline);
  assert.deepEqual(result.scoreAtBudget, jointAtBudget.finalScore);
  assert.deepEqual(result.scoreAtNextToken, jointAtNext.finalScore);

  assert.ok(
    levelRank[result.scoreAtBudget.level] < levelRank[targetLevel],
    `expected score at ${result.additionalTokens} (${result.scoreAtBudget.display}, ${result.scoreAtBudget.level}) to be below ${targetLevel}`,
  );
  assert.ok(
    levelRank[result.scoreAtNextToken.level] >= levelRank[targetLevel],
    `expected score at ${result.additionalTokens + 1} (${result.scoreAtNextToken.display}, ${result.scoreAtNextToken.level}) to reach ${targetLevel}`,
  );

  assert.equal(
    result.scoreAtBudget.contextCapacity,
    result.currentScore.contextCapacity,
  );
  assert.equal(
    result.scoreAtNextToken.contextCapacity,
    result.currentScore.contextCapacity,
  );
  assert.equal(result.scoreAtBudget.itemCount, result.currentScore.itemCount);
  assert.equal(
    result.scoreAtNextToken.itemCount,
    result.currentScore.itemCount,
  );
}

test("decimal carry tie at Warning (24.95 -> 25) leaves zero whole tokens", () => {
  // Confirm ordinary floating-point addition drops below the exact decimal sum.
  assert.notEqual(0.36 + 1, addDecimalNumbers(0.36, 1));
  assert.equal(addDecimalNumbers(0.36, 1), 1.36);

  const input = {
    items: [
      { kind: "skill", tokens: 0.36, loaded: true },
      { kind: "skill", tokens: 94.44, loaded: true },
    ],
    totalContext: 1_000,
    multiplier: 5,
  };

  const result = calculateScoreItemExpansionBudget(input, 0, "warning");
  assertAgreesWithJointExpansion(result, input, 0, "warning", 0);
  assert.equal(result.scoreAtBudget.tokensUsed, 94.8);
  assert.equal(result.scoreAtBudget.display, "24.7");
  assert.equal(result.scoreAtBudget.level, "good");
  assert.equal(result.scoreAtNextToken.tokensUsed, 95.8);
  assert.equal(result.scoreAtNextToken.rawScore, 24.95);
  assert.equal(result.scoreAtNextToken.display, "25");
  assert.equal(result.scoreAtNextToken.level, "warning");
});

test("analogous decimal carry ties around 50 and 75 and with a non-default multiplier", () => {
  const cases = [
    {
      name: "slow-down tie (49.95 -> 50) at multiplier 5",
      input: {
        items: [
          { kind: "skill", tokens: 0.36, loaded: true },
          { kind: "skill", tokens: 194.44, loaded: true },
        ],
        totalContext: 1_000,
        multiplier: 5,
      },
      targetLevel: "slow-down",
      expectedBudget: 0,
      expectedNextTokens: 195.8,
      expectedNextRaw: 49.95,
      expectedNextDisplay: "50",
    },
    {
      name: "strong-warning tie (74.95 -> 75) at multiplier 5",
      input: {
        items: [
          { kind: "skill", tokens: 0.36, loaded: true },
          { kind: "skill", tokens: 294.44, loaded: true },
        ],
        totalContext: 1_000,
        multiplier: 5,
      },
      targetLevel: "strong-warning",
      expectedBudget: 0,
      expectedNextTokens: 295.8,
      expectedNextRaw: 74.95,
      expectedNextDisplay: "75",
    },
    {
      name: "warning tie (24.95 -> 25) at non-default multiplier 2.5",
      input: {
        items: [
          { kind: "skill", tokens: 0.36, loaded: true },
          { kind: "skill", tokens: 190.24, loaded: true },
        ],
        totalContext: 1_000,
        multiplier: 2.5,
      },
      targetLevel: "warning",
      expectedBudget: 0,
      expectedNextTokens: 191.6,
      expectedNextRaw: 24.95,
      expectedNextDisplay: "25",
    },
    {
      name: "slow-down tie (49.95 -> 50) at non-default multiplier 2.5",
      input: {
        items: [
          { kind: "skill", tokens: 0.36, loaded: true },
          { kind: "skill", tokens: 390.24, loaded: true },
        ],
        totalContext: 1_000,
        multiplier: 2.5,
      },
      targetLevel: "slow-down",
      expectedBudget: 0,
      expectedNextTokens: 391.6,
      expectedNextRaw: 49.95,
      expectedNextDisplay: "50",
    },
  ];

  for (const tc of cases) {
    const result = calculateScoreItemExpansionBudget(
      tc.input,
      0,
      tc.targetLevel,
    );
    assertAgreesWithJointExpansion(
      result,
      tc.input,
      0,
      tc.targetLevel,
      tc.expectedBudget,
    );
    assert.equal(
      result.scoreAtNextToken.tokensUsed,
      tc.expectedNextTokens,
      tc.name,
    );
    assert.equal(result.scoreAtNextToken.rawScore, tc.expectedNextRaw, tc.name);
    assert.equal(
      result.scoreAtNextToken.display,
      tc.expectedNextDisplay,
      tc.name,
    );
  }
});

test("matches direct decimal expansion with free space plus measured residents and omitted resident totals", () => {
  // Listed resident neighbor: 94.44 tokens measured at 94.44, free space 905.56 -> capacity 1000.
  const listedInput = {
    items: [
      { kind: "skill", tokens: 0.36, loaded: true },
      {
        kind: "skill",
        tokens: 94.44,
        loaded: true,
        resident: true,
        residentTokens: 94.44,
      },
    ],
    freeContext: 905.56,
    multiplier: 5,
  };

  // Equivalent input with the resident neighbor omitted via residentCount + residentTokens.
  const omittedInput = {
    items: [{ kind: "skill", tokens: 0.36, loaded: true }],
    freeContext: 905.56,
    residentCount: 1,
    residentTokens: 94.44,
    multiplier: 5,
  };

  const listedResult = calculateScoreItemExpansionBudget(
    listedInput,
    0,
    "warning",
  );
  const omittedResult = calculateScoreItemExpansionBudget(
    omittedInput,
    0,
    "warning",
  );

  assertAgreesWithJointExpansion(listedResult, listedInput, 0, "warning", 0);
  assertAgreesWithJointExpansion(omittedResult, omittedInput, 0, "warning", 0);

  assert.deepEqual(omittedResult.currentScore, listedResult.currentScore);
  assert.deepEqual(omittedResult.scoreAtBudget, listedResult.scoreAtBudget);
  assert.deepEqual(
    omittedResult.scoreAtNextToken,
    listedResult.scoreAtNextToken,
  );
  assert.equal(listedResult.currentScore.contextCapacity, 1_000);
  assert.equal(listedResult.scoreAtNextToken.display, "25");
});

test("keeps initial resident space fixed when a resident skill grows", () => {
  // Resident skill starts at 0.36 tokens (measured at 0.36, residentTokens omitted).
  // Free space is 999.64, so capacity is 999.64 + 0.36 = 1000 and must remain fixed as it grows.
  const omittedResidentTokens = {
    items: [
      { kind: "skill", tokens: 0.36, loaded: true, resident: true },
      { kind: "skill", tokens: 94.44, loaded: true },
    ],
    freeContext: 999.64,
    multiplier: 5,
  };

  const explicitResidentTokens = {
    items: [
      {
        kind: "skill",
        tokens: 0.36,
        loaded: true,
        resident: true,
        residentTokens: 0.36,
      },
      { kind: "skill", tokens: 94.44, loaded: true },
    ],
    freeContext: 999.64,
    multiplier: 5,
  };

  const omittedRes = calculateScoreItemExpansionBudget(
    omittedResidentTokens,
    0,
    "warning",
  );
  const explicitRes = calculateScoreItemExpansionBudget(
    explicitResidentTokens,
    0,
    "warning",
  );

  assertAgreesWithJointExpansion(
    omittedRes,
    omittedResidentTokens,
    0,
    "warning",
    0,
  );
  assertAgreesWithJointExpansion(
    explicitRes,
    explicitResidentTokens,
    0,
    "warning",
    0,
  );
  assert.deepEqual(omittedRes.scoreAtBudget, explicitRes.scoreAtBudget);
  assert.deepEqual(omittedRes.scoreAtNextToken, explicitRes.scoreAtNextToken);
  assert.equal(omittedRes.currentScore.contextCapacity, 1_000);
  assert.equal(omittedRes.scoreAtBudget.contextCapacity, 1_000);
  assert.equal(omittedRes.scoreAtNextToken.contextCapacity, 1_000);
  // Original input must remain untouched.
  assert.equal(omittedResidentTokens.items[0].residentTokens, undefined);
  assert.equal(omittedResidentTokens.items[0].tokens, 0.36);
});

test("handles retained text, hidden definitions, and unknown capacity", () => {
  const input = {
    items: [
      { kind: "skill", tokens: 0.36, loaded: true },
      // Retained text from an unloaded skill (still counted).
      {
        kind: "skill",
        tokens: 94.44,
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 94.44,
      },
      // Hidden code-mode tool definition (not counted, residentTokens 0).
      {
        kind: "tool",
        tokens: 5_000,
        loaded: true,
        definitionInContext: false,
        resident: true,
        residentTokens: 0,
      },
    ],
    freeContext: 905.56,
    multiplier: 5,
  };

  const result = calculateScoreItemExpansionBudget(input, 0, "warning");
  assertAgreesWithJointExpansion(result, input, 0, "warning", 0);
  assert.equal(result.currentScore.itemCount, 2);
  assert.equal(result.currentScore.contextCapacity, 1_000);
  assert.equal(result.scoreAtNextToken.display, "25");

  // Unknown capacity: omitted context.
  const omittedCap = calculateScoreItemExpansionBudget(
    { items: [{ kind: "skill", tokens: 0.36, loaded: true }] },
    0,
    "warning",
  );
  assert.equal(omittedCap.status, "unknown-capacity");
  assert.equal(omittedCap.additionalTokens, null);
  assert.equal(omittedCap.currentScore.contextCapacity, null);

  // Unknown capacity: zero context.
  const zeroCap = calculateScoreItemExpansionBudget(
    {
      items: [{ kind: "skill", tokens: 0.36, loaded: true }],
      freeContext: 0,
    },
    0,
    "warning",
  );
  assert.equal(zeroCap.status, "unknown-capacity");
  assert.equal(zeroCap.additionalTokens, null);
  assert.equal(zeroCap.currentScore.contextCapacity, 0);
});

test("preserves existing range errors for invalid arguments and unrepresentable endpoints", () => {
  const input = {
    items: [
      { kind: "skill", tokens: 10, loaded: true },
      { kind: "skill", tokens: 10, loaded: false },
      {
        kind: "tool",
        tokens: 10,
        loaded: true,
        definitionInContext: false,
      },
    ],
    totalContext: 1_000,
  };

  assert.throws(
    () => calculateScoreItemExpansionBudget(input, -1, "warning"),
    RangeError,
  );
  assert.throws(
    () => calculateScoreItemExpansionBudget(input, 3, "warning"),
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
    () => calculateScoreItemExpansionBudget(input, 0, "good"),
    RangeError,
  );
  assert.throws(
    () =>
      calculateScoreItemExpansionBudget(
        {
          items: [{ kind: "skill", tokens: 2 ** 53, loaded: true }],
          totalContext: 2 ** 53 + 2,
          multiplier: 0.489,
        },
        0,
        "warning",
      ),
    RangeError,
  );
});

test("preserves the five documented examples and agrees with joint expansion", () => {
  const examples = [
    {
      name: "14.5 (20 tools of 900, 1M at start)",
      input: { items: loadedTools(20, 900), totalContext: 1_000_000 },
      raw: 14.5,
      display: "14.5",
      level: "good",
      targetLevel: "warning",
      expectedBudget: 41_799,
    },
    {
      name: "17.5 (20 tools of 300, 200K at start)",
      input: { items: loadedTools(20, 300), totalContext: 200_000 },
      raw: 17.5,
      display: "17.5",
      level: "good",
      targetLevel: "warning",
      expectedBudget: 5_959,
    },
    {
      name: "32.5 (20 tools of 900, 200K at start)",
      input: { items: loadedTools(20, 900), totalContext: 200_000 },
      raw: 32.5,
      display: "32.5",
      level: "warning",
      targetLevel: "slow-down",
      expectedBudget: 13_959,
    },
    {
      name: "56.875 (20 tools of 300, 32K free)",
      input: { items: loadedTools(20, 300), freeContext: 32_000 },
      raw: 56.875,
      display: "56.9",
      level: "slow-down",
      targetLevel: "strong-warning",
      expectedBudget: 2_313,
    },
    {
      name: "85 (20 tools of 900, 60K free)",
      input: { items: loadedTools(20, 900), freeContext: 60_000 },
      raw: 85,
      display: "85",
      level: "strong-warning",
      targetLevel: "strong-warning",
      expectedStatus: "already-reached",
    },
  ];

  for (const example of examples) {
    const baseline = calculateLoadScore(example.input);
    assert.equal(baseline.rawScore, example.raw, example.name);
    assert.equal(baseline.display, example.display, example.name);
    assert.equal(baseline.level, example.level, example.name);

    const result = calculateScoreItemExpansionBudget(
      example.input,
      0,
      example.targetLevel,
    );
    assert.deepEqual(result.currentScore, baseline, example.name);
    if (example.expectedStatus === "already-reached") {
      assert.equal(result.status, "already-reached", example.name);
      assert.equal(result.additionalTokens, 0, example.name);
    } else {
      assertAgreesWithJointExpansion(
        result,
        example.input,
        0,
        example.targetLevel,
        example.expectedBudget,
      );
    }
  }
});
