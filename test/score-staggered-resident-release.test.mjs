import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

/**
 * Parse a finite non-negative decimal number into an exact BigInt fraction.
 */
function toExactDecimal(value) {
  const [mantissa, expText] = value.toString().toLowerCase().split("e");
  const [whole, frac = ""] = mantissa.split(".");
  const exp = Number(expText ?? 0) - frac.length;
  const digits = BigInt(whole + frac);
  return exp >= 0
    ? { num: digits * 10n ** BigInt(exp), den: 1n }
    : { num: digits, den: 10n ** BigInt(-exp) };
}

function addExact(a, b) {
  const den = a.den > b.den ? a.den : b.den;
  return { num: a.num * (den / a.den) + b.num * (den / b.den), den };
}

function levelFromTenths(tenths) {
  if (tenths >= 750n) return "strong-warning";
  if (tenths >= 500n) return "slow-down";
  if (tenths >= 250n) return "warning";
  return "good";
}

/**
 * Independently compute expected LoadScore fields from count, tokens, capacity,
 * and multiplier using exact BigInt arithmetic and half-up rounding to tenths.
 */
function expectedLoadScore({
  itemCount,
  tokensUsed,
  contextCapacity,
  multiplier = 5,
}) {
  if (contextCapacity === null || contextCapacity === 0) {
    return {
      itemCount,
      tokensUsed,
      contextCapacity,
      percentUsed: null,
      rawScore: null,
      display: "unknown",
      level: null,
    };
  }
  const t = toExactDecimal(tokensUsed);
  const c = toExactDecimal(contextCapacity);
  const m = toExactDecimal(multiplier);
  const den = 2n * m.den * t.den * c.num;
  const num =
    BigInt(itemCount) * m.den * t.den * c.num + 100n * m.num * t.num * c.den;
  const tenths = (20n * num + den) / (2n * den);
  const whole = tenths / 10n;
  const frac = tenths % 10n;
  return {
    itemCount,
    tokensUsed,
    contextCapacity,
    percentUsed: (tokensUsed / contextCapacity) * 100,
    rawScore:
      (itemCount + multiplier * ((tokensUsed / contextCapacity) * 100)) / 2,
    display: frac === 0n ? `${whole}` : `${whole}.${frac}`,
    level: levelFromTenths(tenths),
  };
}

function assertMatchesExpected(actual, expected, label) {
  assert.equal(actual.itemCount, expected.itemCount, `${label}: itemCount`);
  assert.equal(actual.tokensUsed, expected.tokensUsed, `${label}: tokensUsed`);
  assert.equal(
    actual.contextCapacity,
    expected.contextCapacity,
    `${label}: contextCapacity`,
  );
  assert.equal(
    actual.percentUsed,
    expected.percentUsed,
    `${label}: percentUsed`,
  );
  assert.equal(actual.rawScore, expected.rawScore, `${label}: rawScore`);
  assert.equal(actual.display, expected.display, `${label}: display`);
  assert.equal(actual.level, expected.level, `${label}: level`);
}

function freezeItems(items) {
  return Object.freeze(items.map((item) => Object.freeze({ ...item })));
}

function loadedTools(count, tokensEach) {
  return Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));
}

function sumTokens(items) {
  let total = { num: 0n, den: 1n };
  let numberTotal = 0;
  for (const item of items) {
    total = addExact(total, toExactDecimal(item.tokens));
    numberTotal += item.tokens;
  }
  assert.equal(total.num % total.den, 0n, "helper expects integer token sums");
  return numberTotal;
}

