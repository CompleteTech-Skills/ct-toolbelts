import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateMinimumReleaseCount } from "../packages/core/src/score-minimum-release-count.ts";
import { calculateUnavoidableRemovals } from "../packages/core/src/score-unavoidable-removals.ts";

const tools = (tokens) =>
  tokens.map((value) => ({ kind: "tool", tokens: value, loaded: true }));

function filterEligible(input, indexes) {
  const seen = new Set();
  return indexes.filter((index) => {
    if (
      !Number.isInteger(index) ||
      index < 0 ||
      index >= input.items.length ||
      seen.has(index)
    ) {
      return false;
    }
    seen.add(index);
    const item = input.items[index];
    return (
      item.loaded &&
      !item.resident &&
      item.inContext === undefined &&
      item.residentTokens === undefined &&
      !(item.kind === "tool" && item.definitionInContext === false)
    );
  });
}

function bruteUnavoidable(input, boundary, indexes) {
  const baseline = calculateLoadScore(input);
  if (baseline.display === "unknown") {
    return {
      status: "unknown",
      count: null,
      requiredIndexes: [],
      interchangeableIndexes: [],
      excludedIndexes: [],
    };
  }
  if (Number(baseline.display) < boundary) {
    return {
      status: "target-met",
      count: 0,
      requiredIndexes: [],
      interchangeableIndexes: [],
      excludedIndexes: [],
    };
  }

  const eligible = filterEligible(input, indexes);
  let bestCount = null;
  const optimalSets = [];

  for (let mask = 1; mask < 1 << eligible.length; mask += 1) {
    const removed = eligible.filter((_, bit) => mask & (1 << bit));
    if (bestCount !== null && removed.length > bestCount) continue;
    const removedSet = new Set(removed);
    const score = calculateLoadScore({
      ...input,
      items: input.items.map((item, index) =>
        removedSet.has(index) ? { ...item, loaded: false } : item,
      ),
    });
    if (Number(score.display) < boundary) {
      if (bestCount === null || removed.length < bestCount) {
        bestCount = removed.length;
        optimalSets.length = 0;
      }
      optimalSets.push(removedSet);
    }
  }

  if (bestCount === null) {
    return {
      status: "impossible",
      count: null,
      requiredIndexes: [],
      interchangeableIndexes: [],
      excludedIndexes: [],
    };
  }

  const requiredIndexes = [];
  const interchangeableIndexes = [];
  const excludedIndexes = [];
  for (const index of eligible) {
    const appearances = optimalSets.filter((set) => set.has(index)).length;
    if (appearances === optimalSets.length) {
      requiredIndexes.push(index);
    } else if (appearances === 0) {
      excludedIndexes.push(index);
    } else {
      interchangeableIndexes.push(index);
    }
  }

  return {
    status: "possible",
    count: bestCount,
    requiredIndexes,
    interchangeableIndexes,
    excludedIndexes,
  };
}

test("the five documented score examples match minimum release count and exhaustive oracle", () => {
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

  for (const example of examples) {
    assert.equal(calculateLoadScore(example).display, example.score);
    const indexes = example.items.map((_, index) => index);
    const minResult = calculateMinimumReleaseCount(
      example,
      example.boundary,
      indexes,
    );
    const actual = calculateUnavoidableRemovals(
      example,
      example.boundary,
      indexes,
    );
    assert.equal(actual.status, minResult.status);
    assert.equal(actual.count, minResult.count);
    assert.equal(actual.projectedScore, minResult.projectedScore);
    // All 20 items have identical sizes, so none are required or excluded when count < 20.
    assert.deepEqual(actual.requiredIndexes, []);
    assert.deepEqual(actual.excludedIndexes, []);
    assert.deepEqual(actual.interchangeableIndexes, indexes);
  }
});

