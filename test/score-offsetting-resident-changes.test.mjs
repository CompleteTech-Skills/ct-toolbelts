import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

function tools(count, tokens) {
  return Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
  }));
}

function expectedParts({ count, tokens, capacity, multiplier = 5 }) {
  const percentUsed = (tokens / capacity) * 100;
  const rawScore = (count + multiplier * percentUsed) / 2;
  const tenths = Math.floor(rawScore * 10 + 0.5);
  const whole = Math.floor(tenths / 10);
  const fraction = tenths % 10;
  const level =
    tenths >= 750
      ? "strong-warning"
      : tenths >= 500
        ? "slow-down"
        : tenths >= 250
          ? "warning"
          : "good";
  return {
    percentUsed,
    rawScore,
    display: fraction === 0 ? `${whole}` : `${whole}.${fraction}`,
    level,
  };
}

function assertScore(
  result,
  { count, tokens, capacity, multiplier = 5, display },
) {
  const expected = expectedParts({ count, tokens, capacity, multiplier });
  assert.equal(result.itemCount, count);
  assert.equal(result.tokensUsed, tokens);
  assert.equal(result.contextCapacity, capacity);
  assert.equal(result.percentUsed, expected.percentUsed);
  assert.equal(result.rawScore, expected.rawScore);
  assert.equal(result.display, display ?? expected.display);
  assert.equal(result.level, expected.level);
}

test("offsetting resident expansion and two departures preserve tokens in all five examples", () => {
  const examples = [
    { tokensEach: 900, capacity: 1_000_000, display: "14.5" },
    { tokensEach: 300, capacity: 200_000, display: "17.5" },
    { tokensEach: 900, capacity: 200_000, display: "32.5" },
    { tokensEach: 300, capacity: 32_000, display: "56.9" },
    { tokensEach: 900, capacity: 60_000, display: "85" },
  ];

  for (const example of examples) {
    const { tokensEach, capacity, display } = example;
    const startingItems = [
      {
        kind: "skill",
        tokens: tokensEach,
        loaded: true,
        resident: true,
        ...(capacity === 60_000 ? { residentTokens: tokensEach } : {}),
      },
      { kind: "tool", tokens: tokensEach, loaded: true, resident: true },
      { kind: "tool", tokens: tokensEach, loaded: true, resident: true },
      ...tools(17, tokensEach),
    ];
    const before = calculateLoadScore({
      items: startingItems,
      ...(capacity === 60_000
        ? { freeContext: capacity - 3 * tokensEach }
        : { totalContext: capacity }),
    });

    // The skill gains exactly the two departing items' tokens. Count falls by
    // two while the total remains the documented 20-item token total.
    const afterItems = [
      {
        kind: "skill",
        tokens: tokensEach * 3,
        loaded: true,
        resident: true,
        ...(capacity === 60_000 ? { residentTokens: tokensEach } : {}),
      },
      {
        kind: "tool",
        tokens: tokensEach,
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: tokensEach,
      },
      {
        kind: "tool",
        tokens: tokensEach,
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: tokensEach,
      },
      ...tools(17, tokensEach),
    ];
    const after = calculateLoadScore({
      items: afterItems,
      ...(capacity === 60_000
        ? { freeContext: capacity - 3 * tokensEach }
        : { totalContext: capacity }),
    });

    assertScore(before, {
      count: 20,
      tokens: 20 * tokensEach,
      capacity,
      display,
    });
    assertScore(after, {
      count: 18,
      tokens: 20 * tokensEach,
      capacity,
    });
    assert.equal(after.tokensUsed, before.tokensUsed);
    assert.notEqual(after.itemCount, before.itemCount);
  }
});

test("later free space includes measured residents; retained unload and unseen definition are accounted independently", () => {
  const items = [
    {
      kind: "skill",
      tokens: 1_800,
      loaded: false,
      inContext: true,
      resident: true,
      residentTokens: 1_200,
    },
    { kind: "tool", tokens: 600, loaded: true, resident: true },
    {
      kind: "tool",
      tokens: 9_000,
      loaded: true,
      definitionInContext: false,
    },
  ];
  const result = calculateLoadScore({
    items,
    freeContext: 8_200,
    totalContext: 100_000,
  });

  assertScore(result, { count: 2, tokens: 2_400, capacity: 10_000 });

  const unknown = calculateLoadScore({
    items: [
      { kind: "skill", tokens: 1_800, loaded: false, inContext: true },
      {
        kind: "tool",
        tokens: 9_000,
        loaded: true,
        definitionInContext: false,
      },
    ],
  });
  assert.equal(unknown.itemCount, 1);
  assert.equal(unknown.tokensUsed, 1_800);
  assert.equal(unknown.percentUsed, null);
  assert.equal(unknown.rawScore, null);
  assert.equal(unknown.display, "unknown");
  assert.equal(unknown.level, null);
});

test("configurable multiplier half-up tie crosses the displayed warning boundary", () => {
  const result = calculateLoadScore({
    items: [{ kind: "tool", tokens: 12_225, loaded: true }],
    totalContext: 100_000,
    multiplier: 4,
  });

  assertScore(result, {
    count: 1,
    tokens: 12_225,
    capacity: 100_000,
    multiplier: 4,
    display: "25",
  });
  assert.equal(result.rawScore, 24.95);
  assert.equal(result.level, "warning");
});