test("anchors staggered release tests to all five documented examples", () => {
  const examples = [
    {
      name: "20 tools x 900 in 1M total",
      input: {
        items: freezeItems(loadedTools(20, 900)),
        totalContext: 1_000_000,
      },
      itemCount: 20,
      tokensUsed: 18_000,
      contextCapacity: 1_000_000,
      rawScore: 14.5,
      display: "14.5",
      level: "good",
    },
    {
      name: "20 tools x 300 in 200K total",
      input: {
        items: freezeItems(loadedTools(20, 300)),
        totalContext: 200_000,
      },
      itemCount: 20,
      tokensUsed: 6_000,
      contextCapacity: 200_000,
      rawScore: 17.5,
      display: "17.5",
      level: "good",
    },
    {
      name: "20 tools x 900 in 200K total",
      input: {
        items: freezeItems(loadedTools(20, 900)),
        totalContext: 200_000,
      },
      itemCount: 20,
      tokensUsed: 18_000,
      contextCapacity: 200_000,
      rawScore: 32.5,
      display: "32.5",
      level: "warning",
    },
    {
      name: "20 tools x 300 in 32K free",
      input: { items: freezeItems(loadedTools(20, 300)), freeContext: 32_000 },
      itemCount: 20,
      tokensUsed: 6_000,
      contextCapacity: 32_000,
      rawScore: 56.875,
      display: "56.9",
      level: "slow-down",
    },
    {
      name: "20 tools x 900 in 60K free",
      input: { items: freezeItems(loadedTools(20, 900)), freeContext: 60_000 },
      itemCount: 20,
      tokensUsed: 18_000,
      contextCapacity: 60_000,
      rawScore: 85,
      display: "85",
      level: "strong-warning",
    },
  ];

  for (const ex of examples) {
    const actual = calculateLoadScore(ex.input);
    const expected = expectedLoadScore({
      itemCount: ex.itemCount,
      tokensUsed: ex.tokensUsed,
      contextCapacity: ex.contextCapacity,
    });
    assert.equal(expected.rawScore, ex.rawScore, ex.name);
    assert.equal(expected.display, ex.display, ex.name);
    assert.equal(expected.level, ex.level, ex.name);
    assertMatchesExpected(actual, expected, ex.name);
  }
});

