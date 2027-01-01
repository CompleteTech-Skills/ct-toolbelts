import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { explainLoadScore } from "../packages/core/src/score-component-breakdown.ts";
import { calculateScoreRoundingResiduals } from "../packages/core/src/score-rounding-residuals.ts";

const loadedTools = (tokensList) =>
  tokensList.map((tokens) => ({
    kind: "tool",
    tokens,
    loaded: true,
  }));

/**
 * Independently compute exact half-up rounded tenths using pure BigInt
 * arithmetic over integer counts, tokens, capacity, and multiplier.
 *
 *   rawScore = (count + multiplier * 100 * tokens / capacity) / 2
 *   tenths   = floor((20 * num + den) / (2 * den))
 */
function exactTenths(count, tokens, capacity, multiplier = 5) {
  const num =
    BigInt(count) * BigInt(capacity) +
    100n * BigInt(multiplier) * BigInt(tokens);
  const den = 2n * BigInt(capacity);
  return (20n * num + den) / (2n * den);
}

function formatTenths(tenths) {
  const fractional = tenths % 10n;
  return `${tenths / 10n}${fractional ? `.${fractional}` : ""}`;
}

function displayToTenths(display) {
  const [whole, fractional = "0"] = display.split(".");
  return BigInt(whole) * 10n + BigInt(fractional);
}

function levelFromTenths(tenths) {
  if (tenths >= 750n) return "strong-warning";
  if (tenths >= 500n) return "slow-down";
  if (tenths >= 250n) return "warning";
  return "good";
}

function countedItems(input) {
  return input.items.filter(
    (item) =>
      item.inContext !== false &&
      (item.loaded || item.resident || item.inContext) &&
      !(item.kind === "tool" && item.definitionInContext === false),
  );
}

function expectedCapacity(input) {
  if (input.freeContext !== undefined) {
    let resident = input.residentTokens ?? 0;
    for (const item of input.items) {
      const present =
        item.inContext !== false &&
        (item.loaded || item.resident || item.inContext) &&
        !(item.kind === "tool" && item.definitionInContext === false);
      if (item.resident && (present || item.residentTokens !== undefined)) {
        resident += item.residentTokens ?? item.tokens;
      }
    }
    return input.freeContext + resident;
  }
  return input.totalContext ?? null;
}

function assertClose(actual, expected, label) {
  assert.ok(
    Number.isFinite(actual) &&
      Math.abs(actual - expected) <= Math.max(1, Math.abs(expected)) * 1e-12,
    `${label}: expected ${actual} to be close to ${expected}`,
  );
}

