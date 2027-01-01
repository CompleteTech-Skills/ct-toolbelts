import test from "node:test";
import assert from "node:assert/strict";
import {
  addDecimalNumbers,
  calculateLoadScore,
} from "../packages/core/src/load-score.ts";
import { explainLoadScore } from "../packages/core/src/score-component-breakdown.ts";
import { breakdownLoadScore } from "../packages/core/src/score-marginal-item-cost.ts";

const loadedTools = (count, tokens, extra = {}) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
    ...extra,
  }));

const assertClose = (actual, expected, label, tolerance = 1e-12) => {
  assert.ok(
    Number.isFinite(actual) &&
      Math.abs(actual - expected) <=
        Math.max(1, Math.abs(expected)) * tolerance,
    `${label}: expected ${actual} to be within tolerance of ${expected}`,
  );
};

const sumDecimal = (values) => values.reduce(addDecimalNumbers, 0);

function assertReconciled(input, expected = {}) {
  const score = calculateLoadScore(input);
  const explained = explainLoadScore(input);
  const breakdown = breakdownLoadScore(input);

  assert.deepEqual(explained.score, score);
  assert.deepEqual(breakdown.score, score);

  assert.equal(explained.tokensUsed, score.tokensUsed);
  assert.equal(explained.contextCapacity, score.contextCapacity);
  assert.equal(explained.percentUsed, score.percentUsed);
  assert.equal(explained.itemCountContribution, score.itemCount / 2);

  if ("itemCount" in expected) {
    assert.equal(score.itemCount, expected.itemCount);
  }
  if ("tokensUsed" in expected) {
    assert.equal(score.tokensUsed, expected.tokensUsed);
  }
  if ("contextCapacity" in expected) {
    assert.equal(score.contextCapacity, expected.contextCapacity);
  }
  if ("rawScore" in expected) {
    assert.equal(score.rawScore, expected.rawScore);
  }
  if ("display" in expected) {
    assert.equal(score.display, expected.display);
  }
  if ("level" in expected) {
    assert.equal(score.level, expected.level);
  }
  if ("positions" in expected) {
    assert.deepEqual(
      breakdown.rows.map((row) => row.position),
      expected.positions,
    );
  }

  for (const row of breakdown.rows) {
    assert.equal(row.contextCapacity, score.contextCapacity);
  }

  const rowTokenSum = sumDecimal(breakdown.rows.map((row) => row.tokens));
  assert.equal(rowTokenSum, score.tokensUsed);

  const rowCountSum = sumDecimal(
    breakdown.rows.map((row) => row.itemCountContribution),
  );
  assert.equal(rowCountSum, explained.itemCountContribution);
  assert.equal(rowCountSum, score.itemCount / 2);

  if (score.contextCapacity === null || score.contextCapacity === 0) {
    assert.equal(score.percentUsed, null);
    assert.equal(score.rawScore, null);
    assert.equal(score.display, "unknown");
    assert.equal(score.level, null);
    assert.equal(explained.contextContribution, null);
    for (const row of breakdown.rows) {
      assert.equal(row.contextContribution, null);
      assert.equal(row.totalContribution, null);
    }
  } else {
    assert.ok(explained.contextContribution !== null);
    assert.ok(score.rawScore !== null);

    const rowContextSum = breakdown.rows.reduce(
      (sum, row) => sum + row.contextContribution,
      0,
    );
    const rowTotalSum = breakdown.rows.reduce(
      (sum, row) => sum + row.totalContribution,
      0,
    );

    assertClose(
      rowContextSum,
      explained.contextContribution,
      "sum of row context contributions vs explainLoadScore",
    );
    assertClose(
      explained.itemCountContribution + explained.contextContribution,
      score.rawScore,
      "explainLoadScore terms vs calculateLoadScore rawScore",
    );
    assertClose(
      rowTotalSum,
      score.rawScore,
      "sum of row total contributions vs calculateLoadScore rawScore",
    );

    for (const row of breakdown.rows) {
      assert.ok(row.contextContribution !== null);
      assert.ok(row.totalContribution !== null);
      assertClose(
        row.totalContribution,
        row.itemCountContribution + row.contextContribution,
        `row ${row.position} total vs count + context`,
      );
    }
  }

  return { score, explained, breakdown };
}

