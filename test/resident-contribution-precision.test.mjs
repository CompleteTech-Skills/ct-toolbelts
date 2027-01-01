import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { explainLoadScore } from "../packages/core/src/score-component-breakdown.ts";
import { breakdownLoadScore } from "../packages/core/src/score-marginal-item-cost.ts";

const assertClose = (actual, expected, label, tolerance = 1e-12) => {
  assert.ok(
    Number.isFinite(actual) &&
      Math.abs(actual - expected) <=
        Math.max(1e-320, Math.abs(expected)) * tolerance,
    `${label}: expected ${actual} to be within tolerance of ${expected}`,
  );
};

test("recovers finite row share when 1e-100 tokens, 1e250 totalContext, and 1e308 multiplier overflow intermediate product", () => {
  // 50 * 1e308 * 1e-100 / 1e250 = 5e-41, while 50 * 1e308 = Infinity and 1e-100 / 1e250 = 0.
  const listedInput = {
    items: [{ kind: "tool", tokens: 1e-100, loaded: true, resident: true }],
    totalContext: 1e250,
    multiplier: 1e308,
  };
  const omittedInput = {
    items: [],
    residentCount: 1,
    residentTokens: 1e-100,
    totalContext: 1e250,
    multiplier: 1e308,
  };

  const listedScore = calculateLoadScore(listedInput);
  const listedExplained = explainLoadScore(listedInput);
  const listedBreakdown = breakdownLoadScore(listedInput);

  const omittedScore = calculateLoadScore(omittedInput);
  const omittedExplained = explainLoadScore(omittedInput);
  const omittedBreakdown = breakdownLoadScore(omittedInput);

  assert.deepEqual(listedBreakdown.score, listedScore);
  assert.deepEqual(omittedBreakdown.score, omittedScore);
  assert.deepEqual(omittedScore, listedScore);
  assert.equal(listedScore.itemCount, 1);
  assert.equal(listedScore.tokensUsed, 1e-100);
  assert.equal(listedScore.contextCapacity, 1e250);
  assert.equal(listedScore.rawScore, 0.5);
  assert.equal(listedScore.display, "0.5");
  assert.equal(listedScore.level, "good");

  assert.equal(listedExplained.contextContribution, 5e-41);
  assert.equal(omittedExplained.contextContribution, 5e-41);

  assert.equal(listedBreakdown.rows.length, 1);
  assert.equal(listedBreakdown.rows[0].position, 0);
  assert.equal(listedBreakdown.rows[0].tokens, 1e-100);
  assert.equal(listedBreakdown.rows[0].itemCountContribution, 0.5);
  assert.equal(listedBreakdown.rows[0].contextContribution, 5e-41);
  assert.equal(listedBreakdown.rows[0].totalContribution, 0.5 + 5e-41);
  assert.equal(listedBreakdown.rows[0].contextCapacity, 1e250);

  assert.equal(omittedBreakdown.rows.length, 1);
  assert.equal(omittedBreakdown.rows[0].position, null);
  assert.equal(omittedBreakdown.rows[0].tokens, 1e-100);
  assert.equal(omittedBreakdown.rows[0].itemCountContribution, 0.5);
  assert.equal(omittedBreakdown.rows[0].contextContribution, 5e-41);
  assert.equal(omittedBreakdown.rows[0].totalContribution, 0.5 + 5e-41);
  assert.equal(omittedBreakdown.rows[0].contextCapacity, 1e250);
});

