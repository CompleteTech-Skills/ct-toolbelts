import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateLoadScore,
  calculateResidentTokenTotal,
  exactLoadScoreRaw,
} from "../packages/core/src/load-score.ts";

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
  }
  return value;
}

/**
 * Independent ledger built with BigInt arithmetic so expectations do not
 * depend on load-score.ts helpers.
 */
function expectedLedger({
  freeContext,
  measuredResidentTokens,
  presentItemCount,
  usedTokens,
  multiplier = 5,
}) {
  const capacity = BigInt(freeContext) + BigInt(measuredResidentTokens);
  const count = BigInt(presentItemCount);
  const tokens = BigInt(usedTokens);
  const mult = BigInt(multiplier);

  if (capacity === 0n) {
    return {
      itemCount: presentItemCount,
      tokensUsed: usedTokens,
      contextCapacity: 0,
      percentUsed: null,
      rawScore: null,
      display: "unknown",
      level: null,
      rawNumerator: null,
      rawDenominator: null,
    };
  }

  // rawScore = (count + multiplier * (tokens / capacity) * 100) / 2
  const rawNumerator = count * capacity + 100n * mult * tokens;
  const rawDenominator = 2n * capacity;

  // Half-up rounding to tenths.
  const tenths = (20n * rawNumerator + rawDenominator) / (2n * rawDenominator);
  const whole = tenths / 10n;
  const fractional = tenths % 10n;
  const display = fractional === 0n ? `${whole}` : `${whole}.${fractional}`;
  const level =
    tenths >= 750n
      ? "strong-warning"
      : tenths >= 500n
        ? "slow-down"
        : tenths >= 250n
          ? "warning"
          : "good";

  return {
    itemCount: presentItemCount,
    tokensUsed: usedTokens,
    contextCapacity: Number(capacity),
    percentUsed: (usedTokens / Number(capacity)) * 100,
    rawScore: Number(rawNumerator) / Number(rawDenominator),
    display,
    level,
    rawNumerator,
    rawDenominator,
  };
}

function assertMatchesLedger(actual, input, expected, label) {
  assert.equal(actual.itemCount, expected.itemCount, `${label}: itemCount`);
  assert.equal(actual.tokensUsed, expected.tokensUsed, `${label}: tokensUsed`);
  assert.equal(
    actual.contextCapacity,
    expected.contextCapacity,
    `${label}: contextCapacity`,
  );
  assert.equal(actual.display, expected.display, `${label}: display`);
  assert.equal(actual.level, expected.level, `${label}: level`);

  if (expected.percentUsed === null) {
    assert.equal(actual.percentUsed, null, `${label}: percentUsed`);
    assert.equal(actual.rawScore, null, `${label}: rawScore`);
    assert.equal(exactLoadScoreRaw(input), null, `${label}: exactLoadScoreRaw`);
    return;
  }

  assert.equal(
    actual.percentUsed,
    expected.percentUsed,
    `${label}: percentUsed`,
  );
  assert.equal(actual.rawScore, expected.rawScore, `${label}: rawScore`);

  const exact = exactLoadScoreRaw(input);
  assert.ok(exact !== null, `${label}: exactLoadScoreRaw is non-null`);
  assert.equal(
    exact.numerator * expected.rawDenominator,
    expected.rawNumerator * exact.denominator,
    `${label}: exact rational score matches ledger`,
  );
}

function allSubsets(items) {
  const subsets = [];
  const total = 1 << items.length;
  for (let mask = 0; mask < total; mask += 1) {
    const listed = [];
    const omitted = [];
    for (let index = 0; index < items.length; index += 1) {
      if ((mask & (1 << index)) !== 0) {
        listed.push(items[index]);
      } else {
        omitted.push(items[index]);
      }
    }
    subsets.push({ listed, omitted });
  }
  return subsets;
}

function sumTokens(items) {
  return items.reduce((total, item) => total + item.tokens, 0);
}

