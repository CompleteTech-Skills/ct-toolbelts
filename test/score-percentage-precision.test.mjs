import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

function expectedFromIntegerRatios({ count, tokens, capacity }) {
  const countRatio = BigInt(count);
  const tokenRatio = BigInt(tokens);
  const capacityRatio = BigInt(capacity);
  const scoreNumerator = countRatio * capacityRatio + 500n * tokenRatio;
  const scoreDenominator = 2n * capacityRatio;
  const tenths =
    (20n * scoreNumerator + scoreDenominator) / (2n * scoreDenominator);
  const whole = tenths / 10n;
  const decimal = tenths % 10n;
  const level =
    tenths >= 750n
      ? "strong-warning"
      : tenths >= 500n
        ? "slow-down"
        : tenths >= 250n
          ? "warning"
          : "good";

  return {
    percentUsed: (tokens / capacity) * 100,
    rawScore: (count + 5 * ((tokens / capacity) * 100)) / 2,
    display: decimal === 0n ? `${whole}` : `${whole}.${decimal}`,
    level,
  };
}

function loadedToolsWithTokens(count, tokens) {
  return [
    { kind: "tool", tokens, loaded: true },
    ...Array.from({ length: count - 1 }, () => ({
      kind: "tool",
      tokens: 0,
      loaded: true,
    })),
  ];
}

function assertScoreMatchesRatios(result, { count, tokens, capacity }) {
  const expected = expectedFromIntegerRatios({ count, tokens, capacity });
  assert.equal(result.itemCount, count);
  assert.equal(result.tokensUsed, tokens);
  assert.equal(result.contextCapacity, capacity);
  assert.equal(result.percentUsed, expected.percentUsed);
  assert.equal(result.rawScore, expected.rawScore);
  assert.equal(result.display, expected.display);
  assert.equal(result.level, expected.level);
  return expected;
}

test("unrounded percentages distinguish scores hidden by two decimal places", () => {
  const pairs = [
    { level: "good", lowTokens: 5_059, highTokens: 5_060 },
    { level: "warning", lowTokens: 11_059, highTokens: 11_060 },
    { level: "slow-down", lowTokens: 21_059, highTokens: 21_060 },
    {
      level: "strong-warning",
      lowTokens: 29_059,
      highTokens: 29_060,
    },
    { level: "strong-warning", lowTokens: 102_059, highTokens: 102_060 },
  ];
  const count = 10;
  const capacity = 100_000;

  for (const pair of pairs) {
    const low = calculateLoadScore({
      items: loadedToolsWithTokens(count, pair.lowTokens),
      totalContext: capacity,
    });
    const high = calculateLoadScore({
      items: loadedToolsWithTokens(count, pair.highTokens),
      totalContext: capacity,
    });
    const lowExpected = assertScoreMatchesRatios(low, {
      count,
      tokens: pair.lowTokens,
      capacity,
    });
    const highExpected = assertScoreMatchesRatios(high, {
      count,
      tokens: pair.highTokens,
      capacity,
    });

    assert.equal(
      low.percentUsed.toFixed(2),
      high.percentUsed.toFixed(2),
      `${pair.level}: percentages should look identical to two decimals`,
    );
    assert.notEqual(
      low.display,
      high.display,
      `${pair.level}: the displayed tenths should differ`,
    );
    assert.equal(low.level, pair.level);
    assert.equal(high.level, pair.level);
    assert.notEqual(lowExpected.rawScore, highExpected.rawScore);
  }

  assert.ok(pairs.at(-1).lowTokens > capacity);
  assert.ok(pairs.at(-1).highTokens > capacity);
});

test("later measured residents use free space plus resident tokens", () => {
  const items = [
    {
      kind: "tool",
      tokens: 2_000,
      loaded: true,
      resident: true,
      residentTokens: 9_000,
    },
    { kind: "tool", tokens: 1_000, loaded: true },
  ];
  const result = calculateLoadScore({
    items,
    freeContext: 1_000,
    totalContext: 20_000,
  });

  assertScoreMatchesRatios(result, {
    count: 2,
    tokens: 3_000,
    capacity: 10_000,
  });
  assert.equal(result.contextCapacity, 10_000);
  assert.equal(result.display, "76");
  assert.equal(result.level, "strong-warning");
});
