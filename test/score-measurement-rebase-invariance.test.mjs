import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

/**
 * Independent integer-ratio oracle using BigInt arithmetic.
 *
 * Computes:
 *   percent = (tokens * 100) / capacity
 *   score   = (count + (multNum / multDen) * percent) / 2
 *           = (count * multDen * capacity + 100 * multNum * tokens) / (2 * multDen * capacity)
 *   tenths  = floor((20 * num + den) / (2 * den))   // half-up to 1 decimal
 */
function integerRatioOracle({
  count,
  tokens,
  capacity,
  multNum = 5n,
  multDen = 1n,
}) {
  const c = BigInt(count);
  const t = BigInt(tokens);
  const cap = BigInt(capacity);
  const percentUsed = Number((t * 100n * 1_000_000_000_000n) / cap) / 1e12;
  const num = c * multDen * cap + 100n * multNum * t;
  const den = 2n * multDen * cap;
  const rawScore = Number((num * 1_000_000_000_000n) / den) / 1e12;
  const tenths = (20n * num + den) / (2n * den);
  const frac = tenths % 10n;
  const display = frac === 0n ? `${tenths / 10n}` : `${tenths / 10n}.${frac}`;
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
    percentUsed,
    rawScore,
    display,
    level,
  };
}

function assertMatchesOracle(actual, oracle, label) {
  assert.equal(actual.itemCount, oracle.itemCount, `${label}: itemCount`);
  assert.equal(actual.tokensUsed, oracle.tokensUsed, `${label}: tokensUsed`);
  assert.equal(
    actual.contextCapacity,
    oracle.contextCapacity,
    `${label}: contextCapacity`,
  );
  assert.ok(
    Math.abs(actual.percentUsed - oracle.percentUsed) <= 1e-11,
    `${label}: percentUsed expected ${oracle.percentUsed}, got ${actual.percentUsed}`,
  );
  assert.ok(
    Math.abs(actual.rawScore - oracle.rawScore) <= 1e-11,
    `${label}: rawScore expected ${oracle.rawScore}, got ${actual.rawScore}`,
  );
  assert.equal(actual.display, oracle.display, `${label}: display`);
  assert.equal(actual.level, oracle.level, `${label}: level`);
}

function makeTools(count, tokensEach) {
  return Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
    resident: false,
  }));
}

function sumTokens(items, count) {
  let total = 0;
  for (let i = 0; i < count; i += 1) {
    total += items[i].tokens;
  }
  return total;
}

const FIVE_EXAMPLES = [
  {
    name: "20 tools of 900 tokens in 1M window",
    items: () => makeTools(20, 900),
    initialContext: { totalContext: 1_000_000 },
    baseCapacity: 1_000_000,
    expectedRaw: 14.5,
    expectedDisplay: "14.5",
    expectedLevel: "good",
  },
  {
    name: "20 tools of 300 tokens in 200K window",
    items: () => makeTools(20, 300),
    initialContext: { totalContext: 200_000 },
    baseCapacity: 200_000,
    expectedRaw: 17.5,
    expectedDisplay: "17.5",
    expectedLevel: "good",
  },
  {
    name: "20 tools of 900 tokens in 200K window",
    items: () => makeTools(20, 900),
    initialContext: { totalContext: 200_000 },
    baseCapacity: 200_000,
    expectedRaw: 32.5,
    expectedDisplay: "32.5",
    expectedLevel: "warning",
  },
  {
    name: "20 tools of 300 tokens with 32K free later",
    items: () => makeTools(20, 300),
    initialContext: { freeContext: 32_000 },
    baseCapacity: 32_000,
    expectedRaw: 56.875,
    expectedDisplay: "56.9",
    expectedLevel: "slow-down",
  },
  {
    name: "20 tools of 900 tokens with 60K free later",
    items: () => makeTools(20, 900),
    initialContext: { freeContext: 60_000 },
    baseCapacity: 60_000,
    expectedRaw: 85,
    expectedDisplay: "85",
    expectedLevel: "strong-warning",
  },
];

// Uneven absorption checkpoints summing across all 20 items: +0, +3, +4, +6, +7.
const UNEVEN_CHECKPOINTS = [0, 3, 7, 13, 20];

