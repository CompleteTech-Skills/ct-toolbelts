import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

function scaleInput(input, factor) {
  return {
    ...input,
    ...(input.totalContext === undefined
      ? {}
      : { totalContext: input.totalContext * factor }),
    ...(input.freeContext === undefined
      ? {}
      : { freeContext: input.freeContext * factor }),
    ...(input.residentTokens === undefined
      ? {}
      : { residentTokens: input.residentTokens * factor }),
    items: input.items.map((item) => ({
      ...item,
      tokens: item.tokens * factor,
      ...(item.residentTokens === undefined
        ? {}
        : { residentTokens: item.residentTokens * factor }),
    })),
  };
}

function assertClose(actual, expected, label) {
  assert.ok(
    Math.abs(actual - expected) <= 1e-12,
    `${label}: expected ${expected}, received ${actual}`,
  );
}

function assertScaleInvariant(input, factor, expected) {
  const baseline = calculateLoadScore(input);
  assert.equal(baseline.rawScore, expected.rawScore);
  assert.equal(baseline.display, expected.display);
  assert.equal(baseline.level, expected.level);

  const scaled = calculateLoadScore(scaleInput(input, factor));
  assertClose(scaled.percentUsed, baseline.percentUsed, "percentUsed");
  assertClose(scaled.rawScore, baseline.rawScore, "rawScore");
  assert.equal(scaled.display, baseline.display);
  assert.equal(scaled.level, baseline.level);
}

test("unit scaling preserves every documented load score example", async (t) => {
  const examples = [
    {
      name: "20 tools of 900 tokens in a 1M window",
      input: { items: loadedTools(20, 900), totalContext: 1_000_000 },
      rawScore: 14.5,
      display: "14.5",
      level: "good",
    },
    {
      name: "20 tools of 300 tokens in a 200K window",
      input: { items: loadedTools(20, 300), totalContext: 200_000 },
      rawScore: 17.5,
      display: "17.5",
      level: "good",
    },
    {
      name: "20 tools of 900 tokens in a 200K window",
      input: { items: loadedTools(20, 900), totalContext: 200_000 },
      rawScore: 32.5,
      display: "32.5",
      level: "warning",
    },
    {
      name: "20 tools of 300 tokens with 32K free later",
      input: { items: loadedTools(20, 300), freeContext: 32_000 },
      rawScore: 56.875,
      display: "56.9",
      level: "slow-down",
    },
    {
      name: "20 tools of 900 tokens with 60K free later",
      input: { items: loadedTools(20, 900), freeContext: 60_000 },
      rawScore: 85,
      display: "85",
      level: "strong-warning",
    },
  ];

  for (const example of examples) {
    await t.test(example.name, () => {
      assertScaleInvariant(example.input, 7, example);
    });
  }
});

test("scaling measured residents and expanded skills preserves a mixed score", () => {
  const input = {
    items: [
      {
        kind: "tool",
        tokens: 240,
        loaded: false,
        resident: true,
        inContext: true,
        residentTokens: 180,
      },
      { kind: "skill", tokens: 360, loaded: false, inContext: true },
      { kind: "skill", tokens: 120, loaded: true },
      {
        kind: "tool",
        tokens: 900,
        loaded: true,
        definitionInContext: false,
      },
      {
        kind: "tool",
        tokens: 600,
        loaded: false,
        definitionInContext: false,
      },
    ],
    freeContext: 2_820,
    multiplier: 3.5,
  };

  assertScaleInvariant(input, 11, {
    rawScore: (3 + 3.5 * ((240 + 360 + 120) / (2_820 + 180)) * 100) / 2,
    display: "43.5",
    level: "warning",
  });
});

test("unknown and zero capacity remain separate unscored controls", () => {
  const items = loadedTools(2, 300);
  const unknown = calculateLoadScore({ items });
  assert.equal(unknown.contextCapacity, null);
  assert.equal(unknown.percentUsed, null);
  assert.equal(unknown.rawScore, null);
  assert.equal(unknown.display, "unknown");
  assert.equal(unknown.level, null);

  const zero = calculateLoadScore({ items, freeContext: 0 });
  assert.equal(zero.contextCapacity, 0);
  assert.equal(zero.percentUsed, null);
  assert.equal(zero.rawScore, null);
  assert.equal(zero.display, "unknown");
  assert.equal(zero.level, null);
});
