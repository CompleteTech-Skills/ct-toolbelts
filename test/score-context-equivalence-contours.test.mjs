import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

/**
 * Independently compute expected score fields using exact BigInt rational
 * arithmetic for integer item counts, token totals, capacity, and multiplier
 * m = multiplierNum / multiplierDen.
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
  // score = (count + (mNum / mDen) * (tokens / capacity) * 100) / 2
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
    weightedNum: 2n * num,
    weightedDen: den,
    rawNum: num,
    rawDen: den,
    rawScore: Number(num) / Number(den),
    tenths,
    display,
    level,
  };
}

/**
 * Exact integer token delta corresponding to exchanging `deltaCount` counted
 * items for context percentage at the given capacity and multiplier.
 */
function tokensForItemExchange(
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
    `exchange must yield an exact integer: ${numerator} / ${denominator}`,
  );
  return Number(numerator / denominator);
}

function buildMixedItems(count, totalTokens) {
  assert.ok(count > 0, "count must be positive");
  assert.ok(
    Number.isInteger(totalTokens) && totalTokens >= 0,
    "totalTokens must be a non-negative integer",
  );
  const base = Math.floor(totalTokens / count);
  const remainder = totalTokens % count;
  return Array.from({ length: count }, (_, index) => ({
    kind: index % 3 === 0 ? "skill" : "tool",
    tokens: base + (index < remainder ? 1 : 0),
    loaded: true,
  }));
}

function assertClose(actual, expected, label) {
  assert.ok(
    Math.abs(actual - expected) <= 1e-12,
    `${label}: expected ${expected}, received ${actual}`,
  );
}

/**
 * Verify every point on a contour produces the same weighted sum, display,
 * and level while every pair of points has distinct item count, token total,
 * and percentage used.
 */
function assertEquivalentContour(
  points,
  {
    capacity,
    expectedDisplay,
    expectedLevel,
    multiplierNum = 5n,
    multiplierDen = 1n,
  },
  label,
) {
  assert.ok(points.length >= 2, `${label}: contour needs at least 2 points`);
  const results = points.map((pt) => ({
    pt,
    actual: calculateLoadScore(pt.input),
  }));

  const expectations = results.map(({ pt, actual }) => {
    assert.equal(
      actual.itemCount,
      pt.expectedCount,
      `${label} [${pt.name}]: itemCount`,
    );
    assert.equal(
      actual.tokensUsed,
      pt.expectedTokens,
      `${label} [${pt.name}]: tokensUsed`,
    );
    assert.equal(
      actual.contextCapacity,
      capacity,
      `${label} [${pt.name}]: contextCapacity`,
    );
    const want = exactExpected({
      count: pt.expectedCount,
      tokens: pt.expectedTokens,
      capacity,
      multiplierNum,
      multiplierDen,
    });
    assert.equal(
      actual.display,
      want.display,
      `${label} [${pt.name}]: display vs exact`,
    );
    assert.equal(
      actual.level,
      want.level,
      `${label} [${pt.name}]: level vs exact`,
    );
    assert.equal(
      want.display,
      expectedDisplay,
      `${label} [${pt.name}]: anchored display`,
    );
    assert.equal(
      want.level,
      expectedLevel,
      `${label} [${pt.name}]: anchored level`,
    );
    assertClose(
      actual.rawScore,
      want.rawScore,
      `${label} [${pt.name}]: rawScore`,
    );
    return want;
  });

  // Pairwise: equal weighted sum, display, and level; distinct count, tokens, and %.
  const baseWant = expectations[0];
  for (let i = 1; i < results.length; i += 1) {
    const a = results[0].actual;
    const b = results[i].actual;
    const want = expectations[i];
    assert.equal(
      baseWant.weightedNum * want.weightedDen,
      want.weightedNum * baseWant.weightedDen,
      `${label}: weighted sum equal for point ${i}`,
    );
    assert.equal(
      a.display,
      b.display,
      `${label}: display equal for point ${i}`,
    );
    assert.equal(a.level, b.level, `${label}: level equal for point ${i}`);
  }

  const distinctCounts = new Set(results.map((r) => r.actual.itemCount));
  const distinctTokens = new Set(results.map((r) => r.actual.tokensUsed));
  const distinctPercents = new Set(results.map((r) => r.actual.percentUsed));
  assert.equal(
    distinctCounts.size,
    results.length,
    `${label}: item counts must all differ`,
  );
  assert.equal(
    distinctTokens.size,
    results.length,
    `${label}: token totals must all differ`,
  );
  assert.equal(
    distinctPercents.size,
    results.length,
    `${label}: percentages must all differ`,
  );

  return results;
}

