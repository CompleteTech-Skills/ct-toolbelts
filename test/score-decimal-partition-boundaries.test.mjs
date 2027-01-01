import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const milli = (value) => value / 1_000;

function oracle({ count, tokensMilli, capacityMilli, multiplierMilli }) {
  // Exact score in tenths, using decimal milli-units for all inputs.
  const denominator = 1_000n * BigInt(capacityMilli);
  const numerator =
    5n *
    (BigInt(count) * denominator +
      100n * BigInt(multiplierMilli) * BigInt(tokensMilli));
  const tenths = (2n * numerator + denominator) / (2n * denominator);
  const whole = tenths / 10n;
  const fraction = tenths % 10n;
  const level =
    tenths >= 750n
      ? "strong-warning"
      : tenths >= 500n
        ? "slow-down"
        : tenths >= 250n
          ? "warning"
          : "good";
  return {
    display: `${whole}${fraction === 0n ? "" : `.${fraction}`}`,
    level,
  };
}

const cases = [
  { boundary: 25, targetMilli: 47_900, multiplierMilli: 1_000 },
  { boundary: 50, targetMilli: 97_900, multiplierMilli: 1_000 },
  { boundary: 75, targetMilli: 147_900, multiplierMilli: 1_000 },
];

test("decimal partitions round exact ties and one-subunit neighbours at each level", () => {
  for (const { boundary, targetMilli, multiplierMilli } of cases) {
    for (const offsetMilli of [-1, 0, 1]) {
      const tokensMilli = targetMilli + offsetMilli;
      const splitMilli = [200, tokensMilli - 200];
      const expected = oracle({
        count: 2,
        tokensMilli,
        capacityMilli: 100_000,
        multiplierMilli,
      });
      const individual = calculateLoadScore({
        items: splitMilli.map((tokens) => ({
          kind: "tool",
          tokens: milli(tokens),
          loaded: true,
        })),
        totalContext: 100,
        multiplier: milli(multiplierMilli),
      });
      const omitted = calculateLoadScore({
        items: [],
        totalContext: 100,
        residentTokens: milli(tokensMilli),
        residentCount: 2,
        multiplier: milli(multiplierMilli),
      });

      assert.equal(
        individual.display,
        expected.display,
        `${boundary} level, offset ${offsetMilli}, listed`,
      );
      assert.equal(
        individual.level,
        expected.level,
        `${boundary} level, offset ${offsetMilli}, listed`,
      );
      assert.equal(
        omitted.display,
        expected.display,
        `${boundary} level, offset ${offsetMilli}, omitted`,
      );
      assert.equal(
        omitted.level,
        expected.level,
        `${boundary} level, offset ${offsetMilli}, omitted`,
      );
    }
  }
});

test("naive floating addition falls on both sides of exact decimal ties", () => {
  const above = 0.2 + 47.7;
  const below = 0.1 + 97.8;
  assert.ok(above > 47.9);
  assert.ok(below < 97.9);

  for (const [parts, totalMilli, boundary] of [
    [[200, 47_700], 47_900, 25],
    [[100, 97_800], 97_900, 50],
  ]) {
    const score = calculateLoadScore({
      items: parts.map((tokens) => ({
        kind: "tool",
        tokens: milli(tokens),
        loaded: true,
      })),
      totalContext: 100,
      multiplier: 1,
    });
    const expected = oracle({
      count: 2,
      tokensMilli: totalMilli,
      capacityMilli: 100_000,
      multiplierMilli: 1_000,
    });
    assert.equal(score.display, expected.display, `${boundary} level tie`);
    assert.equal(score.level, expected.level, `${boundary} level tie`);
  }
});

test("fractional multiplier and a grown measured resident use decimal score inputs", () => {
  const score = calculateLoadScore({
    items: [
      {
        kind: "skill",
        tokens: 39.12,
        loaded: true,
        resident: true,
        residentTokens: 39,
      },
    ],
    freeContext: 61,
    multiplier: 1.25,
  });
  const expected = oracle({
    count: 1,
    tokensMilli: 39_120,
    capacityMilli: 100_000,
    multiplierMilli: 1_250,
  });
  assert.equal(score.display, expected.display);
  assert.equal(score.level, expected.level);
});
