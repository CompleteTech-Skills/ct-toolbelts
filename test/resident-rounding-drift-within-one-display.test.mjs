import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { breakdownLoadScore } from "../packages/core/src/score-marginal-item-cost.ts";
import { calculateScoreRoundingHeadroom } from "../packages/core/src/score-rounding-headroom.ts";
import { calculateScoreRoundingResiduals } from "../packages/core/src/score-rounding-residuals.ts";

// Independent exact decimal-rational helpers (no floating-point rounding).
function toFraction(value) {
  const [mantissa, exponentText] = value.toString().toLowerCase().split("e");
  const [whole, decimal = ""] = mantissa.split(".");
  const exponent = Number(exponentText ?? 0) - decimal.length;
  const numerator = BigInt(whole + decimal);
  return exponent >= 0
    ? { num: numerator * 10n ** BigInt(exponent), den: 1n }
    : { num: numerator, den: 10n ** BigInt(-exponent) };
}

function addFractions(a, b) {
  return { num: a.num * b.den + b.num * a.den, den: a.den * b.den };
}

function mulFractions(a, b) {
  return { num: a.num * b.num, den: a.den * b.den };
}

function divFractions(a, b) {
  return { num: a.num * b.den, den: a.den * b.num };
}

function roundHalfUpTenths(fraction) {
  return Number((20n * fraction.num + fraction.den) / (2n * fraction.den));
}

function exactRowContribution(count, tokens, multiplier, capacity) {
  const countTerm = { num: BigInt(count), den: 2n };
  const contextTerm = divFractions(
    mulFractions(
      mulFractions({ num: 100n, den: 1n }, toFraction(multiplier)),
      toFraction(tokens),
    ),
    mulFractions({ num: 2n, den: 1n }, capacity),
  );
  return addFractions(countTerm, contextTerm);
}

function isPresent(item) {
  return (
    item.inContext !== false &&
    Boolean(item.loaded || item.resident || item.inContext) &&
    !(item.kind === "tool" && item.definitionInContext === false)
  );
}

function independentlySumRows(input) {
  const multiplier = input.multiplier ?? 5;
  const residentCount = input.residentCount ?? 0;
  const residentTokens = input.residentTokens ?? 0;

  let capacity = addFractions(
    toFraction(input.freeContext),
    toFraction(residentTokens),
  );
  for (const item of input.items) {
    if (
      item.resident &&
      (isPresent(item) || item.residentTokens !== undefined)
    ) {
      capacity = addFractions(
        capacity,
        toFraction(item.residentTokens ?? item.tokens),
      );
    }
  }

  let totalExact = { num: 0n, den: 1n };
  let roundedRowsTenths = 0;
  const rowTenths = [];

  for (const item of input.items) {
    if (!isPresent(item)) continue;
    const rowExact = exactRowContribution(1, item.tokens, multiplier, capacity);
    const rounded = roundHalfUpTenths(rowExact);
    totalExact = addFractions(totalExact, rowExact);
    roundedRowsTenths += rounded;
    rowTenths.push(rounded);
  }

  if (residentCount > 0) {
    const summaryExact = exactRowContribution(
      residentCount,
      residentTokens,
      multiplier,
      capacity,
    );
    const rounded = roundHalfUpTenths(summaryExact);
    totalExact = addFractions(totalExact, summaryExact);
    roundedRowsTenths += rounded;
    rowTenths.push(rounded);
  }

  const authoritativeTotalTenths = roundHalfUpTenths(totalExact);
  return {
    rowTenths,
    roundedRowsTenths,
    authoritativeTotalTenths,
    differenceTenths: roundedRowsTenths - authoritativeTotalTenths,
  };
}