test("partial measurement absorption in uneven groups preserves all five decisions.md examples", async (t) => {
  for (const example of FIVE_EXAMPLES) {
    await t.test(example.name, () => {
      const baseItems = example.items();
      const totalTokens = sumTokens(baseItems, baseItems.length);
      const oracle = integerRatioOracle({
        count: baseItems.length,
        tokens: totalTokens,
        capacity: example.baseCapacity,
      });

      assert.equal(oracle.rawScore, example.expectedRaw);
      assert.equal(oracle.display, example.expectedDisplay);
      assert.equal(oracle.level, example.expectedLevel);

      const baseline = calculateLoadScore({
        items: baseItems,
        ...example.initialContext,
      });
      assertMatchesOracle(baseline, oracle, `${example.name} baseline`);

      for (const measuredCount of UNEVEN_CHECKPOINTS) {
        const items = baseItems.map((item, idx) =>
          idx < measuredCount ? { ...item, resident: true } : { ...item },
        );
        const occupied = sumTokens(items, measuredCount);
        const freeContext = example.baseCapacity - occupied;
        const rebased = calculateLoadScore({ items, freeContext });
        assertMatchesOracle(
          rebased,
          oracle,
          `${example.name} measured=${measuredCount}`,
        );
      }
    });
  }
});

test("changing one skill size between measurements keeps original capacity via freeContext", () => {
  const baseCapacity = 100_000;
  const originalSkillTokens = 400;
  const grownSkillTokens = 2_400;
  const shrunkSkillTokens = 100;

  const baseTools = [
    { kind: "tool", tokens: 900, loaded: true },
    { kind: "tool", tokens: 900, loaded: true },
    { kind: "tool", tokens: 900, loaded: true },
    { kind: "tool", tokens: 600, loaded: true },
    { kind: "tool", tokens: 600, loaded: true },
    { kind: "tool", tokens: 500, loaded: true },
    { kind: "tool", tokens: 500, loaded: true },
    { kind: "tool", tokens: 300, loaded: true },
  ];
  const toolSum = baseTools.reduce((acc, item) => acc + item.tokens, 0);

  // Step 1: 3 tools absorbed, skill still proposed at original size.
  const step1Items = [
    ...baseTools.map((item, idx) => ({ ...item, resident: idx < 3 })),
    { kind: "skill", tokens: originalSkillTokens, loaded: true },
  ];
  const step1Occupied = sumTokens(baseTools, 3);
  const step1 = calculateLoadScore({
    items: step1Items,
    freeContext: baseCapacity - step1Occupied,
  });
  assertMatchesOracle(
    step1,
    integerRatioOracle({
      count: 9,
      tokens: toolSum + originalSkillTokens,
      capacity: baseCapacity,
    }),
    "step 1 before skill change",
  );

  // Step 2: skill absorbed at originalSkillTokens, then its current size grows.
  const step2Items = [
    ...baseTools.map((item, idx) => ({ ...item, resident: idx < 5 })),
    {
      kind: "skill",
      tokens: grownSkillTokens,
      loaded: true,
      resident: true,
      residentTokens: originalSkillTokens,
    },
  ];
  const step2Occupied = sumTokens(baseTools, 5) + originalSkillTokens;
  const step2 = calculateLoadScore({
    items: step2Items,
    freeContext: baseCapacity - step2Occupied,
  });
  assertMatchesOracle(
    step2,
    integerRatioOracle({
      count: 9,
      tokens: toolSum + grownSkillTokens,
      capacity: baseCapacity,
    }),
    "step 2 skill grown after measurement",
  );

  // Step 3: same measurement snapshot, skill shrinks below residentTokens.
  const step3Items = [
    ...baseTools.map((item, idx) => ({ ...item, resident: idx < 5 })),
    {
      kind: "skill",
      tokens: shrunkSkillTokens,
      loaded: true,
      resident: true,
      residentTokens: originalSkillTokens,
    },
  ];
  const step3 = calculateLoadScore({
    items: step3Items,
    freeContext: baseCapacity - step2Occupied,
  });
  assertMatchesOracle(
    step3,
    integerRatioOracle({
      count: 9,
      tokens: toolSum + shrunkSkillTokens,
      capacity: baseCapacity,
    }),
    "step 3 skill shrunk after measurement",
  );

  // Step 4: second measurement absorbs the grown skill size and remaining tools.
  const step4Items = [
    ...baseTools.map((item) => ({ ...item, resident: true })),
    {
      kind: "skill",
      tokens: grownSkillTokens,
      loaded: true,
      resident: true,
      residentTokens: grownSkillTokens,
    },
  ];
  const step4Occupied = toolSum + grownSkillTokens;
  const step4 = calculateLoadScore({
    items: step4Items,
    freeContext: baseCapacity - step4Occupied,
  });
  assertMatchesOracle(
    step4,
    integerRatioOracle({
      count: 9,
      tokens: toolSum + grownSkillTokens,
      capacity: baseCapacity,
    }),
    "step 4 second measurement absorbs grown skill",
  );
  assert.deepEqual(step4, step2);
});

