import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

test("minus-one adjustment matches all five published examples by integer arithmetic", () => {
  const examples = [
    {
      name: "20 tools of 900 tokens at 1M",
      input: { items: loadedTools(20, 900), totalContext: 1_000_000 },
      count: 20,
      tokens: 18_000,
      capacity: 1_000_000,
      ordinary: "14.5",
      adjusted: "14",
    },
    {
      name: "20 tools of 300 tokens at 200K",
      input: { items: loadedTools(20, 300), totalContext: 200_000 },
      count: 20,
      tokens: 6_000,
      capacity: 200_000,
      ordinary: "17.5",
      adjusted: "17",
    },
    {
      name: "20 tools of 900 tokens at 200K",
      input: { items: loadedTools(20, 900), totalContext: 200_000 },
      count: 20,
      tokens: 18_000,
      capacity: 200_000,
      ordinary: "32.5",
      adjusted: "32",
    },
    {
      name: "20 tools of 300 tokens at 32K",
      input: { items: loadedTools(20, 300), totalContext: 32_000 },
      count: 20,
      tokens: 6_000,
      capacity: 32_000,
      ordinary: "56.9",
      adjusted: "56.4",
    },
    {
      name: "20 tools of 900 tokens with 60K free",
      input: { items: loadedTools(20, 900), freeContext: 60_000 },
      count: 20,
      tokens: 18_000,
      capacity: 60_000,
      ordinary: "85",
      adjusted: "84.5",
    },
  ];

  for (const example of examples) {
    const ordinary = calculateLoadScore(example.input);
    const adjusted = calculateLoadScore(example.input, -1);
    const { count, tokens, capacity } = example;

    assert.equal(ordinary.itemCount, count, example.name);
    assert.equal(adjusted.itemCount, count - 1, example.name);
    assert.equal(ordinary.tokensUsed, tokens, example.name);
    assert.equal(adjusted.tokensUsed, tokens, example.name);
    assert.equal(ordinary.contextCapacity, capacity, example.name);
    assert.equal(adjusted.contextCapacity, capacity, example.name);
    assert.ok(
      Math.abs(ordinary.percentUsed - (tokens * 100) / capacity) < 1e-12,
      example.name,
    );
    assert.equal(adjusted.percentUsed, ordinary.percentUsed, example.name);

    // Score is (count + 5 * tokens * 100 / capacity) / 2.
    // Work in tenths with integers and round half up.
    const ordinaryNumerator = count * capacity + 500 * tokens;
    const adjustedNumerator = (count - 1) * capacity + 500 * tokens;
    const denominator = 2 * capacity;
    const ordinaryTenths = Math.floor(
      (10 * ordinaryNumerator + denominator / 2) / denominator,
    );
    const adjustedTenths = Math.floor(
      (10 * adjustedNumerator + denominator / 2) / denominator,
    );
    const formatTenths = (tenths) =>
      tenths % 10 === 0
        ? String(tenths / 10)
        : `${Math.floor(tenths / 10)}.${tenths % 10}`;

    assert.equal(ordinary.display, example.ordinary, example.name);
    assert.equal(adjusted.display, example.adjusted, example.name);
    assert.equal(ordinary.display, formatTenths(ordinaryTenths), example.name);
    assert.equal(adjusted.display, formatTenths(adjustedTenths), example.name);
    assert.equal(
      ordinary.rawScore,
      (count + (5 * tokens * 100) / capacity) / 2,
      example.name,
    );
    assert.equal(
      adjusted.rawScore,
      (count - 1 + (5 * tokens * 100) / capacity) / 2,
      example.name,
    );
    assert.equal(
      ordinary.level,
      ordinaryTenths >= 750
        ? "strong-warning"
        : ordinaryTenths >= 500
          ? "slow-down"
          : ordinaryTenths >= 250
            ? "warning"
            : "good",
      example.name,
    );
    assert.equal(
      adjusted.level,
      adjustedTenths >= 750
        ? "strong-warning"
        : adjustedTenths >= 500
          ? "slow-down"
          : adjustedTenths >= 250
            ? "warning"
            : "good",
      example.name,
    );
  }
});

