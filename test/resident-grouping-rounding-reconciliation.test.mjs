import test from "node:test";
import assert from "node:assert/strict";
import { breakdownLoadScore } from "../packages/core/src/score-marginal-item-cost.ts";
import { calculateScoreRoundingResiduals } from "../packages/core/src/score-rounding-residuals.ts";

// Independent exact decimal/rational helpers (no floating-point rounding).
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

function expectedForInput(input) {
  const multiplier = input.multiplier ?? 5;
  const residentCount = input.residentCount ?? 0;
  const residentTokens = input.residentTokens ?? 0;

  let capacity = addFractions(
    toFraction(input.freeContext),
    toFraction(residentTokens),
  );
  for (const item of input.items) {
    const present =
      item.inContext !== false &&
      (item.loaded || item.resident || item.inContext) &&
      !(item.kind === "tool" && item.definitionInContext === false);
    if (item.resident && (present || item.residentTokens !== undefined)) {
      capacity = addFractions(
        capacity,
        toFraction(item.residentTokens ?? item.tokens),
      );
    }
  }

  let totalExact = { num: 0n, den: 1n };
  let roundedRowsTenths = 0;

  for (const item of input.items) {
    const present =
      item.inContext !== false &&
      (item.loaded || item.resident || item.inContext) &&
      !(item.kind === "tool" && item.definitionInContext === false);
    if (!present) continue;
    const rowExact = exactRowContribution(1, item.tokens, multiplier, capacity);
    totalExact = addFractions(totalExact, rowExact);
    roundedRowsTenths += roundHalfUpTenths(rowExact);
  }

  if (residentCount > 0) {
    const summaryExact = exactRowContribution(
      residentCount,
      residentTokens,
      multiplier,
      capacity,
    );
    totalExact = addFractions(totalExact, summaryExact);
    roundedRowsTenths += roundHalfUpTenths(summaryExact);
  }

  const authoritativeTotalTenths = roundHalfUpTenths(totalExact);
  return {
    roundedRowsTenths,
    authoritativeTotalTenths,
    differenceTenths: roundedRowsTenths - authoritativeTotalTenths,
    capacity: Number(capacity.num) / Number(capacity.den),
  };
}

function partitionInput({
  explicitResidents,
  omittedResidents,
  newItems,
  freeContext,
  multiplier = 5,
}) {
  const residentCount = omittedResidents.length;
  const residentTokens = omittedResidents.reduce(
    (sum, item) => sum + item.tokens,
    0,
  );
  return {
    items: [...explicitResidents, ...newItems],
    freeContext,
    residentCount,
    residentTokens,
    multiplier,
  };
}

