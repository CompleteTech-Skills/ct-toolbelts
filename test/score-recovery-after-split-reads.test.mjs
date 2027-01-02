import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateMinimumReleaseCount } from "../packages/core/src/score-minimum-release-count.ts";
import { calculateScoreReleaseGrowthMargin } from "../packages/core/src/score-release-growth-margin.ts";
import { calculateStagedSkillGrowth } from "../packages/core/src/score-staged-skill-growth.ts";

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

function toKeyedItems(items) {
  return items.map((item, index) => ({
    key: `${item.kind}-${index}`,
    item: { ...item },
  }));
}

function isPresent(item) {
  return (
    item.inContext !== false &&
    (item.loaded || item.resident || item.inContext === true) &&
    !(item.kind === "tool" && item.definitionInContext === false)
  );
}

function pinInitialResidency(items) {
  return items.map((item) => ({
    ...item,
    ...(item.resident && item.residentTokens === undefined
      ? { residentTokens: isPresent(item) ? item.tokens : 0 }
      : {}),
  }));
}

/**
 * Splits a bounded growth allowance across two surviving skills, alternates
 * their cumulative reads, repeats an unchanged read, hits the exact allowance,
 * and reads one token beyond it. Compares every prefix against direct scoring.
 */
function assertSplitReadRecovery({
  initial,
  remainingItems,
  firstIndex,
  secondIndex,
  margin,
  expectedAllowance,
  expectedLostLevel,
  expectedBoundary,
  expectedReleaseCount,
  expectedScoreAtMarginDisplay,
  expectedScoreAtNextDisplay,
  expectedCapacity,
  exactNextRawScore,
}) {
  assert.equal(margin.status, "bounded");
  assert.equal(margin.lostLevel, expectedLostLevel);
  assert.equal(margin.boundary, expectedBoundary);
  assert.equal(margin.minimumReleaseCount, expectedReleaseCount);
  assert.equal(margin.additionalTokens, expectedAllowance);

  const keyedItems = toKeyedItems(remainingItems);
  const firstKey = keyedItems[firstIndex].key;
  const secondKey = keyedItems[secondIndex].key;
  const firstBase = remainingItems[firstIndex].tokens;
  const secondBase = remainingItems[secondIndex].tokens;

  const firstShare = Math.floor(expectedAllowance / 2);
  const secondShare = expectedAllowance - firstShare;
  const firstMid = Math.floor(firstShare / 2);
  const secondMid = Math.floor(secondShare / 2);

  // Alternate cumulative reads, include a repeated unchanged read, land on the
  // exact allowance, repeat that read, and then exceed it by one token.
  const reads = [
    { key: firstKey, tokens: firstBase + firstMid },
    { key: secondKey, tokens: secondBase + secondMid },
    { key: firstKey, tokens: firstBase + firstMid }, // repeated unchanged read
    { key: firstKey, tokens: firstBase + firstShare },
    { key: secondKey, tokens: secondBase + secondShare },
    { key: secondKey, tokens: secondBase + secondShare }, // repeat at allowance
    { key: firstKey, tokens: firstBase + firstShare + 1 }, // first token beyond
  ];

  const staged = calculateStagedSkillGrowth({
    initial,
    items: keyedItems,
    reads,
  });

  const directInitial = calculateLoadScore({
    ...initial,
    items: remainingItems,
  });
  assert.deepEqual(staged.initial, directInitial);
  assert.deepEqual(margin.remainingScore, directInitial);
  assert.equal(staged.initial.contextCapacity, expectedCapacity);
  assert.equal(staged.steps.length, reads.length);

  // Track cumulative item state independently to compare every prefix directly.
  const runningItems = pinInitialResidency(remainingItems);
  const keyToIndex = new Map(keyedItems.map((entry, idx) => [entry.key, idx]));

  for (let i = 0; i < reads.length; i += 1) {
    const read = reads[i];
    const targetIdx = keyToIndex.get(read.key);
    runningItems[targetIdx] = {
      ...runningItems[targetIdx],
      tokens: read.tokens,
    };
    const direct = calculateLoadScore({
      ...initial,
      items: runningItems,
    });
    const step = staged.steps[i];
    assert.equal(step.step, i + 1);
    assert.equal(step.key, read.key);
    assert.equal(step.tokens, read.tokens);
    assert.deepEqual(step.score, direct);
    assert.equal(step.score.contextCapacity, expectedCapacity);

    if (i < reads.length - 1) {
      assert.ok(Number(step.score.display) < expectedBoundary);
      assert.ok(levelRank[step.score.level] < levelRank[expectedLostLevel]);
      assert.deepEqual(step.crossings, { upward: [], downward: [] });
    }
  }

  // Exact allowance step matches calculateScoreReleaseGrowthMargin.scoreAtMargin.
  const atMarginStep = staged.steps[reads.length - 3];
  const repeatedMarginStep = staged.steps[reads.length - 2];
  assert.deepEqual(atMarginStep.score, margin.scoreAtMargin);
  assert.deepEqual(repeatedMarginStep.score, margin.scoreAtMargin);
  if (expectedScoreAtMarginDisplay !== undefined) {
    assert.equal(atMarginStep.score.display, expectedScoreAtMarginDisplay);
  }

  // First token beyond the allowance matches scoreAtNextToken and crosses up.
  const beyondStep = staged.steps[reads.length - 1];
  assert.deepEqual(beyondStep.score, margin.scoreAtNextToken);
  if (expectedScoreAtNextDisplay !== undefined) {
    assert.equal(beyondStep.score.display, expectedScoreAtNextDisplay);
  }
  if (exactNextRawScore !== undefined) {
    assert.ok(Math.abs(beyondStep.score.rawScore - exactNextRawScore) < 1e-12);
  }
  assert.ok(Number(beyondStep.score.display) >= expectedBoundary);
  assert.ok(levelRank[beyondStep.score.level] >= levelRank[expectedLostLevel]);
  assert.deepEqual(beyondStep.crossings, {
    upward: [expectedLostLevel],
    downward: [],
  });
}

