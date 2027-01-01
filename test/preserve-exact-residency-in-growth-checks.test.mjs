import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateLoadScore,
  calculateResidentTokenTotal,
  hasSameResidentTokenTotal,
} from "../packages/core/src/load-score.ts";
import { calculateScoreReleaseGrowthMargin } from "../packages/core/src/score-release-growth-margin.ts";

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

function assertLastFittingAndNext(
  result,
  baselineInput,
  remainingInput,
  remainingItemIndex,
) {
  assert.equal(result.status, "bounded");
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
}

test("keeps numeric resident total API intact while checking exact decimal equality", () => {
  const splitDecimal = {
    freeContext: 1000,
    items: [
      { kind: "tool", tokens: 0.1, loaded: true, resident: true },
      { kind: "tool", tokens: 0.2, loaded: true, resident: true },
    ],
  };
  const combinedDecimal = {
    freeContext: 1000,
    residentCount: 1,
    residentTokens: 0.3,
    items: [{ kind: "tool", tokens: 10, loaded: true }],
  };

  assert.equal(calculateResidentTokenTotal(splitDecimal), 0.3);
  assert.equal(calculateResidentTokenTotal(combinedDecimal), 0.3);
  assert.equal(hasSameResidentTokenTotal(splitDecimal, combinedDecimal), true);

  // Different exact decimal sums that round to the same Number total (1).
  const oneExact = {
    freeContext: 1000,
    items: [{ kind: "tool", tokens: 1, loaded: true, resident: true }],
  };
  const onePlusTiny = {
    freeContext: 1000,
    items: [
      { kind: "tool", tokens: 1, loaded: true, resident: true },
      { kind: "tool", tokens: 1e-17, loaded: true, resident: true },
    ],
  };

  assert.equal(calculateResidentTokenTotal(oneExact), 1);
  assert.equal(calculateResidentTokenTotal(onePlusTiny), 1);
  assert.equal(hasSameResidentTokenTotal(oneExact, onePlusTiny), false);
});

test("rejects drifted exact resident totals even when Number totals and displayed scores coincide", () => {
  const baseline = Object.freeze({
    freeContext: 9000,
    items: Object.freeze([
      Object.freeze({
        kind: "skill",
        tokens: 400,
        loaded: true,
        resident: true,
        residentTokens: 1000,
      }),
      Object.freeze({
        kind: "tool",
        tokens: 600,
        loaded: true,
      }),
    ]),
  });

  // 1000 + 1e-14 rounds to 1000 as a JS Number, so calculateResidentTokenTotal
  // and the displayed scores match, yet the exact decimal resident sum changed.
  const driftedRemaining = Object.freeze({
    freeContext: 9000,
    items: Object.freeze([
      Object.freeze({
        kind: "skill",
        tokens: 400,
        loaded: true,
        resident: true,
        residentTokens: 1000,
      }),
      Object.freeze({
        kind: "tool",
        tokens: 600,
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: 1e-14,
      }),
    ]),
  });

  const cleanRemaining = {
    freeContext: 9000,
    items: [{ ...baseline.items[0] }, { ...baseline.items[1], loaded: false }],
  };

  assert.equal(
    calculateResidentTokenTotal(baseline),
    calculateResidentTokenTotal(driftedRemaining),
  );
  assert.equal(
    calculateLoadScore(driftedRemaining).display,
    calculateLoadScore(cleanRemaining).display,
  );
  assert.equal(calculateLoadScore(baseline).display, "26");
  assert.equal(calculateLoadScore(cleanRemaining).display, "10.5");

  assert.throws(
    () => calculateScoreReleaseGrowthMargin(baseline, [1], driftedRemaining, 0),
    RangeError,
  );

  // Inputs remain untouched on rejection.
  assert.equal(baseline.items[0].residentTokens, 1000);
  assert.equal(driftedRemaining.items[1].residentTokens, 1e-14);
});

test("accepts equivalent partitions between listed residents and omitted count/token pair", () => {
  const partitionBaseline = {
    freeContext: 9_000,
    residentCount: 1,
    residentTokens: 500,
    items: [
      {
        kind: "skill",
        tokens: 200,
        loaded: true,
        resident: true,
        residentTokens: 500,
      },
      {
        kind: "tool",
        tokens: 300,
        loaded: true,
      },
    ],
  };
  // Capacity = 9000 + 500 + 500 = 10000.
  // Baseline: 3 items (1 unlisted + 2 listed), 500 + 200 + 300 = 1000 tokens -> (3 + 50) / 2 = 26.5 (warning).
  assert.equal(calculateLoadScore(partitionBaseline).display, "26.5");

  // Remaining: move 0.25 from listed resident to unlisted resident (500.25 + 499.75 = 1000), release tool.
  const partitionRemaining = {
    freeContext: 9_000,
    residentCount: 1,
    residentTokens: 500.25,
    items: [
      {
        kind: "skill",
        tokens: 200,
        loaded: true,
        resident: true,
        residentTokens: 499.75,
      },
      {
        kind: "tool",
        tokens: 300,
        loaded: false,
      },
    ],
  };

  assert.equal(
    hasSameResidentTokenTotal(partitionBaseline, partitionRemaining),
    true,
  );
  // Remaining: 2 items (1 unlisted + 1 listed), 500.25 + 200 = 700.25 tokens, capacity 10000.
  // (2 + 5 * 700.25 / 10000 * 100) / 2 = (2 + 35.0125) / 2 = 18.50625 ("18.5", good).
  // Threshold 24.95: 2 + (700.25 + k) / 20 = 49.9 => 700.25 + k = 958 => k_cross = 258, k = 257.
  const res = calculateScoreReleaseGrowthMargin(
    partitionBaseline,
    [1],
    partitionRemaining,
    0,
  );
  assert.equal(res.lostLevel, "warning");
  assert.equal(res.boundary, 25);
  assert.equal(res.minimumReleaseCount, 1);
  assert.equal(res.additionalTokens, 257);
  assertLastFittingAndNext(res, partitionBaseline, partitionRemaining, 0);
});

