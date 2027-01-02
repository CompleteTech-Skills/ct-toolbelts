import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateFirstDefinitionCost } from "../packages/core/src/score-first-definition-cost.ts";
import { compareRetentionUncertainty } from "../packages/core/src/score-retention-uncertainty.ts";

function toDecimalFraction(value) {
  const [mantissa, expText] = value.toString().toLowerCase().split("e");
  const [whole, decimal = ""] = mantissa.split(".");
  const exp = Number(expText ?? 0) - decimal.length;
  const digits = BigInt(whole + decimal);
  return exp >= 0
    ? { num: digits * 10n ** BigInt(exp), den: 1n }
    : { num: digits, den: 10n ** BigInt(-exp) };
}

function addFrac(a, b) {
  const den = a.den > b.den ? a.den : b.den;
  return { num: a.num * (den / a.den) + b.num * (den / b.den), den };
}

function subFrac(a, b) {
  const den = a.den > b.den ? a.den : b.den;
  return { num: a.num * (den / a.den) - b.num * (den / b.den), den };
}

function fracToNumber(frac) {
  const neg = frac.num < 0n;
  const absNum = neg ? -frac.num : frac.num;
  const whole = absNum / frac.den;
  const rem = absNum % frac.den;
  if (rem === 0n) return neg ? -Number(whole) : Number(whole);
  const scale = frac.den.toString().length - 1;
  const val = Number(`${whole}.${rem.toString().padStart(scale, "0")}`);
  return neg ? -val : val;
}

/** Independent exact rational oracle for score, half-up display, and level. */
function expectedScore({ itemCount, tokensUsed, capacity, multiplier = 5 }) {
  if (capacity === null || capacity === 0) {
    return {
      itemCount,
      tokensUsed,
      contextCapacity: capacity,
      rawScore: null,
      display: "unknown",
      level: null,
    };
  }
  const tokens = toDecimalFraction(tokensUsed);
  const cap = toDecimalFraction(capacity);
  const mult = toDecimalFraction(multiplier);
  const scale = mult.den * tokens.den * cap.num;
  const rawNum =
    BigInt(itemCount) * scale + 100n * mult.num * tokens.num * cap.den;
  const rawDen = 2n * scale;
  const tenths = (20n * rawNum + rawDen) / (2n * rawDen);
  const fractional = tenths % 10n;
  const display = `${tenths / 10n}${fractional ? `.${fractional}` : ""}`;
  const level =
    tenths >= 750n
      ? "strong-warning"
      : tenths >= 500n
        ? "slow-down"
        : tenths >= 250n
          ? "warning"
          : "good";
  return {
    itemCount,
    tokensUsed,
    contextCapacity: capacity,
    rawScore: Number(rawNum) / Number(rawDen),
    display,
    level,
  };
}

function assertMatchesExpected(actual, expected) {
  assert.equal(actual.itemCount, expected.itemCount);
  assert.equal(actual.tokensUsed, expected.tokensUsed);
  assert.equal(actual.contextCapacity, expected.contextCapacity);
  assert.equal(actual.display, expected.display);
  assert.equal(actual.level, expected.level);
  if (expected.rawScore === null) {
    assert.equal(actual.rawScore, null);
  } else {
    assert.ok(Math.abs(actual.rawScore - expected.rawScore) < 1e-12);
  }
}

function withRetention(input, uncertainIndex, retained) {
  return {
    ...input,
    items: input.items.map((item, idx) =>
      idx === uncertainIndex ? { ...item, inContext: retained } : item,
    ),
  };
}

function applyToolTokens(input, toolIndex, visibleTokens) {
  return {
    ...input,
    items: input.items.map((item, idx) =>
      idx === toolIndex
        ? { ...item, tokens: visibleTokens, definitionInContext: true }
        : item,
    ),
  };
}

const hiddenTool = (tokens = 0, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  definitionInContext: false,
  ...extra,
});

const unloadedSkill = (tokens, extra = {}) => ({
  kind: "skill",
  tokens,
  loaded: false,
  inContext: false,
  ...extra,
});