test("compares measuring before first release, between releases, and after both with a hidden definition becoming visible", () => {
  // Partition initial resident items into retained, two released waves, and still-loaded groups,
  // plus one hidden code-mode tool definition that becomes visible between measurements.
  const retained = [
    { kind: "skill", tokens: 700, loaded: true },
    { kind: "skill", tokens: 500, loaded: true },
  ];
  const releasedFirst = [
    { kind: "tool", tokens: 900, loaded: true },
    { kind: "tool", tokens: 600, loaded: true },
  ];
  const releasedSecond = [
    { kind: "tool", tokens: 800, loaded: true },
    { kind: "tool", tokens: 400, loaded: true },
  ];
  const stillLoaded = [
    { kind: "tool", tokens: 1_000, loaded: true },
    { kind: "tool", tokens: 500, loaded: true },
  ];
  const hiddenDef = {
    kind: "tool",
    tokens: 600,
    loaded: true,
    definitionInContext: false,
  };

  const retainedTokens = sumTokens(retained); // 1,200
  const wave1Tokens = sumTokens(releasedFirst); // 1,500
  const wave2Tokens = sumTokens(releasedSecond); // 1,200
  const stillLoadedTokens = sumTokens(stillLoaded); // 1,500
  const totalInitialResident =
    retainedTokens + wave1Tokens + wave2Tokens + stillLoadedTokens; // 5,400

  // Free space immediately after all initial resident items are present (before wave 1 leaves).
  const freeBefore = 26_600;
  const baselineCapacity = freeBefore + totalInitialResident;
  assert.equal(baselineCapacity, 32_000);

  // --- Timing A: Measured BEFORE the first release ---
  // Step A0: All initial resident items are present; hidden definition is not yet in context.
  const a0Items = freezeItems([
    ...retained.map((i) => ({ ...i, resident: true })),
    ...releasedFirst.map((i) => ({ ...i, resident: true })),
    ...releasedSecond.map((i) => ({ ...i, resident: true })),
    ...stillLoaded.map((i) => ({ ...i, resident: true })),
    hiddenDef,
  ]);
  const a0 = calculateLoadScore({ items: a0Items, freeContext: freeBefore });
  assertMatchesExpected(
    a0,
    expectedLoadScore({
      itemCount: 8,
      tokensUsed: 5_400,
      contextCapacity: 32_000,
    }),
    "timing A0 (before wave 1)",
  );

  // Step A1: Wave 1 leaves context (still reported with residentTokens so capacity stays 32,000);
  // retained skills are unloaded but remain in context; hidden definition becomes visible.
  const a1Items = freezeItems([
    ...retained.map((i) => ({
      ...i,
      loaded: false,
      resident: true,
      inContext: true,
      residentTokens: i.tokens,
    })),
    ...releasedFirst.map((i) => ({
      ...i,
      loaded: false,
      resident: true,
      inContext: false,
      residentTokens: i.tokens,
    })),
    ...releasedSecond.map((i) => ({ ...i, resident: true })),
    ...stillLoaded.map((i) => ({ ...i, resident: true })),
    { ...hiddenDef, definitionInContext: true },
  ]);
  const a1 = calculateLoadScore({ items: a1Items, freeContext: freeBefore });
  assertMatchesExpected(
    a1,
    expectedLoadScore({
      itemCount: 7,
      tokensUsed:
        retainedTokens + wave2Tokens + stillLoadedTokens + hiddenDef.tokens,
      contextCapacity: 32_000,
    }),
    "timing A1 (after wave 1, hidden def visible, old measurement)",
  );

  // Step A2: Wave 2 also leaves context, still under the original measurement before wave 1.
  const a2Items = freezeItems([
    ...retained.map((i) => ({
      ...i,
      loaded: false,
      resident: true,
      inContext: true,
      residentTokens: i.tokens,
    })),
    ...releasedFirst.map((i) => ({
      ...i,
      loaded: false,
      resident: true,
      inContext: false,
      residentTokens: i.tokens,
    })),
    ...releasedSecond.map((i) => ({
      ...i,
      loaded: false,
      resident: true,
      inContext: false,
      residentTokens: i.tokens,
    })),
    ...stillLoaded.map((i) => ({ ...i, resident: true })),
    { ...hiddenDef, definitionInContext: true },
  ]);
  const a2 = calculateLoadScore({ items: a2Items, freeContext: freeBefore });
  assertMatchesExpected(
    a2,
    expectedLoadScore({
      itemCount: 5,
      tokensUsed: retainedTokens + stillLoadedTokens + hiddenDef.tokens,
      contextCapacity: 32_000,
    }),
    "timing A2 (after both waves, old measurement)",
  );

  // --- Timing B: Measured BETWEEN releases (after wave 1 left, hidden def still not resident at freeBefore + wave1) ---
  // Free space increases by exactly what left in wave 1 (1,500), and decreases by the newly visible hidden definition (600)
  // if that definition is already in context when measuring. Check both sub-cases:
  // B1: Remeasured after wave 1 left and before hidden def became visible.
  const freeBetweenBeforeDef = freeBefore + wave1Tokens; // 28,100
  const b1Items = freezeItems([
    ...retained.map((i) => ({
      ...i,
      loaded: false,
      resident: true,
      inContext: true,
      residentTokens: i.tokens,
    })),
    ...releasedSecond.map((i) => ({ ...i, resident: true })),
    ...stillLoaded.map((i) => ({ ...i, resident: true })),
    { ...hiddenDef, definitionInContext: true },
  ]);
  const b1 = calculateLoadScore({
    items: b1Items,
    freeContext: freeBetweenBeforeDef,
  });
  assertMatchesExpected(
    b1,
    expectedLoadScore({
      itemCount: 7,
      tokensUsed:
        retainedTokens + wave2Tokens + stillLoadedTokens + hiddenDef.tokens,
      contextCapacity: 32_000,
    }),
    "timing B1 (remeasured between waves before hidden def)",
  );
  assert.deepEqual(b1, a1);

  // B2: Wave 2 leaves under the between-waves measurement (freeBetweenBeforeDef).
  const b2Items = freezeItems([
    ...retained.map((i) => ({
      ...i,
      loaded: false,
      resident: true,
      inContext: true,
      residentTokens: i.tokens,
    })),
    ...releasedSecond.map((i) => ({
      ...i,
      loaded: false,
      resident: true,
      inContext: false,
      residentTokens: i.tokens,
    })),
    ...stillLoaded.map((i) => ({ ...i, resident: true })),
    { ...hiddenDef, definitionInContext: true },
  ]);
  const b2 = calculateLoadScore({
    items: b2Items,
    freeContext: freeBetweenBeforeDef,
  });
  assert.deepEqual(b2, a2);

  // B3: Remeasured between waves AFTER hidden def became visible (so hidden def is now resident too).
  const freeBetweenAfterDef = freeBefore + wave1Tokens - hiddenDef.tokens; // 27,500
  const b3Items = freezeItems([
    ...retained.map((i) => ({
      ...i,
      loaded: false,
      resident: true,
      inContext: true,
      residentTokens: i.tokens,
    })),
    ...releasedSecond.map((i) => ({
      ...i,
      loaded: false,
      resident: true,
      inContext: false,
      residentTokens: i.tokens,
    })),
    ...stillLoaded.map((i) => ({ ...i, resident: true })),
    { ...hiddenDef, definitionInContext: true, resident: true },
  ]);
  const b3 = calculateLoadScore({
    items: b3Items,
    freeContext: freeBetweenAfterDef,
  });
  assert.deepEqual(b3, a2);

  // --- Timing C: Measured AFTER both releases ---
  // Free space is adjusted for both waves leaving and the hidden definition entering.
  const freeAfterBoth =
    freeBefore + wave1Tokens + wave2Tokens - hiddenDef.tokens; // 28,700
  const cItems = freezeItems([
    ...retained.map((i) => ({
      ...i,
      loaded: false,
      resident: true,
      inContext: true,
      residentTokens: i.tokens,
    })),
    ...stillLoaded.map((i) => ({ ...i, resident: true })),
    { ...hiddenDef, definitionInContext: true, resident: true },
  ]);
  const c = calculateLoadScore({ items: cItems, freeContext: freeAfterBoth });
  assert.deepEqual(c, a2);

  // Also check what happens if a caller forgets to adjust free space after both releases
  // (using stale freeBefore without reporting the released items as resident):
  const stale = calculateLoadScore({ items: cItems, freeContext: freeBefore });
  assert.equal(
    stale.contextCapacity,
    freeBefore + retainedTokens + stillLoadedTokens + hiddenDef.tokens,
  );
  assert.notEqual(stale.contextCapacity, c.contextCapacity);
});

