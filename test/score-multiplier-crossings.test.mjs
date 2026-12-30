import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const RAW_TOLERANCE = 1e-12;
const DECIMAL_SCALE = 4;

/**
 * Parse a non-negative decimal string (e.g. "43.3" or "1.5946") into an exact
 * integer numerator and power-of-ten denominator.
 */
function parseDecimal(text) {
  const [whole, frac = ""] = text.split(".");
  return {
    num: BigInt(whole + frac),
    den: 10n ** BigInt(frac.length),
  };
}

/**
 * Format a non-negative BigInt scaled by 10^scale as a decimal string without
 * trailing fractional zeros.
 */
function formatScaledDecimal(scaled, scale) {
  const factor = 10n ** BigInt(scale);
  const whole = scaled / factor;
  const frac = scaled % factor;
  if (frac === 0n) {
    return `${whole}`;
  }
  const padded = frac.toString().padStart(scale, "0").replace(/0+$/, "");
  return `${whole}.${padded}`;
}

/**
 * Independently compute expected rounded tenths, display string, and level
 * using BigInt integer arithmetic.
 */
function expectedScoreFromIntegers({
  count,
  tokens,
  capacity,
  multiplierNum = 5n,
  multiplierDen = 1n,
}) {
  const c = BigInt(count);
  const t = BigInt(tokens);
  const cap = BigInt(capacity);
  // score * 10 = (10 * count * mDen * cap + 1000 * mNum * tokens) / (2 * mDen * cap)
  const num = 10n * c * multiplierDen * cap + 1000n * multiplierNum * t;
  const den = 2n * multiplierDen * cap;
  // Half-up rounding: floor(num / den + 1/2) = floor((2 * num + den) / (2 * den))
  const tenths = (2n * num + den) / (2n * den);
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
    tenths,
    display,
    level,
  };
}

/**
 * Derive decimal multipliers immediately below and at/above the exact half-up
 * transition for a target display threshold (in tenths, e.g. 250n for 25).
 *
 * The half-up boundary for thresholdTenths is:
 *   T = (2 * thresholdTenths - 1) / 20
 * Solving (count + m * tokens / capacity * 100) / 2 = T gives:
 *   m* = (((2 * thresholdTenths - 1) - 10 * count) * capacity) / (1000 * tokens)
 */
function deriveMultiplierBracket({
  count,
  tokens,
  capacity,
  thresholdTenths,
  scale = DECIMAL_SCALE,
}) {
  const mNum =
    (2n * thresholdTenths - 1n - 10n * BigInt(count)) * BigInt(capacity);
  const mDen = 1000n * BigInt(tokens);
  assert.ok(mNum > 0n, "threshold must require a positive multiplier");

  const factor = 10n ** BigInt(scale);
  const q = (mNum * factor) / mDen;
  const rem = (mNum * factor) % mDen;

  if (rem === 0n) {
    assert.ok(q > 0n, "exact tie multiplier must be positive");
    return [
      { kind: "below", text: formatScaledDecimal(q - 1n, scale) },
      { kind: "tie", text: formatScaledDecimal(q, scale) },
      { kind: "above", text: formatScaledDecimal(q + 1n, scale) },
    ];
  }

  return [
    { kind: "below", text: formatScaledDecimal(q, scale) },
    { kind: "above", text: formatScaledDecimal(q + 1n, scale) },
  ];
}

function makeFrozenTools(count, tokens) {
  return Object.freeze(
    Array.from({ length: count }, () =>
      Object.freeze({
        kind: "tool",
        tokens,
        loaded: true,
      }),
    ),
  );
}

