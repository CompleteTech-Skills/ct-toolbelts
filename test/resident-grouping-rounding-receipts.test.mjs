import test from "node:test";
import assert from "node:assert/strict";
import { explainLoadScore } from "../packages/core/src/score-component-breakdown.ts";
import { breakdownLoadScore } from "../packages/core/src/score-marginal-item-cost.ts";
import { calculateScoreRoundingResiduals } from "../packages/core/src/score-rounding-residuals.ts";

// Independent exact decimal-rational helpers to verify each visible row without float drift.
function toFraction(value) {
  const [mantissa, exponentText] = value.toString().toLowerCase().split("e");
  const [whole, decimal = ""] = mantissa.split(".");
  const exponent = Number(exponentText ?? 0) - decimal.length;
  const num = BigInt(whole + decimal);
  return exponent >= 0
    ? { num: num * 10n ** BigInt(exponent), den: 1n }
    : { num, den: 10n ** BigInt(-exponent) };
}

function addFraction(a, b) {
  const den = a.den > b.den ? a.den : b.den;
  return {
    num: a.num * (den / a.den) + b.num * (den / b.den),
    den,
  };
}

function roundHalfUpTenths(num, den) {
  return (20n * num + den) / (2n * den);
}

function exactRowTenths(count, tokens, multiplier, capacity) {
  const tokenFrac = toFraction(tokens);
  const multFrac = toFraction(multiplier);
  const den = 2n * multFrac.den * tokenFrac.den * capacity.num;
  const num =
    BigInt(count) * multFrac.den * tokenFrac.den * capacity.num +
    100n * multFrac.num * tokenFrac.num * capacity.den;
  return roundHalfUpTenths(num, den);
}

function exactCapacity(input) {
  if (input.freeContext !== undefined) {
    let resident = toFraction(input.residentTokens ?? 0);
    for (const item of input.items) {
      const present =
        item.inContext !== false &&
        Boolean(item.loaded || item.resident || item.inContext) &&
        !(item.kind === "tool" && item.definitionInContext === false);
      if (item.resident && (present || item.residentTokens !== undefined)) {
        resident = addFraction(
          resident,
          toFraction(item.residentTokens ?? item.tokens),
        );
      }
    }
    return addFraction(toFraction(input.freeContext), resident);
  }
  return toFraction(input.totalContext ?? 0);
}

function verifyRepresentation(input, label) {
  const snapshot = structuredClone(input);
  const explanation = explainLoadScore(input);
  const breakdown = breakdownLoadScore(input);
  const residuals = calculateScoreRoundingResiduals(input);

  // Inputs must not be mutated.
  assert.deepEqual(input, snapshot, `${label}: input must remain unchanged`);

  // Score returned by breakdown must match the authoritative score in explanation.
  assert.deepEqual(
    breakdown.score,
    explanation.score,
    `${label}: breakdown score must match explainLoadScore`,
  );

  // Verify residuals independently against this representation's own visible rows.
  if (breakdown.score.display === "unknown") {
    assert.deepEqual(
      residuals,
      {
        roundedRowsTenths: null,
        authoritativeTotalTenths: null,
        differenceTenths: null,
      },
      `${label}: unknown residuals`,
    );
    return { explanation, breakdown, residuals };
  }

  const capacity = exactCapacity(input);
  const multiplier = input.multiplier ?? 5;
  const residentCount = input.residentCount ?? 0;
  let expectedRowTenths = 0n;
  for (const row of breakdown.rows) {
    expectedRowTenths += exactRowTenths(
      row.position === null ? residentCount : 1,
      row.tokens,
      multiplier,
      capacity,
    );
  }
  const [whole, frac = "0"] = breakdown.score.display.split(".");
  const expectedAuthTenths = BigInt(whole) * 10n + BigInt(frac);

  assert.deepEqual(
    residuals,
    {
      roundedRowsTenths: Number(expectedRowTenths),
      authoritativeTotalTenths: Number(expectedAuthTenths),
      differenceTenths: Number(expectedRowTenths - expectedAuthTenths),
    },
    `${label}: residuals must match visible rows`,
  );

  // Verify the sum of visible row item-count contributions matches the explanation component.
  const sumItemCountContribution = breakdown.rows.reduce(
    (sum, row) => sum + row.itemCountContribution,
    0,
  );
  assert.equal(
    sumItemCountContribution,
    explanation.itemCountContribution,
    `${label}: row itemCountContribution sum must match explanation`,
  );

  return { explanation, breakdown, residuals };
}

