import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { explainLoadScore } from "../packages/core/src/score-component-breakdown.ts";
import { explainLoadScoreChange } from "../packages/core/src/score-change-attribution.ts";

function assertClose(actual, expected, tolerance = 1e-12) {
  assert.equal(typeof actual, "number");
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

function loadedTools(count, tokensEach) {
  return Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));
}

function itemsWithTotal(count, totalTokens) {
  assert.ok(Number.isInteger(count) && count >= 1);
  return [
    { kind: "tool", tokens: totalTokens, loaded: true },
    ...loadedTools(count - 1, 0),
  ];
}

// Hand-calculated values for all five documented product-spec baselines (multiplier = 5).
const DOCUMENTED_BASELINES = [
  {
    name: "20x900 in 1M total (14.5)",
    input: { items: loadedTools(20, 900), totalContext: 1_000_000 },
    itemCount: 20,
    tokensUsed: 18_000,
    contextCapacity: 1_000_000,
    percentUsed: 1.8,
    itemCountContribution: 10,
    contextContribution: 4.5,
    rawScore: 14.5,
    display: "14.5",
    level: "good",
  },
  {
    name: "20x300 in 200K total (17.5)",
    input: { items: loadedTools(20, 300), totalContext: 200_000 },
    itemCount: 20,
    tokensUsed: 6_000,
    contextCapacity: 200_000,
    percentUsed: 3,
    itemCountContribution: 10,
    contextContribution: 7.5,
    rawScore: 17.5,
    display: "17.5",
    level: "good",
  },
  {
    name: "20x900 in 200K total (32.5)",
    input: { items: loadedTools(20, 900), totalContext: 200_000 },
    itemCount: 20,
    tokensUsed: 18_000,
    contextCapacity: 200_000,
    percentUsed: 9,
    itemCountContribution: 10,
    contextContribution: 22.5,
    rawScore: 32.5,
    display: "32.5",
    level: "warning",
  },
  {
    name: "20x300 with 32K free (56.875 -> 56.9)",
    input: { items: loadedTools(20, 300), freeContext: 32_000 },
    itemCount: 20,
    tokensUsed: 6_000,
    contextCapacity: 32_000,
    percentUsed: 18.75,
    itemCountContribution: 10,
    contextContribution: 46.875,
    rawScore: 56.875,
    display: "56.9",
    level: "slow-down",
  },
  {
    name: "20x900 with 60K free (85)",
    input: { items: loadedTools(20, 900), freeContext: 60_000 },
    itemCount: 20,
    tokensUsed: 18_000,
    contextCapacity: 60_000,
    percentUsed: 30,
    itemCountContribution: 10,
    contextContribution: 75,
    rawScore: 85,
    display: "85",
    level: "strong-warning",
  },
];

test("exercises all five documented baselines with hand-calculated components", async (t) => {
  for (const baseline of DOCUMENTED_BASELINES) {
    await t.test(baseline.name, () => {
      const scored = calculateLoadScore(baseline.input);
      const explained = explainLoadScore(baseline.input);
      const change = explainLoadScoreChange(baseline.input, baseline.input);

      assert.deepEqual(explained.score, scored);
      assert.equal(explained.score.itemCount, baseline.itemCount);
      assert.equal(explained.tokensUsed, baseline.tokensUsed);
      assert.equal(explained.contextCapacity, baseline.contextCapacity);
      assertClose(explained.percentUsed, baseline.percentUsed);
      assert.equal(
        explained.itemCountContribution,
        baseline.itemCountContribution,
      );
      assertClose(explained.contextContribution, baseline.contextContribution);
      assertClose(explained.score.rawScore, baseline.rawScore);
      assert.equal(explained.score.display, baseline.display);
      assert.equal(explained.score.level, baseline.level);

      assert.deepEqual(change.before, scored);
      assert.deepEqual(change.after, scored);
      assert.deepEqual(
        change.components.map((c) => c.name),
        ["item-count", "occupied-tokens", "available-capacity", "multiplier"],
      );
      assert.deepEqual(
        change.components.map((c) => c.delta),
        [0, 0, 0, 0],
      );
      assert.deepEqual(change.crossedLevels, []);
    });
  }
});

