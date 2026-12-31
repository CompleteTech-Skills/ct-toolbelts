import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const tools = (count, tokens) => {
  const base = Math.floor(tokens / count);
  const remainder = tokens % count;
  return Array.from({ length: count }, (_, index) => ({
    kind: "tool",
    tokens: base + Number(index < remainder),
    loaded: true,
  }));
};

function exchangeTokens(countDelta, capacity, multiplier = 5) {
  const numerator = -countDelta * capacity;
  const denominator = 100 * multiplier;
  assert.ok(numerator % denominator === 0, "exchange uses whole tokens");
  return numerator / denominator;
}

function expectedScore(count, tokens, capacity, multiplier = 5) {
  const countBig = BigInt(count);
  const tokensBig = BigInt(tokens);
  const capacityBig = BigInt(capacity);
  const multiplierBig = BigInt(multiplier);
  // raw = (count + multiplier * tokens / capacity * 100) / 2
  const numerator = countBig * capacityBig + 100n * multiplierBig * tokensBig;
  const denominator = 2n * capacityBig;
  const tenths = (20n * numerator + denominator) / (2n * denominator);
  const display = `${tenths / 10n}${tenths % 10n ? `.${tenths % 10n}` : ""}`;
  const level =
    tenths >= 750n
      ? "strong-warning"
      : tenths >= 500n
        ? "slow-down"
        : tenths >= 250n
          ? "warning"
          : "good";
  return {
    percent: (tokens / capacity) * 100,
    raw: Number(numerator) / Number(denominator),
    display,
    level,
  };
}

function assertScore(
  input,
  { count, tokens, capacity, multiplier = 5, expected },
) {
  const score = calculateLoadScore(input);
  const want = expectedScore(count, tokens, capacity, multiplier);
  assert.equal(score.itemCount, count);
  assert.equal(score.tokensUsed, tokens);
  assert.equal(score.contextCapacity, capacity);
  assert.ok(Math.abs(score.percentUsed - want.percent) < 1e-12);
  assert.ok(Math.abs(score.rawScore - want.raw) < 1e-12);
  assert.equal(score.display, want.display);
  assert.equal(score.level, want.level);
  if (expected) {
    assert.equal(score.display, expected.display);
    assert.equal(score.level, expected.level);
    assert.ok(Math.abs(score.rawScore - expected.raw) < 1e-12);
  }
  return score;
}

test("count and space exchanges preserve each of the five decisions examples", () => {
  const examples = [
    {
      label: "20 tools of 900 tokens, 1M capacity",
      count: 20,
      tokens: 18_000,
      context: { totalContext: 1_000_000 },
      capacity: 1_000_000,
      raw: 14.5,
      display: "14.5",
      level: "good",
      countDelta: 1,
    },
    {
      label: "20 tools of 300 tokens, 200K capacity",
      count: 20,
      tokens: 6_000,
      context: { totalContext: 200_000 },
      capacity: 200_000,
      raw: 17.5,
      display: "17.5",
      level: "good",
      countDelta: 1,
    },
    {
      label: "20 tools of 900 tokens, 200K capacity",
      count: 20,
      tokens: 18_000,
      context: { totalContext: 200_000 },
      capacity: 200_000,
      raw: 32.5,
      display: "32.5",
      level: "warning",
      countDelta: 1,
    },
    {
      label: "20 tools of 300 tokens, 32K free later",
      count: 20,
      tokens: 6_000,
      context: { freeContext: 32_000 },
      capacity: 32_000,
      raw: 56.875,
      display: "56.9",
      level: "slow-down",
      countDelta: 1,
    },
    {
      label: "20 tools of 900 tokens, 60K free later",
      count: 20,
      tokens: 18_000,
      context: { freeContext: 60_000 },
      capacity: 60_000,
      raw: 85,
      display: "85",
      level: "strong-warning",
      countDelta: 1,
    },
  ];

  for (const example of examples) {
    const expected = {
      raw: example.raw,
      display: example.display,
      level: example.level,
    };
    const first = assertScore(
      { items: tools(example.count, example.tokens), ...example.context },
      {
        count: example.count,
        tokens: example.tokens,
        capacity: example.capacity,
        expected,
      },
    );

    const deltaTokens = exchangeTokens(example.countDelta, example.capacity);
    const nextCount = example.count + example.countDelta;
    const nextTokens = example.tokens + deltaTokens;
    const second = assertScore(
      { items: tools(nextCount, nextTokens), ...example.context },
      {
        count: nextCount,
        tokens: nextTokens,
        capacity: example.capacity,
        expected,
      },
    );
    assert.notEqual(
      first.percentUsed,
      second.percentUsed,
      `${example.label}: percentage changes`,
    );
    assert.notEqual(
      first.itemCount,
      second.itemCount,
      `${example.label}: count changes`,
    );
    assert.notEqual(
      first.tokensUsed,
      second.tokensUsed,
      `${example.label}: token total changes`,
    );
  }
});

