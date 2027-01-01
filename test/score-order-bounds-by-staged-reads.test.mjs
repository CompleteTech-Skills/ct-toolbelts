import assert from "node:assert/strict";
import test from "node:test";
import { addDecimalNumbers } from "../packages/core/src/load-score.ts";
import { calculateScoreExpansionOrderRisk } from "../packages/core/src/score-expansion-order-risk.ts";
import { calculateStagedSkillGrowth } from "../packages/core/src/score-staged-skill-growth.ts";

const LEVELS = ["good", "warning", "slow-down", "strong-warning"];

const skill = (tokens, extra = {}) => ({
  kind: "skill",
  tokens,
  loaded: true,
  ...extra,
});

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  ...extra,
});

function toStagedReads(keyedItems, order) {
  return order.map(({ itemIndex, additionalTokens }) => {
    const entry = keyedItems[itemIndex];
    return {
      key: entry.key,
      tokens: addDecimalNumbers(entry.item.tokens, additionalTokens),
    };
  });
}

function firstDisplayedCrossing(stagedResult, targetLevel) {
  const targetRank = LEVELS.indexOf(targetLevel);
  for (const step of stagedResult.steps) {
    if (
      step.score.level !== null &&
      LEVELS.indexOf(step.score.level) >= targetRank
    ) {
      return step;
    }
  }
  return null;
}

function checkOrderBounds(initial, keyedItems, expansions, expected) {
  const riskInput = {
    ...initial,
    items: keyedItems.map(({ item }) => item),
  };
  const risk = calculateScoreExpansionOrderRisk(riskInput, expansions);

  assert.equal(risk.baseline.display, expected.baseline.display);
  assert.equal(risk.baseline.level, expected.baseline.level);
  assert.equal(risk.baseline.tokensUsed, expected.baseline.tokensUsed);
  assert.equal(
    risk.baseline.contextCapacity,
    expected.baseline.contextCapacity,
  );
  assert.equal(risk.baseline.itemCount, expected.baseline.itemCount);

  for (const levelSpec of expected.levels) {
    const bound = risk.levels.find((entry) => entry.level === levelSpec.level);
    assert.ok(bound, `missing bound for ${levelSpec.level}`);
    assert.equal(bound.status, levelSpec.status);

    if (levelSpec.status !== "possible") {
      assert.equal(bound.earliest, null);
      assert.equal(bound.latest, null);
      continue;
    }

    for (const which of ["earliest", "latest"]) {
      const witness = bound[which];
      const hand = levelSpec[which];
      assert.ok(witness, `missing ${which} witness for ${levelSpec.level}`);

      const reads = toStagedReads(keyedItems, witness.order);
      const replay = calculateStagedSkillGrowth({
        initial,
        items: keyedItems,
        reads,
      });

      assert.deepEqual(replay.initial, risk.baseline);

      const crossing = firstDisplayedCrossing(replay, levelSpec.level);
      assert.ok(crossing, `missing staged crossing for ${levelSpec.level}`);
      assert.equal(crossing.step, witness.step);
      assert.equal(crossing.step, hand.step);
      assert.deepEqual(crossing.score, witness.score);
      assert.equal(crossing.score.display, hand.display);
      assert.equal(crossing.score.level, hand.level);
      assert.equal(crossing.score.tokensUsed, hand.tokensUsed);
      assert.equal(crossing.score.contextCapacity, hand.contextCapacity);
      assert.equal(crossing.score.itemCount, hand.itemCount);
      assert.deepEqual(crossing.crossings.upward, hand.upward);
      assert.deepEqual(crossing.crossings.downward, []);

      for (const step of replay.steps) {
        assert.equal(step.score.contextCapacity, hand.contextCapacity);
      }
    }
  }

  return risk;
}