test("matches omitted, partial, and listed resident rows when intermediate multiplication overflows into finite scores", async (t) => {
  const cases = [
    {
      name: "1e-100 split in 1e250 with 1e308 multiplier (tiny finite share)",
      firstTokens: 1e-100,
      secondTokens: 2e-100,
      totalTokens: 3e-100,
      totalContext: 1e250,
      multiplier: 1e308,
      expectedFirst: 5e-41,
      expectedSecond: 1e-40,
      expectedTotal: 1.5e-40,
      expectedDisplay: "1",
      expectedLevel: "good",
    },
    {
      name: "1e-100 split in 1e208 with 1e308 multiplier (level-changing score)",
      firstTokens: 1e-100,
      secondTokens: 1e-100,
      totalTokens: 2e-100,
      totalContext: 1e208,
      multiplier: 1e308,
      expectedFirst: 50,
      expectedSecond: 50,
      expectedTotal: 100,
      expectedDisplay: "101",
      expectedLevel: "strong-warning",
    },
    {
      name: "subnormal token 5e-324 in 1e308 with 1e308 multiplier",
      firstTokens: 5e-324,
      secondTokens: 5e-324,
      totalTokens: 1e-323,
      totalContext: 1e308,
      multiplier: 1e308,
      expectedFirst: 2.5e-322,
      expectedSecond: 2.5e-322,
      expectedTotal: 5e-322,
      expectedDisplay: "1",
      expectedLevel: "good",
    },
  ];

  for (const c of cases) {
    await t.test(c.name, () => {
      const listed = {
        items: [
          { kind: "tool", tokens: c.firstTokens, loaded: true, resident: true },
          {
            kind: "skill",
            tokens: c.secondTokens,
            loaded: true,
            resident: true,
          },
        ],
        totalContext: c.totalContext,
        multiplier: c.multiplier,
      };
      const partial = {
        items: [
          { kind: "tool", tokens: c.firstTokens, loaded: true, resident: true },
        ],
        residentCount: 1,
        residentTokens: c.secondTokens,
        totalContext: c.totalContext,
        multiplier: c.multiplier,
      };
      const omitted = {
        items: [],
        residentCount: 2,
        residentTokens: c.totalTokens,
        totalContext: c.totalContext,
        multiplier: c.multiplier,
      };

      const listedExp = explainLoadScore(listed);
      const partialExp = explainLoadScore(partial);
      const omittedExp = explainLoadScore(omitted);

      const listedBd = breakdownLoadScore(listed);
      const partialBd = breakdownLoadScore(partial);
      const omittedBd = breakdownLoadScore(omitted);

      // Public score, display, and level are preserved identically across representations.
      assert.deepEqual(listedBd.score, listedExp.score);
      assert.deepEqual(partialBd.score, listedBd.score);
      assert.deepEqual(omittedBd.score, listedBd.score);
      assert.equal(listedBd.score.display, c.expectedDisplay);
      assert.equal(listedBd.score.level, c.expectedLevel);

      assertClose(
        listedExp.contextContribution,
        c.expectedTotal,
        "listed explainLoadScore contextContribution",
      );
      assertClose(
        partialExp.contextContribution,
        c.expectedTotal,
        "partial explainLoadScore contextContribution",
      );
      assertClose(
        omittedExp.contextContribution,
        c.expectedTotal,
        "omitted explainLoadScore contextContribution",
      );

      assert.deepEqual(
        listedBd.rows.map((r) => r.position),
        [0, 1],
      );
      assertClose(
        listedBd.rows[0].contextContribution,
        c.expectedFirst,
        "listed row 0",
      );
      assertClose(
        listedBd.rows[1].contextContribution,
        c.expectedSecond,
        "listed row 1",
      );

      assert.deepEqual(
        partialBd.rows.map((r) => r.position),
        [0, null],
      );
      assertClose(
        partialBd.rows[0].contextContribution,
        c.expectedFirst,
        "partial row 0",
      );
      assertClose(
        partialBd.rows[1].contextContribution,
        c.expectedSecond,
        "partial aggregate row",
      );

      assert.deepEqual(
        omittedBd.rows.map((r) => r.position),
        [null],
      );
      assertClose(
        omittedBd.rows[0].contextContribution,
        c.expectedTotal,
        "omitted aggregate row",
      );
    });
  }
});

test("keeps zero-token residents exact in both listed and omitted forms", () => {
  const listed = {
    items: [
      { kind: "tool", tokens: 0, loaded: true, resident: true },
      { kind: "skill", tokens: 1e-100, loaded: true, resident: true },
    ],
    totalContext: 1e250,
    multiplier: 1e308,
  };
  const omitted = {
    items: [{ kind: "skill", tokens: 1e-100, loaded: true, resident: true }],
    residentCount: 1,
    residentTokens: 0,
    totalContext: 1e250,
    multiplier: 1e308,
  };

  const listedBd = breakdownLoadScore(listed);
  const omittedBd = breakdownLoadScore(omitted);
  const explained = explainLoadScore(listed);

  assert.deepEqual(listedBd.score, explained.score);
  assert.deepEqual(omittedBd.score, listedBd.score);
  assert.equal(listedBd.score.itemCount, 2);
  assert.equal(listedBd.score.tokensUsed, 1e-100);
  assert.equal(listedBd.score.display, "1");
  assert.equal(listedBd.score.level, "good");

  assert.equal(listedBd.rows[0].position, 0);
  assert.equal(listedBd.rows[0].tokens, 0);
  assert.equal(listedBd.rows[0].itemCountContribution, 0.5);
  assert.equal(listedBd.rows[0].contextContribution, 0);
  assert.equal(listedBd.rows[0].totalContribution, 0.5);

  assert.equal(listedBd.rows[1].position, 1);
  assert.equal(listedBd.rows[1].contextContribution, 5e-41);

  assert.equal(omittedBd.rows[0].position, 0);
  assert.equal(omittedBd.rows[0].contextContribution, 5e-41);
  assert.equal(omittedBd.rows[1].position, null);
  assert.equal(omittedBd.rows[1].tokens, 0);
  assert.equal(omittedBd.rows[1].itemCountContribution, 0.5);
  assert.equal(omittedBd.rows[1].contextContribution, 0);
  assert.equal(omittedBd.rows[1].totalContribution, 0.5);
});

