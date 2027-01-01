import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateLoadScore,
  exactLoadScoreRaw,
} from "../packages/core/src/load-score.ts";
import { calculateMinimumReleaseCount } from "../packages/core/src/score-minimum-release-count.ts";
import { calculateScoreReleaseGrowthMargin } from "../packages/core/src/score-release-growth-margin.ts";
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

function applyExpansions(input, expansions) {
  let items = input.items.map((item) => ({ ...item }));
  for (const { itemIndex, additionalTokens } of expansions) {
    items = items.map((current, index) =>
      index === itemIndex
        ? {
            ...current,
            tokens: current.tokens + additionalTokens,
            ...(current.resident && current.residentTokens === undefined
              ? { residentTokens: current.tokens }
              : {}),
          }
        : current,
    );
  }
  return { ...input, items };
}

function assertJointMatchesDirect(input, expansions, expectedCapacity) {
  const result = calculateScoreJointExpansion(input, expansions);
  const directBaseline = calculateLoadScore(input);

  assert.deepEqual(result.baseline, directBaseline);
  assert.equal(result.baseline.contextCapacity, expectedCapacity);
  assert.equal(result.steps.length, expansions.length);

  for (let i = 0; i < expansions.length; i += 1) {
    const prefix = expansions.slice(0, i + 1);
    const directPrefix = calculateLoadScore(applyExpansions(input, prefix));
    assert.equal(result.steps[i].step, i + 1);
    assert.equal(result.steps[i].itemIndex, expansions[i].itemIndex);
    assert.equal(
      result.steps[i].additionalTokens,
      expansions[i].additionalTokens,
    );
    assert.deepEqual(result.steps[i].score, directPrefix);
    assert.equal(result.steps[i].score.contextCapacity, expectedCapacity);
  }

  const finalExpected =
    expansions.length === 0
      ? directBaseline
      : result.steps[expansions.length - 1].score;
  assert.deepEqual(result.finalScore, finalExpected);
  return result;
}

function assertExactRawEqual(exact, expectedNumerator, expectedDenominator) {
  assert.ok(exact !== null);
  assert.equal(
    exact.numerator * expectedDenominator,
    expectedNumerator * exact.denominator,
  );
}

