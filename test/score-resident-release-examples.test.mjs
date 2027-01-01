import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

function freezeItems(items) {
  return Object.freeze(items.map((item) => Object.freeze({ ...item })));
}

function loadedTools(count, tokensEach) {
  return Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));
}

function assertScoreFields(actual, expected, label) {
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

// Independently tabulated expected values for the five documented loads.
const WORKED_EXAMPLES = [
  {
    name: "example 1: 20 items, 18,000 tokens in 1,000,000 capacity",
    baseline: { items: loadedTools(20, 900), totalContext: 1_000_000 },
    midSession: {
      freeContext: 992_000,
      items: freezeItems([
        {
          kind: "tool",
          tokens: 4_000,
          loaded: false,
          inContext: false,
          resident: true,
          residentTokens: 4_000,
        },
        {
          kind: "skill",
          tokens: 2_000,
          loaded: false,
          inContext: false,
          resident: true,
          residentTokens: 2_000,
        },
        {
          kind: "tool",
          tokens: 1_500,
          loaded: true,
          resident: true,
          residentTokens: 1_000,
        },
        {
          kind: "skill",
          tokens: 1_200,
          loaded: false,
          inContext: true,
          resident: true,
          residentTokens: 1_000,
        },
        ...loadedTools(18, 850),
      ]),
    },
    expected: {
      itemCount: 20,
      tokensUsed: 18_000,
      contextCapacity: 1_000_000,
      percentUsed: (18_000 / 1_000_000) * 100,
      rawScore: 14.5,
      display: "14.5",
      level: "good",
    },
  },
  {
    name: "example 2: 20 items, 6,000 tokens in 200,000 capacity",
    baseline: { items: loadedTools(20, 300), totalContext: 200_000 },
    midSession: {
      freeContext: 197_700,
      items: freezeItems([
        {
          kind: "tool",
          tokens: 1_500,
          loaded: false,
          inContext: false,
          resident: true,
          residentTokens: 1_500,
        },
        {
          kind: "skill",
          tokens: 500,
          loaded: false,
          inContext: false,
          resident: true,
          residentTokens: 500,
        },
        {
          kind: "tool",
          tokens: 300,
          loaded: true,
          resident: true,
          residentTokens: 200,
        },
        {
          kind: "skill",
          tokens: 300,
          loaded: false,
          inContext: true,
          resident: true,
          residentTokens: 100,
        },
        ...loadedTools(18, 300),
      ]),
    },
    expected: {
      itemCount: 20,
      tokensUsed: 6_000,
      contextCapacity: 200_000,
      percentUsed: 3,
      rawScore: 17.5,
      display: "17.5",
      level: "good",
    },
  },
  {
    name: "example 3: 20 items, 18,000 tokens in 200,000 capacity",
    baseline: { items: loadedTools(20, 900), totalContext: 200_000 },
    midSession: {
      freeContext: 193_100,
      items: freezeItems([
        {
          kind: "tool",
          tokens: 4_000,
          loaded: false,
          inContext: false,
          resident: true,
          residentTokens: 4_000,
        },
        {
          kind: "skill",
          tokens: 2_000,
          loaded: false,
          inContext: false,
          resident: true,
          residentTokens: 2_000,
        },
        {
          kind: "tool",
          tokens: 900,
          loaded: true,
          resident: true,
          residentTokens: 500,
        },
        {
          kind: "skill",
          tokens: 900,
          loaded: false,
          inContext: true,
          resident: true,
          residentTokens: 400,
        },
        ...loadedTools(18, 900),
      ]),
    },
    expected: {
      itemCount: 20,
      tokensUsed: 18_000,
      contextCapacity: 200_000,
      percentUsed: 9,
      rawScore: 32.5,
      display: "32.5",
      level: "warning",
    },
  },
  {
    name: "example 4: 20 items, 6,000 tokens in 32,000 capacity (56.9)",
    baseline: { items: loadedTools(20, 300), freeContext: 32_000 },
    midSession: {
      freeContext: 29_700,
      items: freezeItems([
        {
          kind: "tool",
          tokens: 1_200,
          loaded: false,
          inContext: false,
          resident: true,
          residentTokens: 1_200,
        },
        {
          kind: "skill",
          tokens: 800,
          loaded: false,
          inContext: false,
          resident: true,
          residentTokens: 800,
        },
        {
          kind: "tool",
          tokens: 300,
          loaded: true,
          resident: true,
          residentTokens: 200,
        },
        {
          kind: "skill",
          tokens: 300,
          loaded: false,
          inContext: true,
          resident: true,
          residentTokens: 100,
        },
        ...loadedTools(18, 300),
      ]),
    },
    expected: {
      itemCount: 20,
      tokensUsed: 6_000,
      contextCapacity: 32_000,
      percentUsed: 18.75,
      rawScore: 56.875,
      display: "56.9",
      level: "slow-down",
    },
  },
  {
    name: "example 5: 20 items, 18,000 tokens in 60,000 capacity (85)",
    baseline: { items: loadedTools(20, 900), freeContext: 60_000 },
    midSession: {
      freeContext: 55_100,
      items: freezeItems([
        {
          kind: "tool",
          tokens: 3_000,
          loaded: false,
          inContext: false,
          resident: true,
          residentTokens: 3_000,
        },
        {
          kind: "skill",
          tokens: 1_000,
          loaded: false,
          inContext: false,
          resident: true,
          residentTokens: 1_000,
        },
        {
          kind: "tool",
          tokens: 900,
          loaded: true,
          resident: true,
          residentTokens: 500,
        },
        {
          kind: "skill",
          tokens: 900,
          loaded: false,
          inContext: true,
          resident: true,
          residentTokens: 400,
        },
        ...loadedTools(18, 900),
      ]),
    },
    expected: {
      itemCount: 20,
      tokensUsed: 18_000,
      contextCapacity: 60_000,
      percentUsed: 30,
      rawScore: 85,
      display: "85",
      level: "strong-warning",
    },
  },
];

test("recreates all five worked examples as mid-session measurements with released and expanded items", () => {
  for (const example of WORKED_EXAMPLES) {
    const baseline = calculateLoadScore(example.baseline);
    const midSession = calculateLoadScore(example.midSession);

    assertScoreFields(baseline, example.expected, `${example.name} baseline`);
    assertScoreFields(
      midSession,
      example.expected,
      `${example.name} mid-session`,
    );
    assert.deepEqual(midSession, baseline, example.name);
  }
});

test("pairs with different prior inventories yield identical scores for the same current items and capacity", () => {
  const pairs = [
    {
      name: "example 1 pair (14.5)",
      expected: WORKED_EXAMPLES[0].expected,
      inventoryA: {
        freeContext: 997_000,
        items: freezeItems([
          {
            kind: "tool",
            tokens: 1_500,
            loaded: false,
            inContext: false,
            resident: true,
            residentTokens: 1_500,
          },
          {
            kind: "tool",
            tokens: 1_500,
            loaded: true,
            resident: true,
            residentTokens: 900,
          },
          {
            kind: "skill",
            tokens: 1_200,
            loaded: false,
            inContext: true,
            resident: true,
            residentTokens: 600,
          },
          ...loadedTools(18, 850),
        ]),
      },
      inventoryB: {
        freeContext: 980_000,
        items: freezeItems([
          {
            kind: "tool",
            tokens: 9_000,
            loaded: false,
            inContext: false,
            resident: true,
            residentTokens: 9_000,
          },
          {
            kind: "skill",
            tokens: 6_000,
            loaded: false,
            inContext: false,
            resident: true,
            residentTokens: 6_000,
          },
          {
            kind: "tool",
            tokens: 3_000,
            loaded: false,
            inContext: false,
            resident: true,
            residentTokens: 3_000,
          },
          {
            kind: "tool",
            tokens: 1_500,
            loaded: true,
            resident: true,
            residentTokens: 1_200,
          },
          {
            kind: "skill",
            tokens: 1_200,
            loaded: false,
            inContext: true,
            resident: true,
            residentTokens: 800,
          },
          ...loadedTools(18, 850),
        ]),
      },
    },
    {
      name: "example 4 pair (56.9)",
      expected: WORKED_EXAMPLES[3].expected,
      inventoryA: {
        freeContext: 30_500,
        items: freezeItems([
          {
            kind: "tool",
            tokens: 1_200,
            loaded: false,
            inContext: false,
            resident: true,
            residentTokens: 1_200,
          },
          {
            kind: "tool",
            tokens: 300,
            loaded: true,
            resident: true,
            residentTokens: 200,
          },
          {
            kind: "skill",
            tokens: 300,
            loaded: false,
            inContext: true,
            resident: true,
            residentTokens: 100,
          },
          ...loadedTools(18, 300),
        ]),
      },
      inventoryB: {
        freeContext: 22_000,
        items: freezeItems([
          {
            kind: "tool",
            tokens: 5_000,
            loaded: false,
            inContext: false,
            resident: true,
            residentTokens: 5_000,
          },
          {
            kind: "skill",
            tokens: 3_000,
            loaded: false,
            inContext: false,
            resident: true,
            residentTokens: 3_000,
          },
          {
            kind: "tool",
            tokens: 1_450,
            loaded: false,
            inContext: false,
            resident: true,
            residentTokens: 1_450,
          },
          {
            kind: "tool",
            tokens: 300,
            loaded: true,
            resident: true,
            residentTokens: 300,
          },
          {
            kind: "skill",
            tokens: 300,
            loaded: false,
            inContext: true,
            resident: true,
            residentTokens: 250,
          },
          ...loadedTools(18, 300),
        ]),
      },
    },
    {
      name: "example 5 pair (85)",
      expected: WORKED_EXAMPLES[4].expected,
      inventoryA: {
        freeContext: 56_000,
        items: freezeItems([
          {
            kind: "skill",
            tokens: 2_800,
            loaded: false,
            inContext: false,
            resident: true,
            residentTokens: 2_800,
          },
          {
            kind: "tool",
            tokens: 900,
            loaded: true,
            resident: true,
            residentTokens: 700,
          },
          {
            kind: "skill",
            tokens: 900,
            loaded: false,
            inContext: true,
            resident: true,
            residentTokens: 500,
          },
          ...loadedTools(18, 900),
        ]),
      },
      inventoryB: {
        freeContext: 42_000,
        items: freezeItems([
          {
            kind: "tool",
            tokens: 10_000,
            loaded: false,
            inContext: false,
            resident: true,
            residentTokens: 10_000,
          },
          {
            kind: "skill",
            tokens: 4_000,
            loaded: false,
            inContext: false,
            resident: true,
            residentTokens: 4_000,
          },
          {
            kind: "tool",
            tokens: 2_600,
            loaded: false,
            inContext: false,
            resident: true,
            residentTokens: 2_600,
          },
          {
            kind: "tool",
            tokens: 900,
            loaded: true,
            resident: true,
            residentTokens: 800,
          },
          {
            kind: "skill",
            tokens: 900,
            loaded: false,
            inContext: true,
            resident: true,
            residentTokens: 600,
          },
          ...loadedTools(18, 900),
        ]),
      },
    },
  ];

  for (const pair of pairs) {
    const scoreA = calculateLoadScore(pair.inventoryA);
    const scoreB = calculateLoadScore(pair.inventoryB);

    assertScoreFields(scoreA, pair.expected, `${pair.name} A`);
    assertScoreFields(scoreB, pair.expected, `${pair.name} B`);
    assert.deepEqual(scoreA, scoreB, pair.name);
  }
});

test("varying only the measured size of a released item changes the denominator while reported free space stays fixed", () => {
  const fixedFree = 29_700;
  const currentItems = loadedTools(20, 300);

  const cases = [
    {
      name: "released 2,300 -> 32,000 capacity (56.9 slow-down)",
      releasedTokens: 2_300,
      staleCurrentTokens: 9_999,
      expected: {
        itemCount: 20,
        tokensUsed: 6_000,
        contextCapacity: 32_000,
        percentUsed: 18.75,
        rawScore: 56.875,
        display: "56.9",
        level: "slow-down",
      },
    },
    {
      name: "released 10,300 -> 40,000 capacity (47.5 warning)",
      releasedTokens: 10_300,
      staleCurrentTokens: 9_999,
      expected: {
        itemCount: 20,
        tokensUsed: 6_000,
        contextCapacity: 40_000,
        percentUsed: 15,
        rawScore: 47.5,
        display: "47.5",
        level: "warning",
      },
    },
    {
      name: "released 50,300 -> 80,000 capacity (28.8 warning)",
      releasedTokens: 50_300,
      staleCurrentTokens: 9_999,
      expected: {
        itemCount: 20,
        tokensUsed: 6_000,
        contextCapacity: 80_000,
        percentUsed: 7.5,
        rawScore: 28.75,
        display: "28.8",
        level: "warning",
      },
    },
    {
      name: "released 0 -> 29,700 capacity (stays strictly above 56.9)",
      releasedTokens: 0,
      staleCurrentTokens: 9_999,
      expected: {
        itemCount: 20,
        tokensUsed: 6_000,
        contextCapacity: 29_700,
        percentUsed: (6_000 / 29_700) * 100,
        rawScore: (20 + 5 * ((6_000 / 29_700) * 100)) / 2,
        display: "60.5",
        level: "slow-down",
      },
    },
  ];

  for (const c of cases) {
    const score = calculateLoadScore({
      freeContext: fixedFree,
      items: freezeItems([
        {
          kind: "tool",
          tokens: c.staleCurrentTokens,
          loaded: false,
          inContext: false,
          resident: true,
          residentTokens: c.releasedTokens,
        },
        ...currentItems,
      ]),
    });
    assertScoreFields(score, c.expected, c.name);
  }

  // Changing only the stale `tokens` field of a released item must not alter the score.
  const staleSmall = calculateLoadScore({
    freeContext: fixedFree,
    items: freezeItems([
      {
        kind: "tool",
        tokens: 1,
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: 2_300,
      },
      ...currentItems,
    ]),
  });
  const staleLarge = calculateLoadScore({
    freeContext: fixedFree,
    items: freezeItems([
      {
        kind: "tool",
        tokens: 99_999,
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: 2_300,
      },
      ...currentItems,
    ]),
  });
  assert.deepEqual(staleSmall, staleLarge);
  assertScoreFields(
    staleSmall,
    WORKED_EXAMPLES[3].expected,
    "stale released tokens ignored",
  );
});

test("applies half-up rounding at warning, slow-down, and strong-warning boundaries after resident release", () => {
  const boundaries = [
    {
      name: "just below 24.95 -> 24.9 good",
      freeContext: 47_000,
      releasedTokens: 2_500,
      expandedResident: 500,
      expandedNow: 689,
      expected: {
        itemCount: 20,
        tokensUsed: 2_989,
        contextCapacity: 50_000,
        percentUsed: (2_989 / 50_000) * 100,
        rawScore: 24.945,
        display: "24.9",
        level: "good",
      },
    },
    {
      name: "exact half-up tie 24.95 -> 25 warning",
      freeContext: 47_000,
      releasedTokens: 2_500,
      expandedResident: 500,
      expandedNow: 690,
      expected: {
        itemCount: 20,
        tokensUsed: 2_990,
        contextCapacity: 50_000,
        percentUsed: (2_990 / 50_000) * 100,
        rawScore: 24.95,
        display: "25",
        level: "warning",
      },
    },
    {
      name: "exact half-up tie 49.95 -> 50 slow-down",
      freeContext: 47_000,
      releasedTokens: 2_500,
      expandedResident: 500,
      expandedNow: 5_690,
      expected: {
        itemCount: 20,
        tokensUsed: 7_990,
        contextCapacity: 50_000,
        percentUsed: (7_990 / 50_000) * 100,
        rawScore: 49.95,
        display: "50",
        level: "slow-down",
      },
    },
    {
      name: "exact half-up tie 74.95 -> 75 strong-warning",
      freeContext: 47_000,
      releasedTokens: 2_500,
      expandedResident: 500,
      expandedNow: 10_690,
      expected: {
        itemCount: 20,
        tokensUsed: 12_990,
        contextCapacity: 50_000,
        percentUsed: (12_990 / 50_000) * 100,
        // Exact decimal value is 74.95 (so display rounds half-up to "75");
        // IEEE-754 evaluates the unrounded expression just below 74.95.
        rawScore: (20 + 5 * ((12_990 / 50_000) * 100)) / 2,
        display: "75",
        level: "strong-warning",
      },
    },
  ];

  for (const b of boundaries) {
    const score = calculateLoadScore({
      freeContext: b.freeContext,
      items: freezeItems([
        {
          kind: "tool",
          tokens: b.releasedTokens,
          loaded: false,
          inContext: false,
          resident: true,
          residentTokens: b.releasedTokens,
        },
        {
          kind: "skill",
          tokens: b.expandedNow,
          loaded: false,
          inContext: true,
          resident: true,
          residentTokens: b.expandedResident,
        },
        ...loadedTools(19, 100).map((item, i) =>
          i === 0 ? { ...item, tokens: 500 } : item,
        ),
      ]),
    });
    assertScoreFields(score, b.expected, b.name);
  }
});

test("returns unknown capacity cleanly when context is absent or zero after release", () => {
  const absent = calculateLoadScore({
    items: freezeItems([
      {
        kind: "tool",
        tokens: 1_200,
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: 1_200,
      },
      {
        kind: "skill",
        tokens: 300,
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 100,
      },
      ...loadedTools(19, 300),
    ]),
  });
  assertScoreFields(
    absent,
    {
      itemCount: 20,
      tokensUsed: 6_000,
      contextCapacity: null,
      percentUsed: null,
      rawScore: null,
      display: "unknown",
      level: null,
    },
    "missing capacity",
  );

  const zeroCapacity = calculateLoadScore({
    freeContext: 0,
    items: freezeItems([
      {
        kind: "tool",
        tokens: 500,
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: 0,
      },
      ...loadedTools(20, 300),
    ]),
  });
  assertScoreFields(
    zeroCapacity,
    {
      itemCount: 20,
      tokensUsed: 6_000,
      contextCapacity: 0,
      percentUsed: null,
      rawScore: null,
      display: "unknown",
      level: null,
    },
    "zero capacity",
  );

  // Positive released residentTokens recover a known capacity even when freeContext is 0.
  const recovered = calculateLoadScore({
    freeContext: 0,
    items: freezeItems([
      {
        kind: "tool",
        tokens: 32_000,
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: 32_000,
      },
      ...loadedTools(20, 300),
    ]),
  });
  assertScoreFields(
    recovered,
    WORKED_EXAMPLES[3].expected,
    "capacity recovered solely from released residentTokens",
  );
});