test("rounding after adjustment can move the displayed score and level across a boundary", () => {
  const input = { items: loadedTools(1, 9_784), totalContext: 100_000 };
  const ordinary = calculateLoadScore(input);
  const adjusted = calculateLoadScore(input, -1);

  // Ordinary: (1 * 100000 + 500 * 9784) / 200000 = 24.96.
  // Adjusted: (0 * 100000 + 500 * 9784) / 200000 = 24.46.
  assert.equal(ordinary.display, "25");
  assert.equal(ordinary.level, "warning");
  assert.equal(adjusted.display, "24.5");
  assert.equal(adjusted.level, "good");
  assert.equal(adjusted.itemCount, 0);
  assert.equal(adjusted.tokensUsed, ordinary.tokensUsed);
  assert.equal(adjusted.contextCapacity, ordinary.contextCapacity);
  assert.equal(adjusted.percentUsed, ordinary.percentUsed);
});

test("adjustment counts retained skills and measured residents, skips unseen tools, and uses custom multiplier", () => {
  const input = {
    items: [
      {
        kind: "skill",
        tokens: 40,
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 25,
      },
      {
        kind: "tool",
        tokens: 9_000,
        loaded: true,
        definitionInContext: false,
      },
      { kind: "tool", tokens: 15, loaded: true },
    ],
    freeContext: 75,
    residentTokens: 10,
    residentCount: 1,
    multiplier: 3,
  };
  const ordinary = calculateLoadScore(input);
  const adjusted = calculateLoadScore(input, -1);

  // Two listed items count (40 + 15 tokens) plus one unlisted resident (10).
  // Measured capacity is 75 free + (25 + 10) resident = 110.
  // Ordinary is (3*110 + 300*65) / 220 = 19830/220 = 90.136... .
  // Adjusted is (2*110 + 300*65) / 220 = 19720/220 = 89.636... .
  assert.equal(ordinary.itemCount, 3);
  assert.equal(adjusted.itemCount, 2);
  assert.equal(ordinary.tokensUsed, 65);
  assert.equal(adjusted.tokensUsed, 65);
  assert.equal(ordinary.contextCapacity, 110);
  assert.equal(adjusted.contextCapacity, 110);
  assert.equal(ordinary.percentUsed, (65 * 100) / 110);
  assert.equal(adjusted.percentUsed, ordinary.percentUsed);
  assert.equal(ordinary.display, "90.1");
  assert.equal(adjusted.display, "89.6");
  assert.equal(ordinary.rawScore, (3 + (3 * 65 * 100) / 110) / 2);
  assert.equal(adjusted.rawScore, (2 + (3 * 65 * 100) / 110) / 2);
  assert.equal(ordinary.level, "strong-warning");
  assert.equal(adjusted.level, "strong-warning");
});

test("unknown capacity is preserved and a minus-one adjustment cannot make count negative", () => {
  const unknownInput = { items: loadedTools(2, 100) };
  const unknown = calculateLoadScore(unknownInput);
  const adjustedUnknown = calculateLoadScore(unknownInput, -1);
  assert.equal(unknown.display, "unknown");
  assert.equal(unknown.level, null);
  assert.equal(adjustedUnknown.itemCount, 1);
  assert.equal(adjustedUnknown.tokensUsed, unknown.tokensUsed);
  assert.equal(adjustedUnknown.contextCapacity, null);
  assert.equal(adjustedUnknown.percentUsed, null);
  assert.equal(adjustedUnknown.rawScore, null);
  assert.equal(adjustedUnknown.display, "unknown");
  assert.equal(adjustedUnknown.level, null);

  assert.throws(
    () => calculateLoadScore({ items: [] }, -1),
    /item count adjustment cannot make the count negative/,
  );
});