test("all five decisions.md examples anchor equivalent mixed-load contours", async (t) => {
  const examples = [
    {
      name: "20 tools of 900 tokens at 1M start",
      baseCount: 20,
      baseTokens: 18_000,
      context: { totalContext: 1_000_000 },
      capacity: 1_000_000,
      deltas: [-2, -1, 0, 1, 2, 5],
      raw: 14.5,
      display: "14.5",
      level: "good",
    },
    {
      name: "20 tools of 300 tokens at 200K start",
      baseCount: 20,
      baseTokens: 6_000,
      context: { totalContext: 200_000 },
      capacity: 200_000,
      deltas: [-2, -1, 0, 1, 2, 5],
      raw: 17.5,
      display: "17.5",
      level: "good",
    },
    {
      name: "20 tools of 900 tokens at 200K start",
      baseCount: 20,
      baseTokens: 18_000,
      context: { totalContext: 200_000 },
      capacity: 200_000,
      deltas: [-3, -1, 0, 1, 3, 10],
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
      deltas: [-2, -1, 0, 1, 2, 5],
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
      deltas: [-3, -1, 0, 1, 3, 10],
      raw: 85,
      display: "85",
      level: "strong-warning",
    },
  ];

  for (const ex of examples) {
    await t.test(ex.name, () => {
      const anchor = calculateLoadScore({
        items: Array.from({ length: ex.baseCount }, () => ({
          kind: "tool",
          tokens: ex.baseTokens / ex.baseCount,
          loaded: true,
        })),
        ...ex.context,
      });
      assert.equal(anchor.rawScore, ex.raw);
      assert.equal(anchor.display, ex.display);
      assert.equal(anchor.level, ex.level);

      const points = ex.deltas.map((deltaCount) => {
        const deltaTokens = tokensForItemExchange(deltaCount, ex.capacity);
        const count = ex.baseCount + deltaCount;
        const tokens = ex.baseTokens + deltaTokens;
        return {
          name: `delta=${deltaCount}`,
          expectedCount: count,
          expectedTokens: tokens,
          input: {
            items: buildMixedItems(count, tokens),
            ...ex.context,
          },
        };
      });

      assertEquivalentContour(
        points,
        {
          capacity: ex.capacity,
          expectedDisplay: ex.display,
          expectedLevel: ex.level,
        },
        ex.name,
      );
    });
  }
});

test("contours hold across half-up boundaries at 25, 50, and 75 and one token on either side", async (t) => {
  // With capacity = 300_000 and multiplier = 5:
  //   1 counted item exchanges for exactly 600 tokens (0.2% of capacity).
  //   score = (600 * count + tokens) / 1200.
  const capacity = 300_000;
  const residentMeasured = 1_200;
  const boundaries = [
    {
      name: "boundary 25 (24.95 tie)",
      targetHundredths: 2495,
      counts: [18, 19, 20, 21, 22],
      below: { display: "24.9", level: "good" },
      tie: { display: "25", level: "warning" },
      above: { display: "25", level: "warning" },
    },
    {
      name: "boundary 50 (49.95 tie)",
      targetHundredths: 4995,
      counts: [19, 20, 21, 24, 25],
      below: { display: "49.9", level: "warning" },
      tie: { display: "50", level: "slow-down" },
      above: { display: "50", level: "slow-down" },
    },
    {
      name: "boundary 75 (74.95 tie)",
      targetHundredths: 7495,
      counts: [19, 20, 21, 25, 30],
      below: { display: "74.9", level: "slow-down" },
      tie: { display: "75", level: "strong-warning" },
      above: { display: "75", level: "strong-warning" },
    },
  ];

  const windowModes = [
    {
      label: "start window (totalContext)",
      makeInput: (items) => ({ items, totalContext: capacity }),
      withMeasuredResident: false,
    },
    {
      label: "free space plus measured resident",
      makeInput: (items) => ({
        items,
        freeContext: capacity - residentMeasured,
      }),
      withMeasuredResident: true,
    },
  ];

  for (const b of boundaries) {
    const invariant = b.targetHundredths * 12;

    for (const mode of windowModes) {
      await t.test(`${b.name} - ${mode.label}`, () => {
        const makeItems = (count, totalTokens) => {
          const items = buildMixedItems(count, totalTokens);
          if (mode.withMeasuredResident) {
            items[0] = {
              ...items[0],
              resident: true,
              residentTokens: residentMeasured,
            };
          }
          // Add an unseen code-mode definition that must not affect score or capacity.
          items.push({
            kind: "tool",
            tokens: 4_500,
            loaded: true,
            definitionInContext: false,
          });
          return items;
        };

        const offsets = [
          { tag: "below (-1 token)", delta: -1, expect: b.below },
          { tag: "exact tie", delta: 0, expect: b.tie },
          { tag: "above (+1 token)", delta: 1, expect: b.above },
        ];

        for (const offset of offsets) {
          const points = b.counts.map((count) => {
            const tokens = invariant - 600 * count + offset.delta;
            return {
              name: `count=${count}`,
              expectedCount: count,
              expectedTokens: tokens,
              input: mode.makeInput(makeItems(count, tokens)),
            };
          });

          assertEquivalentContour(
            points,
            {
              capacity,
              expectedDisplay: offset.expect.display,
              expectedLevel: offset.expect.level,
            },
            `${b.name} (${mode.label}) ${offset.tag}`,
          );
        }
      });
    }
  }
});