function assertEquivalentExplanations(explicitResult, groupedResult, label) {
  const e = explicitResult.explanation;
  const g = groupedResult.explanation;

  assert.equal(g.score.display, e.score.display, `${label}: display`);
  assert.equal(g.score.level, e.score.level, `${label}: level`);
  assert.equal(g.score.itemCount, e.score.itemCount, `${label}: itemCount`);
  assert.equal(g.score.tokensUsed, e.score.tokensUsed, `${label}: tokensUsed`);
  assert.equal(g.score.rawScore, e.score.rawScore, `${label}: rawScore`);
  assert.equal(
    g.contextCapacity,
    e.contextCapacity,
    `${label}: contextCapacity`,
  );
  assert.equal(g.tokensUsed, e.tokensUsed, `${label}: tokensUsed field`);
  assert.equal(g.percentUsed, e.percentUsed, `${label}: percentUsed`);
  assert.equal(
    g.itemCountContribution,
    e.itemCountContribution,
    `${label}: itemCountContribution`,
  );
  assert.equal(
    g.contextContribution,
    e.contextContribution,
    `${label}: contextContribution`,
  );
  assert.equal(
    groupedResult.residuals.authoritativeTotalTenths,
    explicitResult.residuals.authoritativeTotalTenths,
    `${label}: authoritativeTotalTenths`,
  );
}

const makeTools = (count, tokens, extra = {}) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
    ...extra,
  }));

test("preserves all five decisions anchors when unchanged residents are grouped", async (t) => {
  const anchors = [
    {
      name: "20 tools of 900 tokens in 1M totalContext (14.5 good)",
      residentCount: 10,
      tokens: 900,
      context: () => ({ totalContext: 1_000_000 }),
      capacity: 1_000_000,
      display: "14.5",
      level: "good",
      itemCountContribution: 10,
      contextContribution: 4.5,
    },
    {
      name: "20 tools of 300 tokens in 200K totalContext (17.5 good)",
      residentCount: 12,
      tokens: 300,
      context: () => ({ totalContext: 200_000 }),
      capacity: 200_000,
      display: "17.5",
      level: "good",
      itemCountContribution: 10,
      contextContribution: 7.5,
    },
    {
      name: "20 tools of 900 tokens in 200K totalContext (32.5 warning)",
      residentCount: 8,
      tokens: 900,
      context: () => ({ totalContext: 200_000 }),
      capacity: 200_000,
      display: "32.5",
      level: "warning",
      itemCountContribution: 10,
      contextContribution: 22.5,
    },
    {
      name: "20 tools of 300 tokens in 32K available context (56.9 slow-down)",
      residentCount: 10,
      tokens: 300,
      context: (residentTokens) => ({ freeContext: 32_000 - residentTokens }),
      capacity: 32_000,
      display: "56.9",
      level: "slow-down",
      itemCountContribution: 10,
      contextContribution: 46.875,
    },
    {
      name: "20 tools of 900 tokens in 60K available context (85 strong-warning)",
      residentCount: 10,
      tokens: 900,
      context: (residentTokens) => ({ freeContext: 60_000 - residentTokens }),
      capacity: 60_000,
      display: "85",
      level: "strong-warning",
      itemCountContribution: 10,
      contextContribution: 75,
    },
  ];

  for (const anchor of anchors) {
    await t.test(anchor.name, () => {
      const residentTokens = anchor.residentCount * anchor.tokens;
      const newCount = 20 - anchor.residentCount;
      const context = anchor.context(residentTokens);

      const explicitInput = {
        items: [
          ...makeTools(anchor.residentCount, anchor.tokens, { resident: true }),
          ...makeTools(newCount, anchor.tokens),
        ],
        ...context,
      };
      const groupedInput = {
        items: makeTools(newCount, anchor.tokens),
        residentCount: anchor.residentCount,
        residentTokens,
        ...context,
      };

      const explicit = verifyRepresentation(explicitInput, "explicit");
      const grouped = verifyRepresentation(groupedInput, "grouped");

      assertEquivalentExplanations(explicit, grouped, anchor.name);
      assert.equal(explicit.explanation.score.display, anchor.display);
      assert.equal(explicit.explanation.score.level, anchor.level);
      assert.equal(explicit.explanation.contextCapacity, anchor.capacity);
      assert.equal(
        explicit.explanation.itemCountContribution,
        anchor.itemCountContribution,
      );
      assert.equal(
        explicit.explanation.contextContribution,
        anchor.contextContribution,
      );

      // Explicit has 20 item rows; grouped keeps the new items explicit plus one null summary row.
      assert.equal(explicit.breakdown.rows.length, 20);
      assert.equal(grouped.breakdown.rows.length, newCount + 1);
      const summaryRow = grouped.breakdown.rows.at(-1);
      assert.equal(summaryRow.position, null);
      assert.equal(summaryRow.tokens, residentTokens);
      assert.equal(summaryRow.itemCountContribution, anchor.residentCount / 2);
      assert.equal(summaryRow.contextCapacity, anchor.capacity);
    });
  }
});

