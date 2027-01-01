import assert from "node:assert/strict";
import test from "node:test";
import {
  addDecimalNumbers,
  calculateLoadScore,
} from "../packages/core/src/load-score.ts";
import { calculateScoreJointExpansion } from "../packages/core/src/score-joint-expansion.ts";
import { calculateScoreExpansionOrderRisk } from "../packages/core/src/score-expansion-order-risk.ts";

const LEVELS = ["good", "warning", "slow-down", "strong-warning"];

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
  const rank = LEVELS.indexOf(target);
  for (let step = 1; step <= order.length; step += 1) {
    const score = calculateScoreJointExpansion(
      input,
      order.slice(0, step),
    ).finalScore;
    if (score.level !== null && LEVELS.indexOf(score.level) >= rank) {
      return { step, score };
    }
  }
  return null;
}

function assertMatchesAllPermutations(input, expansions) {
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
      assert.equal(
        witness.score.contextCapacity,
        result.baseline.contextCapacity,
      );
    }
  }

  return result;
}

test("separates equal requested growth across a half-up boundary", () => {
  const input = {
    items: [
      { kind: "tool", tokens: 9007199254740992, loaded: true, resident: true },
      { kind: "tool", tokens: 0, loaded: true, resident: true },
    ],
    freeContext: 1,
    multiplier: 0.479,
  };
  const expansions = [
    { itemIndex: 0, additionalTokens: 1 },
    { itemIndex: 1, additionalTokens: 1 },
  ];

  // Equal requested growth (1) produces different effective growth (0 vs 1).
  assert.equal(addDecimalNumbers(9007199254740992, 1), 9007199254740992);
  assert.equal(addDecimalNumbers(0, 1), 1);

  const result = assertMatchesAllPermutations(input, expansions);
  assert.equal(result.baseline.display, "24.9");
  assert.equal(result.baseline.level, "good");

  const warning = result.levels.find(({ level }) => level === "warning");
  assert.equal(warning.status, "possible");
  assert.equal(warning.earliest.step, 1);
  assert.equal(warning.earliest.score.display, "25");
  assert.equal(warning.earliest.score.level, "warning");
  assert.deepEqual(
    warning.earliest.order.map(({ itemIndex }) => itemIndex),
    [1, 0],
  );
  assert.equal(warning.latest.step, 2);
  assert.equal(warning.latest.score.display, "25");
  assert.deepEqual(
    warning.latest.order.map(({ itemIndex }) => itemIndex),
    [0, 1],
  );
});

test("orders three items with equal requested growth by representable effective growth", () => {
  const input = {
    items: [
      { kind: "tool", tokens: 9007199254740992, loaded: true, resident: true },
      { kind: "tool", tokens: 9007199254740994, loaded: true, resident: true },
      { kind: "tool", tokens: 0, loaded: true, resident: true },
    ],
    freeContext: 2,
    multiplier: 0.469,
  };
  const expansions = [
    { itemIndex: 0, additionalTokens: 1 },
    { itemIndex: 1, additionalTokens: 1 },
    { itemIndex: 2, additionalTokens: 1 },
  ];

  // Effective growths: item 0 -> 0, item 2 -> 1, item 1 -> 2 (ties-to-even).
  assert.equal(addDecimalNumbers(9007199254740992, 1), 9007199254740992);
  assert.equal(addDecimalNumbers(9007199254740994, 1), 9007199254740996);
  assert.equal(addDecimalNumbers(0, 1), 1);

  const result = assertMatchesAllPermutations(input, expansions);
  assert.equal(result.baseline.display, "24.9");
  assert.equal(result.baseline.level, "good");

  const warning = result.levels.find(({ level }) => level === "warning");
  assert.equal(warning.status, "possible");
  assert.equal(warning.earliest.step, 1);
  assert.deepEqual(
    warning.earliest.order.map(({ itemIndex }) => itemIndex),
    [1, 2, 0],
  );
  assert.equal(warning.earliest.score.display, "25");
  assert.equal(warning.latest.step, 3);
  assert.deepEqual(
    warning.latest.order.map(({ itemIndex }) => itemIndex),
    [0, 2, 1],
  );
  assert.equal(warning.latest.score.display, "25");
});