test("unchanged zero-token and nonempty residents repartition equivalently across two measurements", () => {
  const unchangedFirst = [
    deepFreeze({
      kind: "tool",
      tokens: 0,
      loaded: true,
      definitionInContext: true,
      resident: true,
      residentTokens: 0,
    }),
    deepFreeze({
      kind: "skill",
      tokens: 0,
      loaded: true,
      resident: true,
      residentTokens: 0,
    }),
    deepFreeze({
      kind: "tool",
      tokens: 300,
      loaded: true,
      definitionInContext: true,
      resident: true,
      residentTokens: 300,
    }),
    deepFreeze({
      kind: "skill",
      tokens: 500,
      loaded: true,
      resident: true,
      residentTokens: 500,
    }),
  ];

  // Keep the growing skill and released item explicit with measurement-time sizes.
  const explicitFirst = [
    deepFreeze({
      kind: "skill",
      tokens: 600,
      loaded: true,
      resident: true,
      residentTokens: 200,
    }),
    deepFreeze({
      kind: "tool",
      tokens: 400,
      loaded: false,
      inContext: false,
      resident: true,
      residentTokens: 400,
    }),
  ];

  const freshTool = deepFreeze({
    kind: "tool",
    tokens: 100,
    loaded: true,
    definitionInContext: true,
  });

  const firstFreeContext = 6_600;
  // Measured residents: 0 + 0 + 300 + 500 + 200 + 400 = 1_400 => capacity = 8_000.
  // Present items: 4 unchanged + growing skill + fresh tool = 6 items.
  // Used tokens: 0 + 0 + 300 + 500 + 600 + 100 = 1_500.
  const firstLedger = expectedLedger({
    freeContext: firstFreeContext,
    measuredResidentTokens: 1_400,
    presentItemCount: 6,
    usedTokens: 1_500,
  });
  assert.equal(firstLedger.display, "49.9");
  assert.equal(firstLedger.level, "warning");

  let sawPositiveCountZeroTokens = false;
  for (const { listed, omitted } of allSubsets(unchangedFirst)) {
    const omittedTokens = sumTokens(omitted);
    if (omitted.length > 0 && omittedTokens === 0) {
      sawPositiveCountZeroTokens = true;
    }

    const input = deepFreeze({
      items: [...listed, ...explicitFirst, freshTool],
      freeContext: firstFreeContext,
      residentCount: omitted.length,
      residentTokens: omittedTokens,
    });
    const label = `first measurement, listed=${listed.length}, omittedCount=${omitted.length}, omittedTokens=${omittedTokens}`;
    const result = calculateLoadScore(input);

    assert.equal(
      calculateResidentTokenTotal(input),
      1_400,
      `${label}: resident token total`,
    );
    assertMatchesLedger(result, input, firstLedger, label);
  }
  assert.equal(
    sawPositiveCountZeroTokens,
    true,
    "covered a partition with residentCount > 0 and residentTokens === 0",
  );

  // Second measurement: the released item is gone, the growing skill is now
  // measured at 600, and the fresh tool is now resident at 100.
  const unchangedSecond = [
    ...unchangedFirst,
    deepFreeze({
      kind: "tool",
      tokens: 100,
      loaded: true,
      definitionInContext: true,
      resident: true,
      residentTokens: 100,
    }),
  ];
  const explicitSecond = [
    deepFreeze({
      kind: "skill",
      tokens: 600,
      loaded: true,
      resident: true,
      residentTokens: 600,
    }),
  ];

  const secondFreeContext = 8_500;
  // Measured residents: 0 + 0 + 300 + 500 + 100 + 600 = 1_500 => capacity = 10_000.
  // Present items: 5 unchanged + growing skill = 6 items.
  // Used tokens: 0 + 0 + 300 + 500 + 100 + 600 = 1_500.
  const secondLedger = expectedLedger({
    freeContext: secondFreeContext,
    measuredResidentTokens: 1_500,
    presentItemCount: 6,
    usedTokens: 1_500,
  });
  assert.equal(secondLedger.display, "40.5");
  assert.equal(secondLedger.level, "warning");

  let sawSecondPositiveCountZeroTokens = false;
  for (const { listed, omitted } of allSubsets(unchangedSecond)) {
    const omittedTokens = sumTokens(omitted);
    if (omitted.length > 0 && omittedTokens === 0) {
      sawSecondPositiveCountZeroTokens = true;
    }

    const input = deepFreeze({
      items: [...listed, ...explicitSecond],
      freeContext: secondFreeContext,
      residentCount: omitted.length,
      residentTokens: omittedTokens,
    });
    const label = `second measurement, listed=${listed.length}, omittedCount=${omitted.length}, omittedTokens=${omittedTokens}`;
    const result = calculateLoadScore(input);

    assert.equal(
      calculateResidentTokenTotal(input),
      1_500,
      `${label}: resident token total`,
    );
    assertMatchesLedger(result, input, secondLedger, label);
  }
  assert.equal(
    sawSecondPositiveCountZeroTokens,
    true,
    "second measurement covered residentCount > 0 with residentTokens === 0",
  );
});

