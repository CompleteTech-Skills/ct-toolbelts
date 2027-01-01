import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateMinimumReleaseCount } from "../packages/core/src/score-minimum-release-count.ts";
import { calculateRemovalSubstitutes } from "../packages/core/src/score-removal-substitutes.ts";
import { calculateScoreItemExpansionBudget } from "../packages/core/src/score-item-expansion-budget.ts";

const thresholds = { warning: 250n, "slow-down": 500n, "strong-warning": 750n };
const ranks = { good: 0, warning: 1, "slow-down": 2, "strong-warning": 3 };

function tools(tokens) {
  return tokens.map((value) => ({ kind: "tool", tokens: value, loaded: true }));
}

function scoreTenths(count, tokens, capacity, multiplier) {
  const den = BigInt(capacity);
  const num =
    5n * BigInt(count) * den + 500n * BigInt(multiplier) * BigInt(tokens);
  return (2n * num + den) / (2n * den);
}

function levelAt(tenths) {
  if (tenths >= 750n) return "strong-warning";
  if (tenths >= 500n) return "slow-down";
  if (tenths >= 250n) return "warning";
  return "good";
}

function independentScore(input) {
  const items = input.items.filter(
    (item) =>
      item.inContext !== false &&
      Boolean(item.loaded || item.resident || item.inContext) &&
      !(item.kind === "tool" && item.definitionInContext === false),
  );
  const count = (input.residentCount ?? 0) + items.length;
  const tokens =
    (input.residentTokens ?? 0) +
    items.reduce((sum, item) => sum + item.tokens, 0);
  const measured =
    (input.residentTokens ?? 0) +
    input.items.reduce(
      (sum, item) =>
        sum + (item.resident ? (item.residentTokens ?? item.tokens) : 0),
      0,
    );
  const capacity =
    input.freeContext === undefined
      ? input.totalContext
      : input.freeContext + measured;
  const tenths = scoreTenths(count, tokens, capacity, input.multiplier ?? 5);
  return { tenths, level: levelAt(tenths) };
}

function assertBudgetBoundary(input, index, target, budget) {
  assert.equal(budget.status, "limited");
  const expand = (additionalTokens) => ({
    ...input,
    items: input.items.map((item, itemIndex) =>
      itemIndex === index
        ? { ...item, tokens: item.tokens + additionalTokens }
        : item,
    ),
  });
  const atBudget = independentScore(expand(budget.additionalTokens));
  const next = independentScore(expand(budget.additionalTokens + 1));
  assert.equal(
    budget.scoreAtBudget.display,
    `${atBudget.tenths / 10n}${atBudget.tenths % 10n ? `.${atBudget.tenths % 10n}` : ""}`,
  );
  assert.equal(budget.scoreAtBudget.level, atBudget.level);
  assert.equal(
    budget.scoreAtNextToken.display,
    `${next.tenths / 10n}${next.tenths % 10n ? `.${next.tenths % 10n}` : ""}`,
  );
  assert.equal(budget.scoreAtNextToken.level, next.level);
  assert.ok(ranks[atBudget.level] < ranks[target]);
  assert.ok(ranks[next.level] >= ranks[target]);
  assert.ok(atBudget.tenths < thresholds[target]);
  assert.ok(next.tenths >= thresholds[target]);
}

function checkAlternative(input, boundary, eligible, removed, target) {
  const result = calculateRemovalSubstitutes(
    input,
    boundary,
    eligible,
    removed,
  );
  assert.equal(result.status, "possible");
  const remaining = {
    ...input,
    items: input.items.map((item, index) =>
      removed.includes(index) ? { ...item, loaded: false } : item,
    ),
  };
  const expandedIndex = eligible.find((index) => !removed.includes(index));
  const budget = calculateScoreItemExpansionBudget(
    remaining,
    expandedIndex,
    target,
  );
  assertBudgetBoundary(remaining, expandedIndex, target, budget);
  return { result, budget, remaining };
}

