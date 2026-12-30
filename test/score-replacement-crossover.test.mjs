import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

/**
 * Exact rational representation (num / den with den > 0n) using BigInt,
 * completely independent of calculateLoadScore.
 */
function rationalFromScore({
  count,
  tokens,
  capacity,
  multiplierNum = 5n,
  multiplierDen = 1n,
}) {
  const c = BigInt(count);
  const t = BigInt(tokens);
  const cap = BigInt(capacity);
  // score = (count + (mNum / mDen) * (tokens / capacity) * 100) / 2
  //       = (c * mDen * cap + 100 * mNum * t) / (2 * mDen * cap)
  const num = c * multiplierDen * cap + 100n * multiplierNum * t;
  const den = 2n * multiplierDen * cap;
  return { num, den };
}

function compareRationals(a, b) {
  const left = a.num * b.den;
  const right = b.num * a.den;
  return left < right ? -1 : left > right ? 1 : 0;
}

function expectedScoreFromIntegers(params) {
  const { count, tokens, capacity } = params;
  if (capacity === 0) {
    return {
      itemCount: count,
      tokensUsed: tokens,
      contextCapacity: 0,
      rational: null,
      tenths: null,
      display: "unknown",
      level: null,
    };
  }
  const rational = rationalFromScore(params);
  // Half-up rounding to tenths: floor((10 * num) / den + 1/2) = floor((20 * num + den) / (2 * den))
  const tenths = (20n * rational.num + rational.den) / (2n * rational.den);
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
    itemCount: count,
    tokensUsed: tokens,
    contextCapacity: capacity,
    rational,
    tenths,
    display,
    level,
  };
}

function makeTools(count, tokens, extra = {}) {
  return Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
    ...extra,
  }));
}

function makeSkills(count, tokens, extra = {}) {
  return Array.from({ length: count }, () => ({
    kind: "skill",
    tokens,
    loaded: true,
    ...extra,
  }));
}

function makeLoad(spec, extra = {}) {
  return spec.flatMap(({ kind, count, tokens }) =>
    Array.from({ length: count }, () => ({
      kind,
      tokens,
      loaded: true,
      ...extra,
    })),
  );
}

function summarize(items) {
  let count = 0;
  let tokens = 0;
  for (const item of items) {
    if (item.loaded || item.resident) {
      count += 1;
      tokens += item.tokens;
    }
  }
  return { count, tokens };
}

function assertMatchesExpected(actual, expected, label) {
  assert.equal(actual.itemCount, expected.itemCount, `${label} itemCount`);
  assert.equal(actual.tokensUsed, expected.tokensUsed, `${label} tokensUsed`);
  assert.equal(
    actual.contextCapacity,
    expected.contextCapacity,
    `${label} contextCapacity`,
  );
  assert.equal(actual.display, expected.display, `${label} display`);
  assert.equal(actual.level, expected.level, `${label} level`);
}

function assertOrderingMatches(actualA, actualB, expectedA, expectedB, label) {
  const expectedOrder = compareRationals(
    expectedA.rational,
    expectedB.rational,
  );
  const actualOrder =
    actualA.rawScore < actualB.rawScore
      ? -1
      : actualA.rawScore > actualB.rawScore
        ? 1
        : 0;
  assert.equal(actualOrder, expectedOrder, `${label} raw ordering`);
  return expectedOrder;
}

