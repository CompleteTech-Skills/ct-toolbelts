import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { compareLoadScoreMultiplierDisplayIntervals } from "../packages/core/src/score-multiplier-display-intervals.ts";

const levels = ["good", "warning", "slow-down", "strong-warning"];

function tools(count, tokens) {
  return Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
  }));
}

function assertMatchesDirect(input, multipliers) {
  const result = compareLoadScoreMultiplierDisplayIntervals(input, multipliers);
  const expected = new Map(levels.map((level) => [level, []]));
  const unknown = [];
  for (const multiplier of [...multipliers].sort((a, b) => a - b)) {
    const level = calculateLoadScore({ ...input, multiplier }).level;
    if (level === null) unknown.push(multiplier);
    else expected.get(level).push(multiplier);
  }
  assert.deepEqual(result, {
    levels: levels.map((level) => ({
      level,
      multipliers: expected.get(level),
    })),
    unknownMultipliers: unknown,
  });
}

test("matches direct scoring for the five examples and boundary samples", () => {
  const examples = [
    { items: tools(20, 900), totalContext: 1_000_000 },
    { items: tools(20, 300), totalContext: 200_000 },
    { items: tools(20, 900), totalContext: 200_000 },
    { items: tools(20, 300), totalContext: 32_000 },
    { items: tools(20, 900), freeContext: 60_000 },
  ];
  const multipliers = [0, 0.0001, 5, 43.3, 100];
  for (const input of examples) assertMatchesDirect(input, multipliers);

  const crossingInput = { items: tools(20, 100), totalContext: 1000 };
  assertMatchesDirect(
    crossingInput,
    [0.1494, 0.1495, 0.3994, 0.3995, 0.6494, 0.6495],
  );
});

test("preserves unknown capacity, retained text, undisclosed tools, and skipped levels", () => {
  assertMatchesDirect({ items: tools(20, 900) }, [0, 1, 5, 100]);
  assertMatchesDirect(
    {
      items: [
        { kind: "skill", tokens: 100, loaded: false, inContext: true },
        { kind: "tool", tokens: 200, loaded: true, definitionInContext: false },
        {
          kind: "tool",
          tokens: 300,
          loaded: false,
          resident: true,
          residentTokens: 500,
        },
      ],
      freeContext: 500,
    },
    [0, 1, 10],
  );
  assertMatchesDirect(
    { items: tools(100, 0), totalContext: 1000 },
    [0, 5, 100],
  );
});

test("bounds item reads for many multiplier samples", () => {
  let reads = 0;
  const items = new Proxy(tools(512, 700), {
    get(target, property, receiver) {
      if (typeof property === "string" && /^(0|[1-9]\d*)$/.test(property))
        reads += 1;
      return Reflect.get(target, property, receiver);
    },
  });
  const multipliers = Array.from({ length: 4096 }, (_, index) => index / 20);
  const result = compareLoadScoreMultiplierDisplayIntervals(
    { items, totalContext: 100_000 },
    multipliers,
  );
  assert.equal(
    result.levels.reduce((sum, entry) => sum + entry.multipliers.length, 0),
    multipliers.length,
  );
  assert.ok(reads < 200_000, `expected bounded item reads, saw ${reads}`);
});