test("half-up ties sum differently after grouping in both directions while explanation stays identical", async (t) => {
  await t.test(
    "two exact half-tenth ties round up separately and lower after grouping",
    () => {
      // With multiplier 2.3 and capacity 10_000:
      // Each 300-token row is 0.5 + (100 * 2.3 * 300) / (2 * 10_000) = 3.95 (exact half-tenth -> 4.0).
      // Grouped, two 300-token residents total 600 tokens: 1.0 + 6.9 = 7.9 exactly.
      const unchangedResidents = [
        { kind: "tool", tokens: 300, loaded: true, resident: true },
        { kind: "skill", tokens: 300, loaded: true, resident: true },
      ];
      const newItems = [{ kind: "tool", tokens: 100, loaded: true }];
      const freeContext = 9_400;
      const multiplier = 2.3;

      const explicit = verifyRepresentation(
        {
          items: [...unchangedResidents, ...newItems],
          freeContext,
          multiplier,
        },
        "explicit half-up upward ties",
      );
      const grouped = verifyRepresentation(
        {
          items: newItems,
          freeContext,
          residentCount: 2,
          residentTokens: 600,
          multiplier,
        },
        "grouped half-up upward ties",
      );

      assertEquivalentExplanations(explicit, grouped, "half-up upward ties");
      assert.equal(explicit.explanation.contextCapacity, 10_000);
      assert.equal(explicit.explanation.itemCountContribution, 1.5);
      assert.equal(explicit.explanation.contextContribution, 8.05);
      assert.equal(explicit.explanation.score.display, "9.6");
      assert.equal(explicit.explanation.score.level, "good");

      assert.equal(explicit.residuals.roundedRowsTenths, 97);
      assert.equal(grouped.residuals.roundedRowsTenths, 96);
      assert.equal(explicit.residuals.differenceTenths, 1);
      assert.equal(grouped.residuals.differenceTenths, 0);
      assert.equal(
        explicit.residuals.differenceTenths -
          grouped.residuals.differenceTenths,
        1,
      );
    },
  );

  await t.test(
    "two sub-half rows round down separately and upward after grouping",
    () => {
      // With default multiplier 5 and capacity 10_000:
      // Each 1-token resident row is 0.5 + 0.025 = 0.525 (rounds down to 0.5).
      // Grouped, two 1-token residents total 2 tokens: 1.0 + 0.05 = 1.05 (exact half-up tie -> 1.1).
      const unchangedResidents = [
        { kind: "skill", tokens: 1, loaded: true, resident: true },
        { kind: "skill", tokens: 1, loaded: true, resident: true },
      ];
      const newItems = [{ kind: "tool", tokens: 900, loaded: true }];
      const freeContext = 9_998;

      const explicit = verifyRepresentation(
        {
          items: [...unchangedResidents, ...newItems],
          freeContext,
        },
        "explicit sub-half rows",
      );
      const grouped = verifyRepresentation(
        {
          items: newItems,
          freeContext,
          residentCount: 2,
          residentTokens: 2,
        },
        "grouped half-up tie",
      );

      assertEquivalentExplanations(explicit, grouped, "sub-half to tie");
      assert.equal(explicit.explanation.contextCapacity, 10_000);
      assert.equal(explicit.explanation.itemCountContribution, 1.5);
      assert.equal(explicit.explanation.contextContribution, 22.55);
      assert.equal(explicit.explanation.score.display, "24.1");
      assert.equal(explicit.explanation.score.level, "good");

      assert.equal(explicit.residuals.roundedRowsTenths, 240);
      assert.equal(grouped.residuals.roundedRowsTenths, 241);
      assert.equal(explicit.residuals.differenceTenths, -1);
      assert.equal(grouped.residuals.differenceTenths, 0);
      assert.equal(
        grouped.residuals.differenceTenths -
          explicit.residuals.differenceTenths,
        1,
      );
    },
  );
});

