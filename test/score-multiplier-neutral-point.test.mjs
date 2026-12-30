import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const tools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

function expectedHalfUp({ count, tokens, capacity, multiplierText }) {
  const [whole, fraction = ""] = multiplierText.split(".");
  const multiplierNum = BigInt(whole + fraction);
  const multiplierDen = 10n ** BigInt(fraction.length);
  const numerator =
    10n * BigInt(count) * multiplierDen * BigInt(capacity) +
    1000n * multiplierNum * BigInt(tokens);
  const denominator = 2n * multiplierDen * BigInt(capacity);
  const tenths = (2n * numerator + denominator) / (2n * denominator);
  const display =
    tenths % 10n === 0n ? `${tenths / 10n}` : `${tenths / 10n}.${tenths % 10n}`;
  const level =
    tenths >= 750n
      ? "strong-warning"
      : tenths >= 500n
        ? "slow-down"
        : tenths >= 250n
          ? "warning"
          : "good";
  return { display, level };
}

test("five documented examples anchor multiplier neutral points and score thresholds", () => {
  const examples = [
    {
      input: { items: tools(20, 900), totalContext: 1_000_000 },
      rawScore: 14.5,
      display: "14.5",
      level: "good",
    },
    {
      input: { items: tools(20, 300), totalContext: 200_000 },
      rawScore: 17.5,
      display: "17.5",
      level: "good",
    },
    {
      input: { items: tools(20, 900), totalContext: 200_000 },
      rawScore: 32.5,
      display: "32.5",
      level: "warning",
    },
    {
      input: { items: tools(20, 300), totalContext: 32_000 },
      rawScore: 56.875,
      display: "56.9",
      level: "slow-down",
    },
    {
      input: { items: tools(20, 900), freeContext: 60_000 },
      rawScore: 85,
      display: "85",
      level: "strong-warning",
    },
  ];

  for (const { input, rawScore, display, level } of examples) {
    const result = calculateLoadScore(input);
    assert.equal(result.rawScore, rawScore);
    assert.equal(result.display, display);
    assert.equal(result.level, level);
  }

  const noContextUse = [
    { kind: "skill", tokens: 0, loaded: true },
    { kind: "tool", tokens: 0, loaded: true },
  ];
  const neutralScores = [0, 1, 5, 100].map((multiplier) =>
    calculateLoadScore({
      items: noContextUse,
      totalContext: 10_000,
      multiplier,
    }),
  );
  for (const result of neutralScores) {
    assert.equal(result.itemCount, 2);
    assert.equal(result.tokensUsed, 0);
    assert.equal(result.rawScore, 1);
    assert.equal(result.display, "1");
    assert.equal(result.level, "good");
  }

  const sameCountDifferentUse = [0, 100, 900].map((tokens) =>
    calculateLoadScore({
      items: [{ kind: "tool", tokens, loaded: true }],
      totalContext: 10_000,
      multiplier: 0,
    }),
  );
  for (const result of sameCountDifferentUse) {
    assert.equal(result.itemCount, 1);
    assert.equal(result.rawScore, 0.5);
    assert.equal(result.display, "0.5");
    assert.equal(result.level, "good");
  }
});

test("counted items, retained text, hidden definitions, and released items vary independently", () => {
  const context = { totalContext: 10_000 };
  const cases = [
    {
      name: "loaded item contributes count and tokens",
      item: { kind: "skill", tokens: 400, loaded: true },
      count: 1,
      tokens: 400,
    },
    {
      name: "unloaded retained text contributes count and tokens",
      item: { kind: "skill", tokens: 400, loaded: false, inContext: true },
      count: 1,
      tokens: 400,
    },
    {
      name: "tool with hidden definition contributes neither",
      item: {
        kind: "tool",
        tokens: 400,
        loaded: true,
        definitionInContext: false,
      },
      count: 0,
      tokens: 0,
    },
    {
      name: "released item with no retained text contributes neither",
      item: { kind: "skill", tokens: 400, loaded: false, inContext: false },
      count: 0,
      tokens: 0,
    },
  ];
  for (const { name, item, count, tokens } of cases) {
    const result = calculateLoadScore({ items: [item], ...context });
    assert.equal(result.itemCount, count, name);
    assert.equal(result.tokensUsed, tokens, name);
  }
});

test("restoring multiplier crosses each half-up level boundary at the expected tenth", () => {
  const thresholds = [
    { multiplier: ["2.989", "2.99", "2.991"], threshold: "25" },
    { multiplier: ["7.989", "7.99", "7.991"], threshold: "50" },
    { multiplier: ["12.989", "12.99", "12.991"], threshold: "75" },
  ];
  const inputBase = {
    items: tools(20, 50),
    totalContext: 10_000,
  };
  const expectedAt = [
    ["24.9", "25", "25"],
    ["49.9", "50", "50"],
    ["74.9", "75", "75"],
  ];

  for (let index = 0; index < thresholds.length; index += 1) {
    const { multiplier } = thresholds[index];
    for (let probe = 0; probe < multiplier.length; probe += 1) {
      const multiplierText = multiplier[probe];
      const independentlyExpected = expectedHalfUp({
        count: 20,
        tokens: 1_000,
        capacity: 10_000,
        multiplierText,
      });
      assert.equal(independentlyExpected.display, expectedAt[index][probe]);
      const actual = calculateLoadScore({
        ...inputBase,
        multiplier: Number(multiplierText),
      });
      assert.equal(actual.display, independentlyExpected.display);
      assert.equal(actual.level, independentlyExpected.level);
    }
  }
});

test("measured free space includes residents, while unknown and empty loads stay defined", () => {
  const resident = {
    kind: "skill",
    tokens: 300,
    loaded: true,
    resident: true,
  };
  const measured = calculateLoadScore({
    items: [resident],
    freeContext: 9_700,
  });
  assert.equal(measured.itemCount, 1);
  assert.equal(measured.tokensUsed, 300);
  assert.equal(measured.contextCapacity, 10_000);
  assert.equal(measured.display, "8");
  assert.equal(measured.level, "good");

  const unknown = calculateLoadScore({
    items: [{ kind: "tool", tokens: 300, loaded: true }],
  });
  assert.equal(unknown.itemCount, 1);
  assert.equal(unknown.tokensUsed, 300);
  assert.equal(unknown.display, "unknown");
  assert.equal(unknown.level, null);

  const empty = calculateLoadScore({ items: [], totalContext: 10_000 });
  assert.equal(empty.itemCount, 0);
  assert.equal(empty.tokensUsed, 0);
  assert.equal(empty.display, "0");
  assert.equal(empty.level, "good");
});
