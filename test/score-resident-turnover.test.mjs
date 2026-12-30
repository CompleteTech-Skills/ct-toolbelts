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
 * Independently compute expected load score fields using BigInt arithmetic.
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
  // score = (itemCount + multiplier * tokensUsed / contextCapacity * 100) / 2
  const den = 2n * m.den * t.den * c.num;
  const num =
    BigInt(itemCount) * m.den * t.den * c.num + 100n * m.num * t.num * c.den;
  // Half-up rounding to tenths: floor(10 * num / den + 1/2) = floor((20 * num + den) / (2 * den))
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

function sumMeasuredResidentTokens(items) {
  let total = { num: 0n, den: 1n };
  let numberTotal = 0;
  for (const item of items) {
    if (!item.resident) continue;
    const present =
      item.inContext !== false &&
      Boolean(item.loaded || item.resident || item.inContext) &&
      !(item.kind === "tool" && item.definitionInContext === false);
    if (present || item.residentTokens !== undefined) {
      const measured = item.residentTokens ?? item.tokens;
      total = addExact(total, toExactDecimal(measured));
      numberTotal += measured;
    }
  }
  assert.equal(total.num % total.den, 0n, "helper expects integer token sums");
  return numberTotal;
}

function makeTools(count, tokens, extra = {}) {
  return Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
    ...extra,
  }));
}

function assertMatchesExpected(actual, expected) {
  assert.equal(actual.itemCount, expected.itemCount);
  assert.equal(actual.tokensUsed, expected.tokensUsed);
  assert.equal(actual.contextCapacity, expected.contextCapacity);
  assert.equal(actual.percentUsed, expected.percentUsed);
  assert.equal(actual.rawScore, expected.rawScore);
  assert.equal(actual.display, expected.display);
  assert.equal(actual.level, expected.level);
}

test("anchors turnover checks to the five documented examples", () => {
  const examples = [
    {
      name: "20 tools x 900 in 1M total",
      input: { items: makeTools(20, 900), totalContext: 1_000_000 },
      itemCount: 20,
      tokensUsed: 18_000,
      contextCapacity: 1_000_000,
      rawScore: 14.5,
      display: "14.5",
      level: "good",
    },
    {
      name: "20 tools x 300 in 200K total",
      input: { items: makeTools(20, 300), totalContext: 200_000 },
      itemCount: 20,
      tokensUsed: 6_000,
      contextCapacity: 200_000,
      rawScore: 17.5,
      display: "17.5",
      level: "good",
    },
    {
      name: "20 tools x 900 in 200K total",
      input: { items: makeTools(20, 900), totalContext: 200_000 },
      itemCount: 20,
      tokensUsed: 18_000,
      contextCapacity: 200_000,
      rawScore: 32.5,
      display: "32.5",
      level: "warning",
    },
    {
      name: "20 tools x 300 in 32K free",
      input: { items: makeTools(20, 300), freeContext: 32_000 },
      itemCount: 20,
      tokensUsed: 6_000,
      contextCapacity: 32_000,
      rawScore: 56.875,
      display: "56.9",
      level: "slow-down",
    },
    {
      name: "20 tools x 900 in 60K free",
      input: { items: makeTools(20, 900), freeContext: 60_000 },
      itemCount: 20,
      tokensUsed: 18_000,
      contextCapacity: 60_000,
      rawScore: 85,
      display: "85",
      level: "strong-warning",
    },
  ];

  for (const example of examples) {
    const actual = calculateLoadScore(example.input);
    const expected = expectedLoadScore({
      itemCount: example.itemCount,
      tokensUsed: example.tokensUsed,
      contextCapacity: example.contextCapacity,
    });
    assert.equal(expected.rawScore, example.rawScore, example.name);
    assert.equal(expected.display, example.display, example.name);
    assert.equal(expected.level, example.level, example.name);
    assertMatchesExpected(actual, expected);
  }
});