test("tracks staggered releases starting from the 56.875 (56.9) example baseline", () => {
  // 20 tools x 300 tokens = 6,000 tokens at freeContext = 32,000 before load -> 56.875 ("56.9").
  const baseline = calculateLoadScore({
    items: freezeItems(loadedTools(20, 300)),
    freeContext: 32_000,
  });
  assert.equal(baseline.rawScore, 56.875);
  assert.equal(baseline.display, "56.9");
  assert.equal(baseline.level, "slow-down");

  // Once those 20 tools are resident, free space shrinks to 26,000.
  const freeAfterLoad = 26_000;
  // Split into 5 retained, 5 released in wave 1, 4 released in wave 2, 6 still loaded.
  const retained = loadedTools(5, 300); // 1,500
  const wave1 = loadedTools(5, 300); // 1,500
  const wave2 = loadedTools(4, 300); // 1,200
  const stillLoaded = loadedTools(6, 300); // 1,800

  // Measured before first release:
  const beforeWave1 = calculateLoadScore({
    items: freezeItems([
      ...retained.map((i) => ({ ...i, loaded: false, resident: true })),
      ...wave1.map((i) => ({
        ...i,
        loaded: false,
        resident: true,
        inContext: false,
        residentTokens: 300,
      })),
      ...wave2.map((i) => ({ ...i, resident: true })),
      ...stillLoaded.map((i) => ({ ...i, resident: true })),
    ]),
    freeContext: freeAfterLoad,
  });
  assertMatchesExpected(
    beforeWave1,
    expectedLoadScore({
      itemCount: 15,
      tokensUsed: 4_500,
      contextCapacity: 32_000,
    }),
    "56.9 baseline after wave 1 (old measurement)",
  );

  // Measured between releases with free space adjusted by wave 1 (1,500 tokens):
  const betweenWaves = calculateLoadScore({
    items: freezeItems([
      ...retained.map((i) => ({ ...i, loaded: false, resident: true })),
      ...wave2.map((i) => ({ ...i, resident: true })),
      ...stillLoaded.map((i) => ({ ...i, resident: true })),
    ]),
    freeContext: freeAfterLoad + 1_500,
  });
  assert.deepEqual(betweenWaves, beforeWave1);

  // After wave 2 leaves, measured after both releases with free space adjusted by 1,500 + 1,200:
  const afterBoth = calculateLoadScore({
    items: freezeItems([
      ...retained.map((i) => ({ ...i, loaded: false, resident: true })),
      ...stillLoaded.map((i) => ({ ...i, resident: true })),
    ]),
    freeContext: freeAfterLoad + 1_500 + 1_200,
  });
  assertMatchesExpected(
    afterBoth,
    expectedLoadScore({
      itemCount: 11,
      tokensUsed: 3_300,
      contextCapacity: 32_000,
    }),
    "56.9 baseline after both waves (remeasured)",
  );
});