test("anchors all five decisions.md examples and checks split-read recovery across two surviving skills", () => {
  // Example 1: 20 tools of 900 tokens, 1M total -> 14.5 (good)
  const ex1 = { items: loadedTools(20, 900), totalContext: 1_000_000 };
  const ex1Score = calculateLoadScore(ex1);
  assert.equal(ex1Score.display, "14.5");
  assert.equal(ex1Score.rawScore, 14.5);
  assert.equal(ex1Score.level, "good");
  const ex1Margin = calculateScoreReleaseGrowthMargin(ex1, [0], ex1, 0);
  assert.equal(ex1Margin.status, "no-reduction");
  assert.equal(ex1Margin.reason, "already-good");
  assert.equal(ex1Margin.additionalTokens, null);

  // Example 2: 20 tools of 300 tokens, 200K total -> 17.5 (good)
  const ex2 = { items: loadedTools(20, 300), totalContext: 200_000 };
  const ex2Score = calculateLoadScore(ex2);
  assert.equal(ex2Score.display, "17.5");
  assert.equal(ex2Score.rawScore, 17.5);
  assert.equal(ex2Score.level, "good");
  const ex2Margin = calculateScoreReleaseGrowthMargin(ex2, [0], ex2, 0);
  assert.equal(ex2Margin.status, "no-reduction");
  assert.equal(ex2Margin.reason, "already-good");
  assert.equal(ex2Margin.additionalTokens, null);

  // Example 3: 20 tools of 900 tokens, 200K total -> 32.5 (warning)
  // Releasing minimum 5 items leaves 15 items (13,500 tokens, raw 24.375 / 24.4).
  // Half-up tie at 24.95: (15 + 5 * (13500 + k) / 200000 * 100) / 2 = 24.95 -> k = 459.
  const ex3 = { items: loadedTools(20, 900), totalContext: 200_000 };
  assert.equal(calculateLoadScore(ex3).display, "32.5");
  const ex3Indexes = ex3.items.map((_, i) => i);
  const ex3Release = calculateMinimumReleaseCount(ex3, 25, ex3Indexes);
  assert.equal(ex3Release.status, "possible");
  assert.equal(ex3Release.count, 5);
  const ex3RemainingItems = ex3.items.map((item, i) => {
    if (i < ex3Release.count) return { ...item, loaded: false };
    if (i === ex3Release.count || i === ex3Release.count + 1) {
      return { kind: "skill", tokens: item.tokens, loaded: true };
    }
    return { ...item };
  });
  const ex3Remaining = {
    totalContext: ex3.totalContext,
    items: ex3RemainingItems,
  };
  const ex3Margin = calculateScoreReleaseGrowthMargin(
    ex3,
    ex3Indexes,
    ex3Remaining,
    ex3Release.count,
  );
  assertSplitReadRecovery({
    initial: { totalContext: ex3.totalContext },
    remainingItems: ex3RemainingItems,
    firstIndex: ex3Release.count,
    secondIndex: ex3Release.count + 1,
    margin: ex3Margin,
    expectedAllowance: 459,
    expectedLostLevel: "warning",
    expectedBoundary: 25,
    expectedReleaseCount: 5,
    expectedScoreAtMarginDisplay: "24.9",
    expectedScoreAtNextDisplay: "25",
    expectedCapacity: 200_000,
    exactNextRawScore: 24.95,
  });

  // Example 4: 20 tools of 300 tokens, 32K free -> 56.9 (raw 56.875, slow-down)
  // Releasing minimum 3 items leaves 17 items (5,100 tokens, raw 48.34375 / 48.3).
  // Crossing 49.95: (17 + 5 * (5100 + k) / 32000 * 100) / 2 = 49.95 -> k = 205.
  const ex4 = { items: loadedTools(20, 300), freeContext: 32_000 };
  const ex4Score = calculateLoadScore(ex4);
  assert.equal(ex4Score.rawScore, 56.875);
  assert.equal(ex4Score.display, "56.9");
  assert.equal(ex4Score.level, "slow-down");
  const ex4Indexes = ex4.items.map((_, i) => i);
  const ex4Release = calculateMinimumReleaseCount(ex4, 50, ex4Indexes);
  assert.equal(ex4Release.status, "possible");
  assert.equal(ex4Release.count, 3);
  const ex4RemainingItems = ex4.items.map((item, i) => {
    if (i < ex4Release.count) return { ...item, loaded: false };
    if (i === ex4Release.count || i === ex4Release.count + 1) {
      return { kind: "skill", tokens: item.tokens, loaded: true };
    }
    return { ...item };
  });
  const ex4Remaining = {
    freeContext: ex4.freeContext,
    items: ex4RemainingItems,
  };
  const ex4Margin = calculateScoreReleaseGrowthMargin(
    ex4,
    ex4Indexes,
    ex4Remaining,
    ex4Release.count,
  );
  assertSplitReadRecovery({
    initial: { freeContext: ex4.freeContext },
    remainingItems: ex4RemainingItems,
    firstIndex: ex4Release.count,
    secondIndex: ex4Release.count + 1,
    margin: ex4Margin,
    expectedAllowance: 205,
    expectedLostLevel: "slow-down",
    expectedBoundary: 50,
    expectedReleaseCount: 3,
    expectedScoreAtMarginDisplay: "49.9",
    expectedScoreAtNextDisplay: "50",
    expectedCapacity: 32_000,
  });

  // Example 5: 20 tools of 900 tokens, 60K free -> 85 (strong-warning)
  // Releasing minimum 3 items leaves 17 items (15,300 tokens, raw 72.25 / 72.3).
  // Half-up tie at 74.95: (17 + 5 * (15300 + k) / 60000 * 100) / 2 = 74.95 -> k = 647.
  const ex5 = { items: loadedTools(20, 900), freeContext: 60_000 };
  const ex5Score = calculateLoadScore(ex5);
  assert.equal(ex5Score.rawScore, 85);
  assert.equal(ex5Score.display, "85");
  assert.equal(ex5Score.level, "strong-warning");
  const ex5Indexes = ex5.items.map((_, i) => i);
  const ex5Release = calculateMinimumReleaseCount(ex5, 75, ex5Indexes);
  assert.equal(ex5Release.status, "possible");
  assert.equal(ex5Release.count, 3);
  const ex5RemainingItems = ex5.items.map((item, i) => {
    if (i < ex5Release.count) return { ...item, loaded: false };
    if (i === ex5Release.count || i === ex5Release.count + 1) {
      return { kind: "skill", tokens: item.tokens, loaded: true };
    }
    return { ...item };
  });
  const ex5Remaining = {
    freeContext: ex5.freeContext,
    items: ex5RemainingItems,
  };
  const ex5Margin = calculateScoreReleaseGrowthMargin(
    ex5,
    ex5Indexes,
    ex5Remaining,
    ex5Release.count,
  );
  assertSplitReadRecovery({
    initial: { freeContext: ex5.freeContext },
    remainingItems: ex5RemainingItems,
    firstIndex: ex5Release.count,
    secondIndex: ex5Release.count + 1,
    margin: ex5Margin,
    expectedAllowance: 647,
    expectedLostLevel: "strong-warning",
    expectedBoundary: 75,
    expectedReleaseCount: 3,
    expectedScoreAtMarginDisplay: "74.9",
    expectedScoreAtNextDisplay: "75",
    expectedCapacity: 60_000,
    exactNextRawScore: 74.95,
  });
});

