import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateKnownRetainedCountBounds } from "../packages/core/src/score-known-retained-count.ts";
import { calculateScoreRetainedCountGrowthCrossings } from "../packages/core/src/retained-count-growth-crossings.ts";

const skill = (tokens, loaded = false) => ({ kind: "skill", tokens, loaded });
const tool = (tokens, loaded = false, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded,
  ...extra,
});

function everySubset(input, expandedItems) {
  const eligible = input.eligibleItemIndexes.filter(
    (index) =>
      !(
        expandedItems[index].kind === "tool" &&
        expandedItems[index].definitionInContext === false
      ),
  );
  const scores = [];
  for (let mask = 0; mask < 1 << eligible.length; mask += 1) {
    const selected = eligible.filter((_, bit) => mask & (1 << bit));
    if (selected.length !== input.retainedCount) continue;
    const retained = new Set(selected);
    scores.push(
      calculateLoadScore({
        ...input,
        items: expandedItems.map((item, index) =>
          eligible.includes(index)
            ? { ...item, inContext: retained.has(index) }
            : item,
        ),
      }),
    );
  }
  scores.sort((a, b) => a.tokensUsed - b.tokensUsed);
  return [scores[0], scores.at(-1)];
}

test("each ordered expansion step matches every retained subset, with ties and hidden definitions", () => {
  const input = {
    items: [
      skill(0),
      skill(20),
      skill(20),
      tool(999, false, { definitionInContext: false }),
      skill(0, true),
      tool(0, true),
    ],
    totalContext: 1_000,
    eligibleItemIndexes: [0, 1, 2, 3],
    retainedCount: 2,
  };
  const expansions = [
    { itemIndex: 4, additionalTokens: 180 },
    { itemIndex: 5, additionalTokens: 220 },
  ];
  const result = calculateScoreRetainedCountGrowthCrossings(input, expansions);
  let items = [...input.items];
  for (let index = 0; index < expansions.length; index += 1) {
    const expansion = expansions[index];
    items = items.map((item, itemIndex) =>
      itemIndex === expansion.itemIndex
        ? { ...item, tokens: item.tokens + expansion.additionalTokens }
        : item,
    );
    const [minimum, maximum] = everySubset(input, items);
    assert.deepEqual(result.steps[index].minimum.score, minimum);
    assert.deepEqual(result.steps[index].maximum.score, maximum);
    assert.equal(result.steps[index].minimum.score.contextCapacity, 1_000);
    assert.equal(result.steps[index].maximum.score.contextCapacity, 1_000);
  }
  assert.equal(result.steps[0].minimum.score.itemCount, 4);
  assert.equal(result.steps[0].maximum.score.itemCount, 4);
});

test("zero retained items gives equal endpoints and reports possible and both-end crossings", () => {
  const input = {
    items: [skill(0), skill(0), skill(0, true), skill(0, true)],
    totalContext: 10_000,
    eligibleItemIndexes: [0, 1],
    retainedCount: 0,
  };
  const result = calculateScoreRetainedCountGrowthCrossings(input, [
    { itemIndex: 2, additionalTokens: 900 },
    { itemIndex: 3, additionalTokens: 100 },
  ]);
  assert.deepEqual(
    result.baseline.minimum.score,
    result.baseline.maximum.score,
  );
  assert.equal(result.steps[0].minimum.score.display, "23.5");
  assert.equal(result.steps[0].minimum.score.level, "good");
  assert.equal(result.steps[1].minimum.score.display, "26");
  assert.equal(result.steps[1].minimum.score.level, "warning");
  assert.deepEqual(result.firstPossibleCrossing, {
    step: 2,
    itemIndex: 3,
    from: "good",
    to: "warning",
    minimumScore: result.steps[1].minimum.score,
    maximumScore: result.steps[1].maximum.score,
  });
  assert.deepEqual(result.firstCertainCrossing, result.firstPossibleCrossing);
});

test("reports a crossing only when the corresponding endpoint changes displayed level", () => {
  const input = {
    items: [skill(0), skill(20), skill(0, true), skill(0, true)],
    totalContext: 10_000,
    eligibleItemIndexes: [0, 1],
    retainedCount: 1,
  };
  const result = calculateScoreRetainedCountGrowthCrossings(input, [
    { itemIndex: 2, additionalTokens: 930 },
    { itemIndex: 3, additionalTokens: 20 },
  ]);
  assert.equal(result.baseline.minimum.score.level, "good");
  assert.equal(result.baseline.maximum.score.level, "good");
  assert.equal(result.steps[0].minimum.score.level, "good");
  assert.equal(result.steps[0].maximum.score.level, "warning");
  assert.equal(result.firstPossibleCrossing.step, 1);
  assert.equal(result.firstCertainCrossing.step, 2);
  assert.equal(result.steps[1].minimum.score.level, "warning");
});

test("unknown context returns unknown endpoints and no crossing", () => {
  const input = {
    items: [skill(10), skill(20), skill(0, true)],
    eligibleItemIndexes: [0, 1],
    retainedCount: 1,
  };
  const result = calculateScoreRetainedCountGrowthCrossings(input, [
    { itemIndex: 2, additionalTokens: 100 },
  ]);
  assert.equal(result.steps[0].minimum.score.display, "unknown");
  assert.equal(result.steps[0].maximum.score.level, null);
  assert.equal(result.firstPossibleCrossing, null);
  assert.equal(result.firstCertainCrossing, null);
});

test("rejects repeated expansions and keeps existing retained-count validation", () => {
  const input = {
    items: [skill(0), skill(0, true)],
    totalContext: 10_000,
    eligibleItemIndexes: [0, 0],
    retainedCount: 0,
  };
  assert.throws(
    () =>
      calculateScoreRetainedCountGrowthCrossings(input, [
        { itemIndex: 1, additionalTokens: 1 },
      ]),
    RangeError,
  );
  assert.throws(
    () =>
      calculateScoreRetainedCountGrowthCrossings(
        { ...input, eligibleItemIndexes: [0] },
        [
          { itemIndex: 1, additionalTokens: 1 },
          { itemIndex: 1, additionalTokens: 2 },
        ],
      ),
    RangeError,
  );
});

test("matches the standalone retained-count baseline", () => {
  const input = {
    items: [skill(30), skill(10), skill(0, true)],
    totalContext: 1_000,
    eligibleItemIndexes: [0, 1],
    retainedCount: 1,
  };
  const result = calculateScoreRetainedCountGrowthCrossings(input, []);
  assert.deepEqual(result.baseline, calculateKnownRetainedCountBounds(input));
  assert.deepEqual(result.steps, []);
  assert.equal(result.firstPossibleCrossing, null);
  assert.equal(result.firstCertainCrossing, null);
});