test("zero-token visible tool contrasts with undisclosed code-mode definitions", () => {
  const baseline = deepFreeze([
    {
      kind: "tool",
      tokens: 400,
      loaded: true,
      definitionInContext: true,
      resident: true,
      residentTokens: 400,
    },
    {
      kind: "skill",
      tokens: 0,
      loaded: true,
      resident: true,
      residentTokens: 0,
    },
  ]);
  const freeContext = 1_600;

  const visibleZero = deepFreeze({
    items: [
      ...baseline,
      {
        kind: "tool",
        tokens: 0,
        loaded: true,
        definitionInContext: true,
      },
    ],
    freeContext,
  });
  const undisclosedZero = deepFreeze({
    items: [
      ...baseline,
      {
        kind: "tool",
        tokens: 0,
        loaded: true,
        definitionInContext: false,
      },
    ],
    freeContext,
  });
  const undisclosedNonempty = deepFreeze({
    items: [
      ...baseline,
      {
        kind: "tool",
        tokens: 900,
        loaded: true,
        definitionInContext: false,
      },
    ],
    freeContext,
  });

  // capacity = 1_600 + 400 = 2_000, used = 400 => 20%
  // visible zero: 3 items => (3 + 5 * 20) / 2 = 51.5 ("slow-down")
  // undisclosed: 2 items => (2 + 5 * 20) / 2 = 51 ("slow-down")
  assertMatchesLedger(
    calculateLoadScore(visibleZero),
    visibleZero,
    expectedLedger({
      freeContext,
      measuredResidentTokens: 400,
      presentItemCount: 3,
      usedTokens: 400,
    }),
    "visible zero-token tool",
  );
  assertMatchesLedger(
    calculateLoadScore(undisclosedZero),
    undisclosedZero,
    expectedLedger({
      freeContext,
      measuredResidentTokens: 400,
      presentItemCount: 2,
      usedTokens: 400,
    }),
    "undisclosed zero-token code-mode tool",
  );
  assertMatchesLedger(
    calculateLoadScore(undisclosedNonempty),
    undisclosedNonempty,
    expectedLedger({
      freeContext,
      measuredResidentTokens: 400,
      presentItemCount: 2,
      usedTokens: 400,
    }),
    "undisclosed nonempty code-mode tool",
  );

  // Resident variants: undisclosed code-mode tool stays excluded from count and
  // used tokens, while still restoring any measurement-time residentTokens.
  const residentVisibleZero = deepFreeze({
    items: [
      ...baseline,
      {
        kind: "tool",
        tokens: 0,
        loaded: true,
        definitionInContext: true,
        resident: true,
        residentTokens: 0,
      },
    ],
    freeContext,
  });
  const residentUndisclosedZero = deepFreeze({
    items: [
      ...baseline,
      {
        kind: "tool",
        tokens: 0,
        loaded: true,
        definitionInContext: false,
        resident: true,
        residentTokens: 0,
      },
    ],
    freeContext,
  });
  const residentUndisclosedWithSnapshot = deepFreeze({
    items: [
      ...baseline,
      {
        kind: "tool",
        tokens: 0,
        loaded: true,
        definitionInContext: false,
        resident: true,
        residentTokens: 400,
      },
    ],
    freeContext: 1_200,
  });

  assertMatchesLedger(
    calculateLoadScore(residentVisibleZero),
    residentVisibleZero,
    expectedLedger({
      freeContext,
      measuredResidentTokens: 400,
      presentItemCount: 3,
      usedTokens: 400,
    }),
    "resident visible zero-token tool",
  );
  assertMatchesLedger(
    calculateLoadScore(residentUndisclosedZero),
    residentUndisclosedZero,
    expectedLedger({
      freeContext,
      measuredResidentTokens: 400,
      presentItemCount: 2,
      usedTokens: 400,
    }),
    "resident undisclosed zero-token code-mode tool",
  );
  assertMatchesLedger(
    calculateLoadScore(residentUndisclosedWithSnapshot),
    residentUndisclosedWithSnapshot,
    expectedLedger({
      freeContext: 1_200,
      measuredResidentTokens: 800,
      presentItemCount: 2,
      usedTokens: 400,
    }),
    "resident undisclosed code-mode tool with measured snapshot",
  );
});

