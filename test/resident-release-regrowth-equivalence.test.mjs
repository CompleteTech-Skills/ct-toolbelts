import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateScoreReleaseGrowthMargin } from "../packages/core/src/score-release-growth-margin.ts";

const LEVEL_RANK = {
  good: 0,
  warning: 1,
  "slow-down": 2,
  "strong-warning": 3,
};

const makeTools = (count, tokens, extra = {}) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
    ...extra,
  }));

function sumTokens(items) {
  return items.reduce((total, item) => total + item.tokens, 0);
}

function expandItem(input, itemIndex, additionalTokens) {
  return {
    ...input,
    items: input.items.map((item, idx) => {
      if (idx !== itemIndex) return { ...item };
      return {
        ...item,
        tokens: item.tokens + additionalTokens,
        ...(item.resident && item.residentTokens === undefined
          ? { residentTokens: item.tokens }
          : {}),
      };
    }),
  };
}

function rescoreAtFixedCapacity(explicitInput, contextCapacity) {
  return calculateLoadScore({
    items: explicitInput.items.map((item) => ({ ...item })),
    totalContext: contextCapacity,
    ...(explicitInput.multiplier !== undefined
      ? { multiplier: explicitInput.multiplier }
      : {}),
  });
}

function compressUnchangedResidents(input, unchangedIndexes) {
  const unchangedSet = new Set(unchangedIndexes);
  const unchanged = [];
  const keptItems = [];
  const indexMap = new Map();

  for (let i = 0; i < input.items.length; i += 1) {
    const item = input.items[i];
    if (unchangedSet.has(i)) {
      unchanged.push(item);
    } else {
      indexMap.set(i, keptItems.length);
      keptItems.push({ ...item });
    }
  }

  return {
    input: {
      ...input,
      items: keptItems,
      residentCount: unchanged.length,
      residentTokens: sumTokens(unchanged),
    },
    translateIndex(index) {
      assert.ok(
        indexMap.has(index),
        `index ${index} must remain explicit when compressing residents`,
      );
      return indexMap.get(index);
    },
    translateIndexes(indexes) {
      return indexes.map((index) => this.translateIndex(index));
    },
  };
}

function assertBoundedMatchesFixedCapacity(
  result,
  explicitBaseline,
  explicitRemaining,
  explicitTargetIndex,
  expectedCapacity,
) {
  assert.equal(result.status, "bounded");
  const baselineDirect = rescoreAtFixedCapacity(
    explicitBaseline,
    expectedCapacity,
  );
  const remainingDirect = rescoreAtFixedCapacity(
    explicitRemaining,
    expectedCapacity,
  );
  const atMarginDirect = rescoreAtFixedCapacity(
    expandItem(explicitRemaining, explicitTargetIndex, result.additionalTokens),
    expectedCapacity,
  );
  const atNextDirect = rescoreAtFixedCapacity(
    expandItem(
      explicitRemaining,
      explicitTargetIndex,
      result.additionalTokens + 1,
    ),
    expectedCapacity,
  );

  assert.deepEqual(result.baselineScore, baselineDirect);
  assert.deepEqual(result.remainingScore, remainingDirect);
  assert.deepEqual(result.scoreAtMargin, atMarginDirect);
  assert.deepEqual(result.scoreAtNextToken, atNextDirect);
  assert.equal(result.baselineScore.contextCapacity, expectedCapacity);
  assert.equal(result.remainingScore.contextCapacity, expectedCapacity);
  assert.equal(result.scoreAtMargin.contextCapacity, expectedCapacity);
  assert.equal(result.scoreAtNextToken.contextCapacity, expectedCapacity);
  assert.ok(Number(result.scoreAtMargin.display) < result.boundary);
  assert.ok(Number(result.scoreAtNextToken.display) >= result.boundary);
  assert.ok(
    LEVEL_RANK[result.scoreAtMargin.level] < LEVEL_RANK[result.lostLevel],
  );
  assert.ok(
    LEVEL_RANK[result.scoreAtNextToken.level] >= LEVEL_RANK[result.lostLevel],
  );
}

