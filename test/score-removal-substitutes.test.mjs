import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateMinimumReleaseCount } from "../packages/core/src/score-minimum-release-count.ts";
import { calculateUnavoidableRemovals } from "../packages/core/src/score-unavoidable-removals.ts";
import { calculateRemovalSubstitutes } from "../packages/core/src/score-removal-substitutes.ts";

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

function scoreWithout(input, removedIndexes) {
  const removed = new Set(removedIndexes);
  return calculateLoadScore({
    ...input,
    items: input.items.map((item, index) =>
      removed.has(index) ? { ...item, loaded: false } : item,
    ),
  }).display;
}

function bruteSubstitutes(input, boundary, eligibleIndexes, removedIndexes) {
  const eligible = filterEligible(input, eligibleIndexes);
  const removedSet = new Set(removedIndexes);
  const kept = eligible.filter((index) => !removedSet.has(index));
  return removedIndexes.map((removedIndex) => ({
    removedIndex,
    replacementIndexes: kept.filter((candidateIndex) => {
      const swapped = removedIndexes.map((index) =>
        index === removedIndex ? candidateIndex : index,
      );
      return Number(scoreWithout(input, swapped)) < boundary;
    }),
  }));
}

test("matches direct rescoring across small sets including interchangeable items that cannot replace each other in a specific plan", async (t) => {
  await t.test("interchangeable items constrained by a specific plan", () => {
    const input = {
      items: tools([10, 8, 6, 4]),
      totalContext: 100,
      multiplier: 5,
    };
    const boundary = 37;
    const eligible = [0, 1, 2, 3];

    // Across all optimal solutions, every item is interchangeable.
    const acrossAll = calculateUnavoidableRemovals(input, boundary, eligible);
    assert.equal(acrossAll.status, "possible");
    assert.equal(acrossAll.count, 2);
    assert.deepEqual(acrossAll.requiredIndexes, []);
    assert.deepEqual(acrossAll.excludedIndexes, []);
    assert.deepEqual(acrossAll.interchangeableIndexes, [0, 1, 2, 3]);

    // Plan {0, 3} removes 14 tokens (score 36 < 37). Item 0 cannot be replaced
    // by either kept candidate (1 or 2), whereas item 3 can be replaced by both.
    const plan03 = calculateRemovalSubstitutes(
      input,
      boundary,
      eligible,
      [0, 3],
    );
    assert.deepEqual(plan03, {
      status: "possible",
      minimumCount: 2,
      projectedScore: "36",
      substitutes: [
        { removedIndex: 0, replacementIndexes: [] },
        { removedIndex: 3, replacementIndexes: [1, 2] },
      ],
    });
    assert.deepEqual(
      plan03.substitutes,
      bruteSubstitutes(input, boundary, eligible, [0, 3]),
    );

    // Plan {1, 2} removes 14 tokens (score 36 < 37). Neither 1 nor 2 can be
    // replaced by 3, whereas both can be replaced by 0.
    const plan12 = calculateRemovalSubstitutes(
      input,
      boundary,
      eligible,
      [1, 2],
    );
    assert.deepEqual(plan12, {
      status: "possible",
      minimumCount: 2,
      projectedScore: "36",
      substitutes: [
        { removedIndex: 1, replacementIndexes: [0] },
        { removedIndex: 2, replacementIndexes: [0] },
      ],
    });
    assert.deepEqual(
      plan12.substitutes,
      bruteSubstitutes(input, boundary, eligible, [1, 2]),
    );
  });

  await t.test("preserves caller order for removed and kept indexes", () => {
    const input = {
      items: tools([4, 10, 6, 8]),
      totalContext: 100,
      multiplier: 5,
    };
    const eligible = [3, 0, 2, 1, 2, -1, 99, 1.5];
    const removed = [0, 1];
    const actual = calculateRemovalSubstitutes(input, 37, eligible, removed);
    assert.equal(actual.status, "possible");
    assert.equal(actual.minimumCount, 2);
    assert.deepEqual(actual.substitutes, [
      { removedIndex: 0, replacementIndexes: [3, 2] },
      { removedIndex: 1, replacementIndexes: [] },
    ]);
    assert.deepEqual(
      actual.substitutes,
      bruteSubstitutes(input, 37, eligible, removed),
    );
  });

  await t.test("equal sizes make every kept item a valid substitute", () => {
    const input = {
      items: tools([5, 5, 5, 5, 5]),
      totalContext: 100,
      multiplier: 5,
    };
    const eligible = [0, 1, 2, 3, 4];
    const removed = [1, 3];
    const actual = calculateRemovalSubstitutes(input, 45, eligible, removed);
    assert.equal(actual.status, "possible");
    assert.equal(actual.minimumCount, 2);
    assert.equal(actual.projectedScore, scoreWithout(input, removed));
    assert.deepEqual(actual.substitutes, [
      { removedIndex: 1, replacementIndexes: [0, 2, 4] },
      { removedIndex: 3, replacementIndexes: [0, 2, 4] },
    ]);
    assert.deepEqual(
      actual.substitutes,
      bruteSubstitutes(input, 45, eligible, removed),
    );
  });

  await t.test("custom fractional multiplier matches direct rescoring", () => {
    const input = {
      items: tools([9, 2, 6, 0, 4, 7]),
      totalContext: 50,
      multiplier: 2.5,
    };
    const eligible = [0, 1, 2, 3, 4, 5];
    const minResult = calculateMinimumReleaseCount(input, 40, eligible);
    assert.equal(minResult.status, "possible");
    const removed = [0, 5];
    assert.equal(removed.length, minResult.count);
    const actual = calculateRemovalSubstitutes(input, 40, eligible, removed);
    assert.equal(actual.status, "possible");
    assert.equal(actual.minimumCount, minResult.count);
    assert.equal(actual.projectedScore, scoreWithout(input, removed));
    assert.deepEqual(
      actual.substitutes,
      bruteSubstitutes(input, 40, eligible, removed),
    );
  });

  await t.test(
    "retained text, absent flag, resident items, and hidden definitions stay ineligible",
    () => {
      const input = {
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
      };
      const eligible = [0, 1, 2, 3, 4, 5, 6, 7];
      const minResult = calculateMinimumReleaseCount(input, 90, eligible);
      assert.equal(minResult.status, "possible");
      const removed = [0, 5, 6];
      assert.equal(removed.length, minResult.count);
      const actual = calculateRemovalSubstitutes(input, 90, eligible, removed);
      assert.equal(actual.status, "possible");
      assert.equal(actual.minimumCount, minResult.count);
      assert.equal(actual.projectedScore, scoreWithout(input, removed));
      assert.deepEqual(
        actual.substitutes,
        bruteSubstitutes(input, 90, eligible, removed),
      );
    },
  );
});