test("anchors integer math with the five documented examples", () => {
  const examples = [
    {
      name: "20x900 at 1M total",
      items: makeTools(20, 900),
      context: { totalContext: 1_000_000 },
      capacity: 1_000_000,
      raw: 14.5,
      display: "14.5",
      level: "good",
    },
    {
      name: "20x300 at 200K total",
      items: makeTools(20, 300),
      context: { totalContext: 200_000 },
      capacity: 200_000,
      raw: 17.5,
      display: "17.5",
      level: "good",
    },
    {
      name: "20x900 at 200K total",
      items: makeTools(20, 900),
      context: { totalContext: 200_000 },
      capacity: 200_000,
      raw: 32.5,
      display: "32.5",
      level: "warning",
    },
    {
      name: "20x300 at 32K free",
      items: makeTools(20, 300),
      context: { freeContext: 32_000 },
      capacity: 32_000,
      raw: 56.875,
      display: "56.9",
      level: "slow-down",
    },
    {
      name: "20x900 at 60K free",
      items: makeTools(20, 900),
      context: { freeContext: 60_000 },
      capacity: 60_000,
      raw: 85,
      display: "85",
      level: "strong-warning",
    },
  ];

  for (const ex of examples) {
    const { count, tokens } = summarize(ex.items);
    const expected = expectedScoreFromIntegers({
      count,
      tokens,
      capacity: ex.capacity,
    });
    const actual = calculateLoadScore({ items: ex.items, ...ex.context });

    assertMatchesExpected(actual, expected, ex.name);
    assert.equal(actual.rawScore, ex.raw, `${ex.name} rawScore`);
    assert.equal(actual.display, ex.display, `${ex.name} documented display`);
    assert.equal(actual.level, ex.level, `${ex.name} documented level`);
  }
});

test("paired fewer-large vs more-small loads cross over across totalContext", () => {
  const pairs = [
    {
      name: "5x1000 tools vs 10x400 tools (crossover 100k)",
      fewerLarge: makeTools(5, 1_000),
      moreSmall: makeTools(10, 400),
      // dCount = 5, dTokens = 1000, m = 5 => C* = 100 * 5 * 1000 / 5 = 100_000
      crossoverCapacity: 100_000,
      capacities: [50_000, 90_000, 99_999, 100_000, 100_001, 110_000, 200_000],
    },
    {
      name: "mixed skills and tools (crossover 150k)",
      fewerLarge: makeLoad([
        { kind: "skill", count: 1, tokens: 3_000 },
        { kind: "tool", count: 2, tokens: 1_500 },
      ]),
      moreSmall: makeLoad([
        { kind: "skill", count: 2, tokens: 1_200 },
        { kind: "tool", count: 5, tokens: 480 },
      ]),
      // dCount = 4, dTokens = 1200, m = 5 => C* = 100 * 5 * 1200 / 4 = 150_000
      crossoverCapacity: 150_000,
      capacities: [
        60_000, 149_000, 149_999, 150_000, 150_001, 151_000, 300_000,
      ],
    },
  ];

  for (const pair of pairs) {
    const a = summarize(pair.fewerLarge);
    const b = summarize(pair.moreSmall);
    assert.ok(a.count < b.count, `${pair.name} has fewer items in A`);
    assert.ok(a.tokens > b.tokens, `${pair.name} has more tokens in A`);

    for (const totalContext of pair.capacities) {
      const label = `${pair.name} @ ${totalContext}`;
      const expectedA = expectedScoreFromIntegers({
        count: a.count,
        tokens: a.tokens,
        capacity: totalContext,
      });
      const expectedB = expectedScoreFromIntegers({
        count: b.count,
        tokens: b.tokens,
        capacity: totalContext,
      });
      const actualA = calculateLoadScore({
        items: pair.fewerLarge,
        totalContext,
      });
      const actualB = calculateLoadScore({
        items: pair.moreSmall,
        totalContext,
      });

      assertMatchesExpected(actualA, expectedA, `${label} A`);
      assertMatchesExpected(actualB, expectedB, `${label} B`);

      const order = assertOrderingMatches(
        actualA,
        actualB,
        expectedA,
        expectedB,
        label,
      );
      if (totalContext < pair.crossoverCapacity) {
        assert.equal(order, 1, `${label}: fewer large should score higher`);
      } else if (totalContext === pair.crossoverCapacity) {
        assert.equal(order, 0, `${label}: genuine tie at crossover`);
        assert.equal(actualA.rawScore, actualB.rawScore, `${label}: equal raw`);
      } else {
        assert.equal(order, -1, `${label}: more small should score higher`);
      }
    }
  }
});