function assertSplitGrowthAtBoundary({
  input,
  eligibleIndexes,
  removableIndex,
  survivorIndexes,
  expectedLostLevel,
  expectedBoundary,
  expectedMargin,
  expectedRemainingDisplay,
  expectedAtMarginExact,
  expectedAtNextExact,
  expectedAtMarginDisplay,
  expectedAtNextDisplay,
}) {
  const [firstSurvivor, secondSurvivor] = survivorIndexes;
  assert.notEqual(firstSurvivor, secondSurvivor);
  assert.equal(input.items[firstSurvivor].kind, "skill");
  assert.equal(input.items[secondSurvivor].kind, "skill");

  // Verify the removable item is strictly the unique largest eligible item.
  const eligibleSizes = eligibleIndexes.map((idx) => ({
    idx,
    tokens: input.items[idx].tokens,
  }));
  const maxTokens = Math.max(...eligibleSizes.map((entry) => entry.tokens));
  const largest = eligibleSizes.filter((entry) => entry.tokens === maxTokens);
  assert.equal(largest.length, 1);
  assert.equal(largest[0].idx, removableIndex);

  const baseline = calculateLoadScore(input);
  assert.equal(baseline.level, expectedLostLevel);

  const minRelease = calculateMinimumReleaseCount(
    input,
    expectedBoundary,
    eligibleIndexes,
  );
  assert.equal(minRelease.status, "possible");
  assert.equal(minRelease.count, 1);

  const remainingInput = {
    ...input,
    items: input.items.map((item, idx) =>
      idx === removableIndex ? { ...item, loaded: false } : { ...item },
    ),
  };
  const remainingScore = calculateLoadScore(remainingInput);
  assert.equal(remainingScore.display, expectedRemainingDisplay);
  assert.ok(levelRank[remainingScore.level] < levelRank[expectedLostLevel]);

  const margin = calculateScoreReleaseGrowthMargin(
    input,
    eligibleIndexes,
    remainingInput,
    firstSurvivor,
  );
  assert.equal(margin.status, "bounded");
  assert.equal(margin.lostLevel, expectedLostLevel);
  assert.equal(margin.boundary, expectedBoundary);
  assert.equal(margin.minimumReleaseCount, 1);
  assert.equal(margin.additionalTokens, expectedMargin);
  assert.deepEqual(margin.baselineScore, baseline);
  assert.deepEqual(margin.remainingScore, remainingScore);
  assert.equal(margin.scoreAtMargin.display, expectedAtMarginDisplay);
  assert.equal(margin.scoreAtNextToken.display, expectedAtNextDisplay);
  assertExactRawEqual(
    exactLoadScoreRaw(
      applyExpansions(remainingInput, [
        { itemIndex: firstSurvivor, additionalTokens: margin.additionalTokens },
      ]),
    ),
    expectedAtMarginExact[0],
    expectedAtMarginExact[1],
  );
  assertExactRawEqual(
    exactLoadScoreRaw(
      applyExpansions(remainingInput, [
        {
          itemIndex: firstSurvivor,
          additionalTokens: margin.additionalTokens + 1,
        },
      ]),
    ),
    expectedAtNextExact[0],
    expectedAtNextExact[1],
  );

  const firstShare = Math.floor(margin.additionalTokens / 2);
  const secondShare = margin.additionalTokens - firstShare;
  assert.ok(firstShare >= 1);
  assert.ok(secondShare >= 1);

  // Within the reported margin: both orders stay strictly below the boundary.
  for (const plan of [
    [
      { itemIndex: firstSurvivor, additionalTokens: firstShare },
      { itemIndex: secondSurvivor, additionalTokens: secondShare },
    ],
    [
      { itemIndex: secondSurvivor, additionalTokens: secondShare },
      { itemIndex: firstSurvivor, additionalTokens: firstShare },
    ],
  ]) {
    const joint = assertJointMatchesDirect(
      remainingInput,
      plan,
      baseline.contextCapacity,
    );
    assert.equal(joint.firstCrossing, null);
    assert.deepEqual(joint.finalScore, margin.scoreAtMargin);
    assert.ok(Number(joint.finalScore.display) < expectedBoundary);
    assert.ok(levelRank[joint.finalScore.level] < levelRank[expectedLostLevel]);
  }

  // One token past the reported margin: step 1 stays safe, step 2 crosses.
  for (const plan of [
    [
      { itemIndex: firstSurvivor, additionalTokens: firstShare },
      { itemIndex: secondSurvivor, additionalTokens: secondShare + 1 },
    ],
    [
      { itemIndex: secondSurvivor, additionalTokens: secondShare },
      { itemIndex: firstSurvivor, additionalTokens: firstShare + 1 },
    ],
  ]) {
    const joint = assertJointMatchesDirect(
      remainingInput,
      plan,
      baseline.contextCapacity,
    );
    assert.ok(Number(joint.steps[0].score.display) < expectedBoundary);
    assert.ok(
      levelRank[joint.steps[0].score.level] < levelRank[expectedLostLevel],
    );
    assert.deepEqual(joint.finalScore, margin.scoreAtNextToken);
    assert.ok(Number(joint.finalScore.display) >= expectedBoundary);
    assert.equal(joint.finalScore.level, expectedLostLevel);
    assert.deepEqual(joint.firstCrossing, {
      step: 2,
      itemIndex: plan[1].itemIndex,
      from: remainingScore.level,
      to: expectedLostLevel,
      score: joint.steps[1].score,
    });
  }
}

test("keeps all five documented examples intact with no expansion", () => {
  const examples = [
    [
      { items: loadedTools(20, 900), totalContext: 1_000_000 },
      14.5,
      "14.5",
      "good",
    ],
    [
      { items: loadedTools(20, 300), totalContext: 200_000 },
      17.5,
      "17.5",
      "good",
    ],
    [
      { items: loadedTools(20, 900), totalContext: 200_000 },
      32.5,
      "32.5",
      "warning",
    ],
    [
      { items: loadedTools(20, 300), freeContext: 32_000 },
      56.875,
      "56.9",
      "slow-down",
    ],
    [
      { items: loadedTools(20, 900), freeContext: 60_000 },
      85,
      "85",
      "strong-warning",
    ],
  ];

  for (const [input, rawScore, display, level] of examples) {
    const direct = calculateLoadScore(input);
    assert.equal(direct.rawScore, rawScore);
    assert.equal(direct.display, display);
    assert.equal(direct.level, level);

    const joint = assertJointMatchesDirect(input, [], direct.contextCapacity);
    assert.equal(joint.firstCrossing, null);
  }
});

