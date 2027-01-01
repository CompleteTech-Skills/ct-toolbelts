import test from "node:test";
import assert from "node:assert/strict";
import { explainLoadScore } from "../packages/core/src/score-component-breakdown.ts";

const oneTool = (tokens) => [{ kind: "tool", tokens, loaded: true }];
const tools = (count, tokens) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
  }));

test("keeps context contribution when the percentage overflows or underflows", () => {
  for (const [multiplier, expected] of [
    [0, 0],
    [1e-307, 50],
  ]) {
    const result = explainLoadScore({
      items: oneTool(1e307),
      totalContext: 1,
      multiplier,
    });
    assert.equal(result.percentUsed, Infinity);
    assert.equal(result.contextContribution, expected);
    assert.ok(Number.isFinite(result.contextContribution));
  }

  const underflowed = explainLoadScore({
    items: oneTool(5e-324),
    totalContext: 1e308,
    multiplier: 1e308,
  });
  assert.equal(underflowed.percentUsed, 0);
  assert.equal(underflowed.contextContribution, 2.5e-322);
  assert.ok(Number.isFinite(underflowed.contextContribution));
});

test("keeps the context term when a tiny token input is scaled up", () => {
  const result = explainLoadScore({
    items: oneTool(1e-307),
    totalContext: 1,
    multiplier: 1e307,
  });
  assert.ok(Math.abs(result.percentUsed - 1e-305) <= Number.EPSILON * 1e-305);
  assert.equal(result.contextContribution, 50);
});

test("reports unknown capacity and uses resident aggregation", () => {
  const unknown = explainLoadScore({ items: oneTool(20) });
  assert.equal(unknown.contextContribution, null);
  assert.equal(unknown.percentUsed, null);

  const resident = explainLoadScore({
    items: [
      {
        kind: "tool",
        tokens: 900,
        loaded: true,
        resident: true,
        residentTokens: 500,
      },
    ],
    freeContext: 1_500,
  });
  assert.equal(resident.tokensUsed, 900);
  assert.equal(resident.contextCapacity, 2_000);
  assert.equal(resident.percentUsed, 45);
  assert.equal(resident.contextContribution, 112.5);
});

test("matches all five documented score examples", async (t) => {
  const examples = [
    [20, 900, { totalContext: 1_000_000 }, "14.5", "good"],
    [20, 300, { totalContext: 200_000 }, "17.5", "good"],
    [20, 900, { totalContext: 200_000 }, "32.5", "warning"],
    [20, 300, { freeContext: 32_000 }, "56.9", "slow-down"],
    [20, 900, { freeContext: 60_000 }, "85", "strong-warning"],
  ];
  for (const [count, size, context, display, level] of examples) {
    await t.test(display, () => {
      const result = explainLoadScore({
        items: tools(count, size),
        ...context,
      });
      assert.equal(result.score.display, display);
      assert.equal(result.score.level, level);
      assert.equal(result.contextContribution, (5 * result.percentUsed) / 2);
    });
  }
});