test("handles exact half-up 49.95 tie when splitting allowance across two surviving skills", () => {
  // Total 100K, multiplier 5: score = (count + tokens / 200) / 2.
  // Baseline: 4 items, 20,000 tokens -> (4 + 100) / 2 = 52 (slow-down).
  // Release 1 tool (3,000 tokens) -> 3 items, 17,000 tokens -> (3 + 85) / 2 = 44 (warning).
  // Half-up tie at 49.95: (3 + (17000 + k) / 200) / 2 = 49.95
  // => 3 + (17000 + k) / 200 = 99.9 => 17000 + k = 19380 => k_cross = 2380, k = 2379.
  const baseline = {
    totalContext: 100_000,
    items: [
      { kind: "skill", tokens: 6_000, loaded: true },
      { kind: "skill", tokens: 5_000, loaded: true },
      { kind: "tool", tokens: 6_000, loaded: true },
      { kind: "tool", tokens: 3_000, loaded: true },
    ],
  };
  assert.equal(calculateLoadScore(baseline).display, "52");
  assert.equal(calculateLoadScore(baseline).level, "slow-down");

  const remainingItems = [
    { kind: "skill", tokens: 6_000, loaded: true },
    { kind: "skill", tokens: 5_000, loaded: true },
    { kind: "tool", tokens: 6_000, loaded: true },
    { kind: "tool", tokens: 3_000, loaded: false },
  ];
  const margin = calculateScoreReleaseGrowthMargin(
    baseline,
    [0, 1, 2, 3],
    { totalContext: 100_000, items: remainingItems },
    0,
  );
  assertSplitReadRecovery({
    initial: { totalContext: 100_000 },
    remainingItems,
    firstIndex: 0,
    secondIndex: 1,
    margin,
    expectedAllowance: 2_379,
    expectedLostLevel: "slow-down",
    expectedBoundary: 50,
    expectedReleaseCount: 1,
    expectedScoreAtMarginDisplay: "49.9",
    expectedScoreAtNextDisplay: "50",
    expectedCapacity: 100_000,
    exactNextRawScore: 49.95,
  });
});

