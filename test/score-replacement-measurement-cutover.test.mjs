import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

/**
 * Independent exact integer-tenths calculation using BigInt arithmetic.
 *
 * For integer inputs with default multiplier 5:
 *   rawScore = (itemCount + 5 * tokensUsed / capacity * 100) / 2
 *            = (itemCount * capacity + 500 * tokensUsed) / (2 * capacity)
 *   tenths   = floor(10 * rawScore + 0.5)
 *            = floor((20 * num + den) / (2 * den))
 */
function expectedIntegerTenths({
  itemCount,
  tokensUsed,
  contextCapacity,
  multiplier = 5,
}) {
  assert.ok(Number.isInteger(itemCount) && itemCount >= 0);
  assert.ok(Number.isInteger(tokensUsed) && tokensUsed >= 0);
  assert.ok(Number.isInteger(contextCapacity) && contextCapacity > 0);
  assert.ok(Number.isInteger(multiplier) && multiplier >= 0);

  const count = BigInt(itemCount);
  const tokens = BigInt(tokensUsed);
  const capacity = BigInt(contextCapacity);
  const factor = BigInt(multiplier);

  const num = count * capacity + 100n * factor * tokens;
  const den = 2n * capacity;
  const tenths = (20n * num + den) / (2n * den);

  const whole = tenths / 10n;
  const frac = tenths % 10n;
  const display = frac === 0n ? `${whole}` : `${whole}.${frac}`;

  let level = "good";
  if (tenths >= 750n) level = "strong-warning";
  else if (tenths >= 500n) level = "slow-down";
  else if (tenths >= 250n) level = "warning";

  return { itemCount, contextCapacity, tenths, display, level };
}

function assertMatchesExpected(actual, expected, label) {
  assert.equal(actual.itemCount, expected.itemCount, `${label}: itemCount`);
  assert.equal(
    actual.contextCapacity,
    expected.contextCapacity,
    `${label}: contextCapacity`,
  );
  assert.equal(actual.display, expected.display, `${label}: display`);
  assert.equal(actual.level, expected.level, `${label}: level`);
}

function makeTools(count, tokens) {
  return Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
  }));
}

/**
 * Build paired measurement histories for the same final context state:
 *   - skillA shrinks from a0 to a1 (resident, loaded)
 *   - skillB expands from b0 to b1 (resident, loaded)
 *   - retainedSkill stays unloaded and resident at r tokens
 *   - unseenTool is a code-mode tool whose definition is not in context
 *   - extraTool is a newly loaded non-resident tool (optional, 0 omits it)
 *
 * At every measurement cutover, freeContext is adjusted to reflect the exact
 * occupancy present in trueCapacity at that instant, and residentTokens
 * records each resident item's size at that same instant.
 */
function buildCutoverHistories({
  trueCapacity,
  a0,
  a1,
  b0,
  b1,
  retainedTokens,
  unseenToolTokens,
  extraToolTokens = 0,
}) {
  const unseenTool = {
    kind: "tool",
    tokens: unseenToolTokens,
    loaded: true,
    definitionInContext: false,
  };
  const retainedSkill = {
    kind: "skill",
    tokens: retainedTokens,
    loaded: false,
    resident: true,
  };
  const tail =
    extraToolTokens > 0
      ? [
          { kind: "tool", tokens: extraToolTokens, loaded: true },
          retainedSkill,
          unseenTool,
        ]
      : [retainedSkill, unseenTool];

  const freeBefore = trueCapacity - (a0 + b0 + retainedTokens);
  const freeShrinkFirst = trueCapacity - (a1 + b0 + retainedTokens);
  const freeExpandFirst = trueCapacity - (a0 + b1 + retainedTokens);
  const freeAfter = trueCapacity - (a1 + b1 + retainedTokens);

  return {
    freeBefore,
    freeShrinkFirst,
    freeExpandFirst,
    freeAfter,
    histories: [
      {
        name: "measured before both changes",
        input: {
          items: [
            {
              kind: "skill",
              tokens: a1,
              loaded: true,
              resident: true,
              residentTokens: a0,
            },
            {
              kind: "skill",
              tokens: b1,
              loaded: true,
              resident: true,
              residentTokens: b0,
            },
            ...tail,
          ],
          freeContext: freeBefore,
        },
      },
      {
        name: "measured between changes (after shrink, before expand)",
        input: {
          items: [
            {
              kind: "skill",
              tokens: a1,
              loaded: true,
              resident: true,
              residentTokens: a1,
            },
            {
              kind: "skill",
              tokens: b1,
              loaded: true,
              resident: true,
              residentTokens: b0,
            },
            ...tail,
          ],
          freeContext: freeShrinkFirst,
        },
      },
      {
        name: "measured between changes (after expand, before shrink)",
        input: {
          items: [
            {
              kind: "skill",
              tokens: a1,
              loaded: true,
              resident: true,
              residentTokens: a0,
            },
            {
              kind: "skill",
              tokens: b1,
              loaded: true,
              resident: true,
              residentTokens: b1,
            },
            ...tail,
          ],
          freeContext: freeExpandFirst,
        },
      },
      {
        name: "measured after both changes",
        input: {
          items: [
            { kind: "skill", tokens: a1, loaded: true, resident: true },
            { kind: "skill", tokens: b1, loaded: true, resident: true },
            ...tail,
          ],
          freeContext: freeAfter,
        },
      },
    ],
  };
}

