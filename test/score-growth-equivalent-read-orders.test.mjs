import test from "node:test";
import assert from "node:assert/strict";
import {
  addDecimalNumbers,
  calculateLoadScore,
  exactLoadScoreRaw,
} from "../packages/core/src/load-score.ts";
import { calculateScoreJointExpansion } from "../packages/core/src/score-joint-expansion.ts";
import { calculateStagedSkillGrowth } from "../packages/core/src/score-staged-skill-growth.ts";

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

function firstCrossingFromStaged(staged) {
  let previous = staged.initial;
  for (const step of staged.steps) {
    if (
      previous.level !== null &&
      step.score.level !== null &&
      previous.level !== step.score.level
    ) {
      return {
        step: step.step,
        key: step.key,
        from: previous.level,
        to: step.score.level,
        score: step.score,
      };
    }
    previous = step.score;
  }
  return null;
}

function compareEquivalentOrder(initial, keyedItems, increases) {
  const baseByKey = new Map();
  const indexByKey = new Map();
  for (let index = 0; index < keyedItems.length; index += 1) {
    const { key, item } = keyedItems[index];
    assert.equal(baseByKey.has(key), false, `duplicate key in test: ${key}`);
    baseByKey.set(key, item);
    indexByKey.set(key, index);
  }

  const seenKeys = new Set();
  const reads = [];
  const expansions = [];
  for (const { key, additionalTokens } of increases) {
    assert.equal(
      seenKeys.has(key),
      false,
      `joint comparison requires distinct keys: ${key}`,
    );
    seenKeys.add(key);
    const base = baseByKey.get(key);
    assert.ok(base, `missing base item for key: ${key}`);
    reads.push({
      key,
      tokens: addDecimalNumbers(base.tokens, additionalTokens),
    });
    expansions.push({
      itemIndex: indexByKey.get(key),
      additionalTokens,
    });
  }

  const staged = calculateStagedSkillGrowth({
    initial,
    items: keyedItems,
    reads,
  });
  const joint = calculateScoreJointExpansion(
    {
      ...initial,
      items: keyedItems.map((entry) => entry.item),
    },
    expansions,
  );

  assert.deepEqual(staged.initial, joint.baseline);
  assert.equal(staged.steps.length, joint.steps.length);

  for (let index = 0; index < staged.steps.length; index += 1) {
    assert.equal(staged.steps[index].step, joint.steps[index].step);
    assert.deepEqual(staged.steps[index].score, joint.steps[index].score);
    assert.equal(
      staged.steps[index].key,
      keyedItems[joint.steps[index].itemIndex].key,
    );
  }

  const finalStaged =
    staged.steps.length === 0
      ? staged.initial
      : staged.steps[staged.steps.length - 1].score;
  assert.deepEqual(finalStaged, joint.finalScore);

  const stagedFirst = firstCrossingFromStaged(staged);
  if (stagedFirst === null) {
    assert.equal(joint.firstCrossing, null);
  } else {
    assert.ok(joint.firstCrossing !== null);
    assert.equal(stagedFirst.step, joint.firstCrossing.step);
    assert.equal(
      stagedFirst.key,
      keyedItems[joint.firstCrossing.itemIndex].key,
    );
    assert.equal(stagedFirst.from, joint.firstCrossing.from);
    assert.equal(stagedFirst.to, joint.firstCrossing.to);
    assert.deepEqual(stagedFirst.score, joint.firstCrossing.score);
  }

  return { staged, joint };
}

function exactTenthsHalfUp(raw) {
  return (20n * raw.numerator + raw.denominator) / (2n * raw.denominator);
}