test("supports alternate multipliers including fractional, higher, and zero multipliers", () => {
  // Higher multiplier (10): total 100K -> score = (count + tokens / 100) / 2.
  // Baseline: 3 items, 6,000 tokens -> (3 + 60) / 2 = 31.5 (warning).
  // Release tool (2,000 tokens) -> 2 items, 4,000 tokens -> (2 + 40) / 2 = 21 (good).
  // Half-up tie at 24.95: (2 + (4000 + k) / 100) / 2 = 24.95
  // => 2 + (4000 + k) / 100 = 49.9 => 4000 + k = 4790 => k_cross = 790, k = 789.
  const highBaseline = {
    totalContext: 100_000,
    multiplier: 10,
    items: [
      { kind: "skill", tokens: 2_000, loaded: true },
      { kind: "skill", tokens: 2_000, loaded: true },
      { kind: "tool", tokens: 2_000, loaded: true },
    ],
  };
  assert.equal(calculateLoadScore(highBaseline).display, "31.5");
  const highRemainingItems = [
    { kind: "skill", tokens: 2_000, loaded: true },
    { kind: "skill", tokens: 2_000, loaded: true },
    { kind: "tool", tokens: 2_000, loaded: false },
  ];
  const highMargin = calculateScoreReleaseGrowthMargin(
    highBaseline,
    [0, 1, 2],
    { totalContext: 100_000, multiplier: 10, items: highRemainingItems },
    0,
  );
  assertSplitReadRecovery({
    initial: { totalContext: 100_000, multiplier: 10 },
    remainingItems: highRemainingItems,
    firstIndex: 0,
    secondIndex: 1,
    margin: highMargin,
    expectedAllowance: 789,
    expectedLostLevel: "warning",
    expectedBoundary: 25,
    expectedReleaseCount: 1,
    expectedScoreAtMarginDisplay: "24.9",
    expectedScoreAtNextDisplay: "25",
    expectedCapacity: 100_000,
    exactNextRawScore: 24.95,
  });

  // Fractional multiplier (2.5): total 100K -> score = (count + tokens / 400) / 2.
  // Baseline: 3 items, 24,000 tokens -> (3 + 60) / 2 = 31.5 (warning).
  // Release tool (8,000 tokens) -> 2 items, 16,000 tokens -> (2 + 40) / 2 = 21 (good).
  // Half-up tie at 24.95: (2 + (16000 + k) / 400) / 2 = 24.95
  // => 2 + (16000 + k) / 400 = 49.9 => 16000 + k = 19160 => k_cross = 3160, k = 3159.
  const fracBaseline = {
    totalContext: 100_000,
    multiplier: 2.5,
    items: [
      { kind: "skill", tokens: 8_000, loaded: true },
      { kind: "skill", tokens: 8_000, loaded: true },
      { kind: "tool", tokens: 8_000, loaded: true },
    ],
  };
  assert.equal(calculateLoadScore(fracBaseline).display, "31.5");
  const fracRemainingItems = [
    { kind: "skill", tokens: 8_000, loaded: true },
    { kind: "skill", tokens: 8_000, loaded: true },
    { kind: "tool", tokens: 8_000, loaded: false },
  ];
  const fracMargin = calculateScoreReleaseGrowthMargin(
    fracBaseline,
    [0, 1, 2],
    { totalContext: 100_000, multiplier: 2.5, items: fracRemainingItems },
    0,
  );
  assertSplitReadRecovery({
    initial: { totalContext: 100_000, multiplier: 2.5 },
    remainingItems: fracRemainingItems,
    firstIndex: 0,
    secondIndex: 1,
    margin: fracMargin,
    expectedAllowance: 3_159,
    expectedLostLevel: "warning",
    expectedBoundary: 25,
    expectedReleaseCount: 1,
    expectedScoreAtMarginDisplay: "24.9",
    expectedScoreAtNextDisplay: "25",
    expectedCapacity: 100_000,
    exactNextRawScore: 24.95,
  });

  // Zero multiplier: reduction possible via item count, no token sensitivity.
  const zeroBaseline = {
    totalContext: 10_000,
    multiplier: 0,
    items: loadedTools(50, 100),
  };
  const zeroRemainingItems = zeroBaseline.items.map((item, i) => {
    if (i === 0) return { ...item, loaded: false };
    if (i === 1 || i === 2)
      return { kind: "skill", tokens: item.tokens, loaded: true };
    return { ...item };
  });
  const zeroMargin = calculateScoreReleaseGrowthMargin(
    zeroBaseline,
    zeroBaseline.items.map((_, i) => i),
    { totalContext: 10_000, multiplier: 0, items: zeroRemainingItems },
    1,
  );
  assert.equal(zeroMargin.status, "no-token-sensitivity");
  assert.equal(zeroMargin.lostLevel, "warning");
  assert.equal(zeroMargin.boundary, 25);
  assert.equal(zeroMargin.minimumReleaseCount, 1);
  assert.equal(zeroMargin.additionalTokens, null);

  const zeroKeyed = toKeyedItems(zeroRemainingItems);
  const zeroStaged = calculateStagedSkillGrowth({
    initial: { totalContext: 10_000, multiplier: 0 },
    items: zeroKeyed,
    reads: [
      { key: zeroKeyed[1].key, tokens: 5_000 },
      { key: zeroKeyed[2].key, tokens: 5_000 },
      { key: zeroKeyed[2].key, tokens: 5_000 },
    ],
  });
  assert.equal(zeroStaged.initial.display, "24.5");
  for (const step of zeroStaged.steps) {
    assert.equal(step.score.display, "24.5");
    assert.equal(step.score.level, "good");
    assert.deepEqual(step.crossings, { upward: [], downward: [] });
  }
});