test("free space with fixed residents shifts the crossover point by resident tokens", () => {
  const residents = [
    ...makeSkills(1, 3_000, { resident: true }),
    ...makeTools(1, 5_000, { resident: true }),
  ];
  const residentSummary = summarize(residents);
  assert.equal(residentSummary.count, 2);
  assert.equal(residentSummary.tokens, 8_000);

  // Incoming pair: dCount = 5, dTokens = 1000, m = 5 => total crossover capacity = 100_000
  // With 8_000 resident tokens, crossover freeContext = 100_000 - 8_000 = 92_000.
  const fewerLarge = makeTools(5, 1_000);
  const moreSmall = makeTools(10, 400);
  const crossoverFree = 100_000 - residentSummary.tokens;

  const freeSpaces = [0, 42_000, 91_999, 92_000, 92_001, 100_000, 192_000];
  for (const freeContext of freeSpaces) {
    const capacity = freeContext + residentSummary.tokens;
    const label = `freeContext=${freeContext} (capacity=${capacity})`;

    const itemsA = [...residents, ...fewerLarge];
    const itemsB = [...residents, ...moreSmall];
    const sumA = summarize(itemsA);
    const sumB = summarize(itemsB);

    const expectedA = expectedScoreFromIntegers({
      count: sumA.count,
      tokens: sumA.tokens,
      capacity,
    });
    const expectedB = expectedScoreFromIntegers({
      count: sumB.count,
      tokens: sumB.tokens,
      capacity,
    });

    const actualA = calculateLoadScore({ items: itemsA, freeContext });
    const actualB = calculateLoadScore({ items: itemsB, freeContext });

    assertMatchesExpected(actualA, expectedA, `${label} listed A`);
    assertMatchesExpected(actualB, expectedB, `${label} listed B`);

    // Unlisted residentTokens/residentCount must match listed residents exactly.
    const unlistedA = calculateLoadScore({
      items: fewerLarge,
      freeContext,
      residentTokens: residentSummary.tokens,
      residentCount: residentSummary.count,
    });
    const unlistedB = calculateLoadScore({
      items: moreSmall,
      freeContext,
      residentTokens: residentSummary.tokens,
      residentCount: residentSummary.count,
    });
    assert.deepEqual(unlistedA, actualA, `${label} unlisted A`);
    assert.deepEqual(unlistedB, actualB, `${label} unlisted B`);

    const order = assertOrderingMatches(
      actualA,
      actualB,
      expectedA,
      expectedB,
      label,
    );
    if (freeContext < crossoverFree) {
      assert.equal(order, 1, `${label}: fewer large should score higher`);
    } else if (freeContext === crossoverFree) {
      assert.equal(order, 0, `${label}: genuine tie at freeContext=92000`);
    } else {
      assert.equal(order, -1, `${label}: more small should score higher`);
    }
  }
});

