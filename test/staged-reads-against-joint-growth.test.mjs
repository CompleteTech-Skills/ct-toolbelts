import test from "node:test";
import assert from "node:assert/strict";
import {
  addDecimalNumbers,
  calculateLoadScore,
} from "../packages/core/src/load-score.ts";
import { calculateScoreJointExpansion } from "../packages/core/src/score-joint-expansion.ts";
import { calculateStagedSkillGrowth } from "../packages/core/src/score-staged-skill-growth.ts";

function permutations(values) {
  if (values.length <= 1) return [values];
  const result = [];
  for (let i = 0; i < values.length; i += 1) {
    const head = values[i];
    const rest = [...values.slice(0, i), ...values.slice(i + 1)];
    for (const tail of permutations(rest)) {
      result.push([head, ...tail]);
    }
  }
  return result;
}

function cloneItem(item) {
  return { ...item };
}

function reconstructAndVerify({
  measurement,
  keyedItems,
  expansions,
  expectedDenominator,
  expectUnknown = false,
}) {
  const input = {
    ...measurement,
    items: keyedItems.map(({ item }) => cloneItem(item)),
  };
  const keyByIndex = keyedItems.map(({ key }) => key);
  const indexByKey = new Map(keyByIndex.map((key, index) => [key, index]));

  const reads = expansions.map(({ itemIndex, additionalTokens }) => ({
    key: keyByIndex[itemIndex],
    tokens: addDecimalNumbers(
      keyedItems[itemIndex].item.tokens,
      additionalTokens,
    ),
  }));

  const joint = calculateScoreJointExpansion(input, expansions);
  const staged = calculateStagedSkillGrowth({
    initial: measurement,
    items: keyedItems.map(({ key, item }) => ({ key, item: cloneItem(item) })),
    reads,
  });

  const independentBaseline = calculateLoadScore({
    ...measurement,
    items: keyedItems.map(({ item }) => cloneItem(item)),
  });

  assert.deepEqual(joint.baseline, independentBaseline);
  assert.deepEqual(staged.initial, independentBaseline);
  assert.equal(joint.baseline.contextCapacity, expectedDenominator);
  assert.equal(staged.initial.contextCapacity, expectedDenominator);
  assert.equal(joint.steps.length, expansions.length);
  assert.equal(staged.steps.length, reads.length);

  // Independently rebuild items at every prefix and freeze measured resident tokens.
  const currentItems = keyedItems.map(({ item }) => {
    const copy = cloneItem(item);
    if (copy.resident && copy.residentTokens === undefined) {
      copy.residentTokens = copy.tokens;
    }
    return copy;
  });

  let previousScore = independentBaseline;
  let firstDisplayedChange = null;

  for (let i = 0; i < expansions.length; i += 1) {
    const expansion = expansions[i];
    const read = reads[i];
    const key = keyByIndex[expansion.itemIndex];
    assert.equal(read.key, key);
    assert.equal(staged.steps[i].key, key);
    assert.equal(staged.steps[i].tokens, read.tokens);
    assert.equal(indexByKey.get(staged.steps[i].key), expansion.itemIndex);

    currentItems[expansion.itemIndex] = {
      ...currentItems[expansion.itemIndex],
      tokens: read.tokens,
    };

    const reconstructed = calculateLoadScore({
      ...measurement,
      items: currentItems.map(cloneItem),
    });

    assert.deepEqual(joint.steps[i].score, reconstructed);
    assert.deepEqual(staged.steps[i].score, reconstructed);
    assert.equal(reconstructed.itemCount, independentBaseline.itemCount);
    assert.equal(reconstructed.contextCapacity, expectedDenominator);

    if (expectUnknown) {
      assert.equal(reconstructed.percentUsed, null);
      assert.equal(reconstructed.rawScore, null);
      assert.equal(reconstructed.display, "unknown");
      assert.equal(reconstructed.level, null);
      assert.deepEqual(staged.steps[i].crossings, {
        upward: [],
        downward: [],
      });
    } else if (
      firstDisplayedChange === null &&
      previousScore.level !== null &&
      reconstructed.level !== null &&
      previousScore.level !== reconstructed.level
    ) {
      firstDisplayedChange = {
        step: i + 1,
        itemIndex: expansion.itemIndex,
        key,
        from: previousScore.level,
        to: reconstructed.level,
        score: reconstructed,
        crossings: staged.steps[i].crossings,
      };
    }

    previousScore = reconstructed;
  }

  assert.deepEqual(joint.finalScore, previousScore);
  assert.deepEqual(staged.steps.at(-1).score, previousScore);

  if (firstDisplayedChange === null) {
    assert.equal(joint.firstCrossing, null);
  } else {
    assert.deepEqual(joint.firstCrossing, {
      step: firstDisplayedChange.step,
      itemIndex: firstDisplayedChange.itemIndex,
      from: firstDisplayedChange.from,
      to: firstDisplayedChange.to,
      score: firstDisplayedChange.score,
    });
    assert.equal(
      staged.steps[firstDisplayedChange.step - 1].key,
      firstDisplayedChange.key,
    );
    assert.ok(firstDisplayedChange.crossings.upward.length > 0);
    assert.equal(
      firstDisplayedChange.crossings.upward.at(-1),
      firstDisplayedChange.to,
    );
  }

  return { joint, staged, firstDisplayedChange };
}