test("paired cancelling changes stay intelligible with one-token perturbations around half-up", async (t) => {
  // With totalContext = 10_000 and multiplier = 5:
  //   1 item   = 0.500 score points
  //   1 token  = 250 / 10_000 = 0.025 score points
  //   20 tokens = 0.500 score points (exact cancellation with +1 item)
  //
  // Boundary at 24.95 (half-up rounds to "25", crossing into "warning"):
  //   Pair A: 10 items, 798 tokens -> 10/2 + 250*798/10_000 = 5.0 + 19.95 = 24.95
  //   Pair B: 11 items, 778 tokens -> 11/2 + 250*778/10_000 = 5.5 + 19.45 = 24.95
  const totalContext = 10_000;
  const perturbations = [
    {
      label: "one token below half-up (-1)",
      deltaTokens: -1,
      aContext: 19.925,
      bContext: 19.425,
      rawScore: 24.925,
      display: "24.9",
      level: "good",
    },
    {
      label: "exactly on half-up boundary (0)",
      deltaTokens: 0,
      aContext: 19.95,
      bContext: 19.45,
      rawScore: 24.95,
      display: "25",
      level: "warning",
    },
    {
      label: "one token above half-up (+1)",
      deltaTokens: 1,
      aContext: 19.975,
      bContext: 19.475,
      rawScore: 24.975,
      display: "25",
      level: "warning",
    },
  ];

  for (const p of perturbations) {
    await t.test(p.label, () => {
      const before = {
        items: itemsWithTotal(10, 798 + p.deltaTokens),
        totalContext,
      };
      const after = {
        items: itemsWithTotal(11, 778 + p.deltaTokens),
        totalContext,
      };

      const scoreBefore = calculateLoadScore(before);
      const scoreAfter = calculateLoadScore(after);
      const expBefore = explainLoadScore(before);
      const expAfter = explainLoadScore(after);

      assert.deepEqual(expBefore.score, scoreBefore);
      assert.deepEqual(expAfter.score, scoreAfter);

      // Hand-checked component values for Pair A (10 items -> 5.0).
      assert.equal(expBefore.itemCountContribution, 5);
      assertClose(expBefore.contextContribution, p.aContext);
      assertClose(expBefore.score.rawScore, p.rawScore);
      assert.equal(expBefore.score.display, p.display);
      assert.equal(expBefore.score.level, p.level);

      // Hand-checked component values for Pair B (11 items -> 5.5).
      assert.equal(expAfter.itemCountContribution, 5.5);
      assertClose(expAfter.contextContribution, p.bContext);
      assertClose(expAfter.score.rawScore, p.rawScore);
      assert.equal(expAfter.score.display, p.display);
      assert.equal(expAfter.score.level, p.level);

      // Exact cancellation in change attribution remains visible by component.
      const change = explainLoadScoreChange(before, after);
      assert.deepEqual(change.before, scoreBefore);
      assert.deepEqual(change.after, scoreAfter);
      assert.deepEqual(
        change.components.map((c) => c.name),
        ["item-count", "occupied-tokens", "available-capacity", "multiplier"],
      );
      assertClose(change.components[0].delta, 0.5);
      assertClose(change.components[1].delta, -0.5);
      assert.equal(change.components[2].delta, 0);
      assert.equal(change.components[3].delta, 0);
      assertClose(change.components[0].fromScore, p.rawScore);
      assertClose(change.components[0].toScore, p.rawScore + 0.5);
      assertClose(change.components[1].fromScore, p.rawScore + 0.5);
      assertClose(change.components[1].toScore, p.rawScore);
      assert.deepEqual(change.crossedLevels, []);
    });
  }

  await t.test(
    "one-token perturbation across the half-up boundary reveals level change",
    () => {
      const below = { items: itemsWithTotal(10, 797), totalContext };
      const exact = { items: itemsWithTotal(10, 798), totalContext };
      const above = { items: itemsWithTotal(10, 799), totalContext };

      // 24.925 ("24.9", good) -> 24.95 ("25", warning)
      const stepToBoundary = explainLoadScoreChange(below, exact);
      assert.equal(stepToBoundary.before.display, "24.9");
      assert.equal(stepToBoundary.after.display, "25");
      assertClose(stepToBoundary.components[1].delta, 0.025);
      assert.deepEqual(stepToBoundary.crossedLevels, ["warning"]);

      // 24.95 ("25", warning) -> 24.975 ("25", warning): same display, nonzero delta
      const stepPastBoundary = explainLoadScoreChange(exact, above);
      assert.equal(stepPastBoundary.before.display, "25");
      assert.equal(stepPastBoundary.after.display, "25");
      assertClose(stepPastBoundary.components[1].delta, 0.025);
      assert.deepEqual(stepPastBoundary.crossedLevels, []);

      // Cross-pair from Pair A at -1 (24.925) to Pair B at +1 (24.975)
      const crossPair = explainLoadScoreChange(below, {
        items: itemsWithTotal(11, 779),
        totalContext,
      });
      assert.equal(crossPair.before.display, "24.9");
      assert.equal(crossPair.after.display, "25");
      assertClose(crossPair.components[0].delta, 0.5);
      assertClose(crossPair.components[1].delta, -0.45);
      assert.equal(crossPair.components[2].delta, 0);
      assert.equal(crossPair.components[3].delta, 0);
      assert.deepEqual(crossPair.crossedLevels, ["warning"]);
    },
  );
});