test("keeps growing residents explicit, counts retained unloaded text, and omits unrevealed tools in both representations", () => {
  const unchangedResidents = [
    { kind: "skill", tokens: 1, loaded: true, resident: true },
    { kind: "skill", tokens: 1, loaded: true, resident: true },
  ];
  const growingResident = {
    kind: "tool",
    tokens: 900,
    loaded: true,
    resident: true,
    residentTokens: 500,
  };
  const retainedUnloaded = {
    kind: "skill",
    tokens: 120,
    loaded: false,
    inContext: true,
  };
  const unrevealedTool = {
    kind: "tool",
    tokens: 700,
    loaded: true,
    definitionInContext: false,
  };
  const unloadedNotRetained = {
    kind: "skill",
    tokens: 250,
    loaded: false,
  };
  const freeContext = 9_498; // 9_498 + 2 (unchanged) + 500 (growing residentTokens) = 10_000

  const sharedItems = [
    growingResident,
    retainedUnloaded,
    unrevealedTool,
    unloadedNotRetained,
  ];

  const explicit = verifyRepresentation(
    {
      items: [...unchangedResidents, ...sharedItems],
      freeContext,
    },
    "explicit mixed load",
  );
  const grouped = verifyRepresentation(
    {
      items: sharedItems,
      freeContext,
      residentCount: 2,
      residentTokens: 2,
    },
    "grouped mixed load",
  );

  assertEquivalentExplanations(explicit, grouped, "mixed load");
  assert.equal(explicit.explanation.score.itemCount, 4);
  assert.equal(explicit.explanation.tokensUsed, 1_022);
  assert.equal(explicit.explanation.contextCapacity, 10_000);
  assert.equal(explicit.explanation.itemCountContribution, 2);
  assert.equal(explicit.explanation.contextContribution, 25.55);
  assert.equal(explicit.explanation.score.display, "27.6");
  assert.equal(explicit.explanation.score.level, "warning");

  // Unrevealed tool (700) and unloaded non-retained skill (250) must be absent in both.
  for (const [name, result] of [
    ["explicit", explicit],
    ["grouped", grouped],
  ]) {
    assert.ok(
      !result.breakdown.rows.some((row) => row.tokens === 700),
      `${name}: unrevealed tool must be omitted`,
    );
    assert.ok(
      !result.breakdown.rows.some((row) => row.tokens === 250),
      `${name}: unloaded non-retained item must be omitted`,
    );
    assert.ok(
      result.breakdown.rows.some((row) => row.tokens === 900),
      `${name}: growing resident must remain explicit with current tokens`,
    );
    assert.ok(
      result.breakdown.rows.some((row) => row.tokens === 120),
      `${name}: retained unloaded text must remain included`,
    );
  }

  assert.deepEqual(
    explicit.breakdown.rows.map((row) => [row.position, row.tokens]),
    [
      [0, 1],
      [1, 1],
      [2, 900],
      [3, 120],
    ],
  );
  assert.deepEqual(
    grouped.breakdown.rows.map((row) => [row.position, row.tokens]),
    [
      [0, 900],
      [1, 120],
      [null, 2],
    ],
  );

  // Explicit two 1-token rows round down (0.525 -> 0.5 each) while grouped 2-token row rounds up (1.05 -> 1.1).
  assert.equal(explicit.residuals.roundedRowsTenths, 275);
  assert.equal(grouped.residuals.roundedRowsTenths, 276);
  assert.equal(explicit.residuals.differenceTenths, -1);
  assert.equal(grouped.residuals.differenceTenths, 0);
});

test("unknown capacity stays consistent across explicit and grouped representations", () => {
  const unchangedResidents = [
    { kind: "tool", tokens: 300, loaded: true, resident: true },
    { kind: "skill", tokens: 200, loaded: true, resident: true },
  ];
  const growingResident = {
    kind: "tool",
    tokens: 400,
    loaded: true,
    resident: true,
    residentTokens: 250,
  };
  const retainedUnloaded = {
    kind: "skill",
    tokens: 100,
    loaded: false,
    inContext: true,
  };
  const unrevealedTool = {
    kind: "tool",
    tokens: 500,
    loaded: true,
    definitionInContext: false,
  };
  const sharedItems = [growingResident, retainedUnloaded, unrevealedTool];

  const explicit = verifyRepresentation(
    { items: [...unchangedResidents, ...sharedItems] },
    "explicit unknown capacity",
  );
  const grouped = verifyRepresentation(
    { items: sharedItems, residentCount: 2, residentTokens: 500 },
    "grouped unknown capacity",
  );

  assertEquivalentExplanations(explicit, grouped, "unknown capacity");
  assert.equal(explicit.explanation.score.itemCount, 4);
  assert.equal(explicit.explanation.tokensUsed, 1_000);
  assert.equal(explicit.explanation.itemCountContribution, 2);
  assert.equal(explicit.explanation.contextContribution, null);
  assert.equal(explicit.explanation.contextCapacity, null);
  assert.equal(explicit.explanation.percentUsed, null);
  assert.equal(explicit.explanation.score.display, "unknown");
  assert.equal(explicit.explanation.score.level, null);
});