test("boundary ties near 25, 50 and 75 stay exact across partial measurement moves", async (t) => {
  // With capacity = 100_000, count = 20, multiplier = 5:
  //   score = (20 + 5 * tokens / 100_000 * 100) / 2 = 10 + tokens / 400
  // So tokens = (targetScoreHundredths - 1000) * 4 produces exact integer tokens.
  const capacity = 100_000;
  const count = 20;
  const cases = [
    {
      label: "below 25 tie (24.94)",
      tokens: 5_976,
      display: "24.9",
      level: "good",
    },
    {
      label: "half-up tie to 25 (24.95)",
      tokens: 5_980,
      display: "25",
      level: "warning",
    },
    {
      label: "exact 25 (25.00)",
      tokens: 6_000,
      display: "25",
      level: "warning",
    },
    {
      label: "below 50 tie (49.94)",
      tokens: 15_976,
      display: "49.9",
      level: "warning",
    },
    {
      label: "half-up tie to 50 (49.95)",
      tokens: 15_980,
      display: "50",
      level: "slow-down",
    },
    {
      label: "exact 50 (50.00)",
      tokens: 16_000,
      display: "50",
      level: "slow-down",
    },
    {
      label: "below 75 tie (74.94)",
      tokens: 25_976,
      display: "74.9",
      level: "slow-down",
    },
    {
      label: "half-up tie to 75 (74.95)",
      tokens: 25_980,
      display: "75",
      level: "strong-warning",
    },
    {
      label: "exact 75 (75.00)",
      tokens: 26_000,
      display: "75",
      level: "strong-warning",
    },
  ];

  for (const c of cases) {
    await t.test(c.label, () => {
      const base = Math.floor(c.tokens / count);
      const rem = c.tokens % count;
      const baseItems = Array.from({ length: count }, (_, idx) => ({
        kind: "tool",
        tokens: idx < rem ? base + 1 : base,
        loaded: true,
        resident: false,
      }));
      const oracle = integerRatioOracle({ count, tokens: c.tokens, capacity });
      assert.equal(oracle.display, c.display);
      assert.equal(oracle.level, c.level);

      for (const measuredCount of [0, 2, 7, 14, 20]) {
        const items = baseItems.map((item, idx) =>
          idx < measuredCount ? { ...item, resident: true } : { ...item },
        );
        const occupied = sumTokens(items, measuredCount);
        const result = calculateLoadScore({
          items,
          freeContext: capacity - occupied,
        });
        assertMatchesOracle(
          result,
          oracle,
          `${c.label} measured=${measuredCount}`,
        );
      }
    });
  }
});

test("retained text counts and absent tool definitions stay excluded across measurements", () => {
  const baseCapacity = 40_000;
  const loadedSkillTokens = 300;
  const retainedSkillTokens = 500;
  const loadedToolTokens = 900;
  const absentToolTokens = 1_500;

  const expectedOracle = integerRatioOracle({
    count: 3,
    tokens: loadedSkillTokens + retainedSkillTokens + loadedToolTokens,
    capacity: baseCapacity,
  });

  // Before either resident move: retained skill still in context, absent tool excluded.
  const initial = calculateLoadScore({
    items: [
      {
        kind: "skill",
        tokens: retainedSkillTokens,
        loaded: false,
        inContext: true,
      },
      { kind: "tool", tokens: loadedToolTokens, loaded: true },
      { kind: "skill", tokens: loadedSkillTokens, loaded: true },
      {
        kind: "tool",
        tokens: absentToolTokens,
        loaded: true,
        definitionInContext: false,
      },
    ],
    totalContext: baseCapacity,
  });
  assertMatchesOracle(initial, expectedOracle, "initial mixed state");

  // Partial measurement absorbs the retained skill and marks the absent tool resident.
  // Only the retained skill occupies measured context; the absent tool does not.
  const partial = calculateLoadScore({
    items: [
      {
        kind: "skill",
        tokens: retainedSkillTokens,
        loaded: false,
        inContext: true,
        resident: true,
      },
      { kind: "tool", tokens: loadedToolTokens, loaded: true },
      { kind: "skill", tokens: loadedSkillTokens, loaded: true },
      {
        kind: "tool",
        tokens: absentToolTokens,
        loaded: true,
        resident: true,
        definitionInContext: false,
      },
    ],
    freeContext: baseCapacity - retainedSkillTokens,
  });
  assertMatchesOracle(
    partial,
    expectedOracle,
    "partial with retained and absent tool",
  );

  // Second measurement absorbs the loaded tool as well, leaving the skill proposed.
  const second = calculateLoadScore({
    items: [
      {
        kind: "skill",
        tokens: retainedSkillTokens,
        loaded: false,
        inContext: true,
        resident: true,
      },
      { kind: "tool", tokens: loadedToolTokens, loaded: true, resident: true },
      { kind: "skill", tokens: loadedSkillTokens, loaded: true },
      {
        kind: "tool",
        tokens: absentToolTokens,
        loaded: true,
        resident: true,
        definitionInContext: false,
      },
    ],
    freeContext: baseCapacity - retainedSkillTokens - loadedToolTokens,
  });
  assertMatchesOracle(
    second,
    expectedOracle,
    "second measurement still excludes absent tool",
  );
});