test("issue #262 twenty-tool load preserves release regrowth when ten residents are compressed", () => {
  // 20 tools of 300 tokens: 10 resident (3,000 tokens) + 10 removable (3,000 tokens)
  // freeContext = 29,000 => fixed capacity = 32,000, baseline = 56.9 (slow-down).
  const residentItems = makeTools(10, 300, { resident: true });
  const removableItems = makeTools(10, 300);
  const explicitBaseline = {
    items: [...residentItems, ...removableItems],
    freeContext: 29_000,
  };
  const eligibleIndexes = removableItems.map(
    (_, i) => residentItems.length + i,
  );
  const unchangedIndexes = residentItems.map((_, i) => i);

  // Releasing 3 tools drops 20 items / 6,000 tokens -> 17 items / 5,100 tokens
  // raw = (17 + 5 * 5100 / 32000 * 100) / 2 = 48.34375 ("48.3", warning).
  // Half-up crossing at 49.95: 17 + (5100 + k) / 64 = 99.9 => k_cross = 206, k = 205.
  const releaseCount = 3;
  const explicitRemaining = {
    ...explicitBaseline,
    items: explicitBaseline.items.map((item, i) =>
      i >= residentItems.length && i < residentItems.length + releaseCount
        ? { ...item, loaded: false }
        : { ...item },
    ),
  };
  const explicitTargetIndex = residentItems.length + releaseCount;

  const compressedBaseline = compressUnchangedResidents(
    explicitBaseline,
    unchangedIndexes,
  );
  const compressedRemaining = compressUnchangedResidents(
    explicitRemaining,
    unchangedIndexes,
  );

  const explicitResult = calculateScoreReleaseGrowthMargin(
    explicitBaseline,
    eligibleIndexes,
    explicitRemaining,
    explicitTargetIndex,
  );
  const compressedResult = calculateScoreReleaseGrowthMargin(
    compressedBaseline.input,
    compressedBaseline.translateIndexes(eligibleIndexes),
    compressedRemaining.input,
    compressedRemaining.translateIndex(explicitTargetIndex),
  );

  assert.deepEqual(compressedResult, explicitResult);
  assert.equal(explicitResult.lostLevel, "slow-down");
  assert.equal(explicitResult.boundary, 50);
  assert.equal(explicitResult.minimumReleaseCount, 3);
  assert.equal(explicitResult.baselineScore.itemCount, 20);
  assert.equal(explicitResult.baselineScore.display, "56.9");
  assert.equal(explicitResult.remainingScore.itemCount, 17);
  assert.equal(explicitResult.remainingScore.display, "48.3");
  assert.equal(explicitResult.additionalTokens, 205);
  assert.equal(explicitResult.scoreAtMargin.display, "49.9");
  assert.equal(explicitResult.scoreAtNextToken.display, "50");

  assertBoundedMatchesFixedCapacity(
    compressedResult,
    explicitBaseline,
    explicitRemaining,
    explicitTargetIndex,
    32_000,
  );
});

