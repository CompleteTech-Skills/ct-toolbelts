import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateFirstDefinitionCost } from "../packages/core/src/score-first-definition-cost.ts";

const loadedSkill = (tokens, extra = {}) => ({
  kind: "skill",
  tokens,
  loaded: true,
  ...extra,
});

const hiddenTool = (tokens = 0, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  definitionInContext: false,
  ...extra,
});

const visibleTool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  definitionInContext: true,
  ...extra,
});

test("first disclosure beside a large unchanged item preserves raw score delta when totals coincide", () => {
  const input = {
    items: [loadedSkill(1e16), hiddenTool(0)],
    totalContext: 1e16,
  };

  const result = calculateFirstDefinitionCost(input, 1, 1);

  assert.equal(result.firstDisclosure, true);
  assert.equal(result.itemCountDelta, 1);
  assert.equal(result.tokenDelta, 1);

  // Authoritative floating-point totals coincide with the large unchanged item.
  assert.equal(result.before.tokensUsed, 1e16);
  assert.equal(result.after.tokensUsed, 1e16);
  assert.equal(result.before.rawScore, 250.5);
  assert.equal(result.after.rawScore, 251);
  assert.equal(result.countChange.fromScore, 250.5);
  assert.equal(result.countChange.toScore, 251);
  assert.equal(result.tokenChange.fromScore, 251);
  assert.equal(result.tokenChange.toScore, 251);

  // Exact deltas survive endpoint rounding: (5 * 1 / 1e16 * 100) / 2 = 2.5e-14.
  assert.equal(result.countChange.scoreDelta, 0.5);
  assert.equal(result.tokenChange.scoreDelta, 2.5e-14);
  assert.equal(result.rawScoreDelta, 0.5 + 2.5e-14);
});

test("replacement beside a large unchanged item keeps positive raw score delta", () => {
  const input = {
    items: [loadedSkill(1e17), visibleTool(1)],
    totalContext: 1e17,
  };

  const result = calculateFirstDefinitionCost(input, 1, 2);

  assert.equal(result.firstDisclosure, false);
  assert.equal(result.itemCountDelta, 0);
  assert.equal(result.tokenDelta, 1);
  assert.equal(result.before.tokensUsed, 1e17);
  assert.equal(result.after.tokensUsed, 1e17);
  assert.equal(result.before.rawScore, result.after.rawScore);
  assert.equal(result.countChange.scoreDelta, 0);
  assert.equal(result.tokenChange.scoreDelta, 2.5e-15);
  assert.equal(result.rawScoreDelta, 2.5e-15);
});

test("shrinkage beside a large unchanged item keeps negative raw score delta", () => {
  const input = {
    items: [loadedSkill(1e17), visibleTool(2)],
    totalContext: 1e17,
  };

  const result = calculateFirstDefinitionCost(input, 1, 1);

  assert.equal(result.firstDisclosure, false);
  assert.equal(result.itemCountDelta, 0);
  assert.equal(result.tokenDelta, -1);
  assert.equal(result.before.tokensUsed, 1e17);
  assert.equal(result.after.tokensUsed, 1e17);
  assert.equal(result.before.rawScore, result.after.rawScore);
  assert.equal(result.countChange.scoreDelta, 0);
  assert.equal(result.tokenChange.scoreDelta, -2.5e-15);
  assert.equal(result.rawScoreDelta, -2.5e-15);
});

test("repeated identical definition beside a large unchanged item produces exact zeros", () => {
  const input = {
    items: [loadedSkill(1e16), visibleTool(5)],
    totalContext: 1e16,
  };

  const result = calculateFirstDefinitionCost(input, 1, 5);

  assert.equal(result.firstDisclosure, false);
  assert.equal(result.itemCountDelta, 0);
  assert.equal(result.tokenDelta, 0);
  assert.equal(Object.is(result.countChange.scoreDelta, 0), true);
  assert.equal(Object.is(result.tokenChange.scoreDelta, 0), true);
  assert.equal(Object.is(result.rawScoreDelta, 0), true);
  assert.deepEqual(result.before, result.after);
  assert.deepEqual(result.crossedLevels, []);
});

test("sub-ULP token change keeps nonzero token score delta even when combined delta rounds to 0.5", () => {
  const input = {
    items: [loadedSkill(1e18), hiddenTool(0)],
    totalContext: 1e18,
  };

  const result = calculateFirstDefinitionCost(input, 1, 1);

  assert.equal(result.before.tokensUsed, 1e18);
  assert.equal(result.after.tokensUsed, 1e18);
  assert.equal(result.countChange.scoreDelta, 0.5);
  assert.equal(result.tokenChange.scoreDelta, 2.5e-16);
  assert.equal(result.rawScoreDelta, 0.5 + 2.5e-16);
});

test("explicit residents match equivalent resident count and token summary under free context", () => {
  const retained = {
    kind: "skill",
    tokens: 4_000,
    loaded: false,
    inContext: true,
    resident: true,
  };
  const explicitResident = {
    items: [
      loadedSkill(2_000, { resident: true }),
      retained,
      hiddenTool(0, { resident: false }),
    ],
    freeContext: 26_000,
  };
  const summarizedResident = {
    items: [hiddenTool(0, { resident: false })],
    freeContext: 26_000,
    residentCount: 2,
    residentTokens: 6_000,
  };

  const explicitCost = calculateFirstDefinitionCost(explicitResident, 2, 300);
  const summaryCost = calculateFirstDefinitionCost(summarizedResident, 0, 300);

  assert.deepEqual(explicitCost, summaryCost);
  assert.equal(explicitCost.before.contextCapacity, 32_000);
  assert.equal(explicitCost.after.contextCapacity, 32_000);
  assert.equal(explicitCost.before.itemCount, 2);
  assert.equal(explicitCost.after.itemCount, 3);
  assert.equal(explicitCost.itemCountDelta, 1);
  assert.equal(explicitCost.tokenDelta, 300);
  assert.equal(explicitCost.countChange.scoreDelta, 0.5);
  assert.equal(explicitCost.tokenChange.scoreDelta, 2.34375);
  assert.equal(explicitCost.rawScoreDelta, 2.84375);
});