test("preserves exact residency across retained text, cleared text, and absent tool definition", () => {
  const baseline = {
    freeContext: 9_400,
    items: [
      // Target skill to grow
      {
        kind: "skill",
        tokens: 100,
        loaded: true,
        resident: true,
        residentTokens: 100,
      },
      // Retained text: unloaded but still in context
      {
        kind: "skill",
        tokens: 200,
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 200,
      },
      // Cleared text: unloaded and removed from context, still part of measured residency
      {
        kind: "skill",
        tokens: 500,
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: 300,
      },
      // Code-mode tool whose definition is absent from context
      {
        kind: "tool",
        tokens: 4_000,
        loaded: true,
        definitionInContext: false,
        resident: true,
        residentTokens: 0,
      },
      // Loaded tool eligible to release
      {
        kind: "tool",
        tokens: 700,
        loaded: true,
      },
    ],
  };

  // Capacity = 9400 + 100 + 200 + 300 + 0 = 10000.
  // Counted items at baseline: indexes 0, 1, 4 -> 3 items, 1000 tokens -> (3 + 50) / 2 = 26.5 (warning).
  const baselineScore = calculateLoadScore(baseline);
  assert.equal(baselineScore.itemCount, 3);
  assert.equal(baselineScore.tokensUsed, 1000);
  assert.equal(baselineScore.contextCapacity, 10_000);
  assert.equal(baselineScore.display, "26.5");

  const remaining = {
    ...baseline,
    items: baseline.items.map((item, idx) =>
      idx === 4 ? { ...item, loaded: false, inContext: false } : { ...item },
    ),
  };

  // Remaining: indexes 0, 1 -> 2 items, 300 tokens, capacity 10000 -> (2 + 15) / 2 = 8.5 (good).
  // Threshold 24.95: 2 + (300 + k) / 20 = 49.9 => 300 + k = 958 => k_cross = 658, k = 657.
  const result = calculateScoreReleaseGrowthMargin(baseline, [4], remaining, 0);
  assert.equal(result.lostLevel, "warning");
  assert.equal(result.boundary, 25);
  assert.equal(result.minimumReleaseCount, 1);
  assert.equal(result.additionalTokens, 657);
  assert.equal(result.scoreAtMargin.display, "24.9");
  assert.equal(result.scoreAtNextToken.display, "25");
  assertLastFittingAndNext(result, baseline, remaining, 0);
});

test("handles the 26,000 free plus 6,000 resident example counting each item once", () => {
  const beforeLoad = {
    freeContext: 32_000,
    items: Array.from({ length: 20 }, () => ({
      kind: "tool",
      tokens: 300,
      loaded: true,
    })),
  };
  const allListedResident = {
    freeContext: 26_000,
    items: Array.from({ length: 20 }, () => ({
      kind: "tool",
      tokens: 300,
      loaded: true,
      resident: true,
    })),
  };
  const splitResident = {
    freeContext: 26_000,
    residentCount: 10,
    residentTokens: 3_000,
    items: Array.from({ length: 10 }, () => ({
      kind: "tool",
      tokens: 300,
      loaded: true,
      resident: true,
    })),
  };

  for (const input of [beforeLoad, allListedResident, splitResident]) {
    const score = calculateLoadScore(input);
    assert.equal(score.itemCount, 20);
    assert.equal(score.tokensUsed, 6_000);
    assert.equal(score.contextCapacity, 32_000);
    assert.equal(score.display, "56.9");
    assert.equal(score.level, "slow-down");
  }

  assert.equal(
    hasSameResidentTokenTotal(allListedResident, splitResident),
    true,
  );

  // Resident items cannot be removed by calculateMinimumReleaseCount, so
  // growth-margin refuses reduction while preserving the baseline score.
  const impossible = calculateScoreReleaseGrowthMargin(
    allListedResident,
    allListedResident.items.map((_, i) => i),
    allListedResident,
    0,
  );
  assert.equal(impossible.status, "no-reduction");
  assert.equal(impossible.reason, "impossible");
  assert.equal(impossible.lostLevel, "slow-down");
  assert.equal(impossible.boundary, 50);
  assert.equal(impossible.minimumReleaseCount, null);
  assert.equal(impossible.additionalTokens, null);

  // For the same 32,000 capacity before loading (eligible non-resident items),
  // releasing 3 tools leaves 17 items, 5,100 tokens, capacity 32,000.
  const beforeLoadRemaining = {
    freeContext: 32_000,
    items: beforeLoad.items.map((item, idx) =>
      idx < 3 ? { ...item, loaded: false } : { ...item },
    ),
  };

  // 17 items, 5100 tokens, 32000 capacity -> (17 + 5 * (5100 + k) / 32000 * 100) / 2 = 49.95
  // => 17 + (5100 + k) / 64 = 99.9 => 5100 + k = 5305.6 => k_cross = 206, k = 205.
  const rBefore = calculateScoreReleaseGrowthMargin(
    beforeLoad,
    beforeLoad.items.map((_, i) => i),
    beforeLoadRemaining,
    3,
  );
  assert.equal(rBefore.lostLevel, "slow-down");
  assert.equal(rBefore.boundary, 50);
  assert.equal(rBefore.minimumReleaseCount, 3);
  assert.equal(rBefore.additionalTokens, 205);
  assertLastFittingAndNext(rBefore, beforeLoad, beforeLoadRemaining, 3);
});
