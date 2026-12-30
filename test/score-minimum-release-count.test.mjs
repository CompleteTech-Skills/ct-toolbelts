import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateMinimumReleaseCount } from "../packages/core/src/score-minimum-release-count.ts";

const tools = (tokens) =>
  tokens.map((value) => ({ kind: "tool", tokens: value, loaded: true }));

function bruteMinimum(input, boundary, indexes) {
  const baseline = calculateLoadScore(input);
  if (baseline.display === "unknown") return { status: "unknown", count: null };
  if (Number(baseline.display) < boundary) {
    return { status: "target-met", count: 0 };
  }
  let best = null;
  for (let mask = 1; mask < 1 << indexes.length; mask += 1) {
    const removed = indexes.filter((_, bit) => mask & (1 << bit));
    const removedSet = new Set(removed);
    const score = calculateLoadScore({
      ...input,
      items: input.items.map((item, index) =>
        removedSet.has(index) ? { ...item, loaded: false } : item,
      ),
    });
    if (
      Number(score.display) < boundary &&
      (best === null || removed.length < best.count)
    ) {
      best = { status: "possible", count: removed.length };
    }
  }
  return best ?? { status: "impossible", count: null };
}

test("the five documented score examples produce minimum release counts", () => {
  const examples = [
    {
      items: tools(Array(20).fill(900)),
      totalContext: 1_000_000,
      boundary: 14.5,
      score: "14.5",
    },
    {
      items: tools(Array(20).fill(300)),
      totalContext: 200_000,
      boundary: 17.5,
      score: "17.5",
    },
    {
      items: tools(Array(20).fill(900)),
      totalContext: 200_000,
      boundary: 25,
      score: "32.5",
    },
    {
      items: tools(Array(20).fill(300)),
      freeContext: 32_000,
      boundary: 50,
      score: "56.9",
    },
    {
      items: tools(Array(20).fill(900)),
      freeContext: 60_000,
      boundary: 75,
      score: "85",
    },
  ];
  for (const input of examples) {
    assert.equal(calculateLoadScore(input).display, input.score);
    const result = calculateMinimumReleaseCount(
      input,
      input.boundary,
      input.items.map((_, index) => index),
    );
    assert.equal(result.status, "possible");
    assert.equal(Number(result.projectedScore) < input.boundary, true);
    if (result.count > 0) {
      const before = calculateLoadScore({
        ...input,
        items: input.items.slice(0, input.items.length - result.count + 1),
      });
      assert.equal(Number(before.display) >= input.boundary, true);
    }
  }
});

test("largest eligible items attain the exhaustive minimum on small subsets", async (t) => {
  const cases = [
    { tokens: [1, 7, 3, 7, 0], capacity: 80, multiplier: 5, boundary: 30 },
    { tokens: [9, 2, 6, 0], capacity: 50, multiplier: 2.5, boundary: 40 },
    { tokens: [4, 4, 4, 1], capacity: 30, multiplier: 0, boundary: 2 },
    { tokens: [8, 1, 5, 2, 0], capacity: 20, multiplier: 3, boundary: 60 },
  ];
  for (const example of cases) {
    await t.test(
      `${example.tokens.join(",")} at boundary ${example.boundary}`,
      () => {
        const input = {
          items: tools(example.tokens),
          totalContext: example.capacity,
          multiplier: example.multiplier,
        };
        const indexes = input.items.map((_, index) => index);
        const actual = calculateMinimumReleaseCount(
          input,
          example.boundary,
          indexes,
        );
        const expected = bruteMinimum(input, example.boundary, indexes);
        assert.equal(actual.status, expected.status);
        assert.equal(actual.count, expected.count);
        if (actual.status === "possible") {
          const projected = calculateLoadScore({
            ...input,
            items: input.items.filter(
              (_, index) =>
                !indexes
                  .slice()
                  .sort(
                    (a, b) =>
                      input.items[b].tokens - input.items[a].tokens || a - b,
                  )
                  .slice(0, actual.count)
                  .includes(index),
            ),
          });
          assert.equal(actual.projectedScore, projected.display);
        }
      },
    );
  }

  const mixedContext = {
    items: [
      { kind: "tool", tokens: 1_000, loaded: true, inContext: false },
      { kind: "tool", tokens: 10, loaded: true },
    ],
    totalContext: 100,
  };
  const eligibleIndexes = [0, 1];
  const actual = calculateMinimumReleaseCount(mixedContext, 1, eligibleIndexes);
  assert.equal(actual.status, "possible");
  assert.equal(actual.count, 1);
  assert.equal(actual.projectedScore, "0");
  assert.deepEqual(
    { status: actual.status, count: actual.count },
    bruteMinimum(mixedContext, 1, eligibleIndexes),
  );
});

test("uses displayed half-up boundaries, including equality", () => {
  const input = { items: tools([9_784]), totalContext: 100_000 };
  assert.equal(calculateLoadScore(input).display, "25");
  assert.deepEqual(calculateMinimumReleaseCount(input, 25, [0]), {
    status: "possible",
    count: 1,
    projectedScore: "0",
  });
  assert.deepEqual(calculateMinimumReleaseCount(input, 25.1, [0]), {
    status: "target-met",
    count: 0,
    projectedScore: "25",
  });
});

test("keeps measurement capacity fixed and leaves retained and hidden definitions in place", () => {
  const input = {
    items: [
      { kind: "tool", tokens: 20, loaded: true },
      { kind: "skill", tokens: 10, loaded: false, inContext: true },
      { kind: "tool", tokens: 1_000, loaded: true, definitionInContext: false },
    ],
    freeContext: 60,
  };
  const result = calculateMinimumReleaseCount(input, 10, [0, 1, 2]);
  assert.deepEqual(result, {
    status: "impossible",
    count: null,
    projectedScore: "42.2",
  });
  assert.equal(calculateLoadScore(input).contextCapacity, 60);
});

test("reports unknown, impossible, zero-token and duplicate-size cases", () => {
  assert.deepEqual(
    calculateMinimumReleaseCount({ items: tools([4]) }, 1, [0]),
    { status: "unknown", count: null, projectedScore: "unknown" },
  );
  const zero = { items: tools([0, 0]), totalContext: 100, multiplier: 0 };
  assert.deepEqual(calculateMinimumReleaseCount(zero, 0.5, [1, 0, 0]), {
    status: "possible",
    count: 2,
    projectedScore: "0",
  });
  const tied = { items: tools([5, 5]), totalContext: 100, multiplier: 5 };
  assert.equal(
    calculateMinimumReleaseCount(tied, 30, [1, 0]).count,
    bruteMinimum(tied, 30, [1, 0]).count,
  );
});