test("zero free space scores from measured residents and reports unknown when capacity is zero", () => {
  const unchangedZero = [
    deepFreeze({
      kind: "tool",
      tokens: 0,
      loaded: true,
      definitionInContext: true,
      resident: true,
      residentTokens: 0,
    }),
    deepFreeze({
      kind: "skill",
      tokens: 0,
      loaded: true,
      resident: true,
      residentTokens: 0,
    }),
  ];
  const unchangedNonempty = deepFreeze({
    kind: "tool",
    tokens: 500,
    loaded: true,
    definitionInContext: true,
    resident: true,
    residentTokens: 500,
  });
  const explicitChanged = deepFreeze([
    {
      kind: "skill",
      tokens: 300,
      loaded: true,
      resident: true,
      residentTokens: 100,
    },
    {
      kind: "tool",
      tokens: 400,
      loaded: false,
      inContext: false,
      resident: true,
      residentTokens: 400,
    },
  ]);

  // Measured residents: 0 + 0 + 500 + 100 + 400 = 1_000 => capacity = 1_000.
  // Present items: 2 zero-token + 1 nonempty + 1 growing skill = 4 items.
  // Used tokens: 0 + 0 + 500 + 300 = 800.
  const expected = expectedLedger({
    freeContext: 0,
    measuredResidentTokens: 1_000,
    presentItemCount: 4,
    usedTokens: 800,
  });

  // Partition 1: all unchanged explicit.
  const allExplicit = deepFreeze({
    items: [...unchangedZero, unchangedNonempty, ...explicitChanged],
    freeContext: 0,
    residentCount: 0,
    residentTokens: 0,
  });
  assertMatchesLedger(
    calculateLoadScore(allExplicit),
    allExplicit,
    expected,
    "zero free space, all explicit",
  );

  // Partition 2: zero-token unchanged aggregated (positive count, zero tokens).
  const zeroAggregated = deepFreeze({
    items: [unchangedNonempty, ...explicitChanged],
    freeContext: 0,
    residentCount: unchangedZero.length,
    residentTokens: 0,
  });
  assertMatchesLedger(
    calculateLoadScore(zeroAggregated),
    zeroAggregated,
    expected,
    "zero free space, zero-token aggregate partition",
  );

  // Only zero-token residents with zero free space yields unknown capacity/score
  // while retaining the visible item count.
  const onlyZeroCapacity = deepFreeze({
    items: unchangedZero,
    freeContext: 0,
  });
  assertMatchesLedger(
    calculateLoadScore(onlyZeroCapacity),
    onlyZeroCapacity,
    expectedLedger({
      freeContext: 0,
      measuredResidentTokens: 0,
      presentItemCount: 2,
      usedTokens: 0,
    }),
    "zero free space, only zero-token residents",
  );
});

test("control with no residents matches the independent ledger", () => {
  const items = deepFreeze([
    {
      kind: "tool",
      tokens: 0,
      loaded: true,
      definitionInContext: true,
    },
    {
      kind: "tool",
      tokens: 0,
      loaded: true,
      definitionInContext: false,
    },
    {
      kind: "skill",
      tokens: 0,
      loaded: true,
    },
    {
      kind: "tool",
      tokens: 600,
      loaded: true,
      definitionInContext: true,
    },
  ]);

  const withoutAggregateFields = deepFreeze({
    items,
    freeContext: 4_000,
  });
  const withZeroAggregateFields = deepFreeze({
    items,
    freeContext: 4_000,
    residentCount: 0,
    residentTokens: 0,
  });

  const expected = expectedLedger({
    freeContext: 4_000,
    measuredResidentTokens: 0,
    presentItemCount: 3,
    usedTokens: 600,
  });

  assert.equal(calculateResidentTokenTotal(withoutAggregateFields), 0);
  assert.equal(calculateResidentTokenTotal(withZeroAggregateFields), 0);
  assertMatchesLedger(
    calculateLoadScore(withoutAggregateFields),
    withoutAggregateFields,
    expected,
    "no residents without aggregate fields",
  );
  assertMatchesLedger(
    calculateLoadScore(withZeroAggregateFields),
    withZeroAggregateFields,
    expected,
    "no residents with zero aggregate fields",
  );

  // Empty control with positive and zero free space.
  const emptyPositive = deepFreeze({ items: [], freeContext: 10_000 });
  assertMatchesLedger(
    calculateLoadScore(emptyPositive),
    emptyPositive,
    expectedLedger({
      freeContext: 10_000,
      measuredResidentTokens: 0,
      presentItemCount: 0,
      usedTokens: 0,
    }),
    "empty control with positive free space",
  );

  const emptyZero = deepFreeze({ items: [], freeContext: 0 });
  assertMatchesLedger(
    calculateLoadScore(emptyZero),
    emptyZero,
    expectedLedger({
      freeContext: 0,
      measuredResidentTokens: 0,
      presentItemCount: 0,
      usedTokens: 0,
    }),
    "empty control with zero free space",
  );
});