test("cancelling changes at slow-down and strong-warning half-up boundaries", async (t) => {
  const totalContext = 10_000;
  // 49.95 -> "50" (slow-down): 10 items (5.0) + 1798 tokens (44.95) vs 11 items (5.5) + 1778 tokens (44.45)
  // 74.95 -> "75" (strong-warning): 10 items (5.0) + 2798 tokens (69.95) vs 11 items (5.5) + 2778 tokens (69.45)
  const cases = [
    {
      name: "slow-down boundary (49.95 -> 50)",
      baseTokens: 1798,
      belowLevel: "warning",
      boundaryLevel: "slow-down",
      boundaryDisplay: "50",
      belowDisplay: "49.9",
    },
    {
      name: "strong-warning boundary (74.95 -> 75)",
      baseTokens: 2798,
      belowLevel: "slow-down",
      boundaryLevel: "strong-warning",
      boundaryDisplay: "75",
      belowDisplay: "74.9",
    },
  ];

  for (const c of cases) {
    await t.test(c.name, () => {
      const below = {
        items: itemsWithTotal(10, c.baseTokens - 1),
        totalContext,
      };
      const pairA = { items: itemsWithTotal(10, c.baseTokens), totalContext };
      const pairB = {
        items: itemsWithTotal(11, c.baseTokens - 20),
        totalContext,
      };
      const above = {
        items: itemsWithTotal(10, c.baseTokens + 1),
        totalContext,
      };

      assert.equal(calculateLoadScore(below).display, c.belowDisplay);
      assert.equal(calculateLoadScore(below).level, c.belowLevel);
      assert.equal(calculateLoadScore(pairA).display, c.boundaryDisplay);
      assert.equal(calculateLoadScore(pairA).level, c.boundaryLevel);
      assert.equal(calculateLoadScore(pairB).display, c.boundaryDisplay);
      assert.equal(calculateLoadScore(pairB).level, c.boundaryLevel);
      assert.equal(calculateLoadScore(above).display, c.boundaryDisplay);
      assert.equal(calculateLoadScore(above).level, c.boundaryLevel);

      const cancel = explainLoadScoreChange(pairA, pairB);
      assertClose(cancel.components[0].delta, 0.5);
      assertClose(cancel.components[1].delta, -0.5);
      assert.equal(cancel.components[2].delta, 0);
      assert.equal(cancel.components[3].delta, 0);
      assert.deepEqual(cancel.crossedLevels, []);

      const cross = explainLoadScoreChange(below, pairA);
      assert.deepEqual(cross.crossedLevels, [c.boundaryLevel]);
    });
  }
});