test("verifies all five documented examples as matching baselines including 56.9", () => {
  const examples = [
    {
      initial: { totalContext: 1_000_000 },
      tokens: 900,
      expectedRaw: 14.5,
      display: "14.5",
      level: "good",
    },
    {
      initial: { totalContext: 200_000 },
      tokens: 300,
      expectedRaw: 17.5,
      display: "17.5",
      level: "good",
    },
    {
      initial: { totalContext: 200_000 },
      tokens: 900,
      expectedRaw: 32.5,
      display: "32.5",
      level: "warning",
    },
    {
      initial: { freeContext: 32_000 },
      tokens: 300,
      expectedRaw: 56.875,
      display: "56.9",
      level: "slow-down",
    },
    {
      initial: { freeContext: 60_000 },
      tokens: 900,
      expectedRaw: 85,
      display: "85",
      level: "strong-warning",
    },
  ];

  for (const example of examples) {
    const keyedItems = Array.from({ length: 20 }, (_, i) => ({
      key: `tool-${i}`,
      item: tool(example.tokens),
    }));
    const independent = calculateLoadScore({
      ...example.initial,
      items: keyedItems.map((entry) => entry.item),
    });

    const { staged, joint } = compareEquivalentOrder(
      example.initial,
      keyedItems,
      [],
    );

    assert.equal(independent.rawScore, example.expectedRaw);
    assert.equal(independent.display, example.display);
    assert.equal(independent.level, example.level);
    assert.deepEqual(staged.initial, independent);
    assert.deepEqual(joint.baseline, independent);
    assert.equal(joint.firstCrossing, null);
  }
});

test("agrees across varied read orders where final totals match and different reads first cross", () => {
  const initial = { totalContext: 1_000_000 };
  const keyedItems = [
    { key: "skill-a", item: skill(5_000) },
    { key: "skill-b", item: skill(5_000) },
    { key: "skill-c", item: skill(5_000) },
  ];

  // Baseline: 3 items, 15,000 / 1,000,000 = 1.5% -> (3 + 7.5)/2 = 5.25 -> "5.3" (good).
  // Warning boundary is score >= 25.0 -> tokens >= 94,000 (3 + 5*9.4 = 50, /2 = 25.0).
  const firstOrder = compareEquivalentOrder(initial, keyedItems, [
    { key: "skill-a", additionalTokens: 80_000 },
    { key: "skill-b", additionalTokens: 4_000 },
    { key: "skill-c", additionalTokens: 1_000 },
  ]);
  const secondOrder = compareEquivalentOrder(initial, keyedItems, [
    { key: "skill-c", additionalTokens: 1_000 },
    { key: "skill-a", additionalTokens: 80_000 },
    { key: "skill-b", additionalTokens: 4_000 },
  ]);
  const thirdOrder = compareEquivalentOrder(initial, keyedItems, [
    { key: "skill-b", additionalTokens: 4_000 },
    { key: "skill-c", additionalTokens: 1_000 },
    { key: "skill-a", additionalTokens: 80_000 },
  ]);

  assert.equal(firstOrder.joint.firstCrossing.step, 1);
  assert.equal(firstOrder.joint.firstCrossing.itemIndex, 0);
  assert.equal(firstOrder.staged.steps[0].key, "skill-a");
  assert.deepEqual(firstOrder.staged.steps[0].crossings, {
    upward: ["warning"],
    downward: [],
  });

  assert.equal(secondOrder.joint.firstCrossing.step, 2);
  assert.equal(secondOrder.joint.firstCrossing.itemIndex, 0);
  assert.equal(secondOrder.staged.steps[1].key, "skill-a");
  assert.deepEqual(secondOrder.staged.steps[0].crossings, {
    upward: [],
    downward: [],
  });
  assert.deepEqual(secondOrder.staged.steps[1].crossings, {
    upward: ["warning"],
    downward: [],
  });

  assert.equal(thirdOrder.joint.firstCrossing.step, 3);
  assert.equal(thirdOrder.joint.firstCrossing.itemIndex, 0);
  assert.equal(thirdOrder.staged.steps[2].key, "skill-a");
  assert.deepEqual(thirdOrder.staged.steps[2].crossings, {
    upward: ["warning"],
    downward: [],
  });

  // Final scores agree across all three orders.
  assert.deepEqual(firstOrder.joint.finalScore, secondOrder.joint.finalScore);
  assert.deepEqual(secondOrder.joint.finalScore, thirdOrder.joint.finalScore);
  assert.equal(firstOrder.joint.finalScore.tokensUsed, 100_000);
  assert.equal(firstOrder.joint.finalScore.contextCapacity, 1_000_000);
  assert.equal(firstOrder.joint.finalScore.display, "26.5");
  assert.equal(firstOrder.joint.finalScore.level, "warning");
});