test("respects half-up displayed boundaries", () => {
  // With 9_784 tokens on 100_000 context (multiplier 5), score is 24.96 -> displays "25".
  const pair = {
    items: tools([9_784, 9_784]),
    totalContext: 100_000,
  };
  assert.equal(scoreWithout(pair, [0]), "25");
  assert.equal(scoreWithout(pair, [1]), "25");
  assert.equal(scoreWithout(pair, [0, 1]), "0");

  // At boundary 25, removing one item displays "25" (not strictly below), so both must be removed.
  assert.deepEqual(calculateRemovalSubstitutes(pair, 25, [0, 1], [0, 1]), {
    status: "possible",
    minimumCount: 2,
    projectedScore: "0",
    substitutes: [
      { removedIndex: 0, replacementIndexes: [] },
      { removedIndex: 1, replacementIndexes: [] },
    ],
  });

  // At boundary 25.1, removing just 0 displays "25" < 25.1, and 1 can replace it.
  assert.deepEqual(calculateRemovalSubstitutes(pair, 25.1, [0, 1], [0]), {
    status: "possible",
    minimumCount: 1,
    projectedScore: "25",
    substitutes: [{ removedIndex: 0, replacementIndexes: [1] }],
  });

  // Adding a small item makes removing 0 display "25.7", so 1 substitutes at 25.8 while 2 does not.
  const trio = {
    items: tools([9_784, 9_784, 100]),
    totalContext: 100_000,
  };
  assert.equal(scoreWithout(trio, [0]), "25.7");
  assert.equal(scoreWithout(trio, [2]), "49.9");
  assert.deepEqual(calculateRemovalSubstitutes(trio, 25.8, [0, 1, 2], [0]), {
    status: "possible",
    minimumCount: 1,
    projectedScore: "25.7",
    substitutes: [{ removedIndex: 0, replacementIndexes: [1] }],
  });
});

test("distinguishes unknown capacity from impossible and target-met", () => {
  assert.deepEqual(
    calculateRemovalSubstitutes({ items: tools([4, 2]) }, 10, [0, 1], [0]),
    {
      status: "unknown",
      minimumCount: null,
      projectedScore: "unknown",
      substitutes: [],
    },
  );

  const zeroCapacity = {
    items: tools([4]),
    freeContext: 0,
  };
  assert.deepEqual(calculateRemovalSubstitutes(zeroCapacity, 10, [0], []), {
    status: "unknown",
    minimumCount: null,
    projectedScore: "unknown",
    substitutes: [],
  });

  const retainedOnly = {
    items: [
      { kind: "skill", tokens: 10, loaded: false, inContext: true },
      { kind: "tool", tokens: 1_000, loaded: true, definitionInContext: false },
    ],
    freeContext: 60,
  };
  assert.deepEqual(calculateRemovalSubstitutes(retainedOnly, 1, [0, 1], []), {
    status: "impossible",
    minimumCount: null,
    projectedScore: "42.2",
    substitutes: [],
  });

  const alreadyMet = {
    items: tools([10]),
    totalContext: 1_000,
    multiplier: 5,
  };
  assert.deepEqual(calculateRemovalSubstitutes(alreadyMet, 10, [0], []), {
    status: "target-met",
    minimumCount: 0,
    projectedScore: "3",
    substitutes: [],
  });
});

