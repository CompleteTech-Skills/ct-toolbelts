import test from "node:test";
import assert from "node:assert/strict";
import { explainLoadScore } from "../packages/core/src/score-component-breakdown.ts";

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

const examples = [
  [20, 900, { totalContext: 1_000_000 }, 18_000, 1_000_000, "14.5", "good"],
  [20, 300, { totalContext: 200_000 }, 6_000, 200_000, "17.5", "good"],
  [20, 900, { totalContext: 200_000 }, 18_000, 200_000, "32.5", "warning"],
  [20, 300, { freeContext: 32_000 }, 6_000, 32_000, "56.9", "slow-down"],
  [20, 900, { freeContext: 60_000 }, 18_000, 60_000, "85", "strong-warning"],
];

test("explains all five documented examples using calculateLoadScore outputs", async (t) => {
  for (const [
    count,
    size,
    context,
    tokens,
    capacity,
    display,
    level,
  ] of examples) {
    await t.test(display, () => {
      const result = explainLoadScore({
        items: loadedTools(count, size),
        ...context,
      });
      assert.equal(result.score.display, display);
      assert.equal(result.score.itemCount, count);
      assert.equal(result.itemCountContribution, count / 2);
      assert.equal(result.tokensUsed, tokens);
      assert.equal(result.contextCapacity, capacity);
      assert.equal(result.percentUsed, (tokens / capacity) * 100);
      assert.equal(result.contextContribution, (5 * result.percentUsed) / 2);
      assert.equal(result.score.level, level);
    });
  }
});

test("uses the score's authoritative display and level when components round differently", () => {
  const result = explainLoadScore({
    items: loadedTools(20, 300),
    freeContext: 32_000,
  });
  assert.equal(result.score.rawScore, 56.875);
  assert.equal(result.score.display, "56.9");
  assert.equal(result.score.level, "slow-down");
});

test("uses decimal multipliers and keeps hidden definitions out of counted items", () => {
  const result = explainLoadScore({
    items: [
      { kind: "skill", tokens: 40, loaded: true },
      { kind: "tool", tokens: 90, loaded: true, definitionInContext: false },
      { kind: "tool", tokens: 60, loaded: true, definitionInContext: true },
    ],
    totalContext: 1_000,
    multiplier: 2.25,
  });
  assert.equal(result.score.itemCount, 2);
  assert.equal(result.tokensUsed, 100);
  assert.equal(result.itemCountContribution, 1);
  assert.equal(result.percentUsed, 10);
  assert.equal(result.contextContribution, 11.25);
  assert.equal(result.score.rawScore, 12.25);
});

test("counts retained text and uses changed resident size for free-space capacity", () => {
  const result = explainLoadScore({
    items: [
      { kind: "skill", tokens: 120, loaded: false, inContext: true },
      {
        kind: "tool",
        tokens: 900,
        loaded: true,
        resident: true,
        residentTokens: 500,
      },
      { kind: "tool", tokens: 700, loaded: true, definitionInContext: false },
    ],
    freeContext: 1_500,
  });
  assert.equal(result.score.itemCount, 2);
  assert.equal(result.tokensUsed, 1_020);
  assert.equal(result.contextCapacity, 2_000);
  assert.equal(result.percentUsed, 51);
  assert.equal(result.itemCountContribution, 1);
  assert.equal(result.contextContribution, 127.5);
});

test("reports known count with unavailable context contribution for unknown or zero capacity", async (t) => {
  for (const context of [{}, { totalContext: 0 }]) {
    await t.test(JSON.stringify(context), () => {
      const result = explainLoadScore({
        items: loadedTools(3, 20),
        ...context,
      });
      assert.equal(result.score.itemCount, 3);
      assert.equal(result.tokensUsed, 60);
      assert.equal(result.itemCountContribution, 1.5);
      assert.equal(result.contextContribution, null);
      assert.equal(result.percentUsed, null);
      assert.equal(result.score.display, "unknown");
      assert.equal(result.score.level, null);
    });
  }
});
