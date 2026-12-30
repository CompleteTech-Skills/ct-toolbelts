import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

/**
 * Derive the smallest whole-token context capacity at which the rounded
 * half-up score (default multiplier 5) is strictly below `threshold`
 * (25, 50, or 75), using BigInt integer arithmetic only.
 *
 *   score = (count + 500 * tokens / capacity) / 2
 *   tenths < 10 * threshold  <=>  score < (20 * threshold - 1) / 20
 *                            <=>  5000 * tokens < (20 * threshold - 1 - 10 * count) * capacity
 *
 * Returns null when item count alone keeps the score at or above `threshold`
 * for every finite capacity.
 */
function minCapacityBelowThreshold(count, tokens, threshold) {
  const c = BigInt(count);
  const t = BigInt(tokens);
  const th = BigInt(threshold);
  const budget = 20n * th - 1n - 10n * c;
  if (budget <= 0n) return null;
  if (t === 0n) return 1n;
  return (5000n * t) / budget + 1n;
}

/**
 * Independent BigInt score oracle matching the documented half-up rule
 * for integer item counts, token totals, capacities, and multiplier 5.
 */
function expectedScore(count, tokens, capacity) {
  const c = BigInt(count);
  const t = BigInt(tokens);
  const cap = BigInt(capacity);
  // score * 10 = (10 * count * cap + 5000 * tokens) / (2 * cap)
  const num = 10n * c * cap + 5000n * t;
  const den = 2n * cap;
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
  return { contextCapacity: Number(cap), display, level };
}

function makeTools(count, tokens, residentCount = 0) {
  return Array.from({ length: count }, (_, idx) => ({
    kind: "tool",
    tokens,
    loaded: true,
    ...(idx < residentCount ? { resident: true } : {}),
  }));
}

function assertScoreMatches(actual, expected, label) {
  assert.equal(actual.contextCapacity, expected.contextCapacity, label);
  assert.equal(actual.display, expected.display, label);
  assert.equal(actual.level, expected.level, label);
}

const THRESHOLDS = [
  { value: 25, higher: "warning", lower: "good" },
  { value: 50, higher: "slow-down", lower: "warning" },
  { value: 75, higher: "strong-warning", lower: "slow-down" },
];

const DOCUMENTED_LOADS = [
  {
    name: "20x900 at 1M start",
    count: 20,
    tokensEach: 900,
    startContext: { totalContext: 1_000_000 },
    startCapacity: 1_000_000,
    startDisplay: "14.5",
    startLevel: "good",
    residentCount: 5,
    conflictingTotal: 1_500_000,
  },
  {
    name: "20x300 at 200K start",
    count: 20,
    tokensEach: 300,
    startContext: { totalContext: 200_000 },
    startCapacity: 200_000,
    startDisplay: "17.5",
    startLevel: "good",
    residentCount: 6,
    conflictingTotal: 100,
  },
  {
    name: "20x900 at 200K start",
    count: 20,
    tokensEach: 900,
    startContext: { totalContext: 200_000 },
    startCapacity: 200_000,
    startDisplay: "32.5",
    startLevel: "warning",
    residentCount: 8,
    conflictingTotal: 500,
  },
  {
    name: "20x300 at 32K free",
    count: 20,
    tokensEach: 300,
    startContext: { freeContext: 32_000 },
    startCapacity: 32_000,
    startDisplay: "56.9",
    startLevel: "slow-down",
    residentCount: 10,
    conflictingTotal: 1_000_000,
  },
  {
    name: "20x900 at 60K free",
    count: 20,
    tokensEach: 900,
    startContext: { freeContext: 60_000 },
    startCapacity: 60_000,
    startDisplay: "85",
    startLevel: "strong-warning",
    residentCount: 12,
    conflictingTotal: 250,
  },
];

test("documented five loads match their baseline capacity, display, and level", () => {
  for (const load of DOCUMENTED_LOADS) {
    const items = makeTools(load.count, load.tokensEach);
    const totalTokens = load.count * load.tokensEach;
    const expected = expectedScore(load.count, totalTokens, load.startCapacity);
    const actual = calculateLoadScore({ items, ...load.startContext });

    assertScoreMatches(actual, expected, load.name);
    assert.equal(actual.display, load.startDisplay, load.name);
    assert.equal(actual.level, load.startLevel, load.name);
  }
});

test("free-space crossovers for all five documented loads match integer derivations", () => {
  for (const load of DOCUMENTED_LOADS) {
    const items = makeTools(load.count, load.tokensEach);
    const totalTokens = load.count * load.tokensEach;

    for (const threshold of THRESHOLDS) {
      const minCap = minCapacityBelowThreshold(
        load.count,
        totalTokens,
        threshold.value,
      );
      assert.notEqual(
        minCap,
        null,
        `${load.name} threshold ${threshold.value}`,
      );

      const probes = [
        { free: Number(minCap - 1n), expectedLevel: threshold.higher },
        { free: Number(minCap), expectedLevel: threshold.lower },
        { free: Number(minCap + 1n), expectedLevel: threshold.lower },
      ];

      for (const probe of probes) {
        const expected = expectedScore(load.count, totalTokens, probe.free);
        const actual = calculateLoadScore({ items, freeContext: probe.free });
        const label = `${load.name} cutoff=${threshold.value} free=${probe.free}`;

        assertScoreMatches(actual, expected, label);
        assert.equal(actual.level, probe.expectedLevel, label);
      }
    }
  }
});