test("five documented examples match independent integer-tenths calculation", () => {
  const examples = [
    {
      name: "20 tools of 900 tokens, 1M at start",
      items: makeTools(20, 900),
      context: { totalContext: 1_000_000 },
      itemCount: 20,
      tokensUsed: 18_000,
      contextCapacity: 1_000_000,
      display: "14.5",
      level: "good",
    },
    {
      name: "20 tools of 300 tokens, 200K at start",
      items: makeTools(20, 300),
      context: { totalContext: 200_000 },
      itemCount: 20,
      tokensUsed: 6_000,
      contextCapacity: 200_000,
      display: "17.5",
      level: "good",
    },
    {
      name: "20 tools of 900 tokens, 200K at start",
      items: makeTools(20, 900),
      context: { totalContext: 200_000 },
      itemCount: 20,
      tokensUsed: 18_000,
      contextCapacity: 200_000,
      display: "32.5",
      level: "warning",
    },
    {
      name: "20 tools of 300 tokens, 32K at start",
      items: makeTools(20, 300),
      context: { totalContext: 32_000 },
      itemCount: 20,
      tokensUsed: 6_000,
      contextCapacity: 32_000,
      display: "56.9",
      level: "slow-down",
    },
    {
      name: "20 tools of 900 tokens, 60K free later in session",
      items: makeTools(20, 900),
      context: { freeContext: 60_000 },
      itemCount: 20,
      tokensUsed: 18_000,
      contextCapacity: 60_000,
      display: "85",
      level: "strong-warning",
    },
  ];

  for (const ex of examples) {
    const expected = expectedIntegerTenths(ex);
    assert.equal(expected.display, ex.display, `${ex.name}: formula display`);
    assert.equal(expected.level, ex.level, `${ex.name}: formula level`);

    const actual = calculateLoadScore({ items: ex.items, ...ex.context });
    assertMatchesExpected(actual, expected, ex.name);
    assert.equal(actual.tokensUsed, ex.tokensUsed, `${ex.name}: tokensUsed`);
  }
});