test("matches listed and unlisted resident representations across staggered release timings", () => {
  const freeBefore = 25_000;
  // Listed: 2 retained (300 each) + 1 released wave 1 (400) + 1 released wave 2 (600) + 1 still loaded (700)
  // Plus a hidden definition (500) that becomes visible.
  const listed = calculateLoadScore({
    items: freezeItems([
      { kind: "skill", tokens: 300, loaded: false, resident: true },
      { kind: "skill", tokens: 300, loaded: false, resident: true },
      {
        kind: "tool",
        tokens: 400,
        loaded: false,
        resident: true,
        inContext: false,
        residentTokens: 400,
      },
      {
        kind: "tool",
        tokens: 600,
        loaded: false,
        resident: true,
        inContext: false,
        residentTokens: 600,
      },
      { kind: "tool", tokens: 700, loaded: true, resident: true },
      { kind: "tool", tokens: 500, loaded: true, definitionInContext: true },
    ]),
    freeContext: freeBefore,
  });

  // Unlisted equivalent measured after both waves left (free adjusted by 400 + 600) and before hidden def entered:
  const unlisted = calculateLoadScore({
    items: freezeItems([
      { kind: "tool", tokens: 500, loaded: true, definitionInContext: true },
    ]),
    freeContext: freeBefore + 400 + 600,
    residentTokens: 300 + 300 + 700,
    residentCount: 3,
  });
  assert.deepEqual(unlisted, listed);
});