test("matches with free space, partly resident text, retained items, unseen tool definition, and fixed denominator", () => {
  const initial = { freeContext: 10_000 };
  const keyedItems = [
    {
      key: "partly-resident",
      item: skill(500, { resident: true, residentTokens: 200 }),
    },
    {
      key: "fully-resident",
      item: skill(300, { resident: true }),
    },
    {
      key: "retained-unloaded",
      item: skill(400, { loaded: false, inContext: true }),
    },
    {
      key: "unseen-tool",
      item: tool(900, { definitionInContext: false }),
    },
  ];
  const expectedFixedCapacity = 10_000 + 200 + 300;

  const orderA = compareEquivalentOrder(initial, keyedItems, [
    { key: "partly-resident", additionalTokens: 400 },
    { key: "retained-unloaded", additionalTokens: 1_000 },
    { key: "fully-resident", additionalTokens: 200 },
  ]);
  const orderB = compareEquivalentOrder(initial, keyedItems, [
    { key: "retained-unloaded", additionalTokens: 1_000 },
    { key: "fully-resident", additionalTokens: 200 },
    { key: "partly-resident", additionalTokens: 400 },
  ]);

  assert.equal(orderA.joint.baseline.itemCount, 3);
  assert.equal(orderA.joint.baseline.tokensUsed, 1_200);
  assert.equal(orderA.joint.baseline.contextCapacity, expectedFixedCapacity);

  for (const result of [orderA, orderB]) {
    assert.equal(result.joint.baseline.contextCapacity, expectedFixedCapacity);
    for (const step of result.joint.steps) {
      assert.equal(step.score.contextCapacity, expectedFixedCapacity);
      assert.equal(step.score.itemCount, 3);
    }
    for (const step of result.staged.steps) {
      assert.equal(step.score.contextCapacity, expectedFixedCapacity);
      assert.equal(step.score.itemCount, 3);
    }
  }

  assert.deepEqual(orderA.joint.finalScore, orderB.joint.finalScore);
  assert.equal(orderA.joint.finalScore.tokensUsed, 2_800);
  assert.equal(orderA.joint.finalScore.contextCapacity, expectedFixedCapacity);

  // Independently verify final score directly with calculateLoadScore.
  const independentFinal = calculateLoadScore({
    ...initial,
    items: [
      skill(900, { resident: true, residentTokens: 200 }),
      skill(500, { resident: true, residentTokens: 300 }),
      skill(1_400, { loaded: false, inContext: true }),
      tool(900, { definitionInContext: false }),
    ],
  });
  assert.deepEqual(orderA.joint.finalScore, independentFinal);

  // Unseen tool definition is rejected by calculateScoreJointExpansion.
  assert.throws(
    () =>
      calculateScoreJointExpansion(
        { ...initial, items: keyedItems.map((entry) => entry.item) },
        [{ itemIndex: 3, additionalTokens: 100 }],
      ),
    RangeError,
  );
});

test("matches with unknown capacity and reports no crossings", () => {
  const initial = {};
  const keyedItems = [
    { key: "skill-a", item: skill(100) },
    { key: "skill-b", item: skill(250, { loaded: false, inContext: true }) },
    { key: "hidden-tool", item: tool(500, { definitionInContext: false }) },
  ];

  const { staged, joint } = compareEquivalentOrder(initial, keyedItems, [
    { key: "skill-a", additionalTokens: 50 },
    { key: "skill-b", additionalTokens: 150 },
  ]);

  assert.equal(joint.baseline.display, "unknown");
  assert.equal(joint.baseline.level, null);
  assert.equal(joint.baseline.contextCapacity, null);
  assert.equal(joint.baseline.itemCount, 2);
  assert.equal(joint.baseline.tokensUsed, 350);
  assert.equal(joint.firstCrossing, null);

  for (const step of staged.steps) {
    assert.equal(step.score.display, "unknown");
    assert.equal(step.score.level, null);
    assert.deepEqual(step.crossings, { upward: [], downward: [] });
  }
  assert.equal(joint.finalScore.tokensUsed, 550);
});