test("contours with free space, measured residents, retained text, and unseen definitions", () => {
  // Capacity = freeContext (58_200) + measured residentTokens (1_800) = 60_000.
  // At capacity 60_000 and multiplier 5, 1 counted item = 120 tokens (0.2%).
  const freeContext = 58_200;
  const capacity = 60_000;

  // Point 1 (20 items, 18_000 tokens): anchored to the 5th decisions.md example (85).
  //   - 1 listed resident skill measured at 1_100 tokens, now 1_300 tokens in context
  //   - 1 retained unloaded tool in context with 700 tokens
  //   - 18 loaded mixed items totaling 16_000 tokens
  //   - 1 absent resident tool measured at 700 tokens with definitionInContext: false (capacity only)
  //   - 2 unseen code-mode tools (loaded and unloaded+inContext) ignored completely
  const point1 = {
    name: "listed residents + retained tool + unseen defs",
    expectedCount: 20,
    expectedTokens: 18_000,
    input: {
      freeContext,
      items: [
        {
          kind: "skill",
          tokens: 1_300,
          loaded: false,
          resident: true,
          inContext: true,
          residentTokens: 1_100,
        },
        {
          kind: "tool",
          tokens: 700,
          loaded: false,
          inContext: true,
        },
        ...buildMixedItems(18, 16_000),
        {
          kind: "tool",
          tokens: 2_000,
          loaded: true,
          resident: true,
          residentTokens: 700,
          definitionInContext: false,
        },
        {
          kind: "tool",
          tokens: 5_000,
          loaded: true,
          definitionInContext: false,
        },
        {
          kind: "tool",
          tokens: 3_500,
          loaded: false,
          inContext: true,
          definitionInContext: false,
        },
      ],
    },
  };

  // Point 2 (+1 counted item, -120 tokens => 21 items, 17_880 tokens):
  //   Uses unlisted residentCount/residentTokens for the 1_100-token resident,
  //   keeps the 700-token absent resident explicitly listed for capacity only.
  const point2 = {
    name: "unlisted resident + retained skill +1/-120",
    expectedCount: 21,
    expectedTokens: 17_880,
    input: {
      freeContext,
      residentCount: 1,
      residentTokens: 1_100,
      items: [
        {
          kind: "skill",
          tokens: 880,
          loaded: false,
          inContext: true,
        },
        ...buildMixedItems(19, 15_900),
        {
          kind: "tool",
          tokens: 1_900,
          loaded: true,
          resident: true,
          residentTokens: 700,
          definitionInContext: false,
        },
        {
          kind: "tool",
          tokens: 4_200,
          loaded: true,
          definitionInContext: false,
        },
      ],
    },
  };

  // Point 3 (+5 counted items, -600 tokens => 25 items, 17_400 tokens):
  //   Mixes retained unloaded skill and tool alongside loaded items and an
  //   absent resident tool with pre-measured tokens.
  const point3 = {
    name: "multiple retained items +5/-600",
    expectedCount: 25,
    expectedTokens: 17_400,
    input: {
      freeContext,
      residentCount: 1,
      residentTokens: 1_100,
      items: [
        {
          kind: "skill",
          tokens: 600,
          loaded: false,
          inContext: true,
        },
        {
          kind: "tool",
          tokens: 500,
          loaded: false,
          inContext: true,
        },
        ...buildMixedItems(22, 15_200),
        {
          kind: "tool",
          tokens: 2_400,
          loaded: true,
          resident: true,
          residentTokens: 700,
          definitionInContext: false,
        },
        {
          kind: "tool",
          tokens: 6_000,
          loaded: true,
          definitionInContext: false,
        },
      ],
    },
  };

  assertEquivalentContour(
    [point1, point2, point3],
    {
      capacity,
      expectedDisplay: "85",
      expectedLevel: "strong-warning",
    },
    "mixed free space + measured residents + retained text + unseen defs",
  );
});
