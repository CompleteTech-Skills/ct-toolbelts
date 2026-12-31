import test from "node:test";
import assert from "node:assert/strict";
import { breakdownLoadScore } from "../packages/core/src/score-marginal-item-cost.ts";

const tools = (count, tokens) =>
  Array.from({ length: count }, () => ({ kind: "tool", tokens, loaded: true }));
const closeTo = (actual, expected) =>
  assert.ok(
    Math.abs(actual - expected) < 1e-10,
    `${actual} is not close to ${expected}`,
  );

test("rows reconcile to calculateLoadScore for the five documented loads", () => {
  const cases = [
    [tools(20, 900), { totalContext: 1_000_000 }, 14.5],
    [tools(20, 300), { totalContext: 200_000 }, 17.5],
    [tools(20, 900), { totalContext: 200_000 }, 32.5],
    [tools(20, 300), { freeContext: 32_000 }, 56.875],
    [tools(20, 900), { freeContext: 60_000 }, 85],
  ];

  for (const [items, context, expected] of cases) {
    const result = breakdownLoadScore({ items, ...context });
    assert.equal(result.score.rawScore, expected);
    closeTo(
      result.rows.reduce((sum, row) => sum + row.totalContribution, 0),
      expected,
    );
    assert.ok(result.rows.every((row) => row.itemCountContribution === 0.5));
  }
});

test("uses fractional multipliers and keeps omitted residents in an aggregate row", () => {
  const result = breakdownLoadScore({
    items: [
      { kind: "skill", tokens: 20.5, loaded: true, resident: true },
      { kind: "tool", tokens: 15, loaded: true },
    ],
    freeContext: 40,
    residentTokens: 10.5,
    residentCount: 2,
    multiplier: 2.5,
  });
  assert.deepEqual(
    result.rows.map(
      ({ position, itemCountContribution, contextContribution }) => ({
        position,
        itemCountContribution,
        contextContribution,
      }),
    ),
    [
      {
        position: 0,
        itemCountContribution: 0.5,
        contextContribution: (2.5 * 50 * 20.5) / 71,
      },
      {
        position: 1,
        itemCountContribution: 0.5,
        contextContribution: (2.5 * 50 * 15) / 71,
      },
      {
        position: null,
        itemCountContribution: 1,
        contextContribution: (2.5 * 50 * 10.5) / 71,
      },
    ],
  );
  assert.equal(result.score.contextCapacity, 71);
  closeTo(result.score.rawScore, 2 + (2.5 * 50 * 46) / 71);
});

test("excludes hidden definitions and uncounted items while preserving input positions", () => {
  const result = breakdownLoadScore({
    items: [
      { kind: "tool", tokens: 0, loaded: true },
      { kind: "tool", tokens: 100, loaded: true, definitionInContext: false },
      { kind: "skill", tokens: 50, loaded: false },
      { kind: "skill", tokens: 25, loaded: false, inContext: true },
    ],
    totalContext: 1_000,
  });
  assert.deepEqual(
    result.rows.map((row) => row.position),
    [0, 3],
  );
  assert.equal(result.rows[0].contextContribution, 0);
  assert.equal(result.score.rawScore, 7.25);
});

test("keeps resident measurement capacity fixed across later item rows", () => {
  const result = breakdownLoadScore({
    items: [
      { kind: "tool", tokens: 30, loaded: true, resident: true },
      { kind: "tool", tokens: 20, loaded: true },
    ],
    freeContext: 70,
  });
  assert.equal(result.score.contextCapacity, 100);
  assert.deepEqual(
    result.rows.map((row) => row.contextCapacity),
    [100, 100],
  );
  assert.equal(result.score.tokensUsed, 50);
});

test("returns unknown context shares when capacity is unavailable", () => {
  const result = breakdownLoadScore({
    items: [{ kind: "skill", tokens: 12, loaded: true }],
  });
  assert.equal(result.score.rawScore, null);
  assert.equal(result.rows[0].itemCountContribution, 0.5);
  assert.equal(result.rows[0].contextContribution, null);
  assert.equal(result.rows[0].totalContribution, null);
});

test("rounding rows before adding can cross a displayed score boundary", () => {
  const result = breakdownLoadScore({
    items: tools(2, 239.2),
    totalContext: 5_000,
  });
  closeTo(result.score.rawScore, 24.92);
  assert.equal(result.score.display, "24.9");
  assert.ok(result.rows.every((row) => row.totalContribution === 12.46));
  assert.equal(
    result.rows.reduce(
      (sum, row) => sum + Number(row.totalContribution.toFixed(1)),
      0,
    ),
    25,
  );
});
