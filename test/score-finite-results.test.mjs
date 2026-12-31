import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateLoadScore,
  calculateResidentTokenTotal,
} from "../packages/core/src/load-score.ts";

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

test("preserves all five decision examples including 56.9", () => {
  const examples = [
    {
      input: { items: loadedTools(20, 900), totalContext: 1_000_000 },
      rawScore: 14.5,
      display: "14.5",
      level: "good",
    },
    {
      input: { items: loadedTools(20, 300), totalContext: 200_000 },
      rawScore: 17.5,
      display: "17.5",
      level: "good",
    },
    {
      input: { items: loadedTools(20, 900), totalContext: 200_000 },
      rawScore: 32.5,
      display: "32.5",
      level: "warning",
    },
    {
      input: { items: loadedTools(20, 300), freeContext: 32_000 },
      rawScore: 56.875,
      display: "56.9",
      level: "slow-down",
    },
    {
      input: { items: loadedTools(20, 900), freeContext: 60_000 },
      rawScore: 85,
      display: "85",
      level: "strong-warning",
    },
  ];

  for (const example of examples) {
    const score = calculateLoadScore(example.input);
    assert.equal(score.rawScore, example.rawScore);
    assert.equal(score.display, example.display);
    assert.equal(score.level, example.level);
  }
});

test("keeps very small ratios accurate instead of underflowing to zero", () => {
  const score = calculateLoadScore({
    items: [{ kind: "tool", tokens: 1e-322, loaded: true }],
    totalContext: 100,
    multiplier: 1e308,
  });

  assert.equal(Number.isFinite(score.percentUsed), true);
  assert.equal(score.percentUsed, 1e-322);
  assert.equal(Number.isFinite(score.rawScore), true);
  assert.equal(score.rawScore, 0.5 + 5e-15);

  const zeroItems = calculateLoadScore(
    {
      items: [{ kind: "tool", tokens: 1e-322, loaded: true }],
      totalContext: 100,
      multiplier: 1e308,
    },
    -1,
  );
  assert.equal(zeroItems.itemCount, 0);
  assert.equal(zeroItems.percentUsed, 1e-322);
  assert.equal(zeroItems.rawScore, 5e-15);
  assert.equal(zeroItems.display, "0");
  assert.equal(zeroItems.level, "good");

  const subnormal = calculateLoadScore({
    items: [{ kind: "skill", tokens: 5e-324, loaded: true }],
    totalContext: 10,
  });
  assert.equal(subnormal.percentUsed, 5e-323);
  assert.equal(subnormal.rawScore, 0.5);
  assert.equal(subnormal.display, "0.5");
});

test("keeps rawScore finite when large finite multipliers overflow before halving", () => {
  const atMax = calculateLoadScore({
    items: [{ kind: "tool", tokens: 2, loaded: true }],
    totalContext: 100,
    multiplier: Number.MAX_VALUE,
  });
  assert.equal(atMax.percentUsed, 2);
  assert.equal(Number.isFinite(atMax.rawScore), true);
  assert.equal(atMax.rawScore, Number.MAX_VALUE);
  assert.equal(atMax.level, "strong-warning");

  const halved = calculateLoadScore({
    items: [{ kind: "tool", tokens: 3e305, loaded: true }],
    totalContext: 1e307,
    multiplier: 1e308,
  });
  assert.equal(halved.percentUsed, 3);
  assert.equal(Number.isFinite(halved.rawScore), true);
  assert.equal(halved.rawScore, 1.5e308);
  assert.equal(halved.level, "strong-warning");
});

test("zero multiplier avoids NaN when percentage overflows", () => {
  const score = calculateLoadScore({
    items: [{ kind: "tool", tokens: 1e308, loaded: true }],
    totalContext: 1,
    multiplier: 0,
  });

  assert.equal(score.rawScore, 0.5);
  assert.equal(Number.isNaN(score.rawScore), false);
  assert.equal(score.display, "0.5");
  assert.equal(score.level, "good");
});

test("reports a finite rawScore and matching display after cancellation of scale", () => {
  const score = calculateLoadScore({
    items: [{ kind: "tool", tokens: 1e308, loaded: true }],
    totalContext: 1,
    multiplier: 1e-308,
  });

  assert.equal(Number.isFinite(score.rawScore), true);
  assert.equal(score.rawScore, 50.5);
  assert.equal(score.display, "50.5");
  assert.equal(score.level, "slow-down");
});

test("reports a RangeError for unrepresentable token and capacity totals", () => {
  assert.throws(
    () =>
      calculateLoadScore({
        items: [
          { kind: "tool", tokens: Number.MAX_VALUE, loaded: true },
          { kind: "tool", tokens: Number.MAX_VALUE, loaded: true },
        ],
        totalContext: 1,
      }),
    {
      name: "RangeError",
      message: /tokensUsed/,
    },
  );

  assert.throws(
    () =>
      calculateLoadScore({
        items: [
          {
            kind: "tool",
            tokens: 1,
            loaded: true,
            resident: true,
            residentTokens: Number.MAX_VALUE,
          },
        ],
        freeContext: Number.MAX_VALUE,
      }),
    {
      name: "RangeError",
      message: /contextCapacity/,
    },
  );

  assert.throws(
    () =>
      calculateResidentTokenTotal({
        items: [
          {
            kind: "skill",
            tokens: Number.MAX_VALUE,
            loaded: false,
            resident: true,
          },
        ],
        residentTokens: Number.MAX_VALUE,
        residentCount: 1,
      }),
    {
      name: "RangeError",
      message: /residentTokens/,
    },
  );

  // Unknown context still rejects an unrepresentable tokensUsed total.
  assert.throws(
    () =>
      calculateLoadScore({
        items: [
          { kind: "tool", tokens: Number.MAX_VALUE, loaded: true },
          { kind: "tool", tokens: Number.MAX_VALUE, loaded: true },
        ],
      }),
    {
      name: "RangeError",
      message: /tokensUsed/,
    },
  );
});

test("preserves free space plus measured residents, half-up display, levels, and unknown context", () => {
  const withResidents = calculateLoadScore({
    items: [
      { kind: "skill", tokens: 300, loaded: false, resident: true },
      {
        kind: "tool",
        tokens: 500,
        loaded: true,
        resident: true,
        residentTokens: 400,
      },
      { kind: "tool", tokens: 5_200, loaded: true },
    ],
    freeContext: 31_300,
  });
  assert.equal(withResidents.itemCount, 3);
  assert.equal(withResidents.tokensUsed, 6_000);
  assert.equal(withResidents.contextCapacity, 32_000);
  assert.equal(withResidents.percentUsed, 18.75);
  assert.equal(withResidents.rawScore, 48.375);
  assert.equal(withResidents.display, "48.4");
  assert.equal(withResidents.level, "warning");

  const unknown = calculateLoadScore({
    items: loadedTools(1, 100),
  });
  assert.equal(unknown.contextCapacity, null);
  assert.equal(unknown.percentUsed, null);
  assert.equal(unknown.rawScore, null);
  assert.equal(unknown.display, "unknown");
  assert.equal(unknown.level, null);
});