test("equal-magnitude shrink and expand across the same freeContext reading keeps score invariant around 25, 50 and 75", () => {
  // With itemCount = 4 (skillA, skillB, retainedSkill, extraTool) and unseenTool excluded:
  // score = (4 + 500 * tokensUsed / 100_000) / 2 = 2 + tokensUsed / 400
  // Exact boundary ties (.95 rounds half-up to the next integer):
  //   9_179 -> 24.9475 -> "24.9" (good)
  //   9_180 -> 24.95   -> "25"   (warning)
  //   9_200 -> 25.0    -> "25"   (warning)
  //  19_179 -> 49.9475 -> "49.9" (warning)
  //  19_180 -> 49.95   -> "50"   (slow-down)
  //  19_200 -> 50.0    -> "50"   (slow-down)
  //  29_179 -> 74.9475 -> "74.9" (slow-down)
  //  29_180 -> 74.95   -> "75"   (strong-warning)
  //  29_200 -> 75.0    -> "75"   (strong-warning)
  const cases = [
    {
      tokensUsed: 9_179,
      display: "24.9",
      level: "good",
    },
    {
      tokensUsed: 9_180,
      display: "25",
      level: "warning",
    },
    {
      tokensUsed: 9_200,
      display: "25",
      level: "warning",
    },
    {
      tokensUsed: 19_179,
      display: "49.9",
      level: "warning",
    },
    {
      tokensUsed: 19_180,
      display: "50",
      level: "slow-down",
    },
    {
      tokensUsed: 19_200,
      display: "50",
      level: "slow-down",
    },
    {
      tokensUsed: 29_179,
      display: "74.9",
      level: "slow-down",
    },
    {
      tokensUsed: 29_180,
      display: "75",
      level: "strong-warning",
    },
    {
      tokensUsed: 29_200,
      display: "75",
      level: "strong-warning",
    },
  ];

  const trueCapacity = 100_000;
  const swapDelta = 2_000;
  const retainedTokens = 1_500;
  const unseenToolTokens = 7_500;
  const extraToolTokens = 1_000;

  for (const c of cases) {
    const a1 = 2_500;
    const b1 = c.tokensUsed - a1 - retainedTokens - extraToolTokens;
    const a0 = a1 + swapDelta;
    const b0 = b1 - swapDelta;
    assert.ok(b0 > 0, `b0 must stay positive for tokensUsed=${c.tokensUsed}`);

    const {
      freeBefore,
      freeAfter,
      freeShrinkFirst,
      freeExpandFirst,
      histories,
    } = buildCutoverHistories({
      trueCapacity,
      a0,
      a1,
      b0,
      b1,
      retainedTokens,
      unseenToolTokens,
      extraToolTokens,
    });

    // Equal-magnitude shrink and expand yield the exact same free space reading before and after.
    assert.equal(freeBefore, freeAfter);
    assert.equal(freeShrinkFirst, freeBefore + swapDelta);
    assert.equal(freeExpandFirst, freeBefore - swapDelta);

    const expected = expectedIntegerTenths({
      itemCount: 4,
      tokensUsed: c.tokensUsed,
      contextCapacity: trueCapacity,
    });
    assert.equal(expected.display, c.display);
    assert.equal(expected.level, c.level);

    const results = histories.map((h) => {
      const actual = calculateLoadScore(h.input);
      assertMatchesExpected(actual, expected, `${c.tokensUsed} / ${h.name}`);
      assert.equal(
        actual.tokensUsed,
        c.tokensUsed,
        `${c.tokensUsed} / ${h.name}: tokensUsed`,
      );
      return actual;
    });

    for (let i = 1; i < results.length; i++) {
      assert.deepEqual(
        results[i],
        results[0],
        `all cutovers must agree for tokensUsed=${c.tokensUsed}`,
      );
    }
  }
});

test("asymmetric shrink and expand across before, between and after cutovers preserves exact capacity", () => {
  // skillA shrinks by 1_500 (5_000 -> 3_500); skillB expands by 2_300 (1_200 -> 3_500).
  // Net occupancy growth is +800, so freeBefore = freeAfter + 800.
  const trueCapacity = 100_000;
  const a0 = 5_000;
  const a1 = 3_500;
  const b0 = 1_200;
  const b1 = 3_500;
  const retainedTokens = 1_180;
  const unseenToolTokens = 4_000;
  const extraToolTokens = 1_000;
  const tokensUsed = a1 + b1 + retainedTokens + extraToolTokens; // 9_180 -> 24.95 -> "25" (warning)

  const { freeBefore, freeShrinkFirst, freeExpandFirst, freeAfter, histories } =
    buildCutoverHistories({
      trueCapacity,
      a0,
      a1,
      b0,
      b1,
      retainedTokens,
      unseenToolTokens,
      extraToolTokens,
    });

  assert.equal(freeBefore, 92_620);
  assert.equal(freeShrinkFirst, 94_120);
  assert.equal(freeExpandFirst, 90_320);
  assert.equal(freeAfter, 91_820);

  const expected = expectedIntegerTenths({
    itemCount: 4,
    tokensUsed,
    contextCapacity: trueCapacity,
  });
  assert.equal(expected.display, "25");
  assert.equal(expected.level, "warning");

  for (const h of histories) {
    const actual = calculateLoadScore(h.input);
    assertMatchesExpected(actual, expected, h.name);
    assert.equal(actual.tokensUsed, tokensUsed, `${h.name}: tokensUsed`);
  }

  // Contrast: using the pre-change freeContext reading without residentTokens
  // misstates capacity by the net delta (+800) and drops the displayed score to 24.8 (good).
  const staleWithoutSnapshot = calculateLoadScore({
    items: [
      { kind: "skill", tokens: a1, loaded: true, resident: true },
      { kind: "skill", tokens: b1, loaded: true, resident: true },
      { kind: "tool", tokens: extraToolTokens, loaded: true },
      {
        kind: "skill",
        tokens: retainedTokens,
        loaded: false,
        resident: true,
      },
      {
        kind: "tool",
        tokens: unseenToolTokens,
        loaded: true,
        definitionInContext: false,
      },
    ],
    freeContext: freeBefore,
  });
  const staleExpected = expectedIntegerTenths({
    itemCount: 4,
    tokensUsed,
    contextCapacity: trueCapacity + 800,
  });
  assert.equal(staleExpected.display, "24.8");
  assert.equal(staleExpected.level, "good");
  assertMatchesExpected(
    staleWithoutSnapshot,
    staleExpected,
    "stale freeContext without residentTokens",
  );
});

