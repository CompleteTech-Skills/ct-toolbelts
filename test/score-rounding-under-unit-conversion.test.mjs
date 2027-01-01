import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateLoadScore,
  exactLoadScoreRaw,
} from "../packages/core/src/load-score.ts";

function scoreOracle(count, tokens, capacity) {
  const numerator = BigInt(count * capacity + 500 * tokens);
  const denominator = BigInt(2 * capacity);
  const tenths = (20n * numerator + denominator) / (2n * denominator);
  const fractional = tenths % 10n;
  const displayed = `${tenths / 10n}${fractional === 0n ? "" : `.${fractional}`}`;
  return {
    numerator,
    denominator,
    display: displayed,
    displayed,
    level:
      tenths >= 750n
        ? "strong-warning"
        : tenths >= 500n
          ? "slow-down"
          : tenths >= 250n
            ? "warning"
            : "good",
  };
}

function assertExactScore(input, { count, tokens, capacity }, label) {
  const oracle = scoreOracle(count, tokens, capacity);
  const exact = exactLoadScoreRaw(input);
  assert.ok(exact, `${label}: score is known`);
  assert.equal(
    exact.numerator * oracle.denominator,
    oracle.numerator * exact.denominator,
    `${label}: exact score fraction`,
  );

  const actual = calculateLoadScore(input);
  assert.equal(actual.itemCount, count, `${label}: item count`);
  assert.equal(actual.display, oracle.display, `${label}: displayed score`);
  assert.equal(actual.level, oracle.level, `${label}: displayed level`);
  return actual;
}

test("integer oracle anchors the five documented load score examples", () => {
  const examples = [
    { count: 20, tokens: 18_000, capacity: 1_000_000, display: "14.5" },
    { count: 20, tokens: 6_000, capacity: 200_000, display: "17.5" },
    { count: 20, tokens: 18_000, capacity: 200_000, display: "32.5" },
    { count: 20, tokens: 6_000, capacity: 32_000, display: "56.9" },
    { count: 20, tokens: 18_000, capacity: 60_000, display: "85" },
  ];

  for (const example of examples) {
    const expected = scoreOracle(
      example.count,
      example.tokens,
      example.capacity,
    );
    assert.equal(expected.displayed, example.display);
    const input = {
      items: Array.from({ length: example.count }, (_, index) => ({
        kind: "tool",
        tokens: index === 0 ? example.tokens : 0,
        loaded: true,
      })),
      totalContext: example.capacity,
    };
    assertExactScore(input, example, example.display);
  }
});

test("unit changes preserve exact scores and half-up levels around 25, 50, and 75", () => {
  const boundaries = [
    {
      name: "25",
      tokens: [398, 399, 400],
      level: ["good", "warning", "warning"],
    },
    {
      name: "50",
      tokens: [898, 899, 900],
      level: ["warning", "slow-down", "slow-down"],
    },
    {
      name: "75",
      tokens: [1398, 1399, 1400],
      level: ["slow-down", "strong-warning", "strong-warning"],
    },
  ];
  const unitScales = [0.1, 1, 10];

  for (const boundary of boundaries) {
    for (const [position, tokenTotal] of boundary.tokens.entries()) {
      const reference = { numerator: null, denominator: null };
      let firstResult;

      for (const scale of unitScales) {
        const scaled = (value) => Number((value * scale).toFixed(6));
        const unlistedAmount = scaled(20);
        const hiddenSize = scaled(10);
        const currentExpandedSize = scaled(17.9);
        const remainingListedSize = scaled(tokenTotal - 37.9);
        const unitTokens = [
          currentExpandedSize,
          hiddenSize,
          remainingListedSize,
          ...Array.from({ length: 6 }, () => 0),
        ];
        const items = unitTokens.map((tokens, index) => ({
          kind: index === 0 ? "skill" : "tool",
          tokens,
          loaded: index !== 1,
          inContext: index === 0 ? true : undefined,
          resident: index === 0 || index === 2,
          residentTokens: index === 0 || index === 2 ? scaled(20) : undefined,
          definitionInContext: index === 1 ? false : undefined,
        }));
        // The hidden definition is excluded; the retained skill and seven visible tools count.
        const freeContext = scaled(5_000 - 60);
        const input = {
          items,
          freeContext,
          residentTokens: unlistedAmount,
          residentCount: 2,
        };
        const expected = {
          count: 10,
          tokens: tokenTotal,
          capacity: 5_000,
        };
        const result = assertExactScore(
          input,
          expected,
          `${boundary.name} ${position} scale ${scale}`,
        );
        assert.equal(result.level, boundary.level[position]);

        const exact = exactLoadScoreRaw(input);
        if (reference.numerator === null) {
          reference.numerator = exact.numerator;
          reference.denominator = exact.denominator;
          firstResult = result;
        } else {
          assert.equal(
            exact.numerator * reference.denominator,
            reference.numerator * exact.denominator,
            `${boundary.name} ${position}: unit scales have identical exact ratios`,
          );
          assert.equal(result.display, firstResult.display);
          assert.equal(result.level, firstResult.level);
        }

        // Once the hidden definition becomes visible, it is counted at its current expanded size.
        const visibleItems = items.map((item, index) =>
          index === 1
            ? { ...item, definitionInContext: true, loaded: true }
            : item,
        );
        const visibleInput = { ...input, items: visibleItems };
        const visibleExpected = {
          count: 11,
          tokens: tokenTotal + 10,
          capacity: 5_000,
        };
        const visibleResult = assertExactScore(
          visibleInput,
          visibleExpected,
          `${boundary.name} visible lookup scale ${scale}`,
        );
        assert.equal(
          visibleResult.level,
          scoreOracle(11, tokenTotal + 10, 5_000).level,
        );
      }
    }
  }
});