test("checks equal increments on unequal starting sizes with a growing resident and reordered keys", () => {
  // freeContext (19_400) + resident-skill (600) = fixed contextCapacity 20_000.
  // With 2 counted items and multiplier 5: score = (2 + 5 * tokens / 20_000 * 100) / 2 = 1 + tokens / 80.
  const initial = { freeContext: 19_400, multiplier: 5 };
  const keyedItems = [
    { key: "resident-skill", item: skill(600, { resident: true }) },
    { key: "loaded-tool", item: tool(200) },
  ];
  const expansions = [
    { itemIndex: 1, additionalTokens: 1_600 },
    { itemIndex: 0, additionalTokens: 1_600 },
  ];

  // Baseline: 800 tokens -> 1 + 800 / 80 = 11 (good).
  // Step 1 (either item +1_600): 2_400 tokens -> 1 + 2_400 / 80 = 31 (warning).
  // Step 2 (both +1_600): 4_000 tokens -> 1 + 4_000 / 80 = 51 (slow-down).
  const expected = {
    baseline: {
      display: "11",
      level: "good",
      tokensUsed: 800,
      contextCapacity: 20_000,
      itemCount: 2,
    },
    levels: [
      {
        level: "warning",
        status: "possible",
        earliest: {
          step: 1,
          display: "31",
          level: "warning",
          tokensUsed: 2_400,
          contextCapacity: 20_000,
          itemCount: 2,
          upward: ["warning"],
        },
        latest: {
          step: 1,
          display: "31",
          level: "warning",
          tokensUsed: 2_400,
          contextCapacity: 20_000,
          itemCount: 2,
          upward: ["warning"],
        },
      },
      {
        level: "slow-down",
        status: "possible",
        earliest: {
          step: 2,
          display: "51",
          level: "slow-down",
          tokensUsed: 4_000,
          contextCapacity: 20_000,
          itemCount: 2,
          upward: ["slow-down"],
        },
        latest: {
          step: 2,
          display: "51",
          level: "slow-down",
          tokensUsed: 4_000,
          contextCapacity: 20_000,
          itemCount: 2,
          upward: ["slow-down"],
        },
      },
      { level: "strong-warning", status: "impossible" },
    ],
  };

  const firstRisk = checkOrderBounds(initial, keyedItems, expansions, expected);
  assert.deepEqual(
    toStagedReads(keyedItems, firstRisk.levels[0].earliest.order),
    [
      { key: "resident-skill", tokens: 2_200 },
      { key: "loaded-tool", tokens: 1_800 },
    ],
  );

  // Reorder the initial array while preserving keys and per-key increments.
  const reorderedItems = [keyedItems[1], keyedItems[0]];
  const reorderedExpansions = [
    { itemIndex: 0, additionalTokens: 1_600 },
    { itemIndex: 1, additionalTokens: 1_600 },
  ];
  const reorderedRisk = checkOrderBounds(
    initial,
    reorderedItems,
    reorderedExpansions,
    expected,
  );
  assert.deepEqual(
    toStagedReads(reorderedItems, reorderedRisk.levels[0].earliest.order),
    [
      { key: "loaded-tool", tokens: 1_800 },
      { key: "resident-skill", tokens: 2_200 },
    ],
  );
});

test("separates earliest and latest crossing steps when a growing resident jumps a level", () => {
  // freeContext (19_400) + resident-skill (600) = fixed contextCapacity 20_000.
  // Score formula: 1 + tokens / 80.
  // Baseline: 800 tokens -> 11 (good).
  // Descending: +4_000 -> 4_800 tokens -> 61 (slow-down), then +400 -> 5_200 tokens -> 66 (slow-down).
  // Ascending: +400 -> 1_200 tokens -> 16 (good), then +4_000 -> 5_200 tokens -> 66 (slow-down).
  const initial = { freeContext: 19_400, multiplier: 5 };
  const keyedItems = [
    { key: "loaded-tool", item: tool(200) },
    { key: "resident-skill", item: skill(600, { resident: true }) },
  ];
  const expansions = [
    { itemIndex: 0, additionalTokens: 400 },
    { itemIndex: 1, additionalTokens: 4_000 },
  ];

  const expected = {
    baseline: {
      display: "11",
      level: "good",
      tokensUsed: 800,
      contextCapacity: 20_000,
      itemCount: 2,
    },
    levels: [
      {
        level: "warning",
        status: "possible",
        earliest: {
          step: 1,
          display: "61",
          level: "slow-down",
          tokensUsed: 4_800,
          contextCapacity: 20_000,
          itemCount: 2,
          upward: ["warning", "slow-down"],
        },
        latest: {
          step: 2,
          display: "66",
          level: "slow-down",
          tokensUsed: 5_200,
          contextCapacity: 20_000,
          itemCount: 2,
          upward: ["warning", "slow-down"],
        },
      },
      {
        level: "slow-down",
        status: "possible",
        earliest: {
          step: 1,
          display: "61",
          level: "slow-down",
          tokensUsed: 4_800,
          contextCapacity: 20_000,
          itemCount: 2,
          upward: ["warning", "slow-down"],
        },
        latest: {
          step: 2,
          display: "66",
          level: "slow-down",
          tokensUsed: 5_200,
          contextCapacity: 20_000,
          itemCount: 2,
          upward: ["warning", "slow-down"],
        },
      },
      { level: "strong-warning", status: "impossible" },
    ],
  };

  checkOrderBounds(initial, keyedItems, expansions, expected);
  checkOrderBounds(
    initial,
    [keyedItems[1], keyedItems[0]],
    [
      { itemIndex: 0, additionalTokens: 4_000 },
      { itemIndex: 1, additionalTokens: 400 },
    ],
    expected,
  );
});