test("handles unknown capacity across margin and split staged reads", () => {
  for (const initial of [{}, { freeContext: 0 }]) {
    const items = [
      { kind: "skill", tokens: 200, loaded: true },
      { kind: "skill", tokens: 300, loaded: true },
      { kind: "tool", tokens: 400, loaded: true },
    ];
    const margin = calculateScoreReleaseGrowthMargin(
      { ...initial, items },
      [0, 1, 2],
      { ...initial, items },
      0,
    );
    assert.equal(margin.status, "unknown-window");
    assert.equal(margin.lostLevel, null);
    assert.equal(margin.boundary, null);
    assert.equal(margin.minimumReleaseCount, null);
    assert.equal(margin.additionalTokens, null);

    const keyed = toKeyedItems(items);
    const staged = calculateStagedSkillGrowth({
      initial,
      items: keyed,
      reads: [
        { key: keyed[0].key, tokens: 500 },
        { key: keyed[1].key, tokens: 600 },
        { key: keyed[0].key, tokens: 500 },
      ],
    });
    assert.deepEqual(staged.initial, calculateLoadScore({ ...initial, items }));
    assert.equal(staged.initial.display, "unknown");
    assert.equal(staged.initial.level, null);

    const running = items.map((item) => ({ ...item }));
    const keyToIndex = new Map(keyed.map((entry, idx) => [entry.key, idx]));
    for (let i = 0; i < staged.steps.length; i += 1) {
      const step = staged.steps[i];
      running[keyToIndex.get(step.key)] = {
        ...running[keyToIndex.get(step.key)],
        tokens: step.tokens,
      };
      assert.deepEqual(
        step.score,
        calculateLoadScore({ ...initial, items: running }),
      );
      assert.equal(step.score.display, "unknown");
      assert.equal(step.score.level, null);
      assert.deepEqual(step.crossings, { upward: [], downward: [] });
    }
  }
});

