import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { explainLoadScore } from "../packages/core/src/score-component-breakdown.ts";

const loadedTools = (count, tokens) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
  }));

test("explainLoadScore evaluates input once without calling a second calculator", () => {
  const reads = {
    items: 0,
    totalContext: 0,
    multiplier: 0,
    residentCount: 0,
    residentTokens: 0,
    itemTokens: 0,
    itemLoaded: 0,
  };
  const item = {
    kind: "tool",
    get tokens() {
      reads.itemTokens += 1;
      return 300;
    },
    get loaded() {
      reads.itemLoaded += 1;
      return true;
    },
  };
  const input = {
    get items() {
      reads.items += 1;
      return [item];
    },
    get totalContext() {
      reads.totalContext += 1;
      return 200_000;
    },
    get multiplier() {
      reads.multiplier += 1;
      return 5;
    },
    get residentCount() {
      reads.residentCount += 1;
      return 1;
    },
    get residentTokens() {
      reads.residentTokens += 1;
      return 300;
    },
  };

  const result = explainLoadScore(input);
  assert.deepEqual(reads, {
    items: 1,
    totalContext: 1,
    multiplier: 1,
    residentCount: 1,
    residentTokens: 1,
    itemTokens: 1,
    itemLoaded: 1,
  });
  assert.equal(result.score.itemCount, 2);
  assert.equal(result.itemCountContribution, 1);
  assert.equal(result.tokensUsed, 600);
  assert.equal(result.contextCapacity, 200_000);
  assert.equal(result.percentUsed, 0.3);
  assert.equal(result.contextContribution, 0.75);
});

test("matches all five documented examples including 56.875 displayed as 56.9", async (t) => {
  const examples = [
    {
      label: "20x900 in 1M totalContext (14.5)",
      count: 20,
      tokens: 900,
      context: { totalContext: 1_000_000 },
      rawScore: 14.5,
      display: "14.5",
      level: "good",
      countContribution: 10,
      contextContribution: 4.5,
    },
    {
      label: "20x300 in 200K totalContext (17.5)",
      count: 20,
      tokens: 300,
      context: { totalContext: 200_000 },
      rawScore: 17.5,
      display: "17.5",
      level: "good",
      countContribution: 10,
      contextContribution: 7.5,
    },
    {
      label: "20x900 in 200K totalContext (32.5)",
      count: 20,
      tokens: 900,
      context: { totalContext: 200_000 },
      rawScore: 32.5,
      display: "32.5",
      level: "warning",
      countContribution: 10,
      contextContribution: 22.5,
    },
    {
      label: "20x300 in 32K freeContext (56.875 -> 56.9)",
      count: 20,
      tokens: 300,
      context: { freeContext: 32_000 },
      rawScore: 56.875,
      display: "56.9",
      level: "slow-down",
      countContribution: 10,
      contextContribution: 46.875,
    },
    {
      label: "20x900 in 60K freeContext (85)",
      count: 20,
      tokens: 900,
      context: { freeContext: 60_000 },
      rawScore: 85,
      display: "85",
      level: "strong-warning",
      countContribution: 10,
      contextContribution: 75,
    },
  ];

  for (const ex of examples) {
    await t.test(ex.label, () => {
      const input = { items: loadedTools(ex.count, ex.tokens), ...ex.context };
      const explanation = explainLoadScore(input);
      assert.deepEqual(explanation.score, calculateLoadScore(input));
      assert.equal(explanation.score.rawScore, ex.rawScore);
      assert.equal(explanation.score.display, ex.display);
      assert.equal(explanation.score.level, ex.level);
      assert.equal(explanation.itemCountContribution, ex.countContribution);
      assert.equal(explanation.contextContribution, ex.contextContribution);
      assert.equal(
        explanation.itemCountContribution + explanation.contextContribution,
        explanation.score.rawScore,
      );
    });
  }
});

test("preserves tiny context contributions beside large item counts", () => {
  const input = {
    items: [{ kind: "tool", tokens: 1, loaded: true }],
    totalContext: 1e12,
    residentCount: Number.MAX_SAFE_INTEGER - 1,
    residentTokens: 0,
    multiplier: 5,
  };
  const explanation = explainLoadScore(input);
  assert.equal(explanation.score.itemCount, Number.MAX_SAFE_INTEGER);
  assert.equal(explanation.itemCountContribution, Number.MAX_SAFE_INTEGER / 2);
  assert.equal(explanation.contextContribution, 2.5e-10);
  assert.equal(explanation.percentUsed, 1e-10);
  assert.equal(explanation.score.level, "strong-warning");

  const subnormal = explainLoadScore({
    items: [{ kind: "tool", tokens: 5e-324, loaded: true }],
    totalContext: 1,
    residentCount: Number.MAX_SAFE_INTEGER - 1,
    residentTokens: 0,
    multiplier: 0.02,
  });
  assert.equal(subnormal.contextContribution, 5e-324);
  assert.ok(subnormal.contextContribution > 0);
});