test("baseline controls match 14.5, 17.5, 32.5, 56.9, and 85 including free space plus resident tokens", () => {
  const examples = [
    {
      count: 20,
      tokensEach: 900,
      context: { totalContext: 1_000_000 },
      raw: 14.5,
      display: "14.5",
      level: "good",
    },
    {
      count: 20,
      tokensEach: 300,
      context: { totalContext: 200_000 },
      raw: 17.5,
      display: "17.5",
      level: "good",
    },
    {
      count: 20,
      tokensEach: 900,
      context: { totalContext: 200_000 },
      raw: 32.5,
      display: "32.5",
      level: "warning",
    },
    {
      count: 20,
      tokensEach: 300,
      context: { freeContext: 32_000 },
      raw: 56.875,
      display: "56.9",
      level: "slow-down",
    },
    {
      count: 20,
      tokensEach: 900,
      context: { freeContext: 60_000 },
      raw: 85,
      display: "85",
      level: "strong-warning",
    },
  ];

  for (const ex of examples) {
    const items = Array.from({ length: ex.count }, () => ({
      kind: "tool",
      tokens: ex.tokensEach,
      loaded: true,
      definitionInContext: true,
    }));
    const capacity = ex.context.totalContext ?? ex.context.freeContext;
    const expected = expectedScore({
      itemCount: ex.count,
      tokensUsed: ex.count * ex.tokensEach,
      capacity,
    });
    assert.equal(expected.rawScore, ex.raw);
    assert.equal(expected.display, ex.display);
    assert.equal(expected.level, ex.level);

    const bounds = compareRetentionUncertainty({ items, ...ex.context });
    assertMatchesExpected(bounds.noneRetained, expected);
    assertMatchesExpected(bounds.allRetained, expected);
    assert.equal(bounds.levelsDiffer, false);

    // Repeating disclosure on the last tool never adds another item.
    const repeat = calculateFirstDefinitionCost(
      { items, ...ex.context },
      ex.count - 1,
      ex.tokensEach,
    );
    assert.equal(repeat.firstDisclosure, false);
    assert.equal(repeat.itemCountDelta, 0);
    assert.equal(repeat.tokenDelta, 0);
    assertMatchesExpected(repeat.after, expected);
  }

  // Later session where freeContext plus listed/unlisted residentTokens gives the same capacity.
  const laterListed = {
    items: [
      {
        kind: "skill",
        tokens: 300,
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 300,
      },
      ...Array.from({ length: 18 }, () => ({
        kind: "tool",
        tokens: 300,
        loaded: true,
        definitionInContext: true,
      })),
      hiddenTool(0),
    ],
    freeContext: 31_700,
  };
  const laterReveal = calculateFirstDefinitionCost(laterListed, 19, 300);
  const expectedLater = expectedScore({
    itemCount: 20,
    tokensUsed: 6_000,
    capacity: 32_000,
  });
  assert.equal(laterReveal.firstDisclosure, true);
  assert.equal(laterReveal.itemCountDelta, 1);
  assert.equal(laterReveal.tokenDelta, 300);
  assertMatchesExpected(laterReveal.after, expectedLater);

  const laterUnlisted = {
    items: [
      ...Array.from({ length: 19 }, () => ({
        kind: "tool",
        tokens: 900,
        loaded: true,
        definitionInContext: true,
      })),
    ],
    freeContext: 59_100,
    residentTokens: 900,
    residentCount: 1,
  };
  const unlistedBounds = compareRetentionUncertainty(laterUnlisted);
  const expectedUnlisted = expectedScore({
    itemCount: 20,
    tokensUsed: 18_000,
    capacity: 60_000,
  });
  assertMatchesExpected(unlistedBounds.noneRetained, expectedUnlisted);
  assertMatchesExpected(unlistedBounds.allRetained, expectedUnlisted);
  assert.equal(unlistedBounds.levelsDiffer, false);
});

