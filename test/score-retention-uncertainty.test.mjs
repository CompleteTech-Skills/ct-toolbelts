import assert from "node:assert/strict";
import test from "node:test";
import { compareRetentionUncertainty } from "../packages/core/src/score-retention-uncertainty.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const tools = (count, tokens) =>
  Array.from({ length: count }, () => ({ kind: "tool", tokens, loaded: true }));

test("the five documented score examples remain unchanged with no uncertainty", () => {
  const examples = [
    [tools(20, 900), { totalContext: 1_000_000 }, "14.5"],
    [tools(20, 300), { totalContext: 200_000 }, "17.5"],
    [tools(20, 900), { totalContext: 200_000 }, "32.5"],
    [tools(20, 300), { freeContext: 32_000 }, "56.9"],
    [tools(20, 900), { freeContext: 60_000 }, "85"],
  ];
  for (const [items, context, display] of examples) {
    const result = compareRetentionUncertainty({ items, ...context });
    assert.equal(result.noneRetained.display, display);
    assert.deepEqual(result.allRetained, result.noneRetained);
    assert.equal(result.levelsDiffer, false);
  }
});

test("reports a half-up displayed level transition from uncertain retention", () => {
  const result = compareRetentionUncertainty({
    items: [...tools(49, 0), { kind: "tool", tokens: 0, loaded: false }],
    totalContext: 10_000,
    uncertainItemIndexes: [49],
  });
  assert.equal(result.noneRetained.display, "24.5");
  assert.equal(result.noneRetained.level, "good");
  assert.equal(result.allRetained.display, "25");
  assert.equal(result.allRetained.level, "warning");
  assert.equal(result.levelsDiffer, true);
});

test("keeps known retention and measured resident tokens when resident text expanded", () => {
  const input = {
    items: [
      {
        kind: "skill",
        tokens: 1_200,
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 200,
      },
      {
        kind: "tool",
        tokens: 400,
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: 300,
      },
      { kind: "tool", tokens: 700, loaded: false },
    ],
    freeContext: 8_000,
    uncertainItemIndexes: [2],
  };
  const result = compareRetentionUncertainty(input);
  assert.equal(result.noneRetained.tokensUsed, 1_200);
  assert.equal(result.allRetained.tokensUsed, 1_900);
  assert.equal(result.noneRetained.contextCapacity, 8_500);
  assert.equal(result.allRetained.contextCapacity, 8_500);
  assert.equal(result.noneRetained.itemCount, 1);
  assert.equal(result.allRetained.itemCount, 2);
});

test("preserves hidden tool definitions and custom multipliers at both endpoints", () => {
  const result = compareRetentionUncertainty({
    items: [
      { kind: "skill", tokens: 500, loaded: false, inContext: false },
      {
        kind: "tool",
        tokens: 900,
        loaded: false,
        inContext: false,
        definitionInContext: false,
      },
    ],
    totalContext: 1_000,
    multiplier: 2,
    uncertainItemIndexes: [0, 1],
  });
  assert.equal(result.noneRetained.itemCount, 0);
  assert.equal(result.allRetained.itemCount, 1);
  assert.equal(result.allRetained.tokensUsed, 500);
  assert.equal(result.allRetained.rawScore, 50.5);
  assert.equal(result.levelsDiffer, true);
});

test("unknown capacity remains unknown at both endpoints", () => {
  const result = compareRetentionUncertainty({
    items: [{ kind: "skill", tokens: 20, loaded: false, inContext: false }],
    uncertainItemIndexes: [0],
  });
  assert.equal(result.noneRetained.display, "unknown");
  assert.equal(result.allRetained.display, "unknown");
  assert.equal(result.noneRetained.level, null);
  assert.equal(result.allRetained.level, null);
  assert.equal(result.levelsDiffer, false);
});

test("rejects duplicate, invalid, active, and already-known retained selections", () => {
  const base = { items: [{ kind: "skill", tokens: 1, loaded: false }] };
  for (const uncertainItemIndexes of [[0, 0], [-1], [1], [0.5]]) {
    assert.throws(
      () => compareRetentionUncertainty({ ...base, uncertainItemIndexes }),
      RangeError,
    );
  }
  for (const item of [
    { kind: "skill", tokens: 1, loaded: true },
    { kind: "skill", tokens: 1, loaded: false, inContext: true },
    { kind: "skill", tokens: 1, loaded: false, resident: true },
  ]) {
    assert.throws(
      () =>
        compareRetentionUncertainty({
          items: [item],
          uncertainItemIndexes: [0],
        }),
      /must identify an unloaded item whose retention is unknown/,
    );
  }
});

test("all intermediate retention subsets stay within the endpoint bounds", () => {
  const input = {
    items: [
      { kind: "skill", tokens: 100, loaded: true },
      { kind: "tool", tokens: 80, loaded: false, inContext: false },
      { kind: "skill", tokens: 200, loaded: false, inContext: false },
      { kind: "tool", tokens: 50, loaded: false, inContext: false },
    ],
    totalContext: 2_000,
    uncertainItemIndexes: [1, 2, 3],
  };
  const bounds = compareRetentionUncertainty(input);
  const scores = [];
  for (let mask = 0; mask < 1 << input.uncertainItemIndexes.length; mask += 1) {
    const retained = new Set(
      input.uncertainItemIndexes.filter((_, bit) => mask & (1 << bit)),
    );
    scores.push(
      calculateLoadScore({
        ...input,
        items: input.items.map((item, index) =>
          input.uncertainItemIndexes.includes(index)
            ? { ...item, inContext: retained.has(index) }
            : item,
        ),
      }),
    );
  }
  for (const score of scores) {
    assert.ok(Number(score.display) >= Number(bounds.noneRetained.display));
    assert.ok(Number(score.display) <= Number(bounds.allRetained.display));
  }
});
