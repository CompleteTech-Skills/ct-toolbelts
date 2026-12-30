import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

/**
 * Independently compute expected score fields using exact BigInt arithmetic
 * for integer token/capacity inputs and multiplier = mNum / mDen.
 */
function exactExpected({
  count,
  tokens,
  capacity,
  multiplierNum = 5n,
  multiplierDen = 1n,
}) {
  const c = BigInt(count);
  const t = BigInt(tokens);
  const cap = BigInt(capacity);
  // score = (c + (mNum / mDen) * (t / cap) * 100) / 2
  const num = c * multiplierDen * cap + 100n * multiplierNum * t;
  const den = 2n * multiplierDen * cap;
  // Half-up rounding to tenths: floor((num / den) * 10 + 1/2)
  const tenths = (20n * num + den) / (2n * den);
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
    percentUsed: (tokens / capacity) * 100,
    rawNum: num,
    rawDen: den,
    rawScore: Number(num) / Number(den),
    tenths,
    display,
    level,
  };
}

function assertClose(actual, expected, label) {
  assert.ok(
    Math.abs(actual - expected) <= 1e-12,
    `${label}: expected ${expected}, received ${actual}`,
  );
}

/**
 * Exact integer token offset needed to preserve mathematical cost when
 * changing item count by deltaCount at the given capacity and multiplier.
 * Throws if the exchange does not yield an exact integer token count.
 */
function exchangeTokens(
  deltaCount,
  capacity,
  multiplierNum = 5n,
  multiplierDen = 1n,
) {
  const numerator = -BigInt(deltaCount) * BigInt(capacity) * multiplierDen;
  const denominator = 100n * multiplierNum;
  assert.equal(
    numerator % denominator,
    0n,
    `exchange must be an exact integer: ${numerator} / ${denominator}`,
  );
  return Number(numerator / denominator);
}

/**
 * Build a deterministic list of `count` items whose integer token sizes sum
 * exactly to `totalTokens`, mixing skills and tools when requested.
 */
function buildItems(count, totalTokens, { kind = "tool", extra = {} } = {}) {
  assert.ok(count > 0, "count must be positive");
  assert.ok(
    Number.isInteger(totalTokens) && totalTokens >= 0,
    "totalTokens must be a non-negative integer",
  );
  const base = Math.floor(totalTokens / count);
  const remainder = totalTokens % count;
  return Array.from({ length: count }, (_, index) => ({
    kind: typeof kind === "function" ? kind(index) : kind,
    tokens: base + (index < remainder ? 1 : 0),
    loaded: true,
    ...extra,
  }));
}

function assertEqualCostPair(
  aInput,
  bInput,
  {
    expectedDisplay,
    expectedLevel,
    capacity,
    multiplierNum = 5n,
    multiplierDen = 1n,
  },
  label,
) {
  const a = calculateLoadScore(aInput);
  const b = calculateLoadScore(bInput);

  const aWant = exactExpected({
    count: a.itemCount,
    tokens: a.tokensUsed,
    capacity,
    multiplierNum,
    multiplierDen,
  });
  const bWant = exactExpected({
    count: b.itemCount,
    tokens: b.tokensUsed,
    capacity,
    multiplierNum,
    multiplierDen,
  });

  // Independent exact rational math agrees both loads have identical cost,
  // display, and level.
  assert.equal(
    aWant.rawNum * bWant.rawDen,
    bWant.rawNum * aWant.rawDen,
    `${label}: exact rational scores equal`,
  );
  assert.equal(aWant.display, bWant.display, `${label}: independent display`);
  assert.equal(aWant.level, bWant.level, `${label}: independent level`);
  assert.equal(aWant.display, expectedDisplay, `${label}: anchored display`);
  assert.equal(aWant.level, expectedLevel, `${label}: anchored level`);

  // Actual implementation matches independent expectations for both loads.
  // Note: IEEE-754 rawScore may differ by ~1e-14 (e.g. 29% = 28.999999999999996),
  // while display and level are exact.
  assert.equal(a.contextCapacity, capacity, `${label}: A capacity`);
  assert.equal(b.contextCapacity, capacity, `${label}: B capacity`);
  assert.equal(a.display, aWant.display, `${label}: A display`);
  assert.equal(b.display, bWant.display, `${label}: B display`);
  assert.equal(a.level, aWant.level, `${label}: A level`);
  assert.equal(b.level, bWant.level, `${label}: B level`);
  assertClose(a.rawScore, aWant.rawScore, `${label}: A rawScore`);
  assertClose(b.rawScore, bWant.rawScore, `${label}: B rawScore`);
  assertClose(a.rawScore, b.rawScore, `${label}: equal rawScore`);

  // The two loads genuinely differ in item count, token total, and percentage.
  assert.notEqual(a.itemCount, b.itemCount, `${label}: different item counts`);
  assert.notEqual(a.tokensUsed, b.tokensUsed, `${label}: different tokens`);
  assert.notEqual(
    a.percentUsed,
    b.percentUsed,
    `${label}: different percentages`,
  );

  return { a, b };
}