test("revealing a code-mode tool crosses warning only when an earlier unloaded skill remains", () => {
  // With totalContext = 1000 and multiplier = 5:
  //   noneRetained before: 0 items, 0 tokens -> raw 0, "0" (good)
  //   noneRetained after reveal(90): 1 item, 90 tokens -> raw 23, "23" (good)
  //   allRetained before: 1 item, 5.8 tokens -> raw 1.95, "2" (good)
  //   allRetained after reveal(90): 2 items, 95.8 tokens -> raw 24.95, "25" (warning, half-up)
  const base = {
    items: [unloadedSkill(5.8), hiddenTool(0)],
    totalContext: 1_000,
    multiplier: 5,
  };
  const snapshotCopy = structuredClone(base);

  const beforeBounds = compareRetentionUncertainty({
    ...base,
    uncertainItemIndexes: [0],
  });
  assertMatchesExpected(
    beforeBounds.noneRetained,
    expectedScore({ itemCount: 0, tokensUsed: 0, capacity: 1_000 }),
  );
  assertMatchesExpected(
    beforeBounds.allRetained,
    expectedScore({ itemCount: 1, tokensUsed: 5.8, capacity: 1_000 }),
  );
  assert.equal(beforeBounds.levelsDiffer, false);

  const noneReveal = calculateFirstDefinitionCost(
    withRetention(base, 0, false),
    1,
    90,
  );
  const allReveal = calculateFirstDefinitionCost(
    withRetention(base, 0, true),
    1,
    90,
  );

  assert.equal(noneReveal.firstDisclosure, true);
  assert.equal(noneReveal.itemCountDelta, 1);
  assert.equal(noneReveal.tokenDelta, 90);
  assert.deepEqual(noneReveal.crossedLevels, []);
  assertMatchesExpected(
    noneReveal.after,
    expectedScore({ itemCount: 1, tokensUsed: 90, capacity: 1_000 }),
  );

  assert.equal(allReveal.firstDisclosure, true);
  assert.equal(allReveal.itemCountDelta, 1);
  assert.equal(allReveal.tokenDelta, 90);
  assert.deepEqual(allReveal.crossedLevels, ["warning"]);
  assertMatchesExpected(
    allReveal.after,
    expectedScore({ itemCount: 2, tokensUsed: 95.8, capacity: 1_000 }),
  );

  // Order independence: revealing first and then varying retention yields the exact same endpoints.
  const afterBounds = compareRetentionUncertainty({
    ...applyToolTokens(base, 1, 90),
    uncertainItemIndexes: [0],
  });
  assert.deepEqual(afterBounds.noneRetained, noneReveal.after);
  assert.deepEqual(afterBounds.allRetained, allReveal.after);
  assert.equal(afterBounds.levelsDiffer, true);

  // Input snapshot is never mutated.
  assert.deepEqual(base, snapshotCopy);
});

