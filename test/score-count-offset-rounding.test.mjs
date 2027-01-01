import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const RAW_TOLERANCE = 1e-12;

function expectedScore(itemCount, totalTokens, capacity, multiplier = 5) {
  const num =
    BigInt(itemCount) * BigInt(capacity) +
    100n * BigInt(multiplier) * BigInt(totalTokens);
  const den = 2n * BigInt(capacity);
  // Half-up rounding to tenths using integer arithmetic only.
  const tenths = (20n * num + den) / (2n * den);
  const whole = tenths / 10n;
  const frac = tenths % 10n;
  const display = frac === 0n ? `${whole}` : `${whole}.${frac}`;
  const level =
    tenths >= 750n
      ? "strong-warning"
      : tenths >= 500n
        ? "slow-down"
        : tenths >= 250n
          ? "warning"
          : "good";
  return {
    raw: Number(num) / Number(den),
    display,
    level,
  };
}

function makeLoad(count, totalTokens, kind = "tool") {
  assert.ok(Number.isInteger(count) && count >= 1);
  assert.ok(Number.isInteger(totalTokens) && totalTokens >= 0);
  const base = Math.floor(totalTokens / count);
  const remainder = totalTokens % count;
  return Array.from({ length: count }, (_, index) => ({
    kind,
    tokens: index === 0 ? base + remainder : base,
    loaded: true,
  }));
}

function assertLoadMatches(
  result,
  itemCount,
  totalTokens,
  capacity,
  multiplier = 5,
) {
  const expected = expectedScore(itemCount, totalTokens, capacity, multiplier);
  assert.equal(result.itemCount, itemCount);
  assert.equal(result.tokensUsed, totalTokens);
  assert.equal(result.contextCapacity, capacity);
  assert.notEqual(result.rawScore, null);
  assert.ok(
    Math.abs(result.rawScore - expected.raw) <= RAW_TOLERANCE,
    `rawScore ${result.rawScore} exceeded tolerance from ${expected.raw}`,
  );
  assert.equal(result.display, expected.display);
  assert.equal(result.level, expected.level);
}

test("equivalent loads offset one item for exact compensating tokens across the five documented examples", () => {
  const examples = [
    {
      name: "1M start (14.5)",
      count: 20,
      tokensPerItem: 900,
      context: { totalContext: 1_000_000 },
      capacity: 1_000_000,
      display: "14.5",
      level: "good",
    },
    {
      name: "200K start, 300-token tools (17.5)",
      count: 20,
      tokensPerItem: 300,
      context: { totalContext: 200_000 },
      capacity: 200_000,
      display: "17.5",
      level: "good",
    },
    {
      name: "200K start, 900-token tools (32.5)",
      count: 20,
      tokensPerItem: 900,
      context: { totalContext: 200_000 },
      capacity: 200_000,
      display: "32.5",
      level: "warning",
    },
    {
      name: "32K start (56.9 from 56.875)",
      count: 20,
      tokensPerItem: 300,
      context: { totalContext: 32_000 },
      capacity: 32_000,
      display: "56.9",
      level: "slow-down",
    },
    {
      name: "60K free later in a session (85)",
      count: 20,
      tokensPerItem: 900,
      context: { freeContext: 60_000 },
      capacity: 60_000,
      display: "85",
      level: "strong-warning",
    },
  ];

  for (const example of examples) {
    // At default multiplier 5, 1 item (0.5 points) equals capacity / 500 tokens.
    assert.equal(example.capacity % 500, 0);
    const offsetTokens = example.capacity / 500;
    const baseTokens = example.count * example.tokensPerItem;

    const pairs = [
      { count: example.count + 1, tokens: baseTokens - offsetTokens },
      { count: example.count, tokens: baseTokens },
      { count: example.count - 1, tokens: baseTokens + offsetTokens },
      { count: example.count - 2, tokens: baseTokens + 2 * offsetTokens },
    ];

    const baseline = expectedScore(example.count, baseTokens, example.capacity);
    assert.equal(baseline.display, example.display, example.name);
    assert.equal(baseline.level, example.level, example.name);

    for (const pair of pairs) {
      const result = calculateLoadScore({
        items: makeLoad(pair.count, pair.tokens),
        ...example.context,
      });
      assertLoadMatches(result, pair.count, pair.tokens, example.capacity);
      assert.ok(Math.abs(result.rawScore - baseline.raw) <= RAW_TOLERANCE);
      assert.equal(result.display, example.display);
      assert.equal(result.level, example.level);
    }
  }
});