const DECISIONS_BASELINES = [
  {
    name: "20 tools of 900 tokens, 1M at start",
    items: makeFrozenTools(20, 900),
    context: Object.freeze({ totalContext: 1_000_000 }),
    count: 20,
    tokens: 18_000,
    capacity: 1_000_000,
    percentUsed: 1.8,
    defaultRaw: 14.5,
    defaultDisplay: "14.5",
    defaultLevel: "good",
  },
  {
    name: "20 tools of 300 tokens, 200K at start",
    items: makeFrozenTools(20, 300),
    context: Object.freeze({ totalContext: 200_000 }),
    count: 20,
    tokens: 6_000,
    capacity: 200_000,
    percentUsed: 3,
    defaultRaw: 17.5,
    defaultDisplay: "17.5",
    defaultLevel: "good",
  },
  {
    name: "20 tools of 900 tokens, 200K at start",
    items: makeFrozenTools(20, 900),
    context: Object.freeze({ totalContext: 200_000 }),
    count: 20,
    tokens: 18_000,
    capacity: 200_000,
    percentUsed: 9,
    defaultRaw: 32.5,
    defaultDisplay: "32.5",
    defaultLevel: "warning",
  },
  {
    name: "20 tools of 300 tokens, 32K at start",
    items: makeFrozenTools(20, 300),
    context: Object.freeze({ totalContext: 32_000 }),
    count: 20,
    tokens: 6_000,
    capacity: 32_000,
    percentUsed: 18.75,
    defaultRaw: 56.875,
    defaultDisplay: "56.9",
    defaultLevel: "slow-down",
  },
  {
    name: "20 tools of 900 tokens, 60K free later in session",
    items: makeFrozenTools(20, 900),
    context: Object.freeze({ freeContext: 60_000 }),
    count: 20,
    tokens: 18_000,
    capacity: 60_000,
    percentUsed: 30,
    defaultRaw: 85,
    defaultDisplay: "85",
    defaultLevel: "strong-warning",
  },
];

const LEVEL_THRESHOLDS = [
  {
    tenths: 250n,
    belowDisplay: "24.9",
    belowLevel: "good",
    atDisplay: "25",
    atLevel: "warning",
  },
  {
    tenths: 500n,
    belowDisplay: "49.9",
    belowLevel: "warning",
    atDisplay: "50",
    atLevel: "slow-down",
  },
  {
    tenths: 750n,
    belowDisplay: "74.9",
    belowLevel: "slow-down",
    atDisplay: "75",
    atLevel: "strong-warning",
  },
];

test("five decisions.md baselines match default multiplier before sweeping", () => {
  for (const b of DECISIONS_BASELINES) {
    const withDefault = calculateLoadScore({ items: b.items, ...b.context });
    const withExplicitFive = calculateLoadScore({
      items: b.items,
      ...b.context,
      multiplier: 5,
    });
    const expected = expectedScoreFromIntegers({
      count: b.count,
      tokens: b.tokens,
      capacity: b.capacity,
    });

    assert.deepEqual(withExplicitFive, withDefault, b.name);
    assert.equal(withDefault.itemCount, b.count, b.name);
    assert.equal(withDefault.tokensUsed, b.tokens, b.name);
    assert.equal(withDefault.contextCapacity, b.capacity, b.name);
    assert.ok(withDefault.percentUsed !== null, b.name);
    assert.ok(
      Math.abs(withDefault.percentUsed - b.percentUsed) <= RAW_TOLERANCE,
      `${b.name}: expected percentUsed ${b.percentUsed}, got ${withDefault.percentUsed}`,
    );
    assert.ok(withDefault.rawScore !== null, b.name);
    assert.ok(
      Math.abs(withDefault.rawScore - b.defaultRaw) <= RAW_TOLERANCE,
      `${b.name}: expected raw ${b.defaultRaw}, got ${withDefault.rawScore}`,
    );
    assert.equal(withDefault.display, expected.display, b.name);
    assert.equal(withDefault.display, b.defaultDisplay, b.name);
    assert.equal(withDefault.level, expected.level, b.name);
    assert.equal(withDefault.level, b.defaultLevel, b.name);
  }
});

