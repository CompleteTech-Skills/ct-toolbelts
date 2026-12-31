import test from "node:test";
import assert from "node:assert/strict";
import { breakdownLoadScore } from "../packages/core/src/score-marginal-item-cost.ts";
import { calculateScoreRoundingResiduals } from "../packages/core/src/score-rounding-residuals.ts";

const tools = (count, tokens) =>
  Array.from({ length: count }, () => ({ kind: "tool", tokens, loaded: true }));

test("reports residuals for the five documented loads", () => {
  const examples = [
    [tools(20, 900), { totalContext: 1_000_000 }, 145, 140, -5],
    [tools(20, 300), { totalContext: 200_000 }, 175, 180, 5],
    [tools(20, 900), { totalContext: 200_000 }, 325, 320, -5],
    [tools(20, 300), { freeContext: 32_000 }, 569, 560, -9],
    [tools(20, 900), { freeContext: 60_000 }, 850, 860, 10],
  ];

  for (const [items, context, authoritative, rows, difference] of examples) {
    const result = calculateScoreRoundingResiduals({ items, ...context });
    assert.deepEqual(result, {
      roundedRowsTenths: rows,
      authoritativeTotalTenths: authoritative,
      differenceTenths: difference,
    });
  }
});

test("handles repeated half ties with residuals in both directions", () => {
  const upward = calculateScoreRoundingResiduals({
    items: tools(2, 19),
    totalContext: 1_000,
    multiplier: 1,
  });
  assert.deepEqual(upward, {
    roundedRowsTenths: 30,
    authoritativeTotalTenths: 29,
    differenceTenths: 1,
  });

  const downward = calculateScoreRoundingResiduals({
    items: [{ kind: "skill", tokens: 15, loaded: true }, ...tools(11, 14.2)],
    totalContext: 1_000,
    multiplier: 1,
  });
  assert.deepEqual(downward, {
    roundedRowsTenths: 145,
    authoritativeTotalTenths: 146,
    differenceTenths: -1,
  });
});

test("rounds a row from exact inputs at a floating-point half-tenth", () => {
  assert.deepEqual(
    calculateScoreRoundingResiduals({
      items: [{ kind: "tool", tokens: 300, loaded: true }],
      totalContext: 10_000,
      multiplier: 2.3,
    }),
    {
      roundedRowsTenths: 40,
      authoritativeTotalTenths: 40,
      differenceTenths: 0,
    },
  );
});

test("uses custom multipliers and keeps omitted residents as one rounded row", () => {
  const result = calculateScoreRoundingResiduals({
    items: [
      { kind: "skill", tokens: 20.5, loaded: true, resident: true },
      { kind: "tool", tokens: 15, loaded: true },
    ],
    freeContext: 40,
    residentTokens: 10.5,
    residentCount: 2,
    multiplier: 2.5,
  });
  const before = breakdownLoadScore({
    items: [
      { kind: "skill", tokens: 20.5, loaded: true, resident: true },
      { kind: "tool", tokens: 15, loaded: true },
    ],
    freeContext: 40,
    residentTokens: 10.5,
    residentCount: 2,
    multiplier: 2.5,
  });
  assert.equal(result.roundedRowsTenths, 830);
  assert.equal(result.authoritativeTotalTenths, 830);
  assert.equal(result.differenceTenths, 0);
  assert.deepEqual(
    before.rows.map((row) => row.position),
    [0, 1, null],
  );
  assert.equal(before.rows.at(-1).tokens, 10.5);
});

test("excludes hidden definitions and uncounted items, but counts retained text", () => {
  const result = calculateScoreRoundingResiduals({
    items: [
      { kind: "tool", tokens: 90, loaded: true, definitionInContext: false },
      { kind: "skill", tokens: 20, loaded: false },
      { kind: "skill", tokens: 15, loaded: false, inContext: true },
    ],
    totalContext: 1_000,
    multiplier: 2,
  });
  assert.deepEqual(result, {
    roundedRowsTenths: 20,
    authoritativeTotalTenths: 20,
    differenceTenths: 0,
  });
});

test("uses free space plus measured residents and preserves score and row order", () => {
  const input = {
    items: [
      { kind: "tool", tokens: 30, loaded: true, resident: true },
      { kind: "skill", tokens: 20, loaded: false, inContext: true },
      { kind: "tool", tokens: 500, loaded: true, definitionInContext: false },
      { kind: "tool", tokens: 10, loaded: true },
    ],
    freeContext: 70,
  };
  const before = breakdownLoadScore(input);
  calculateScoreRoundingResiduals(input);
  const after = breakdownLoadScore(input);
  assert.deepEqual(after, before);
  assert.deepEqual(
    after.rows.map((row) => row.position),
    [0, 1, 3],
  );
  assert.equal(after.score.contextCapacity, 100);
});

test("returns unknown residuals when capacity is unknown or zero", () => {
  for (const context of [{}, { totalContext: 0 }]) {
    assert.deepEqual(
      calculateScoreRoundingResiduals({
        items: tools(2, 25),
        ...context,
      }),
      {
        roundedRowsTenths: null,
        authoritativeTotalTenths: null,
        differenceTenths: null,
      },
    );
  }
});
