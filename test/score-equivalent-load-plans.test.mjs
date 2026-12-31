import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

/**
 * Independent exact decimal-rational reference calculation using BigInt.
 * Does not reuse any helper from packages/core/src/load-score.ts.
 */
function toDecimalRational(value) {
  const [mantissa, expPart] = value.toString().toLowerCase().split("e");
  const [whole, frac = ""] = mantissa.split(".");
  const exp = Number(expPart ?? 0) - frac.length;
  const digits = BigInt(whole + frac);
  return exp >= 0
    ? { num: digits * 10n ** BigInt(exp), den: 1n }
    : { num: digits, den: 10n ** BigInt(-exp) };
}

function addRationals(a, b) {
  const den = a.den > b.den ? a.den : b.den;
  return { num: a.num * (den / a.den) + b.num * (den / b.den), den };
}

function rationalToNumber(r) {
  const whole = r.num / r.den;
  const rem = r.num % r.den;
  if (rem === 0n) return Number(whole);
  const scale = r.den.toString().length - 1;
  return Number(`${whole}.${rem.toString().padStart(scale, "0")}`);
}

function expectedScore({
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
  const tokensR = toDecimalRational(tokensUsed);
  const capR = toDecimalRational(contextCapacity);
  const multR = toDecimalRational(multiplier);

  const percentUsed = (tokensUsed / contextCapacity) * 100;
  const rawScore = (itemCount + multiplier * percentUsed) / 2;

  // score = (itemCount + multiplier * tokens / capacity * 100) / 2
  const den = 2n * multR.den * tokensR.den * capR.num;
  const num =
    BigInt(itemCount) * multR.den * tokensR.den * capR.num +
    100n * multR.num * tokensR.num * capR.den;

  // Half-up rounding to tenths: floor((10 * num / den) + 1/2)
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
    itemCount,
    tokensUsed,
    contextCapacity,
    percentUsed,
    rawScore,
    display,
    level,
  };
}

/**
 * Independently compute measured resident tokens and freeContext so that
 * freeContext + sum(measuredResidentTokens) === targetCapacity.
 */
function measureFreeContext(targetCapacity, residentItems, unlistedTokens = 0) {
  let measured = toDecimalRational(unlistedTokens);
  for (const item of residentItems) {
    if (!item.resident) continue;
    const isPresent =
      item.inContext !== false &&
      (item.loaded || item.resident || item.inContext) &&
      !(item.kind === "tool" && item.definitionInContext === false);
    if (isPresent || item.residentTokens !== undefined) {
      measured = addRationals(
        measured,
        toDecimalRational(item.residentTokens ?? item.tokens),
      );
    }
  }
  const target = toDecimalRational(targetCapacity);
  const den = target.den > measured.den ? target.den : measured.den;
  const diffNum =
    target.num * (den / target.den) - measured.num * (den / measured.den);
  assert.ok(
    diffNum >= 0n,
    "measured resident tokens must not exceed target capacity",
  );
  return {
    measuredTotal: rationalToNumber(measured),
    freeContext: rationalToNumber({ num: diffNum, den }),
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

function tools(count, tokens, extra = {}) {
  return Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
    ...extra,
  }));
}

function skills(count, tokens, extra = {}) {
  return Array.from({ length: count }, () => ({
    kind: "skill",
    tokens,
    loaded: true,
    ...extra,
  }));
}

const DOCUMENTED_EXAMPLES = [
  {
    name: "20x900 @ 1M start",
    count: 20,
    tokensEach: 900,
    capacity: 1_000_000,
    context: { totalContext: 1_000_000 },
    percentUsed: (18_000 / 1_000_000) * 100,
    rawScore: 14.5,
    display: "14.5",
    level: "good",
  },
  {
    name: "20x300 @ 200K start",
    count: 20,
    tokensEach: 300,
    capacity: 200_000,
    context: { totalContext: 200_000 },
    percentUsed: 3,
    rawScore: 17.5,
    display: "17.5",
    level: "good",
  },
  {
    name: "20x900 @ 200K start",
    count: 20,
    tokensEach: 900,
    capacity: 200_000,
    context: { totalContext: 200_000 },
    percentUsed: 9,
    rawScore: 32.5,
    display: "32.5",
    level: "warning",
  },
  {
    name: "20x300 @ 32K available (56.9)",
    count: 20,
    tokensEach: 300,
    capacity: 32_000,
    context: { freeContext: 32_000 },
    percentUsed: 18.75,
    rawScore: 56.875,
    display: "56.9",
    level: "slow-down",
  },
  {
    name: "20x900 @ 60K free later in session",
    count: 20,
    tokensEach: 900,
    capacity: 60_000,
    context: { totalContext: 200_000, freeContext: 60_000 },
    percentUsed: 30,
    rawScore: 85,
    display: "85",
    level: "strong-warning",
  },
];