test("substitute plans retain independent growth margins at exact displayed boundaries", async (t) => {
  const examples = [
    {
      label: "14.5",
      input: { items: tools(Array(20).fill(900)), totalContext: 1_000_000 },
      target: "warning",
    },
    {
      label: "17.5",
      input: { items: tools(Array(20).fill(300)), totalContext: 200_000 },
      target: "warning",
    },
    {
      label: "32.5",
      input: { items: tools(Array(20).fill(900)), totalContext: 200_000 },
      target: "slow-down",
    },
    {
      label: "56.9",
      input: { items: tools(Array(20).fill(300)), freeContext: 32_000 },
      target: "strong-warning",
    },
    {
      label: "85",
      input: { items: tools(Array(20).fill(900)), freeContext: 60_000 },
      target: "strong-warning",
    },
  ];

  for (const example of examples) {
    await t.test(`starts from documented ${example.label} score`, () => {
      const initial = calculateLoadScore(example.input);
      assert.equal(initial.display, example.label);
      const boundary =
        example.label === "85" ? 74.9 : Number(example.label) - 0.1;
      const eligible = example.input.items.map((_, index) => index);
      const minimum = calculateMinimumReleaseCount(
        example.input,
        boundary,
        eligible,
      );
      assert.equal(minimum.status, "possible");
      const removed = eligible.slice(0, minimum.count);
      const checked = checkAlternative(
        example.input,
        boundary,
        eligible,
        removed,
        example.target,
      );
      assert.equal(checked.result.minimumCount, minimum.count);
      assert.equal(
        checked.result.projectedScore,
        calculateLoadScore(checked.remaining).display,
      );
    });
  }

  await t.test(
    "unequal substitutes clear the warning but leave distinct margins",
    () => {
      const input = {
        items: tools([2_000, 1_200, 800, 400, 100]),
        totalContext: 20_000,
        multiplier: 5,
      };
      const boundary = 50;
      const eligible = [0, 1, 2, 3, 4];
      const heavierRemoved = checkAlternative(
        input,
        boundary,
        eligible,
        [0],
        "slow-down",
      );
      const lighterRemoved = checkAlternative(
        input,
        boundary,
        eligible,
        [2],
        "slow-down",
      );
      assert.ok(Number(heavierRemoved.result.projectedScore) < boundary);
      assert.ok(Number(lighterRemoved.result.projectedScore) < boundary);
      assert.notEqual(
        heavierRemoved.budget.additionalTokens,
        lighterRemoved.budget.additionalTokens,
      );
    },
  );

  await t.test(
    "retained text and absent tool definitions stay counted once at measured capacity",
    () => {
      const input = {
        items: [
          {
            kind: "tool",
            tokens: 1_000,
            loaded: true,
            resident: true,
            residentTokens: 700,
          },
          {
            kind: "skill",
            tokens: 500,
            loaded: false,
            inContext: true,
            resident: true,
            residentTokens: 500,
          },
          {
            kind: "tool",
            tokens: 8_000,
            loaded: true,
            definitionInContext: false,
          },
          { kind: "skill", tokens: 300, loaded: true },
          { kind: "tool", tokens: 200, loaded: true },
        ],
        freeContext: 10_000,
        multiplier: 5,
      };
      const before = structuredClone(input);
      const eligible = [0, 1, 2, 3, 4];
      const baseline = calculateLoadScore(input);
      const boundary = Number(baseline.display) - 0.1;
      const plan = calculateMinimumReleaseCount(input, boundary, eligible);
      assert.equal(plan.status, "possible");
      const removed = [3];
      const result = calculateRemovalSubstitutes(
        input,
        boundary,
        eligible,
        removed,
      );
      assert.equal(result.status, "possible");
      assert.ok(
        result.substitutes.every(({ replacementIndexes }) =>
          replacementIndexes.every((index) => index !== 1 && index !== 2),
        ),
      );
      const remaining = {
        ...input,
        items: input.items.map((item, index) =>
          index === 3 ? { ...item, loaded: false } : item,
        ),
      };
      const budget = calculateScoreItemExpansionBudget(
        remaining,
        4,
        "slow-down",
      );
      assertBudgetBoundary(remaining, 4, "slow-down", budget);
      assert.equal(budget.currentScore.contextCapacity, 11_200);
      assert.deepEqual(input, before);
    },
  );
});