test("keeps a changed resident explicit with its measured size so it contributes once", () => {
  // 9 unchanged residents (2,700 tokens) + 1 changed resident (measured 300, now 500)
  // + 10 removable tools (300 each, 3,000 tokens).
  // freeContext = 29,000 => capacity = 29,000 + 2,700 + 300 = 32,000.
  const unchangedResidents = makeTools(9, 300, { resident: true });
  const changedResident = {
    kind: "tool",
    tokens: 500,
    loaded: true,
    resident: true,
    residentTokens: 300,
  };
  const removableItems = makeTools(10, 300);
  const explicitBaseline = {
    items: [...unchangedResidents, changedResident, ...removableItems],
    freeContext: 29_000,
  };
  const unchangedIndexes = unchangedResidents.map((_, i) => i);
  const changedIndex = unchangedResidents.length;
  const eligibleIndexes = removableItems.map(
    (_, i) => unchangedResidents.length + 1 + i,
  );

  // Baseline: 20 items, 6,200 tokens, capacity 32,000
  // raw = (20 + 5 * 6200 / 32000 * 100) / 2 = 58.4375 ("58.4", slow-down).
  // Releasing 3 tools: 17 items, 5,300 tokens -> raw 49.90625 ("49.9", warning).
  // Half-up crossing at 49.95: 17 + (5300 + k) / 64 = 99.9 => 5300 + k = 5305.6 => k = 5.
  const releaseCount = 3;
  const explicitRemaining = {
    ...explicitBaseline,
    items: explicitBaseline.items.map((item, i) =>
      i >= changedIndex + 1 && i < changedIndex + 1 + releaseCount
        ? { ...item, loaded: false }
        : { ...item },
    ),
  };

  const compressedBaseline = compressUnchangedResidents(
    explicitBaseline,
    unchangedIndexes,
  );
  const compressedRemaining = compressUnchangedResidents(
    explicitRemaining,
    unchangedIndexes,
  );

  // Confirm the changed resident stayed explicit with its measured size
  // and is excluded from residentCount/residentTokens.
  assert.equal(compressedBaseline.input.residentCount, 9);
  assert.equal(compressedBaseline.input.residentTokens, 2_700);
  const keptChanged =
    compressedBaseline.input.items[
      compressedBaseline.translateIndex(changedIndex)
    ];
  assert.equal(keptChanged.tokens, 500);
  assert.equal(keptChanged.resident, true);
  assert.equal(keptChanged.residentTokens, 300);

  // Target the changed resident itself to verify expansion preserves its
  // measured resident contribution exactly once.
  const explicitResult = calculateScoreReleaseGrowthMargin(
    explicitBaseline,
    eligibleIndexes,
    explicitRemaining,
    changedIndex,
  );
  const compressedResult = calculateScoreReleaseGrowthMargin(
    compressedBaseline.input,
    compressedBaseline.translateIndexes(eligibleIndexes),
    compressedRemaining.input,
    compressedRemaining.translateIndex(changedIndex),
  );

  assert.deepEqual(compressedResult, explicitResult);
  assert.equal(explicitResult.baselineScore.contextCapacity, 32_000);
  assert.equal(explicitResult.baselineScore.tokensUsed, 6_200);
  assert.equal(explicitResult.baselineScore.itemCount, 20);
  assert.equal(explicitResult.baselineScore.display, "58.4");
  assert.equal(explicitResult.minimumReleaseCount, 3);
  assert.equal(explicitResult.remainingScore.display, "49.9");
  assert.equal(explicitResult.additionalTokens, 5);
  assert.equal(explicitResult.scoreAtMargin.display, "49.9");
  assert.equal(explicitResult.scoreAtNextToken.display, "50");

  assertBoundedMatchesFixedCapacity(
    compressedResult,
    explicitBaseline,
    explicitRemaining,
    changedIndex,
    32_000,
  );
});