test("permuted distinct expansions match staged reads with retained skills and an untouched hidden definition", () => {
  // freeContext (900) + resident skill (100) = fixed denominator of 1,000.
  const measurement = { freeContext: 900, multiplier: 5 };
  const keyedItems = [
    {
      key: "resident-retained",
      item: {
        kind: "skill",
        tokens: 100,
        loaded: false,
        inContext: true,
        resident: true,
      },
    },
    {
      key: "unloaded-retained",
      item: {
        kind: "skill",
        tokens: 20,
        loaded: false,
        inContext: true,
      },
    },
    {
      key: "visible-tool",
      item: {
        kind: "tool",
        tokens: 10,
        loaded: true,
        definitionInContext: true,
      },
    },
    {
      key: "hidden-tool",
      item: {
        kind: "tool",
        tokens: 400,
        loaded: true,
        definitionInContext: false,
      },
    },
  ];

  // Baseline: 3 counted items, 130 tokens / 1000 => (3 + 5 * 13) / 2 = 34 (warning).
  // Final after all 3 expansions: 300 tokens / 1000 => (3 + 5 * 30) / 2 = 76.5 (strong-warning).
  const baseExpansions = [
    { itemIndex: 0, additionalTokens: 90 },
    { itemIndex: 1, additionalTokens: 45 },
    { itemIndex: 2, additionalTokens: 35 },
  ];

  let sharedFinal = null;
  for (const ordered of permutations(baseExpansions)) {
    const { joint, firstDisplayedChange } = reconstructAndVerify({
      measurement,
      keyedItems,
      expansions: ordered,
      expectedDenominator: 1_000,
    });

    assert.equal(joint.baseline.itemCount, 3);
    assert.equal(joint.baseline.tokensUsed, 130);
    assert.equal(joint.baseline.display, "34");
    assert.equal(joint.baseline.level, "warning");

    assert.ok(firstDisplayedChange !== null);
    assert.equal(firstDisplayedChange.from, "warning");
    assert.equal(joint.finalScore.itemCount, 3);
    assert.equal(joint.finalScore.tokensUsed, 300);
    assert.equal(joint.finalScore.contextCapacity, 1_000);
    assert.equal(joint.finalScore.display, "76.5");
    assert.equal(joint.finalScore.level, "strong-warning");

    if (sharedFinal === null) {
      sharedFinal = joint.finalScore;
    } else {
      assert.deepEqual(joint.finalScore, sharedFinal);
    }
  }
});

