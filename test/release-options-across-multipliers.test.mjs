import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateReleaseOptionsAcrossMultipliers } from "../packages/core/src/release-options-across-multipliers.ts";

const tools = (tokens) =>
  tokens.map((value) => ({ kind: "tool", tokens: value, loaded: true }));

function exhaustive(input, boundary, indexes) {
  const base = calculateLoadScore(input);
  const eligible = [...new Set(indexes)].filter((index) => {
    const item = input.items[index];
    return (
      item &&
      item.loaded &&
      !item.resident &&
      item.inContext === undefined &&
      item.residentTokens === undefined &&
      !(item.kind === "tool" && item.definitionInContext === false)
    );
  });
  if (base.display === "unknown") return { status: "unknown", count: null };
  if (Number(base.display) < boundary)
    return { status: "target-met", count: 0 };
  const plans = [];
  for (let mask = 1; mask < 2 ** eligible.length; mask += 1) {
    const removed = eligible.filter((_, bit) => mask & (1 << bit));
    const removedSet = new Set(removed);
    const score = calculateLoadScore({
      ...input,
      items: input.items.map((item, index) =>
        removedSet.has(index) ? { ...item, loaded: false } : item,
      ),
    });
    if (score.display !== "unknown" && Number(score.display) < boundary)
      plans.push(removed);
  }
  if (!plans.length) return { status: "impossible", count: null };
  const count = Math.min(...plans.map((plan) => plan.length));
  const best = plans.filter((plan) => plan.length === count);
  const requiredIndexes = eligible.filter((index) =>
    best.every((plan) => plan.includes(index)),
  );
  const excludedIndexes = eligible.filter((index) =>
    best.every((plan) => !plan.includes(index)),
  );
  const interchangeableIndexes = eligible.filter(
    (index) =>
      !requiredIndexes.includes(index) && !excludedIndexes.includes(index),
  );
  return {
    status: "possible",
    count,
    requiredIndexes,
    interchangeableIndexes,
    excludedIndexes,
  };
}

test("the five documented score examples remain multiplier-five anchors", () => {
  const examples = [
    [{ items: tools(Array(20).fill(900)), totalContext: 1_000_000 }, "14.5"],
    [{ items: tools(Array(20).fill(300)), totalContext: 200_000 }, "17.5"],
    [{ items: tools(Array(20).fill(900)), totalContext: 200_000 }, "32.5"],
    [{ items: tools(Array(20).fill(300)), totalContext: 32_000 }, "56.9"],
    [{ items: tools(Array(20).fill(900)), freeContext: 60_000 }, "85"],
  ];
  for (const [input, expected] of examples) {
    const result = calculateReleaseOptionsAcrossMultipliers(
      input,
      25,
      input.items.map((_, index) => index),
      [5],
    );
    assert.equal(calculateLoadScore(input).display, expected);
    assert.equal(result.transitions.length, 0);
  }
});

test("each sample agrees with exhaustive subsets across small, tied and zero-multiplier loads", () => {
  const cases = [
    {
      input: { items: tools([10, 6, 6, 1]), totalContext: 100 },
      boundary: 20,
      indexes: [0, 1, 2, 3],
    },
    {
      input: { items: tools([8, 8, 3]), totalContext: 100 },
      boundary: 16,
      indexes: [2, 0, 1],
    },
    {
      input: { items: tools([4, 2]), totalContext: 50 },
      boundary: 1.5,
      indexes: [0, 1],
    },
    {
      input: { items: tools([10, 6, 1]), totalContext: 100 },
      boundary: 9,
      indexes: [0, 1, 2],
    },
  ];
  for (const { input, boundary, indexes } of cases) {
    const multipliers = [0, 1, 5, 20];
    const actual = calculateReleaseOptionsAcrossMultipliers(
      input,
      boundary,
      indexes,
      multipliers,
    );
    for (const sample of actual.samples) {
      const expected = exhaustive(
        { ...input, multiplier: sample.multiplier },
        boundary,
        indexes,
      );
      assert.equal(sample.result.status, expected.status);
      assert.equal(sample.result.count, expected.count);
      if (expected.status === "possible") {
        assert.deepEqual(
          sample.result.requiredIndexes,
          expected.requiredIndexes,
        );
        assert.deepEqual(
          sample.result.interchangeableIndexes,
          expected.interchangeableIndexes,
        );
        assert.deepEqual(
          sample.result.excludedIndexes,
          expected.excludedIndexes,
        );
      }
    }
  }
});

test("classifications can change while the displayed warning boundary is held fixed", () => {
  const input = { items: tools([1, 1, 1]), totalContext: 20 };
  const result = calculateReleaseOptionsAcrossMultipliers(
    input,
    50,
    [0, 1, 2],
    [10, 20],
  );
  assert.equal(
    calculateLoadScore({ ...input, multiplier: 10 }).level,
    "strong-warning",
  );
  assert.equal(
    calculateLoadScore({ ...input, multiplier: 20 }).level,
    "strong-warning",
  );
  assert.deepEqual(
    result.samples.map(({ result: sample }) => sample.status),
    ["possible", "possible"],
  );
  assert.deepEqual(result.transitions, [
    {
      fromMultiplier: 10,
      toMultiplier: 20,
      changes: [
        { index: 0, from: "interchangeable", to: "required" },
        { index: 1, from: "interchangeable", to: "required" },
        { index: 2, from: "interchangeable", to: "required" },
      ],
    },
  ]);
});

test("non-feasible outcomes retain their separate statuses, hidden and retained items stay ineligible", () => {
  const unknown = calculateReleaseOptionsAcrossMultipliers(
    { items: tools([1]) },
    25,
    [0],
    [0, 5],
  );
  assert.deepEqual(
    unknown.samples.map(({ result }) => result.status),
    ["unknown", "unknown"],
  );
  const met = calculateReleaseOptionsAcrossMultipliers(
    { items: tools([1]), totalContext: 100 },
    25,
    [0],
    [0],
  );
  assert.equal(met.samples[0].result.status, "target-met");
  const input = {
    items: [
      { kind: "tool", tokens: 90, loaded: true, definitionInContext: false },
      { kind: "skill", tokens: 20, loaded: true, inContext: true },
      { kind: "skill", tokens: 20, loaded: true },
    ],
    totalContext: 100,
  };
  const impossible = calculateReleaseOptionsAcrossMultipliers(
    input,
    30,
    [0, 1],
    [5],
  );
  assert.equal(impossible.samples[0].result.status, "impossible");
  assert.deepEqual(impossible.samples[0].result.requiredIndexes, []);
});

test("half-up displayed crossings, input order, and argument validation are preserved", () => {
  const input = { items: tools([10, 6, 2]), totalContext: 100 };
  const result = calculateReleaseOptionsAcrossMultipliers(
    input,
    10.1,
    [2, 0, 1],
    [5, 6],
  );
  assert.ok(
    result.samples.every(({ result: sample }) =>
      ["possible", "target-met", "impossible"].includes(sample.status),
    ),
  );
  assert.throws(
    () => calculateReleaseOptionsAcrossMultipliers(input, 10, [0], []),
    RangeError,
  );
  assert.throws(
    () => calculateReleaseOptionsAcrossMultipliers(input, 10, [0], [5, 5]),
    RangeError,
  );
  assert.throws(
    () => calculateReleaseOptionsAcrossMultipliers(input, 10, [0], [-1]),
    RangeError,
  );
});
