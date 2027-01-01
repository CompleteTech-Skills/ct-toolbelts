import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { explainLoadScoreChange } from "../packages/core/src/score-change-attribution.ts";
import { calculateFirstDefinitionCost } from "../packages/core/src/score-first-definition-cost.ts";

const COMPONENT_ORDER = [
  "item-count",
  "occupied-tokens",
  "available-capacity",
  "multiplier",
];

function loadedTools(count, tokens, extra = {}) {
  return Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
    ...extra,
  }));
}

function hiddenTool(tokens = 300, extra = {}) {
  return {
    kind: "tool",
    tokens,
    loaded: true,
    definitionInContext: false,
    ...extra,
  };
}

function assertClose(actual, expected, message) {
  assert.ok(
    Math.abs(actual - expected) <= 1e-12,
    `${message}: expected ${expected}, got ${actual}`,
  );
}

test("retains half-point count and signed one-token changes with huge residentCount", () => {
  // At residentCount = 2**52, rawScore >= 2**51 where float64 ULP is 0.5,
  // so subtracting converted endpoints loses a 1-token occupied-space change.
  const residentCount = 2 ** 52;
  const residentTokens = 6_000;
  const freeContext = 26_000;
  const capacity = freeContext + residentTokens; // 32_000
  const oneTokenDelta = (5 * 100) / (2 * capacity); // 250 / 32_000 = 0.0078125
  const initialTokens = 100;
  const initialTokenDelta = (5 * initialTokens * 100) / (2 * capacity); // 0.78125

  const before = {
    items: [hiddenTool(initialTokens)],
    residentCount,
    residentTokens,
    freeContext,
  };
  const disclosed = {
    items: [
      {
        kind: "tool",
        tokens: initialTokens,
        loaded: true,
        definitionInContext: true,
      },
    ],
    residentCount,
    residentTokens,
    freeContext,
  };
  const resizedUp = {
    items: [
      {
        kind: "tool",
        tokens: initialTokens + 1,
        loaded: true,
        definitionInContext: true,
      },
    ],
    residentCount,
    residentTokens,
    freeContext,
  };

  // First disclosure via calculateFirstDefinitionCost.
  const firstSnapshot = structuredClone(before);
  const first = calculateFirstDefinitionCost(before, 0, initialTokens);
  assert.deepEqual(before, firstSnapshot, "input must not be mutated");
  assert.equal(first.firstDisclosure, true);
  assert.equal(first.itemCountDelta, 1);
  assert.equal(first.tokenDelta, initialTokens);
  assert.equal(first.before.contextCapacity, capacity);
  assert.equal(first.after.contextCapacity, capacity);
  assert.equal(first.countChange.name, "item-count");
  assert.equal(first.countChange.scoreDelta, 0.5);
  assert.equal(first.tokenChange.name, "tokens");
  assertClose(
    first.tokenChange.scoreDelta,
    initialTokenDelta,
    "first disclosure token scoreDelta",
  );
  assertClose(
    first.rawScoreDelta,
    0.5 + initialTokenDelta,
    "first disclosure rawScoreDelta",
  );

  // Resize +1 token via calculateFirstDefinitionCost.
  const upCost = calculateFirstDefinitionCost(disclosed, 0, initialTokens + 1);
  assert.equal(upCost.firstDisclosure, false);
  assert.equal(upCost.itemCountDelta, 0);
  assert.equal(upCost.tokenDelta, 1);
  assert.equal(upCost.before.contextCapacity, capacity);
  assert.equal(upCost.after.contextCapacity, capacity);
  assert.equal(upCost.countChange.scoreDelta, 0);
  assert.equal(upCost.tokenChange.scoreDelta, oneTokenDelta);
  assert.equal(upCost.rawScoreDelta, oneTokenDelta);

  // Reverse resize -1 token via calculateFirstDefinitionCost.
  const downCost = calculateFirstDefinitionCost(resizedUp, 0, initialTokens);
  assert.equal(downCost.firstDisclosure, false);
  assert.equal(downCost.itemCountDelta, 0);
  assert.equal(downCost.tokenDelta, -1);
  assert.equal(downCost.before.contextCapacity, capacity);
  assert.equal(downCost.after.contextCapacity, capacity);
  assert.equal(downCost.countChange.scoreDelta, 0);
  assert.equal(downCost.tokenChange.scoreDelta, -oneTokenDelta);
  assert.equal(downCost.rawScoreDelta, -oneTokenDelta);

  // Confirm explainLoadScoreChange retains the same exact deltas and order.
  const firstAttr = explainLoadScoreChange(before, disclosed);
  assert.deepEqual(
    firstAttr.components.map((c) => c.name),
    COMPONENT_ORDER,
  );
  assert.equal(firstAttr.before.contextCapacity, capacity);
  assert.equal(firstAttr.after.contextCapacity, capacity);
  assert.equal(firstAttr.components[0].delta, 0.5);
  assert.equal(firstAttr.components[1].delta, initialTokenDelta);
  assert.equal(firstAttr.components[2].delta, 0);
  assert.equal(firstAttr.components[3].delta, 0);

  const upAttr = explainLoadScoreChange(disclosed, resizedUp);
  assert.equal(upAttr.components[0].delta, 0);
  assert.equal(upAttr.components[1].delta, oneTokenDelta);
  assert.equal(upAttr.components[2].delta, 0);
  assert.equal(upAttr.components[3].delta, 0);

  const downAttr = explainLoadScoreChange(resizedUp, disclosed);
  assert.equal(downAttr.components[0].delta, 0);
  assert.equal(downAttr.components[1].delta, -oneTokenDelta);
  assert.equal(downAttr.components[2].delta, 0);
  assert.equal(downAttr.components[3].delta, 0);
});

