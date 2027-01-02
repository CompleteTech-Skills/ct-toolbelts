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

// Deliberately replay one prefix at a time, independent of the optimized scan.
function replayFirstCrossing(input, order, target) {
  const targetRank = levels.indexOf(target);
  for (let step = 1; step <= order.length; step += 1) {
    const score = calculateScoreJointExpansion(
      input,
      order.slice(0, step),
    ).finalScore;
    if (score.level !== null && levels.indexOf(score.level) >= targetRank) {
      return { step, score };
    }
  }
  return null;
}

test("matches independent prefix replay for every small expansion permutation", () => {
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
      input: {
        items: [
          { kind: "skill", tokens: 100, loaded: true },
          {
            kind: "skill",
            tokens: 300,
            loaded: false,
            inContext: true,
            resident: true,
            residentTokens: 250,
          },
          { kind: "tool", tokens: 200, loaded: true },
        ],
        freeContext: 1_200,
      },
      expansions: [
        { itemIndex: 0, additionalTokens: 400 },
        { itemIndex: 1, additionalTokens: 400 },
        { itemIndex: 2, additionalTokens: 20 },
      ],
    },
    {
      input: { items: loadedTools(2, 0), freeContext: 800, multiplier: 4.5 },
      expansions: [
        { itemIndex: 0, additionalTokens: 0.1 },
        { itemIndex: 1, additionalTokens: 8.7 },
      ],
    },
  ];

  for (const { input, expansions } of fixtures) {
    const result = calculateScoreExpansionOrderRisk(input, expansions);
    const orders = permutations(expansions);
    for (const bound of result.levels) {
      const crossings = orders
        .map((order) => ({
          order,
          crossing: replayFirstCrossing(input, order, bound.level),
        }))
        .filter(({ crossing }) => crossing !== null);
      if (crossings.length === 0) {
        assert.equal(bound.status, "impossible");
        assert.equal(bound.earliest, null);
        assert.equal(bound.latest, null);
        continue;
      }
      assert.equal(bound.status, "possible");
      assert.equal(
        bound.earliest.step,
        Math.min(...crossings.map(({ crossing }) => crossing.step)),
      );
      assert.equal(
        bound.latest.step,
        Math.max(...crossings.map(({ crossing }) => crossing.step)),
      );
      for (const witness of [bound.earliest, bound.latest]) {
        const ascending = [...expansions].sort(
          (a, b) =>
            a.additionalTokens - b.additionalTokens ||
            a.itemIndex - b.itemIndex,
        );
        const descending = [...expansions].sort(
          (a, b) =>
            b.additionalTokens - a.additionalTokens ||
            a.itemIndex - b.itemIndex,
        );
        assert.ok(
          JSON.stringify(witness.order) === JSON.stringify(ascending) ||
            JSON.stringify(witness.order) === JSON.stringify(descending),
        );
        const replay = replayFirstCrossing(input, witness.order, bound.level);
        assert.equal(replay.step, witness.step);
        assert.deepEqual(replay.score, witness.score);
      }
    }
  }
});

test("retains the five documented baseline examples", () => {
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
    assert.equal(result.baseline.display, display);
    assert.equal(result.baseline.level, level);
    assert.ok(result.levels.every(({ status }) => status === "impossible"));
  }
});

test("preserves unknown capacity, stable ties, measured residents, and jumps", () => {
  const unknown = calculateScoreExpansionOrderRisk(
    { items: loadedTools(1, 10) },
    [{ itemIndex: 0, additionalTokens: 100 }],
  );
  assert.ok(unknown.levels.every(({ status }) => status === "unknown"));

  const tied = calculateScoreExpansionOrderRisk(
    {
      items: [
        { kind: "skill", tokens: 100, loaded: true },
        { kind: "skill", tokens: 300, loaded: true },
      ],
      freeContext: 9_600,
    },
    [
      { itemIndex: 1, additionalTokens: 5_000 },
      { itemIndex: 0, additionalTokens: 5_000 },
    ],
  );
  assert.deepEqual(
    tied.levels[0].earliest.order.map(({ itemIndex }) => itemIndex),
    [0, 1],
  );

  const jump = calculateScoreExpansionOrderRisk(
    { items: loadedTools(1, 0), totalContext: 1_000, multiplier: 5 },
    [{ itemIndex: 0, additionalTokens: 1_500 }],
  );
  assert.equal(jump.levels[0].earliest.step, 1);
  assert.equal(jump.levels[1].earliest.step, 1);
  assert.equal(jump.levels[2].earliest.score.level, "strong-warning");
});

test("retains expansion validation", () => {
  const input = { items: loadedTools(2, 10), totalContext: 1_000 };
  assert.throws(
    () =>
      calculateScoreExpansionOrderRisk(input, [
        { itemIndex: 0, additionalTokens: 1 },
        { itemIndex: 0, additionalTokens: 2 },
      ]),
    /Each item may be expanded only once/,
  );
  assert.throws(
    () =>
      calculateScoreExpansionOrderRisk(input, [
        { itemIndex: 2, additionalTokens: 1 },
      ]),
    /itemIndex must be a valid index/,
  );
  assert.throws(
    () =>
      calculateScoreExpansionOrderRisk(input, [
        { itemIndex: 0, additionalTokens: -1 },
      ]),
    /additionalTokens must be a finite non-negative number/,
  );
});

test("handles zero multiplier and a half-up displayed boundary", () => {
  const zeroMultiplier = calculateScoreExpansionOrderRisk(
    { items: loadedTools(2, 0), totalContext: 100, multiplier: 0 },
    [
      { itemIndex: 0, additionalTokens: 10_000 },
      { itemIndex: 1, additionalTokens: 10_000 },
    ],
  );
  assert.ok(
    zeroMultiplier.levels.every(({ status }) => status === "impossible"),
  );

  const halfUp = calculateScoreExpansionOrderRisk(
    { items: loadedTools(1, 0), totalContext: 100 },
    [{ itemIndex: 0, additionalTokens: 9.78 }],
  );
  assert.equal(
    calculateLoadScore({
      items: [{ kind: "tool", tokens: 9.78, loaded: true }],
      totalContext: 100,
    }).display,
    "25",
  );
  assert.equal(halfUp.levels[0].earliest.step, 1);
  assert.equal(halfUp.levels[0].earliest.score.level, "warning");
});

test("scores each sorted order once for a long sequence with no crossing", () => {
  const count = 64;
  let tokenReads = 0;
  const items = Array.from({ length: count }, (_, index) => ({
    kind: "tool",
    loaded: true,
    get tokens() {
      tokenReads += 1;
      return index;
    },
  }));
  const result = calculateScoreExpansionOrderRisk(
    { items, totalContext: 1_000_000 },
    items.map((_, itemIndex) => ({ itemIndex, additionalTokens: 0 })),
  );
  assert.ok(result.levels.every(({ status }) => status === "impossible"));
  // Three complete scorer passes (input validation plus two sorted orders),
  // with a fixed number of baseline and scoring reads per item.
  assert.equal(tokenReads, 3 * count * count + 9 * count);
});