test("keeps fixed free space plus measured residents unchanged during split reads", () => {
  // freeContext 9,400 + resident skill-0 (200) + resident skill-1 (200)
  // + retained unloaded resident skill-2 (200) + hidden resident tool-3 (0)
  // => fixed capacity 10,000.
  const initial = Object.freeze({ freeContext: 9_400 });
  const baselineItems = [
    // Two surviving skills; skill-0 is resident without explicit residentTokens.
    { kind: "skill", tokens: 200, loaded: true, resident: true },
    {
      kind: "skill",
      tokens: 200,
      loaded: true,
      resident: true,
      residentTokens: 200,
    },
    // Retained unloaded item (still counted, cannot be released).
    {
      kind: "skill",
      tokens: 200,
      loaded: false,
      inContext: true,
      resident: true,
      residentTokens: 200,
    },
    // Hidden code-mode tool definition (not counted, residentTokens: 0).
    {
      kind: "tool",
      tokens: 5_000,
      loaded: true,
      definitionInContext: false,
      resident: true,
      residentTokens: 0,
    },
    // Eligible loaded tool to release.
    { kind: "tool", tokens: 400, loaded: true },
  ];

  // Baseline: 4 counted items (0, 1, 2, 4), 1000 tokens -> (4 + 50) / 2 = 27 (warning).
  const baseline = { ...initial, items: baselineItems };
  const baselineScore = calculateLoadScore(baseline);
  assert.equal(baselineScore.contextCapacity, 10_000);
  assert.equal(baselineScore.display, "27");
  assert.equal(baselineScore.level, "warning");

  // Releasing index 4 leaves 3 counted items (0, 1, 2), 600 tokens -> (3 + 30) / 2 = 16.5 (good).
  // Half-up tie at 24.95: (3 + (600 + k) / 20) / 2 = 24.95
  // => 3 + (600 + k) / 20 = 49.9 => 600 + k = 938 => k_cross = 338, k = 337.
  const remainingItems = baselineItems.map((item, i) =>
    i === 4 ? { ...item, loaded: false } : { ...item },
  );
  const margin = calculateScoreReleaseGrowthMargin(
    baseline,
    [2, 3, 4],
    { ...initial, items: remainingItems },
    0,
  );
  assertSplitReadRecovery({
    initial,
    remainingItems,
    firstIndex: 0,
    secondIndex: 1,
    margin,
    expectedAllowance: 337,
    expectedLostLevel: "warning",
    expectedBoundary: 25,
    expectedReleaseCount: 1,
    expectedScoreAtMarginDisplay: "24.9",
    expectedScoreAtNextDisplay: "25",
    expectedCapacity: 10_000,
    exactNextRawScore: 24.95,
  });

  // Verify original input objects were not mutated.
  assert.equal(baselineItems[0].tokens, 200);
  assert.equal(baselineItems[1].tokens, 200);
});