test("reverses order when smaller requested growth yields larger effective growth", () => {
  const input = {
    items: [
      { kind: "tool", tokens: 9007199254740992, loaded: true, resident: true },
      { kind: "tool", tokens: 0, loaded: true, resident: true },
    ],
    freeContext: 0.5,
    multiplier: 0.479,
  };
  const expansions = [
    { itemIndex: 0, additionalTokens: 1 },
    { itemIndex: 1, additionalTokens: 0.5 },
  ];

  // Item 0 requests more (1 > 0.5) but gains less (0 < 0.5).
  assert.equal(addDecimalNumbers(9007199254740992, 1), 9007199254740992);
  assert.equal(addDecimalNumbers(0, 0.5), 0.5);

  const result = assertMatchesAllPermutations(input, expansions);
  const warning = result.levels.find(({ level }) => level === "warning");
  assert.equal(warning.status, "possible");
  assert.equal(warning.earliest.step, 1);
  assert.deepEqual(
    warning.earliest.order.map(({ itemIndex }) => itemIndex),
    [1, 0],
  );
  assert.equal(warning.latest.step, 2);
  assert.deepEqual(
    warning.latest.order.map(({ itemIndex }) => itemIndex),
    [0, 1],
  );
});

test("keeps decimal half-up crossings exact and matches all permutations", () => {
  const input = {
    items: [
      { kind: "skill", tokens: 0.1, loaded: true },
      { kind: "tool", tokens: 0.2, loaded: true },
      { kind: "skill", tokens: 0.3, loaded: true },
    ],
    totalContext: 1000,
    multiplier: 469,
  };
  const expansions = [
    { itemIndex: 0, additionalTokens: 0.7 },
    { itemIndex: 1, additionalTokens: 0.1 },
    { itemIndex: 2, additionalTokens: 0.4 },
  ];

  const result = assertMatchesAllPermutations(input, expansions);
  assert.equal(result.baseline.display, "15.6");
  assert.equal(result.baseline.level, "good");
});

test("preserves stable item-index ties when effective growth is equal", () => {
  const input = {
    items: [
      { kind: "tool", tokens: 9007199254740992, loaded: true, resident: true },
      { kind: "tool", tokens: 9007199254740992, loaded: true, resident: true },
      { kind: "tool", tokens: 0, loaded: true, resident: true },
    ],
    freeContext: 1,
    multiplier: 0.469,
  };
  const expansions = [
    { itemIndex: 2, additionalTokens: 1 },
    { itemIndex: 1, additionalTokens: 0.9 },
    { itemIndex: 0, additionalTokens: 0.5 },
  ];

  // Items 0 and 1 both have effective growth 0 despite different requested growth.
  assert.equal(addDecimalNumbers(9007199254740992, 0.5), 9007199254740992);
  assert.equal(addDecimalNumbers(9007199254740992, 0.9), 9007199254740992);

  const result = assertMatchesAllPermutations(input, expansions);
  const warning = result.levels.find(({ level }) => level === "warning");
  assert.equal(warning.status, "possible");
  assert.deepEqual(
    warning.earliest.order.map(({ itemIndex }) => itemIndex),
    [2, 0, 1],
  );
  assert.deepEqual(
    warning.latest.order.map(({ itemIndex }) => itemIndex),
    [0, 1, 2],
  );
});

test("returns unknown bounds when context capacity is missing", () => {
  const result = calculateScoreExpansionOrderRisk(
    {
      items: [
        { kind: "tool", tokens: 9007199254740992, loaded: true },
        { kind: "tool", tokens: 0, loaded: true },
      ],
    },
    [
      { itemIndex: 0, additionalTokens: 1 },
      { itemIndex: 1, additionalTokens: 1 },
    ],
  );
  assert.equal(result.baseline.display, "unknown");
  assert.equal(result.baseline.level, null);
  assert.ok(result.levels.every(({ status }) => status === "unknown"));
  assert.ok(
    result.levels.every(
      ({ earliest, latest }) => earliest === null && latest === null,
    ),
  );
});

test("retains all five documented baselines and fixed measured capacity", () => {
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