test("growth that skips a warning band records the same first displayed level change and all crossed thresholds", () => {
  const lowMeasurement = { totalContext: 1_000, multiplier: 5 };
  const lowItems = [
    {
      key: "retained-skill",
      item: {
        kind: "skill",
        tokens: 40,
        loaded: false,
        inContext: true,
      },
    },
    {
      key: "visible-tool",
      item: {
        kind: "tool",
        tokens: 20,
        loaded: true,
        definitionInContext: true,
      },
    },
    {
      key: "hidden-tool",
      item: {
        kind: "tool",
        tokens: 500,
        loaded: true,
        definitionInContext: false,
      },
    },
  ];

  // Baseline: 2 items, 60 / 1000 => (2 + 30) / 2 = 16 (good).
  // Step 1 adds 240 to retained-skill => 300 / 1000 => (2 + 150) / 2 = 76 (strong-warning),
  // skipping both "warning" and "slow-down" in one read.
  const { joint, staged, firstDisplayedChange } = reconstructAndVerify({
    measurement: lowMeasurement,
    keyedItems: lowItems,
    expansions: [
      { itemIndex: 0, additionalTokens: 240 },
      { itemIndex: 1, additionalTokens: 10 },
    ],
    expectedDenominator: 1_000,
  });

  assert.equal(joint.baseline.display, "16");
  assert.equal(joint.baseline.level, "good");
  assert.equal(firstDisplayedChange.step, 1);
  assert.equal(firstDisplayedChange.key, "retained-skill");
  assert.equal(firstDisplayedChange.from, "good");
  assert.equal(firstDisplayedChange.to, "strong-warning");
  assert.deepEqual(staged.steps[0].crossings, {
    upward: ["warning", "slow-down", "strong-warning"],
    downward: [],
  });
  assert.equal(joint.finalScore.itemCount, 2);
  assert.equal(joint.finalScore.tokensUsed, 310);
  assert.equal(joint.finalScore.contextCapacity, 1_000);
  assert.equal(joint.finalScore.display, "78.5");
  assert.equal(joint.finalScore.level, "strong-warning");

  // Confirm a single resident jump from good -> slow-down under freeContext (fixed 1,000 denominator).
  const residentJump = reconstructAndVerify({
    measurement: { freeContext: 940, multiplier: 5 },
    keyedItems: [
      {
        key: "resident-skill",
        item: {
          kind: "skill",
          tokens: 60,
          loaded: false,
          inContext: true,
          resident: true,
          residentTokens: 60,
        },
      },
      {
        key: "hidden-tool",
        item: {
          kind: "tool",
          tokens: 300,
          loaded: true,
          definitionInContext: false,
        },
      },
    ],
    expansions: [{ itemIndex: 0, additionalTokens: 150 }],
    expectedDenominator: 1_000,
  });
  assert.equal(residentJump.joint.baseline.display, "15.5");
  assert.equal(residentJump.joint.baseline.level, "good");
  assert.equal(residentJump.joint.finalScore.display, "53");
  assert.equal(residentJump.joint.finalScore.level, "slow-down");
  assert.deepEqual(residentJump.staged.steps[0].crossings, {
    upward: ["warning", "slow-down"],
    downward: [],
  });
});

test("decimal growth increments match cumulative staged sizes under permutations", () => {
  const measurement = { totalContext: 800, multiplier: 489 };
  const keyedItems = [
    {
      key: "skill-a",
      item: { kind: "skill", tokens: 0.1, loaded: true },
    },
    {
      key: "skill-b",
      item: { kind: "skill", tokens: 0.2, loaded: false, inContext: true },
    },
    {
      key: "hidden-tool",
      item: {
        kind: "tool",
        tokens: 99,
        loaded: true,
        definitionInContext: false,
      },
    },
  ];
  const baseExpansions = [
    { itemIndex: 0, additionalTokens: 0.3 },
    { itemIndex: 1, additionalTokens: 0.2 },
  ];

  for (const ordered of permutations(baseExpansions)) {
    const { joint } = reconstructAndVerify({
      measurement,
      keyedItems,
      expansions: ordered,
      expectedDenominator: 800,
    });
    assert.equal(joint.finalScore.itemCount, 2);
    assert.equal(joint.finalScore.tokensUsed, 0.8);
    assert.equal(joint.finalScore.contextCapacity, 800);
    assert.equal(joint.finalScore.display, "25.5");
    assert.equal(joint.finalScore.level, "warning");
  }
});