test("all five decisions.md examples preserve score across equal-cost count/token trades", () => {
  const examples = [
    {
      name: "20 tools of 900 tokens in 1M window",
      baseCount: 20,
      baseTokens: 18_000,
      context: { totalContext: 1_000_000 },
      capacity: 1_000_000,
      deltas: [1, 5, -5],
      raw: 14.5,
      display: "14.5",
      level: "good",
    },
    {
      name: "20 tools of 300 tokens in 200K window",
      baseCount: 20,
      baseTokens: 6_000,
      context: { totalContext: 200_000 },
      capacity: 200_000,
      deltas: [1, 5, -5],
      raw: 17.5,
      display: "17.5",
      level: "good",
    },
    {
      name: "20 tools of 900 tokens in 200K window",
      baseCount: 20,
      baseTokens: 18_000,
      context: { totalContext: 200_000 },
      capacity: 200_000,
      deltas: [1, 5, -10],
      raw: 32.5,
      display: "32.5",
      level: "warning",
    },
    {
      name: "20 tools of 300 tokens with 32K free later",
      baseCount: 20,
      baseTokens: 6_000,
      context: { freeContext: 32_000 },
      capacity: 32_000,
      deltas: [1, 5, -5],
      raw: 56.875,
      display: "56.9",
      level: "slow-down",
    },
    {
      name: "20 tools of 900 tokens with 60K free later",
      baseCount: 20,
      baseTokens: 18_000,
      context: { freeContext: 60_000 },
      capacity: 60_000,
      deltas: [1, 5, -10],
      raw: 85,
      display: "85",
      level: "strong-warning",
    },
  ];

  for (const ex of examples) {
    const baseInput = {
      items: buildItems(ex.baseCount, ex.baseTokens),
      ...ex.context,
    };
    const baseScore = calculateLoadScore(baseInput);
    assert.equal(baseScore.rawScore, ex.raw, `${ex.name}: rawScore`);
    assert.equal(baseScore.display, ex.display, `${ex.name}: display`);
    assert.equal(baseScore.level, ex.level, `${ex.name}: level`);

    for (const deltaCount of ex.deltas) {
      const deltaTokens = exchangeTokens(deltaCount, ex.capacity);
      const altCount = ex.baseCount + deltaCount;
      const altTokens = ex.baseTokens + deltaTokens;
      const altInput = {
        items: buildItems(altCount, altTokens),
        ...ex.context,
      };
      assertEqualCostPair(
        baseInput,
        altInput,
        {
          expectedDisplay: ex.display,
          expectedLevel: ex.level,
          capacity: ex.capacity,
        },
        `${ex.name} (deltaCount=${deltaCount}, deltaTokens=${deltaTokens})`,
      );
    }
  }
});

