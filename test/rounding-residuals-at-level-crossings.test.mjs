import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateScoreRoundingResiduals } from "../packages/core/src/score-rounding-residuals.ts";

const tools = (count, tokens) =>
  Array.from({ length: count }, () => ({ kind: "tool", tokens, loaded: true }));

function roundHalfUp(numerator, denominator) {
  return (2n * numerator + denominator) / (2n * denominator);
}

// Inputs in these fixtures use tenths of a token, an integer multiplier, and
// integer capacity. This oracle does not use the production score helpers.
function expectedTenths({ count, tokenTenths, capacity, multiplier = 5 }) {
  const numerator =
    5n * BigInt(count) * BigInt(capacity) +
    50n * BigInt(multiplier) * BigInt(tokenTenths);
  return Number(roundHalfUp(numerator, BigInt(capacity)));
}

function displayFromTenths(tenths) {
  return `${Math.floor(tenths / 10)}${tenths % 10 ? `.${tenths % 10}` : ""}`;
}

function displayedLevel(tenths) {
  if (tenths < 250) return "good";
  if (tenths < 500) return "warning";
  if (tenths < 750) return "slow-down";
  return "strong-warning";
}

test("keeps the five documented score examples authoritative", () => {
  const examples = [
    [tools(20, 900), { totalContext: 1_000_000 }, 145, 140, -5],
    [tools(20, 300), { totalContext: 200_000 }, 175, 180, 5],
    [tools(20, 900), { totalContext: 200_000 }, 325, 320, -5],
    [tools(20, 300), { totalContext: 32_000 }, 569, 560, -9],
    [tools(20, 900), { freeContext: 60_000 }, 850, 860, 10],
  ];

  for (const [items, context, authoritative, rows, difference] of examples) {
    const input = { items, ...context };
    const score = calculateLoadScore(input);
    assert.equal(score.display, displayFromTenths(authoritative));
    assert.deepEqual(calculateScoreRoundingResiduals(input), {
      roundedRowsTenths: rows,
      authoritativeTotalTenths: authoritative,
      differenceTenths: difference,
    });
  }
});

test("mixed item rows may straddle a warning boundary without changing its level", async (t) => {
  const cases = [
    { boundary: 25, tokenTenths: 4780, exactTenths: 249, rowTenths: 250 },
    { boundary: 50, tokenTenths: 9780, exactTenths: 499, rowTenths: 500 },
    { boundary: 75, tokenTenths: 14780, exactTenths: 749, rowTenths: 750 },
    { boundary: 25, tokenTenths: 4816, exactTenths: 251, rowTenths: 250 },
    { boundary: 50, tokenTenths: 9816, exactTenths: 501, rowTenths: 500 },
    { boundary: 75, tokenTenths: 14816, exactTenths: 751, rowTenths: 750 },
  ];

  for (const c of cases) {
    await t.test(
      `${c.boundary}: rows ${c.rowTenths}, total ${c.exactTenths}`,
      () => {
        const tokenTotal = c.tokenTenths / 10;
        const input = {
          items: [
            { kind: "skill", tokens: tokenTotal / 2, loaded: true },
            { kind: "tool", tokens: tokenTotal / 2, loaded: true },
          ],
          totalContext: 1_000,
          multiplier: 1,
        };
        const expected = expectedTenths({
          count: 2,
          tokenTenths: c.tokenTenths,
          capacity: 1_000,
          multiplier: 1,
        });
        assert.equal(expected, c.exactTenths);
        const score = calculateLoadScore(input);
        assert.equal(score.display, displayFromTenths(expected));
        assert.equal(score.level, displayedLevel(expected));

        const residuals = calculateScoreRoundingResiduals(input);
        assert.equal(residuals.roundedRowsTenths, c.rowTenths);
        assert.equal(residuals.authoritativeTotalTenths, expected);
        assert.equal(residuals.differenceTenths, c.rowTenths - expected);
        assert.equal(
          displayedLevel(residuals.authoritativeTotalTenths),
          score.level,
        );
      },
    );
  }
});

test("retained text counts, hidden definitions do not, and custom multiplier is exact", () => {
  const input = {
    items: [
      { kind: "skill", tokens: 15, loaded: false, inContext: true },
      { kind: "tool", tokens: 900, loaded: true, definitionInContext: false },
      { kind: "tool", tokens: 20, loaded: true },
    ],
    totalContext: 100,
    multiplier: 2,
  };
  const expected = expectedTenths({
    count: 2,
    tokenTenths: 350,
    capacity: 100,
    multiplier: 2,
  });
  const score = calculateLoadScore(input);
  assert.equal(score.display, displayFromTenths(expected));
  assert.equal(score.level, displayedLevel(expected));
  const residuals = calculateScoreRoundingResiduals(input);
  assert.equal(residuals.authoritativeTotalTenths, expected);
  assert.equal(residuals.roundedRowsTenths, 360);
  assert.equal(residuals.differenceTenths, 0);
});

test("repackaging resident rows changes their residual, not the displayed score or level", () => {
  for (const [boundary, tokenTenths, freeContext] of [
    [25, 4780, 1_522],
    [50, 9780, 1_022],
    [75, 14780, 522],
  ]) {
    const tokenTotal = tokenTenths / 10;
    const separate = {
      items: [
        { kind: "skill", tokens: tokenTotal / 2, loaded: true, resident: true },
        { kind: "tool", tokens: tokenTotal / 2, loaded: true, resident: true },
      ],
      freeContext,
      multiplier: 2,
    };
    const subtotal = {
      items: [],
      freeContext,
      residentTokens: tokenTotal,
      residentCount: 2,
      multiplier: 2,
    };
    const expected = expectedTenths({
      count: 2,
      tokenTenths,
      capacity: 2_000,
      multiplier: 2,
    });
    const separateScore = calculateLoadScore(separate);
    const subtotalScore = calculateLoadScore(subtotal);
    const separateRows = calculateScoreRoundingResiduals(separate);
    const subtotalRows = calculateScoreRoundingResiduals(subtotal);

    assert.equal(expected, boundary * 10 - 1);
    assert.equal(separateScore.display, subtotalScore.display);
    assert.equal(separateScore.level, subtotalScore.level);
    assert.equal(separateScore.display, displayFromTenths(expected));
    assert.equal(separateRows.roundedRowsTenths, boundary * 10);
    assert.equal(subtotalRows.roundedRowsTenths, expected);
    assert.equal(separateRows.differenceTenths, 1);
    assert.equal(subtotalRows.differenceTenths, 0);
  }
});

test("unknown capacity leaves both authoritative and row totals unknown", () => {
  const input = {
    items: [
      { kind: "skill", tokens: 20, loaded: true },
      { kind: "tool", tokens: 30, loaded: true },
    ],
    multiplier: 2.5,
  };
  assert.equal(calculateLoadScore(input).level, null);
  assert.deepEqual(calculateScoreRoundingResiduals(input), {
    roundedRowsTenths: null,
    authoritativeTotalTenths: null,
    differenceTenths: null,
  });
});
