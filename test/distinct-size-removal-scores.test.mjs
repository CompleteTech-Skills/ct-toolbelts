import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateMinimumReleaseCount } from "../packages/core/src/score-minimum-release-count.ts";
import { calculateRemovalSubstitutes } from "../packages/core/src/score-removal-substitutes.ts";

function scoreWithout(input, indexes) {
  const removed = new Set(indexes);
  return calculateLoadScore({
    ...input,
    items: input.items.map((item, index) =>
      removed.has(index) ? { ...item, loaded: false } : item,
    ),
  }).display;
}

function eligibleIndexes(input) {
  return input.items.flatMap((item, index) =>
    item.loaded &&
    !item.resident &&
    item.inContext === undefined &&
    item.residentTokens === undefined &&
    !(item.kind === "tool" && item.definitionInContext === false)
      ? [index]
      : [],
  );
}

function exhaustive(input, boundary, eligible, removed) {
  const removedSet = new Set(removed);
  return removed.map((removedIndex) => ({
    removedIndex,
    replacementIndexes: eligible.filter((candidateIndex) => {
      if (removedSet.has(candidateIndex)) return false;
      const swapped = removed.map((index) =>
        index === removedIndex ? candidateIndex : index,
      );
      return Number(scoreWithout(input, swapped)) < boundary;
    }),
  }));
}

test("matches exhaustive swaps for small loads derived from all five score examples", async (t) => {
  const examples = [
    { sizes: [900, 870, 840, 810], totalContext: 1_000_000 },
    { sizes: [300, 290, 280, 270], totalContext: 200_000 },
    { sizes: [900, 870, 840, 810], totalContext: 200_000 },
    { sizes: [300, 290, 280, 270], freeContext: 32_000 },
    {
      sizes: [900, 870, 840, 810],
      totalContext: 200_000,
      freeContext: 60_000,
      multiplier: 2.75,
    },
  ];

  for (const [exampleIndex, example] of examples.entries()) {
    await t.test(`example ${exampleIndex + 1}`, () => {
      const items = example.sizes.map((tokens) => ({
        kind: "tool",
        tokens,
        loaded: true,
      }));
      items.push(
        { kind: "skill", tokens: 17, loaded: true, inContext: true },
        {
          kind: "tool",
          tokens: 2_000,
          loaded: true,
          definitionInContext: false,
        },
      );
      const input = { items, ...example };
      const eligible = eligibleIndexes(input);
      const boundary = Number(calculateLoadScore(input).display);
      const minimum = calculateMinimumReleaseCount(input, boundary, eligible);
      assert.equal(minimum.status, "possible");
      const removed = eligible.slice(0, minimum.count);
      const actual = calculateRemovalSubstitutes(
        input,
        boundary,
        eligible,
        removed,
      );
      assert.equal(actual.status, "possible");
      assert.deepEqual(
        actual.substitutes,
        exhaustive(input, boundary, eligible, removed),
      );
    });
  }
});

test("returns unknown when capacity is unknown", () => {
  const input = {
    items: [
      { kind: "tool", tokens: 9, loaded: true },
      { kind: "tool", tokens: 3, loaded: true },
    ],
  };
  assert.deepEqual(calculateRemovalSubstitutes(input, 30, [0, 1], []), {
    status: "unknown",
    minimumCount: null,
    projectedScore: "unknown",
    substitutes: [],
  });
});

test("distinct sizes with few valid replacements use bounded token reads", () => {
  const size = 180;
  let tokenReads = 0;
  const items = Array.from({ length: size }, (_, index) => {
    const tokens = 500 + index * 10;
    return {
      kind: "tool",
      loaded: true,
      get tokens() {
        tokenReads += 1;
        return tokens;
      },
    };
  });
  const input = { items, totalContext: 100_000, multiplier: 5 };
  const eligible = items.map((_, index) => index);
  const removed = [5];
  const boundary = Number(scoreWithout(input, removed)) + 0.1;
  tokenReads = 0;

  const result = calculateRemovalSubstitutes(
    input,
    boundary,
    eligible,
    removed,
  );
  assert.equal(result.status, "possible");
  assert.equal(result.minimumCount, 1);
  assert.ok(result.substitutes[0].replacementIndexes.length < 5);
  assert.ok(
    tokenReads < size * 30,
    `expected fewer than ${size * 30} token reads, got ${tokenReads}`,
  );
});