test("collapsing resident skills and tools shifts residuals in both directions at fixed score", () => {
  const residentSkills = [
    { kind: "skill", tokens: 1, loaded: true, resident: true },
    { kind: "skill", tokens: 1, loaded: true, resident: true },
  ];
  const residentTools = [
    { kind: "tool", tokens: 2, loaded: true, resident: true },
    { kind: "tool", tokens: 2, loaded: true, resident: true },
  ];
  const zeroResident = {
    kind: "skill",
    tokens: 0,
    loaded: true,
    resident: true,
  };
  const newItems = [{ kind: "tool", tokens: 900, loaded: true }];
  const freeContext = 9_994;

  const partitions = [
    {
      name: "all residents explicit",
      explicitResidents: [...residentSkills, ...residentTools, zeroResident],
      omittedResidents: [],
      expectedDiff: 0,
      expectedPositions: [0, 1, 2, 3, 4, 5],
    },
    {
      name: "two 1-token skills collapsed (half-up tie upward shift)",
      explicitResidents: [...residentTools, zeroResident],
      omittedResidents: residentSkills,
      expectedDiff: 1,
      expectedPositions: [0, 1, 2, 3, null],
    },
    {
      name: "two 2-token tools collapsed (half-up ties downward shift)",
      explicitResidents: [...residentSkills, zeroResident],
      omittedResidents: residentTools,
      expectedDiff: -1,
      expectedPositions: [0, 1, 2, 3, null],
    },
    {
      name: "only zero-token resident collapsed",
      explicitResidents: [...residentSkills, ...residentTools],
      omittedResidents: [zeroResident],
      expectedDiff: 0,
      expectedPositions: [0, 1, 2, 3, 4, null],
    },
    {
      name: "mixed skill, tool, and zero-token resident collapsed",
      explicitResidents: [residentSkills[0], residentTools[0]],
      omittedResidents: [residentSkills[1], residentTools[1], zeroResident],
      expectedDiff: 0,
      expectedPositions: [0, 1, 2, null],
    },
    {
      name: "all residents collapsed into one summary row",
      explicitResidents: [],
      omittedResidents: [...residentSkills, ...residentTools, zeroResident],
      expectedDiff: 0,
      expectedPositions: [0, null],
    },
  ];

  const seenDiffs = new Map();
  for (const partition of partitions) {
    const input = partitionInput({
      explicitResidents: partition.explicitResidents,
      omittedResidents: partition.omittedResidents,
      newItems,
      freeContext,
    });
    const breakdown = breakdownLoadScore(input);
    const residuals = calculateScoreRoundingResiduals(input);
    const expected = expectedForInput(input);

    assert.equal(breakdown.score.itemCount, 6, partition.name);
    assert.equal(breakdown.score.tokensUsed, 906, partition.name);
    assert.equal(breakdown.score.contextCapacity, 10_000, partition.name);
    assert.equal(breakdown.score.display, "25.7", partition.name);
    assert.equal(breakdown.score.level, "warning", partition.name);

    assert.deepEqual(
      breakdown.rows.map((row) => row.position),
      partition.expectedPositions,
      partition.name,
    );

    // Newly loaded row stays explicit with unchanged contribution across every partition.
    const newRowIndex = partition.explicitResidents.length;
    const newRow = breakdown.rows[newRowIndex];
    assert.equal(newRow.position, newRowIndex, partition.name);
    assert.equal(newRow.tokens, 900, partition.name);
    assert.equal(newRow.itemCountContribution, 0.5, partition.name);
    assert.equal(newRow.totalContribution, 23, partition.name);

    assert.deepEqual(
      residuals,
      {
        roundedRowsTenths: expected.roundedRowsTenths,
        authoritativeTotalTenths: expected.authoritativeTotalTenths,
        differenceTenths: expected.differenceTenths,
      },
      partition.name,
    );
    assert.equal(residuals.authoritativeTotalTenths, 257, partition.name);
    assert.equal(
      residuals.differenceTenths,
      partition.expectedDiff,
      partition.name,
    );
    seenDiffs.set(partition.name, residuals.differenceTenths);
  }

  assert.equal(Math.min(...seenDiffs.values()), -1);
  assert.equal(Math.max(...seenDiffs.values()), 1);
  assert.ok(
    seenDiffs.get("two 1-token skills collapsed (half-up tie upward shift)") >
      seenDiffs.get("all residents explicit"),
  );
  assert.ok(
    seenDiffs.get("two 2-token tools collapsed (half-up ties downward shift)") <
      seenDiffs.get("all residents explicit"),
  );
});

test("zero-token residents keep residuals unchanged when folded into an omitted summary", () => {
  const activeResidents = [
    { kind: "tool", tokens: 2, loaded: true, resident: true },
    { kind: "tool", tokens: 2, loaded: true, resident: true },
  ];
  const zeroResidents = [
    { kind: "skill", tokens: 0, loaded: true, resident: true },
    { kind: "tool", tokens: 0, loaded: true, resident: true },
  ];
  const newItems = [{ kind: "tool", tokens: 100, loaded: true }];
  const freeContext = 9_996;

  const explicitZero = partitionInput({
    explicitResidents: zeroResidents,
    omittedResidents: activeResidents,
    newItems,
    freeContext,
  });
  const collapsedZero = partitionInput({
    explicitResidents: [],
    omittedResidents: [...activeResidents, ...zeroResidents],
    newItems,
    freeContext,
  });

  const explicitResiduals = calculateScoreRoundingResiduals(explicitZero);
  const collapsedResiduals = calculateScoreRoundingResiduals(collapsedZero);
  const explicitExpected = expectedForInput(explicitZero);
  const collapsedExpected = expectedForInput(collapsedZero);

  assert.deepEqual(explicitResiduals, {
    roundedRowsTenths: explicitExpected.roundedRowsTenths,
    authoritativeTotalTenths: explicitExpected.authoritativeTotalTenths,
    differenceTenths: explicitExpected.differenceTenths,
  });
  assert.deepEqual(collapsedResiduals, {
    roundedRowsTenths: collapsedExpected.roundedRowsTenths,
    authoritativeTotalTenths: collapsedExpected.authoritativeTotalTenths,
    differenceTenths: collapsedExpected.differenceTenths,
  });
  assert.equal(
    explicitResiduals.differenceTenths,
    collapsedResiduals.differenceTenths,
  );
  assert.equal(
    explicitResiduals.authoritativeTotalTenths,
    collapsedResiduals.authoritativeTotalTenths,
  );

  const explicitScore = breakdownLoadScore(explicitZero).score;
  const collapsedScore = breakdownLoadScore(collapsedZero).score;
  assert.equal(explicitScore.itemCount, collapsedScore.itemCount);
  assert.equal(explicitScore.tokensUsed, collapsedScore.tokensUsed);
  assert.equal(explicitScore.contextCapacity, collapsedScore.contextCapacity);
  assert.equal(explicitScore.display, collapsedScore.display);
  assert.equal(explicitScore.level, collapsedScore.level);
});

