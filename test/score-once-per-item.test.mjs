import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateLoadScore,
  calculateResidentTokenTotal,
  exactLoadScoreRaw,
} from "../packages/core/src/load-score.ts";

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

function trackItemVisits(items) {
  let visits = 0;
  const tracked = new Proxy(items, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && /^\d+$/.test(prop)) {
        visits += 1;
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  return {
    items: tracked,
    getVisits: () => visits,
    reset: () => {
      visits = 0;
    },
  };
}

function makeLargeMixedItems(count) {
  return Array.from({ length: count }, (_, index) => {
    const mode = index % 6;
    if (mode === 0) {
      return {
        kind: "tool",
        tokens: 900,
        loaded: true,
      };
    }
    if (mode === 1) {
      return {
        kind: "tool",
        tokens: 300,
        loaded: true,
        definitionInContext: false,
      };
    }
    if (mode === 2) {
      return {
        kind: "skill",
        tokens: 200,
        loaded: false,
        inContext: true,
      };
    }
    if (mode === 3) {
      return {
        kind: "tool",
        tokens: 150,
        loaded: true,
        resident: true,
        residentTokens: 120,
      };
    }
    if (mode === 4) {
      return {
        kind: "skill",
        tokens: 0,
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: 250,
      };
    }
    return {
      kind: "skill",
      tokens: 400,
      loaded: false,
      resident: false,
    };
  });
}

function exactToDecimal(exact) {
  assert.ok(exact !== null);
  return Number(exact.numerator) / Number(exact.denominator);
}

test("all five examples match across public score, exact fraction and resident total", () => {
  const cases = [
    {
      items: loadedTools(20, 900),
      context: { totalContext: 1_000_000 },
      raw: 14.5,
      display: "14.5",
      level: "good",
    },
    {
      items: loadedTools(20, 300),
      context: { totalContext: 200_000 },
      raw: 17.5,
      display: "17.5",
      level: "good",
    },
    {
      items: loadedTools(20, 900),
      context: { totalContext: 200_000 },
      raw: 32.5,
      display: "32.5",
      level: "warning",
    },
    {
      items: loadedTools(20, 300),
      context: { freeContext: 32_000 },
      raw: 56.875,
      display: "56.9",
      level: "slow-down",
    },
    {
      items: loadedTools(20, 900),
      context: { freeContext: 60_000 },
      raw: 85,
      display: "85",
      level: "strong-warning",
    },
  ];

  for (const { items, context, raw, display, level } of cases) {
    const input = { items, ...context };
    const score = calculateLoadScore(input);
    const exact = exactLoadScoreRaw(input);
    const resident = calculateResidentTokenTotal(input);

    assert.equal(score.rawScore, raw);
    assert.equal(score.display, display);
    assert.equal(score.level, level);
    assert.equal(exactToDecimal(exact), raw);
    assert.equal(resident, 0);
  }
});

test("half-up display rounding governs level boundaries at 25, 50 and 75", () => {
  const cases = [
    { multiplier: 4.889, expectedDisplay: "24.9", expectedLevel: "good" },
    { multiplier: 4.89, expectedDisplay: "25", expectedLevel: "warning" },
    { multiplier: 4.9, expectedDisplay: "25", expectedLevel: "warning" },
    { multiplier: 9.889, expectedDisplay: "49.9", expectedLevel: "warning" },
    { multiplier: 9.89, expectedDisplay: "50", expectedLevel: "slow-down" },
    { multiplier: 9.9, expectedDisplay: "50", expectedLevel: "slow-down" },
    {
      multiplier: 14.889,
      expectedDisplay: "74.9",
      expectedLevel: "slow-down",
    },
    {
      multiplier: 14.89,
      expectedDisplay: "75",
      expectedLevel: "strong-warning",
    },
    {
      multiplier: 14.9,
      expectedDisplay: "75",
      expectedLevel: "strong-warning",
    },
  ];

  for (const { multiplier, expectedDisplay, expectedLevel } of cases) {
    const input = {
      items: [{ kind: "tool", tokens: 10_000, loaded: true }],
      totalContext: 100_000,
      multiplier,
    };
    const score = calculateLoadScore(input);
    const exact = exactLoadScoreRaw(input);
    assert.equal(score.display, expectedDisplay);
    assert.equal(score.level, expectedLevel);
    assert.ok(exact !== null);
    const tenths =
      (20n * exact.numerator + exact.denominator) / (2n * exact.denominator);
    assert.equal(
      `${tenths / 10n}${tenths % 10n ? `.${tenths % 10n}` : ""}`,
      expectedDisplay,
    );
  }
});

test("handles hidden definitions, retained text, removed measured items and changed multiplier", () => {
  const input = {
    items: [
      // Loaded tool whose definition is not yet in context (hidden definition)
      {
        kind: "tool",
        tokens: 500,
        loaded: true,
        definitionInContext: false,
        resident: true,
      },
      // Hidden tool with explicit measurement snapshot (still counted in resident capacity)
      {
        kind: "tool",
        tokens: 400,
        loaded: true,
        definitionInContext: false,
        resident: true,
        residentTokens: 300,
      },
      // Unloaded skill whose text is still retained in context
      {
        kind: "skill",
        tokens: 200,
        loaded: false,
        inContext: true,
      },
      // Measured resident item later removed from context (retained in residentTokens only)
      {
        kind: "tool",
        tokens: 0,
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: 700,
      },
      // Resident item whose tokens changed since measurement
      {
        kind: "skill",
        tokens: 300,
        loaded: true,
        resident: true,
        residentTokens: 100,
      },
      // Ordinary unloaded item
      {
        kind: "skill",
        tokens: 999,
        loaded: false,
      },
    ],
    freeContext: 8_900,
    multiplier: 2,
  };

  // Present: retained skill (200) + changed resident skill (300) => count 2, tokens 500
  // Resident measured: hidden snapshot (300) + removed measured (700) + changed resident (100) => 1100
  // Capacity: 8900 + 1100 = 10000
  // Percent used: 500 / 10000 * 100 = 5%
  // Raw score: (2 + 2 * 5) / 2 = 6
  const score = calculateLoadScore(input);
  const exact = exactLoadScoreRaw(input);
  const resident = calculateResidentTokenTotal(input);

  assert.equal(resident, 1_100);
  assert.equal(score.itemCount, 2);
  assert.equal(score.tokensUsed, 500);
  assert.equal(score.contextCapacity, 10_000);
  assert.equal(score.percentUsed, 5);
  assert.equal(score.rawScore, 6);
  assert.equal(score.display, "6");
  assert.equal(score.level, "good");
  assert.deepEqual(exact, { numerator: 120_000n, denominator: 20_000n });
});

test("uses exact decimal arithmetic for fractional tokens and exponents", () => {
  const input = {
    items: [
      { kind: "skill", tokens: 0.1, loaded: true, resident: true },
      { kind: "tool", tokens: 0.2, loaded: true, resident: true },
    ],
    freeContext: 9.7,
    multiplier: 1e-1,
  };

  const score = calculateLoadScore(input);
  const exact = exactLoadScoreRaw(input);
  const resident = calculateResidentTokenTotal(input);

  assert.equal(resident, 0.3);
  assert.equal(score.tokensUsed, 0.3);
  assert.equal(score.contextCapacity, 10);
  assert.equal(score.rawScore, 1.15);
  assert.equal(score.display, "1.2");
  assert.equal(exactToDecimal(exact), 1.15);
});

test("preserves range checks, adjustment behavior and unknown capacity handling", () => {
  const invalidInputs = [
    { items: [], residentTokens: 1 },
    { items: [], residentCount: 1 },
    { items: [], residentTokens: 1, residentCount: 0 },
    { items: [], residentTokens: -1, residentCount: 1 },
    { items: [], residentTokens: 1, residentCount: 0.5 },
    {
      items: [{ kind: "tool", tokens: -1, loaded: true }],
      totalContext: 100,
    },
    {
      items: [
        {
          kind: "tool",
          tokens: 10,
          loaded: false,
          inContext: false,
          resident: true,
          residentTokens: Number.NaN,
        },
      ],
      freeContext: 100,
    },
  ];

  for (const input of invalidInputs) {
    assert.throws(() => calculateLoadScore(input), RangeError);
    assert.throws(() => exactLoadScoreRaw(input), RangeError);
    assert.throws(() => calculateResidentTokenTotal(input), RangeError);
  }

  for (const badContext of [
    { items: [], totalContext: -1 },
    { items: [], freeContext: Number.POSITIVE_INFINITY },
    { items: [], totalContext: 100, multiplier: -1 },
  ]) {
    assert.throws(() => calculateLoadScore(badContext), RangeError);
    assert.throws(() => exactLoadScoreRaw(badContext), RangeError);
  }

  // Negative adjustment below zero is refused by all three APIs.
  const empty = { items: [], totalContext: 1000 };
  assert.throws(() => calculateLoadScore(empty, -1), RangeError);
  assert.throws(() => exactLoadScoreRaw(empty, -1), RangeError);
  assert.throws(() => calculateResidentTokenTotal(empty, -1), RangeError);

  // Adjustment of -1 reduces item count by 1 without affecting resident tokens.
  const oneResident = {
    items: [{ kind: "skill", tokens: 100, loaded: true, resident: true }],
    freeContext: 900,
  };
  assert.equal(calculateResidentTokenTotal(oneResident, -1), 100);
  const adjustedScore = calculateLoadScore(oneResident, -1);
  assert.equal(adjustedScore.itemCount, 0);
  assert.equal(adjustedScore.tokensUsed, 100);
  assert.equal(adjustedScore.contextCapacity, 1000);
  assert.equal(adjustedScore.rawScore, 25);
  assert.equal(exactToDecimal(exactLoadScoreRaw(oneResident, -1)), 25);

  // Unknown capacity returns unknown display and null rawScore/exact fraction.
  const unknown = {
    items: [{ kind: "tool", tokens: 250, loaded: true, resident: true }],
  };
  assert.equal(calculateResidentTokenTotal(unknown), 250);
  assert.equal(exactLoadScoreRaw(unknown), null);
  const unknownScore = calculateLoadScore(unknown);
  assert.equal(unknownScore.itemCount, 1);
  assert.equal(unknownScore.tokensUsed, 250);
  assert.equal(unknownScore.contextCapacity, null);
  assert.equal(unknownScore.percentUsed, null);
  assert.equal(unknownScore.rawScore, null);
  assert.equal(unknownScore.display, "unknown");
  assert.equal(unknownScore.level, null);
});

test("visits each item once per call on a large mixed input", () => {
  const itemCount = 12_000;
  const rawItems = makeLargeMixedItems(itemCount);
  const tracked = trackItemVisits(rawItems);
  const input = { items: tracked.items, freeContext: 10_000_000 };

  tracked.reset();
  const score = calculateLoadScore(input);
  assert.equal(tracked.getVisits(), itemCount);

  tracked.reset();
  const exact = exactLoadScoreRaw(input);
  assert.equal(tracked.getVisits(), itemCount);

  tracked.reset();
  const resident = calculateResidentTokenTotal(input);
  assert.equal(tracked.getVisits(), itemCount);

  assert.equal(score.itemCount, 6_000);
  assert.equal(score.tokensUsed, 2_500_000);
  assert.equal(resident, 740_000);
  assert.equal(score.contextCapacity, 10_740_000);
  assert.ok(exact !== null);
  assert.ok(Math.abs(exactToDecimal(exact) - score.rawScore) < 1e-12);
});