function assertRepresentationsAgree(cases, sharedExpected = {}) {
  const results = cases.map(({ input, positions }) =>
    assertReconciled(input, { ...sharedExpected, positions }),
  );
  const reference = results[0];

  for (let i = 1; i < results.length; i += 1) {
    const current = results[i];
    assert.deepEqual(current.score, reference.score);
    assert.equal(
      current.explained.itemCountContribution,
      reference.explained.itemCountContribution,
    );
    assert.equal(current.explained.tokensUsed, reference.explained.tokensUsed);
    assert.equal(
      current.explained.contextCapacity,
      reference.explained.contextCapacity,
    );
    assert.equal(
      current.explained.percentUsed,
      reference.explained.percentUsed,
    );
    if (reference.explained.contextContribution === null) {
      assert.equal(current.explained.contextContribution, null);
    } else {
      assertClose(
        current.explained.contextContribution,
        reference.explained.contextContribution,
        `representation ${i} contextContribution vs reference`,
      );
    }
  }
}

test("all five documented examples reconcile and stay conserved across resident representations", async (t) => {
  const examples = [
    {
      name: "20x900 in 1M totalContext",
      tokensEach: 900,
      capacity: 1_000_000,
      mode: "total",
      rawScore: 14.5,
      display: "14.5",
      level: "good",
    },
    {
      name: "20x300 in 200K totalContext",
      tokensEach: 300,
      capacity: 200_000,
      mode: "total",
      rawScore: 17.5,
      display: "17.5",
      level: "good",
    },
    {
      name: "20x900 in 200K totalContext",
      tokensEach: 900,
      capacity: 200_000,
      mode: "total",
      rawScore: 32.5,
      display: "32.5",
      level: "warning",
    },
    {
      name: "20x300 in 32K freeContext",
      tokensEach: 300,
      capacity: 32_000,
      mode: "free",
      rawScore: 56.875,
      display: "56.9",
      level: "slow-down",
    },
    {
      name: "20x900 in 60K freeContext",
      tokensEach: 900,
      capacity: 60_000,
      mode: "free",
      rawScore: 85,
      display: "85",
      level: "strong-warning",
    },
  ];

  const splits = [0, 8, 15, 20];

  for (const example of examples) {
    await t.test(example.name, () => {
      const totalTokens = 20 * example.tokensEach;

      // Baseline documented input (no resident flags)
      const baselineContext =
        example.mode === "total"
          ? { totalContext: example.capacity }
          : { freeContext: example.capacity };
      assertReconciled(
        {
          items: loadedTools(20, example.tokensEach),
          ...baselineContext,
        },
        {
          itemCount: 20,
          tokensUsed: totalTokens,
          contextCapacity: example.capacity,
          rawScore: example.rawScore,
          display: example.display,
          level: example.level,
          positions: Array.from({ length: 20 }, (_, i) => i),
        },
      );

      // Redistribute the same 20 resident occupants between items[] and omitted totals.
      const cases = splits.map((omittedCount) => {
        const listedCount = 20 - omittedCount;
        const context =
          example.mode === "total"
            ? { totalContext: example.capacity }
            : { freeContext: example.capacity - totalTokens };
        const residentSummary =
          omittedCount > 0
            ? {
                residentCount: omittedCount,
                residentTokens: omittedCount * example.tokensEach,
              }
            : {};
        const positions = [
          ...Array.from({ length: listedCount }, (_, i) => i),
          ...(omittedCount > 0 ? [null] : []),
        ];
        return {
          input: {
            items: loadedTools(listedCount, example.tokensEach, {
              resident: true,
            }),
            ...context,
            ...residentSummary,
          },
          positions,
        };
      });

      assertRepresentationsAgree(cases, {
        itemCount: 20,
        tokensUsed: totalTokens,
        contextCapacity: example.capacity,
        rawScore: example.rawScore,
        display: example.display,
        level: example.level,
      });
    });
  }
});