function assertReconciled(input, label) {
  const before = structuredClone(input);
  const score = calculateLoadScore(input);
  const explained = explainLoadScore(input);
  const residuals = calculateScoreRoundingResiduals(input);
  assert.deepEqual(input, before, `${label}: input must not be mutated`);

  assert.deepEqual(
    explained.score,
    score,
    `${label}: explainLoadScore.score matches calculateLoadScore`,
  );
  assert.equal(
    explained.tokensUsed,
    score.tokensUsed,
    `${label}: explainLoadScore.tokensUsed`,
  );
  assert.equal(
    explained.contextCapacity,
    score.contextCapacity,
    `${label}: explainLoadScore.contextCapacity`,
  );
  assert.equal(
    explained.percentUsed,
    score.percentUsed,
    `${label}: explainLoadScore.percentUsed`,
  );
  assert.equal(
    explained.itemCountContribution,
    score.itemCount / 2,
    `${label}: explainLoadScore.itemCountContribution`,
  );

  const multiplier = input.multiplier ?? 5;
  const capacity = expectedCapacity(input);
  const active = countedItems(input);
  const unlistedCount = input.residentCount ?? 0;
  const unlistedTokens = input.residentTokens ?? 0;
  const totalCount = active.length + unlistedCount;
  const totalTokens =
    active.reduce((sum, item) => sum + item.tokens, 0) + unlistedTokens;

  assert.equal(score.itemCount, totalCount, `${label}: itemCount`);
  assert.equal(score.tokensUsed, totalTokens, `${label}: tokensUsed`);
  assert.equal(score.contextCapacity, capacity, `${label}: contextCapacity`);

  if (capacity === null || capacity === 0) {
    assert.equal(score.percentUsed, null, `${label}: unknown percentUsed`);
    assert.equal(score.rawScore, null, `${label}: unknown rawScore`);
    assert.equal(score.display, "unknown", `${label}: unknown display`);
    assert.equal(score.level, null, `${label}: unknown level`);
    assert.equal(
      explained.contextContribution,
      null,
      `${label}: unknown contextContribution`,
    );
    assert.deepEqual(
      residuals,
      {
        roundedRowsTenths: null,
        authoritativeTotalTenths: null,
        differenceTenths: null,
      },
      `${label}: unknown residuals`,
    );
    return { score, explained, residuals, expectedTotalTenths: null };
  }

  const expectedTotalTenths = exactTenths(
    totalCount,
    totalTokens,
    capacity,
    multiplier,
  );
  let expectedRowsTenths = active.reduce(
    (sum, item) => sum + exactTenths(1, item.tokens, capacity, multiplier),
    0n,
  );
  if (unlistedCount > 0) {
    expectedRowsTenths += exactTenths(
      unlistedCount,
      unlistedTokens,
      capacity,
      multiplier,
    );
  }
  const expectedDiffTenths = expectedRowsTenths - expectedTotalTenths;
  const expectedDisplay = formatTenths(expectedTotalTenths);
  const expectedLevel = levelFromTenths(expectedTotalTenths);

  assert.equal(score.display, expectedDisplay, `${label}: display`);
  assert.equal(
    displayToTenths(score.display),
    expectedTotalTenths,
    `${label}: displayed tenths`,
  );
  assert.equal(score.level, expectedLevel, `${label}: level follows total`);
  assertClose(
    explained.contextContribution,
    ((totalTokens / capacity) * 100 * multiplier) / 2,
    `${label}: contextContribution`,
  );
  assertClose(
    explained.itemCountContribution + explained.contextContribution,
    score.rawScore,
    `${label}: explained terms sum to rawScore`,
  );

  assert.deepEqual(
    residuals,
    {
      roundedRowsTenths: Number(expectedRowsTenths),
      authoritativeTotalTenths: Number(expectedTotalTenths),
      differenceTenths: Number(expectedDiffTenths),
    },
    `${label}: exact residuals`,
  );
  assert.equal(
    residuals.roundedRowsTenths - residuals.differenceTenths,
    residuals.authoritativeTotalTenths,
    `${label}: residual reconciles rows to displayed total`,
  );

  return { score, explained, residuals, expectedTotalTenths };
}