/**
 * Builds equivalent final inventories for any uniform (count x tokensEach) load:
 * - cold all-tools
 * - equal-cost skill replacement
 * - deferred code-mode tools exposed in batches (with optional mid-plan check)
 * - partially resident with grown summaries and departed items
 */
function buildEquivalentFinalPlans(count, tokensEach, capacity, totalContext) {
  const skillCount = Math.floor(count / 4);
  const residentGrownCount = Math.floor(count / 4);
  const remainingCount = count - skillCount - residentGrownCount;
  const measuredSmaller = tokensEach / 2;

  const coldItems = tools(count, tokensEach);

  const skillReplacedItems = [
    ...skills(skillCount, tokensEach),
    ...tools(count - skillCount, tokensEach),
  ];

  // After exposing deferred batches, every tool has definitionInContext: true.
  const batchedFinalItems = [
    ...skills(skillCount, tokensEach),
    ...tools(residentGrownCount, tokensEach, { definitionInContext: true }),
    ...tools(remainingCount, tokensEach, { definitionInContext: true }),
  ];

  // Partially resident plan:
  // - Some active summaries grew since measurement (measuredSmaller -> tokensEach)
  // - Two measured items left context completely (loaded: false, inContext: false)
  // - Remaining items were loaded after measurement
  const departedItems = [
    {
      kind: "skill",
      tokens: tokensEach * 2,
      loaded: false,
      inContext: false,
      resident: true,
      residentTokens: tokensEach,
    },
    {
      kind: "tool",
      tokens: tokensEach,
      loaded: false,
      inContext: false,
      resident: true,
      residentTokens: tokensEach * 2,
    },
  ];
  const grownResidentItems = skills(residentGrownCount, tokensEach, {
    resident: true,
    residentTokens: measuredSmaller,
  });
  const residentItems = [...grownResidentItems, ...departedItems];
  const { measuredTotal, freeContext } = measureFreeContext(
    capacity,
    residentItems,
  );
  const partialResidentItems = [
    ...residentItems,
    ...tools(count - residentGrownCount, tokensEach, {
      definitionInContext: true,
    }),
  ];

  return {
    measuredTotal,
    freeContext,
    plans: {
      cold: {
        items: coldItems,
        totalContext: capacity,
      },
      skillReplaced: {
        items: skillReplacedItems,
        totalContext: capacity,
      },
      batchedFinal: {
        items: batchedFinalItems,
        totalContext: capacity,
      },
      partiallyResident: {
        items: partialResidentItems,
        ...(totalContext !== undefined ? { totalContext } : {}),
        freeContext,
      },
    },
  };
}

test("matches all five documented examples including 56.9 and the later 60K case", () => {
  for (const ex of DOCUMENTED_EXAMPLES) {
    const expected = expectedScore({
      itemCount: ex.count,
      tokensUsed: ex.count * ex.tokensEach,
      contextCapacity: ex.capacity,
    });
    assert.equal(expected.percentUsed, ex.percentUsed, `${ex.name}: oracle %`);
    assert.equal(expected.rawScore, ex.rawScore, `${ex.name}: oracle raw`);
    assert.equal(expected.display, ex.display, `${ex.name}: oracle display`);
    assert.equal(expected.level, ex.level, `${ex.name}: oracle level`);

    const actual = calculateLoadScore({
      items: tools(ex.count, ex.tokensEach),
      ...ex.context,
    });
    assertMatchesExpected(actual, expected, ex.name);
  }
});

