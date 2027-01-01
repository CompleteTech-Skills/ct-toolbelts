import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateMinimumReleaseCount } from "../packages/core/src/score-minimum-release-count.ts";
import { calculateRemovalSubstitutes } from "../packages/core/src/score-removal-substitutes.ts";
import { calculateUnavoidableRemovals } from "../packages/core/src/score-unavoidable-removals.ts";

const tools = (tokens) =>
  tokens.map((value) => ({ kind: "tool", tokens: value, loaded: true }));

function decimalFraction(value) {
  const [mantissa, exponentText] = value.toString().toLowerCase().split("e");
  const [whole, decimal = ""] = mantissa.split(".");
  const exponent = Number(exponentText ?? 0) - decimal.length;
  const digits = BigInt(whole + decimal);
  return exponent >= 0
    ? { num: digits * 10n ** BigInt(exponent), den: 1n }
    : { num: digits, den: 10n ** BigInt(-exponent) };
}

function exactBelow(display, boundary) {
  const [whole, fractional = ""] = display.split(".");
  const tenths = BigInt(whole) * 10n + BigInt(fractional || "0");
  const { num, den } = decimalFraction(boundary);
  return tenths * den < num * 10n;
}

function scoreWithout(input, removed) {
  const removedSet = new Set(removed);
  return calculateLoadScore({
    ...input,
    items: input.items.map((item, index) =>
      removedSet.has(index) ? { ...item, loaded: false } : item,
    ),
  }).display;
}

function subsets(indexes) {
  const result = [];
  for (let mask = 0; mask < 2 ** indexes.length; mask += 1) {
    result.push(indexes.filter((_, bit) => mask & (1 << bit)));
  }
  return result;
}

function bruteMinimum(input, boundary, eligible) {
  const baseline = calculateLoadScore(input).display;
  if (baseline === "unknown") return { status: "unknown", count: null };
  if (exactBelow(baseline, boundary)) return { status: "target-met", count: 0 };
  const valid = subsets(eligible).filter(
    (removed) =>
      removed.length > 0 && exactBelow(scoreWithout(input, removed), boundary),
  );
  if (valid.length === 0) return { status: "impossible", count: null };
  const count = valid.reduce(
    (smallest, removed) => Math.min(smallest, removed.length),
    Infinity,
  );
  return { status: "possible", count };
}

function bruteSubstitutes(input, boundary, eligible, removed) {
  const kept = eligible.filter((index) => !removed.includes(index));
  return removed.map((removedIndex) => ({
    removedIndex,
    replacementIndexes: kept.filter((candidate) => {
      const swapped = removed.map((index) =>
        index === removedIndex ? candidate : index,
      );
      return exactBelow(scoreWithout(input, swapped), boundary);
    }),
  }));
}

test("the five documented load examples remain ordinary controls", () => {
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
    const eligible = input.items.map((_, index) => index);
    const result = calculateMinimumReleaseCount(
      input,
      input.boundary,
      eligible,
    );
    assert.equal(result.status, "possible");
    assert.equal(exactBelow(result.projectedScore, input.boundary), true);
  }
});

test("minimum counts and substitution suggestions agree with exhaustive exact comparisons", async (t) => {
  const examples = [
    { tokens: [1, 7, 3, 7, 0], capacity: 80, multiplier: 5, boundary: 30 },
    { tokens: [9, 2, 6, 0], capacity: 50, multiplier: 2.5, boundary: 40 },
    { tokens: [4, 4, 4, 1], capacity: 30, multiplier: 0, boundary: 2 },
    { tokens: [8, 1, 5, 2, 0], capacity: 20, multiplier: 3, boundary: 60 },
    { tokens: [1, 2, 3], capacity: 100, multiplier: 5, boundary: 1e-7 },
  ];
  for (const example of examples) {
    await t.test(
      `tokens ${example.tokens.join(",")}, boundary ${example.boundary}`,
      () => {
        const input = {
          items: tools(example.tokens),
          totalContext: example.capacity,
          multiplier: example.multiplier,
        };
        // Item 0 is retained after release; the other indexes remain eligible.
        input.items[0] = { ...input.items[0], inContext: true };
        const eligible = input.items.map((_, index) => index).slice(1);
        const expected = bruteMinimum(input, example.boundary, eligible);
        const minimum = calculateMinimumReleaseCount(
          input,
          example.boundary,
          eligible,
        );
        assert.deepEqual(
          { status: minimum.status, count: minimum.count },
          expected,
        );

        const unavoidable = calculateUnavoidableRemovals(
          input,
          example.boundary,
          eligible,
        );
        assert.equal(unavoidable.status, expected.status);
        if (expected.status === "possible") {
          assert.equal(unavoidable.count, expected.count);
          const allOptimal = subsets(eligible).filter(
            (removed) =>
              removed.length === expected.count &&
              exactBelow(scoreWithout(input, removed), example.boundary),
          );
          const required = eligible.filter((index) =>
            allOptimal.every((set) => set.includes(index)),
          );
          const excluded = eligible.filter((index) =>
            allOptimal.every((set) => !set.includes(index)),
          );
          assert.deepEqual(unavoidable.requiredIndexes, required);
          assert.deepEqual(unavoidable.excludedIndexes, excluded);
          const selected = allOptimal[0];
          const suggestions = calculateRemovalSubstitutes(
            input,
            example.boundary,
            eligible,
            selected,
          );
          assert.deepEqual(
            suggestions.substitutes,
            bruteSubstitutes(input, example.boundary, eligible, selected),
          );
        }
      },
    );
  }
});

test("large displayed tenths are compared without converting the display to Number", () => {
  const input = {
    items: tools([9_007_199_254_740_992]),
    totalContext: 1,
    multiplier: 0.020000000000000007,
  };
  const boundary = 9_007_199_254_740_996;
  const display = calculateLoadScore(input).display;
  assert.equal(Number(display), boundary);
  const nextTenth = `${display.slice(0, -1)}${Number(display.at(-1)) + 1}`;
  assert.equal(Number(nextTenth), boundary);
  assert.equal(exactBelow(display, boundary), true);
  const minimum = calculateMinimumReleaseCount(input, boundary, [0]);
  assert.deepEqual(minimum, {
    status: "target-met",
    count: 0,
    projectedScore: display,
  });
  assert.deepEqual(calculateRemovalSubstitutes(input, boundary, [0], []), {
    status: "target-met",
    minimumCount: 0,
    projectedScore: display,
    substitutes: [],
  });
});
