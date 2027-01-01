import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateKnownRetainedCountBounds } from "../packages/core/src/score-known-retained-count.ts";

const tools = (count, tokens) =>
  Array.from({ length: count }, () => ({ kind: "tool", tokens, loaded: true }));

function scoreForIndexes(input, eligibleItemIndexes, retainedItemIndexes) {
  const retained = new Set(retainedItemIndexes);
  return calculateLoadScore({
    ...input,
    items: input.items.map((item, index) =>
      eligibleItemIndexes.includes(index)
        ? { ...item, inContext: retained.has(index) }
        : item,
    ),
  });
}

test("the five documented examples stay unchanged with zero retained candidates", () => {
  const examples = [
    [tools(20, 900), { totalContext: 1_000_000 }, "14.5"],
    [tools(20, 300), { totalContext: 200_000 }, "17.5"],
    [tools(20, 900), { totalContext: 200_000 }, "32.5"],
    [tools(20, 300), { freeContext: 32_000 }, "56.9"],
    [tools(20, 900), { freeContext: 60_000 }, "85"],
  ];
  for (const [items, context, display] of examples) {
    const result = calculateKnownRetainedCountBounds({
      items,
      ...context,
      eligibleItemIndexes: [],
      retainedCount: 0,
    });
    assert.deepEqual(
      result.minimum.score,
      calculateLoadScore({ items, ...context }),
    );
    assert.deepEqual(result.maximum, result.minimum);
    assert.equal(result.minimum.score.display, display);
  }
});

test("matches exhaustive subset minima and maxima for small candidate sets", async (t) => {
  const cases = [
    { sizes: [50, 10, 30, 20], count: 2 },
    { sizes: [0, 0, 12, 12, 4], count: 3 },
    { sizes: [100, 1, 80, 2, 60, 3], count: 4 },
  ];
  for (const scenario of cases) {
    await t.test(`${scenario.sizes.join(",")} choose ${scenario.count}`, () => {
      const items = scenario.sizes.map((tokens) => ({
        kind: "skill",
        tokens,
        loaded: false,
      }));
      const input = {
        items,
        totalContext: 2_000,
        eligibleItemIndexes: items.map((_, index) => index),
        retainedCount: scenario.count,
      };
      const actual = calculateKnownRetainedCountBounds(input);
      const scores = [];
      for (let mask = 0; mask < 1 << items.length; mask += 1) {
        const indexes = items.flatMap((_, index) =>
          mask & (1 << index) ? [index] : [],
        );
        if (indexes.length === scenario.count) {
          scores.push({
            indexes,
            score: scoreForIndexes(input, input.eligibleItemIndexes, indexes),
          });
        }
      }
      scores.sort(
        (a, b) =>
          a.score.tokensUsed - b.score.tokensUsed ||
          compareIndexes(a.indexes, b.indexes),
      );
      assert.deepEqual(actual.minimum.itemIndexes, scores[0].indexes);
      assert.deepEqual(actual.maximum.itemIndexes, scores.at(-1).indexes);
      assert.deepEqual(actual.minimum.score, scores[0].score);
      assert.deepEqual(actual.maximum.score, scores.at(-1).score);
    });
  }
});

function compareIndexes(a, b) {
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
    if (a[index] !== b[index]) return a[index] - b[index];
  }
  return a.length - b.length;
}

test("uses deterministic index order for equal sizes", () => {
  const input = {
    items: [30, 10, 10, 30].map((tokens) => ({
      kind: "tool",
      tokens,
      loaded: false,
    })),
    totalContext: 1_000,
    eligibleItemIndexes: [3, 2, 1, 0],
    retainedCount: 2,
  };
  const result = calculateKnownRetainedCountBounds(input);
  assert.deepEqual(result.minimum.itemIndexes, [1, 2]);
  assert.deepEqual(result.maximum.itemIndexes, [0, 3]);
});

