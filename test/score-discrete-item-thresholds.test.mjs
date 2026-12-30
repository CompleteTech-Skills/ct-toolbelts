import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const LEVEL_THRESHOLDS = [
  { name: "warning", tenths: 250n, rank: 1 },
  { name: "slow-down", tenths: 500n, rank: 2 },
  { name: "strong-warning", tenths: 750n, rank: 3 },
];

const LEVEL_RANK = {
  good: 0,
  warning: 1,
  "slow-down": 2,
  "strong-warning": 3,
};

function levelFromTenths(tenths) {
  if (tenths >= 750n) return "strong-warning";
  if (tenths >= 500n) return "slow-down";
  if (tenths >= 250n) return "warning";
  return "good";
}

function formatTenths(tenths) {
  const whole = tenths / 10n;
  const frac = tenths % 10n;
  return frac === 0n ? `${whole}` : `${whole}.${frac}`;
}

/**
 * Independently compute expected score fields using exact BigInt arithmetic
 * for integer count, token, and capacity values and a rational multiplier.
 */
function expectedScore({
  count,
  tokens,
  capacity,
  multiplierNum = 5n,
  multiplierDen = 1n,
}) {
  const c = BigInt(count);
  const t = BigInt(tokens);
  const cap = BigInt(capacity);
  // score = (c + 100 * m * t / cap) / 2
  //       = (c * mDen * cap + 100 * mNum * t) / (2 * mDen * cap)
  const num = c * multiplierDen * cap + 100n * multiplierNum * t;
  const den = 2n * multiplierDen * cap;
  // Half-up rounding to tenths: floor(10 * num / den + 1/2)
  const tenths = (20n * num + den) / (2n * den);
  return {
    itemCount: count,
    tokensUsed: tokens,
    contextCapacity: capacity,
    tenths,
    display: formatTenths(tenths),
    level: levelFromTenths(tenths),
  };
}

/**
 * Independently derive the smallest non-negative integer k such that adding k
 * uniform items of unitTokens each to (baseCount, baseTokens) in capacity
 * yields a half-up displayed score >= thresholdTenths.
 *
 * Inequality:
 *   (20 * N(k) + D) / (2 * D) >= T
 *   20 * N(k) >= D * (2 * T - 1)
 *
 * With N(k) = A + B * k:
 *   A = baseCount * mDen * cap + 100 * mNum * baseTokens
 *   B = mDen * cap + 100 * mNum * unitTokens
 *   D = 2 * mDen * cap
 */
function firstCrossingCount({
  baseCount,
  baseTokens,
  unitTokens,
  capacity,
  thresholdTenths,
  multiplierNum = 5n,
  multiplierDen = 1n,
}) {
  const c0 = BigInt(baseCount);
  const t0 = BigInt(baseTokens);
  const u = BigInt(unitTokens);
  const cap = BigInt(capacity);
  const A = c0 * multiplierDen * cap + 100n * multiplierNum * t0;
  const B = multiplierDen * cap + 100n * multiplierNum * u;
  const D = 2n * multiplierDen * cap;
  const target = D * (2n * thresholdTenths - 1n);
  const lhsAt0 = 20n * A;

  if (lhsAt0 >= target) {
    return { k: 0, exactTie: lhsAt0 === target };
  }

  const rhs = target - lhsAt0;
  const step = 20n * B;
  // Exact ceiling division for positive BigInts.
  const k = (rhs + step - 1n) / step;
  const lhsAtK = 20n * (A + B * k);
  return { k: Number(k), exactTie: lhsAtK === target };
}

function makeAdditions(count, tokens, kind = "tool") {
  return Array.from({ length: count }, () => ({
    kind,
    tokens,
    loaded: true,
  }));
}

function mixedResidentLoad(items) {
  let tokens = 0;
  for (const item of items) {
    tokens += item.tokens;
  }
  return {
    items: items.map((item) => ({ ...item, loaded: true, resident: true })),
    count: items.length,
    tokens,
  };
}

function assertMatchesIndependent(actual, expected, label) {
  assert.equal(actual.itemCount, expected.itemCount, `${label}: itemCount`);
  assert.equal(actual.tokensUsed, expected.tokensUsed, `${label}: tokensUsed`);
  assert.equal(
    actual.contextCapacity,
    expected.contextCapacity,
    `${label}: contextCapacity`,
  );
  assert.equal(actual.display, expected.display, `${label}: display`);
  assert.equal(actual.level, expected.level, `${label}: level`);
}

