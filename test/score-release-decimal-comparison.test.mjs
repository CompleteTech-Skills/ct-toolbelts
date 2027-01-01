import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateUnavoidableRemovals } from "../packages/core/src/score-unavoidable-removals.ts";

const tools = (tokens) =>
  tokens.map((value) => ({ kind: "tool", tokens: value, loaded: true }));

function toDecimalParts(text) {
  const normalized = text.trim().toLowerCase();
  const [mantissa, expText = "0"] = normalized.split("e");
  const [whole, fraction = ""] = mantissa.split(".");
  const digits = whole + fraction;
  const scale = fraction.length - Number(expText);
  return { digits: BigInt(digits), scale };
}

function compareDecimalStrings(leftText, rightText) {
  const left = toDecimalParts(leftText);
  const right = toDecimalParts(rightText);
  const targetScale = Math.max(left.scale, right.scale);
  const leftValue = left.digits * 10n ** BigInt(targetScale - left.scale);
  const rightValue = right.digits * 10n ** BigInt(targetScale - right.scale);
  return leftValue < rightValue ? -1 : leftValue > rightValue ? 1 : 0;
}

function isStrictlyBelowDecimal(display, boundary) {
  return compareDecimalStrings(display, boundary.toString()) < 0;
}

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

function enumerateUnavoidableDecimal(input, boundary, indexes) {
  const baseline = calculateLoadScore(input);
  if (baseline.display === "unknown") {
    return {
      status: "unknown",
      count: null,
      projectedScore: "unknown",
      requiredIndexes: [],
      interchangeableIndexes: [],
      excludedIndexes: [],
    };
  }
  if (isStrictlyBelowDecimal(baseline.display, boundary)) {
    return {
      status: "target-met",
      count: 0,
      projectedScore: baseline.display,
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
    if (isStrictlyBelowDecimal(score.display, boundary)) {
      if (bestCount === null || removed.length < bestCount) {
        bestCount = removed.length;
        optimalSets.length = 0;
      }
      optimalSets.push(removedSet);
    }
  }

  if (bestCount === null) {
    const allRemovedSet = new Set(eligible);
    const projectedScore = calculateLoadScore({
      ...input,
      items: input.items.map((item, index) =>
        allRemovedSet.has(index) ? { ...item, loaded: false } : item,
      ),
    }).display;
    return {
      status: "impossible",
      count: null,
      projectedScore,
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

  const firstOptimal = optimalSets[0];
  const projectedScore = calculateLoadScore({
    ...input,
    items: input.items.map((item, index) =>
      firstOptimal.has(index) ? { ...item, loaded: false } : item,
    ),
  }).display;

  return {
    status: "possible",
    count: bestCount,
    projectedScore,
    requiredIndexes,
    interchangeableIndexes,
    excludedIndexes,
  };
}

test("compares the five documented workloads accurately at exact, above, and below cutoffs", () => {
  const examples = [
    {
      items: tools(Array(20).fill(900)),
      totalContext: 1_000_000,
      exactDisplay: "14.5",
      boundary: 14.5,
      justAbove: 14.55,
    },
    {
      items: tools(Array(20).fill(300)),
      totalContext: 200_000,
      exactDisplay: "17.5",
      boundary: 17.5,
      justAbove: 17.55,
    },
    {
      items: tools(Array(20).fill(900)),
      totalContext: 200_000,
      exactDisplay: "32.5",
      boundary: 32.5,
      justAbove: 32.55,
    },
    {
      items: tools(Array(20).fill(300)),
      freeContext: 32_000,
      exactDisplay: "56.9",
      boundary: 56.9,
      justAbove: 56.95,
    },
    {
      items: tools(Array(20).fill(900)),
      freeContext: 60_000,
      exactDisplay: "85",
      boundary: 85,
      justAbove: 85.05,
    },
  ];

  for (const example of examples) {
    assert.equal(calculateLoadScore(example).display, example.exactDisplay);
    const indexes = example.items.map((_, index) => index);

    const atExact = calculateUnavoidableRemovals(
      example,
      example.boundary,
      indexes,
    );
    assert.equal(atExact.status, "possible");
    assert.equal(atExact.count, 1);

    const belowFractional = calculateUnavoidableRemovals(
      example,
      example.justAbove,
      indexes,
    );
    assert.deepEqual(belowFractional, {
      status: "target-met",
      count: 0,
      projectedScore: example.exactDisplay,
      requiredIndexes: [],
      interchangeableIndexes: [],
      excludedIndexes: [],
    });
  }
});

test("distinguishes one tenth below 2^53 from 2^53 without Number rounding", () => {
  const boundary = 9007199254740992; // 2^53

  const belowInput = {
    items: tools([9007199254740000, 990.9]),
    totalContext: 100,
    multiplier: 2,
  };
  const belowScore = calculateLoadScore(belowInput).display;
  assert.equal(belowScore, "9007199254740991.9");
  // Sanity check that naive Number() conversion loses the tenth.
  assert.equal(Number(belowScore) < boundary, false);

  assert.deepEqual(calculateUnavoidableRemovals(belowInput, boundary, [0, 1]), {
    status: "target-met",
    count: 0,
    projectedScore: "9007199254740991.9",
    requiredIndexes: [],
    interchangeableIndexes: [],
    excludedIndexes: [],
  });

  const removableInput = {
    items: tools([9007199254740000, 990.9, 0.2]),
    totalContext: 100,
    multiplier: 2,
  };
  assert.equal(
    calculateLoadScore(removableInput).display,
    "9007199254740992.6",
  );
  assert.deepEqual(
    calculateUnavoidableRemovals(removableInput, boundary, [2]),
    {
      status: "possible",
      count: 1,
      projectedScore: "9007199254740991.9",
      requiredIndexes: [2],
      interchangeableIndexes: [],
      excludedIndexes: [],
    },
  );

  const equalInput = {
    items: tools([9007199254740000, 991]),
    totalContext: 100,
    multiplier: 2,
  };
  assert.equal(calculateLoadScore(equalInput).display, "9007199254740992");
  assert.deepEqual(calculateUnavoidableRemovals(equalInput, boundary, []), {
    status: "impossible",
    count: null,
    projectedScore: "9007199254740992",
    requiredIndexes: [],
    interchangeableIndexes: [],
    excludedIndexes: [],
  });
});

test("supports high multipliers and exponent-notation boundaries", () => {
  const largeInput = {
    items: tools([9007199254740000, 990.9]),
    totalContext: 100,
    multiplier: 2,
  };
  assert.equal(
    calculateUnavoidableRemovals(largeInput, 9.007199254740992e15, [0, 1])
      .status,
    "target-met",
  );

  const hugeMultiplier = {
    items: [
      { kind: "tool", tokens: 9, loaded: true, resident: true },
      { kind: "tool", tokens: 1, loaded: true },
    ],
    freeContext: 1,
    multiplier: 1e20,
  };
  assert.equal(
    calculateLoadScore(hugeMultiplier).display,
    "5000000000000000000001",
  );
  const above = calculateUnavoidableRemovals(hugeMultiplier, 1e22, [1]);
  assert.equal(above.status, "target-met");

  const smallBoundaryInput = {
    items: [{ kind: "tool", tokens: 1, loaded: true }],
    totalContext: 100_000,
    multiplier: 0,
  };
  assert.equal(calculateLoadScore(smallBoundaryInput).display, "0.5");
  assert.equal(
    calculateUnavoidableRemovals(smallBoundaryInput, 1e-7, [0]).status,
    "possible",
  );

  const zeroScoreInput = {
    items: [],
    totalContext: 100_000,
    multiplier: 5,
  };
  assert.equal(calculateLoadScore(zeroScoreInput).display, "0");
  assert.equal(
    calculateUnavoidableRemovals(zeroScoreInput, 1e-20, []).status,
    "target-met",
  );
  assert.equal(
    calculateUnavoidableRemovals(zeroScoreInput, 0, []).status,
    "impossible",
  );
});

test("handles fractional cutoffs, retained residents, hidden definitions, and missing capacity", () => {
  const fractionalCutoff = {
    items: tools([9_784]),
    totalContext: 100_000,
  };
  assert.equal(calculateLoadScore(fractionalCutoff).display, "25");
  assert.equal(
    calculateUnavoidableRemovals(fractionalCutoff, 25.05, [0]).status,
    "target-met",
  );
  assert.equal(
    calculateUnavoidableRemovals(fractionalCutoff, 24.95, [0]).status,
    "possible",
  );

  const residentAndRetained = {
    items: [
      { kind: "tool", tokens: 9007199254740000, loaded: true, resident: true },
      { kind: "skill", tokens: 990.9, loaded: true, inContext: true },
      {
        kind: "tool",
        tokens: 1_000,
        loaded: true,
        definitionInContext: false,
      },
      { kind: "tool", tokens: 0.2, loaded: true },
    ],
    freeContext: 100,
    multiplier: 2,
  };
  assert.deepEqual(
    calculateUnavoidableRemovals(
      residentAndRetained,
      9007199254740992,
      [0, 1, 2, 3],
    ),
    {
      status: "target-met",
      count: 0,
      projectedScore: "101.5",
      requiredIndexes: [],
      interchangeableIndexes: [],
      excludedIndexes: [],
    },
  );

  const residentAtBoundary = {
    items: [
      { kind: "tool", tokens: 9007199254740000, loaded: true, resident: true },
      { kind: "skill", tokens: 990.9, loaded: true, inContext: true },
      { kind: "tool", tokens: 0.2, loaded: true },
    ],
    freeContext: 100,
    multiplier: 2,
  };
  // freeContext + residentTokens = 9007199254740100; use totalContext to hit 2^53.
  const residentTotalContext = {
    ...residentAtBoundary,
    freeContext: undefined,
    totalContext: 100,
  };
  assert.equal(
    calculateLoadScore(residentTotalContext).display,
    "9007199254740992.6",
  );
  assert.deepEqual(
    calculateUnavoidableRemovals(
      residentTotalContext,
      9007199254740992,
      [0, 1, 2],
    ),
    {
      status: "possible",
      count: 1,
      projectedScore: "9007199254740991.9",
      requiredIndexes: [2],
      interchangeableIndexes: [],
      excludedIndexes: [],
    },
  );

  const missingCapacity = { items: tools([10]), multiplier: 5 };
  assert.deepEqual(calculateUnavoidableRemovals(missingCapacity, 50, [0]), {
    status: "unknown",
    count: null,
    projectedScore: "unknown",
    requiredIndexes: [],
    interchangeableIndexes: [],
    excludedIndexes: [],
  });

  for (const invalid of [-1, -0.1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () =>
        calculateUnavoidableRemovals(
          { items: tools([1]), totalContext: 100 },
          invalid,
          [0],
        ),
      RangeError,
    );
  }
});

test("matches enumerated subsets with independent decimal comparison across required and interchangeable items", async (t) => {
  const cases = [
    {
      name: "large 2^53 boundary with required, interchangeable, and excluded items",
      input: {
        items: tools([9007199254740000, 990.4, 0.5, 0.5, 0.1]),
        totalContext: 100,
        multiplier: 2,
      },
      boundary: 9007199254740992,
      indexes: [1, 2, 3, 4],
    },
    {
      name: "high-value fractional cutoff with caller ordering",
      input: {
        items: tools([9007199254740000, 990.1, 0.6, 0.4, 0.6]),
        totalContext: 100,
        multiplier: 2,
      },
      boundary: 9007199254740992.5,
      indexes: [4, 2, 3, 1],
    },
    {
      name: "all removable items required at exact 2^53 boundary",
      input: {
        items: tools([9007199254740000, 990.9, 0.3, 0.3]),
        totalContext: 100,
        multiplier: 2,
      },
      boundary: 9007199254740992,
      indexes: [2, 3],
    },
    {
      name: "fractional cutoff with resident and retained items excluded",
      input: {
        items: [
          { kind: "tool", tokens: 20, loaded: true, resident: true },
          { kind: "skill", tokens: 12, loaded: true, inContext: true },
          { kind: "tool", tokens: 8, loaded: true },
          { kind: "tool", tokens: 6, loaded: true },
          { kind: "tool", tokens: 6, loaded: true },
          { kind: "tool", tokens: 1, loaded: true },
        ],
        totalContext: 100,
        multiplier: 5,
      },
      boundary: 100.05,
      indexes: [0, 1, 2, 3, 4, 5],
    },
    {
      name: "small exponent cutoff with zero-token and positive-token items",
      input: {
        items: tools([10, 0, 10]),
        totalContext: 100,
        multiplier: 0,
      },
      boundary: 1e-1,
      indexes: [0, 1, 2],
    },
  ];

  for (const example of cases) {
    await t.test(example.name, () => {
      const actual = calculateUnavoidableRemovals(
        example.input,
        example.boundary,
        example.indexes,
      );
      const expected = enumerateUnavoidableDecimal(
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
        {
          status: expected.status,
          count: expected.count,
          requiredIndexes: expected.requiredIndexes,
          interchangeableIndexes: expected.interchangeableIndexes,
          excludedIndexes: expected.excludedIndexes,
        },
      );
      if (actual.status !== "unknown") {
        if (actual.status === "possible" || actual.status === "target-met") {
          assert.equal(
            isStrictlyBelowDecimal(actual.projectedScore, example.boundary),
            true,
          );
        } else {
          assert.equal(
            isStrictlyBelowDecimal(actual.projectedScore, example.boundary),
            false,
          );
        }
      }
    });
  }
});