test("unknown capacity stays unscored while tracking count and tokens across moves", () => {
  const baseItems = [
    { kind: "skill", tokens: 200, loaded: false, inContext: true },
    { kind: "tool", tokens: 800, loaded: true },
    { kind: "tool", tokens: 1_200, loaded: true, definitionInContext: false },
    { kind: "skill", tokens: 400, loaded: true },
  ];

  for (const measuredCount of [0, 1, 3, 4]) {
    const items = baseItems.map((item, idx) =>
      idx < measuredCount ? { ...item, resident: true } : { ...item },
    );
    const result = calculateLoadScore({ items });
    assert.equal(result.itemCount, 3, `measured=${measuredCount}: itemCount`);
    assert.equal(
      result.tokensUsed,
      1_400,
      `measured=${measuredCount}: tokensUsed`,
    );
    assert.equal(
      result.contextCapacity,
      null,
      `measured=${measuredCount}: contextCapacity`,
    );
    assert.equal(
      result.percentUsed,
      null,
      `measured=${measuredCount}: percentUsed`,
    );
    assert.equal(result.rawScore, null, `measured=${measuredCount}: rawScore`);
    assert.equal(
      result.display,
      "unknown",
      `measured=${measuredCount}: display`,
    );
    assert.equal(result.level, null, `measured=${measuredCount}: level`);
  }

  const zeroCapacity = calculateLoadScore({
    items: [{ kind: "tool", tokens: 500, loaded: true }],
    freeContext: 0,
  });
  assert.equal(zeroCapacity.contextCapacity, 0);
  assert.equal(zeroCapacity.percentUsed, null);
  assert.equal(zeroCapacity.rawScore, null);
  assert.equal(zeroCapacity.display, "unknown");
  assert.equal(zeroCapacity.level, null);
});

test("custom multiplier matches independent integer ratio across uneven absorption and skill resize", () => {
  const baseCapacity = 50_000;
  const multiplier = 2.5;
  const multNum = 25n;
  const multDen = 10n;
  const originalSkillTokens = 500;
  const resizedSkillTokens = 1_500;

  const baseTools = [
    { kind: "tool", tokens: 900, loaded: true },
    { kind: "tool", tokens: 600, loaded: true },
    { kind: "tool", tokens: 300, loaded: true },
    { kind: "tool", tokens: 700, loaded: true },
    { kind: "tool", tokens: 500, loaded: true },
  ];
  const toolSum = baseTools.reduce((acc, item) => acc + item.tokens, 0);

  const beforeResizeOracle = integerRatioOracle({
    count: 6,
    tokens: toolSum + originalSkillTokens,
    capacity: baseCapacity,
    multNum,
    multDen,
  });
  const afterResizeOracle = integerRatioOracle({
    count: 6,
    tokens: toolSum + resizedSkillTokens,
    capacity: baseCapacity,
    multNum,
    multDen,
  });

  // Uneven absorption before resize.
  for (const measuredTools of [0, 1, 4]) {
    const items = [
      ...baseTools.map((item, idx) => ({
        ...item,
        resident: idx < measuredTools,
      })),
      { kind: "skill", tokens: originalSkillTokens, loaded: true },
    ];
    const occupied = sumTokens(baseTools, measuredTools);
    const result = calculateLoadScore({
      items,
      freeContext: baseCapacity - occupied,
      multiplier,
    });
    assertMatchesOracle(
      result,
      beforeResizeOracle,
      `custom multiplier before resize measuredTools=${measuredTools}`,
    );
  }

  // Skill absorbed at originalSkillTokens, then resized; tools partially absorbed.
  const resizedResult = calculateLoadScore({
    items: [
      ...baseTools.map((item, idx) => ({ ...item, resident: idx < 3 })),
      {
        kind: "skill",
        tokens: resizedSkillTokens,
        loaded: true,
        resident: true,
        residentTokens: originalSkillTokens,
      },
    ],
    freeContext: baseCapacity - sumTokens(baseTools, 3) - originalSkillTokens,
    multiplier,
  });
  assertMatchesOracle(
    resizedResult,
    afterResizeOracle,
    "custom multiplier after skill resize",
  );
});