test("equal overflowing endpoints yield 0 delta instead of NaN", () => {
  const overflowing = {
    items: [
      { kind: "tool", tokens: 100, loaded: true, definitionInContext: true },
    ],
    totalContext: 100,
    multiplier: 1e308,
  };
  const score = calculateLoadScore(overflowing);
  assert.equal(score.rawScore, Infinity);

  const attr = explainLoadScoreChange(overflowing, overflowing);
  assert.equal(attr.before.rawScore, Infinity);
  assert.equal(attr.after.rawScore, Infinity);
  assert.deepEqual(
    attr.components.map((c) => c.name),
    COMPONENT_ORDER,
  );
  for (const component of attr.components) {
    assert.equal(component.delta, 0, `${component.name} must not be NaN`);
    assert.ok(!Number.isNaN(component.delta));
  }
  assert.deepEqual(attr.crossedLevels, []);

  const cost = calculateFirstDefinitionCost(overflowing, 0, 100);
  assert.equal(cost.before.rawScore, Infinity);
  assert.equal(cost.after.rawScore, Infinity);
  assert.equal(cost.rawScoreDelta, 0);
  assert.equal(cost.countChange.scoreDelta, 0);
  assert.equal(cost.tokenChange.scoreDelta, 0);
  assert.deepEqual(cost.crossedLevels, []);
});

test("matches listed and omitted 20 resident tools at 300 tokens with 26,000 free", () => {
  const listedBefore = {
    items: [...loadedTools(20, 300, { resident: true }), hiddenTool(100)],
    freeContext: 26_000,
  };
  const omittedBefore = {
    items: [hiddenTool(100)],
    residentCount: 20,
    residentTokens: 6_000,
    freeContext: 26_000,
  };

  // Both score the resident population at 56.875 / "56.9" / slow-down, capacity 32,000.
  for (const input of [listedBefore, omittedBefore]) {
    const score = calculateLoadScore(input);
    assert.equal(score.itemCount, 20);
    assert.equal(score.tokensUsed, 6_000);
    assert.equal(score.contextCapacity, 32_000);
    assert.equal(score.rawScore, 56.875);
    assert.equal(score.display, "56.9");
    assert.equal(score.level, "slow-down");
  }

  // Disclose, resize +1, resize -1 with both representations.
  const oneTokenDelta = 250 / 32_000;
  const listedDisclose = calculateFirstDefinitionCost(listedBefore, 20, 100);
  const omittedDisclose = calculateFirstDefinitionCost(omittedBefore, 0, 100);
  assert.deepEqual(listedDisclose, omittedDisclose);
  assert.equal(listedDisclose.countChange.scoreDelta, 0.5);
  assert.equal(listedDisclose.tokenChange.scoreDelta, 25_000 / 32_000);
  assert.equal(listedDisclose.after.contextCapacity, 32_000);

  const listedDisclosed = {
    items: [
      ...loadedTools(20, 300, { resident: true }),
      { kind: "tool", tokens: 100, loaded: true, definitionInContext: true },
    ],
    freeContext: 26_000,
  };
  const omittedDisclosed = {
    items: [
      { kind: "tool", tokens: 100, loaded: true, definitionInContext: true },
    ],
    residentCount: 20,
    residentTokens: 6_000,
    freeContext: 26_000,
  };
  const listedUp = calculateFirstDefinitionCost(listedDisclosed, 20, 101);
  const omittedUp = calculateFirstDefinitionCost(omittedDisclosed, 0, 101);
  assert.deepEqual(listedUp, omittedUp);
  assert.equal(listedUp.tokenChange.scoreDelta, oneTokenDelta);
  assert.equal(listedUp.after.contextCapacity, 32_000);

  const listedResized = {
    items: [
      ...loadedTools(20, 300, { resident: true }),
      { kind: "tool", tokens: 101, loaded: true, definitionInContext: true },
    ],
    freeContext: 26_000,
  };
  const omittedResized = {
    items: [
      { kind: "tool", tokens: 101, loaded: true, definitionInContext: true },
    ],
    residentCount: 20,
    residentTokens: 6_000,
    freeContext: 26_000,
  };
  const listedDown = calculateFirstDefinitionCost(listedResized, 20, 100);
  const omittedDown = calculateFirstDefinitionCost(omittedResized, 0, 100);
  assert.deepEqual(listedDown, omittedDown);
  assert.equal(listedDown.tokenChange.scoreDelta, -oneTokenDelta);
  assert.equal(listedDown.after.contextCapacity, 32_000);

  assert.deepEqual(
    explainLoadScoreChange(listedDisclosed, listedResized),
    explainLoadScoreChange(omittedDisclosed, omittedResized),
  );
  assert.deepEqual(
    explainLoadScoreChange(listedResized, listedDisclosed),
    explainLoadScoreChange(omittedResized, omittedDisclosed),
  );
});