test("unknown capacity stays unknown across permuted joint expansions and staged reads", () => {
  const measurement = { multiplier: 5 };
  const keyedItems = [
    {
      key: "resident-skill",
      item: {
        kind: "skill",
        tokens: 120,
        loaded: false,
        inContext: true,
        resident: true,
      },
    },
    {
      key: "visible-tool",
      item: {
        kind: "tool",
        tokens: 30,
        loaded: true,
        definitionInContext: true,
      },
    },
    {
      key: "hidden-tool",
      item: {
        kind: "tool",
        tokens: 500,
        loaded: true,
        definitionInContext: false,
      },
    },
  ];
  const baseExpansions = [
    { itemIndex: 0, additionalTokens: 80 },
    { itemIndex: 1, additionalTokens: 45 },
  ];

  for (const ordered of permutations(baseExpansions)) {
    const { joint, staged } = reconstructAndVerify({
      measurement,
      keyedItems,
      expansions: ordered,
      expectedDenominator: null,
      expectUnknown: true,
    });

    assert.equal(joint.baseline.itemCount, 2);
    assert.equal(joint.baseline.tokensUsed, 150);
    assert.equal(joint.finalScore.itemCount, 2);
    assert.equal(joint.finalScore.tokensUsed, 275);
    assert.equal(joint.finalScore.contextCapacity, null);
    assert.equal(joint.finalScore.display, "unknown");
    assert.equal(joint.finalScore.level, null);
    assert.equal(joint.firstCrossing, null);
    assert.deepEqual(staged.steps.at(-1).score, joint.finalScore);
  }
});

test("repeated reads stay outside the distinct joint expansion API while remaining valid for staged growth", () => {
  const measurement = { freeContext: 900, multiplier: 5 };
  const items = [
    {
      key: "resident-skill",
      item: {
        kind: "skill",
        tokens: 100,
        loaded: false,
        inContext: true,
        resident: true,
      },
    },
    {
      key: "hidden-tool",
      item: {
        kind: "tool",
        tokens: 250,
        loaded: true,
        definitionInContext: false,
      },
    },
  ];
  const rawInput = {
    ...measurement,
    items: items.map(({ item }) => cloneItem(item)),
  };

  assert.throws(
    () =>
      calculateScoreJointExpansion(rawInput, [
        { itemIndex: 0, additionalTokens: 20 },
        { itemIndex: 0, additionalTokens: 30 },
      ]),
    RangeError,
  );
  assert.throws(
    () =>
      calculateScoreJointExpansion(rawInput, [
        { itemIndex: 1, additionalTokens: 10 },
      ]),
    RangeError,
  );

  // Repeated cumulative reads on the same key are handled by calculateStagedSkillGrowth
  // and still match calculateLoadScore with the initial resident baseline frozen.
  const reads = [
    { key: "resident-skill", tokens: 120 },
    { key: "resident-skill", tokens: 150 },
    { key: "resident-skill", tokens: 150 },
  ];
  const staged = calculateStagedSkillGrowth({
    initial: measurement,
    items,
    reads,
  });

  for (let i = 0; i < reads.length; i += 1) {
    const reconstructed = calculateLoadScore({
      ...measurement,
      items: [
        {
          ...items[0].item,
          tokens: reads[i].tokens,
          residentTokens: 100,
        },
        cloneItem(items[1].item),
      ],
    });
    assert.deepEqual(staged.steps[i].score, reconstructed);
    assert.equal(staged.steps[i].score.itemCount, 1);
    assert.equal(staged.steps[i].score.contextCapacity, 1_000);
  }
});
