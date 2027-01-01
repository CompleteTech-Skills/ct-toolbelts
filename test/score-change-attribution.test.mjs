import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { explainLoadScoreChange } from "../packages/core/src/score-change-attribution.ts";

function tools(count, tokens) {
  return Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
  }));
}

const EXAMPLES = [
  { items: tools(20, 900), totalContext: 1_000_000, display: "14.5" },
  { items: tools(20, 300), totalContext: 200_000, display: "17.5" },
  { items: tools(20, 900), totalContext: 200_000, display: "32.5" },
  { items: tools(20, 300), freeContext: 32_000, display: "56.9" },
  { items: tools(20, 900), freeContext: 60_000, display: "85" },
];

test("uses the scorer for all five documented endpoint examples", async (t) => {
  for (const [index, endpoint] of EXAMPLES.entries()) {
    await t.test(`example ${index + 1}: ${endpoint.display}`, () => {
      const result = explainLoadScoreChange(endpoint, endpoint);
      assert.equal(result.before.display, endpoint.display);
      assert.equal(result.after.display, endpoint.display);
      assert.deepEqual(
        result.components.map((part) => part.name),
        ["item-count", "occupied-tokens", "available-capacity", "multiplier"],
      );
      assert.ok(result.components.every((part) => part.delta === 0));
    });
  }
});

test("attributes load and capacity changes in order, even when display is unchanged", () => {
  const before = { items: tools(2, 100), totalContext: 1_000 };
  const after = { items: tools(3, 100), totalContext: 1_515.15 };
  const result = explainLoadScoreChange(before, after);

  assert.equal(result.before.display, result.after.display);
  assert.equal(result.components[0].delta, 0.5);
  assert.ok(result.components[1].delta > 0);
  assert.ok(result.components[2].delta < 0);
  assert.ok(
    Math.abs(result.components.reduce((sum, part) => sum + part.delta, 0)) <
      0.05,
  );
  assert.deepEqual(result.crossedLevels, []);
});

test("keeps a measured resident expansion in the free-space capacity calculation", () => {
  const before = {
    items: [
      {
        kind: "skill",
        tokens: 100,
        loaded: true,
        resident: true,
        residentTokens: 100,
      },
    ],
    freeContext: 900,
  };
  const after = {
    items: [
      {
        kind: "skill",
        tokens: 300,
        loaded: true,
        resident: true,
        residentTokens: 100,
      },
    ],
    freeContext: 900,
  };
  const result = explainLoadScoreChange(before, after);

  assert.equal(result.before.contextCapacity, 1_000);
  assert.equal(result.after.contextCapacity, 1_000);
  assert.equal(result.components[1].delta, 50);
  assert.equal(result.components[2].delta, 0);
});

test("attributes the multiplier last using the configured endpoint value", () => {
  const result = explainLoadScoreChange(
    { items: tools(1, 100), totalContext: 1_000, multiplier: 5 },
    { items: tools(1, 100), totalContext: 1_000, multiplier: 3 },
  );

  assert.deepEqual(
    result.components.map((part) => part.delta),
    [0, 0, 0, -10],
  );
  assert.equal(result.components[3].toScore, result.after.rawScore);
});

test("counts retained text after unload but excludes a hidden tool definition", () => {
  const before = {
    items: [
      { kind: "skill", tokens: 100, loaded: true },
      { kind: "tool", tokens: 500, loaded: true, definitionInContext: false },
    ],
    totalContext: 1_000,
  };
  const after = {
    items: [
      { kind: "skill", tokens: 100, loaded: false, inContext: true },
      { kind: "tool", tokens: 500, loaded: true, definitionInContext: false },
    ],
    totalContext: 1_000,
  };
  const result = explainLoadScoreChange(before, after);

  assert.equal(result.before.itemCount, 1);
  assert.equal(result.after.itemCount, 1);
  assert.equal(result.before.tokensUsed, 100);
  assert.equal(result.after.tokensUsed, 100);
  assert.deepEqual(
    result.components.map((part) => part.delta),
    [0, 0, 0, 0],
  );
});

test("keeps occupied tokens in the count stage when the last item is removed", () => {
  const result = explainLoadScoreChange(
    { items: tools(1, 100), totalContext: 1_000 },
    {
      items: tools(1, 100).map((item) => ({ ...item, loaded: false })),
      totalContext: 1_000,
    },
  );

  assert.equal(result.before.itemCount, 1);
  assert.equal(result.after.itemCount, 0);
  assert.deepEqual(
    result.components.map((part) => part.delta),
    [-0.5, -25, 0, 0],
  );
});

test("returns unavailable attribution components when either capacity is unknown", () => {
  const result = explainLoadScoreChange(
    { items: tools(1, 100), totalContext: 1_000 },
    { items: tools(2, 200) },
  );

  assert.equal(result.before.display, "25.5");
  assert.equal(result.after.display, "unknown");
  assert.ok(result.components.every((part) => part.delta === null));
  assert.deepEqual(result.crossedLevels, []);
});

test("reports level crossings from endpoint displays only", () => {
  const result = explainLoadScoreChange(
    { items: tools(1, 100), totalContext: 1_000 },
    { items: tools(2, 900), totalContext: 100 },
  );
  assert.equal(result.before.display, "25.5");
  assert.equal(result.after.display, "4501");
  assert.deepEqual(result.crossedLevels, ["slow-down", "strong-warning"]);
});

test("reports threshold levels crossed while the displayed score decreases", () => {
  const result = explainLoadScoreChange(
    { items: tools(1, 100), totalContext: 1_000 },
    { items: [], totalContext: 1_000 },
  );

  assert.equal(result.before.display, "25.5");
  assert.equal(result.after.display, "0");
  assert.deepEqual(result.crossedLevels, ["good"]);
});