test("preserves all five documented examples across attribution", () => {
  const examples = [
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

  for (const [items, context, rawScore, display, level] of examples) {
    const endpoint = { items, ...context };
    const attr = explainLoadScoreChange(endpoint, endpoint);
    assert.equal(attr.before.rawScore, rawScore);
    assert.equal(attr.before.display, display);
    assert.equal(attr.before.level, level);
    assert.equal(attr.after.rawScore, rawScore);
    assert.equal(attr.after.display, display);
    assert.equal(attr.after.level, level);
    assert.deepEqual(
      attr.components.map((c) => c.name),
      COMPONENT_ORDER,
    );
    assert.ok(attr.components.every((c) => c.delta === 0));
    assert.deepEqual(attr.crossedLevels, []);
  }
});

test("keeps half-up boundaries, display-based crossings, and unknown capacity results", () => {
  // With totalContext = 10_000 and multiplier = 5, score = (count + 0.05 * tokens) / 2.
  const below = {
    items: [],
    residentCount: 1,
    residentTokens: 976,
    totalContext: 10_000,
  };
  const warning = {
    items: [],
    residentCount: 1,
    residentTokens: 978,
    totalContext: 10_000,
  }; // 24.95 -> "25"
  const slowDown = {
    items: [],
    residentCount: 1,
    residentTokens: 1_978,
    totalContext: 10_000,
  }; // 49.95 -> "50"
  const strong = {
    items: [],
    residentCount: 1,
    residentTokens: 2_978,
    totalContext: 10_000,
  }; // 74.95 -> "75"

  assert.equal(calculateLoadScore(warning).display, "25");
  assert.equal(calculateLoadScore(warning).level, "warning");
  assert.equal(calculateLoadScore(slowDown).display, "50");
  assert.equal(calculateLoadScore(slowDown).level, "slow-down");
  assert.equal(calculateLoadScore(strong).display, "75");
  assert.equal(calculateLoadScore(strong).level, "strong-warning");

  assert.deepEqual(explainLoadScoreChange(below, warning).crossedLevels, [
    "warning",
  ]);
  assert.deepEqual(explainLoadScoreChange(below, strong).crossedLevels, [
    "warning",
    "slow-down",
    "strong-warning",
  ]);
  assert.deepEqual(explainLoadScoreChange(strong, below).crossedLevels, [
    "slow-down",
    "warning",
    "good",
  ]);

  // Unknown capacity keeps null deltas and empty crossings in both modules.
  const unknown = { items: [hiddenTool(100)] };
  const unknownAttr = explainLoadScoreChange(warning, unknown);
  assert.ok(unknownAttr.components.every((c) => c.delta === null));
  assert.deepEqual(unknownAttr.crossedLevels, []);

  const unknownCost = calculateFirstDefinitionCost(unknown, 0, 100);
  assert.equal(unknownCost.rawScoreDelta, null);
  assert.equal(unknownCost.countChange.scoreDelta, null);
  assert.equal(unknownCost.tokenChange.scoreDelta, null);
  assert.deepEqual(unknownCost.crossedLevels, []);
});

test("refuses invalid inputs without mutating them", () => {
  const invalid = {
    items: [hiddenTool(100)],
    residentCount: 0,
    residentTokens: 10,
    totalContext: 1_000,
  };
  const snapshot = structuredClone(invalid);
  assert.throws(
    () => calculateFirstDefinitionCost(invalid, 0, 100),
    RangeError,
  );
  assert.throws(
    () => explainLoadScoreChange(invalid, { items: [], totalContext: 1_000 }),
    RangeError,
  );
  assert.deepEqual(invalid, snapshot);
});