test("retained skill, hidden tool definition, and listed vs summarized residents match at fixed freeContext", () => {
  // Fixed freeContext = 9_600 with resident total = 400 -> contextCapacity = 10_000.
  //
  // Pair A (listed resident):
  //   - resident skill (loaded: true, resident: true): 400 tokens
  //   - retained skill (loaded: false, inContext: true): 398 tokens
  //   - hidden code-mode tool (loaded: true, definitionInContext: false): 999 tokens (excluded!)
  //   Counted: 2 items, 798 tokens -> 2/2 + 250*798/10_000 = 1.0 + 19.95 = 20.95 ("21", good)
  //
  // Pair A (summarized resident):
  //   - residentCount: 1, residentTokens: 400 (instead of listing the resident skill)
  //   - retained skill (loaded: false, inContext: true): 398 tokens
  //   - hidden code-mode tool (loaded: true, definitionInContext: false): 999 tokens (excluded!)
  //   Counted: 2 items, 798 tokens -> identical!
  //
  // Pair B (cancelling: +1 visible item, -20 occupied tokens, still with retained skill & hidden tool):
  //   - residentCount: 1, residentTokens: 400
  //   - retained skill (loaded: false, inContext: true): 300 tokens
  //   - loaded tool: 78 tokens
  //   - hidden code-mode tool (loaded: true, definitionInContext: false): 1_500 tokens (excluded!)
  //   Counted: 3 items, 778 tokens -> 3/2 + 250*778/10_000 = 1.5 + 19.45 = 20.95 ("21", good)
  const freeContext = 9_600;

  const listedA = {
    items: [
      { kind: "skill", tokens: 400, loaded: true, resident: true },
      { kind: "skill", tokens: 398, loaded: false, inContext: true },
      { kind: "tool", tokens: 999, loaded: true, definitionInContext: false },
    ],
    freeContext,
  };

  const summarizedA = {
    items: [
      { kind: "skill", tokens: 398, loaded: false, inContext: true },
      { kind: "tool", tokens: 999, loaded: true, definitionInContext: false },
    ],
    residentCount: 1,
    residentTokens: 400,
    freeContext,
  };

  const summarizedB = {
    items: [
      { kind: "skill", tokens: 300, loaded: false, inContext: true },
      { kind: "tool", tokens: 78, loaded: true },
      {
        kind: "tool",
        tokens: 1_500,
        loaded: true,
        definitionInContext: false,
      },
    ],
    residentCount: 1,
    residentTokens: 400,
    freeContext,
  };

  const expListedA = explainLoadScore(listedA);
  const expSummarizedA = explainLoadScore(summarizedA);
  const expSummarizedB = explainLoadScore(summarizedB);

  // Listed and summarized forms are completely equivalent.
  assert.deepEqual(expListedA, expSummarizedA);
  assert.deepEqual(expListedA.score, calculateLoadScore(listedA));
  assert.equal(expListedA.score.itemCount, 2);
  assert.equal(expListedA.tokensUsed, 798);
  assert.equal(expListedA.contextCapacity, 10_000);
  assert.equal(expListedA.itemCountContribution, 1);
  assert.equal(expListedA.contextContribution, 19.95);
  assert.equal(expListedA.score.rawScore, 20.95);
  assert.equal(expListedA.score.display, "21");
  assert.equal(expListedA.score.level, "good");

  const listedVsSummarized = explainLoadScoreChange(listedA, summarizedA);
  assert.deepEqual(
    listedVsSummarized.components.map((c) => c.delta),
    [0, 0, 0, 0],
  );
  assert.deepEqual(listedVsSummarized.crossedLevels, []);

  // Cancelling pair (listedA -> summarizedB) shows exact +0.5 / -0.5 with zero capacity/multiplier drift.
  assert.deepEqual(expSummarizedB.score, calculateLoadScore(summarizedB));
  assert.equal(expSummarizedB.score.itemCount, 3);
  assert.equal(expSummarizedB.tokensUsed, 778);
  assert.equal(expSummarizedB.contextCapacity, 10_000);
  assert.equal(expSummarizedB.itemCountContribution, 1.5);
  assert.equal(expSummarizedB.contextContribution, 19.45);
  assert.equal(expSummarizedB.score.rawScore, 20.95);
  assert.equal(expSummarizedB.score.display, "21");
  assert.equal(expSummarizedB.score.level, "good");

  const cancel = explainLoadScoreChange(listedA, summarizedB);
  assert.deepEqual(
    cancel.components.map((c) => c.delta),
    [0.5, -0.5, 0, 0],
  );
  assert.deepEqual(cancel.crossedLevels, []);
});