test("connects release margin and joint skill growth at the 25 warning half-up tie", () => {
  // Remaining: 2 skills (9550 + 9550 = 19100), totalContext 200_000, multiplier 5.
  // Raw = (2 + 5 * 19100 / 200_000 * 100) / 2 = 24.875 ("24.9", good).
  // At +59 tokens: raw = 24.94875 ("24.9", good).
  // At +60 tokens: raw = 24.95 exactly ("25", warning half-up tie).
  const input = {
    items: [
      { kind: "skill", tokens: 10_000, loaded: true },
      { kind: "skill", tokens: 9_550, loaded: true },
      { kind: "skill", tokens: 9_550, loaded: true },
    ],
    totalContext: 200_000,
  };

  assertSplitGrowthAtBoundary({
    input,
    eligibleIndexes: [0, 1, 2],
    removableIndex: 0,
    survivorIndexes: [1, 2],
    expectedLostLevel: "warning",
    expectedBoundary: 25,
    expectedMargin: 59,
    expectedRemainingDisplay: "24.9",
    expectedAtMarginExact: [19959n, 800n],
    expectedAtNextExact: [19960n, 800n],
    expectedAtMarginDisplay: "24.9",
    expectedAtNextDisplay: "25",
  });
});

test("connects release margin and joint skill growth at the 50 slow-down half-up tie", () => {
  // Remaining: 3 skills (13000 + 13000 + 12700 = 38700), totalContext 200_000, multiplier 5.
  // Raw = (3 + 5 * 38700 / 200_000 * 100) / 2 = 49.875 ("49.9", warning).
  // At +59 tokens: raw = 49.94875 ("49.9", warning).
  // At +60 tokens: raw = 49.95 exactly ("50", slow-down half-up tie).
  const input = {
    items: [
      { kind: "skill", tokens: 15_000, loaded: true },
      { kind: "skill", tokens: 13_000, loaded: true },
      { kind: "skill", tokens: 13_000, loaded: true },
      { kind: "skill", tokens: 12_700, loaded: true },
    ],
    totalContext: 200_000,
  };

  assertSplitGrowthAtBoundary({
    input,
    eligibleIndexes: [0, 1, 2, 3],
    removableIndex: 0,
    survivorIndexes: [1, 2],
    expectedLostLevel: "slow-down",
    expectedBoundary: 50,
    expectedMargin: 59,
    expectedRemainingDisplay: "49.9",
    expectedAtMarginExact: [39959n, 800n],
    expectedAtNextExact: [39960n, 800n],
    expectedAtMarginDisplay: "49.9",
    expectedAtNextDisplay: "50",
  });
});

test("connects release margin and joint skill growth at the 75 strong-warning half-up tie using freeContext", () => {
  // freeContext 180_000 + resident skill (20_000) = fixed measured capacity 200_000.
  // Remaining: 4 skills (15000 + 15000 + 8300 + resident 20000 = 58300).
  // Raw = (4 + 5 * 58300 / 200_000 * 100) / 2 = 74.875 ("74.9", slow-down).
  // At +59 tokens: raw = 74.94875 ("74.9", slow-down).
  // At +60 tokens: raw = 74.95 exactly ("75", strong-warning half-up tie).
  const input = {
    items: [
      { kind: "skill", tokens: 20_000, loaded: true },
      { kind: "skill", tokens: 15_000, loaded: true },
      { kind: "skill", tokens: 15_000, loaded: true },
      { kind: "skill", tokens: 8_300, loaded: true },
      { kind: "skill", tokens: 20_000, loaded: true, resident: true },
    ],
    freeContext: 180_000,
  };

  assertSplitGrowthAtBoundary({
    input,
    eligibleIndexes: [0, 1, 2, 3],
    removableIndex: 0,
    survivorIndexes: [1, 2],
    expectedLostLevel: "strong-warning",
    expectedBoundary: 75,
    expectedMargin: 59,
    expectedRemainingDisplay: "74.9",
    expectedAtMarginExact: [59959n, 800n],
    expectedAtNextExact: [59960n, 800n],
    expectedAtMarginDisplay: "74.9",
    expectedAtNextDisplay: "75",
  });
});