test("default multiplier of 5 matches explicit multiplier 5 and zero multiplier zeroes token delta", () => {
  const base = {
    items: [loadedSkill(1e16), hiddenTool(0)],
    totalContext: 1e16,
  };

  const defaulted = calculateFirstDefinitionCost(base, 1, 1);
  const explicitFive = calculateFirstDefinitionCost(
    { ...base, multiplier: 5 },
    1,
    1,
  );
  assert.deepEqual(defaulted, explicitFive);

  const zeroMult = calculateFirstDefinitionCost(
    { ...base, multiplier: 0 },
    1,
    1,
  );
  assert.equal(zeroMult.countChange.scoreDelta, 0.5);
  assert.equal(zeroMult.tokenChange.scoreDelta, 0);
  assert.equal(zeroMult.rawScoreDelta, 0.5);

  const zeroReplace = calculateFirstDefinitionCost(
    {
      items: [loadedSkill(1e16), visibleTool(1)],
      totalContext: 1e16,
      multiplier: 0,
    },
    1,
    2,
  );
  assert.equal(zeroReplace.countChange.scoreDelta, 0);
  assert.equal(zeroReplace.tokenChange.scoreDelta, 0);
  assert.equal(zeroReplace.rawScoreDelta, 0);
});

test("preserves nulls for unknown and zero capacity", () => {
  for (const context of [{}, { totalContext: 0 }, { freeContext: 0 }]) {
    const input = {
      items: [hiddenTool(0)],
      ...context,
    };
    const result = calculateFirstDefinitionCost(input, 0, 500);
    assert.equal(result.before.rawScore, null);
    assert.equal(result.after.rawScore, null);
    assert.equal(result.rawScoreDelta, null);
    assert.equal(result.countChange.scoreDelta, null);
    assert.equal(result.countChange.fromScore, null);
    assert.equal(result.countChange.toScore, null);
    assert.equal(result.tokenChange.scoreDelta, null);
    assert.equal(result.tokenChange.fromScore, null);
    assert.equal(result.tokenChange.toScore, null);
    assert.deepEqual(result.crossedLevels, []);
  }
});

test("preserves half-up display and warning level crossings", () => {
  // 20 tools x 300 tokens at 32,000 free context -> raw 56.875, display "56.9" (slow-down).
  const beforeItems = Array.from({ length: 19 }, () => visibleTool(300));
  const input = {
    items: [...beforeItems, hiddenTool(0)],
    freeContext: 32_000,
  };
  const step = calculateFirstDefinitionCost(input, 19, 300);

  assert.equal(step.after.rawScore, 56.875);
  assert.equal(step.after.display, "56.9");
  assert.equal(step.after.level, "slow-down");
  assert.equal(step.before.level, "slow-down");
  assert.deepEqual(step.crossedLevels, []);

  // Crossing from good to warning on a first disclosure.
  const cross = calculateFirstDefinitionCost(
    { items: [visibleTool(500), hiddenTool(0)], totalContext: 10_000 },
    1,
    900,
  );
  assert.equal(cross.before.level, "good");
  assert.equal(cross.after.level, "warning");
  assert.deepEqual(cross.crossedLevels, ["warning"]);
});

test("matches all five documented examples with exact final scores and deltas", () => {
  const examples = [
    [20, 900, { totalContext: 1_000_000 }, 14.5, "14.5", "good"],
    [20, 300, { totalContext: 200_000 }, 17.5, "17.5", "good"],
    [20, 900, { totalContext: 200_000 }, 32.5, "32.5", "warning"],
    [20, 300, { freeContext: 32_000 }, 56.875, "56.9", "slow-down"],
    [20, 900, { freeContext: 60_000 }, 85, "85", "strong-warning"],
  ];

  for (const [
    count,
    tokensEach,
    context,
    expectedRaw,
    expectedDisplay,
    expectedLevel,
  ] of examples) {
    let items = Array.from({ length: count }, () => hiddenTool(0));
    let last;
    for (let i = 0; i < count; i += 1) {
      const step = calculateFirstDefinitionCost(
        { items, ...context },
        i,
        tokensEach,
      );
      assert.equal(step.firstDisclosure, true);
      assert.equal(step.itemCountDelta, 1);
      assert.equal(step.tokenDelta, tokensEach);
      assert.equal(step.countChange.scoreDelta, 0.5);
      items = items.map((item, idx) =>
        idx === i ? visibleTool(tokensEach) : item,
      );
      last = step;
    }

    assert.deepEqual(last.after, calculateLoadScore({ items, ...context }));
    assert.equal(last.after.rawScore, expectedRaw);
    assert.equal(last.after.display, expectedDisplay);
    assert.equal(last.after.level, expectedLevel);
  }
});

test("rejects out-of-range indices and negative visible tokens without mutating input", () => {
  const input = {
    items: [hiddenTool(0)],
    totalContext: 10_000,
  };
  const snapshot = structuredClone(input);

  assert.throws(() => calculateFirstDefinitionCost(input, -1, 100), RangeError);
  assert.throws(() => calculateFirstDefinitionCost(input, 1, 100), RangeError);
  assert.throws(() => calculateFirstDefinitionCost(input, 0, -5), RangeError);
  assert.deepEqual(input, snapshot);
});
