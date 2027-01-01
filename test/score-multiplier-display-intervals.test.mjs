import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { compareLoadScoreMultiplierDisplayIntervals } from "../packages/core/src/score-multiplier-display-intervals.ts";

const levels = ["good", "warning", "slow-down", "strong-warning"];
const multipliers = [0, 0.0001, 5, 43.3, 100];

function tools(count, tokens) {
  return Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
  }));
}

test("groups sampled multipliers into explicit default warning levels", () => {
  const examples = [
    { items: tools(20, 900), totalContext: 1_000_000 },
    { items: tools(20, 300), totalContext: 200_000 },
    { items: tools(20, 900), totalContext: 200_000 },
    { items: tools(20, 300), totalContext: 32_000 },
    { items: tools(20, 900), freeContext: 60_000 },
  ];

  const expectedAtFive = [
    "good",
    "good",
    "warning",
    "slow-down",
    "strong-warning",
  ];
  for (const [index, input] of examples.entries()) {
    const result = compareLoadScoreMultiplierDisplayIntervals(
      input,
      multipliers,
    );
    assert.deepEqual(result.unknownMultipliers, []);
    assert.deepEqual(
      result.levels.map((entry) => entry.level),
      levels,
    );
    assert.ok(result.levels.find((entry) => entry.multipliers.includes(5)));
    assert.equal(
      calculateLoadScore({ ...input, multiplier: 5 }).level,
      expectedAtFive[index],
    );
    assert.deepEqual(
      result.levels.flatMap((entry) => entry.multipliers),
      multipliers,
    );
    for (const entry of result.levels) {
      assert.deepEqual(
        entry.multipliers,
        multipliers.filter(
          (multiplier) =>
            calculateLoadScore({ ...input, multiplier }).level === entry.level,
        ),
      );
    }
  }
});

test("samples both sides and exact half-up ties at attainable transitions", () => {
  const input = { items: tools(20, 100), totalContext: 1000 };
  const compared = compareLoadScoreMultiplierDisplayIntervals(
    input,
    [0.1494, 0.1495, 0.3994, 0.3995, 0.6494, 0.6495],
  );
  assert.deepEqual(
    compared.levels.map(({ level, multipliers: values }) => [level, values]),
    [
      ["good", [0.1494]],
      ["warning", [0.1495, 0.3994]],
      ["slow-down", [0.3995, 0.6494]],
      ["strong-warning", [0.6495]],
    ],
  );
});

test("uses scorer visibility and residency rules without double adding measured residents", () => {
  const items = [
    { kind: "skill", tokens: 100, loaded: false, inContext: true },
    { kind: "tool", tokens: 200, loaded: true, definitionInContext: false },
    {
      kind: "tool",
      tokens: 300,
      loaded: false,
      resident: true,
      residentTokens: 500,
    },
  ];
  const input = { items, freeContext: 500 };
  const result = compareLoadScoreMultiplierDisplayIntervals(input, [0, 1, 10]);
  assert.deepEqual(
    result.levels.flatMap(({ multipliers: values }) => values),
    [0, 1, 10],
  );
  assert.deepEqual(result.unknownMultipliers, []);
  for (const multiplier of [0, 1, 10]) {
    assert.equal(calculateLoadScore({ ...input, multiplier }).itemCount, 2);
    assert.equal(calculateLoadScore({ ...input, multiplier }).tokensUsed, 400);
    assert.equal(
      calculateLoadScore({ ...input, multiplier }).contextCapacity,
      1000,
    );
  }
});

test("reports skipped levels and separates unknown capacity from known empty load", () => {
  const skipped = compareLoadScoreMultiplierDisplayIntervals(
    { items: tools(100, 0), totalContext: 1000 },
    [0, 5, 100],
  );
  assert.deepEqual(
    skipped.levels.map(({ level, multipliers: values }) => [level, values]),
    [
      ["good", []],
      ["warning", []],
      ["slow-down", [0, 5, 100]],
      ["strong-warning", []],
    ],
  );

  const knownEmpty = compareLoadScoreMultiplierDisplayIntervals(
    { items: [], totalContext: 1000 },
    [0, 5],
  );
  assert.deepEqual(knownEmpty.levels[0].multipliers, [0, 5]);
  assert.deepEqual(knownEmpty.unknownMultipliers, []);

  const noTokenCost = compareLoadScoreMultiplierDisplayIntervals(
    { items: tools(20, 0), totalContext: 1000 },
    [0, 5, 100],
  );
  assert.deepEqual(noTokenCost.levels[0].multipliers, [0, 5, 100]);
  assert.deepEqual(
    noTokenCost.levels.slice(1).map(({ multipliers: values }) => values),
    [[], [], []],
  );

  const unknown = compareLoadScoreMultiplierDisplayIntervals(
    { items: [] },
    [0, 5],
  );
  assert.deepEqual(
    unknown.levels.map(({ multipliers: values }) => values),
    [[], [], [], []],
  );
  assert.deepEqual(unknown.unknownMultipliers, [0, 5]);
});

test("rejects invalid multiplier samples", () => {
  for (const multipliers of [[1, 1], [-1], [Number.NaN], [Infinity]]) {
    assert.throws(
      () =>
        compareLoadScoreMultiplierDisplayIntervals({ items: [] }, multipliers),
      RangeError,
    );
  }
  assert.deepEqual(
    compareLoadScoreMultiplierDisplayIntervals({ items: [] }, []).levels.map(
      ({ multipliers: values }) => values,
    ),
    [[], [], [], []],
  );
});