test("equal-cost pairs on exact half-up ties near 25, 50, and 75 and one-token-apart neighbours", () => {
  // With capacity 300_000 and multiplier 5:
  //   1 item exchanges for exactly 600 tokens.
  //   score = (count + 5 * tokens / 300_000 * 100) / 2 = (600 * count + tokens) / 1200.
  const capacity = 300_000;
  const boundaries = [
    {
      name: "25 threshold (24.95 tie)",
      targetRawHundredths: 2495, // 24.95 -> rounds half-up to 25 (warning)
      baseCount: 20,
      altCount: 23,
      tieDisplay: "25",
      tieLevel: "warning",
      belowDisplay: "24.9",
      belowLevel: "good",
      aboveDisplay: "25",
      aboveLevel: "warning",
    },
    {
      name: "50 threshold (49.95 tie)",
      targetRawHundredths: 4995, // 49.95 -> rounds half-up to 50 (slow-down)
      baseCount: 20,
      altCount: 25,
      tieDisplay: "50",
      tieLevel: "slow-down",
      belowDisplay: "49.9",
      belowLevel: "warning",
      aboveDisplay: "50",
      aboveLevel: "slow-down",
    },
    {
      name: "75 threshold (74.95 tie)",
      targetRawHundredths: 7495, // 74.95 -> rounds half-up to 75 (strong-warning)
      baseCount: 20,
      altCount: 30,
      tieDisplay: "75",
      tieLevel: "strong-warning",
      belowDisplay: "74.9",
      belowLevel: "slow-down",
      aboveDisplay: "75",
      aboveLevel: "strong-warning",
    },
  ];

  for (const b of boundaries) {
    // 600 * count + tokens = (targetRawHundredths / 100) * 1200 = targetRawHundredths * 12
    const targetInvariant = b.targetRawHundredths * 12;
    const baseTokens = targetInvariant - 600 * b.baseCount;
    const altTokens =
      baseTokens + exchangeTokens(b.altCount - b.baseCount, capacity);

    assert.equal(600 * b.altCount + altTokens, targetInvariant);

    // Test both totalContext and freeContext representations.
    const contexts = [
      { label: "totalContext", context: { totalContext: capacity } },
      {
        label: "freeContext with resident",
        context: { freeContext: capacity - 600 },
        withResident: true,
      },
    ];

    for (const ctx of contexts) {
      const makeLoad = (count, tokens) => {
        const items = buildItems(count, tokens);
        if (ctx.withResident) {
          // Replace the first item with a resident item measured at 600 tokens.
          items[0] = {
            ...items[0],
            resident: true,
            residentTokens: 600,
          };
        }
        return { items, ...ctx.context };
      };

      assertEqualCostPair(
        makeLoad(b.baseCount, baseTokens),
        makeLoad(b.altCount, altTokens),
        {
          expectedDisplay: b.tieDisplay,
          expectedLevel: b.tieLevel,
          capacity,
        },
        `${b.name} (${ctx.label})`,
      );

      // One token below the tie drops display and level.
      const below = calculateLoadScore(makeLoad(b.baseCount, baseTokens - 1));
      const belowAlt = calculateLoadScore(makeLoad(b.altCount, altTokens - 1));
      assert.equal(below.display, b.belowDisplay, `${b.name} -1 base display`);
      assert.equal(below.level, b.belowLevel, `${b.name} -1 base level`);
      assert.equal(
        belowAlt.display,
        b.belowDisplay,
        `${b.name} -1 alt display`,
      );
      assert.equal(belowAlt.level, b.belowLevel, `${b.name} -1 alt level`);
      assert.notEqual(below.percentUsed, belowAlt.percentUsed);

      // Prematurely rounding percentUsed to 1 or 2 decimals would hide the -1 token drop.
      const pctRounded1 = Math.round(below.percentUsed * 10) / 10;
      const pctRounded2 = Math.round(below.percentUsed * 100) / 100;
      const scoreFromRounded1 = (b.baseCount + 5 * pctRounded1) / 2;
      const scoreFromRounded2 = (b.baseCount + 5 * pctRounded2) / 2;
      assert.ok(
        Math.round(scoreFromRounded1 * 10) >=
          Math.round((b.targetRawHundredths / 100) * 10),
        `${b.name}: 1-decimal percentage rounding would erase the -1 token drop`,
      );
      assert.ok(
        Math.round(scoreFromRounded2 * 10) >=
          Math.round((b.targetRawHundredths / 100) * 10),
        `${b.name}: 2-decimal percentage rounding would erase the -1 token drop`,
      );

      // One token above the tie stays at the higher level.
      const above = calculateLoadScore(makeLoad(b.baseCount, baseTokens + 1));
      const aboveAlt = calculateLoadScore(makeLoad(b.altCount, altTokens + 1));
      assert.equal(above.display, b.aboveDisplay, `${b.name} +1 base display`);
      assert.equal(above.level, b.aboveLevel, `${b.name} +1 base level`);
      assert.equal(
        aboveAlt.display,
        b.aboveDisplay,
        `${b.name} +1 alt display`,
      );
      assert.equal(aboveAlt.level, b.aboveLevel, `${b.name} +1 alt level`);
    }
  }
});