test("reports no-token-sensitivity with zero multiplier and keeps joint growth below boundary", () => {
  const items = [
    { kind: "skill", tokens: 1_000, loaded: true },
    ...Array.from({ length: 49 }, () => ({
      kind: "skill",
      tokens: 100,
      loaded: true,
    })),
  ];
  const input = { items, totalContext: 200_000, multiplier: 0 };
  const eligibleIndexes = items.map((_, idx) => idx);

  const baseline = calculateLoadScore(input);
  assert.equal(baseline.display, "25");
  assert.equal(baseline.level, "warning");

  const minRelease = calculateMinimumReleaseCount(input, 25, eligibleIndexes);
  assert.equal(minRelease.status, "possible");
  assert.equal(minRelease.count, 1);

  const remainingInput = {
    ...input,
    items: input.items.map((item, idx) =>
      idx === 0 ? { ...item, loaded: false } : { ...item },
    ),
  };
  const margin = calculateScoreReleaseGrowthMargin(
    input,
    eligibleIndexes,
    remainingInput,
    1,
  );
  assert.equal(margin.status, "no-token-sensitivity");
  assert.equal(margin.lostLevel, "warning");
  assert.equal(margin.boundary, 25);
  assert.equal(margin.minimumReleaseCount, 1);
  assert.equal(margin.additionalTokens, null);

  for (const plan of [
    [
      { itemIndex: 1, additionalTokens: 50_000 },
      { itemIndex: 2, additionalTokens: 75_000 },
    ],
    [
      { itemIndex: 2, additionalTokens: 75_000 },
      { itemIndex: 1, additionalTokens: 50_000 },
    ],
  ]) {
    const joint = assertJointMatchesDirect(remainingInput, plan, 200_000);
    assert.equal(joint.firstCrossing, null);
    assert.equal(joint.finalScore.display, "24.5");
    assert.equal(joint.finalScore.level, "good");
    assert.equal(joint.finalScore.tokensUsed, 4_900 + 125_000);
  }
});

test("reports unknown-window when capacity is omitted or zero and tracks tokens without crossing", () => {
  const cases = [
    {
      items: [
        { kind: "skill", tokens: 10_000, loaded: true },
        { kind: "skill", tokens: 5_000, loaded: true },
        { kind: "skill", tokens: 5_000, loaded: true },
      ],
    },
    {
      items: [
        { kind: "skill", tokens: 10_000, loaded: true },
        { kind: "skill", tokens: 5_000, loaded: true },
        { kind: "skill", tokens: 5_000, loaded: true },
      ],
      totalContext: 0,
    },
  ];

  for (const input of cases) {
    const expectedCapacity = input.totalContext ?? null;
    const margin = calculateScoreReleaseGrowthMargin(
      input,
      [0, 1, 2],
      input,
      1,
    );
    assert.equal(margin.status, "unknown-window");
    assert.equal(margin.lostLevel, null);
    assert.equal(margin.boundary, null);
    assert.equal(margin.minimumReleaseCount, null);
    assert.equal(margin.additionalTokens, null);

    for (const plan of [
      [
        { itemIndex: 1, additionalTokens: 1_200 },
        { itemIndex: 2, additionalTokens: 800 },
      ],
      [
        { itemIndex: 2, additionalTokens: 800 },
        { itemIndex: 1, additionalTokens: 1_200 },
      ],
    ]) {
      const joint = assertJointMatchesDirect(input, plan, expectedCapacity);
      assert.equal(joint.firstCrossing, null);
      assert.equal(joint.finalScore.display, "unknown");
      assert.equal(joint.finalScore.level, null);
      assert.equal(joint.finalScore.tokensUsed, 22_000);
    }
  }
});
