import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateScoreRoundingResiduals } from "../packages/core/src/score-rounding-residuals.ts";

const tools = (count, tokens) =>
  Array.from({ length: count }, () => ({ kind: "tool", tokens, loaded: true }));

function countReads(items) {
  let reads = 0;
  const wrapped = items.map((item) => {
    const entry = {};
    for (const key of Object.keys(item)) {
      const value = item[key];
      Object.defineProperty(entry, key, {
        enumerable: true,
        get() {
          if (key === "resident") reads += 1;
          return value;
        },
      });
    }
    return entry;
  });
  return { items: wrapped, getReads: () => reads };
}

function buildMixedLoad(pairCount) {
  const items = [];
  for (let i = 0; i < pairCount; i += 1) {
    items.push(
      {
        kind: "tool",
        tokens: 15.25,
        loaded: true,
        resident: true,
        residentTokens: 10.5,
      },
      { kind: "skill", tokens: 7.5, loaded: true, resident: false },
      {
        kind: "tool",
        tokens: 9.75,
        loaded: false,
        inContext: true,
        resident: false,
      },
      {
        kind: "tool",
        tokens: 50,
        loaded: true,
        definitionInContext: false,
        resident: false,
      },
    );
  }
  return {
    items,
    freeContext: 2500.5,
    residentTokens: 20.5,
    residentCount: 2,
    multiplier: 2.5,
  };
}

test("matches all five documented decision examples including 56.9", () => {
  const examples = [
    [tools(20, 900), { totalContext: 1_000_000 }, 145, 140, -5],
    [tools(20, 300), { totalContext: 200_000 }, 175, 180, 5],
    [tools(20, 900), { totalContext: 200_000 }, 325, 320, -5],
    [tools(20, 300), { totalContext: 32_000 }, 569, 560, -9],
    [tools(20, 900), { freeContext: 60_000 }, 850, 860, 10],
  ];

  for (const [items, context, authoritative, rows, difference] of examples) {
    assert.deepEqual(calculateScoreRoundingResiduals({ items, ...context }), {
      roundedRowsTenths: rows,
      authoritativeTotalTenths: authoritative,
      differenceTenths: difference,
    });
  }
});

test("compares row sums against authoritative display on both sides of each threshold", () => {
  const cases = [
    // Around 25.0 (good vs warning)
    { tokens: 239, level: "good", authoritative: 249, rows: 250, diff: 1 },
    { tokens: 240, level: "warning", authoritative: 250, rows: 250, diff: 0 },
    {
      tokens: 240.8,
      level: "warning",
      authoritative: 251,
      rows: 250,
      diff: -1,
    },
    // Around 50.0 (warning vs slow-down)
    { tokens: 489, level: "warning", authoritative: 499, rows: 500, diff: 1 },
    { tokens: 490, level: "slow-down", authoritative: 500, rows: 500, diff: 0 },
    {
      tokens: 490.8,
      level: "slow-down",
      authoritative: 501,
      rows: 500,
      diff: -1,
    },
    // Around 75.0 (slow-down vs strong-warning)
    {
      tokens: 739,
      level: "slow-down",
      authoritative: 749,
      rows: 750,
      diff: 1,
    },
    {
      tokens: 740,
      level: "strong-warning",
      authoritative: 750,
      rows: 750,
      diff: 0,
    },
    {
      tokens: 740.8,
      level: "strong-warning",
      authoritative: 751,
      rows: 750,
      diff: -1,
    },
  ];

  for (const c of cases) {
    const input = {
      items: tools(2, c.tokens),
      totalContext: 1_000,
      multiplier: 1,
    };
    const score = calculateLoadScore(input);
    assert.equal(score.level, c.level);
    assert.deepEqual(calculateScoreRoundingResiduals(input), {
      roundedRowsTenths: c.rows,
      authoritativeTotalTenths: c.authoritative,
      differenceTenths: c.diff,
    });
  }
});

test("preserves decimal arithmetic, omitted residents, and measured sizes before growth", () => {
  const input = {
    items: [
      {
        kind: "tool",
        tokens: 30.2,
        loaded: true,
        resident: true,
        residentTokens: 10.1,
      },
      { kind: "skill", tokens: 0.3, loaded: true },
      { kind: "tool", tokens: 100, loaded: true, definitionInContext: false },
      { kind: "skill", tokens: 5, loaded: false, inContext: true },
    ],
    freeContext: 49.4,
    residentTokens: 40.5,
    residentCount: 2,
    multiplier: 2,
  };

  // Exact capacity = 49.4 (free) + 40.5 (omitted) + 10.1 (measured before growth) = 100.
  // Rows:
  // - tool (30.2): (1 + 2 * 100 * 30.2 / 100) / 2 = 30.7 -> 307 tenths
  // - skill (0.3): (1 + 2 * 100 * 0.3 / 100) / 2 = 0.8 -> 8 tenths
  // - retained skill (5): (1 + 2 * 100 * 5 / 100) / 2 = 5.5 -> 55 tenths
  // - omitted residents (2 items, 40.5): (2 + 2 * 100 * 40.5 / 100) / 2 = 41.5 -> 415 tenths
  // Sum of rows = 307 + 8 + 55 + 415 = 785 tenths.
  // Authoritative: (5 + 2 * 100 * 76 / 100) / 2 = 78.5 -> 785 tenths.
  assert.deepEqual(calculateScoreRoundingResiduals(input), {
    roundedRowsTenths: 785,
    authoritativeTotalTenths: 785,
    differenceTenths: 0,
  });
});

test("preserves unknown result when capacity is missing or zero", () => {
  for (const context of [{}, { totalContext: 0 }]) {
    assert.deepEqual(
      calculateScoreRoundingResiduals({
        items: tools(3, 12.5),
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

test("scans a large mixed mid-session load linearly without repeated capacity walks", () => {
  const smallBase = buildMixedLoad(100);
  const small = countReads(smallBase.items);
  const smallResult = calculateScoreRoundingResiduals({
    ...smallBase,
    items: small.items,
  });

  const largeBase = buildMixedLoad(200);
  const large = countReads(largeBase.items);
  const largeResult = calculateScoreRoundingResiduals({
    ...largeBase,
    items: large.items,
  });

  assert.equal(typeof smallResult.authoritativeTotalTenths, "number");
  assert.equal(typeof largeResult.authoritativeTotalTenths, "number");

  // Doubling the load must double the resident property reads, not quadruple them.
  assert.equal(large.getReads(), small.getReads() * 2);
});
