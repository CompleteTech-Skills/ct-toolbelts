import assert from "node:assert/strict";
import test from "node:test";
import { calculateFirstDefinitionCost } from "../packages/core/src/score-first-definition-cost.ts";

const multiplier = 1;
const freeContext = 9_000;
const unchanged = Array.from({ length: 34 }, (_, index) => ({
  kind: index % 2 === 0 ? "skill" : "tool",
  tokens: 20,
  loaded: true,
  inContext: true,
  resident: true,
  residentTokens: 20,
}));
const zeroTokenResident = {
  kind: "tool",
  tokens: 0,
  loaded: true,
  inContext: true,
  resident: true,
  residentTokens: 0,
};
// Its current size changed after measurement, so keep the measured 200 explicit.
const resizedResident = {
  kind: "tool",
  tokens: 300,
  loaded: true,
  inContext: true,
  resident: true,
  residentTokens: 200,
};
// Retained skill text still counts although the skill is unloaded.
const retainedSkill = {
  kind: "skill",
  tokens: 120,
  loaded: false,
  inContext: true,
  resident: true,
  residentTokens: 120,
};
const target = {
  kind: "tool",
  tokens: 0,
  loaded: true,
  inContext: true,
  definitionInContext: false,
};

function routes(visibleTokens) {
  const explicit = [
    ...unchanged,
    zeroTokenResident,
    resizedResident,
    retainedSkill,
  ];
  const aggregate = [zeroTokenResident, resizedResident, retainedSkill];
  const explicitInput = {
    freeContext,
    multiplier,
    items: [target, ...explicit],
  };
  const aggregateInput = {
    freeContext,
    multiplier,
    residentCount: unchanged.length,
    residentTokens: unchanged.reduce(
      (sum, item) => sum + item.residentTokens,
      0,
    ),
    items: [target, ...aggregate],
  };
  return [explicitInput, aggregateInput].map((input) =>
    calculateFirstDefinitionCost(input, 0, visibleTokens),
  );
}

function expected({ count, used, capacity }) {
  const rawScore = (count + multiplier * ((used / capacity) * 100)) / 2;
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
    percentUsed: (used / capacity) * 100,
    rawScore,
    display,
    level,
  };
}

function assertFirstDisclosure(result) {
  const before = expected({ count: 37, used: 1_100, capacity: 10_000 });
  const after = expected({ count: 38, used: 1_600, capacity: 10_000 });
  assert.deepEqual(result.before, before);
  assert.deepEqual(result.after, after);
  assert.equal(result.firstDisclosure, true);
  assert.equal(result.itemCountDelta, 1);
  assert.equal(result.tokenDelta, 500);
  assert.equal(result.countChange.scoreDelta, 0.5);
  assert.equal(result.tokenChange.scoreDelta, 2.5);
  assert.equal(result.rawScoreDelta, 3);
  assert.deepEqual(result.crossedLevels, ["warning"]);
}

test("first definition cost is invariant when unchanged residents move to the aggregate pair", () => {
  // Independent denominator: 9,000 free + 680 unchanged measured + 200 resized
  // measured + 120 retained = 10,000. Current used text is 680 + 300 + 120.
  const disclosure = routes(500);
  assertFirstDisclosure(disclosure[0]);
  assertFirstDisclosure(disclosure[1]);
  assert.deepEqual(disclosure[0], disclosure[1]);

  // The next visible expansion starts from the disclosed definition. Its count
  // is already present; only the additional 700 tokens contribute.
  const expandedTarget = { ...target, tokens: 500, definitionInContext: true };
  const expandedInputs = [
    {
      freeContext,
      multiplier,
      items: [
        expandedTarget,
        ...unchanged,
        zeroTokenResident,
        resizedResident,
        retainedSkill,
      ],
    },
    {
      freeContext,
      multiplier,
      residentCount: unchanged.length,
      residentTokens: unchanged.reduce(
        (sum, item) => sum + item.residentTokens,
        0,
      ),
      items: [
        expandedTarget,
        zeroTokenResident,
        resizedResident,
        retainedSkill,
      ],
    },
  ];
  const expanded = expandedInputs.map((input) =>
    calculateFirstDefinitionCost(input, 0, 5_100),
  );
  const before = expected({ count: 38, used: 1_600, capacity: 10_000 });
  const after = expected({ count: 38, used: 6_200, capacity: 10_000 });
  for (const result of expanded) {
    assert.deepEqual(result.before, before);
    assert.deepEqual(result.after, after);
    assert.equal(result.firstDisclosure, false);
    assert.equal(result.itemCountDelta, 0);
    assert.equal(result.tokenDelta, 4_600);
    assert.equal(result.countChange.scoreDelta, 0);
    assert.equal(result.tokenChange.scoreDelta, 23);
    assert.equal(result.rawScoreDelta, 23);
    assert.deepEqual(result.crossedLevels, ["slow-down"]);
  }
  assert.deepEqual(expanded[0], expanded[1]);
});