test("reaches the same final score for all five documented examples via equivalent delivery plans", () => {
  for (const ex of DOCUMENTED_EXAMPLES) {
    const expected = expectedScore({
      itemCount: ex.count,
      tokensUsed: ex.count * ex.tokensEach,
      contextCapacity: ex.capacity,
    });
    const { measuredTotal, freeContext, plans } = buildEquivalentFinalPlans(
      ex.count,
      ex.tokensEach,
      ex.capacity,
      ex.context.totalContext,
    );

    assert.equal(
      measuredTotal + freeContext,
      ex.capacity,
      `${ex.name}: independent free-space accounting`,
    );

    const cold = calculateLoadScore(plans.cold);
    assertMatchesExpected(cold, expected, `${ex.name} cold`);

    for (const [planName, input] of Object.entries(plans)) {
      const actual = calculateLoadScore(input);
      assertMatchesExpected(actual, expected, `${ex.name} ${planName}`);
      assert.deepEqual(
        actual,
        cold,
        `${ex.name}: ${planName} must match cold calculation`,
      );
    }
  }
});

test("keeps cold and partially resident plans equal at every deferred-batch checkpoint", () => {
  const scenarios = [
    {
      name: "32K checkpoint progression ending at 56.9",
      unitTokens: 300,
      capacity: 32_000,
      ambientTotalContext: undefined,
    },
    {
      name: "60K checkpoint progression ending at 85",
      unitTokens: 900,
      capacity: 60_000,
      ambientTotalContext: 200_000,
    },
  ];

  for (const scenario of scenarios) {
    const { name, unitTokens, capacity, ambientTotalContext } = scenario;

    // 20 final items total:
    // - 4 expanded skills replacing equal-cost tools (resident at measurement; grew from half cost)
    // - 4 tools present from the start (2 resident at measured cost, 2 loaded later)
    // - 12 deferred code-mode tools exposed in 3 batches of 4
    // - plus 2 resident summaries measured before load that left context before checkpoint 0
    const departedResident = [
      {
        kind: "skill",
        tokens: unitTokens * 3,
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: unitTokens * 2,
      },
      {
        kind: "tool",
        tokens: unitTokens,
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: unitTokens,
      },
    ];
    const grownSkills = skills(4, unitTokens, {
      resident: true,
      residentTokens: unitTokens / 2,
    });
    const residentTools = tools(2, unitTokens, {
      resident: true,
      residentTokens: unitTokens,
    });

    const { measuredTotal, freeContext } = measureFreeContext(capacity, [
      ...departedResident,
      ...grownSkills,
      ...residentTools,
    ]);
    assert.equal(
      measuredTotal + freeContext,
      capacity,
      `${name}: freeContext + measuredResident === capacity`,
    );

    // Checkpoints: exposedBatchCount = 0, 1, 2, 3 (active count = 8, 12, 16, 20)
    const checkpoints = [
      { exposedBatches: 0, activeCount: 8 },
      { exposedBatches: 1, activeCount: 12 },
      { exposedBatches: 2, activeCount: 16 },
      { exposedBatches: 3, activeCount: 20 },
    ];

    for (const cp of checkpoints) {
      const exposedCount = cp.exposedBatches * 4;
      const deferredCount = 12 - exposedCount;
      const label = `${name} checkpoint ${cp.exposedBatches} (${cp.activeCount} active)`;

      const expected = expectedScore({
        itemCount: cp.activeCount,
        tokensUsed: cp.activeCount * unitTokens,
        contextCapacity: capacity,
      });

      // Plan 1: Cold baseline with only currently active items as ordinary tools
      const cold = calculateLoadScore({
        items: tools(cp.activeCount, unitTokens),
        totalContext: capacity,
      });

      // Plan 2: Equal-cost skill replacement + deferred code-mode tools still out of context
      const skillAndDeferred = calculateLoadScore({
        items: [
          ...skills(4, unitTokens),
          ...tools(4, unitTokens),
          ...tools(exposedCount, unitTokens, { definitionInContext: true }),
          ...tools(deferredCount, unitTokens, { definitionInContext: false }),
        ],
        totalContext: capacity,
      });

      // Plan 3: Partially resident plan with grown summaries, departed items,
      // and deferred definitions exposed in batches
      const partialResident = calculateLoadScore({
        items: [
          ...departedResident,
          ...grownSkills,
          ...residentTools,
          ...tools(2, unitTokens),
          ...tools(exposedCount, unitTokens, { definitionInContext: true }),
          ...tools(deferredCount, unitTokens, { definitionInContext: false }),
        ],
        ...(ambientTotalContext !== undefined
          ? { totalContext: ambientTotalContext }
          : {}),
        freeContext,
      });

      assertMatchesExpected(cold, expected, `${label} cold`);
      assertMatchesExpected(
        skillAndDeferred,
        expected,
        `${label} skill+deferred`,
      );
      assertMatchesExpected(
        partialResident,
        expected,
        `${label} partial-resident`,
      );
      assert.deepEqual(
        skillAndDeferred,
        cold,
        `${label}: skill+deferred == cold`,
      );
      assert.deepEqual(
        partialResident,
        cold,
        `${label}: partial-resident == cold`,
      );
    }
  }
});