test("handles unknown and zero capacity cleanly", () => {
  for (const [context, expectedCapacity] of [
    [{}, null],
    [{ totalContext: 0 }, 0],
    [{ freeContext: 0 }, 0],
  ]) {
    const explanation = explainLoadScore({
      items: loadedTools(3, 150),
      ...context,
    });
    assert.equal(explanation.contextCapacity, expectedCapacity);
    assert.equal(explanation.percentUsed, null);
    assert.equal(explanation.contextContribution, null);
    assert.equal(explanation.itemCountContribution, 1.5);
    assert.equal(explanation.score.display, "unknown");
    assert.equal(explanation.score.level, null);
    assert.equal(explanation.score.rawScore, null);
  }
});

test("handles shrinking residents, unloaded retained items, and unseen definitions", () => {
  const input = {
    items: [
      // Resident item that shrank since freeContext was measured (800 -> 300).
      {
        kind: "skill",
        tokens: 300,
        loaded: true,
        resident: true,
        residentTokens: 800,
      },
      // Unloaded resident item whose text remains in context.
      {
        kind: "skill",
        tokens: 200,
        loaded: false,
        resident: true,
      },
      // Unloaded non-resident item explicitly observed still in context.
      {
        kind: "skill",
        tokens: 100,
        loaded: false,
        inContext: true,
      },
      // Fully unloaded item (not counted).
      {
        kind: "tool",
        tokens: 900,
        loaded: false,
      },
      // Code-mode tool whose definition is still unseen (not counted).
      {
        kind: "tool",
        tokens: 700,
        loaded: true,
        definitionInContext: false,
      },
    ],
    freeContext: 1_000,
  };
  const snapshot = structuredClone(input);
  const explanation = explainLoadScore(input);

  // Purity: input is untouched.
  assert.deepEqual(input, snapshot);

  // Capacity = freeContext (1000) + residentTokens (800 + 200) = 2000.
  assert.equal(explanation.contextCapacity, 2_000);
  // Counted items: shrinking skill (300) + unloaded resident (200) + retained (100) = 3 items, 600 tokens.
  assert.equal(explanation.score.itemCount, 3);
  assert.equal(explanation.tokensUsed, 600);
  assert.equal(explanation.itemCountContribution, 1.5);
  assert.equal(explanation.percentUsed, 30);
  assert.equal(explanation.contextContribution, 75);
  assert.equal(explanation.score.rawScore, 76.5);
  assert.equal(explanation.score.display, "76.5");
  assert.equal(explanation.score.level, "strong-warning");
});

test("preserves exact half-up thresholds and exceptional overflow/underflow values", () => {
  const thresholds = [
    { tokens: 4_788, display: "24.9", level: "good", context: 23.94 },
    { tokens: 4_790, display: "25", level: "warning", context: 23.95 },
    { tokens: 9_788, display: "49.9", level: "warning", context: 48.94 },
    { tokens: 9_790, display: "50", level: "slow-down", context: 48.95 },
    { tokens: 14_788, display: "74.9", level: "slow-down", context: 73.94 },
    { tokens: 14_790, display: "75", level: "strong-warning", context: 73.95 },
  ];
  for (const row of thresholds) {
    const explanation = explainLoadScore({
      items: [
        { kind: "tool", tokens: row.tokens, loaded: true },
        { kind: "skill", tokens: 0, loaded: true },
      ],
      totalContext: 50_000,
    });
    assert.equal(explanation.score.display, row.display);
    assert.equal(explanation.score.level, row.level);
    assert.equal(explanation.itemCountContribution, 1);
    assert.equal(explanation.contextContribution, row.context);
  }

  const overflowPercent = explainLoadScore({
    items: [{ kind: "tool", tokens: 1e307, loaded: true }],
    totalContext: 1,
    multiplier: 1e-307,
  });
  assert.equal(overflowPercent.percentUsed, Infinity);
  assert.equal(overflowPercent.contextContribution, 50);

  const underflowPercent = explainLoadScore({
    items: [{ kind: "tool", tokens: 5e-324, loaded: true }],
    totalContext: 1e308,
    multiplier: 1e308,
  });
  assert.equal(underflowPercent.percentUsed, 0);
  assert.equal(underflowPercent.contextContribution, 2.5e-322);
});

test("rejects invalid inputs with RangeError", () => {
  assert.throws(
    () =>
      explainLoadScore({
        items: [],
        residentTokens: 100,
      }),
    RangeError,
  );
  assert.throws(
    () =>
      explainLoadScore({
        items: [{ kind: "tool", tokens: -1, loaded: true }],
        totalContext: 1_000,
      }),
    RangeError,
  );
});