test("preserves impossible reduction outcome when residents are compressed", () => {
  // 10 unchanged residents (600 each = 6,000 resident tokens) + 10 removable (300 each)
  // freeContext = 26,000 => fixed capacity = 32,000.
  // Baseline: 20 items, 9,000 tokens -> (20 + 5 * 9000 / 32000 * 100) / 2 = 80.3125 ("80.3", strong-warning).
  // Even after removing all 10 eligible tools:
  // 10 resident items, 6,000 tokens -> (10 + 5 * 6000 / 32000 * 100) / 2 = 51.875 ("51.9").
  // Restrict eligible set to 1 removable tool: 19 items, 8,700 tokens ->
  // (19 + 5 * 8700 / 32000 * 100) / 2 = 77.46875 ("77.5"), so dropping below 75 is impossible.
  const residentItems = makeTools(10, 600, { resident: true });
  const removableItems = makeTools(10, 300);
  const explicitBaseline = {
    items: [...residentItems, ...removableItems],
    freeContext: 26_000,
  };
  const unchangedIndexes = residentItems.map((_, i) => i);
  const eligibleIndexes = [residentItems.length];

  const compressedBaseline = compressUnchangedResidents(
    explicitBaseline,
    unchangedIndexes,
  );

  const explicitResult = calculateScoreReleaseGrowthMargin(
    explicitBaseline,
    eligibleIndexes,
    explicitBaseline,
    residentItems.length + 2,
  );
  const compressedResult = calculateScoreReleaseGrowthMargin(
    compressedBaseline.input,
    compressedBaseline.translateIndexes(eligibleIndexes),
    compressedBaseline.input,
    compressedBaseline.translateIndex(residentItems.length + 2),
  );

  assert.deepEqual(compressedResult, explicitResult);
  assert.equal(explicitResult.status, "no-reduction");
  assert.equal(explicitResult.reason, "impossible");
  assert.equal(explicitResult.lostLevel, "strong-warning");
  assert.equal(explicitResult.boundary, 75);
  assert.equal(explicitResult.minimumReleaseCount, null);
  assert.equal(explicitResult.additionalTokens, null);

  const directBaseline = rescoreAtFixedCapacity(explicitBaseline, 32_000);
  const afterRemovingAllEligible = {
    ...explicitBaseline,
    items: explicitBaseline.items.map((item, i) =>
      eligibleIndexes.includes(i) ? { ...item, loaded: false } : { ...item },
    ),
  };
  const directProjected = rescoreAtFixedCapacity(
    afterRemovingAllEligible,
    32_000,
  );
  assert.deepEqual(compressedResult.baselineScore, directBaseline);
  assert.equal(compressedResult.projectedScore, directProjected.display);
});

test("preserves zero-multiplier no-token-sensitivity outcome when residents are compressed", () => {
  // With multiplier 0, score = itemCount / 2.
  // 40 unchanged residents (100 each = 4,000 resident tokens) + 10 removable (100 each).
  // freeContext = 28,000 => capacity = 32,000.
  // Baseline: 50 items -> score 25 (warning). Releasing 1 tool -> 49 items -> score 24.5 (good).
  const residentItems = makeTools(40, 100, { resident: true });
  const removableItems = makeTools(10, 100);
  const explicitBaseline = {
    items: [...residentItems, ...removableItems],
    freeContext: 28_000,
    multiplier: 0,
  };
  const unchangedIndexes = residentItems.map((_, i) => i);
  const eligibleIndexes = removableItems.map(
    (_, i) => residentItems.length + i,
  );
  const explicitRemaining = {
    ...explicitBaseline,
    items: explicitBaseline.items.map((item, i) =>
      i === residentItems.length ? { ...item, loaded: false } : { ...item },
    ),
  };
  const explicitTargetIndex = residentItems.length + 1;

  const compressedBaseline = compressUnchangedResidents(
    explicitBaseline,
    unchangedIndexes,
  );
  const compressedRemaining = compressUnchangedResidents(
    explicitRemaining,
    unchangedIndexes,
  );

  const explicitResult = calculateScoreReleaseGrowthMargin(
    explicitBaseline,
    eligibleIndexes,
    explicitRemaining,
    explicitTargetIndex,
  );
  const compressedResult = calculateScoreReleaseGrowthMargin(
    compressedBaseline.input,
    compressedBaseline.translateIndexes(eligibleIndexes),
    compressedRemaining.input,
    compressedRemaining.translateIndex(explicitTargetIndex),
  );

  assert.deepEqual(compressedResult, explicitResult);
  assert.equal(explicitResult.status, "no-token-sensitivity");
  assert.equal(explicitResult.lostLevel, "warning");
  assert.equal(explicitResult.boundary, 25);
  assert.equal(explicitResult.minimumReleaseCount, 1);
  assert.equal(explicitResult.additionalTokens, null);

  const directBaseline = rescoreAtFixedCapacity(explicitBaseline, 32_000);
  const directRemaining = rescoreAtFixedCapacity(explicitRemaining, 32_000);
  assert.deepEqual(compressedResult.baselineScore, directBaseline);
  assert.deepEqual(compressedResult.remainingScore, directRemaining);
  assert.equal(compressedResult.remainingScore.display, "24.5");
});