test("resident portions and conflicting total windows preserve the same crossover capacities", () => {
  for (const load of DOCUMENTED_LOADS) {
    const items = makeTools(load.count, load.tokensEach, load.residentCount);
    const totalTokens = load.count * load.tokensEach;
    const residentTokens = load.residentCount * load.tokensEach;

    for (const threshold of THRESHOLDS) {
      const minCap = minCapacityBelowThreshold(
        load.count,
        totalTokens,
        threshold.value,
      );
      assert.notEqual(
        minCap,
        null,
        `${load.name} threshold ${threshold.value}`,
      );
      assert.ok(
        minCap > BigInt(residentTokens),
        `${load.name} threshold ${threshold.value} needs free space above 0`,
      );

      const minFree = Number(minCap) - residentTokens;
      const probes = [
        { free: minFree - 1, expectedLevel: threshold.higher },
        { free: minFree, expectedLevel: threshold.lower },
        { free: minFree + 1, expectedLevel: threshold.lower },
      ];

      for (const probe of probes) {
        const capacity = probe.free + residentTokens;
        const expected = expectedScore(load.count, totalTokens, capacity);
        const actual = calculateLoadScore({
          items,
          freeContext: probe.free,
          totalContext: load.conflictingTotal,
        });
        const label = `${load.name} resident=${load.residentCount} total=${load.conflictingTotal} cutoff=${threshold.value} free=${probe.free}`;

        assertScoreMatches(actual, expected, label);
        assert.equal(actual.level, probe.expectedLevel, label);
      }
    }
  }
});

test("exact half-up tie at each warning level drops only after one extra token of free space", () => {
  // With count = 20, budget = 20 * threshold - 201:
  //   threshold 25 -> budget = 299 (choose tokens = 299 * 10 = 2990)
  //   threshold 50 -> budget = 799 (choose tokens = 799 * 10 = 7990)
  //   threshold 75 -> budget = 1299 (choose tokens = 1299 * 10 = 12990)
  // Then capacity = 50000 gives score = threshold - 0.05 exactly, which rounds half up to threshold.
  const count = 20;
  for (const threshold of THRESHOLDS) {
    const budget = 20 * threshold.value - 1 - 10 * count;
    const totalTokens = budget * 10;
    const minCap = minCapacityBelowThreshold(
      count,
      totalTokens,
      threshold.value,
    );
    assert.equal(minCap, 50_001n);

    const items = [{ kind: "tool", tokens: totalTokens, loaded: true }].concat(
      makeTools(count - 1, 0),
    );

    const atTie = calculateLoadScore({ items, freeContext: 50_000 });
    assertScoreMatches(
      atTie,
      {
        contextCapacity: 50_000,
        display: `${threshold.value}`,
        level: threshold.higher,
      },
      `exact tie at ${threshold.value}`,
    );

    const afterTie = calculateLoadScore({ items, freeContext: 50_001 });
    assertScoreMatches(
      afterTie,
      expectedScore(count, totalTokens, 50_001),
      `one token past tie at ${threshold.value}`,
    );
    assert.equal(afterTie.level, threshold.lower);
  }
});

test("item count alone prevents leaving each warning level regardless of free space", () => {
  const cases = [
    {
      count: 50,
      threshold: 25,
      floorDisplay: "25",
      floorLevel: "warning",
      lowerCount: 49,
      lowerLevel: "good",
    },
    {
      count: 100,
      threshold: 50,
      floorDisplay: "50",
      floorLevel: "slow-down",
      lowerCount: 99,
      lowerLevel: "warning",
    },
    {
      count: 150,
      threshold: 75,
      floorDisplay: "75",
      floorLevel: "strong-warning",
      lowerCount: 149,
      lowerLevel: "slow-down",
    },
  ];

  for (const c of cases) {
    const tokensEach = 100;
    const totalTokens = c.count * tokensEach;
    assert.equal(
      minCapacityBelowThreshold(c.count, totalTokens, c.threshold),
      null,
      `count=${c.count} cannot leave ${c.floorLevel}`,
    );

    const stuckItems = makeTools(c.count, tokensEach);
    for (const freeContext of [1_000_000, 100_000_000, 10_000_000_000]) {
      const actual = calculateLoadScore({ items: stuckItems, freeContext });
      const expected = expectedScore(c.count, totalTokens, freeContext);
      assertScoreMatches(
        actual,
        expected,
        `count=${c.count} free=${freeContext}`,
      );
      if (freeContext >= 100_000_000) {
        assert.equal(actual.display, c.floorDisplay);
      }
      assert.equal(actual.level, c.floorLevel);
    }

    // One fewer item can leave the level at its derived integer crossover.
    const lowerTotalTokens = c.lowerCount * tokensEach;
    const minCap = minCapacityBelowThreshold(
      c.lowerCount,
      lowerTotalTokens,
      c.threshold,
    );
    assert.notEqual(minCap, null);

    const lowerItems = makeTools(c.lowerCount, tokensEach);
    const before = calculateLoadScore({
      items: lowerItems,
      freeContext: Number(minCap - 1n),
    });
    assertScoreMatches(
      before,
      expectedScore(c.lowerCount, lowerTotalTokens, minCap - 1n),
      `count=${c.lowerCount} before cutoff`,
    );
    assert.equal(before.level, c.floorLevel);

    const at = calculateLoadScore({
      items: lowerItems,
      freeContext: Number(minCap),
    });
    assertScoreMatches(
      at,
      expectedScore(c.lowerCount, lowerTotalTokens, minCap),
      `count=${c.lowerCount} at cutoff`,
    );
    assert.equal(at.level, c.lowerLevel);
  }
});