test("varying the multiplier including zero shifts or removes the crossover", () => {
  // Fewer large: 4 x 1000 = 4000 tokens
  // More small: 14 x 200 = 2800 tokens
  // dCount = 10, dTokens = 1200, capacity = 60_000
  // Crossover multiplier: m* = (10 * 60_000) / (100 * 1200) = 5
  const fewerLarge = makeTools(4, 1_000);
  const moreSmall = makeTools(14, 200);
  const a = summarize(fewerLarge);
  const b = summarize(moreSmall);
  const totalContext = 60_000;

  const multipliers = [
    { value: 0, num: 0n, den: 1n, expectedOrder: -1 },
    { value: 0.5, num: 1n, den: 2n, expectedOrder: -1 },
    { value: 2.5, num: 5n, den: 2n, expectedOrder: -1 },
    { value: 4.9, num: 49n, den: 10n, expectedOrder: -1 },
    { value: 5, num: 5n, den: 1n, expectedOrder: 0 },
    { value: 5.1, num: 51n, den: 10n, expectedOrder: 1 },
    { value: 10, num: 10n, den: 1n, expectedOrder: 1 },
  ];

  for (const m of multipliers) {
    const label = `m=${m.value}`;
    const expectedA = expectedScoreFromIntegers({
      count: a.count,
      tokens: a.tokens,
      capacity: totalContext,
      multiplierNum: m.num,
      multiplierDen: m.den,
    });
    const expectedB = expectedScoreFromIntegers({
      count: b.count,
      tokens: b.tokens,
      capacity: totalContext,
      multiplierNum: m.num,
      multiplierDen: m.den,
    });
    const actualA = calculateLoadScore({
      items: fewerLarge,
      totalContext,
      multiplier: m.value,
    });
    const actualB = calculateLoadScore({
      items: moreSmall,
      totalContext,
      multiplier: m.value,
    });

    assertMatchesExpected(actualA, expectedA, `${label} A`);
    assertMatchesExpected(actualB, expectedB, `${label} B`);
    assert.equal(
      assertOrderingMatches(actualA, actualB, expectedA, expectedB, label),
      m.expectedOrder,
      `${label} ordering`,
    );
  }

  // Fractional crossover at m* = 2.5 (5/2): capacity = 30_000.
  const fracCapacity = 30_000;
  for (const m of [
    { value: 2.4, num: 24n, den: 10n, expectedOrder: -1 },
    { value: 2.5, num: 5n, den: 2n, expectedOrder: 0 },
    { value: 2.6, num: 26n, den: 10n, expectedOrder: 1 },
  ]) {
    const label = `fractional m=${m.value} @ ${fracCapacity}`;
    const expectedA = expectedScoreFromIntegers({
      count: a.count,
      tokens: a.tokens,
      capacity: fracCapacity,
      multiplierNum: m.num,
      multiplierDen: m.den,
    });
    const expectedB = expectedScoreFromIntegers({
      count: b.count,
      tokens: b.tokens,
      capacity: fracCapacity,
      multiplierNum: m.num,
      multiplierDen: m.den,
    });
    const actualA = calculateLoadScore({
      items: fewerLarge,
      totalContext: fracCapacity,
      multiplier: m.value,
    });
    const actualB = calculateLoadScore({
      items: moreSmall,
      totalContext: fracCapacity,
      multiplier: m.value,
    });
    assertMatchesExpected(actualA, expectedA, `${label} A`);
    assertMatchesExpected(actualB, expectedB, `${label} B`);
    assert.equal(
      assertOrderingMatches(actualA, actualB, expectedA, expectedB, label),
      m.expectedOrder,
      `${label} ordering`,
    );
  }

  // With multiplier 0, token cost has no effect even at extreme token skew.
  const hugeSingle = makeTools(1, 50_000);
  const tinyMany = makeTools(2, 0);
  const zeroHuge = calculateLoadScore({
    items: hugeSingle,
    totalContext: 1_000,
    multiplier: 0,
  });
  const zeroMany = calculateLoadScore({
    items: tinyMany,
    totalContext: 1_000,
    multiplier: 0,
  });
  assert.equal(zeroHuge.rawScore, 0.5);
  assert.equal(zeroMany.rawScore, 1);
  assert.ok(zeroHuge.rawScore < zeroMany.rawScore);
  assert.equal(zeroHuge.display, "0.5");
  assert.equal(zeroMany.display, "1");
});