test("checks a jump over two levels against hand totals before and after reordering keys", () => {
  // freeContext (9_500) + resident-skill (500) = fixed contextCapacity 10_000.
  // With 2 counted items and multiplier 5: score = (2 + 5 * tokens / 10_000 * 100) / 2 = 1 + tokens / 40.
  // Baseline: 600 tokens -> 1 + 600 / 40 = 16 (good).
  // Descending: +2_800 -> 3_400 tokens -> 86 (strong-warning), jumping warning and slow-down.
  // Ascending: +200 -> 800 tokens -> 21 (good), then +2_800 -> 3_600 tokens -> 91 (strong-warning).
  const initial = { freeContext: 9_500, multiplier: 5 };
  const keyedItems = [
    { key: "resident-skill", item: skill(500, { resident: true }) },
    { key: "tool-b", item: tool(100) },
  ];
  const expansions = [
    { itemIndex: 1, additionalTokens: 200 },
    { itemIndex: 0, additionalTokens: 2_800 },
  ];

  const earliest = {
    step: 1,
    display: "86",
    level: "strong-warning",
    tokensUsed: 3_400,
    contextCapacity: 10_000,
    itemCount: 2,
    upward: ["warning", "slow-down", "strong-warning"],
  };
  const latest = {
    step: 2,
    display: "91",
    level: "strong-warning",
    tokensUsed: 3_600,
    contextCapacity: 10_000,
    itemCount: 2,
    upward: ["warning", "slow-down", "strong-warning"],
  };
  const expected = {
    baseline: {
      display: "16",
      level: "good",
      tokensUsed: 600,
      contextCapacity: 10_000,
      itemCount: 2,
    },
    levels: [
      { level: "warning", status: "possible", earliest, latest },
      { level: "slow-down", status: "possible", earliest, latest },
      { level: "strong-warning", status: "possible", earliest, latest },
    ],
  };

  checkOrderBounds(initial, keyedItems, expansions, expected);
  checkOrderBounds(
    initial,
    [keyedItems[1], keyedItems[0]],
    [
      { itemIndex: 0, additionalTokens: 200 },
      { itemIndex: 1, additionalTokens: 2_800 },
    ],
    expected,
  );
});

test("checks a half-up tie crossing with a growing resident and fixed free-space measurement", () => {
  // freeContext (799.9) + resident-skill (0.1) = fixed contextCapacity 800.
  // Baseline: (1 + 489 * 0.1 / 800 * 100) / 2 = (1 + 6.1125) / 2 = 3.55625 -> display "3.6" (good).
  // After +0.7 (absolute 0.8): (1 + 489 * 0.8 / 800 * 100) / 2 = (1 + 48.9) / 2 = 24.95 -> half-up "25" (warning).
  const initial = { freeContext: 799.9, multiplier: 489 };
  const keyedItems = [
    { key: "resident-skill", item: skill(0.1, { resident: true }) },
  ];
  const expansions = [{ itemIndex: 0, additionalTokens: 0.7 }];

  const crossing = {
    step: 1,
    display: "25",
    level: "warning",
    tokensUsed: 0.8,
    contextCapacity: 800,
    itemCount: 1,
    upward: ["warning"],
  };
  checkOrderBounds(initial, keyedItems, expansions, {
    baseline: {
      display: "3.6",
      level: "good",
      tokensUsed: 0.1,
      contextCapacity: 800,
      itemCount: 1,
    },
    levels: [
      {
        level: "warning",
        status: "possible",
        earliest: crossing,
        latest: crossing,
      },
      { level: "slow-down", status: "impossible" },
      { level: "strong-warning", status: "impossible" },
    ],
  });
});

test("checks unknown window returns unknown bounds and no staged crossings", () => {
  const initial = {};
  const keyedItems = [
    { key: "resident-skill", item: skill(500, { resident: true }) },
    { key: "tool-b", item: tool(200) },
  ];
  const expansions = [
    { itemIndex: 0, additionalTokens: 1_000 },
    { itemIndex: 1, additionalTokens: 500 },
  ];

  const risk = checkOrderBounds(initial, keyedItems, expansions, {
    baseline: {
      display: "unknown",
      level: null,
      tokensUsed: 700,
      contextCapacity: null,
      itemCount: 2,
    },
    levels: [
      { level: "warning", status: "unknown" },
      { level: "slow-down", status: "unknown" },
      { level: "strong-warning", status: "unknown" },
    ],
  });
  assert.equal(risk.baseline.level, null);

  const replay = calculateStagedSkillGrowth({
    initial,
    items: keyedItems,
    reads: toStagedReads(keyedItems, expansions),
  });
  assert.deepEqual(replay.initial, risk.baseline);
  assert.equal(replay.steps.length, 2);
  assert.equal(replay.steps[0].score.tokensUsed, 1_700);
  assert.equal(replay.steps[1].score.tokensUsed, 2_200);
  for (const step of replay.steps) {
    assert.equal(step.score.contextCapacity, null);
    assert.equal(step.score.display, "unknown");
    assert.equal(step.score.level, null);
    assert.deepEqual(step.crossings, { upward: [], downward: [] });
  }
});