test("matches exhaustive oracle across small cases with required, interchangeable and excluded items", async (t) => {
  const cases = [
    {
      name: "all three positions present",
      input: {
        items: tools([10, 6, 6, 1]),
        totalContext: 100,
        multiplier: 5,
      },
      boundary: 20,
      indexes: [0, 1, 2, 3],
      expectedShape: {
        requiredIndexes: [0],
        interchangeableIndexes: [1, 2],
        excludedIndexes: [3],
      },
    },
    {
      name: "preserves caller order for eligible indexes and ignores duplicates",
      input: {
        items: tools([1, 6, 10, 6]),
        totalContext: 100,
        multiplier: 5,
      },
      boundary: 20,
      indexes: [3, 2, 0, 1, 2, -1, 99, 1.5],
      expectedShape: {
        requiredIndexes: [2],
        interchangeableIndexes: [3, 1],
        excludedIndexes: [0],
      },
    },
    {
      name: "tied sizes at boundary are interchangeable",
      input: {
        items: tools([5, 5, 5, 5]),
        totalContext: 100,
        multiplier: 5,
      },
      boundary: 30,
      indexes: [0, 1, 2, 3],
    },
    {
      name: "unequal sizes with fractional multiplier",
      input: {
        items: tools([9, 2, 6, 0, 4]),
        totalContext: 50,
        multiplier: 2.5,
      },
      boundary: 40,
      indexes: [0, 1, 2, 3, 4],
    },
    {
      name: "all eligible items required when full removal is needed",
      input: {
        items: tools([4, 4, 4, 1]),
        totalContext: 30,
        multiplier: 0,
      },
      boundary: 0.5,
      indexes: [0, 1, 2, 3],
      expectedShape: {
        requiredIndexes: [0, 1, 2, 3],
        interchangeableIndexes: [],
        excludedIndexes: [],
      },
    },
    {
      name: "zero multiplier makes all optimal choices interchangeable when count < eligible",
      input: {
        items: tools([100, 1, 0, 50]),
        totalContext: 30,
        multiplier: 0,
      },
      boundary: 1.5,
      indexes: [0, 1, 2, 3],
      expectedShape: {
        requiredIndexes: [],
        interchangeableIndexes: [0, 1, 2, 3],
        excludedIndexes: [],
      },
    },
    {
      name: "mixed unequal and zero tokens",
      input: {
        items: tools([1, 7, 3, 7, 0]),
        totalContext: 80,
        multiplier: 5,
      },
      boundary: 30,
      indexes: [0, 1, 2, 3, 4],
    },
    {
      name: "retained text, absent flag, resident item, and hidden definition",
      input: {
        items: [
          { kind: "tool", tokens: 20, loaded: true },
          { kind: "skill", tokens: 15, loaded: true, inContext: true },
          { kind: "tool", tokens: 1_000, loaded: true, inContext: false },
          { kind: "tool", tokens: 18, loaded: true, resident: true },
          {
            kind: "tool",
            tokens: 1_000,
            loaded: true,
            definitionInContext: false,
          },
          { kind: "skill", tokens: 8, loaded: true },
          { kind: "tool", tokens: 8, loaded: true },
          { kind: "tool", tokens: 1, loaded: true },
        ],
        freeContext: 100,
        multiplier: 5,
      },
      boundary: 90,
      indexes: [0, 1, 2, 3, 4, 5, 6, 7],
    },
  ];

  for (const example of cases) {
    await t.test(example.name, () => {
      const actual = calculateUnavoidableRemovals(
        example.input,
        example.boundary,
        example.indexes,
      );
      const expected = bruteUnavoidable(
        example.input,
        example.boundary,
        example.indexes,
      );
      assert.deepEqual(
        {
          status: actual.status,
          count: actual.count,
          requiredIndexes: actual.requiredIndexes,
          interchangeableIndexes: actual.interchangeableIndexes,
          excludedIndexes: actual.excludedIndexes,
        },
        expected,
      );
      if (example.expectedShape) {
        assert.deepEqual(
          {
            requiredIndexes: actual.requiredIndexes,
            interchangeableIndexes: actual.interchangeableIndexes,
            excludedIndexes: actual.excludedIndexes,
          },
          example.expectedShape,
        );
      }
      const minResult = calculateMinimumReleaseCount(
        example.input,
        example.boundary,
        example.indexes,
      );
      assert.equal(actual.status, minResult.status);
      assert.equal(actual.count, minResult.count);
      assert.equal(actual.projectedScore, minResult.projectedScore);
    });
  }
});

test("uses displayed half-up boundaries, including equality", () => {
  const input = { items: tools([9_784]), totalContext: 100_000 };
  assert.equal(calculateLoadScore(input).display, "25");
  assert.deepEqual(calculateUnavoidableRemovals(input, 25, [0]), {
    status: "possible",
    count: 1,
    projectedScore: "0",
    requiredIndexes: [0],
    interchangeableIndexes: [],
    excludedIndexes: [],
  });
  assert.deepEqual(calculateUnavoidableRemovals(input, 25.1, [0]), {
    status: "target-met",
    count: 0,
    projectedScore: "25",
    requiredIndexes: [],
    interchangeableIndexes: [],
    excludedIndexes: [],
  });
});

test("returns explicit unknown, impossible, target-met and rejects invalid boundaries", () => {
  assert.deepEqual(
    calculateUnavoidableRemovals({ items: tools([4]) }, 1, [0]),
    {
      status: "unknown",
      count: null,
      projectedScore: "unknown",
      requiredIndexes: [],
      interchangeableIndexes: [],
      excludedIndexes: [],
    },
  );

  const retainedOnly = {
    items: [
      { kind: "skill", tokens: 10, loaded: false, inContext: true },
      { kind: "tool", tokens: 1_000, loaded: true, definitionInContext: false },
    ],
    freeContext: 60,
  };
  assert.deepEqual(calculateUnavoidableRemovals(retainedOnly, 1, [0, 1]), {
    status: "impossible",
    count: null,
    projectedScore: "42.2",
    requiredIndexes: [],
    interchangeableIndexes: [],
    excludedIndexes: [],
  });

  assert.throws(
    () =>
      calculateUnavoidableRemovals(
        { items: tools([4]), totalContext: 100 },
        -1,
        [0],
      ),
    RangeError,
  );
  assert.throws(
    () =>
      calculateUnavoidableRemovals(
        { items: tools([4]), totalContext: 100 },
        Number.NaN,
        [0],
      ),
    RangeError,
  );
});

test("handles large eligible sets without enumerating subsets", () => {
  const tokens = [10_000, ...Array(20).fill(500), ...Array(39).fill(10)];
  const input = { items: tools(tokens), totalContext: 100_000, multiplier: 5 };
  const indexes = input.items.map((_, index) => index);
  const actual = calculateUnavoidableRemovals(input, 56, indexes);
  assert.equal(actual.status, "possible");
  assert.equal(actual.count, 1);
  assert.deepEqual(actual.requiredIndexes, [0]);
  assert.deepEqual(actual.interchangeableIndexes, []);
  assert.deepEqual(actual.excludedIndexes, indexes.slice(1));
});
