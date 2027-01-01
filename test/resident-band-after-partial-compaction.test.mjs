import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateScoreDisplayCapacityBand } from "../packages/core/src/score-display-capacity-band.ts";
import { compareLoadScoreMultiplierDisplayIntervals } from "../packages/core/src/score-multiplier-display-intervals.ts";

const DEFAULT_MULTIPLIER_SAMPLES = [0, 3.35, 3.36, 5, 7.35, 7.36, 11.35, 11.36];

function atFreeSpace(input, freeContext) {
  return calculateLoadScore({ ...input, freeContext });
}

function assertLedger(score, expected, label) {
  assert.equal(score.itemCount, expected.itemCount, `${label}: itemCount`);
  assert.equal(score.tokensUsed, expected.tokensUsed, `${label}: tokensUsed`);
  assert.equal(
    score.contextCapacity,
    expected.contextCapacity,
    `${label}: contextCapacity`,
  );
}

function assertBandEndpoints(input, band, expected, label) {
  assert.equal(band.status, "bounded", `${label}: band status`);
  assert.ok(
    Number.isSafeInteger(band.lowerCapacity) && band.lowerCapacity > 1,
    `${label}: lowerCapacity must allow a positive adjacent capacity below`,
  );
  assert.ok(
    Number.isSafeInteger(band.upperCapacity) &&
      band.upperCapacity >= band.lowerCapacity,
    `${label}: upperCapacity must be a safe integer >= lowerCapacity`,
  );
  assert.ok(
    band.lowerCapacity <= input.freeContext &&
      input.freeContext <= band.upperCapacity,
    `${label}: current freeContext must fall inside the band`,
  );

  for (const freeSpace of [band.lowerCapacity, band.upperCapacity]) {
    const score = atFreeSpace(input, freeSpace);
    assertLedger(
      score,
      {
        itemCount: expected.itemCount,
        tokensUsed: expected.tokensUsed,
        contextCapacity: freeSpace + expected.measuredResidentTokens,
      },
      `${label}: endpoint freeContext=${freeSpace}`,
    );
    assert.equal(
      score.display,
      band.display,
      `${label}: endpoint freeContext=${freeSpace} display`,
    );
  }

  for (const freeSpace of [band.lowerCapacity - 1, band.upperCapacity + 1]) {
    const score = atFreeSpace(input, freeSpace);
    assertLedger(
      score,
      {
        itemCount: expected.itemCount,
        tokensUsed: expected.tokensUsed,
        contextCapacity: freeSpace + expected.measuredResidentTokens,
      },
      `${label}: adjacent freeContext=${freeSpace}`,
    );
    assert.notEqual(
      score.display,
      band.display,
      `${label}: adjacent freeContext=${freeSpace} must leave the display band`,
    );
  }
}

