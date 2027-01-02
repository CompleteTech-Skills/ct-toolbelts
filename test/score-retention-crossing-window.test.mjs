import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateRetentionCrossingWindow } from "../packages/core/src/score-retention-crossing-window.ts";

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  definitionInContext: true,
  ...extra,
});

function directCrossings(initial, groups, retainedIndexes = []) {
  const retained = new Set(retainedIndexes);
  const items = initial.items.map((item, index) =>
    retained.has(index)
      ? {
          ...item,
          inContext: true,
          ...(item.resident && item.residentTokens === undefined
            ? {
                residentTokens:
                  item.kind === "tool" && item.definitionInContext === false
                    ? 0
                    : item.tokens,
              }
            : {}),
        }
      : item,
  );
  const scores = [calculateLoadScore({ ...initial, items })];
  for (const group of groups) {
    for (const item of group) items.push({ ...item, resident: false });
    scores.push(calculateLoadScore({ ...initial, items }));
  }
  const thresholdLevels = ["warning", "slow-down", "strong-warning"];
  return Object.fromEntries(
    ["warning", "slowDown", "strongWarning"].map((key, index) => {
      const levelIndex = ["good", ...thresholdLevels];
      const threshold = index + 1;
      const step = scores.findIndex(
        (score) =>
          score.level !== null && levelIndex.indexOf(score.level) >= threshold,
      );
      if (step === -1) {
        return [
          key,
          scores.some((score) => score.level === null)
            ? { status: "unknown" }
            : { status: "never" },
        ];
      }
      return [
        key,
        step === 0 ? { status: "initial" } : { status: "step", step },
      ];
    }),
  );
}

test("matches direct prefix calculations for all five documented score examples", () => {
  const examples = [
    {
      totalContext: 1_000_000,
      tokens: 900,
      reached: ["never", "never", "never"],
    },
    {
      totalContext: 200_000,
      tokens: 300,
      reached: ["never", "never", "never"],
    },
    { totalContext: 200_000, tokens: 900, reached: ["step", "never", "never"] },
    { totalContext: 32_000, tokens: 300, reached: ["step", "step", "never"] },
    { freeContext: 60_000, tokens: 900, reached: ["step", "step", "step"] },
  ];

  for (const example of examples) {
    const initial = { items: [], ...example };
    const groups = [
      Array.from({ length: 7 }, () => tool(example.tokens)),
      Array.from({ length: 13 }, () => tool(example.tokens)),
    ];
    const actual = calculateRetentionCrossingWindow({ initial, groups });
    const expected = directCrossings(initial, groups);
    assert.deepEqual(actual.noneRetained, expected);
    assert.deepEqual(actual.allRetained, expected);
    assert.deepEqual(
      [
        actual.noneRetained.warning.status,
        actual.noneRetained.slowDown.status,
        actual.noneRetained.strongWarning.status,
      ],
      example.reached,
    );
  }
});

test("compares both retention assumptions while preserving measured residents and hidden definitions", () => {
  const initial = {
    items: [
      {
        kind: "skill",
        tokens: 1_200,
        loaded: false,
        resident: true,
        residentTokens: 200,
      },
      {
        kind: "tool",
        tokens: 900,
        loaded: false,
        definitionInContext: false,
      },
      { kind: "skill", tokens: 100, loaded: false },
    ],
    freeContext: 8_000,
    uncertainItemIndexes: [1, 2],
  };
  const groups = [[tool(600, { definitionInContext: false })], [tool(500)]];
  const actual = calculateRetentionCrossingWindow({ initial, groups });
  assert.deepEqual(actual.noneRetained, directCrossings(initial, groups));
  assert.deepEqual(
    actual.allRetained,
    directCrossings(initial, groups, [1, 2]),
  );
});

test("uses half-up displayed boundaries for first crossings", () => {
  const result = calculateRetentionCrossingWindow({
    initial: {
      items: [tool(9_780)],
      totalContext: 100_000,
      uncertainItemIndexes: [],
    },
    groups: [[tool(16)]],
  });
  assert.deepEqual(result.noneRetained, {
    warning: { status: "initial" },
    slowDown: { status: "never" },
    strongWarning: { status: "never" },
  });
  assert.deepEqual(result.allRetained, result.noneRetained);
});

test("supports custom multipliers and empty groups", () => {
  const result = calculateRetentionCrossingWindow({
    initial: { items: [], totalContext: 10_000, multiplier: 10 },
    groups: [],
  });
  assert.deepEqual(result, {
    noneRetained: {
      warning: { status: "never" },
      slowDown: { status: "never" },
      strongWarning: { status: "never" },
    },
    allRetained: {
      warning: { status: "never" },
      slowDown: { status: "never" },
      strongWarning: { status: "never" },
    },
  });
});

test("distinguishes initially reached, never reached, and unknown context", () => {
  const initial = { items: [tool(9_780)], totalContext: 100_000 };
  const unknown = { items: [] };
  assert.deepEqual(
    calculateRetentionCrossingWindow({ initial, groups: [] }).noneRetained,
    {
      warning: { status: "initial" },
      slowDown: { status: "never" },
      strongWarning: { status: "never" },
    },
  );
  assert.deepEqual(
    calculateRetentionCrossingWindow({
      initial: unknown,
      groups: [[tool(1_000)]],
    }).allRetained,
    {
      warning: { status: "unknown" },
      slowDown: { status: "unknown" },
      strongWarning: { status: "unknown" },
    },
  );
});

test("reports when only one retention scenario reaches strong warning", () => {
  const result = calculateRetentionCrossingWindow({
    initial: {
      items: [{ kind: "skill", tokens: 1_000, loaded: false }],
      totalContext: 1_000,
      uncertainItemIndexes: [0],
    },
    groups: [Array.from({ length: 15 }, () => tool(0))],
  });
  assert.equal(result.noneRetained.strongWarning.status, "never");
  assert.deepEqual(result.allRetained.strongWarning, { status: "initial" });
});