test("checks capacity, item count, tokens, and half-up level at boundaries under a changed multiplier", () => {
  // Use a non-default multiplier (4) with a fixed capacity of 10,000 across a partial release.
  // Formula: score = (itemCount + 4 * tokensUsed / 10_000 * 100) / 2
  //                = (itemCount + tokensUsed / 25) / 2
  // For itemCount = 3 (1 retained skill + 1 still-loaded tool + 1 newly visible code-mode tool):
  //   score = 1.5 + tokensUsed / 50
  // Thresholds at displayed tenths (half-up):
  //   24.95 -> "25" ("warning")      => tokensUsed = 1172.5; use integer 1172 (24.94 -> 24.9 good) and 1173 (24.96 -> 25 warning)
  //   49.95 -> "50" ("slow-down")    => tokensUsed = 2422.5; use integer 2422 (49.94 -> 49.9 warning) and 2423 (49.96 -> 50 slow-down)
  //   74.95 -> "75" ("strong-warning") => tokensUsed = 3672.5; use integer 3672 (74.94 -> 74.9 slow-down) and 3673 (74.96 -> 75 strong-warning)
  const multiplier = 4;
  const releasedResidentTokens = 1_500;
  const retainedResidentTokens = 500;
  const freeContext = 8_000;
  const expectedCapacity =
    freeContext + releasedResidentTokens + retainedResidentTokens;
  assert.equal(expectedCapacity, 10_000);

  const cases = [
    { toolTokens: 472, visibleDefTokens: 200, display: "24.9", level: "good" },
    { toolTokens: 473, visibleDefTokens: 200, display: "25", level: "warning" },
    {
      toolTokens: 1_722,
      visibleDefTokens: 200,
      display: "49.9",
      level: "warning",
    },
    {
      toolTokens: 1_723,
      visibleDefTokens: 200,
      display: "50",
      level: "slow-down",
    },
    {
      toolTokens: 2_972,
      visibleDefTokens: 200,
      display: "74.9",
      level: "slow-down",
    },
    {
      toolTokens: 2_973,
      visibleDefTokens: 200,
      display: "75",
      level: "strong-warning",
    },
  ];

  for (const c of cases) {
    const totalTokens =
      retainedResidentTokens + c.toolTokens + c.visibleDefTokens;
    const actual = calculateLoadScore({
      items: freezeItems([
        {
          kind: "tool",
          tokens: releasedResidentTokens,
          loaded: false,
          resident: true,
          inContext: false,
          residentTokens: releasedResidentTokens,
        },
        {
          kind: "skill",
          tokens: retainedResidentTokens,
          loaded: false,
          resident: true,
          inContext: true,
          residentTokens: retainedResidentTokens,
        },
        { kind: "tool", tokens: c.toolTokens, loaded: true },
        {
          kind: "tool",
          tokens: c.visibleDefTokens,
          loaded: true,
          definitionInContext: true,
        },
      ]),
      freeContext,
      multiplier,
    });
    const expected = expectedLoadScore({
      itemCount: 3,
      tokensUsed: totalTokens,
      contextCapacity: expectedCapacity,
      multiplier,
    });
    assert.equal(expected.display, c.display);
    assert.equal(expected.level, c.level);
    assertMatchesExpected(
      actual,
      expected,
      `multiplier=${multiplier}, tokens=${totalTokens}`,
    );
  }

  // Exact .x5 half-up tie under multiplier = 4.5 with itemCount = 2 and capacity = 10,000:
  // score = (2 + 4.5 * tokens / 100) / 2 = 1 + 0.0225 * tokens
  // At tokens = 1064: 1 + 23.94 = 24.94 -> "24.9" (good)
  // At tokens = 1065: 1 + 23.9625 = 24.9625 -> "25" (warning)
  // At tokens = 2175.55... check exact half-up tie using multiplier = 4, itemCount = 2, capacity = 10,000:
  // With tokens = 1197.5 -> 24.95. With fractional multiplier = 4.78 and tokens = 1000, itemCount = 2:
  // score = (2 + 4.78 * 10) / 2 = (2 + 47.8) / 2 = 24.9
  // With multiplier = 4.79 and tokens = 1000, itemCount = 2:
  // score = (2 + 47.9) / 2 = 24.95 -> half-up to "25" ("warning")!
  const exactTie = calculateLoadScore({
    items: freezeItems([
      {
        kind: "tool",
        tokens: 1_000,
        loaded: false,
        resident: true,
        inContext: false,
        residentTokens: 1_000,
      },
      { kind: "skill", tokens: 600, loaded: false, resident: true },
      { kind: "tool", tokens: 400, loaded: true, definitionInContext: true },
    ]),
    freeContext: 8_400,
    multiplier: 4.79,
  });
  assertMatchesExpected(
    exactTie,
    expectedLoadScore({
      itemCount: 2,
      tokensUsed: 1_000,
      contextCapacity: 10_000,
      multiplier: 4.79,
    }),
    "exact 24.95 half-up tie under multiplier 4.79",
  );
  assert.equal(exactTie.display, "25");
  assert.equal(exactTie.level, "warning");
});

test("handles zero free space during partial release without mutating inputs", () => {
  const items = freezeItems([
    {
      kind: "tool",
      tokens: 1_000,
      loaded: false,
      resident: true,
      inContext: false,
      residentTokens: 1_000,
    },
    {
      kind: "skill",
      tokens: 500,
      loaded: false,
      resident: true,
      inContext: true,
      residentTokens: 500,
    },
    {
      kind: "tool",
      tokens: 300,
      loaded: true,
      definitionInContext: false,
    },
  ]);

  const atZeroFreeWithResident = calculateLoadScore({ items, freeContext: 0 });
  assertMatchesExpected(
    atZeroFreeWithResident,
    expectedLoadScore({
      itemCount: 1,
      tokensUsed: 500,
      contextCapacity: 1_500,
    }),
    "zero free space with measured resident tokens",
  );

  // If no resident items remain and free space is 0, capacity is 0 and score is unknown.
  const atZeroFreeNoResident = calculateLoadScore({
    items: freezeItems([{ kind: "tool", tokens: 300, loaded: true }]),
    freeContext: 0,
  });
  assertMatchesExpected(
    atZeroFreeNoResident,
    expectedLoadScore({
      itemCount: 1,
      tokensUsed: 300,
      contextCapacity: 0,
    }),
    "zero free space without resident tokens",
  );
});
