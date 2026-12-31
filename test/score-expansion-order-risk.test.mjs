import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateScoreJointExpansion } from "../packages/core/src/score-joint-expansion.ts";
import { calculateScoreExpansionOrderRisk } from "../packages/core/src/score-expansion-order-risk.ts";

const levels = ["good", "warning", "slow-down", "strong-warning"];
const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

function permutations(values) {
  if (values.length < 2) return [values];
  return values.flatMap((value, index) =>
    permutations([...values.slice(0, index), ...values.slice(index + 1)]).map(
      (tail) => [value, ...tail],
    ),
  );
}

function firstCrossing(input, order, target) {
  const rank = levels.indexOf(target);
  for (let step = 1; step <= order.length; step += 1) {
    const score = calculateScoreJointExpansion(
      input,
      order.slice(0, step),
    ).finalScore;
    if (score.level !== null && levels.indexOf(score.level) >= rank) {
      return { step, score };
    }
  }
  return null;
}

test("bounds every small permutation with ordered scorer witnesses", () => {
  const fixtures = [
    {
      input: { items: loadedTools(3, 100), totalContext: 2_000 },
      expansions: [
        { itemIndex: 0, additionalTokens: 180 },
        { itemIndex: 1, additionalTokens: 420 },
        { itemIndex: 2, additionalTokens: 90 },
      ],
    },
    {
      input: { items: loadedTools(2, 0), freeContext: 800, multiplier: 4.5 },
      expansions: [
        { itemIndex: 0, additionalTokens: 0.1 },
        { itemIndex: 1, additionalTokens: 8.7 },
        { itemIndex: 0, additionalTokens: 0 },
      ].slice(0, 2),
    },
  ];

  for (const { input, expansions } of fixtures) {
    const result = calculateScoreExpansionOrderRisk(input, expansions);
    const orders = permutations(expansions);
    for (const bound of result.levels) {
      const crossings = orders
        .map((order) => ({
          order,
          crossing: firstCrossing(input, order, bound.level),
        }))
        .filter(({ crossing }) => crossing !== null);
      if (crossings.length === 0) {
        assert.equal(bound.status, "impossible");
        assert.equal(bound.earliest, null);
        assert.equal(bound.latest, null);
        continue;
      }
      const earliestStep = Math.min(
        ...crossings.map(({ crossing }) => crossing.step),
      );
      const latestStep = Math.max(
        ...crossings.map(({ crossing }) => crossing.step),
      );
      assert.equal(bound.status, "possible");
      assert.equal(bound.earliest.step, earliestStep);
      assert.equal(bound.latest.step, latestStep);
      for (const witness of [bound.earliest, bound.latest]) {
        const replay = firstCrossing(input, witness.order, bound.level);
        assert.equal(replay.step, witness.step);
        assert.deepEqual(replay.score, witness.score);
      }
    }
  }
});

test("retains all five documented baselines and their measured capacity", () => {
  const examples = [
    [{ items: loadedTools(20, 900), totalContext: 1_000_000 }, "14.5", "good"],
    [{ items: loadedTools(20, 300), totalContext: 200_000 }, "17.5", "good"],
    [{ items: loadedTools(20, 900), totalContext: 200_000 }, "32.5", "warning"],
    [{ items: loadedTools(20, 300), freeContext: 32_000 }, "56.9", "slow-down"],
    [
      { items: loadedTools(20, 900), freeContext: 60_000 },
      "85",
      "strong-warning",
    ],
  ];
  for (const [input, display, level] of examples) {
    const result = calculateScoreExpansionOrderRisk(input, []);
    const baseline = calculateLoadScore(input);
    assert.equal(result.baseline.display, display);
    assert.equal(result.baseline.level, level);
    assert.equal(result.baseline.itemCount, baseline.itemCount);
    assert.equal(result.baseline.contextCapacity, baseline.contextCapacity);
    assert.ok(result.levels.every(({ status }) => status === "impossible"));
  }
});

test("distinguishes unknown capacity, unreachable boundaries, zero growth, and level jumps", () => {
  const unknown = calculateScoreExpansionOrderRisk(
    { items: loadedTools(1, 10) },
    [{ itemIndex: 0, additionalTokens: 100 }],
  );
  assert.ok(unknown.levels.every(({ status }) => status === "unknown"));

  const unreachable = calculateScoreExpansionOrderRisk(
    { items: loadedTools(1, 10), totalContext: 1_000_000 },
    [{ itemIndex: 0, additionalTokens: 0 }],
  );
  assert.ok(unreachable.levels.every(({ status }) => status === "impossible"));

  const jump = calculateScoreExpansionOrderRisk(
    { items: loadedTools(1, 0), totalContext: 1_000, multiplier: 5 },
    [{ itemIndex: 0, additionalTokens: 1_500 }],
  );
  assert.equal(jump.levels[0].level, "warning");
  assert.equal(jump.levels[0].earliest.step, 1);
  assert.equal(jump.levels[1].earliest.step, 1);
  assert.equal(jump.levels[2].earliest.step, 1);
  assert.equal(jump.levels[2].earliest.score.level, "strong-warning");
});

test("uses stable item-index ties and keeps resident measurement fixed", () => {
  const input = {
    items: [
      { kind: "skill", tokens: 100, loaded: true },
      {
        kind: "skill",
        tokens: 300,
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 300,
      },
    ],
    freeContext: 9_600,
  };
  const result = calculateScoreExpansionOrderRisk(input, [
    { itemIndex: 1, additionalTokens: 5_000 },
    { itemIndex: 0, additionalTokens: 5_000 },
  ]);
  assert.deepEqual(
    result.levels[0].earliest.order.map(({ itemIndex }) => itemIndex),
    [0, 1],
  );
  assert.equal(result.baseline.itemCount, 2);
  assert.equal(result.baseline.contextCapacity, 9_900);
  assert.equal(result.levels[0].earliest.score.contextCapacity, 9_900);
});