test("display capacity band and multiplier intervals stay invariant as unchanged residents move one at a time", () => {
  const fixedItems = [
    {
      kind: "skill",
      tokens: 900,
      loaded: true,
      resident: true,
      residentTokens: 300,
    },
    {
      kind: "tool",
      tokens: 250,
      loaded: false,
      inContext: true,
      resident: true,
      residentTokens: 250,
    },
    {
      kind: "tool",
      tokens: 450,
      loaded: true,
    },
  ];
  const unchangedResidents = [
    { kind: "tool", tokens: 300, loaded: true, resident: true },
    { kind: "tool", tokens: 0, loaded: true, resident: true },
    { kind: "skill", tokens: 200, loaded: true, resident: true },
    { kind: "tool", tokens: 0, loaded: true, resident: true },
    { kind: "tool", tokens: 400, loaded: true, resident: true },
  ];

  const freeContext = 18_550;
  const expectedItemCount = 8;
  const expectedTokensUsed = 2_500;
  const expectedMeasuredResidentTokens = 1_450;
  const expectedCapacity = freeContext + expectedMeasuredResidentTokens;

  const baselineInput = {
    items: [...fixedItems, ...unchangedResidents],
    freeContext,
  };
  const baselineScore = calculateLoadScore(baselineInput);
  assertLedger(
    baselineScore,
    {
      itemCount: expectedItemCount,
      tokensUsed: expectedTokensUsed,
      contextCapacity: expectedCapacity,
    },
    "baseline (summary omitted)",
  );
  assert.equal(baselineScore.display, "35.3");
  assert.equal(baselineScore.level, "warning");

  const baselineBand = calculateScoreDisplayCapacityBand(baselineInput);
  assert.deepEqual(baselineBand, {
    status: "bounded",
    display: "35.3",
    lowerCapacity: 18_487,
    upperCapacity: 18_550,
  });
  assertBandEndpoints(
    baselineInput,
    baselineBand,
    {
      itemCount: expectedItemCount,
      tokensUsed: expectedTokensUsed,
      measuredResidentTokens: expectedMeasuredResidentTokens,
    },
    "baseline (summary omitted)",
  );

  const baselineIntervals = compareLoadScoreMultiplierDisplayIntervals(
    baselineInput,
    DEFAULT_MULTIPLIER_SAMPLES,
  );
  assert.deepEqual(baselineIntervals.unknownMultipliers, []);
  assert.deepEqual(
    baselineIntervals.levels.map(({ level, multipliers }) => [
      level,
      multipliers,
    ]),
    [
      ["good", [0, 3.35]],
      ["warning", [3.36, 5, 7.35]],
      ["slow-down", [7.36, 11.35]],
      ["strong-warning", [11.36]],
    ],
  );

  // Move unchanged residents one at a time from explicit rows into the summary.
  for (
    let foldedCount = 0;
    foldedCount <= unchangedResidents.length;
    foldedCount += 1
  ) {
    const explicitUnchanged = unchangedResidents.slice(foldedCount);
    const folded = unchangedResidents.slice(0, foldedCount);
    const foldedTokens = folded.reduce((sum, item) => sum + item.tokens, 0);
    const input = {
      items: [...fixedItems, ...explicitUnchanged],
      freeContext,
      residentCount: foldedCount,
      residentTokens: foldedTokens,
    };
    const label = `folded=${foldedCount} (${foldedTokens} resident tokens)`;
    const score = calculateLoadScore(input);
    assertLedger(
      score,
      {
        itemCount: expectedItemCount,
        tokensUsed: expectedTokensUsed,
        contextCapacity: expectedCapacity,
      },
      label,
    );
    assert.equal(score.display, baselineScore.display, `${label}: display`);
    assert.equal(score.level, baselineScore.level, `${label}: level`);

    const band = calculateScoreDisplayCapacityBand(input);
    assert.deepEqual(band, baselineBand, `${label}: capacity band`);
    assertBandEndpoints(
      input,
      band,
      {
        itemCount: expectedItemCount,
        tokensUsed: expectedTokensUsed,
        measuredResidentTokens: expectedMeasuredResidentTokens,
      },
      label,
    );

    const intervals = compareLoadScoreMultiplierDisplayIntervals(
      input,
      DEFAULT_MULTIPLIER_SAMPLES,
    );
    assert.deepEqual(
      intervals,
      baselineIntervals,
      `${label}: multiplier intervals`,
    );
  }

  // Move unchanged residents one at a time back from summary into explicit rows,
  // starting from the zero-token items first so residentCount > 0 with 0 tokens
  // and mixed partial folds are both exercised.
  const reverseOrder = [
    unchangedResidents[1],
    unchangedResidents[3],
    unchangedResidents[0],
    unchangedResidents[2],
    unchangedResidents[4],
  ];
  for (let restored = 0; restored <= reverseOrder.length; restored += 1) {
    const explicitUnchanged = reverseOrder.slice(0, restored);
    const folded = reverseOrder.slice(restored);
    const foldedTokens = folded.reduce((sum, item) => sum + item.tokens, 0);
    const input = {
      items: [...fixedItems, ...explicitUnchanged],
      freeContext,
      residentCount: folded.length,
      residentTokens: foldedTokens,
    };
    const label = `restored=${restored} (summary=${folded.length}/${foldedTokens})`;
    assertLedger(
      calculateLoadScore(input),
      {
        itemCount: expectedItemCount,
        tokensUsed: expectedTokensUsed,
        contextCapacity: expectedCapacity,
      },
      label,
    );
    assert.deepEqual(
      calculateScoreDisplayCapacityBand(input),
      baselineBand,
      `${label}: capacity band`,
    );
    assert.deepEqual(
      compareLoadScoreMultiplierDisplayIntervals(
        input,
        DEFAULT_MULTIPLIER_SAMPLES,
      ),
      baselineIntervals,
      `${label}: multiplier intervals`,
    );
  }
});