test("multiplier crossings bracket half-up display thresholds for all five baselines", () => {
  const exactTiesObserved = [];

  for (const b of DECISIONS_BASELINES) {
    const baseline = calculateLoadScore({ items: b.items, ...b.context });

    for (const th of LEVEL_THRESHOLDS) {
      const probes = deriveMultiplierBracket({
        count: b.count,
        tokens: b.tokens,
        capacity: b.capacity,
        thresholdTenths: th.tenths,
      });

      for (const probe of probes) {
        const multiplier = Number(probe.text);
        const { num: mNum, den: mDen } = parseDecimal(probe.text);
        const expected = expectedScoreFromIntegers({
          count: b.count,
          tokens: b.tokens,
          capacity: b.capacity,
          multiplierNum: mNum,
          multiplierDen: mDen,
        });
        const expectedRaw =
          (b.count +
            (Number(mNum) / Number(mDen)) * (b.tokens / b.capacity) * 100) /
          2;

        const input = Object.freeze({
          items: b.items,
          ...b.context,
          multiplier,
        });
        const actual = calculateLoadScore(input);
        const label = `${b.name} @ ${th.atDisplay} (${probe.kind} m=${probe.text})`;

        // Counts, percentage, and capacity must remain unchanged.
        assert.equal(actual.itemCount, baseline.itemCount, label);
        assert.equal(actual.tokensUsed, baseline.tokensUsed, label);
        assert.equal(actual.contextCapacity, baseline.contextCapacity, label);
        assert.equal(actual.percentUsed, baseline.percentUsed, label);

        // Raw score matches independent calculation within tolerance.
        assert.ok(actual.rawScore !== null, label);
        assert.ok(
          Math.abs(actual.rawScore - expectedRaw) <= RAW_TOLERANCE,
          `${label}: expected raw ${expectedRaw}, got ${actual.rawScore}`,
        );

        // Display and level match independent integer arithmetic.
        assert.equal(actual.display, expected.display, label);
        assert.equal(actual.level, expected.level, label);

        if (probe.kind === "below") {
          assert.equal(actual.display, th.belowDisplay, label);
          assert.equal(actual.level, th.belowLevel, label);
        } else {
          assert.equal(actual.display, th.atDisplay, label);
          assert.equal(actual.level, th.atLevel, label);
          if (probe.kind === "tie") {
            exactTiesObserved.push({
              baseline: b.name,
              threshold: th.atDisplay,
              multiplier: probe.text,
            });
          }
        }
      }
    }
  }

  // Three of the five baselines have exact decimal half-up ties at 75.
  assert.deepEqual(exactTiesObserved, [
    {
      baseline: "20 tools of 300 tokens, 200K at start",
      threshold: "75",
      multiplier: "43.3",
    },
    {
      baseline: "20 tools of 300 tokens, 32K at start",
      threshold: "75",
      multiplier: "6.928",
    },
    {
      baseline: "20 tools of 900 tokens, 60K free later in session",
      threshold: "75",
      multiplier: "4.33",
    },
  ]);
});