test("distinguishes genuine raw ties from distinct raw values that round to the same tenth", () => {
  const fewerLarge = makeTools(5, 1_000);
  const moreSmall = makeTools(10, 400);
  const a = summarize(fewerLarge);
  const b = summarize(moreSmall);

  // Genuine tie at capacity 100_000: both are exactly 15 (30/2).
  const tieExpA = expectedScoreFromIntegers({
    count: a.count,
    tokens: a.tokens,
    capacity: 100_000,
  });
  const tieExpB = expectedScoreFromIntegers({
    count: b.count,
    tokens: b.tokens,
    capacity: 100_000,
  });
  const tieA = calculateLoadScore({
    items: fewerLarge,
    totalContext: 100_000,
  });
  const tieB = calculateLoadScore({
    items: moreSmall,
    totalContext: 100_000,
  });
  assertMatchesExpected(tieA, tieExpA, "genuine tie A");
  assertMatchesExpected(tieB, tieExpB, "genuine tie B");
  assert.equal(compareRationals(tieExpA.rational, tieExpB.rational), 0);
  assert.equal(tieA.rawScore, tieB.rawScore);
  assert.equal(tieA.display, tieB.display);
  assert.equal(tieA.level, tieB.level);

  // Just off crossover (99_999 and 100_001): raw scores strictly differ in
  // opposite directions, yet both round to the exact same displayed tenth "15".
  for (const [totalContext, expectedOrder] of [
    [99_999, 1],
    [100_001, -1],
  ]) {
    const expA = expectedScoreFromIntegers({
      count: a.count,
      tokens: a.tokens,
      capacity: totalContext,
    });
    const expB = expectedScoreFromIntegers({
      count: b.count,
      tokens: b.tokens,
      capacity: totalContext,
    });
    const actA = calculateLoadScore({ items: fewerLarge, totalContext });
    const actB = calculateLoadScore({ items: moreSmall, totalContext });

    assertMatchesExpected(actA, expA, `near tie @ ${totalContext} A`);
    assertMatchesExpected(actB, expB, `near tie @ ${totalContext} B`);
    assert.equal(
      assertOrderingMatches(
        actA,
        actB,
        expA,
        expB,
        `near tie @ ${totalContext}`,
      ),
      expectedOrder,
    );
    assert.notEqual(
      actA.rawScore,
      actB.rawScore,
      `near tie @ ${totalContext}: raw values differ`,
    );
    assert.equal(
      actA.display,
      "15",
      `near tie @ ${totalContext}: A rounds to 15`,
    );
    assert.equal(
      actB.display,
      "15",
      `near tie @ ${totalContext}: B rounds to 15`,
    );
    assert.equal(actA.level, actB.level);
  }
});