// Small deterministic fixture:
// - Item 0 is resident with measured size (200) different from current size (96..101).
// - Item 1 is a retained unloaded item (loaded: false, inContext: true).
// - The three unchanged residents contribute 3 * 102 = 306 measured & current tokens.
// - Capacity is 9_494 + 200 + 306 = 10_000 regardless of item 0's current token count.
const retainedUnloaded = {
  kind: "skill",
  tokens: 99,
  loaded: false,
  inContext: true,
};
const unchangedResidents = [
  { kind: "tool", tokens: 102, loaded: true, resident: true },
  { kind: "skill", tokens: 102, loaded: true, resident: true },
  { kind: "tool", tokens: 102, loaded: true, resident: true },
];
const freeContext = 9_494;
const multiplier = 5;

function makeExplicit(item0Tokens) {
  return {
    items: [
      {
        kind: "tool",
        tokens: item0Tokens,
        loaded: true,
        resident: true,
        residentTokens: 200,
      },
      retainedUnloaded,
      ...unchangedResidents,
    ],
    freeContext,
    multiplier,
  };
}

function makeGrouped(item0Tokens) {
  return {
    items: [
      {
        kind: "tool",
        tokens: item0Tokens,
        loaded: true,
        resident: true,
        residentTokens: 200,
      },
      retainedUnloaded,
    ],
    freeContext,
    residentCount: unchangedResidents.length,
    residentTokens: unchangedResidents.reduce(
      (sum, item) => sum + item.tokens,
      0,
    ),
    multiplier,
  };
}

test("row rounding drifts inside a fixed-display headroom interval in both representations", () => {
  const baseTokens = 100;
  const explicitHeadroom = calculateScoreRoundingHeadroom(
    makeExplicit(baseTokens),
    0,
  );
  const groupedHeadroom = calculateScoreRoundingHeadroom(
    makeGrouped(baseTokens),
    0,
  );

  assert.deepEqual(explicitHeadroom, {
    status: "finite",
    minimumTokens: 97,
    maximumTokens: 100,
    display: "15.1",
  });
  assert.deepEqual(groupedHeadroom, explicitHeadroom);

  const explicitRowSums = new Set();
  const groupedRowSums = new Set();

  for (
    let tokens = explicitHeadroom.minimumTokens;
    tokens <= explicitHeadroom.maximumTokens;
    tokens += 1
  ) {
    const explicit = makeExplicit(tokens);
    const grouped = makeGrouped(tokens);

    const explicitScore = calculateLoadScore(explicit);
    const groupedScore = calculateLoadScore(grouped);
    const explicitBreakdown = breakdownLoadScore(explicit);
    const groupedBreakdown = breakdownLoadScore(grouped);

    // Authoritative accounting matches across both representations at every step.
    assert.equal(explicitScore.itemCount, 5);
    assert.equal(groupedScore.itemCount, explicitScore.itemCount);
    assert.equal(explicitScore.tokensUsed, tokens + 99 + 306);
    assert.equal(groupedScore.tokensUsed, explicitScore.tokensUsed);
    assert.equal(explicitScore.contextCapacity, 10_000);
    assert.equal(groupedScore.contextCapacity, explicitScore.contextCapacity);
    assert.equal(explicitScore.display, "15.1");
    assert.equal(groupedScore.display, explicitScore.display);
    assert.equal(explicitScore.level, groupedScore.level);

    // Retained unloaded item remains listed as a counted row in both representations.
    assert.equal(explicitBreakdown.rows[1].position, 1);
    assert.equal(explicitBreakdown.rows[1].tokens, 99);
    assert.equal(groupedBreakdown.rows[1].position, 1);
    assert.equal(groupedBreakdown.rows[1].tokens, 99);
    assert.equal(groupedBreakdown.rows.at(-1).position, null);
    assert.equal(groupedBreakdown.rows.at(-1).tokens, 306);

    const explicitResiduals = calculateScoreRoundingResiduals(explicit);
    const groupedResiduals = calculateScoreRoundingResiduals(grouped);
    const explicitIndependent = independentlySumRows(explicit);
    const groupedIndependent = independentlySumRows(grouped);

    assert.deepEqual(explicitResiduals, {
      roundedRowsTenths: explicitIndependent.roundedRowsTenths,
      authoritativeTotalTenths: explicitIndependent.authoritativeTotalTenths,
      differenceTenths: explicitIndependent.differenceTenths,
    });
    assert.deepEqual(groupedResiduals, {
      roundedRowsTenths: groupedIndependent.roundedRowsTenths,
      authoritativeTotalTenths: groupedIndependent.authoritativeTotalTenths,
      differenceTenths: groupedIndependent.differenceTenths,
    });

    // Authoritative tenths stay fixed while row rounding differs by grouping.
    assert.equal(explicitResiduals.authoritativeTotalTenths, 151);
    assert.equal(groupedResiduals.authoritativeTotalTenths, 151);
    assert.equal(
      explicitResiduals.differenceTenths,
      explicitIndependent.roundedRowsTenths - 151,
    );
    assert.equal(
      groupedResiduals.differenceTenths,
      groupedIndependent.roundedRowsTenths - 151,
    );
    // Explicit splits three 3.05 rows (-> 3 * 3.1 = 9.3), grouped combines to 9.15 (-> 9.2).
    assert.equal(
      explicitResiduals.roundedRowsTenths - groupedResiduals.roundedRowsTenths,
      1,
    );

    explicitRowSums.add(explicitResiduals.roundedRowsTenths);
    groupedRowSums.add(groupedResiduals.roundedRowsTenths);
  }

  // Crossing from 97 to 98 shifts row 0 from 2.9 to 3.0 while the display stays 15.1.
  assert.deepEqual([...explicitRowSums], [152, 153]);
  assert.deepEqual([...groupedRowSums], [151, 152]);
});