test("repartitioning the five documented examples changes row residuals without changing scores", () => {
  const cases = [
    {
      name: "20x900 in 1M total",
      context: { totalContext: 1_000_000 },
      uniformTokens: Array(20).fill(900),
      repartitionedTokens: [1090, ...Array(19).fill(890)],
      expectedUniform: { raw: 14.5, auth: 145, rows: 140, diff: -5 },
      expectedRepartitioned: { rows: 141, diff: -4 },
    },
    {
      name: "20x300 in 200k total",
      context: { totalContext: 200_000 },
      uniformTokens: Array(20).fill(300),
      repartitionedTokens: [490, ...Array(19).fill(290)],
      expectedUniform: { raw: 17.5, auth: 175, rows: 180, diff: 5 },
      expectedRepartitioned: { rows: 182, diff: 7 },
    },
    {
      name: "20x900 in 200k total",
      context: { totalContext: 200_000 },
      uniformTokens: Array(20).fill(900),
      repartitionedTokens: [1090, ...Array(19).fill(890)],
      expectedUniform: { raw: 32.5, auth: 325, rows: 320, diff: -5 },
      expectedRepartitioned: { rows: 323, diff: -2 },
    },
    {
      name: "20x300 in 32k free",
      context: { freeContext: 32_000 },
      uniformTokens: Array(20).fill(300),
      repartitionedTokens: [319, ...Array(19).fill(299)],
      expectedUniform: { raw: 56.875, auth: 569, rows: 560, diff: -9 },
      expectedRepartitioned: { rows: 562, diff: -7 },
    },
    {
      name: "20x900 in 60k free",
      context: { freeContext: 60_000 },
      uniformTokens: Array(20).fill(900),
      repartitionedTokens: [919, ...Array(19).fill(899)],
      expectedUniform: { raw: 85, auth: 850, rows: 860, diff: 10 },
      expectedRepartitioned: { rows: 841, diff: -9 },
    },
  ];

  for (const example of cases) {
    const uniformInput = {
      items: loadedTools(example.uniformTokens),
      ...example.context,
    };
    const repartitionedInput = {
      items: loadedTools(example.repartitionedTokens),
      ...example.context,
    };

    const uniform = assertReconciled(uniformInput, `${example.name} (uniform)`);
    const repartitioned = assertReconciled(
      repartitionedInput,
      `${example.name} (repartitioned)`,
    );

    assert.equal(uniform.score.rawScore, example.expectedUniform.raw);
    assert.deepEqual(uniform.residuals, {
      roundedRowsTenths: example.expectedUniform.rows,
      authoritativeTotalTenths: example.expectedUniform.auth,
      differenceTenths: example.expectedUniform.diff,
    });
    assert.deepEqual(repartitioned.residuals, {
      roundedRowsTenths: example.expectedRepartitioned.rows,
      authoritativeTotalTenths: example.expectedUniform.auth,
      differenceTenths: example.expectedRepartitioned.diff,
    });

    assert.notEqual(
      repartitioned.residuals.differenceTenths,
      uniform.residuals.differenceTenths,
      `${example.name}: redistribution must change row discrepancy`,
    );
    assert.deepEqual(
      repartitioned.score,
      uniform.score,
      `${example.name}: redistribution must not change overall score`,
    );
    assert.deepEqual(
      repartitioned.explained,
      uniform.explained,
      `${example.name}: redistribution must not change score explanation`,
    );
  }
});