test("independently checks custom multiplier and half-up rounding ties", () => {
  const initial = { totalContext: 800, multiplier: 489 };
  const keyedItems = [
    { key: "skill-tie", item: skill(0.1) },
    { key: "skill-other", item: skill(0) },
  ];

  // After skill-tie grows by 0.7 -> tokens = 0.8:
  // itemCount = 2 -> raw = (2 + 489 * 0.8 / 800 * 100) / 2 = (2 + 48.9) / 2 = 25.45 -> half-up 25.5.
  // Use single item to hit exact 24.95 -> half-up 25 boundary.
  const singleTie = compareEquivalentOrder(
    initial,
    [{ key: "skill-tie", item: skill(0.1) }],
    [{ key: "skill-tie", additionalTokens: 0.7 }],
  );
  const rawTie = exactLoadScoreRaw({
    ...initial,
    items: [skill(0.8)],
  });
  assert.ok(rawTie !== null);
  // 24.95 * 100 === 2495
  assert.equal(rawTie.numerator * 100n, rawTie.denominator * 2495n);
  assert.equal(exactTenthsHalfUp(rawTie), 250n);
  assert.equal(singleTie.joint.finalScore.display, "25");
  assert.equal(singleTie.joint.finalScore.level, "warning");
  assert.equal(singleTie.joint.firstCrossing.step, 1);
  assert.equal(singleTie.joint.firstCrossing.from, "good");
  assert.equal(singleTie.joint.firstCrossing.to, "warning");
  assert.deepEqual(singleTie.staged.steps[0].crossings, {
    upward: ["warning"],
    downward: [],
  });

  // Two-item exact half-up tie at 25.45 -> "25.5" with a custom multiplier.
  const pairTie = compareEquivalentOrder(initial, keyedItems, [
    { key: "skill-tie", additionalTokens: 0.7 },
    { key: "skill-other", additionalTokens: 0 },
  ]);
  const rawPairTie = exactLoadScoreRaw({
    ...initial,
    items: [skill(0.8), skill(0)],
  });
  assert.ok(rawPairTie !== null);
  assert.equal(rawPairTie.numerator * 100n, rawPairTie.denominator * 2545n);
  assert.equal(exactTenthsHalfUp(rawPairTie), 255n);
  assert.equal(pairTie.joint.steps[0].score.display, "25.5");
  assert.equal(pairTie.joint.steps[0].score.level, "warning");
  assert.deepEqual(pairTie.joint.finalScore, pairTie.joint.steps[0].score);
});

test("keeps unsupported repeated reads outside the joint comparison", () => {
  const initial = { freeContext: 10_000 };
  const keyedItems = [
    { key: "skill-a", item: skill(500, { resident: true }) },
    { key: "skill-b", item: skill(200) },
  ];
  const rawItems = keyedItems.map((entry) => ({ ...entry.item }));
  const snapshot = structuredClone(rawItems);

  // Repeated expansion on the same item is unsupported by calculateScoreJointExpansion.
  assert.throws(
    () =>
      calculateScoreJointExpansion({ ...initial, items: rawItems }, [
        { itemIndex: 0, additionalTokens: 400 },
        { itemIndex: 0, additionalTokens: 300 },
      ]),
    RangeError,
  );
  assert.deepEqual(rawItems, snapshot);

  // Repeated cumulative reads on the same key remain supported by calculateStagedSkillGrowth.
  const staged = calculateStagedSkillGrowth({
    initial,
    items: keyedItems,
    reads: [
      { key: "skill-a", tokens: 900 },
      { key: "skill-a", tokens: 1_200 },
    ],
  });
  assert.equal(staged.steps.length, 2);
  assert.equal(staged.steps[0].score.contextCapacity, 10_500);
  assert.equal(staged.steps[1].score.contextCapacity, 10_500);
  assert.deepEqual(
    staged.steps[1].score,
    calculateLoadScore({
      ...initial,
      items: [
        skill(1_200, { resident: true, residentTokens: 500 }),
        skill(200),
      ],
    }),
  );
});
