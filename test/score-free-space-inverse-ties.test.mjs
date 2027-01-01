import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const gcd = (left, right) => (right === 0n ? left : gcd(right, left % right));

const fraction = (numerator, denominator) => {
  const divisor = gcd(numerator, denominator);
  return { numerator: numerator / divisor, denominator: denominator / divisor };
};

const independentScore = (count, tokens, capacity) =>
  fraction(BigInt(count * capacity + 500 * tokens), BigInt(2 * capacity));

const roundedDisplay = ({ numerator, denominator }) => {
  const tenths = (20n * numerator + denominator) / (2n * denominator);
  return `${tenths / 10n}${tenths % 10n ? `.${tenths % 10n}` : ""}`;
};

const levelForDisplay = (display) => {
  const shown = Number(display);
  if (shown < 25) return "good";
  if (shown < 50) return "warning";
  if (shown < 75) return "slow-down";
  return "strong-warning";
};

test("inverts free context around each exact half-up warning tie", () => {
  const cases = [
    { tie: 24.95, tokens: 4_790, display: "25", level: "warning" },
    { tie: 49.95, tokens: 9_790, display: "50", level: "slow-down" },
    {
      tie: 74.95,
      tokens: 14_790,
      display: "75",
      level: "strong-warning",
    },
  ];
  const measuredResidentSubtotal = 2_000;
  const itemCount = 2;

  for (const example of cases) {
    // Solve (count + 5 * tokens / capacity * 100) / 2 = tie
    // using integer arithmetic: capacity = 500 * tokens / (2 * tie - count).
    const tieHundredths = BigInt(Math.round(example.tie * 100));
    const capacityNumerator = 50_000n * BigInt(example.tokens);
    const capacityDenominator = 2n * tieHundredths - 100n * BigInt(itemCount);
    assert.equal(capacityNumerator % capacityDenominator, 0n);
    const tieCapacity = Number(capacityNumerator / capacityDenominator);
    assert.equal(tieCapacity, 50_000);

    const items = [
      {
        kind: "skill",
        tokens: 2_000,
        residentTokens: 1_000,
        resident: true,
        loaded: true,
      },
      {
        kind: "tool",
        tokens: example.tokens - 2_000,
        residentTokens: 1_000,
        resident: true,
        loaded: true,
      },
      {
        kind: "tool",
        tokens: 8_000,
        loaded: true,
        definitionInContext: false,
      },
    ];

    for (const capacityDelta of [-1, 0, 1]) {
      const capacity = tieCapacity + capacityDelta;
      const freeContext = capacity - measuredResidentSubtotal;
      const expectedRaw = independentScore(itemCount, example.tokens, capacity);
      const expectedDisplay = roundedDisplay(expectedRaw);
      const result = calculateLoadScore({ items, freeContext });

      assert.equal(result.contextCapacity, capacity);
      assert.equal(result.tokensUsed, example.tokens);
      assert.equal(result.itemCount, itemCount);
      const expectedRawNumber =
        Number(expectedRaw.numerator) / Number(expectedRaw.denominator);
      assert.ok(
        Math.abs(result.rawScore - expectedRawNumber) < 1e-12,
        `${result.rawScore} differs from ${expectedRawNumber}`,
      );
      assert.equal(result.display, expectedDisplay);
      assert.equal(result.level, levelForDisplay(expectedDisplay));
      const expectedSideDisplay =
        capacityDelta === 1
          ? `${Number(example.display) - 0.1}`
          : example.display;
      const expectedSideLevel =
        capacityDelta === 1
          ? levelForDisplay(expectedSideDisplay)
          : example.level;
      assert.equal(result.display, expectedSideDisplay);
      assert.equal(result.level, expectedSideLevel);
      if (capacityDelta === 0) assert.equal(result.rawScore, example.tie);
    }
  }
});

test("keeps the five documented score examples as controls", () => {
  const controls = [
    {
      itemTokens: 900,
      count: 20,
      capacity: 1_000_000,
      raw: 14.5,
      display: "14.5",
      level: "good",
    },
    {
      itemTokens: 300,
      count: 20,
      capacity: 200_000,
      raw: 17.5,
      display: "17.5",
      level: "good",
    },
    {
      itemTokens: 900,
      count: 20,
      capacity: 200_000,
      raw: 32.5,
      display: "32.5",
      level: "warning",
    },
    {
      itemTokens: 300,
      count: 20,
      capacity: 32_000,
      raw: 56.875,
      display: "56.9",
      level: "slow-down",
    },
    {
      itemTokens: 900,
      count: 20,
      capacity: 60_000,
      raw: 85,
      display: "85",
      level: "strong-warning",
      later: true,
    },
  ];

  for (const control of controls) {
    const result = calculateLoadScore({
      items: Array.from({ length: control.count }, () => ({
        kind: "tool",
        tokens: control.itemTokens,
        loaded: true,
      })),
      ...(control.later
        ? { freeContext: control.capacity }
        : { totalContext: control.capacity }),
    });
    assert.equal(result.contextCapacity, control.capacity);
    assert.equal(result.tokensUsed, control.itemTokens * control.count);
    assert.equal(result.itemCount, control.count);
    assert.equal(result.rawScore, control.raw);
    assert.equal(result.display, control.display);
    assert.equal(result.level, control.level);
  }
});