test("small integer loads around each threshold match exact tenths with positive and negative residuals", () => {
  const cases = [
    // Warning threshold: 25.0 (250 tenths)
    {
      name: "below 25 with positive residual crossing to warning",
      items: loadedTools([1, 382]),
      totalContext: 4_000,
      expectedTotal: 249,
      expectedRows: 250,
      expectedDiff: 1,
      expectedLevel: "good",
      rowSuggestedLevel: "warning",
    },
    {
      name: "below 25 with negative residual staying good",
      items: loadedTools([7, 375]),
      totalContext: 4_000,
      expectedTotal: 249,
      expectedRows: 248,
      expectedDiff: -1,
      expectedLevel: "good",
      rowSuggestedLevel: "good",
    },
    {
      name: "at 25 with positive residual staying warning",
      items: loadedTools([1, 95]),
      totalContext: 1_000,
      expectedTotal: 250,
      expectedRows: 251,
      expectedDiff: 1,
      expectedLevel: "warning",
      rowSuggestedLevel: "warning",
    },
    {
      name: "at 25 with negative residual dropping below warning",
      items: loadedTools([1, 957]),
      totalContext: 10_000,
      expectedTotal: 250,
      expectedRows: 249,
      expectedDiff: -1,
      expectedLevel: "warning",
      rowSuggestedLevel: "good",
    },
    // Slow-down threshold: 50.0 (500 tenths)
    {
      name: "below 50 with positive residual crossing to slow-down",
      items: loadedTools([1, 782]),
      totalContext: 4_000,
      expectedTotal: 499,
      expectedRows: 500,
      expectedDiff: 1,
      expectedLevel: "warning",
      rowSuggestedLevel: "slow-down",
    },
    {
      name: "below 50 with negative residual staying warning",
      items: loadedTools([7, 775]),
      totalContext: 4_000,
      expectedTotal: 499,
      expectedRows: 498,
      expectedDiff: -1,
      expectedLevel: "warning",
      rowSuggestedLevel: "warning",
    },
    {
      name: "at 50 with positive residual staying slow-down",
      items: loadedTools([1, 195]),
      totalContext: 1_000,
      expectedTotal: 500,
      expectedRows: 501,
      expectedDiff: 1,
      expectedLevel: "slow-down",
      rowSuggestedLevel: "slow-down",
    },
    {
      name: "at 50 with negative residual dropping below slow-down",
      items: loadedTools([1, 1957]),
      totalContext: 10_000,
      expectedTotal: 500,
      expectedRows: 499,
      expectedDiff: -1,
      expectedLevel: "slow-down",
      rowSuggestedLevel: "warning",
    },
    // Strong-warning threshold: 75.0 (750 tenths)
    {
      name: "below 75 with positive residual crossing to strong-warning",
      items: loadedTools([1, 1182]),
      totalContext: 4_000,
      expectedTotal: 749,
      expectedRows: 750,
      expectedDiff: 1,
      expectedLevel: "slow-down",
      rowSuggestedLevel: "strong-warning",
    },
    {
      name: "below 75 with negative residual staying slow-down",
      items: loadedTools([7, 1175]),
      totalContext: 4_000,
      expectedTotal: 749,
      expectedRows: 748,
      expectedDiff: -1,
      expectedLevel: "slow-down",
      rowSuggestedLevel: "slow-down",
    },
    {
      name: "at 75 with positive residual staying strong-warning",
      items: loadedTools([1, 295]),
      totalContext: 1_000,
      expectedTotal: 750,
      expectedRows: 751,
      expectedDiff: 1,
      expectedLevel: "strong-warning",
      rowSuggestedLevel: "strong-warning",
    },
    {
      name: "at 75 with negative residual dropping below strong-warning",
      items: loadedTools([1, 2957]),
      totalContext: 10_000,
      expectedTotal: 750,
      expectedRows: 749,
      expectedDiff: -1,
      expectedLevel: "strong-warning",
      rowSuggestedLevel: "slow-down",
    },
  ];

  for (const c of cases) {
    const input = { items: c.items, totalContext: c.totalContext };
    const { score, residuals } = assertReconciled(input, c.name);
    assert.equal(residuals.authoritativeTotalTenths, c.expectedTotal, c.name);
    assert.equal(residuals.roundedRowsTenths, c.expectedRows, c.name);
    assert.equal(residuals.differenceTenths, c.expectedDiff, c.name);
    assert.equal(score.level, c.expectedLevel, c.name);
    assert.equal(
      levelFromTenths(BigInt(residuals.roundedRowsTenths)),
      c.rowSuggestedLevel,
      `${c.name}: row-sum suggested level`,
    );
  }
});

