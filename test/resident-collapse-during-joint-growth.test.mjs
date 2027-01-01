import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateScoreJointExpansion } from "../packages/core/src/score-joint-expansion.ts";

function buildInputs(entries, freeContext, foldIds) {
  const fullInput = {
    items: entries.map(({ item }) => ({ ...item })),
    freeContext,
  };
  const folded = entries.filter(({ id }) => foldIds.has(id));
  const kept = entries.filter(({ id }) => !foldIds.has(id));
  const foldedInput = {
    items: kept.map(({ item }) => ({ ...item })),
    freeContext,
    residentCount: folded.length,
    residentTokens: folded.reduce(
      (sum, { item }) => sum + (item.residentTokens ?? item.tokens),
      0,
    ),
  };
  return { fullInput, foldedInput, keptEntries: kept };
}

function mapExpansions(entries, plan) {
  const indexById = new Map(entries.map(({ id }, index) => [id, index]));
  return plan.map(({ id, additionalTokens }) => {
    const itemIndex = indexById.get(id);
    assert.notEqual(itemIndex, undefined, `missing item id: ${id}`);
    return { itemIndex, additionalTokens };
  });
}

function normalizeResult(result, entries) {
  const idAt = (index) => entries[index].id;
  return {
    baseline: result.baseline,
    steps: result.steps.map((step) => ({
      step: step.step,
      itemId: idAt(step.itemIndex),
      additionalTokens: step.additionalTokens,
      score: step.score,
    })),
    finalScore: result.finalScore,
    firstCrossing:
      result.firstCrossing === null
        ? null
        : {
            step: result.firstCrossing.step,
            itemId: idAt(result.firstCrossing.itemIndex),
            from: result.firstCrossing.from,
            to: result.firstCrossing.to,
            score: result.firstCrossing.score,
          },
  };
}

function assertScoreTotals(score, expected, label) {
  assert.equal(score.contextCapacity, expected.capacity, `${label}: capacity`);
  assert.equal(score.itemCount, expected.count, `${label}: count`);
  assert.equal(score.tokensUsed, expected.tokens, `${label}: tokens`);
  assert.equal(score.display, expected.display, `${label}: display`);
  assert.equal(score.level, expected.level, `${label}: level`);
}

function assertMatchesExpected(
  entries,
  freeContext,
  foldIds,
  plan,
  expectedBaseline,
  expectedSteps,
  expectedCrossing,
) {
  const { fullInput, foldedInput, keptEntries } = buildInputs(
    entries,
    freeContext,
    foldIds,
  );
  const fullExpansions = mapExpansions(entries, plan);
  const foldedExpansions = mapExpansions(keptEntries, plan);

  // Confirm step indices actually shifted for the folded representation.
  assert.notDeepEqual(
    foldedExpansions.map(({ itemIndex }) => itemIndex),
    fullExpansions.map(({ itemIndex }) => itemIndex),
  );

  const fullResult = calculateScoreJointExpansion(fullInput, fullExpansions);
  const foldedResult = calculateScoreJointExpansion(
    foldedInput,
    foldedExpansions,
  );

  // Baseline matches standalone calculateLoadScore on both representations.
  assert.deepEqual(fullResult.baseline, calculateLoadScore(fullInput));
  assert.deepEqual(foldedResult.baseline, calculateLoadScore(foldedInput));

  const fullMapped = normalizeResult(fullResult, entries);
  const foldedMapped = normalizeResult(foldedResult, keptEntries);
  assert.deepEqual(foldedMapped, fullMapped);

  assertScoreTotals(fullMapped.baseline, expectedBaseline, "baseline");
  assert.equal(fullMapped.steps.length, expectedSteps.length);
  for (let i = 0; i < expectedSteps.length; i += 1) {
    const step = fullMapped.steps[i];
    const expected = expectedSteps[i];
    assert.equal(step.step, i + 1);
    assert.equal(step.itemId, expected.itemId);
    assert.equal(step.additionalTokens, expected.additionalTokens);
    assertScoreTotals(step.score, expected, `step ${i + 1}`);
  }
  assert.deepEqual(fullMapped.finalScore, fullMapped.steps.at(-1).score);

  if (expectedCrossing === null) {
    assert.equal(fullMapped.firstCrossing, null);
  } else {
    assert.equal(fullMapped.firstCrossing.step, expectedCrossing.step);
    assert.equal(fullMapped.firstCrossing.itemId, expectedCrossing.itemId);
    assert.equal(fullMapped.firstCrossing.from, expectedCrossing.from);
    assert.equal(fullMapped.firstCrossing.to, expectedCrossing.to);
    assertScoreTotals(
      fullMapped.firstCrossing.score,
      expectedSteps[expectedCrossing.step - 1],
      "firstCrossing",
    );
  }
}