test("mixed load with expanded resident skill, retained text, unseen definition, and zero-token items conserves across redistribution", () => {
  // Resident capacity contribution: expanded skill measured at 250 + movable residents (350 + 150 + 0) = 750
  // Free space before load: 1_250 -> fixed contextCapacity = 2_000
  // Counted tokens: expanded skill (600) + retained skill (300) + zero-token tool (0) + movable residents (350 + 150 + 0) = 1_400
  // Counted items: 6
  const expandedSkill = {
    kind: "skill",
    tokens: 600,
    loaded: true,
    resident: true,
    residentTokens: 250,
  };
  const retainedText = {
    kind: "skill",
    tokens: 300,
    loaded: false,
    inContext: true,
  };
  const unseenDefinition = {
    kind: "tool",
    tokens: 900,
    loaded: true,
    definitionInContext: false,
  };
  const unloadedTool = {
    kind: "tool",
    tokens: 400,
    loaded: false,
  };
  const evictedSkill = {
    kind: "skill",
    tokens: 200,
    loaded: true,
    inContext: false,
  };
  const zeroTokenTool = {
    kind: "tool",
    tokens: 0,
    loaded: true,
  };

  const movableA = { kind: "tool", tokens: 350, loaded: true, resident: true };
  const movableB = { kind: "skill", tokens: 150, loaded: true, resident: true };
  const movableZero = { kind: "tool", tokens: 0, loaded: true, resident: true };

  const freeContext = 1_250;

  const allListed = {
    input: {
      items: [
        unseenDefinition, // 0 excluded
        expandedSkill, // 1 counted (600, residentTokens 250)
        unloadedTool, // 2 excluded
        retainedText, // 3 counted (300)
        zeroTokenTool, // 4 counted (0)
        evictedSkill, // 5 excluded
        movableA, // 6 counted (350)
        movableB, // 7 counted (150)
        movableZero, // 8 counted (0)
      ],
      freeContext,
    },
    positions: [1, 3, 4, 6, 7, 8],
  };

  const partiallySummarized = {
    input: {
      items: [
        unseenDefinition, // 0 excluded
        expandedSkill, // 1 counted (600, residentTokens 250)
        unloadedTool, // 2 excluded
        retainedText, // 3 counted (300)
        zeroTokenTool, // 4 counted (0)
        evictedSkill, // 5 excluded
        movableA, // 6 counted (350)
      ],
      freeContext,
      residentCount: 2,
      residentTokens: 150,
    },
    positions: [1, 3, 4, 6, null],
  };

  const allMovableSummarized = {
    input: {
      items: [
        unseenDefinition, // 0 excluded
        expandedSkill, // 1 counted (600, residentTokens 250)
        unloadedTool, // 2 excluded
        retainedText, // 3 counted (300)
        zeroTokenTool, // 4 counted (0)
        evictedSkill, // 5 excluded
      ],
      freeContext,
      residentCount: 3,
      residentTokens: 500,
    },
    positions: [1, 3, 4, null],
  };

  assertRepresentationsAgree(
    [allListed, partiallySummarized, allMovableSummarized],
    {
      itemCount: 6,
      tokensUsed: 1_400,
      contextCapacity: 2_000,
      rawScore: (6 + ((5 * 1_400) / 2_000) * 100) / 2, // 178
      display: "178",
      level: "strong-warning",
    },
  );

  // Zero-token omitted resident group still produces a null-position row with exact count share.
  const zeroTokenOmitted = assertReconciled(
    {
      items: [
        expandedSkill, // 0
        retainedText, // 1
        unseenDefinition, // 2 excluded
        zeroTokenTool, // 3
      ],
      freeContext: 1_750,
      residentCount: 2,
      residentTokens: 0,
    },
    {
      itemCount: 5,
      tokensUsed: 900,
      contextCapacity: 2_000,
      positions: [0, 1, 3, null],
    },
  );
  const aggregateRow = zeroTokenOmitted.breakdown.rows.at(-1);
  assert.equal(aggregateRow.position, null);
  assert.equal(aggregateRow.tokens, 0);
  assert.equal(aggregateRow.itemCountContribution, 1);
  assert.equal(aggregateRow.contextContribution, 0);
  assert.equal(aggregateRow.totalContribution, 1);
});

