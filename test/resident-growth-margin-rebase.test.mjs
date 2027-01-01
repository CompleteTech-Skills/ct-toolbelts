import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateScoreReleaseGrowthMargin } from "../packages/core/src/score-release-growth-margin.ts";

const residentItems = (count, tokens = 300) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
    resident: true,
    residentTokens: tokens,
  }));

const additions = () => [
  ...Array.from({ length: 6 }, () => ({
    kind: "tool",
    tokens: 300,
    loaded: true,
  })),
  { kind: "skill", tokens: 100, loaded: true },
];

function reportMargin(input, remaining, targetIndex) {
  const eligible = input.items
    .map((item, index) => (item.removable ? index : -1))
    .filter((index) => index >= 0);
  return calculateScoreReleaseGrowthMargin(
    input,
    eligible,
    remaining,
    targetIndex,
  );
}

function assertCrossing(result, remaining, targetIndex) {
  assert.equal(result.status, "bounded");
  const atMargin = {
    ...remaining,
    items: remaining.items.map((item, index) =>
      index === targetIndex
        ? { ...item, tokens: item.tokens + result.additionalTokens }
        : { ...item },
    ),
  };
  const atNextToken = {
    ...remaining,
    items: remaining.items.map((item, index) =>
      index === targetIndex
        ? { ...item, tokens: item.tokens + result.additionalTokens + 1 }
        : { ...item },
    ),
  };
  assert.deepEqual(result.scoreAtMargin, calculateLoadScore(atMargin));
  assert.deepEqual(result.scoreAtNextToken, calculateLoadScore(atNextToken));
  assert.ok(Number(result.scoreAtMargin.display) < result.boundary);
  assert.ok(Number(result.scoreAtNextToken.display) >= result.boundary);
}

test("rebasing unchanged resident rows preserves the reported growth margin", () => {
  const residents = residentItems(20);
  const extras = additions();
  const input = {
    items: [
      ...residents,
      ...extras.slice(0, 6).map((item) => ({ ...item, removable: true })),
      extras[6],
    ],
    freeContext: 26_000,
  };
  const released = new Set([20]);
  const remainingExplicit = {
    ...input,
    items: input.items.map((item, index) =>
      released.has(index) ? { ...item, loaded: false } : { ...item },
    ),
  };
  const targetIndex = 26;
  const explicitResult = reportMargin(input, remainingExplicit, targetIndex);
  assert.equal(calculateLoadScore(input).contextCapacity, 32_000);
  assert.equal(calculateLoadScore(input).tokensUsed, 7_900);
  assertCrossing(explicitResult, remainingExplicit, targetIndex);

  // Re-report the 20 unchanged residents as an aggregate. Removable entries
  // and the separate growth target remain explicit and in the same order.
  const aggregateInput = {
    items: input.items.slice(20).map((item) => ({ ...item })),
    residentCount: 20,
    residentTokens: 6_000,
    freeContext: 26_000,
  };
  const aggregateRemaining = {
    ...aggregateInput,
    items: aggregateInput.items.map((item, index) =>
      item.removable && index === 0 ? { ...item, loaded: false } : { ...item },
    ),
  };
  const aggregateResult = reportMargin(aggregateInput, aggregateRemaining, 6);
  assert.deepEqual(aggregateResult, explicitResult);
  assert.equal(calculateLoadScore(aggregateInput).itemCount, 27);
  assert.equal(calculateLoadScore(aggregateInput).tokensUsed, 7_900);
  assertCrossing(aggregateResult, aggregateRemaining, 6);
});

test("partially expanded residents stay explicit while unchanged residents rebase", () => {
  const input = {
    items: [
      {
        kind: "tool",
        tokens: 500,
        loaded: true,
        resident: true,
        residentTokens: 300,
      },
      ...residentItems(9),
      ...additions()
        .slice(0, 6)
        .map((item) => ({ ...item, removable: true })),
      additions()[6],
    ],
    residentCount: 10,
    residentTokens: 3_000,
    freeContext: 26_000,
  };
  const remaining = {
    ...input,
    items: input.items.map((item) =>
      item.removable ? { ...item, loaded: false } : { ...item },
    ),
  };
  const result = reportMargin(input, remaining, 16);
  assert.equal(calculateLoadScore(input).contextCapacity, 32_000);
  assert.equal(calculateLoadScore(input).tokensUsed, 8_100);
  assertCrossing(result, remaining, 16);
});

test("zero free space still uses measured resident capacity once", () => {
  const input = {
    items: [
      ...residentItems(20),
      ...additions()
        .slice(0, 6)
        .map((item) => ({ ...item, removable: true })),
      additions()[6],
    ],
    freeContext: 0,
  };
  const remaining = {
    ...input,
    items: input.items.map((item) =>
      item.removable ? { ...item, loaded: false } : { ...item },
    ),
  };
  const result = reportMargin(input, remaining, 26);
  assert.equal(calculateLoadScore(input).contextCapacity, 6_000);
  assert.equal(calculateLoadScore(input).tokensUsed, 7_900);
  assert.equal(result.status, "no-reduction");
  assert.equal(result.reason, "impossible");
});

test("zero multiplier reports no token sensitivity after the minimum release", () => {
  const input = {
    items: [
      ...residentItems(45, 100),
      ...Array.from({ length: 12 }, (_, index) => ({
        kind: "tool",
        tokens: 10,
        loaded: true,
        ...(index < 11 ? { removable: true } : {}),
      })),
    ],
    freeContext: 26_000,
    multiplier: 0,
  };
  const targetIndex = input.items.length - 1;
  const remaining = {
    ...input,
    items: input.items.map((item, index) =>
      item.removable && index < 53 ? { ...item, loaded: false } : { ...item },
    ),
  };
  const result = reportMargin(input, remaining, targetIndex);
  assert.equal(result.status, "no-token-sensitivity");
  assert.equal(result.additionalTokens, null);
  assert.equal(calculateLoadScore(input).contextCapacity, 30_500);
});
