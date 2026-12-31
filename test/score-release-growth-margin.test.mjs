import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateMinimumReleaseCount } from "../packages/core/src/score-minimum-release-count.ts";
import { calculateScoreReleaseGrowthMargin } from "../packages/core/src/score-release-growth-margin.ts";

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

function expandForCheck(input, itemIndex, additionalTokens) {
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

function assertBoundedMargin(
  result,
  baselineInput,
  remainingInput,
  remainingItemIndex,
  expected,
) {
  assert.equal(result.status, "bounded");
  assert.equal(result.lostLevel, expected.lostLevel);
  assert.equal(result.boundary, expected.boundary);
  assert.equal(result.minimumReleaseCount, expected.minimumReleaseCount);
  assert.equal(result.additionalTokens, expected.additionalTokens);

  const baseline = calculateLoadScore(baselineInput);
  const remaining = calculateLoadScore(remainingInput);
  const atMargin = calculateLoadScore(
    expandForCheck(remainingInput, remainingItemIndex, result.additionalTokens),
  );
  const atNext = calculateLoadScore(
    expandForCheck(
      remainingInput,
      remainingItemIndex,
      result.additionalTokens + 1,
    ),
  );

  assert.deepEqual(result.baselineScore, baseline);
  assert.deepEqual(result.remainingScore, remaining);
  assert.deepEqual(result.scoreAtMargin, atMargin);
  assert.deepEqual(result.scoreAtNextToken, atNext);
  assert.equal(atMargin.contextCapacity, baseline.contextCapacity);
  assert.equal(atNext.contextCapacity, baseline.contextCapacity);
  assert.ok(Number(atMargin.display) < result.boundary);
  assert.ok(Number(atNext.display) >= result.boundary);
  assert.ok(levelRank[atMargin.level] < levelRank[result.lostLevel]);
  assert.ok(levelRank[atNext.level] >= levelRank[result.lostLevel]);
}

test("covers all five documented contexts and verifies boundaries with load-score", () => {
  // 14.5 (good): no warning level to reduce from
  const good1 = { items: loadedTools(20, 900), totalContext: 1_000_000 };
  assert.equal(calculateLoadScore(good1).display, "14.5");
  assert.equal(calculateLoadScore(good1).level, "good");
  const r1 = calculateScoreReleaseGrowthMargin(good1, [0], good1, 0);
  assert.equal(r1.status, "no-reduction");
  assert.equal(r1.reason, "already-good");
  assert.equal(r1.additionalTokens, null);

  // 17.5 (good): no warning level to reduce from
  const good2 = { items: loadedTools(20, 300), totalContext: 200_000 };
  assert.equal(calculateLoadScore(good2).display, "17.5");
  assert.equal(calculateLoadScore(good2).level, "good");
  const r2 = calculateScoreReleaseGrowthMargin(good2, [0], good2, 0);
  assert.equal(r2.status, "no-reduction");
  assert.equal(r2.reason, "already-good");
  assert.equal(r2.additionalTokens, null);

  // 32.5 (warning, 200K total): drop below 25 by releasing minimum count
  const warn = { items: loadedTools(20, 900), totalContext: 200_000 };
  assert.equal(calculateLoadScore(warn).display, "32.5");
  const warnIndexes = warn.items.map((_, i) => i);
  const warnMin = calculateMinimumReleaseCount(warn, 25, warnIndexes);
  assert.equal(warnMin.status, "possible");
  assert.equal(warnMin.count, 5);
  const warnRemaining = {
    ...warn,
    items: warn.items.map((item, i) =>
      i < warnMin.count ? { ...item, loaded: false } : { ...item },
    ),
  };
  // Remaining: 15 items, 13,500 tokens, 200K total -> raw 24.375 ("24.4", good).
  // Half-up tie at 24.95: (15 + 5 * (13500 + k) / 200000 * 100) / 2 = 24.95
  // => 15 + (13500 + k) / 400 = 49.9 => 13500 + k = 13960 => k_cross = 460, k = 459.
  const r3 = calculateScoreReleaseGrowthMargin(
    warn,
    warnIndexes,
    warnRemaining,
    warnMin.count,
  );
  assertBoundedMargin(r3, warn, warnRemaining, warnMin.count, {
    lostLevel: "warning",
    boundary: 25,
    minimumReleaseCount: 5,
    additionalTokens: 459,
  });
  assert.equal(r3.scoreAtMargin.display, "24.9");
  assert.ok(Math.abs(r3.scoreAtNextToken.rawScore - 24.95) < 1e-12);
  assert.equal(r3.scoreAtNextToken.display, "25");

  // 56.9 (slow-down, 32K free): drop below 50 by releasing minimum count
  const slow = { items: loadedTools(20, 300), freeContext: 32_000 };
  assert.equal(calculateLoadScore(slow).display, "56.9");
  const slowIndexes = slow.items.map((_, i) => i);
  const slowMin = calculateMinimumReleaseCount(slow, 50, slowIndexes);
  assert.equal(slowMin.status, "possible");
  assert.equal(slowMin.count, 3);
  const slowRemaining = {
    ...slow,
    items: slow.items.map((item, i) =>
      i < slowMin.count ? { ...item, loaded: false } : { ...item },
    ),
  };
  // Remaining: 17 items, 5,100 tokens, 32K free -> raw 48.34375 ("48.3", warning).
  // Boundary 49.95: (17 + 5 * (5100 + k) / 32000 * 100) / 2 = 49.95
  // => 17 + (5100 + k) / 64 = 99.9 => 5100 + k = 5305.6 => k_cross = 206, k = 205.
  const r4 = calculateScoreReleaseGrowthMargin(
    slow,
    slowIndexes,
    slowRemaining,
    slowMin.count,
  );
  assertBoundedMargin(r4, slow, slowRemaining, slowMin.count, {
    lostLevel: "slow-down",
    boundary: 50,
    minimumReleaseCount: 3,
    additionalTokens: 205,
  });

  // 85 (strong-warning, 60K free): drop below 75 by releasing minimum count
  const strong = { items: loadedTools(20, 900), freeContext: 60_000 };
  assert.equal(calculateLoadScore(strong).display, "85");
  const strongIndexes = strong.items.map((_, i) => i);
  const strongMin = calculateMinimumReleaseCount(strong, 75, strongIndexes);
  assert.equal(strongMin.status, "possible");
  assert.equal(strongMin.count, 3);
  const strongRemaining = {
    ...strong,
    items: strong.items.map((item, i) =>
      i < strongMin.count ? { ...item, loaded: false } : { ...item },
    ),
  };
  // Remaining: 17 items, 15,300 tokens, 60K free -> raw 72.25 ("72.3", slow-down).
  // Boundary 74.95: (17 + 5 * (15300 + k) / 60000 * 100) / 2 = 74.95
  // => 17 + (15300 + k) / 120 = 149.9 => 15300 + k = 15948 => k_cross = 648, k = 647.
  const r5 = calculateScoreReleaseGrowthMargin(
    strong,
    strongIndexes,
    strongRemaining,
    strongMin.count,
  );
  assertBoundedMargin(r5, strong, strongRemaining, strongMin.count, {
    lostLevel: "strong-warning",
    boundary: 75,
    minimumReleaseCount: 3,
    additionalTokens: 647,
  });
  assert.equal(r5.scoreAtMargin.display, "74.9");
  assert.ok(Math.abs(r5.scoreAtNextToken.rawScore - 74.95) < 1e-12);
  assert.equal(r5.scoreAtNextToken.display, "75");
});

test("handles a tie in released sizes regardless of which tied item is removed", () => {
  const input = {
    items: [
      { kind: "skill", tokens: 100, loaded: true },
      { kind: "tool", tokens: 500, loaded: true },
      { kind: "tool", tokens: 500, loaded: true },
    ],
    totalContext: 10_000,
  };
  // Baseline: 3 items, 1100 tokens -> (3 + 55) / 2 = 29 ("29", warning).
  // Removing either 500-token tool -> 2 items, 600 tokens -> (2 + 30) / 2 = 16 ("16", good).
  // Half-up tie at 24.95: (2 + 5 * (600 + k) / 10000 * 100) / 2 = 24.95
  // => 2 + (600 + k) / 20 = 49.9 => 600 + k = 958 => k_cross = 358, k = 357.
  const removeFirst = {
    ...input,
    items: [
      { kind: "skill", tokens: 100, loaded: true },
      { kind: "tool", tokens: 500, loaded: false },
      { kind: "tool", tokens: 500, loaded: true },
    ],
  };
  const removeSecond = {
    ...input,
    items: [
      { kind: "skill", tokens: 100, loaded: true },
      { kind: "tool", tokens: 500, loaded: true },
      { kind: "tool", tokens: 500, loaded: false },
    ],
  };
  const res1 = calculateScoreReleaseGrowthMargin(input, [1, 2], removeFirst, 0);
  const res2 = calculateScoreReleaseGrowthMargin(
    input,
    [1, 2],
    removeSecond,
    0,
  );
  assertBoundedMargin(res1, input, removeFirst, 0, {
    lostLevel: "warning",
    boundary: 25,
    minimumReleaseCount: 1,
    additionalTokens: 357,
  });
  assertBoundedMargin(res2, input, removeSecond, 0, {
    lostLevel: "warning",
    boundary: 25,
    minimumReleaseCount: 1,
    additionalTokens: 357,
  });
  assert.equal(res1.scoreAtMargin.display, "24.9");
  assert.equal(res1.scoreAtNextToken.rawScore, 24.95);
  assert.equal(res1.scoreAtNextToken.display, "25");
});

test("keeps retained items, hidden definitions, and resident contribution fixed", () => {
  const input = {
    items: [
      // Target skill to expand (resident at measurement)
      { kind: "skill", tokens: 200, loaded: true, resident: true },
      // Retained unloaded item (still counted, cannot be released)
      {
        kind: "skill",
        tokens: 200,
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 200,
      },
      // Hidden code-mode tool definition (not counted, residentTokens: 0)
      {
        kind: "tool",
        tokens: 5_000,
        loaded: true,
        definitionInContext: false,
        resident: true,
        residentTokens: 0,
      },
      // Eligible loaded tool to release
      { kind: "tool", tokens: 600, loaded: true },
    ],
    freeContext: 9_600,
  };
  // Capacity = 9600 + 200 + 200 + 0 = 10000.
  // Baseline: 3 counted items (0, 1, 3), 1000 tokens -> (3 + 50) / 2 = 26.5 ("26.5", warning).
  // Releasing index 3 leaves 2 counted items (0, 1), 400 tokens -> (2 + 20) / 2 = 11 ("11", good).
  // Boundary 24.95: (2 + 5 * (400 + k) / 10000 * 100) / 2 = 24.95
  // => 2 + (400 + k) / 20 = 49.9 => 400 + k = 958 => k_cross = 558, k = 557.
  const remaining = {
    ...input,
    items: input.items.map((item, i) =>
      i === 3 ? { ...item, loaded: false } : { ...item },
    ),
  };
  const result = calculateScoreReleaseGrowthMargin(
    input,
    [1, 2, 3],
    remaining,
    0,
  );
  assertBoundedMargin(result, input, remaining, 0, {
    lostLevel: "warning",
    boundary: 25,
    minimumReleaseCount: 1,
    additionalTokens: 557,
  });
  assert.equal(result.baselineScore.contextCapacity, 10_000);
  assert.equal(result.remainingScore.contextCapacity, 10_000);
  assert.equal(result.scoreAtMargin.contextCapacity, 10_000);
  assert.equal(result.scoreAtNextToken.contextCapacity, 10_000);
  assert.equal(result.scoreAtMargin.display, "24.9");
  assert.equal(result.scoreAtNextToken.rawScore, 24.95);
  assert.equal(result.scoreAtNextToken.display, "25");
});

test("returns distinct outcomes for no reduction, unknown window, and zero multiplier", () => {
  // Unknown window: omitted context
  const omitted = { items: loadedTools(2, 100) };
  const unknown1 = calculateScoreReleaseGrowthMargin(omitted, [0], omitted, 0);
  assert.equal(unknown1.status, "unknown-window");
  assert.equal(unknown1.additionalTokens, null);
  assert.equal(unknown1.minimumReleaseCount, null);

  // Unknown window: zero freeContext
  const zeroCap = { items: loadedTools(2, 100), freeContext: 0 };
  const unknown2 = calculateScoreReleaseGrowthMargin(zeroCap, [0], zeroCap, 0);
  assert.equal(unknown2.status, "unknown-window");
  assert.equal(unknown2.additionalTokens, null);

  // No reduction: eligible subset cannot drop below boundary
  const impossibleInput = {
    items: [
      { kind: "skill", tokens: 500, loaded: false, inContext: true },
      { kind: "tool", tokens: 50, loaded: true },
    ],
    totalContext: 10_000,
  };
  // Even without the tool, retained skill is (1 + 25) / 2 = 13 (good),
  // so make the retained skill large enough to stay in warning.
  const impossibleWarn = {
    items: [
      { kind: "skill", tokens: 1_000, loaded: false, inContext: true },
      { kind: "tool", tokens: 50, loaded: true },
    ],
    totalContext: 10_000,
  };
  const impossible = calculateScoreReleaseGrowthMargin(
    impossibleWarn,
    [0, 1],
    impossibleWarn,
    1,
  );
  assert.equal(impossible.status, "no-reduction");
  assert.equal(impossible.reason, "impossible");
  assert.equal(impossible.lostLevel, "warning");
  assert.equal(impossible.boundary, 25);
  assert.equal(impossible.minimumReleaseCount, null);
  assert.equal(impossible.additionalTokens, null);
  // Sanity check the earlier input is indeed reducible.
  assert.equal(calculateLoadScore(impossibleInput).display, "14.8");

  // Zero multiplier: reduction possible via item count, no token sensitivity
  const zeroMult = {
    items: loadedTools(50, 100),
    totalContext: 10_000,
    multiplier: 0,
  };
  assert.equal(calculateLoadScore(zeroMult).display, "25");
  const zeroMultRemaining = {
    ...zeroMult,
    items: zeroMult.items.map((item, i) =>
      i === 0 ? { ...item, loaded: false } : { ...item },
    ),
  };
  const zeroResult = calculateScoreReleaseGrowthMargin(
    zeroMult,
    zeroMult.items.map((_, i) => i),
    zeroMultRemaining,
    1,
  );
  assert.equal(zeroResult.status, "no-token-sensitivity");
  assert.equal(zeroResult.lostLevel, "warning");
  assert.equal(zeroResult.boundary, 25);
  assert.equal(zeroResult.minimumReleaseCount, 1);
  assert.equal(zeroResult.additionalTokens, null);
  assert.equal(zeroResult.remainingScore.display, "24.5");
});

test("rejects drifted capacity, changed multiplier, unmet boundary, and invalid target item", () => {
  const input = Object.freeze({
    items: Object.freeze([
      Object.freeze({
        kind: "skill",
        tokens: 200,
        loaded: true,
        resident: true,
      }),
      Object.freeze({ kind: "tool", tokens: 600, loaded: true }),
    ]),
    freeContext: 9_800,
  });
  const validRemaining = {
    ...input,
    items: [{ ...input.items[0] }, { ...input.items[1], loaded: false }],
  };

  // Baseline: 2 items, 800 tokens, capacity 10000 -> (2 + 40) / 2 = 21 (good).
  // Use a higher token count so baseline is in warning.
  const warnInput = Object.freeze({
    items: Object.freeze([
      Object.freeze({
        kind: "skill",
        tokens: 400,
        loaded: true,
        resident: true,
      }),
      Object.freeze({ kind: "tool", tokens: 600, loaded: true }),
    ]),
    freeContext: 9_600,
  });
  const warnRemaining = {
    ...warnInput,
    items: [
      { ...warnInput.items[0] },
      { ...warnInput.items[1], loaded: false },
    ],
  };
  assert.equal(calculateLoadScore(warnInput).display, "26");
  assert.equal(calculateLoadScore(warnRemaining).display, "10.5");

  // Changed freeContext
  assert.throws(
    () =>
      calculateScoreReleaseGrowthMargin(
        warnInput,
        [1],
        { ...warnRemaining, freeContext: 9_500 },
        0,
      ),
    RangeError,
  );

  // Changed resident contribution
  assert.throws(
    () =>
      calculateScoreReleaseGrowthMargin(
        warnInput,
        [1],
        {
          ...warnRemaining,
          items: [
            { ...warnRemaining.items[0], residentTokens: 300 },
            { ...warnRemaining.items[1] },
          ],
        },
        0,
      ),
    RangeError,
  );

  // Changed context mode (totalContext instead of freeContext)
  assert.throws(
    () =>
      calculateScoreReleaseGrowthMargin(
        warnInput,
        [1],
        { items: warnRemaining.items, totalContext: 10_000 },
        0,
      ),
    RangeError,
  );

  // Changed multiplier
  assert.throws(
    () =>
      calculateScoreReleaseGrowthMargin(
        warnInput,
        [1],
        { ...warnRemaining, multiplier: 4 },
        0,
      ),
    RangeError,
  );

  // Remaining load does not meet displayed boundary (still >= 25)
  assert.throws(
    () => calculateScoreReleaseGrowthMargin(warnInput, [1], warnInput, 0),
    RangeError,
  );

  // Uncounted target item index
  assert.throws(
    () => calculateScoreReleaseGrowthMargin(warnInput, [1], warnRemaining, 1),
    RangeError,
  );

  // Valid call does not mutate frozen inputs
  const ok = calculateScoreReleaseGrowthMargin(
    warnInput,
    [1],
    warnRemaining,
    0,
  );
  assert.equal(ok.status, "bounded");
  assert.equal(warnInput.items[0].tokens, 400);
  assert.equal(validRemaining.items[0].tokens, 200);
});