test("exact half-up display and warning level at all three boundaries across representations", async (t) => {
  const capacity = 50_000;
  // With multiplier=5 and itemCount=2: rawScore = (2 + 5 * (tokens / 50_000) * 100) / 2 = 1 + tokens / 200
  const boundaryCases = [
    {
      label: "below 25 (24.94)",
      tokens: 4_788,
      raw: 24.94,
      display: "24.9",
      level: "good",
    },
    {
      label: "half-up to 25 (24.95)",
      tokens: 4_790,
      raw: 24.95,
      display: "25",
      level: "warning",
    },
    {
      label: "exact 25 (25.00)",
      tokens: 4_800,
      raw: 25,
      display: "25",
      level: "warning",
    },
    {
      label: "below 50 (49.94)",
      tokens: 9_788,
      raw: 49.94,
      display: "49.9",
      level: "warning",
    },
    {
      label: "half-up to 50 (49.95)",
      tokens: 9_790,
      raw: 49.95,
      display: "50",
      level: "slow-down",
    },
    {
      label: "exact 50 (50.00)",
      tokens: 9_800,
      raw: 50,
      display: "50",
      level: "slow-down",
    },
    {
      label: "below 75 (74.94)",
      tokens: 14_788,
      raw: 74.94,
      display: "74.9",
      level: "slow-down",
    },
    {
      label: "half-up to 75 (74.95)",
      tokens: 14_790,
      raw: 74.95,
      display: "75",
      level: "strong-warning",
    },
    {
      label: "exact 75 (75.00)",
      tokens: 14_800,
      raw: 75,
      display: "75",
      level: "strong-warning",
    },
  ];

  for (const c of boundaryCases) {
    await t.test(c.label, () => {
      const firstTokens = Math.floor(c.tokens / 2);
      const secondTokens = c.tokens - firstTokens;
      const freeContext = capacity - c.tokens;

      const cases = [
        {
          input: {
            items: [
              {
                kind: "tool",
                tokens: firstTokens,
                loaded: true,
                resident: true,
              },
              {
                kind: "skill",
                tokens: secondTokens,
                loaded: true,
                resident: true,
              },
            ],
            freeContext,
          },
          positions: [0, 1],
        },
        {
          input: {
            items: [
              {
                kind: "tool",
                tokens: firstTokens,
                loaded: true,
                resident: true,
              },
            ],
            freeContext,
            residentCount: 1,
            residentTokens: secondTokens,
          },
          positions: [0, null],
        },
        {
          input: {
            items: [],
            freeContext,
            residentCount: 2,
            residentTokens: c.tokens,
          },
          positions: [null],
        },
      ];

      assertRepresentationsAgree(cases, {
        itemCount: 2,
        tokensUsed: c.tokens,
        contextCapacity: capacity,
        display: c.display,
        level: c.level,
      });

      const score = calculateLoadScore(cases[0].input);
      assertClose(score.rawScore, c.raw, `${c.label} rawScore`);
    });
  }
});

