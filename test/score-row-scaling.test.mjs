import test from "node:test";
import assert from "node:assert/strict";
import { breakdownLoadScore } from "../packages/core/src/score-marginal-item-cost.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const tools = (count, tokens) =>
  Array.from({ length: count }, () => ({ kind: "tool", tokens, loaded: true }));

const closeRel = (actual, expected, relTol = 1e-12) => {
  assert.ok(
    Number.isFinite(actual),
    `expected finite number, got ${actual} (expected ${expected})`,
  );
  if (expected === 0) {
    assert.equal(actual, 0);
    return;
  }
  const diff = Math.abs(actual - expected);
  assert.ok(
    diff <= Math.abs(expected) * relTol,
    `${actual} is not within relative ${relTol} of ${expected} (diff=${diff})`,
  );
};

test("subnormal tokens and capacity with small multiplier keep exact 0.05 context share", () => {
  const result = breakdownLoadScore({
    items: [{ kind: "tool", tokens: 5e-324, loaded: true }],
    totalContext: 5e-324,
    multiplier: 0.001,
  });

  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].contextContribution, 0.05);
  assert.equal(result.rows[0].totalContribution, 0.55);
  assert.equal(result.rows[0].contextCapacity, 5e-324);
  assert.equal(result.score.rawScore, 0.55);
  assert.equal(result.score.display, "0.6");
  assert.equal(result.score.level, "good");
});

test("overflow fallback does not lose tiny ratios before applying a large multiplier", () => {
  const result = breakdownLoadScore({
    items: [{ kind: "tool", tokens: 5e-324, loaded: true }],
    totalContext: 1e300,
    multiplier: 1e308,
  });

  assert.equal(result.rows.length, 1);
  // 5e-324 / 1e300 * 1e308 * 50 = 2.5e-314
  closeRel(result.rows[0].contextContribution, 2.5e-314, 1e-9);
  assert.equal(result.rows[0].totalContribution, 0.5 + 2.5e-314);
});

test("rescaling the five docs/decisions.md examples keeps authoritative displays and per-item terms", () => {
  const examples = [
    {
      name: "20 tools of 900 in 1M",
      tokens: 900,
      context: { totalContext: 1_000_000 },
      expectedRaw: 14.5,
      expectedDisplay: "14.5",
      expectedLevel: "good",
    },
    {
      name: "20 tools of 300 in 200K",
      tokens: 300,
      context: { totalContext: 200_000 },
      expectedRaw: 17.5,
      expectedDisplay: "17.5",
      expectedLevel: "good",
    },
    {
      name: "20 tools of 900 in 200K",
      tokens: 900,
      context: { totalContext: 200_000 },
      expectedRaw: 32.5,
      expectedDisplay: "32.5",
      expectedLevel: "warning",
    },
    {
      name: "20 tools of 300 in 32K free",
      tokens: 300,
      context: { freeContext: 32_000 },
      expectedRaw: 56.875,
      expectedDisplay: "56.9",
      expectedLevel: "slow-down",
    },
    {
      name: "20 tools of 900 in 60K free",
      tokens: 900,
      context: { freeContext: 60_000 },
      expectedRaw: 85,
      expectedDisplay: "85",
      expectedLevel: "strong-warning",
    },
  ];

  const scales = [1e-305, 1e-200, 1e-12, 1, 1e12, 1e200, 1e295];

  for (const scale of scales) {
    for (const example of examples) {
      const scaledTokens = example.tokens * scale;
      const scaledContext =
        example.context.totalContext !== undefined
          ? { totalContext: example.context.totalContext * scale }
          : { freeContext: example.context.freeContext * scale };
      const input = {
        items: tools(20, scaledTokens),
        ...scaledContext,
      };
      const expectedScore = calculateLoadScore(input);
      const breakdown = breakdownLoadScore(input);

      assert.deepEqual(breakdown.score, expectedScore);
      assert.equal(breakdown.score.display, example.expectedDisplay);
      assert.equal(breakdown.score.level, example.expectedLevel);
      closeRel(breakdown.score.rawScore, example.expectedRaw);

      const expectedPerRowContext = (example.expectedRaw - 10) / 20;
      const expectedPerRowTotal = 0.5 + expectedPerRowContext;
      assert.equal(breakdown.rows.length, 20);
      for (const row of breakdown.rows) {
        assert.equal(row.itemCountContribution, 0.5);
        closeRel(row.contextContribution, expectedPerRowContext);
        closeRel(row.totalContribution, expectedPerRowTotal);
      }
      closeRel(
        breakdown.rows.reduce((sum, row) => sum + row.totalContribution, 0),
        example.expectedRaw,
      );
    }
  }
});