test("tracks resident turnover with explicit pre-change sizes and resets on remeasurement", () => {
  // Measurement 1: 32K free before loading 20 tools of 300 tokens (the 56.875 -> 56.9 example).
  const initialFree = 32_000;
  const initialItems = Object.freeze([
    Object.freeze({ kind: "tool", tokens: 1_200, loaded: true }),
    Object.freeze({ kind: "skill", tokens: 800, loaded: true }),
    Object.freeze({ kind: "tool", tokens: 1_000, loaded: true }),
    ...makeTools(17, 300).map((item) => Object.freeze(item)),
  ]);
  // Compare the anchor state (20 items, 6000 tokens) vs initial state (20 items, 8100 tokens).
  const step1 = calculateLoadScore({
    items: initialItems,
    freeContext: initialFree,
  });
  assertMatchesExpected(
    step1,
    expectedLoadScore({
      itemCount: 20,
      tokensUsed: 8_100,
      contextCapacity: 32_000,
    }),
  );

  // Measurement 2 (same freeContext baseline of 29,000 after the 3,000 measured tokens):
  // - removedTool left context (inContext: false) with pre-change residentTokens: 1,200
  // - retainedSkill was unloaded (loaded: false) but stayed in context and expanded 800 -> 1,100
  // - expandedTool stayed loaded and expanded 1,000 -> 1,600
  // - newlyVisibleDef is a newly visible code-mode tool definition (not resident) of 500 tokens
  // - deferredDef is loaded in code mode with definitionInContext: false (not counted)
  const originalFree = 29_000;
  const turnoverItems = Object.freeze([
    Object.freeze({
      kind: "tool",
      tokens: 1_200,
      loaded: false,
      resident: true,
      inContext: false,
      residentTokens: 1_200,
    }),
    Object.freeze({
      kind: "skill",
      tokens: 1_100,
      loaded: false,
      resident: true,
      inContext: true,
      residentTokens: 800,
    }),
    Object.freeze({
      kind: "tool",
      tokens: 1_600,
      loaded: true,
      resident: true,
      residentTokens: 1_000,
    }),
    Object.freeze({
      kind: "tool",
      tokens: 500,
      loaded: true,
      definitionInContext: true,
    }),
    Object.freeze({
      kind: "tool",
      tokens: 900,
      loaded: true,
      definitionInContext: false,
    }),
  ]);
  const measuredCapacity =
    originalFree + sumMeasuredResidentTokens(turnoverItems);
  assert.equal(measuredCapacity, 29_000 + 1_200 + 800 + 1_000);
  assert.equal(measuredCapacity, 32_000);

  const step2 = calculateLoadScore({
    items: turnoverItems,
    freeContext: originalFree,
  });
  // Present items: retainedSkill (1,100) + expandedTool (1,600) + newlyVisibleDef (500) = 3,200 across 3 items.
  assertMatchesExpected(
    step2,
    expectedLoadScore({
      itemCount: 3,
      tokensUsed: 3_200,
      contextCapacity: 32_000,
    }),
  );

  // Remeasurement: new freeContext baseline after turnover. Removed item is gone;
  // only the three currently present items are resident at their new measured sizes.
  const remeasuredFree = 26_800;
  const remeasuredItems = Object.freeze([
    Object.freeze({
      kind: "skill",
      tokens: 1_100,
      loaded: false,
      resident: true,
      residentTokens: 1_100,
    }),
    Object.freeze({
      kind: "tool",
      tokens: 1_600,
      loaded: true,
      resident: true,
      residentTokens: 1_600,
    }),
    Object.freeze({
      kind: "tool",
      tokens: 500,
      loaded: true,
      resident: true,
      definitionInContext: true,
      residentTokens: 500,
    }),
  ]);
  const remeasuredCapacity =
    remeasuredFree + sumMeasuredResidentTokens(remeasuredItems);
  assert.equal(remeasuredCapacity, 30_000);

  const step3 = calculateLoadScore({
    items: remeasuredItems,
    freeContext: remeasuredFree,
  });
  assertMatchesExpected(
    step3,
    expectedLoadScore({
      itemCount: 3,
      tokensUsed: 3_200,
      contextCapacity: 30_000,
    }),
  );
  // Confirm the old baseline (32,000) is no longer used after remeasurement.
  assert.notEqual(step3.contextCapacity, step2.contextCapacity);
});