test("hidden definitions are excluded while retained text keeps counting across level boundaries", () => {
  const belowWithHiddenAndRetained = {
    items: [
      { kind: "tool", tokens: 1, loaded: true },
      { kind: "skill", tokens: 382, loaded: false, inContext: true },
      {
        kind: "tool",
        tokens: 900,
        loaded: true,
        definitionInContext: false,
      },
      {
        kind: "tool",
        tokens: 400,
        loaded: false,
        resident: true,
        definitionInContext: false,
      },
      { kind: "skill", tokens: 200, loaded: false },
    ],
    totalContext: 4_000,
  };
  const below = assertReconciled(
    belowWithHiddenAndRetained,
    "below 25 with hidden definitions and retained text",
  );
  assert.equal(below.score.itemCount, 2);
  assert.equal(below.score.tokensUsed, 383);
  assert.equal(below.score.display, "24.9");
  assert.equal(below.score.level, "good");
  assert.equal(below.residuals.roundedRowsTenths, 250);
  assert.equal(below.residuals.differenceTenths, 1);

  const atWithHiddenAndRetained = {
    items: [
      { kind: "tool", tokens: 1, loaded: true },
      { kind: "skill", tokens: 957, loaded: false, inContext: true },
      {
        kind: "tool",
        tokens: 250,
        loaded: true,
        definitionInContext: false,
      },
      { kind: "tool", tokens: 100, loaded: false, inContext: false },
    ],
    totalContext: 10_000,
  };
  const at = assertReconciled(
    atWithHiddenAndRetained,
    "at 25 with hidden definitions and retained text",
  );
  assert.equal(at.score.itemCount, 2);
  assert.equal(at.score.tokensUsed, 958);
  assert.equal(at.score.display, "25");
  assert.equal(at.score.level, "warning");
  assert.equal(at.residuals.roundedRowsTenths, 249);
  assert.equal(at.residuals.differenceTenths, -1);

  const freeSpaceWithResident = {
    items: [
      { kind: "tool", tokens: 1, loaded: true },
      { kind: "skill", tokens: 382, loaded: false, resident: true },
      {
        kind: "tool",
        tokens: 500,
        loaded: true,
        resident: true,
        definitionInContext: false,
      },
    ],
    freeContext: 3_618,
  };
  const freeResult = assertReconciled(
    freeSpaceWithResident,
    "freeContext with resident retained text and hidden resident definition",
  );
  assert.equal(freeResult.score.contextCapacity, 4_000);
  assert.equal(freeResult.score.display, "24.9");
  assert.equal(freeResult.score.level, "good");
  assert.equal(freeResult.residuals.roundedRowsTenths, 250);
  assert.equal(freeResult.residuals.differenceTenths, 1);
});

test("unknown or zero capacity returns null residuals and explanation context term", () => {
  const cases = [
    {
      name: "omitted capacity",
      input: {
        items: [
          { kind: "tool", tokens: 100, loaded: true },
          { kind: "skill", tokens: 50, loaded: false, inContext: true },
          {
            kind: "tool",
            tokens: 900,
            loaded: true,
            definitionInContext: false,
          },
        ],
      },
      expectedCount: 2,
      expectedTokens: 150,
    },
    {
      name: "zero totalContext",
      input: {
        items: loadedTools([1, 382]),
        totalContext: 0,
      },
      expectedCount: 2,
      expectedTokens: 383,
    },
    {
      name: "zero freeContext with no residents",
      input: {
        items: loadedTools([1, 382]),
        freeContext: 0,
      },
      expectedCount: 2,
      expectedTokens: 383,
    },
  ];

  for (const c of cases) {
    const { score, explained, residuals } = assertReconciled(c.input, c.name);
    assert.equal(score.itemCount, c.expectedCount, c.name);
    assert.equal(score.tokensUsed, c.expectedTokens, c.name);
    assert.equal(explained.itemCountContribution, c.expectedCount / 2, c.name);
    assert.equal(explained.contextContribution, null, c.name);
    assert.deepEqual(
      residuals,
      {
        roundedRowsTenths: null,
        authoritativeTotalTenths: null,
        differenceTenths: null,
      },
      c.name,
    );
  }
});

test("omitted residents count as one summary row in residual reconciliation", () => {
  const input = {
    items: [{ kind: "tool", tokens: 1, loaded: true }],
    totalContext: 4_000,
    residentTokens: 382,
    residentCount: 1,
  };
  const { score, residuals } = assertReconciled(
    input,
    "single omitted resident at 25 boundary",
  );
  assert.equal(score.display, "24.9");
  assert.equal(score.level, "good");
  assert.equal(residuals.roundedRowsTenths, 250);
  assert.equal(residuals.differenceTenths, 1);
});