test("folding unchanged residents matches listed items across joint expansions and a new measurement", () => {
  // Snapshot 1: freeContext = 17_700
  // Measured residents: retained-skill (600) + res-tool-a (400) + res-tool-b (500)
  //   + res-tool-c (500) + growing-skill resident portion (300) = 2_300.
  // contextCapacity = 17_700 + 2_300 = 20_000.
  // Counted items = 7 (hidden-tool has definitionInContext: false).
  // Baseline tokens = 600 + 400 + 500 + 500 + 800 + 200 + 100 = 3_100.
  const snapshot1Entries = [
    {
      id: "retained-skill",
      item: {
        kind: "skill",
        tokens: 600,
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 600,
      },
    },
    {
      id: "res-tool-a",
      item: {
        kind: "tool",
        tokens: 400,
        loaded: true,
        resident: true,
        residentTokens: 400,
      },
    },
    {
      id: "res-tool-b",
      item: {
        kind: "tool",
        tokens: 500,
        loaded: true,
        resident: true,
        residentTokens: 500,
      },
    },
    {
      id: "res-tool-c",
      item: {
        kind: "tool",
        tokens: 500,
        loaded: true,
        resident: true,
        residentTokens: 500,
      },
    },
    {
      id: "growing-skill",
      item: {
        kind: "skill",
        tokens: 800,
        loaded: true,
        resident: true,
        residentTokens: 300,
      },
    },
    {
      id: "new-tool",
      item: { kind: "tool", tokens: 200, loaded: true },
    },
    {
      id: "hidden-tool",
      item: {
        kind: "tool",
        tokens: 999,
        loaded: true,
        definitionInContext: false,
      },
    },
    {
      id: "after-tool",
      item: { kind: "tool", tokens: 100, loaded: true },
    },
  ];
  const snapshot1Fold = new Set([
    "retained-skill",
    "res-tool-a",
    "res-tool-b",
    "res-tool-c",
  ]);
  const snapshot1Plan = [
    { id: "growing-skill", additionalTokens: 600 },
    { id: "new-tool", additionalTokens: 20 },
    { id: "after-tool", additionalTokens: 2_000 },
  ];

  // Hand totals (default multiplier = 5, capacity = 20_000, count = 7):
  // - baseline: 3_100 -> 15.5% -> (7 + 77.5) / 2 = 42.25 -> "42.3" (warning)
  // - step 1:   3_700 -> 18.5% -> (7 + 92.5) / 2 = 49.75 -> "49.8" (warning)
  // - step 2:   3_720 -> 18.6% -> (7 + 93.0) / 2 = 50.0  -> "50"   (slow-down)
  // - step 3:   5_720 -> 28.6% -> (7 + 143)  / 2 = 75.0  -> "75"   (strong-warning)
  assertMatchesExpected(
    snapshot1Entries,
    17_700,
    snapshot1Fold,
    snapshot1Plan,
    {
      capacity: 20_000,
      count: 7,
      tokens: 3_100,
      display: "42.3",
      level: "warning",
    },
    [
      {
        itemId: "growing-skill",
        additionalTokens: 600,
        capacity: 20_000,
        count: 7,
        tokens: 3_700,
        display: "49.8",
        level: "warning",
      },
      {
        itemId: "new-tool",
        additionalTokens: 20,
        capacity: 20_000,
        count: 7,
        tokens: 3_720,
        display: "50",
        level: "slow-down",
      },
      {
        itemId: "after-tool",
        additionalTokens: 2_000,
        capacity: 20_000,
        count: 7,
        tokens: 5_720,
        display: "75",
        level: "strong-warning",
      },
    ],
    { step: 2, itemId: "new-tool", from: "warning", to: "slow-down" },
  );

  // Snapshot 2: new free-space measurement (freeContext = 19_880).
  // Now retained-skill expands, while growing-skill (1_400) and new-tool (220)
  // are settled residents eligible for folding alongside res-tool-a/b/c.
  // after-tool was partly present (1_500 of 2_100) when free space was measured.
  // Measured residents = 400 + 500 + 500 + 1_400 + 220 + 600 + 1_500 = 5_120.
  // contextCapacity = 19_880 + 5_120 = 25_000.
  // Counted items = 8 (5 folded + retained-skill + after-tool + fresh-tool).
  // Baseline tokens = 3_020 + 600 + 2_100 + 280 = 6_000.
  const snapshot2Entries = [
    {
      id: "retained-skill",
      item: {
        kind: "skill",
        tokens: 600,
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 600,
      },
    },
    {
      id: "res-tool-a",
      item: {
        kind: "tool",
        tokens: 400,
        loaded: true,
        resident: true,
        residentTokens: 400,
      },
    },
    {
      id: "res-tool-b",
      item: {
        kind: "tool",
        tokens: 500,
        loaded: true,
        resident: true,
        residentTokens: 500,
      },
    },
    {
      id: "res-tool-c",
      item: {
        kind: "tool",
        tokens: 500,
        loaded: true,
        resident: true,
        residentTokens: 500,
      },
    },
    {
      id: "growing-skill",
      item: {
        kind: "skill",
        tokens: 1_400,
        loaded: true,
        resident: true,
        residentTokens: 1_400,
      },
    },
    {
      id: "new-tool",
      item: {
        kind: "tool",
        tokens: 220,
        loaded: true,
        resident: true,
        residentTokens: 220,
      },
    },
    {
      id: "after-tool",
      item: {
        kind: "tool",
        tokens: 2_100,
        loaded: true,
        resident: true,
        residentTokens: 1_500,
      },
    },
    {
      id: "fresh-tool",
      item: { kind: "tool", tokens: 280, loaded: true },
    },
    {
      id: "hidden-tool",
      item: {
        kind: "tool",
        tokens: 999,
        loaded: true,
        definitionInContext: false,
      },
    },
  ];
  const snapshot2Fold = new Set([
    "res-tool-a",
    "res-tool-b",
    "res-tool-c",
    "growing-skill",
    "new-tool",
  ]);
  const snapshot2Plan = [
    { id: "retained-skill", additionalTokens: 500 },
    { id: "after-tool", additionalTokens: 600 },
    { id: "fresh-tool", additionalTokens: 400 },
  ];

  // Hand totals (default multiplier = 5, capacity = 25_000, count = 8):
  // - baseline: 6_000 -> 24.0% -> (8 + 120) / 2 = 64.0 -> "64" (slow-down)
  // - step 1:   6_500 -> 26.0% -> (8 + 130) / 2 = 69.0 -> "69" (slow-down)
  // - step 2:   7_100 -> 28.4% -> (8 + 142) / 2 = 75.0 -> "75" (strong-warning)
  // - step 3:   7_500 -> 30.0% -> (8 + 150) / 2 = 79.0 -> "79" (strong-warning)
  assertMatchesExpected(
    snapshot2Entries,
    19_880,
    snapshot2Fold,
    snapshot2Plan,
    {
      capacity: 25_000,
      count: 8,
      tokens: 6_000,
      display: "64",
      level: "slow-down",
    },
    [
      {
        itemId: "retained-skill",
        additionalTokens: 500,
        capacity: 25_000,
        count: 8,
        tokens: 6_500,
        display: "69",
        level: "slow-down",
      },
      {
        itemId: "after-tool",
        additionalTokens: 600,
        capacity: 25_000,
        count: 8,
        tokens: 7_100,
        display: "75",
        level: "strong-warning",
      },
      {
        itemId: "fresh-tool",
        additionalTokens: 400,
        capacity: 25_000,
        count: 8,
        tokens: 7_500,
        display: "79",
        level: "strong-warning",
      },
    ],
    { step: 2, itemId: "after-tool", from: "slow-down", to: "strong-warning" },
  );
});