test("distinguishes unknown or zero capacity from a true zero context contribution", async (t) => {
  const knownZeroContributionCases = [
    {
      name: "known capacity with zero tokens (empty items)",
      input: { items: [], totalContext: 10_000 },
      itemCount: 0,
      tokensUsed: 0,
      itemCountContribution: 0,
      percentUsed: 0,
      rawScore: 0,
      display: "0",
    },
    {
      name: "known capacity with zero-token loaded items",
      input: { items: loadedTools(4, 0), totalContext: 10_000 },
      itemCount: 4,
      tokensUsed: 0,
      itemCountContribution: 2,
      percentUsed: 0,
      rawScore: 2,
      display: "2",
    },
    {
      name: "known capacity with zero multiplier",
      input: {
        items: loadedTools(2, 500),
        totalContext: 10_000,
        multiplier: 0,
      },
      itemCount: 2,
      tokensUsed: 1_000,
      itemCountContribution: 1,
      percentUsed: 10,
      rawScore: 1,
      display: "1",
    },
  ];

  for (const c of knownZeroContributionCases) {
    await t.test(c.name, () => {
      const scored = calculateLoadScore(c.input);
      const explained = explainLoadScore(c.input);

      assert.deepEqual(explained.score, scored);
      assert.equal(explained.score.itemCount, c.itemCount);
      assert.equal(explained.tokensUsed, c.tokensUsed);
      assert.equal(explained.itemCountContribution, c.itemCountContribution);
      assert.strictEqual(explained.contextContribution, 0);
      assert.equal(explained.percentUsed, c.percentUsed);
      assert.equal(explained.score.rawScore, c.rawScore);
      assert.equal(explained.score.display, c.display);
      assert.equal(explained.score.level, "good");
    });
  }

  const unavailableCapacityCases = [
    {
      name: "omitted capacity",
      input: { items: loadedTools(3, 100) },
      contextCapacity: null,
    },
    {
      name: "zero totalContext",
      input: { items: loadedTools(3, 100), totalContext: 0 },
      contextCapacity: 0,
    },
    {
      name: "zero freeContext with zero residents",
      input: { items: loadedTools(3, 100), freeContext: 0 },
      contextCapacity: 0,
    },
  ];

  for (const c of unavailableCapacityCases) {
    await t.test(c.name, () => {
      const scored = calculateLoadScore(c.input);
      const explained = explainLoadScore(c.input);

      assert.deepEqual(explained.score, scored);
      assert.equal(explained.score.itemCount, 3);
      assert.equal(explained.tokensUsed, 300);
      assert.equal(explained.itemCountContribution, 1.5);
      assert.equal(explained.contextCapacity, c.contextCapacity);
      assert.strictEqual(explained.contextContribution, null);
      assert.strictEqual(explained.percentUsed, null);
      assert.strictEqual(explained.score.rawScore, null);
      assert.equal(explained.score.display, "unknown");
      assert.strictEqual(explained.score.level, null);

      const fromKnownZero = explainLoadScoreChange(
        { items: loadedTools(3, 0), totalContext: 10_000 },
        c.input,
      );
      assert.ok(
        fromKnownZero.components.every(
          (part) =>
            part.delta === null &&
            part.fromScore === null &&
            part.toScore === null,
        ),
      );
      assert.deepEqual(fromKnownZero.crossedLevels, []);
    });
  }
});