test("agrees across equivalent plans on exact half-up rounding ties and level boundary", () => {
  // Tie 1: 20 items x 2502 = 50_040 tokens in 200_000 capacity
  // percentUsed = 25.02%, rawScore = (20 + 5 * 25.02) / 2 = 72.55 -> "72.6"
  const tieCase = {
    count: 20,
    tokensEach: 2502,
    capacity: 200_000,
    expectedRaw: (20 + 5 * ((50_040 / 200_000) * 100)) / 2,
    expectedDisplay: "72.6",
    expectedLevel: "slow-down",
  };
  const tieExpected = expectedScore({
    itemCount: tieCase.count,
    tokensUsed: tieCase.count * tieCase.tokensEach,
    contextCapacity: tieCase.capacity,
  });
  assert.equal(tieExpected.rawScore, tieCase.expectedRaw);
  // Exact decimal value is 72.55 even though IEEE-754 float is slightly below.
  assert.ok(tieExpected.rawScore < 72.55);
  assert.equal(tieExpected.display, tieCase.expectedDisplay);
  assert.equal(tieExpected.level, tieCase.expectedLevel);

  const tiePlans = buildEquivalentFinalPlans(
    tieCase.count,
    tieCase.tokensEach,
    tieCase.capacity,
  );
  const coldTie = calculateLoadScore(tiePlans.plans.cold);
  assertMatchesExpected(coldTie, tieExpected, "tie cold");
  for (const [planName, input] of Object.entries(tiePlans.plans)) {
    const actual = calculateLoadScore(input);
    assertMatchesExpected(actual, tieExpected, `tie ${planName}`);
    assert.deepEqual(actual, coldTie, `tie ${planName} == cold`);
  }

  // Tie 2 (exact boundary half-up): 1 item of 978 tokens in 10_000 capacity
  // percentUsed = 9.78%, rawScore = (1 + 5 * 9.78) / 2 = 24.95 -> "25" (warning)
  const boundaryExpected = expectedScore({
    itemCount: 1,
    tokensUsed: 978,
    contextCapacity: 10_000,
  });
  assert.equal(boundaryExpected.percentUsed, 9.78);
  assert.equal(boundaryExpected.rawScore, 24.95);
  assert.equal(boundaryExpected.display, "25");
  assert.equal(boundaryExpected.level, "warning");

  const boundaryResident = [
    {
      kind: "skill",
      tokens: 978,
      loaded: true,
      resident: true,
      residentTokens: 489,
    },
    {
      kind: "tool",
      tokens: 1_200,
      loaded: false,
      inContext: false,
      resident: true,
      residentTokens: 1_000,
    },
  ];
  const boundaryMeasure = measureFreeContext(10_000, boundaryResident);
  assert.equal(boundaryMeasure.measuredTotal, 1_489);
  assert.equal(boundaryMeasure.freeContext, 8_511);

  const boundaryCold = calculateLoadScore({
    items: tools(1, 978),
    totalContext: 10_000,
  });
  const boundarySkill = calculateLoadScore({
    items: [
      ...skills(1, 978),
      ...tools(1, 500, { definitionInContext: false }),
    ],
    totalContext: 10_000,
  });
  const boundaryPartial = calculateLoadScore({
    items: [
      ...boundaryResident,
      ...tools(1, 500, { definitionInContext: false }),
    ],
    freeContext: boundaryMeasure.freeContext,
  });

  assertMatchesExpected(boundaryCold, boundaryExpected, "boundary cold");
  assertMatchesExpected(boundarySkill, boundaryExpected, "boundary skill");
  assertMatchesExpected(
    boundaryPartial,
    boundaryExpected,
    "boundary partial-resident",
  );
  assert.deepEqual(boundarySkill, boundaryCold);
  assert.deepEqual(boundaryPartial, boundaryCold);
});