test("one-token steps around half-up boundaries at all three level transitions stay aligned under item-token exchange", () => {
  const capacity = 100_000;
  const offsetTokens = capacity / 500; // 200 tokens per item at multiplier 5
  const transitions = [
    {
      name: "good to warning (25)",
      count: 10,
      tieTokens: 7_980,
      below: { display: "24.9", level: "good" },
      atAndAbove: { display: "25", level: "warning" },
    },
    {
      name: "warning to slow-down (50)",
      count: 10,
      tieTokens: 17_980,
      below: { display: "49.9", level: "warning" },
      atAndAbove: { display: "50", level: "slow-down" },
    },
    {
      name: "slow-down to strong-warning (75)",
      count: 10,
      tieTokens: 27_980,
      below: { display: "74.9", level: "slow-down" },
      atAndAbove: { display: "75", level: "strong-warning" },
    },
  ];

  for (const transition of transitions) {
    for (const step of [-1, 0, 1]) {
      const expectedEdge = step < 0 ? transition.below : transition.atAndAbove;
      const baseTokens = transition.tieTokens + step;

      for (const deltaItems of [-1, 0, 1]) {
        const count = transition.count + deltaItems;
        const tokens = baseTokens - deltaItems * offsetTokens;
        const result = calculateLoadScore({
          items: makeLoad(count, tokens),
          totalContext: capacity,
        });
        assertLoadMatches(result, count, tokens, capacity);
        assert.equal(result.display, expectedEdge.display, transition.name);
        assert.equal(result.level, expectedEdge.level, transition.name);
      }
    }
  }
});

test("later 60K free-context boundary rounds half up at 74.95 with one-token steps and item-token exchange", () => {
  const capacity = 60_000;
  const offsetTokens = capacity / 500; // 120 tokens per item at multiplier 5
  const count = 20;
  const tieTokens = 15_588; // 20/2 + (250 * 15588)/60000 = 10 + 64.95 = 74.95

  for (const step of [-1, 0, 1]) {
    const expectedDisplay = step < 0 ? "74.9" : "75";
    const expectedLevel = step < 0 ? "slow-down" : "strong-warning";

    for (const deltaItems of [-1, 0, 1]) {
      const itemCount = count + deltaItems;
      const totalTokens = tieTokens + step - deltaItems * offsetTokens;
      const result = calculateLoadScore({
        items: makeLoad(itemCount, totalTokens),
        freeContext: capacity,
      });
      assertLoadMatches(result, itemCount, totalTokens, capacity);
      assert.equal(result.display, expectedDisplay);
      assert.equal(result.level, expectedLevel);
    }
  }
});

test("nondefault multiplier uses its own compensating token step and half-up boundary", () => {
  const capacity = 100_000;
  const multiplier = 4;
  // At multiplier 4, 1 item (0.5 points) equals capacity / 400 = 250 tokens.
  const offsetTokens = capacity / (100 * multiplier);
  assert.equal(offsetTokens, 250);

  const count = 10;
  const tieTokens = 9_975; // 10/2 + (200 * 9975)/100000 = 5 + 19.95 = 24.95

  for (const step of [-1, 0, 1]) {
    const expectedDisplay = step < 0 ? "24.9" : "25";
    const expectedLevel = step < 0 ? "good" : "warning";

    for (const deltaItems of [-1, 0, 1]) {
      const itemCount = count + deltaItems;
      const totalTokens = tieTokens + step - deltaItems * offsetTokens;
      const result = calculateLoadScore({
        items: makeLoad(itemCount, totalTokens),
        totalContext: capacity,
        multiplier,
      });
      assertLoadMatches(result, itemCount, totalTokens, capacity, multiplier);
      assert.equal(result.display, expectedDisplay);
      assert.equal(result.level, expectedLevel);
    }
  }
});

test("retained unloaded text stays counted and unseen code-mode definitions are ignored", () => {
  const capacity = 32_000;
  const baseCount = 20;
  const baseTokens = 6_000;

  // Replace one loaded tool with retained text (unloaded, still in context)
  // and add unseen code-mode definitions plus an unloaded skill without retained text.
  const retainedControl = calculateLoadScore({
    items: [
      ...makeLoad(baseCount - 1, baseTokens - 300),
      { kind: "skill", tokens: 300, loaded: false, inContext: true },
      { kind: "tool", tokens: 999, loaded: true, definitionInContext: false },
      {
        kind: "tool",
        tokens: 1_500,
        loaded: false,
        definitionInContext: false,
      },
      { kind: "skill", tokens: 777, loaded: false },
    ],
    totalContext: capacity,
  });
  assertLoadMatches(retainedControl, baseCount, baseTokens, capacity);
  assert.equal(retainedControl.display, "56.9");
  assert.equal(retainedControl.level, "slow-down");

  // Exchange one loaded item for offsetTokens, keeping a resident unloaded skill
  // in the freeContext denominator so capacity stays 60,000.
  const freeTargetCapacity = 60_000;
  const residentTokens = 1_200;
  const freeOffset = freeTargetCapacity / 500; // 120 tokens
  const residentControl = calculateLoadScore({
    items: [
      ...makeLoad(18, 18_000 + freeOffset - residentTokens),
      { kind: "skill", tokens: residentTokens, loaded: false, resident: true },
      { kind: "tool", tokens: 4_000, loaded: true, definitionInContext: false },
    ],
    freeContext: freeTargetCapacity - residentTokens,
  });
  assertLoadMatches(
    residentControl,
    19,
    18_000 + freeOffset,
    freeTargetCapacity,
  );
  assert.equal(residentControl.display, "85");
  assert.equal(residentControl.level, "strong-warning");
});
