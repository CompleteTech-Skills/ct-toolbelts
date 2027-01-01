import assert from "node:assert/strict";
import test from "node:test";
import { calculateStagedSkillGrowth } from "../packages/core/src/score-staged-skill-growth.ts";

const CAPACITY = 1_000;

function assertScore(actual, expected, label) {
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
  assert.equal(actual.display, expected.display, `${label}: display`);
  assert.equal(actual.level, expected.level, `${label}: level`);
}

function assertRunMatchesLedger(result, initialExpected, ledger, label) {
  assertScore(result.initial, initialExpected, `${label} initial`);
  assert.equal(result.steps.length, ledger.length, `${label}: step count`);
  for (let index = 0; index < ledger.length; index += 1) {
    const actual = result.steps[index];
    const expected = ledger[index];
    const stepLabel = `${label} step ${expected.step}`;
    assert.equal(actual.step, expected.step, `${stepLabel}: step`);
    assert.equal(actual.key, expected.key, `${stepLabel}: key`);
    assert.equal(actual.tokens, expected.tokens, `${stepLabel}: tokens`);
    assertScore(actual.score, expected.score, stepLabel);
    assert.deepEqual(
      actual.crossings,
      expected.crossings,
      `${stepLabel}: crossings`,
    );
  }
}

test("explicit and compacted background residents match throughout staged visibility toggles", () => {
  // Background load: 500 + 300 + 0 = 800 tokens across 3 counted resident items.
  // Explicit growing resident skill starts at 200 tokens.
  // With freeContext = 0, fixed capacity is 0 + 800 + 200 = 1,000 throughout.
  const backgroundItems = [
    {
      key: "bg-tool-a",
      item: { kind: "tool", tokens: 500, loaded: true, resident: true },
    },
    {
      key: "bg-skill-b",
      item: { kind: "skill", tokens: 300, loaded: true, resident: true },
    },
    {
      key: "bg-zero",
      item: { kind: "tool", tokens: 0, loaded: true, resident: true },
    },
  ];
  const sharedItems = [
    {
      key: "growing-skill",
      item: { kind: "skill", tokens: 200, loaded: true, resident: true },
    },
    {
      key: "changing-tool",
      item: {
        kind: "tool",
        tokens: 250,
        loaded: true,
        definitionInContext: false,
      },
    },
    {
      key: "uncounted-tool",
      item: { kind: "tool", tokens: 400, loaded: false },
    },
  ];
  const reads = [
    { key: "changing-tool", tokens: 250, definitionInContext: true },
    { key: "changing-tool", tokens: 250, definitionInContext: false },
    { key: "growing-skill", tokens: 500 },
    { key: "changing-tool", tokens: 100, definitionInContext: true },
    { key: "changing-tool", tokens: 100, definitionInContext: false },
    { key: "growing-skill", tokens: 649 },
    { key: "changing-tool", tokens: 0, definitionInContext: true },
    { key: "changing-tool", tokens: 0, definitionInContext: false },
  ];

  // With multiplier = 1 and capacity = 1,000:
  // rawScore = (itemCount + tokensUsed / 10) / 2, rounded half-up to 0.1.
  const initialExpected = {
    itemCount: 4,
    tokensUsed: 1_000,
    contextCapacity: CAPACITY,
    percentUsed: 100,
    display: "52",
    level: "slow-down",
  };
  const ledger = [
    {
      step: 1,
      key: "changing-tool",
      tokens: 250,
      score: {
        itemCount: 5,
        tokensUsed: 1_250,
        contextCapacity: CAPACITY,
        percentUsed: 125,
        display: "65",
        level: "slow-down",
      },
      crossings: { upward: [], downward: [] },
    },
    {
      step: 2,
      key: "changing-tool",
      tokens: 250,
      score: {
        itemCount: 4,
        tokensUsed: 1_000,
        contextCapacity: CAPACITY,
        percentUsed: 100,
        display: "52",
        level: "slow-down",
      },
      crossings: { upward: [], downward: [] },
    },
    {
      step: 3,
      key: "growing-skill",
      tokens: 500,
      score: {
        itemCount: 4,
        tokensUsed: 1_300,
        contextCapacity: CAPACITY,
        percentUsed: 130,
        display: "67",
        level: "slow-down",
      },
      crossings: { upward: [], downward: [] },
    },
    {
      step: 4,
      key: "changing-tool",
      tokens: 100,
      score: {
        itemCount: 5,
        tokensUsed: 1_400,
        contextCapacity: CAPACITY,
        percentUsed: 140,
        display: "72.5",
        level: "slow-down",
      },
      crossings: { upward: [], downward: [] },
    },
    {
      step: 5,
      key: "changing-tool",
      tokens: 100,
      score: {
        itemCount: 4,
        tokensUsed: 1_300,
        contextCapacity: CAPACITY,
        percentUsed: 130,
        display: "67",
        level: "slow-down",
      },
      crossings: { upward: [], downward: [] },
    },
    {
      step: 6,
      key: "growing-skill",
      tokens: 649,
      // (4 + 144.9) / 2 = 74.45 -> half-up 74.5 (slow-down).
      score: {
        itemCount: 4,
        tokensUsed: 1_449,
        contextCapacity: CAPACITY,
        percentUsed: 144.9,
        display: "74.5",
        level: "slow-down",
      },
      crossings: { upward: [], downward: [] },
    },
    {
      step: 7,
      key: "changing-tool",
      tokens: 0,
      // Zero-token reveal adds only the count term: (5 + 144.9) / 2 = 74.95 -> half-up 75.
      score: {
        itemCount: 5,
        tokensUsed: 1_449,
        contextCapacity: CAPACITY,
        percentUsed: 144.9,
        display: "75",
        level: "strong-warning",
      },
      crossings: { upward: ["strong-warning"], downward: [] },
    },
    {
      step: 8,
      key: "changing-tool",
      tokens: 0,
      score: {
        itemCount: 4,
        tokensUsed: 1_449,
        contextCapacity: CAPACITY,
        percentUsed: 144.9,
        display: "74.5",
        level: "slow-down",
      },
      crossings: { upward: [], downward: ["strong-warning"] },
    },
  ];

  const explicit = calculateStagedSkillGrowth({
    initial: { freeContext: 0, multiplier: 1 },
    items: [...backgroundItems, ...sharedItems],
    reads,
  });
  const compacted = calculateStagedSkillGrowth({
    initial: {
      freeContext: 0,
      multiplier: 1,
      residentCount: 3,
      residentTokens: 800,
    },
    items: sharedItems,
    reads,
  });

  assertRunMatchesLedger(explicit, initialExpected, ledger, "explicit");
  assertRunMatchesLedger(compacted, initialExpected, ledger, "compacted");
  assert.deepEqual(compacted, explicit);
});