test("reconciles half-up ties with decimal tokens and a custom multiplier", () => {
  // With multiplier 2.3 and capacity 10_000:
  // A 300-token row contributes 0.5 + (100 * 2.3 * 300) / (2 * 10_000) = 3.95 (exact half-tenth).
  const residents = [
    { kind: "tool", tokens: 300, loaded: true, resident: true },
    { kind: "skill", tokens: 300, loaded: true, resident: true },
  ];
  const zeroResident = {
    kind: "tool",
    tokens: 0,
    loaded: true,
    resident: true,
  };
  const newItems = [{ kind: "skill", tokens: 100.5, loaded: true }];
  const freeContext = 9_400;
  const multiplier = 2.3;

  const separate = partitionInput({
    explicitResidents: [...residents, zeroResident],
    omittedResidents: [],
    newItems,
    freeContext,
    multiplier,
  });
  const collapsed = partitionInput({
    explicitResidents: [zeroResident],
    omittedResidents: residents,
    newItems,
    freeContext,
    multiplier,
  });

  const separateBreakdown = breakdownLoadScore(separate);
  const collapsedBreakdown = breakdownLoadScore(collapsed);
  const separateResiduals = calculateScoreRoundingResiduals(separate);
  const collapsedResiduals = calculateScoreRoundingResiduals(collapsed);
  const separateExpected = expectedForInput(separate);
  const collapsedExpected = expectedForInput(collapsed);

  assert.equal(separateBreakdown.score.itemCount, 4);
  assert.equal(collapsedBreakdown.score.itemCount, 4);
  assert.equal(separateBreakdown.score.tokensUsed, 700.5);
  assert.equal(collapsedBreakdown.score.tokensUsed, 700.5);
  assert.equal(separateBreakdown.score.contextCapacity, 10_000);
  assert.equal(collapsedBreakdown.score.contextCapacity, 10_000);
  assert.equal(
    separateBreakdown.score.display,
    collapsedBreakdown.score.display,
  );
  assert.equal(separateBreakdown.score.level, collapsedBreakdown.score.level);

  // Two exact half-tenth ties (3.95 -> 4.0 each) collapse to 7.9 exactly, reducing the residual by 1 tenth.
  assert.deepEqual(separateResiduals, {
    roundedRowsTenths: separateExpected.roundedRowsTenths,
    authoritativeTotalTenths: separateExpected.authoritativeTotalTenths,
    differenceTenths: separateExpected.differenceTenths,
  });
  assert.deepEqual(collapsedResiduals, {
    roundedRowsTenths: collapsedExpected.roundedRowsTenths,
    authoritativeTotalTenths: collapsedExpected.authoritativeTotalTenths,
    differenceTenths: collapsedExpected.differenceTenths,
  });
  assert.equal(
    separateResiduals.differenceTenths - collapsedResiduals.differenceTenths,
    1,
  );

  // Explicit newly loaded row keeps the same position semantics and exact tokens.
  const separateNew = separateBreakdown.rows.at(-1);
  const collapsedNew = collapsedBreakdown.rows[1];
  assert.equal(separateNew.tokens, 100.5);
  assert.equal(collapsedNew.tokens, 100.5);
  assert.equal(collapsedNew.position, 1);
  assert.equal(collapsedBreakdown.rows.at(-1).position, null);
});