test("stepping one token beyond either side of the interval changes authoritative display", () => {
  const headroom = calculateScoreRoundingHeadroom(makeExplicit(100), 0);
  assert.equal(headroom.status, "finite");

  const steps = [
    {
      tokens: headroom.minimumTokens - 1,
      expectedDisplay: "15",
      expectedTenths: 150,
    },
    {
      tokens: headroom.maximumTokens + 1,
      expectedDisplay: "15.2",
      expectedTenths: 152,
    },
  ];

  for (const step of steps) {
    const explicit = makeExplicit(step.tokens);
    const grouped = makeGrouped(step.tokens);

    const explicitScore = calculateLoadScore(explicit);
    const groupedScore = calculateLoadScore(grouped);
    assert.equal(explicitScore.contextCapacity, 10_000);
    assert.equal(groupedScore.contextCapacity, 10_000);
    assert.equal(explicitScore.display, step.expectedDisplay);
    assert.equal(groupedScore.display, step.expectedDisplay);
    assert.notEqual(explicitScore.display, headroom.display);
    assert.equal(explicitScore.itemCount, groupedScore.itemCount);
    assert.equal(explicitScore.tokensUsed, groupedScore.tokensUsed);

    const explicitResiduals = calculateScoreRoundingResiduals(explicit);
    const groupedResiduals = calculateScoreRoundingResiduals(grouped);
    const explicitIndependent = independentlySumRows(explicit);
    const groupedIndependent = independentlySumRows(grouped);

    assert.equal(
      explicitResiduals.authoritativeTotalTenths,
      step.expectedTenths,
    );
    assert.equal(
      groupedResiduals.authoritativeTotalTenths,
      step.expectedTenths,
    );
    assert.deepEqual(explicitResiduals, {
      roundedRowsTenths: explicitIndependent.roundedRowsTenths,
      authoritativeTotalTenths: explicitIndependent.authoritativeTotalTenths,
      differenceTenths: explicitIndependent.differenceTenths,
    });
    assert.deepEqual(groupedResiduals, {
      roundedRowsTenths: groupedIndependent.roundedRowsTenths,
      authoritativeTotalTenths: groupedIndependent.authoritativeTotalTenths,
      differenceTenths: groupedIndependent.differenceTenths,
    });
  }
});
