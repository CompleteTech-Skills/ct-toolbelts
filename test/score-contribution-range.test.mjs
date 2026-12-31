import test from "node:test";
import assert from "node:assert/strict";
import { breakdownLoadScore } from "../packages/core/src/score-marginal-item-cost.ts";
import { explainLoadScore } from "../packages/core/src/score-component-breakdown.ts";

const closeTo = (actual, expected) =>
  assert.ok(
    Number.isFinite(actual) &&
      Math.abs(actual - expected) <= Math.abs(expected) * 1e-12,
    `${actual} is not finite and close to ${expected}`,
  );

const tools = (count, tokens) =>
  Array.from({ length: count }, () => ({ kind: "tool", tokens, loaded: true }));

test("per-item context shares stay finite when the direct product overflows", () => {
  const result = breakdownLoadScore({
    items: [{ kind: "skill", tokens: 1e307, loaded: true }],
    totalContext: 1e307,
    multiplier: 5,
  });

  assert.equal(result.rows[0].contextContribution, 250);
  assert.equal(result.rows[0].totalContribution, 250.5);
});

test("aggregate context term halves before multiplying large finite values", () => {
  const result = explainLoadScore({
    items: tools(1, 3e305),
    totalContext: 1e307,
    multiplier: 1e308,
  });

  closeTo(result.contextContribution, 1.5e308);
});

test("listed and omitted residents, retained items, and hidden definitions use counted tokens", () => {
  const result = breakdownLoadScore({
    items: [
      { kind: "skill", tokens: 20, loaded: false, inContext: true },
      { kind: "tool", tokens: 30, loaded: true, resident: true },
      { kind: "tool", tokens: 100, loaded: true, definitionInContext: false },
    ],
    freeContext: 70,
    residentTokens: 10,
    residentCount: 2,
    multiplier: 2.5,
  });

  assert.deepEqual(
    result.rows.map((row) => row.position),
    [0, 1, null],
  );
  assert.deepEqual(
    result.rows.map((row) => row.tokens),
    [20, 30, 10],
  );
  assert.deepEqual(
    result.rows.map((row) => row.contextCapacity),
    [110, 110, 110],
  );
  for (const [row, tokens, count] of [
    [result.rows[0], 20, 1],
    [result.rows[1], 30, 1],
    [result.rows[2], 10, 2],
  ]) {
    closeTo(row.contextContribution, (tokens / 110) * 2.5 * 50);
    closeTo(row.totalContribution, count / 2 + (tokens / 110) * 2.5 * 50);
  }
});

test("unknown and zero capacity keep context contributions unavailable", () => {
  for (const context of [{}, { totalContext: 0 }]) {
    const result = breakdownLoadScore({
      items: [{ kind: "skill", tokens: 1e307, loaded: true }],
      ...context,
    });
    assert.equal(result.rows[0].contextContribution, null);
    assert.equal(result.rows[0].totalContribution, null);
  }
});

test("the five documented loads retain their independently calculated finite terms", () => {
  const examples = [
    [tools(20, 900), { totalContext: 1_000_000 }, 14.5],
    [tools(20, 300), { totalContext: 200_000 }, 17.5],
    [tools(20, 900), { totalContext: 200_000 }, 32.5],
    [tools(20, 300), { freeContext: 32_000 }, 56.875],
    [tools(20, 900), { freeContext: 60_000 }, 85],
  ];

  for (const [items, context, expected] of examples) {
    const result = breakdownLoadScore({ items, ...context });
    const capacity = result.score.contextCapacity;
    assert.ok(capacity !== null && capacity > 0);
    for (const row of result.rows) {
      closeTo(row.contextContribution, (row.tokens / capacity) * 5 * 50);
    }
    const explanation = explainLoadScore({ items, ...context });
    closeTo(
      explanation.contextContribution,
      ((explanation.tokensUsed / capacity) * 100 * 5) / 2,
    );
    closeTo(
      result.rows.reduce((sum, row) => sum + row.totalContribution, 0),
      expected,
    );
    assert.equal(result.score.rawScore, expected);
  }
});

test("fractional multiplier aggregate and per-item terms use safe operation order", () => {
  const input = {
    items: [{ kind: "skill", tokens: 20.5, loaded: true }],
    totalContext: 100,
    multiplier: 2.5,
  };
  const row = breakdownLoadScore(input).rows[0];
  const aggregate = explainLoadScore(input);
  closeTo(row.contextContribution, (20.5 / 100) * 2.5 * 50);
  closeTo(aggregate.contextContribution, (2.5 * ((20.5 / 100) * 100)) / 2);
});