function verifyCrossing({
  label,
  resident,
  capacity,
  unitTokens,
  additionKind = "tool",
  multiplier,
  multiplierNum = 5n,
  multiplierDen = 1n,
  threshold,
  totalContext,
  expectExactTie = false,
}) {
  const freeContext = capacity - resident.tokens;
  assert.ok(freeContext >= 0, `${label}: freeContext must be non-negative`);

  const { k, exactTie } = firstCrossingCount({
    baseCount: resident.count,
    baseTokens: resident.tokens,
    unitTokens,
    capacity,
    thresholdTenths: threshold.tenths,
    multiplierNum,
    multiplierDen,
  });

  if (expectExactTie) {
    assert.equal(exactTie, true, `${label}: expected exact half-up tie`);
  }

  assert.ok(
    k >= 1,
    `${label} (${threshold.name}): expected baseline below crossing, got k=${k}`,
  );

  const scoreAt = (added) => {
    const input = {
      items: [
        ...resident.items,
        ...makeAdditions(added, unitTokens, additionKind),
      ],
      freeContext,
      ...(totalContext !== undefined ? { totalContext } : {}),
      ...(multiplier !== undefined ? { multiplier } : {}),
    };
    const actual = calculateLoadScore(input);
    const expected = expectedScore({
      count: resident.count + added,
      tokens: resident.tokens + added * unitTokens,
      capacity,
      multiplierNum,
      multiplierDen,
    });
    assertMatchesIndependent(actual, expected, `${label} k=${added}`);
    return { actual, expected };
  };

  const below = scoreAt(k - 1);
  const at = scoreAt(k);
  const above = scoreAt(k + 1);

  assert.ok(
    below.expected.tenths < threshold.tenths,
    `${label} (${threshold.name}): k-1 must be strictly below ${threshold.tenths} tenths`,
  );
  assert.ok(
    LEVEL_RANK[below.actual.level] < threshold.rank,
    `${label} (${threshold.name}): k-1 level ${below.actual.level} must be below ${threshold.name}`,
  );

  assert.ok(
    at.expected.tenths >= threshold.tenths,
    `${label} (${threshold.name}): k must be at or above ${threshold.tenths} tenths`,
  );
  assert.ok(
    LEVEL_RANK[at.actual.level] >= threshold.rank,
    `${label} (${threshold.name}): k level ${at.actual.level} must be at or above ${threshold.name}`,
  );

  assert.ok(
    above.expected.tenths >= at.expected.tenths,
    `${label} (${threshold.name}): k+1 must not decrease score`,
  );
  assert.ok(
    LEVEL_RANK[above.actual.level] >= threshold.rank,
    `${label} (${threshold.name}): k+1 level ${above.actual.level} must remain at or above ${threshold.name}`,
  );

  return {
    k,
    exactTie,
    below: below.actual,
    at: at.actual,
    above: above.actual,
  };
}

test("five documented examples match the independent integer calculation", () => {
  const examples = [
    {
      label: "20 tools x 900 tokens at 1M total",
      count: 20,
      tokensEach: 900,
      context: { totalContext: 1_000_000 },
      capacity: 1_000_000,
      raw: 14.5,
      display: "14.5",
      level: "good",
    },
    {
      label: "20 tools x 300 tokens at 200K total",
      count: 20,
      tokensEach: 300,
      context: { totalContext: 200_000 },
      capacity: 200_000,
      raw: 17.5,
      display: "17.5",
      level: "good",
    },
    {
      label: "20 tools x 900 tokens at 200K total",
      count: 20,
      tokensEach: 900,
      context: { totalContext: 200_000 },
      capacity: 200_000,
      raw: 32.5,
      display: "32.5",
      level: "warning",
    },
    {
      label: "20 tools x 300 tokens at 32K free",
      count: 20,
      tokensEach: 300,
      context: { freeContext: 32_000 },
      capacity: 32_000,
      raw: 56.875,
      display: "56.9",
      level: "slow-down",
    },
    {
      label: "20 tools x 900 tokens at 60K free later in session",
      count: 20,
      tokensEach: 900,
      context: { totalContext: 200_000, freeContext: 60_000 },
      capacity: 60_000,
      raw: 85,
      display: "85",
      level: "strong-warning",
    },
  ];

  for (const ex of examples) {
    const expected = expectedScore({
      count: ex.count,
      tokens: ex.count * ex.tokensEach,
      capacity: ex.capacity,
    });
    assert.equal(expected.display, ex.display, `${ex.label}: control display`);
    assert.equal(expected.level, ex.level, `${ex.label}: control level`);

    const actual = calculateLoadScore({
      items: makeAdditions(ex.count, ex.tokensEach, "tool"),
      ...ex.context,
    });
    assertMatchesIndependent(actual, expected, ex.label);
    assert.equal(actual.rawScore, ex.raw, `${ex.label}: rawScore`);
  }
});

test("uniform additions to a mixed resident load match derived crossings for small integer capacities", () => {
  const resident = mixedResidentLoad([
    { kind: "skill", tokens: 3 },
    { kind: "tool", tokens: 2 },
    { kind: "skill", tokens: 1 },
    { kind: "tool", tokens: 2 },
  ]);

  const scenarios = [
    { capacity: 100, unitTokens: 2, additionKind: "tool" },
    { capacity: 200, unitTokens: 3, additionKind: "skill" },
    { capacity: 300, unitTokens: 5, additionKind: "tool" },
    { capacity: 500, unitTokens: 7, additionKind: "skill" },
    { capacity: 700, unitTokens: 11, additionKind: "tool" },
    { capacity: 1000, unitTokens: 13, additionKind: "skill" },
  ];

  for (const scenario of scenarios) {
    for (const threshold of LEVEL_THRESHOLDS) {
      verifyCrossing({
        label: `cap=${scenario.capacity} unit=${scenario.unitTokens}`,
        resident,
        capacity: scenario.capacity,
        unitTokens: scenario.unitTokens,
        additionKind: scenario.additionKind,
        totalContext: scenario.capacity * 10,
        threshold,
      });
    }
  }
});