test("returns identical unknown results across equivalent plans when capacity is absent or zero", () => {
  const departed = [
    {
      kind: "tool",
      tokens: 900,
      loaded: false,
      inContext: false,
      resident: true,
      residentTokens: 0,
    },
  ];

  for (const mode of [
    { label: "omitted capacity", context: {}, expectedCap: null },
    {
      label: "zero capacity",
      context: { totalContext: 0 },
      expectedCap: 0,
    },
    {
      label: "zero free context with zero measured resident",
      context: { freeContext: 0 },
      expectedCap: 0,
    },
  ]) {
    const expected = expectedScore({
      itemCount: 4,
      tokensUsed: 1_200,
      contextCapacity: mode.expectedCap,
    });
    const cold = calculateLoadScore({
      items: tools(4, 300),
      ...mode.context,
    });
    const skillReplaced = calculateLoadScore({
      items: [...skills(2, 300), ...tools(2, 300)],
      ...mode.context,
    });
    const deferred = calculateLoadScore({
      items: [
        ...skills(1, 300),
        ...tools(3, 300, { definitionInContext: true }),
        ...tools(2, 900, { definitionInContext: false }),
      ],
      ...mode.context,
    });
    const partial = calculateLoadScore({
      items: [
        ...departed,
        ...skills(1, 300, { resident: true, residentTokens: 0 }),
        ...tools(3, 300, { definitionInContext: true }),
        ...tools(2, 900, { definitionInContext: false }),
      ],
      ...mode.context,
    });

    assertMatchesExpected(cold, expected, `${mode.label} cold`);
    assertMatchesExpected(
      skillReplaced,
      expected,
      `${mode.label} skillReplaced`,
    );
    assertMatchesExpected(deferred, expected, `${mode.label} deferred`);
    assertMatchesExpected(partial, expected, `${mode.label} partial`);
    assert.deepEqual(skillReplaced, cold);
    assert.deepEqual(deferred, cold);
    assert.deepEqual(partial, cold);
  }
});

test("accounts for freeContext with grown summaries, departed items, and unlisted residents without double counting", () => {
  // Target capacity = 32_000 (matching the 56.9 example when 20 x 300 are active)
  // Measured residents:
  // - 5 unlisted departed/retained items? Here we list them in unlisted residentCount/residentTokens
  //   to verify parity with inline listed resident entries.
  const listedResidents = [
    ...skills(4, 300, { resident: true, residentTokens: 150 }),
    ...tools(2, 300, { resident: true, residentTokens: 300 }),
    {
      kind: "skill",
      tokens: 1_200,
      loaded: false,
      inContext: false,
      resident: true,
      residentTokens: 800,
    },
  ];
  const { measuredTotal, freeContext } = measureFreeContext(
    32_000,
    listedResidents,
  );
  assert.equal(measuredTotal, 2_000);
  assert.equal(freeContext, 30_000);

  const inlineScore = calculateLoadScore({
    items: [
      ...listedResidents,
      ...tools(14, 300, { definitionInContext: true }),
    ],
    freeContext,
  });

  // Move the 2 unchanged resident tools (2 x 300 = 600) into unlisted residentCount/residentTokens.
  const mixedResidents = [
    ...skills(4, 300, { resident: true, residentTokens: 150 }),
    {
      kind: "skill",
      tokens: 1_200,
      loaded: false,
      inContext: false,
      resident: true,
      residentTokens: 800,
    },
  ];
  const mixedScore = calculateLoadScore({
    items: [
      ...mixedResidents,
      ...tools(14, 300, { definitionInContext: true }),
    ],
    freeContext,
    residentCount: 2,
    residentTokens: 600,
  });

  const coldScore = calculateLoadScore({
    items: tools(20, 300),
    totalContext: 32_000,
  });

  const expected = expectedScore({
    itemCount: 20,
    tokensUsed: 6_000,
    contextCapacity: 32_000,
  });
  assertMatchesExpected(inlineScore, expected, "inline residents");
  assertMatchesExpected(mixedScore, expected, "mixed unlisted residents");
  assert.deepEqual(inlineScore, coldScore);
  assert.deepEqual(mixedScore, coldScore);

  // Free space of 0 with a departed resident whose measured tokens > 0 still yields known capacity.
  const freedAfterMeasure = calculateLoadScore({
    items: [
      {
        kind: "skill",
        tokens: 1_000,
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: 600,
      },
      { kind: "tool", tokens: 300, loaded: true },
    ],
    freeContext: 0,
  });
  const freedExpected = expectedScore({
    itemCount: 1,
    tokensUsed: 300,
    contextCapacity: 600,
  });
  assertMatchesExpected(
    freedAfterMeasure,
    freedExpected,
    "departed resident frees positive capacity",
  );
});