test("expanding the same tool definition again never adds another item at either retention endpoint", () => {
  const afterFirstReveal = {
    items: [
      unloadedSkill(5.8),
      { kind: "tool", tokens: 90, loaded: true, definitionInContext: true },
    ],
    totalContext: 1_000,
    multiplier: 5,
  };

  // Identical repeat reveal changes nothing.
  for (const retained of [false, true]) {
    const repeat = calculateFirstDefinitionCost(
      withRetention(afterFirstReveal, 0, retained),
      1,
      90,
    );
    assert.equal(repeat.firstDisclosure, false);
    assert.equal(repeat.itemCountDelta, 0);
    assert.equal(repeat.tokenDelta, 0);
    assert.equal(repeat.rawScoreDelta, 0);
    assert.equal(repeat.countChange.delta, 0);
    assert.equal(repeat.countChange.scoreDelta, 0);
    assert.deepEqual(repeat.crossedLevels, []);
  }

  // Expanding 90 -> 192 adds 102 tokens and 0 items at both endpoints:
  //   noneRetained: 1 item, 192 tokens -> raw 48.5, "48.5" (warning)
  //   allRetained:  2 items, 197.8 tokens -> raw 50.45, "50.5" (slow-down)
  const expectedDelta = fracToNumber(
    subFrac(toDecimalFraction(192), toDecimalFraction(90)),
  );
  const noneExpand = calculateFirstDefinitionCost(
    withRetention(afterFirstReveal, 0, false),
    1,
    192,
  );
  const allExpand = calculateFirstDefinitionCost(
    withRetention(afterFirstReveal, 0, true),
    1,
    192,
  );

  assert.equal(noneExpand.firstDisclosure, false);
  assert.equal(noneExpand.itemCountDelta, 0);
  assert.equal(noneExpand.tokenDelta, expectedDelta);
  assert.equal(noneExpand.countChange.scoreDelta, 0);
  assert.deepEqual(noneExpand.crossedLevels, ["warning"]);
  assertMatchesExpected(
    noneExpand.after,
    expectedScore({ itemCount: 1, tokensUsed: 192, capacity: 1_000 }),
  );

  assert.equal(allExpand.firstDisclosure, false);
  assert.equal(allExpand.itemCountDelta, 0);
  assert.equal(allExpand.tokenDelta, expectedDelta);
  assert.equal(allExpand.countChange.scoreDelta, 0);
  assert.deepEqual(allExpand.crossedLevels, ["slow-down"]);
  assertMatchesExpected(
    allExpand.after,
    expectedScore({ itemCount: 2, tokensUsed: 197.8, capacity: 1_000 }),
  );

  const afterExpandBounds = compareRetentionUncertainty({
    ...applyToolTokens(afterFirstReveal, 1, 192),
    uncertainItemIndexes: [0],
  });
  assert.deepEqual(afterExpandBounds.noneRetained, noneExpand.after);
  assert.deepEqual(afterExpandBounds.allRetained, allExpand.after);
  assert.equal(afterExpandBounds.levelsDiffer, true);
});

test("custom multiplier with freeContext and residentTokens stays pinned across disclosure and expansion", () => {
  // freeContext (800) + residentTokens (200) = capacity 1000 throughout.
  // multiplier = 2:
  //   noneRetained before: 1 item (resident skill, 400 tokens) -> raw 40.5, "40.5" (warning)
  //   allRetained before:  2 items (400 + 80 = 480 tokens) -> raw 49, "49" (warning)
  //   First reveal(10):
  //     noneRetained: 2 items, 410 tokens -> raw 42, "42" (warning)
  //     allRetained:  3 items, 490 tokens -> raw 50.5, "50.5" (slow-down)
  //   Second expansion(10 -> 30):
  //     noneRetained: 2 items, 430 tokens -> raw 44, "44" (warning)
  //     allRetained:  3 items, 510 tokens -> raw 52.5, "52.5" (slow-down)
  const base = {
    items: [
      {
        kind: "skill",
        tokens: 400,
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 200,
      },
      unloadedSkill(80),
      hiddenTool(0),
    ],
    freeContext: 800,
    multiplier: 2,
  };

  const beforeBounds = compareRetentionUncertainty({
    ...base,
    uncertainItemIndexes: [1],
  });
  assertMatchesExpected(
    beforeBounds.noneRetained,
    expectedScore({
      itemCount: 1,
      tokensUsed: 400,
      capacity: 1_000,
      multiplier: 2,
    }),
  );
  assertMatchesExpected(
    beforeBounds.allRetained,
    expectedScore({
      itemCount: 2,
      tokensUsed: 480,
      capacity: 1_000,
      multiplier: 2,
    }),
  );
  assert.equal(beforeBounds.levelsDiffer, false);

  const noneReveal = calculateFirstDefinitionCost(
    withRetention(base, 1, false),
    2,
    10,
  );
  const allReveal = calculateFirstDefinitionCost(
    withRetention(base, 1, true),
    2,
    10,
  );
  assert.equal(noneReveal.itemCountDelta, 1);
  assert.equal(allReveal.itemCountDelta, 1);
  assert.deepEqual(noneReveal.crossedLevels, []);
  assert.deepEqual(allReveal.crossedLevels, ["slow-down"]);
  assertMatchesExpected(
    noneReveal.after,
    expectedScore({
      itemCount: 2,
      tokensUsed: 410,
      capacity: 1_000,
      multiplier: 2,
    }),
  );
  assertMatchesExpected(
    allReveal.after,
    expectedScore({
      itemCount: 3,
      tokensUsed: 490,
      capacity: 1_000,
      multiplier: 2,
    }),
  );

  const afterFirst = applyToolTokens(base, 2, 10);
  const noneExpand = calculateFirstDefinitionCost(
    withRetention(afterFirst, 1, false),
    2,
    30,
  );
  const allExpand = calculateFirstDefinitionCost(
    withRetention(afterFirst, 1, true),
    2,
    30,
  );
  const expectedExpandTokens = fracToNumber(
    addFrac(toDecimalFraction(490), toDecimalFraction(20)),
  );
  assert.equal(noneExpand.firstDisclosure, false);
  assert.equal(noneExpand.itemCountDelta, 0);
  assert.equal(noneExpand.tokenDelta, 20);
  assert.equal(allExpand.firstDisclosure, false);
  assert.equal(allExpand.itemCountDelta, 0);
  assert.equal(allExpand.tokenDelta, 20);
  assertMatchesExpected(
    noneExpand.after,
    expectedScore({
      itemCount: 2,
      tokensUsed: 430,
      capacity: 1_000,
      multiplier: 2,
    }),
  );
  assertMatchesExpected(
    allExpand.after,
    expectedScore({
      itemCount: 3,
      tokensUsed: expectedExpandTokens,
      capacity: 1_000,
      multiplier: 2,
    }),
  );
});