test("integer token exchanges straddle half-up display and level boundaries", () => {
  const capacity = 300_000;
  const cases = [
    {
      boundary: 24.95,
      baseCount: 20,
      nextCount: 23,
      below: ["24.9", "good"],
      tie: ["25", "warning"],
      above: ["25", "warning"],
    },
    {
      boundary: 49.95,
      baseCount: 20,
      nextCount: 25,
      below: ["49.9", "warning"],
      tie: ["50", "slow-down"],
      above: ["50", "slow-down"],
    },
    {
      boundary: 74.95,
      baseCount: 20,
      nextCount: 30,
      below: ["74.9", "slow-down"],
      tie: ["75", "strong-warning"],
      above: ["75", "strong-warning"],
    },
  ];

  for (const entry of cases) {
    const targetInvariant = entry.boundary * 1_200;
    const baseTokens = targetInvariant - entry.baseCount * 600;
    const countDelta = entry.nextCount - entry.baseCount;
    const nextTokens = baseTokens + exchangeTokens(countDelta, capacity);
    assert.equal(entry.nextCount * 600 + nextTokens, targetInvariant);

    for (const offset of [-1, 0, 1]) {
      const wanted =
        offset < 0 ? entry.below : offset === 0 ? entry.tie : entry.above;
      const raw = entry.boundary + (offset * 250) / capacity;
      const expected = { raw, display: wanted[0], level: wanted[1] };
      const a = assertScore(
        {
          items: tools(entry.baseCount, baseTokens + offset),
          totalContext: capacity,
        },
        {
          count: entry.baseCount,
          tokens: baseTokens + offset,
          capacity,
          expected,
        },
      );
      const b = assertScore(
        {
          items: tools(entry.nextCount, nextTokens + offset),
          totalContext: capacity,
        },
        {
          count: entry.nextCount,
          tokens: nextTokens + offset,
          capacity,
          expected,
        },
      );
      assert.notEqual(a.percentUsed, b.percentUsed);
      assert.notEqual(a.itemCount, b.itemCount);
      assert.notEqual(a.tokensUsed, b.tokensUsed);
    }
  }
});

test("free space, measured residents, retained text and unseen definitions count correctly", () => {
  const input = {
    freeContext: 58_500,
    items: [
      {
        kind: "skill",
        tokens: 1_100,
        loaded: false,
        resident: true,
        inContext: true,
        residentTokens: 900,
      },
      { kind: "tool", tokens: 700, loaded: false, inContext: true },
      ...tools(18, 16_200),
      {
        kind: "tool",
        tokens: 1_200,
        loaded: true,
        resident: true,
        residentTokens: 600,
        definitionInContext: false,
      },
      { kind: "tool", tokens: 4_000, loaded: true, definitionInContext: false },
      {
        kind: "tool",
        tokens: 3_000,
        loaded: false,
        inContext: true,
        definitionInContext: false,
      },
    ],
  };
  const first = assertScore(input, {
    count: 20,
    tokens: 18_000,
    capacity: 60_000,
    expected: { raw: 85, display: "85", level: "strong-warning" },
  });

  const second = assertScore(
    {
      freeContext: 58_500,
      residentTokens: 900,
      residentCount: 1,
      items: [
        { kind: "skill", tokens: 800, loaded: false, inContext: true },
        ...tools(23, 15_700).map((item, index) => ({
          ...item,
          kind: index % 2 === 0 ? "tool" : "skill",
        })),
        {
          kind: "tool",
          tokens: 2_500,
          loaded: true,
          resident: true,
          residentTokens: 600,
          definitionInContext: false,
        },
        {
          kind: "tool",
          tokens: 5_000,
          loaded: true,
          definitionInContext: false,
        },
      ],
    },
    {
      count: 25,
      tokens: 17_400,
      capacity: 60_000,
      expected: { raw: 85, display: "85", level: "strong-warning" },
    },
  );
  assert.notEqual(first.percentUsed, second.percentUsed);
});

test("unknown capacity stays unknown and a changed multiplier changes the exchange", () => {
  const unknown = calculateLoadScore({ items: tools(3, 300) });
  assert.equal(unknown.itemCount, 3);
  assert.equal(unknown.tokensUsed, 300);
  assert.equal(unknown.contextCapacity, null);
  assert.equal(unknown.percentUsed, null);
  assert.equal(unknown.rawScore, null);
  assert.equal(unknown.display, "unknown");
  assert.equal(unknown.level, null);

  const capacity = 100_000;
  const multiplier = 10;
  const count = 10;
  const tokens = 9_000;
  const deltaCount = 10;
  const deltaTokens = exchangeTokens(deltaCount, capacity, multiplier);
  const expected = { raw: 50, display: "50", level: "slow-down" };
  const a = assertScore(
    { items: tools(count, tokens), totalContext: capacity, multiplier },
    { count, tokens, capacity, multiplier, expected },
  );
  const b = assertScore(
    {
      items: tools(count + deltaCount, tokens + deltaTokens),
      totalContext: capacity,
      multiplier,
    },
    {
      count: count + deltaCount,
      tokens: tokens + deltaTokens,
      capacity,
      multiplier,
      expected,
    },
  );
  assert.equal(deltaTokens, -1_000);
  assert.notEqual(a.percentUsed, b.percentUsed);
});