test("unknown and zero capacity keep counts and tokens conserved with null context terms", async (t) => {
  const contexts = [
    { name: "unknown capacity", context: {}, expectedCapacity: null },
    {
      name: "zero totalContext",
      context: { totalContext: 0 },
      expectedCapacity: 0,
    },
    {
      name: "zero freeContext with zero resident tokens",
      context: { freeContext: 0 },
      expectedCapacity: 0,
    },
  ];

  for (const { name, context, expectedCapacity } of contexts) {
    await t.test(name, () => {
      const cases = [
        {
          input: {
            items: [
              { kind: "tool", tokens: 0, loaded: true },
              {
                kind: "tool",
                tokens: 100,
                loaded: true,
                definitionInContext: false,
              },
              { kind: "skill", tokens: 50, loaded: false, inContext: true },
              { kind: "tool", tokens: 0, loaded: true, resident: true },
              { kind: "skill", tokens: 0, loaded: true, resident: true },
            ],
            ...context,
          },
          positions: [0, 2, 3, 4],
        },
        {
          input: {
            items: [
              { kind: "tool", tokens: 0, loaded: true },
              {
                kind: "tool",
                tokens: 100,
                loaded: true,
                definitionInContext: false,
              },
              { kind: "skill", tokens: 50, loaded: false, inContext: true },
            ],
            residentCount: 2,
            residentTokens: 0,
            ...context,
          },
          positions: [0, 2, null],
        },
      ];

      assertRepresentationsAgree(cases, {
        itemCount: 4,
        tokensUsed: 50,
        contextCapacity: expectedCapacity,
        rawScore: null,
        display: "unknown",
        level: null,
      });
    });
  }

  // Non-zero tokens with unknown capacity also conserve across redistribution.
  assertRepresentationsAgree(
    [
      {
        input: {
          items: [
            { kind: "skill", tokens: 120, loaded: true, resident: true },
            { kind: "tool", tokens: 80, loaded: true, resident: true },
            {
              kind: "tool",
              tokens: 300,
              loaded: true,
              definitionInContext: false,
            },
          ],
        },
        positions: [0, 1],
      },
      {
        input: {
          items: [
            {
              kind: "tool",
              tokens: 300,
              loaded: true,
              definitionInContext: false,
            },
          ],
          residentCount: 2,
          residentTokens: 200,
        },
        positions: [null],
      },
    ],
    {
      itemCount: 2,
      tokensUsed: 200,
      contextCapacity: null,
      rawScore: null,
      display: "unknown",
      level: null,
    },
  );
});

test("changed multiplier changes context terms and level while keeping count terms conserved across representations", async (t) => {
  const multiplierCases = [
    { multiplier: 0, rawScore: 10, display: "10", level: "good" },
    { multiplier: 2.25, rawScore: 20.125, display: "20.1", level: "good" },
    { multiplier: 7.5, rawScore: 43.75, display: "43.8", level: "warning" },
    { multiplier: 10, rawScore: 55, display: "55", level: "slow-down" },
  ];

  // 20 tools of 900 tokens in 200K context:
  // itemCountContribution = 10, percentUsed = 9%
  // rawScore = 10 + (multiplier * 9) / 2
  for (const { multiplier, rawScore, display, level } of multiplierCases) {
    await t.test(`multiplier=${multiplier}`, () => {
      const cases = [
        {
          input: {
            items: loadedTools(20, 900, { resident: true }),
            totalContext: 200_000,
            multiplier,
          },
          positions: Array.from({ length: 20 }, (_, i) => i),
        },
        {
          input: {
            items: loadedTools(7, 900, { resident: true }),
            residentCount: 13,
            residentTokens: 13 * 900,
            totalContext: 200_000,
            multiplier,
          },
          positions: [...Array.from({ length: 7 }, (_, i) => i), null],
        },
        {
          input: {
            items: [],
            residentCount: 20,
            residentTokens: 18_000,
            totalContext: 200_000,
            multiplier,
          },
          positions: [null],
        },
      ];

      assertRepresentationsAgree(cases, {
        itemCount: 20,
        tokensUsed: 18_000,
        contextCapacity: 200_000,
        rawScore,
        display,
        level,
      });
    });
  }
});