test("simultaneous removal and equal-sized addition preserves usage and original capacity", () => {
  const freeContext = 30_000;
  const before = calculateLoadScore({
    items: [{ kind: "tool", tokens: 2_000, loaded: true, resident: true }],
    freeContext,
  });

  // Remove the 2,000-token resident and add a new 2,000-token tool in the same step.
  const afterSwap = calculateLoadScore({
    items: [
      {
        kind: "tool",
        tokens: 2_000,
        loaded: false,
        resident: true,
        inContext: false,
        residentTokens: 2_000,
      },
      {
        kind: "tool",
        tokens: 2_000,
        loaded: true,
        definitionInContext: true,
      },
    ],
    freeContext,
  });

  const expected = expectedLoadScore({
    itemCount: 1,
    tokensUsed: 2_000,
    contextCapacity: freeContext + 2_000,
  });
  assertMatchesExpected(before, expected);
  assertMatchesExpected(afterSwap, expected);

  // After remeasurement with reduced free space (28,000), only the new resident defines the baseline.
  const remeasured = calculateLoadScore({
    items: [
      {
        kind: "tool",
        tokens: 2_000,
        loaded: true,
        resident: true,
        definitionInContext: true,
        residentTokens: 2_000,
      },
    ],
    freeContext: 28_000,
  });
  assertMatchesExpected(
    remeasured,
    expectedLoadScore({
      itemCount: 1,
      tokensUsed: 2_000,
      contextCapacity: 30_000,
    }),
  );
});

test("handles zero free space both with and without measured resident tokens", () => {
  // No resident tokens and zero free space -> capacity is 0, score is unknown.
  const emptyZeroFree = calculateLoadScore({
    items: [{ kind: "tool", tokens: 500, loaded: true }],
    freeContext: 0,
  });
  assertMatchesExpected(
    emptyZeroFree,
    expectedLoadScore({
      itemCount: 1,
      tokensUsed: 500,
      contextCapacity: 0,
    }),
  );

  // Zero free space, but measured resident tokens still yield a positive capacity.
  const turnoverAtZeroFree = calculateLoadScore({
    items: [
      {
        kind: "tool",
        tokens: 1_500,
        loaded: false,
        resident: true,
        inContext: false,
        residentTokens: 1_500,
      },
      {
        kind: "skill",
        tokens: 1_000,
        loaded: false,
        resident: true,
        inContext: true,
        residentTokens: 500,
      },
      {
        kind: "tool",
        tokens: 200,
        loaded: true,
        definitionInContext: true,
      },
    ],
    freeContext: 0,
  });
  assertMatchesExpected(
    turnoverAtZeroFree,
    expectedLoadScore({
      itemCount: 2,
      tokensUsed: 1_200,
      contextCapacity: 0 + 1_500 + 500,
    }),
  );
});

test("supports custom multipliers during resident turnover", () => {
  const items = [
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
      tokens: 1_500,
      loaded: false,
      resident: true,
      residentTokens: 1_000,
    },
    {
      kind: "tool",
      tokens: 500,
      loaded: true,
      definitionInContext: true,
    },
  ];
  const freeContext = 18_000;
  const capacity = freeContext + sumMeasuredResidentTokens(items);
  assert.equal(capacity, 20_000);

  for (const multiplier of [0, 2, 2.5, 10]) {
    const actual = calculateLoadScore({ items, freeContext, multiplier });
    const expected = expectedLoadScore({
      itemCount: 2,
      tokensUsed: 2_000,
      contextCapacity: capacity,
      multiplier,
    });
    assertMatchesExpected(actual, expected);
  }
});

test("applies half-up rounding and displayed-score level changes across turnover", () => {
  const freeContext = 8_000;
  const residentTokens = 2_000;
  // Capacity stays fixed at 10,000 while a single resident expands through boundary tokens.
  // score = (1 + 5 * (tokens / 10_000) * 100) / 2 = 0.5 + tokens / 40.
  const boundaries = [
    { tokens: 977, raw: 24.925, display: "24.9", level: "good" },
    { tokens: 978, raw: 24.95, display: "25", level: "warning" },
    { tokens: 1_977, raw: 49.925, display: "49.9", level: "warning" },
    { tokens: 1_978, raw: 49.95, display: "50", level: "slow-down" },
    { tokens: 2_977, raw: 74.925, display: "74.9", level: "slow-down" },
    { tokens: 2_978, raw: 74.95, display: "75", level: "strong-warning" },
  ];

  for (const step of boundaries) {
    const actual = calculateLoadScore({
      items: [
        {
          kind: "skill",
          tokens: step.tokens,
          loaded: false,
          resident: true,
          inContext: true,
          residentTokens,
        },
      ],
      freeContext,
    });
    const expected = expectedLoadScore({
      itemCount: 1,
      tokensUsed: step.tokens,
      contextCapacity: freeContext + residentTokens,
    });
    assert.ok(
      Math.abs(expected.rawScore - step.raw) < 1e-12,
      `${step.tokens} tokens should be mathematically ${step.raw}`,
    );
    assert.equal(expected.display, step.display);
    assert.equal(expected.level, step.level);
    assertMatchesExpected(actual, expected);
  }
});