test("rejects invalid boundaries and invalid removal sets without side effects", () => {
  const input = {
    items: [
      { kind: "tool", tokens: 10, loaded: true },
      { kind: "tool", tokens: 8, loaded: true },
      { kind: "tool", tokens: 6, loaded: true },
      { kind: "tool", tokens: 4, loaded: true },
      { kind: "skill", tokens: 15, loaded: true, resident: true },
      { kind: "skill", tokens: 15, loaded: true, inContext: true },
      { kind: "tool", tokens: 15, loaded: true, definitionInContext: false },
    ],
    freeContext: 100,
    multiplier: 5,
  };
  const snapshot = structuredClone(input);
  const eligible = [0, 1, 2, 3, 4, 5, 6];
  const boundary = 95;

  const minResult = calculateMinimumReleaseCount(input, boundary, eligible);
  assert.equal(minResult.status, "possible");
  assert.equal(minResult.count, 2);

  // Invalid boundaries
  assert.throws(
    () => calculateRemovalSubstitutes(input, -1, eligible, [0, 1]),
    RangeError,
  );
  assert.throws(
    () => calculateRemovalSubstitutes(input, Number.NaN, eligible, [0, 1]),
    RangeError,
  );
  assert.throws(
    () =>
      calculateRemovalSubstitutes(
        input,
        Number.POSITIVE_INFINITY,
        eligible,
        [0, 1],
      ),
    RangeError,
  );

  // Duplicate, out-of-range, non-integer, and ineligible indexes
  assert.throws(
    () => calculateRemovalSubstitutes(input, boundary, eligible, [0, 0]),
    RangeError,
  );
  assert.throws(
    () => calculateRemovalSubstitutes(input, boundary, eligible, [-1, 0]),
    RangeError,
  );
  assert.throws(
    () => calculateRemovalSubstitutes(input, boundary, eligible, [99, 0]),
    RangeError,
  );
  assert.throws(
    () => calculateRemovalSubstitutes(input, boundary, eligible, [0.5, 1]),
    RangeError,
  );
  assert.throws(
    () => calculateRemovalSubstitutes(input, boundary, [0, 1, 2], [3, 0]),
    RangeError,
  );
  assert.throws(
    () => calculateRemovalSubstitutes(input, boundary, eligible, [4, 0]),
    RangeError,
  );
  assert.throws(
    () => calculateRemovalSubstitutes(input, boundary, eligible, [5, 0]),
    RangeError,
  );
  assert.throws(
    () => calculateRemovalSubstitutes(input, boundary, eligible, [6, 0]),
    RangeError,
  );

  // Wrong cardinality
  assert.throws(
    () => calculateRemovalSubstitutes(input, boundary, eligible, [0]),
    RangeError,
  );
  assert.throws(
    () => calculateRemovalSubstitutes(input, boundary, eligible, [0, 1, 2]),
    RangeError,
  );

  // Right cardinality, but fails to reach strictly below boundary
  assert.throws(
    () => calculateRemovalSubstitutes(input, boundary, eligible, [2, 3]),
    RangeError,
  );

  // Non-empty removal set when target is already met or impossible
  assert.throws(
    () =>
      calculateRemovalSubstitutes(
        { items: tools([10]), totalContext: 1_000, multiplier: 5 },
        10,
        [0],
        [0],
      ),
    RangeError,
  );
  assert.throws(
    () =>
      calculateRemovalSubstitutes(
        {
          items: [{ kind: "tool", tokens: 10, loaded: true }],
          totalContext: 10,
          multiplier: 5,
        },
        0,
        [0],
        [0],
      ),
    RangeError,
  );

  assert.deepEqual(input, snapshot);
});

test("handles full removal with no kept candidates and large sets quickly", () => {
  const full = {
    items: tools([4, 4]),
    totalContext: 30,
    multiplier: 0,
  };
  assert.deepEqual(calculateRemovalSubstitutes(full, 0.5, [0, 1], [0, 1]), {
    status: "possible",
    minimumCount: 2,
    projectedScore: "0",
    substitutes: [
      { removedIndex: 0, replacementIndexes: [] },
      { removedIndex: 1, replacementIndexes: [] },
    ],
  });

  const tokens = [10_000, ...Array(20).fill(500), ...Array(39).fill(10)];
  const large = { items: tools(tokens), totalContext: 100_000, multiplier: 5 };
  const indexes = large.items.map((_, index) => index);
  const actual = calculateRemovalSubstitutes(large, 56, indexes, [0]);
  assert.equal(actual.status, "possible");
  assert.equal(actual.minimumCount, 1);
  assert.deepEqual(actual.substitutes, [
    { removedIndex: 0, replacementIndexes: [] },
  ]);
});