test("item count alone reaches display thresholds even at multiplier zero", () => {
  const capacity = 1_000_000;
  const tokensPerItem = 100;

  const atThresholdCases = [
    { count: 50, zeroDisplay: "25", zeroLevel: "warning" },
    { count: 100, zeroDisplay: "50", zeroLevel: "slow-down" },
    { count: 150, zeroDisplay: "75", zeroLevel: "strong-warning" },
  ];

  for (const c of atThresholdCases) {
    const items = makeFrozenTools(c.count, tokensPerItem);
    const totalTokens = c.count * tokensPerItem;
    const expectedPercent = (totalTokens / capacity) * 100;

    const atZero = calculateLoadScore({
      items,
      totalContext: capacity,
      multiplier: 0,
    });
    assert.equal(atZero.itemCount, c.count);
    assert.equal(atZero.tokensUsed, totalTokens);
    assert.equal(atZero.contextCapacity, capacity);
    assert.equal(atZero.percentUsed, expectedPercent);
    assert.equal(atZero.rawScore, c.count / 2);
    assert.equal(atZero.display, c.zeroDisplay);
    assert.equal(atZero.level, c.zeroLevel);

    // Increasing multiplier can only increase the score while leaving load fixed.
    for (const mText of ["0.0001", "5"]) {
      const multiplier = Number(mText);
      const { num: mNum, den: mDen } = parseDecimal(mText);
      const expected = expectedScoreFromIntegers({
        count: c.count,
        tokens: totalTokens,
        capacity,
        multiplierNum: mNum,
        multiplierDen: mDen,
      });
      const actual = calculateLoadScore({
        items,
        totalContext: capacity,
        multiplier,
      });
      assert.equal(actual.itemCount, atZero.itemCount);
      assert.equal(actual.tokensUsed, atZero.tokensUsed);
      assert.equal(actual.contextCapacity, atZero.contextCapacity);
      assert.equal(actual.percentUsed, atZero.percentUsed);
      assert.equal(actual.display, expected.display);
      assert.equal(actual.level, expected.level);
      assert.ok(actual.rawScore !== null && actual.rawScore > atZero.rawScore);
    }
  }

  // With 49 items (count alone = 24.5), a tiny positive multiplier crosses 25.
  const justBelowItems = makeFrozenTools(49, 1_000);
  const justBelowTokens = 49_000;
  const justBelowZero = calculateLoadScore({
    items: justBelowItems,
    totalContext: capacity,
    multiplier: 0,
  });
  assert.equal(justBelowZero.display, "24.5");
  assert.equal(justBelowZero.level, "good");

  const bracket = deriveMultiplierBracket({
    count: 49,
    tokens: justBelowTokens,
    capacity,
    thresholdTenths: 250n,
  });
  for (const probe of bracket) {
    const multiplier = Number(probe.text);
    const { num: mNum, den: mDen } = parseDecimal(probe.text);
    const expected = expectedScoreFromIntegers({
      count: 49,
      tokens: justBelowTokens,
      capacity,
      multiplierNum: mNum,
      multiplierDen: mDen,
    });
    const actual = calculateLoadScore({
      items: justBelowItems,
      totalContext: capacity,
      multiplier,
    });
    assert.equal(actual.itemCount, justBelowZero.itemCount);
    assert.equal(actual.tokensUsed, justBelowZero.tokensUsed);
    assert.equal(actual.contextCapacity, justBelowZero.contextCapacity);
    assert.equal(actual.percentUsed, justBelowZero.percentUsed);
    assert.equal(actual.display, expected.display);
    assert.equal(actual.level, expected.level);
    assert.equal(actual.level, probe.kind === "below" ? "good" : "warning");
  }
});

test("unknown capacity stays unknown across multiplier values", () => {
  const items = makeFrozenTools(20, 900);
  const multipliers = [0, 0.5, 5, 10, 100];

  for (const multiplier of multipliers) {
    const omitted = calculateLoadScore({ items, multiplier });
    assert.deepEqual(omitted, {
      itemCount: 20,
      tokensUsed: 18_000,
      contextCapacity: null,
      percentUsed: null,
      rawScore: null,
      display: "unknown",
      level: null,
    });

    const zeroTotal = calculateLoadScore({
      items,
      totalContext: 0,
      multiplier,
    });
    assert.deepEqual(zeroTotal, {
      itemCount: 20,
      tokensUsed: 18_000,
      contextCapacity: 0,
      percentUsed: null,
      rawScore: null,
      display: "unknown",
      level: null,
    });

    const zeroFree = calculateLoadScore({
      items,
      freeContext: 0,
      multiplier,
    });
    assert.deepEqual(zeroFree, {
      itemCount: 20,
      tokensUsed: 18_000,
      contextCapacity: 0,
      percentUsed: null,
      rawScore: null,
      display: "unknown",
      level: null,
    });
  }
});