test("mixed measured residents, omitted residents, retained text, and hidden definition stay consistent across scales", () => {
  for (const scale of [1e-300, 1, 1e290]) {
    const input = {
      items: [
        { kind: "skill", tokens: 20 * scale, loaded: true, resident: true },
        { kind: "tool", tokens: 15 * scale, loaded: false, inContext: true },
        {
          kind: "tool",
          tokens: 100 * scale,
          loaded: true,
          definitionInContext: false,
        },
        { kind: "skill", tokens: 50 * scale, loaded: false },
        { kind: "tool", tokens: 0, loaded: true },
      ],
      freeContext: 55 * scale,
      residentTokens: 10 * scale,
      residentCount: 2,
      multiplier: 2.5,
    };

    const breakdown = breakdownLoadScore(input);
    const authoritative = calculateLoadScore(input);
    assert.deepEqual(breakdown.score, authoritative);

    // capacity = freeContext (55) + listed resident (20) + omitted resident (10) = 85 (scaled)
    assert.deepEqual(
      breakdown.rows.map((row) => row.position),
      [0, 1, 4, null],
    );

    const expected = [
      { count: 1, ratio: 20 / 85 },
      { count: 1, ratio: 15 / 85 },
      { count: 1, ratio: 0 },
      { count: 2, ratio: 10 / 85 },
    ];

    for (let i = 0; i < expected.length; i += 1) {
      const row = breakdown.rows[i];
      const expectedContext = expected[i].ratio * 2.5 * 50;
      assert.equal(row.itemCountContribution, expected[i].count / 2);
      closeRel(row.contextContribution, expectedContext);
      closeRel(row.totalContribution, expected[i].count / 2 + expectedContext);
    }

    const totalFromRows = breakdown.rows.reduce(
      (sum, row) => sum + row.totalContribution,
      0,
    );
    closeRel(totalFromRows, breakdown.score.rawScore);
  }
});

test("omitted resident aggregate row preserves subnormal share with small multiplier", () => {
  const input = {
    items: [],
    freeContext: 0,
    residentTokens: 5e-324,
    residentCount: 3,
    multiplier: 0.001,
  };

  const breakdown = breakdownLoadScore(input);
  assert.deepEqual(breakdown.score, calculateLoadScore(input));
  assert.equal(breakdown.rows.length, 1);
  assert.equal(breakdown.rows[0].position, null);
  assert.equal(breakdown.rows[0].itemCountContribution, 1.5);
  assert.equal(breakdown.rows[0].contextContribution, 0.05);
  assert.equal(breakdown.rows[0].totalContribution, 1.55);
  assert.equal(breakdown.score.display, "1.6");
  assert.equal(breakdown.score.level, "good");
});

test("zero cost and unknown capacity keep expected outputs", () => {
  const zeroCost = breakdownLoadScore({
    items: [{ kind: "tool", tokens: 0, loaded: true }],
    totalContext: 1000,
    multiplier: 5,
  });
  assert.equal(zeroCost.rows[0].contextContribution, 0);
  assert.equal(zeroCost.rows[0].totalContribution, 0.5);
  assert.equal(zeroCost.score.rawScore, 0.5);

  const zeroMultiplier = breakdownLoadScore({
    items: [{ kind: "tool", tokens: 5e-324, loaded: true }],
    totalContext: 5e-324,
    multiplier: 0,
  });
  assert.equal(zeroMultiplier.rows[0].contextContribution, 0);
  assert.equal(zeroMultiplier.rows[0].totalContribution, 0.5);

  for (const context of [{}, { totalContext: 0 }]) {
    const unknown = breakdownLoadScore({
      items: [{ kind: "skill", tokens: 10, loaded: true }],
      residentTokens: 5,
      residentCount: 2,
      ...context,
    });
    assert.deepEqual(
      unknown.score,
      calculateLoadScore({
        items: [{ kind: "skill", tokens: 10, loaded: true }],
        residentTokens: 5,
        residentCount: 2,
        ...context,
      }),
    );
    assert.equal(unknown.rows[0].contextContribution, null);
    assert.equal(unknown.rows[0].totalContribution, null);
    assert.equal(unknown.rows[1].position, null);
    assert.equal(unknown.rows[1].contextContribution, null);
    assert.equal(unknown.rows[1].totalContribution, null);
  }
});