test("keeps known retained residents in the frozen measurement basis", () => {
  const input = {
    items: [
      {
        kind: "skill",
        tokens: 900,
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 200,
      },
      {
        kind: "tool",
        tokens: 500,
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: 300,
      },
      { kind: "skill", tokens: 400, loaded: false },
      { kind: "tool", tokens: 100, loaded: false },
    ],
    freeContext: 8_000,
    eligibleItemIndexes: [2, 3],
    retainedCount: 1,
  };
  const result = calculateKnownRetainedCountBounds(input);
  assert.deepEqual(result.minimum.itemIndexes, [3]);
  assert.deepEqual(result.maximum.itemIndexes, [2]);
  assert.equal(result.minimum.score.contextCapacity, 8_500);
  assert.equal(result.maximum.score.contextCapacity, 8_500);
  assert.equal(result.minimum.score.tokensUsed, 1_000);
  assert.equal(result.maximum.score.tokensUsed, 1_300);
  assert.equal(input.items[2].inContext, undefined);
});

test("excludes tool definitions not present in context", () => {
  const input = {
    items: [
      { kind: "tool", tokens: 1, loaded: false, definitionInContext: false },
      { kind: "tool", tokens: 20, loaded: false },
    ],
    totalContext: 1_000,
    eligibleItemIndexes: [0, 1],
    retainedCount: 1,
  };
  assert.deepEqual(
    calculateKnownRetainedCountBounds(input).minimum.itemIndexes,
    [1],
  );
});

test("unknown capacity remains unknown while still returning the chosen indexes", () => {
  const result = calculateKnownRetainedCountBounds({
    items: [
      { kind: "skill", tokens: 20, loaded: false },
      { kind: "skill", tokens: 10, loaded: false },
    ],
    eligibleItemIndexes: [0, 1],
    retainedCount: 1,
  });
  assert.deepEqual(result.minimum.itemIndexes, [1]);
  assert.deepEqual(result.maximum.itemIndexes, [0]);
  assert.equal(result.minimum.score.display, "unknown");
  assert.equal(result.maximum.score.level, null);
});

test("uses half-up displayed levels at exact threshold crossings", () => {
  const items = [
    ...tools(48, 0),
    { kind: "tool", tokens: 18, loaded: false },
    { kind: "tool", tokens: 0, loaded: false },
  ];
  const result = calculateKnownRetainedCountBounds({
    items,
    totalContext: 10_000,
    eligibleItemIndexes: [48, 49],
    retainedCount: 1,
  });
  assert.equal(result.minimum.score.display, "24.5");
  assert.equal(result.minimum.score.level, "good");
  assert.equal(result.maximum.score.display, "25");
  assert.equal(result.maximum.score.level, "warning");
});

test("rejects invalid counts and invalid, duplicate, or ineligible item indexes", () => {
  const base = {
    items: [{ kind: "skill", tokens: 10, loaded: false }],
    eligibleItemIndexes: [0],
  };
  for (const retainedCount of [
    -1,
    1.5,
    2,
    Number.NaN,
    Number.POSITIVE_INFINITY,
  ]) {
    assert.throws(
      () => calculateKnownRetainedCountBounds({ ...base, retainedCount }),
      RangeError,
    );
  }
  for (const eligibleItemIndexes of [[-1], [1], [0.5], [0, 0]]) {
    assert.throws(
      () =>
        calculateKnownRetainedCountBounds({
          ...base,
          eligibleItemIndexes,
          retainedCount: 0,
        }),
      RangeError,
    );
  }
  for (const item of [
    { kind: "skill", tokens: 10, loaded: true },
    { kind: "skill", tokens: 10, loaded: false, inContext: true },
    { kind: "skill", tokens: 10, loaded: false, resident: true },
  ]) {
    assert.throws(
      () =>
        calculateKnownRetainedCountBounds({
          items: [item],
          eligibleItemIndexes: [0],
          retainedCount: 0,
        }),
      RangeError,
    );
  }
});