test("equal-cost trade-off with free space, measured residents, retained text, and unseen definitions", () => {
  // Capacity = freeContext (58_500) + residentTokens (1_500) = 60_000.
  // At capacity 60_000 and multiplier 5, 1 item = 120 tokens.
  const freeContext = 58_500;
  const capacity = 60_000;

  // Load A: 20 counted items totaling 18_000 tokens (score 85, strong-warning):
  //   - 1 resident skill measured at 900 tokens, now expanded to 1_100 tokens
  //   - 1 retained unloaded tool in context with 700 tokens
  //   - 18 loaded tools totaling 16_200 tokens
  //   Plus unseen definitions and a resident tool not in context:
  //   - 1 resident tool measured at 600 tokens with definitionInContext: false (capacity only)
  //   - 1 loaded tool with definitionInContext: false (ignored)
  //   - 1 unloaded tool with inContext: true, definitionInContext: false (ignored)
  const loadA = {
    freeContext,
    items: [
      {
        kind: "skill",
        tokens: 1_100,
        loaded: false,
        resident: true,
        inContext: true,
        residentTokens: 900,
      },
      {
        kind: "tool",
        tokens: 700,
        loaded: false,
        inContext: true,
      },
      ...buildItems(18, 16_200),
      {
        kind: "tool",
        tokens: 1_200,
        loaded: true,
        resident: true,
        residentTokens: 600,
        definitionInContext: false,
      },
      {
        kind: "tool",
        tokens: 4_000,
        loaded: true,
        definitionInContext: false,
      },
      {
        kind: "tool",
        tokens: 3_000,
        loaded: false,
        inContext: true,
        definitionInContext: false,
      },
    ],
  };

  // Load B: trade +5 counted items for -600 tokens (25 counted items, 17_400 tokens).
  // Expressed with unlisted residentTokens (1_500) and residentCount (1) for the
  // measured resident skill? Here we have 1 counted resident (900) and 1 absent
  // resident (600), so list the absent resident explicitly and keep the counted
  // resident in unlisted resident fields to verify both accounting paths match.
  const loadB = {
    freeContext,
    residentTokens: 900,
    residentCount: 1,
    items: [
      // 1 retained unloaded skill (counts as 1 item + 800 tokens)
      {
        kind: "skill",
        tokens: 800,
        loaded: false,
        inContext: true,
      },
      // 23 loaded items totaling 15_700 tokens (900 + 800 + 15_700 = 17_400)
      ...buildItems(23, 15_700, {
        kind: (index) => (index % 2 === 0 ? "tool" : "skill"),
      }),
      // Absent resident contributes 600 to measured capacity only.
      {
        kind: "tool",
        tokens: 2_500,
        loaded: true,
        resident: true,
        residentTokens: 600,
        definitionInContext: false,
      },
      // Unseen code-mode definition contributes neither count, tokens, nor capacity.
      {
        kind: "tool",
        tokens: 5_000,
        loaded: true,
        definitionInContext: false,
      },
    ],
  };

  const { a, b } = assertEqualCostPair(
    loadA,
    loadB,
    {
      expectedDisplay: "85",
      expectedLevel: "strong-warning",
      capacity,
    },
    "free space + measured residents + retained text + unseen definitions",
  );
  assert.equal(a.itemCount, 20);
  assert.equal(a.tokensUsed, 18_000);
  assert.equal(b.itemCount, 25);
  assert.equal(b.tokensUsed, 17_400);
});

test("equal-cost exchange generalizes to custom multipliers", () => {
  const cases = [
    {
      name: "multiplier 2.5 (1 item = 400 tokens at 100K)",
      multiplier: 2.5,
      mNum: 5n,
      mDen: 2n,
      capacity: 100_000,
      baseCount: 20,
      baseTokens: 12_000,
      deltaCount: 5,
      display: "25",
      level: "warning",
    },
    {
      name: "multiplier 10 (1 item = 100 tokens at 100K)",
      multiplier: 10,
      mNum: 10n,
      mDen: 1n,
      capacity: 100_000,
      baseCount: 10,
      baseTokens: 9_000,
      deltaCount: 10,
      display: "50",
      level: "slow-down",
    },
  ];

  for (const c of cases) {
    const deltaTokens = exchangeTokens(
      c.deltaCount,
      c.capacity,
      c.mNum,
      c.mDen,
    );
    const aInput = {
      items: buildItems(c.baseCount, c.baseTokens),
      totalContext: c.capacity,
      multiplier: c.multiplier,
    };
    const bInput = {
      items: buildItems(c.baseCount + c.deltaCount, c.baseTokens + deltaTokens),
      totalContext: c.capacity,
      multiplier: c.multiplier,
    };
    assertEqualCostPair(
      aInput,
      bInput,
      {
        expectedDisplay: c.display,
        expectedLevel: c.level,
        capacity: c.capacity,
        multiplierNum: c.mNum,
        multiplierDen: c.mDen,
      },
      c.name,
    );
  }
});