test("retained unloaded skill stays counted and unseen tool stays excluded across all cutovers", () => {
  const trueCapacity = 50_000;
  const a0 = 3_000;
  const a1 = 1_800;
  const b0 = 2_000;
  const b1 = 3_200;
  const retainedTokens = 1_000;
  const unseenToolTokens = 25_000;

  const { freeBefore, freeAfter, histories } = buildCutoverHistories({
    trueCapacity,
    a0,
    a1,
    b0,
    b1,
    retainedTokens,
    unseenToolTokens,
  });

  // Equal swap keeps free space identical at both endpoints.
  assert.equal(freeBefore, freeAfter);

  // If the unseen tool were mistakenly counted, tokensUsed would jump from 6_000 to 31_000.
  const expected = expectedIntegerTenths({
    itemCount: 3, // skillA, skillB, retainedSkill only
    tokensUsed: 6_000,
    contextCapacity: trueCapacity,
  });
  assert.equal(expected.display, "31.5");
  assert.equal(expected.level, "warning");

  for (const h of histories) {
    const actual = calculateLoadScore(h.input);
    assertMatchesExpected(actual, expected, h.name);
    assert.equal(actual.tokensUsed, 6_000, `${h.name}: tokensUsed`);
  }
});

test("unrelated conversation growth genuinely reduces capacity and crosses a warning threshold", () => {
  const initialCapacity = 100_000;
  const unrelatedGrowth = 1_000;
  const reducedCapacity = initialCapacity - unrelatedGrowth;

  const a1 = 3_500;
  const b1 = 3_500;
  const retainedTokens = 1_179;
  const unseenToolTokens = 5_000;
  const extraToolTokens = 1_000;
  const totalTokensUsed = a1 + b1 + retainedTokens + extraToolTokens; // 9_179

  const baseline = buildCutoverHistories({
    trueCapacity: initialCapacity,
    a0: 5_500,
    a1,
    b0: 1_500,
    b1,
    retainedTokens,
    unseenToolTokens,
    extraToolTokens,
  });

  const beforeGrowthExpected = expectedIntegerTenths({
    itemCount: 4,
    tokensUsed: totalTokensUsed,
    contextCapacity: initialCapacity,
  });
  assert.equal(beforeGrowthExpected.display, "24.9");
  assert.equal(beforeGrowthExpected.level, "good");

  for (const h of baseline.histories) {
    assertMatchesExpected(
      calculateLoadScore(h.input),
      beforeGrowthExpected,
      `baseline / ${h.name}`,
    );
  }

  // Same skill shrink/expand swap, except unrelated conversation grew by 1_000 tokens
  // before the measurement, genuinely shrinking available capacity to 99_000.
  const afterGrowthFree = baseline.freeAfter - unrelatedGrowth;
  const afterGrowth = calculateLoadScore({
    items: [
      { kind: "skill", tokens: 3_500, loaded: true, resident: true },
      { kind: "skill", tokens: 3_500, loaded: true, resident: true },
      { kind: "tool", tokens: extraToolTokens, loaded: true },
      {
        kind: "skill",
        tokens: retainedTokens,
        loaded: false,
        resident: true,
      },
      {
        kind: "tool",
        tokens: unseenToolTokens,
        loaded: true,
        definitionInContext: false,
      },
    ],
    freeContext: afterGrowthFree,
  });

  const afterGrowthExpected = expectedIntegerTenths({
    itemCount: 4,
    tokensUsed: totalTokensUsed,
    contextCapacity: reducedCapacity,
  });
  assert.equal(afterGrowthExpected.display, "25.2");
  assert.equal(afterGrowthExpected.level, "warning");
  assertMatchesExpected(
    afterGrowth,
    afterGrowthExpected,
    "after unrelated conversation growth",
  );
  assert.equal(afterGrowth.tokensUsed, totalTokensUsed);
  assert.equal(afterGrowth.contextCapacity, reducedCapacity);
});