test("zero-cost additions cross each level purely by item count", () => {
  const resident = mixedResidentLoad([
    { kind: "skill", tokens: 7 },
    { kind: "tool", tokens: 5 },
  ]);

  for (const capacity of [200, 300, 700]) {
    const tokenTermTenths =
      (10n * 100n * 5n * BigInt(resident.tokens)) / (2n * BigInt(capacity));
    assert.ok(
      tokenTermTenths < 250n,
      `cap=${capacity}: resident token term should stay below warning`,
    );

    const crossings = LEVEL_THRESHOLDS.map((threshold) =>
      verifyCrossing({
        label: `zero-cost cap=${capacity}`,
        resident,
        capacity,
        unitTokens: 0,
        additionKind: "tool",
        threshold,
      }),
    );

    // Every additional zero-cost item leaves tokensUsed fixed at resident tokens.
    for (const c of crossings) {
      assert.equal(c.below.tokensUsed, resident.tokens);
      assert.equal(c.at.tokensUsed, resident.tokens);
      assert.equal(c.above.tokensUsed, resident.tokens);
    }

    // With fixed tokens and zero-cost additions, crossings are spaced by 50 items.
    assert.equal(crossings[1].k - crossings[0].k, 50);
    assert.equal(crossings[2].k - crossings[1].k, 50);
  }
});

test("zero multiplier ignores token cost and crosses strictly at count boundaries", () => {
  const resident = mixedResidentLoad([
    { kind: "skill", tokens: 40 },
    { kind: "tool", tokens: 60 },
  ]);

  for (const capacity of [200, 700]) {
    const expectedCounts = [
      { threshold: LEVEL_THRESHOLDS[0], k: 50 - resident.count },
      { threshold: LEVEL_THRESHOLDS[1], k: 100 - resident.count },
      { threshold: LEVEL_THRESHOLDS[2], k: 150 - resident.count },
    ];

    for (const { threshold, k: wantK } of expectedCounts) {
      const result = verifyCrossing({
        label: `m=0 cap=${capacity}`,
        resident,
        capacity,
        unitTokens: 15,
        additionKind: "skill",
        multiplier: 0,
        multiplierNum: 0n,
        multiplierDen: 1n,
        threshold,
      });
      assert.equal(result.k, wantK);
      assert.ok(result.above.tokensUsed > result.at.tokensUsed);
      assert.ok(result.at.tokensUsed > result.below.tokensUsed);
    }
  }
});

test("count term alone crosses levels with default multiplier and zero resident tokens", () => {
  const resident = mixedResidentLoad([
    { kind: "skill", tokens: 0 },
    { kind: "tool", tokens: 0 },
  ]);

  const crossings = LEVEL_THRESHOLDS.map((threshold) =>
    verifyCrossing({
      label: "count-only default multiplier",
      resident,
      capacity: 100,
      unitTokens: 0,
      additionKind: "tool",
      threshold,
    }),
  );

  // score = count / 2 => 25 at 50, 50 at 100, 75 at 150.
  assert.deepEqual(
    crossings.map((c) => c.k),
    [48, 98, 148],
  );
  assert.equal(crossings[0].below.display, "24.5");
  assert.equal(crossings[0].at.display, "25");
  assert.equal(crossings[1].below.display, "49.5");
  assert.equal(crossings[1].at.display, "50");
  assert.equal(crossings[2].below.display, "74.5");
  assert.equal(crossings[2].at.display, "75");
});

test("exact half-up .95 boundary ties cross into the next displayed level", () => {
  // With capacity=5000 and multiplier=5, 9 tokens contribute 5*100*9/5000 = 0.9
  // to the numerator of (count + 0.9) / 2.
  // Adding zero-cost items hits exact 24.95 (count=49), 49.95 (count=99), 74.95 (count=149).
  const resident = mixedResidentLoad([
    { kind: "skill", tokens: 4 },
    { kind: "tool", tokens: 5 },
  ]);

  const crossings = LEVEL_THRESHOLDS.map((threshold) =>
    verifyCrossing({
      label: "exact .95 tie",
      resident,
      capacity: 5000,
      unitTokens: 0,
      additionKind: "tool",
      threshold,
      expectExactTie: true,
    }),
  );

  assert.deepEqual(
    crossings.map((c) => c.k),
    [47, 97, 147],
  );
  assert.equal(crossings[0].below.display, "24.5");
  assert.equal(crossings[0].at.display, "25");
  assert.equal(crossings[0].at.level, "warning");
  assert.equal(crossings[1].below.display, "49.5");
  assert.equal(crossings[1].at.display, "50");
  assert.equal(crossings[1].at.level, "slow-down");
  assert.equal(crossings[2].below.display, "74.5");
  assert.equal(crossings[2].at.display, "75");
  assert.equal(crossings[2].at.level, "strong-warning");
});