test("zero-token-only resident folding preserves count, capacity, band, and multiplier samples", () => {
  const fixedItems = [
    {
      kind: "skill",
      tokens: 600,
      loaded: true,
      resident: true,
      residentTokens: 200,
    },
    {
      kind: "tool",
      tokens: 150,
      loaded: false,
      inContext: true,
      resident: true,
      residentTokens: 150,
    },
    {
      kind: "tool",
      tokens: 0,
      loaded: false,
      inContext: false,
      resident: true,
      residentTokens: 180,
    },
  ];
  const zeroTokenResidents = [
    { kind: "tool", tokens: 0, loaded: true, resident: true },
    { kind: "skill", tokens: 0, loaded: true, resident: true },
    { kind: "tool", tokens: 0, loaded: true, resident: true },
  ];

  const freeContext = 9_470;
  const expectedItemCount = 5;
  const expectedTokensUsed = 750;
  const expectedMeasuredResidentTokens = 530;
  const expectedCapacity = freeContext + expectedMeasuredResidentTokens;
  const samples = [0, 1, 2, 5, 10, 20];

  const baselineInput = {
    items: [...fixedItems, ...zeroTokenResidents],
    freeContext,
    multiplier: 2,
  };
  const baselineBand = calculateScoreDisplayCapacityBand(baselineInput);
  const baselineIntervals = compareLoadScoreMultiplierDisplayIntervals(
    baselineInput,
    samples,
  );
  assertBandEndpoints(
    baselineInput,
    baselineBand,
    {
      itemCount: expectedItemCount,
      tokensUsed: expectedTokensUsed,
      measuredResidentTokens: expectedMeasuredResidentTokens,
    },
    "zero-token baseline",
  );

  for (
    let foldedCount = 1;
    foldedCount <= zeroTokenResidents.length;
    foldedCount += 1
  ) {
    const input = {
      items: [...fixedItems, ...zeroTokenResidents.slice(foldedCount)],
      freeContext,
      residentCount: foldedCount,
      residentTokens: 0,
      multiplier: 2,
    };
    const label = `zero-token folded=${foldedCount}`;
    const score = calculateLoadScore(input);
    assertLedger(
      score,
      {
        itemCount: expectedItemCount,
        tokensUsed: expectedTokensUsed,
        contextCapacity: expectedCapacity,
      },
      label,
    );
    const band = calculateScoreDisplayCapacityBand(input);
    assert.deepEqual(band, baselineBand, `${label}: capacity band`);
    assertBandEndpoints(
      input,
      band,
      {
        itemCount: expectedItemCount,
        tokensUsed: expectedTokensUsed,
        measuredResidentTokens: expectedMeasuredResidentTokens,
      },
      label,
    );
    assert.deepEqual(
      compareLoadScoreMultiplierDisplayIntervals(input, samples),
      baselineIntervals,
      `${label}: multiplier intervals`,
    );
  }
});

test("rejects residentTokens > 0 when residentCount is 0", () => {
  const input = {
    items: [
      {
        kind: "skill",
        tokens: 900,
        loaded: true,
        resident: true,
        residentTokens: 300,
      },
    ],
    freeContext: 10_000,
    residentCount: 0,
    residentTokens: 300,
  };
  assert.throws(() => calculateLoadScore(input), RangeError);
  assert.throws(() => calculateScoreDisplayCapacityBand(input), RangeError);
  assert.throws(
    () => compareLoadScoreMultiplierDisplayIntervals(input, [0, 5]),
    RangeError,
  );
});
