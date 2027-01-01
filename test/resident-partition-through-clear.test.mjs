import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateLoadScore,
  calculateResidentTokenTotal,
} from "../packages/core/src/load-score.ts";

const TOTAL_ITEMS = 20;
const TOKENS_EACH = 300;
const START_FREE = 26_000;
const MEASURED_CAPACITY = 32_000;

function resident(name) {
  return {
    kind: "tool",
    name,
    tokens: TOKENS_EACH,
    loaded: true,
    inContext: true,
    resident: true,
    residentTokens: TOKENS_EACH,
  };
}

function expected({ count, used, residentTokens, freeContext }) {
  const capacity = freeContext + residentTokens;
  const percent = (used / capacity) * 100;
  const rawScore = (count + 5 * percent) / 2;
  const tenths = Math.floor(rawScore * 10 + 0.5);
  const display = `${Math.floor(tenths / 10)}${tenths % 10 ? `.${tenths % 10}` : ""}`;
  const level =
    tenths >= 750
      ? "strong-warning"
      : tenths >= 500
        ? "slow-down"
        : tenths >= 250
          ? "warning"
          : "good";
  return {
    itemCount: count,
    tokensUsed: used,
    contextCapacity: capacity,
    percentUsed: percent,
    display,
    level,
  };
}

function assertCheckpoint(input, residentTokens, wanted, label) {
  assert.equal(
    calculateResidentTokenTotal(input),
    residentTokens,
    `${label}: measured residents`,
  );
  const score = calculateLoadScore(input);
  assert.equal(score.itemCount, wanted.itemCount, `${label}: itemCount`);
  assert.equal(score.tokensUsed, wanted.tokensUsed, `${label}: tokensUsed`);
  assert.equal(
    score.contextCapacity,
    wanted.contextCapacity,
    `${label}: capacity`,
  );
  assert.equal(score.percentUsed, wanted.percentUsed, `${label}: percentUsed`);
  assert.equal(score.display, wanted.display, `${label}: display`);
  assert.equal(score.level, wanted.level, `${label}: level`);
  return score;
}

test("resident accounting stays consistent through extraction, clear, and fresh measurement", () => {
  const allResidents = Array.from({ length: TOTAL_ITEMS }, (_, index) =>
    resident(`tool-${index + 1}`),
  );
  const startExpected = expected({
    count: 20,
    used: 6_000,
    residentTokens: 6_000,
    freeContext: START_FREE,
  });
  const explicitStart = {
    freeContext: START_FREE,
    items: allResidents,
  };
  const explicitScore = assertCheckpoint(
    explicitStart,
    6_000,
    startExpected,
    "all residents explicit",
  );

  const target = allResidents[0];
  const summarizedStart = {
    freeContext: START_FREE,
    residentCount: 19,
    residentTokens: 5_700,
    items: [target],
  };
  const summarizedScore = assertCheckpoint(
    summarizedStart,
    6_000,
    startExpected,
    "unchanged residents summarized",
  );
  assert.deepEqual(summarizedScore, explicitScore);

  // Move the target out of the summary before changing its current state.
  const extracted = {
    freeContext: START_FREE,
    residentCount: 18,
    residentTokens: 5_400,
    items: [target, allResidents[1]],
  };
  const extractedScore = assertCheckpoint(
    extracted,
    6_000,
    startExpected,
    "target extracted from summary",
  );
  assert.deepEqual(extractedScore, explicitScore);

  // Clearing removes the target's text from the current inventory. Its 300
  // measured tokens remain attached to the record while free space increases.
  const clearedTarget = {
    ...target,
    tokens: 0,
    loaded: false,
    inContext: false,
    resident: false,
    residentTokens: TOKENS_EACH,
  };
  const afterClear = {
    freeContext: START_FREE + TOKENS_EACH,
    residentCount: 18,
    residentTokens: 5_400,
    items: [clearedTarget, allResidents[1]],
  };
  assert.equal(clearedTarget.name, target.name);
  assert.equal(clearedTarget.residentTokens, TOKENS_EACH);
  assertCheckpoint(
    afterClear,
    5_700,
    expected({
      count: 19,
      used: 5_700,
      residentTokens: 5_700,
      freeContext: START_FREE + TOKENS_EACH,
    }),
    "released space reported after clear",
  );

  // A fresh measurement summarizes the remaining 19 resident tools.
  const freshMeasurement = {
    freeContext: MEASURED_CAPACITY - 5_700,
    residentCount: 19,
    residentTokens: 5_700,
    items: [],
  };
  assertCheckpoint(
    freshMeasurement,
    5_700,
    expected({
      count: 19,
      used: 5_700,
      residentTokens: 5_700,
      freeContext: MEASURED_CAPACITY - 5_700,
    }),
    "fresh measurement after release",
  );

  const finalResidentLeaves = {
    freeContext: MEASURED_CAPACITY,
    residentCount: 0,
    residentTokens: 0,
    items: [],
  };
  assertCheckpoint(
    finalResidentLeaves,
    0,
    expected({
      count: 0,
      used: 0,
      residentTokens: 0,
      freeContext: MEASURED_CAPACITY,
    }),
    "final resident leaves",
  );
});