test("keeps unknown and zero capacity returning null context terms", () => {
  for (const context of [{}, { totalContext: 0 }]) {
    const listed = {
      items: [
        { kind: "tool", tokens: 1e-100, loaded: true, resident: true },
        { kind: "skill", tokens: 0, loaded: true, resident: true },
      ],
      multiplier: 1e308,
      ...context,
    };
    const omitted = {
      items: [],
      residentCount: 2,
      residentTokens: 1e-100,
      multiplier: 1e308,
      ...context,
    };

    const expectedCapacity = context.totalContext === 0 ? 0 : null;

    const listedBd = breakdownLoadScore(listed);
    const omittedBd = breakdownLoadScore(omitted);
    const explained = explainLoadScore(listed);

    assert.deepEqual(listedBd.score, explained.score);
    assert.deepEqual(omittedBd.score, listedBd.score);
    assert.equal(listedBd.score.contextCapacity, expectedCapacity);
    assert.equal(listedBd.score.display, "unknown");
    assert.equal(listedBd.score.level, null);
    assert.equal(explained.contextContribution, null);

    for (const row of [...listedBd.rows, ...omittedBd.rows]) {
      assert.equal(row.contextCapacity, expectedCapacity);
      assert.equal(row.contextContribution, null);
      assert.equal(row.totalContribution, null);
    }
  }

  // freeContext: 0 with zero resident tokens also has zero capacity.
  const zeroFreeListed = {
    items: [{ kind: "tool", tokens: 0, loaded: true, resident: true }],
    freeContext: 0,
    multiplier: 1e308,
  };
  const zeroFreeOmitted = {
    items: [],
    residentCount: 1,
    residentTokens: 0,
    freeContext: 0,
    multiplier: 1e308,
  };
  for (const input of [zeroFreeListed, zeroFreeOmitted]) {
    const bd = breakdownLoadScore(input);
    const exp = explainLoadScore(input);
    assert.deepEqual(bd.score, exp.score);
    assert.equal(bd.score.contextCapacity, 0);
    assert.equal(bd.score.display, "unknown");
    assert.equal(bd.score.level, null);
    assert.equal(exp.contextContribution, null);
    assert.equal(bd.rows[0].contextCapacity, 0);
    assert.equal(bd.rows[0].contextContribution, null);
    assert.equal(bd.rows[0].totalContribution, null);
  }
});

test("keeps the measured denominator fixed for normal growth after measurement", () => {
  // Normal scale: skill measured at 250 tokens grows to 600; omitted resident is 150.
  // freeContext = 1600 -> fixed contextCapacity = 1600 + 250 + 150 = 2000.
  const grownListed = {
    items: [
      {
        kind: "skill",
        tokens: 600,
        loaded: true,
        resident: true,
        residentTokens: 250,
      },
      { kind: "tool", tokens: 150, loaded: true, resident: true },
    ],
    freeContext: 1_600,
  };
  const grownOmitted = {
    items: [
      {
        kind: "skill",
        tokens: 600,
        loaded: true,
        resident: true,
        residentTokens: 250,
      },
    ],
    residentCount: 1,
    residentTokens: 150,
    freeContext: 1_600,
  };

  const listedBd = breakdownLoadScore(grownListed);
  const omittedBd = breakdownLoadScore(grownOmitted);
  const explained = explainLoadScore(grownListed);

  assert.deepEqual(listedBd.score, explained.score);
  assert.deepEqual(omittedBd.score, listedBd.score);
  assert.equal(listedBd.score.itemCount, 2);
  assert.equal(listedBd.score.tokensUsed, 750);
  assert.equal(listedBd.score.contextCapacity, 2_000);
  assert.equal(listedBd.score.display, "94.8");
  assert.equal(listedBd.score.level, "strong-warning");

  // 5 * 50 * 600 / 2000 = 75, 5 * 50 * 150 / 2000 = 18.75.
  assert.equal(listedBd.rows[0].contextContribution, 75);
  assert.equal(listedBd.rows[1].contextContribution, 18.75);
  assert.equal(omittedBd.rows[0].contextContribution, 75);
  assert.equal(omittedBd.rows[1].position, null);
  assert.equal(omittedBd.rows[1].contextContribution, 18.75);
  assert.equal(explained.contextContribution, 93.75);
  for (const row of [...listedBd.rows, ...omittedBd.rows]) {
    assert.equal(row.contextCapacity, 2_000);
  }

  // Extreme scale with freeContext: exact denominator stays fixed at 1e250 + 1e-100 + 1e-100.
  const extremeGrowth = {
    items: [
      {
        kind: "skill",
        tokens: 3e-100,
        loaded: true,
        resident: true,
        residentTokens: 1e-100,
      },
    ],
    residentCount: 1,
    residentTokens: 1e-100,
    freeContext: 1e250,
    multiplier: 1e308,
  };
  const extremeBd = breakdownLoadScore(extremeGrowth);
  const extremeExp = explainLoadScore(extremeGrowth);
  assert.deepEqual(extremeBd.score, extremeExp.score);
  assert.equal(extremeBd.score.contextCapacity, 1e250);
  assert.equal(extremeBd.score.display, "1");
  assert.equal(extremeBd.score.level, "good");
  assertClose(extremeBd.rows[0].contextContribution, 1.5e-40, "grown skill");
  assertClose(extremeBd.rows[1].contextContribution, 5e-41, "omitted resident");
  assertClose(
    extremeBd.rows[0].contextContribution +
      extremeBd.rows[1].contextContribution,
    extremeExp.contextContribution,
    "sum matches explainLoadScore",
  );
});