test("crossovers at warning boundaries assert level follows half-up rounding", () => {
  // Exact boundary crossovers at C* = 100_000, m = 5:
  // score = (c + T / 200) / 2
  const exactBoundaries = [
    {
      name: "warning boundary (25)",
      large: makeTools(10, 800), // 10 items, 8_000 tokens
      small: makeTools(20, 300), // 20 items, 6_000 tokens
      belowCap: 99_500,
      tieCap: 100_000,
      aboveCap: 100_500,
      belowLevel: "warning",
      tieDisplay: "25",
      tieLevel: "warning",
      aboveLevel: "good",
    },
    {
      name: "slow-down boundary (50)",
      large: makeTools(10, 1_800), // 10 items, 18_000 tokens
      small: makeTools(20, 800), // 20 items, 16_000 tokens
      belowCap: 99_800,
      tieCap: 100_000,
      aboveCap: 100_200,
      belowLevel: "slow-down",
      tieDisplay: "50",
      tieLevel: "slow-down",
      aboveLevel: "warning",
    },
    {
      name: "strong-warning boundary (75)",
      large: makeTools(20, 1_300), // 20 items, 26_000 tokens
      small: makeTools(40, 550), // 40 items, 22_000 tokens
      belowCap: 99_800,
      tieCap: 100_000,
      aboveCap: 100_200,
      belowLevel: "strong-warning",
      tieDisplay: "75",
      tieLevel: "strong-warning",
      aboveLevel: "slow-down",
    },
  ];

  for (const b of exactBoundaries) {
    const sumL = summarize(b.large);
    const sumS = summarize(b.small);

    for (const [cap, expectedOrder, expectedLevel] of [
      [b.belowCap, 1, b.belowLevel],
      [b.tieCap, 0, b.tieLevel],
      [b.aboveCap, -1, b.aboveLevel],
    ]) {
      const label = `${b.name} @ ${cap}`;
      const expL = expectedScoreFromIntegers({
        count: sumL.count,
        tokens: sumL.tokens,
        capacity: cap,
      });
      const expS = expectedScoreFromIntegers({
        count: sumS.count,
        tokens: sumS.tokens,
        capacity: cap,
      });
      const actL = calculateLoadScore({ items: b.large, totalContext: cap });
      const actS = calculateLoadScore({ items: b.small, totalContext: cap });

      assertMatchesExpected(actL, expL, `${label} large`);
      assertMatchesExpected(actS, expS, `${label} small`);
      assert.equal(
        assertOrderingMatches(actL, actS, expL, expS, label),
        expectedOrder,
      );
      assert.equal(actL.level, expectedLevel, `${label} large level`);
      assert.equal(actS.level, expectedLevel, `${label} small level`);
      if (cap === b.tieCap) {
        assert.equal(actL.display, b.tieDisplay, `${label} tie display`);
        assert.equal(actS.display, b.tieDisplay, `${label} tie display`);
      }
    }
  }

  // Half-up rounding ties at 24.95, 49.95, 74.95 (capacity 200_000, m = 5):
  // score = c/2 + T/800 => T = 800 * (target - c/2)
  const halfUpBoundaries = [
    {
      name: "24.95 half-up to 25 (warning)",
      largeCount: 10,
      largeTokens: 15_960,
      smallCount: 20,
      smallTokens: 11_960,
      displayAtTie: "25",
      levelAtTie: "warning",
      displayBelow: "24.9",
      levelBelow: "good",
    },
    {
      name: "49.95 half-up to 50 (slow-down)",
      largeCount: 20,
      largeTokens: 31_960,
      smallCount: 40,
      smallTokens: 23_960,
      displayAtTie: "50",
      levelAtTie: "slow-down",
      displayBelow: "49.9",
      levelBelow: "warning",
    },
    {
      name: "74.95 half-up to 75 (strong-warning)",
      largeCount: 20,
      largeTokens: 51_960,
      smallCount: 40,
      smallTokens: 43_960,
      displayAtTie: "75",
      levelAtTie: "strong-warning",
      displayBelow: "74.9",
      levelBelow: "slow-down",
    },
  ];

  const halfUpCap = 200_000;
  for (const h of halfUpBoundaries) {
    const large = makeTools(h.largeCount, h.largeTokens / h.largeCount);
    const small = makeTools(h.smallCount, h.smallTokens / h.smallCount);

    const expL = expectedScoreFromIntegers({
      count: h.largeCount,
      tokens: h.largeTokens,
      capacity: halfUpCap,
    });
    const expS = expectedScoreFromIntegers({
      count: h.smallCount,
      tokens: h.smallTokens,
      capacity: halfUpCap,
    });
    const actL = calculateLoadScore({ items: large, totalContext: halfUpCap });
    const actS = calculateLoadScore({ items: small, totalContext: halfUpCap });

    assertMatchesExpected(actL, expL, `${h.name} large tie`);
    assertMatchesExpected(actS, expS, `${h.name} small tie`);
    assert.equal(compareRationals(expL.rational, expS.rational), 0);
    assert.equal(actL.display, h.displayAtTie);
    assert.equal(actL.level, h.levelAtTie);
    assert.equal(actS.display, h.displayAtTie);
    assert.equal(actS.level, h.levelAtTie);

    // One token less on the fewer-large load pushes it strictly below the
    // half-up threshold while the more-small load stays at the threshold.
    const largeMinusOne = [
      ...makeTools(h.largeCount - 1, h.largeTokens / h.largeCount),
      {
        kind: "tool",
        tokens: h.largeTokens / h.largeCount - 1,
        loaded: true,
      },
    ];
    const expLBelow = expectedScoreFromIntegers({
      count: h.largeCount,
      tokens: h.largeTokens - 1,
      capacity: halfUpCap,
    });
    const actLBelow = calculateLoadScore({
      items: largeMinusOne,
      totalContext: halfUpCap,
    });
    assertMatchesExpected(actLBelow, expLBelow, `${h.name} large minus 1`);
    assert.equal(actLBelow.display, h.displayBelow);
    assert.equal(actLBelow.level, h.levelBelow);
    assert.equal(
      assertOrderingMatches(
        actLBelow,
        actS,
        expLBelow,
        expS,
        `${h.name} split`,
      ),
      -1,
    );
  }
});