test("unknown capacity stays unknown across uncertain retention, first reveal, and second expansion", () => {
  const base = {
    items: [unloadedSkill(120), hiddenTool(0)],
  };

  const beforeBounds = compareRetentionUncertainty({
    ...base,
    uncertainItemIndexes: [0],
  });
  assertMatchesExpected(
    beforeBounds.noneRetained,
    expectedScore({ itemCount: 0, tokensUsed: 0, capacity: null }),
  );
  assertMatchesExpected(
    beforeBounds.allRetained,
    expectedScore({ itemCount: 1, tokensUsed: 120, capacity: null }),
  );
  assert.equal(beforeBounds.levelsDiffer, false);

  for (const [retained, baseCount, baseTokens] of [
    [false, 0, 0],
    [true, 1, 120],
  ]) {
    const first = calculateFirstDefinitionCost(
      withRetention(base, 0, retained),
      1,
      45,
    );
    assert.equal(first.firstDisclosure, true);
    assert.equal(first.itemCountDelta, 1);
    assert.equal(first.tokenDelta, 45);
    assert.equal(first.rawScoreDelta, null);
    assert.deepEqual(first.crossedLevels, []);
    assertMatchesExpected(
      first.after,
      expectedScore({
        itemCount: baseCount + 1,
        tokensUsed: baseTokens + 45,
        capacity: null,
      }),
    );

    const second = calculateFirstDefinitionCost(
      withRetention(applyToolTokens(base, 1, 45), 0, retained),
      1,
      95,
    );
    assert.equal(second.firstDisclosure, false);
    assert.equal(second.itemCountDelta, 0);
    assert.equal(second.tokenDelta, 50);
    assert.equal(second.rawScoreDelta, null);
    assert.deepEqual(second.crossedLevels, []);
    assertMatchesExpected(
      second.after,
      expectedScore({
        itemCount: baseCount + 1,
        tokensUsed: baseTokens + 95,
        capacity: null,
      }),
    );
  }
});

test("rejects mixing disclosure targets and uncertain retention selections improperly", () => {
  const base = {
    items: [unloadedSkill(50), hiddenTool(0)],
    totalContext: 1_000,
  };

  assert.throws(
    () => compareRetentionUncertainty({ ...base, uncertainItemIndexes: [1] }),
    /must identify an unloaded item whose retention is unknown/,
  );
  assert.throws(
    () => calculateFirstDefinitionCost(base, 0, 50),
    /Target item must be a tool/,
  );
  assert.equal(calculateLoadScore(base).display, "0");
});
