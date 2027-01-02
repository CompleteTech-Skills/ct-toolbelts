import test from "node:test";
import assert from "node:assert/strict";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";
import { diagnoseUsageCheckpoints } from "../packages/core/src/context-usage-checkpoints.ts";
import { calculateFirstDefinitionCost } from "../packages/core/src/score-first-definition-cost.ts";

const startMeasure = (totalWindow = 100_000, userSetting = null) => ({
  phase: "start",
  report: { totalWindow, freeSpace: null },
  userSetting,
});

const midMeasure = (freeSpace, userSetting = null) => ({
  phase: "mid-session",
  report: { totalWindow: null, freeSpace },
  userSetting,
});

const unknownStart = () => ({
  report: { totalWindow: null, freeSpace: null },
  userSetting: null,
});

const unknownMid = () => ({
  phase: "mid-session",
  report: { totalWindow: null, freeSpace: null },
  userSetting: null,
});

function expectedScore(itemCount, tokensUsed, capacity, multiplier = 5) {
  if (capacity === null || capacity === 0) {
    return {
      itemCount,
      tokensUsed,
      capacity,
      rawScore: null,
      display: "unknown",
      level: null,
    };
  }
  const num =
    BigInt(itemCount) * BigInt(capacity) +
    100n * BigInt(multiplier) * BigInt(tokensUsed);
  const den = 2n * BigInt(capacity);
  // Half-up rounding to 1 decimal place: floor(10 * num / den + 1/2)
  const tenths = (20n * num + den) / (2n * den);
  const whole = tenths / 10n;
  const frac = tenths % 10n;
  const display = frac === 0n ? `${whole}` : `${whole}.${frac}`;
  const level =
    tenths >= 750n
      ? "strong-warning"
      : tenths >= 500n
        ? "slow-down"
        : tenths >= 250n
          ? "warning"
          : "good";
  const rawScore = Number(num) / Number(den);
  return { itemCount, tokensUsed, capacity, rawScore, display, level };
}

function predictionInputWithTarget(state, targetItem, fallbackTokens = 0) {
  const base = getScoreInput(state).input;
  const targetId = usageItemId(targetItem);
  const contextIndex = state.context.items.findIndex(
    (item) => item.id === targetId,
  );
  if (contextIndex >= 0) {
    return { input: base, itemIndex: contextIndex };
  }
  const hiddenEntry = {
    kind: "tool",
    tokens: fallbackTokens,
    loaded: true,
    definitionInContext: false,
  };
  return {
    input: {
      ...base,
      items: [...base.items, hiddenEntry],
    },
    itemIndex: base.items.length,
  };
}

function assertNear(actual, expected, message) {
  if (expected === null) {
    assert.equal(actual, null, message);
    return;
  }
  assert.ok(
    Math.abs(actual - expected) < 1e-12,
    `${message}: expected ${expected}, got ${actual}`,
  );
}

test("first-definition cost agrees with checkpoints across reveal, resize, and second same-name tool (free-space)", () => {
  const skill = {
    kind: "skill",
    name: "guide",
    tokens: 976,
    loaded: true,
    resident: true,
    residentTokens: 976,
  };
  const alphaHidden = {
    kind: "tool",
    serverId: "alpha",
    name: "lookup",
    tokens: 0,
    loaded: false,
    resident: false,
    definitionInContext: false,
  };
  const betaHidden = {
    kind: "tool",
    serverId: "beta",
    name: "lookup",
    tokens: 0,
    loaded: false,
    resident: false,
    definitionInContext: false,
  };

  const alphaId = usageItemId(alphaHidden);
  const betaId = usageItemId(betaHidden);
  assert.notEqual(alphaId, betaId);

  const initial = startUsageContext(startMeasure(100_000));
  const state0 = applyUsageContext(
    initial,
    { basis: "reported", items: [skill, alphaHidden, betaHidden] },
    midMeasure(9_024),
  );

  // Transition 1: reveal alpha::lookup with 0 tokens (count-only crossing: good -> warning).
  const alphaRevealedZero = {
    ...alphaHidden,
    tokens: 0,
    loaded: true,
    inContext: true,
    definitionInContext: true,
  };
  const pred1Target = predictionInputWithTarget(state0, alphaHidden, 0);
  const pred1 = calculateFirstDefinitionCost(
    pred1Target.input,
    pred1Target.itemIndex,
    0,
  );
  const state1 = applyUsageContext(
    state0,
    { basis: "reported", items: [skill, alphaRevealedZero, betaHidden] },
    midMeasure(9_024),
  );

  // Transition 2: resize alpha::lookup to 982 tokens (token-driven half-up crossing: 49.95 -> "50", warning -> slow-down).
  const alphaResized = {
    ...alphaRevealedZero,
    tokens: 982,
  };
  const pred2Target = predictionInputWithTarget(state1, alphaRevealedZero);
  const pred2 = calculateFirstDefinitionCost(
    pred2Target.input,
    pred2Target.itemIndex,
    982,
  );
  const state2 = applyUsageContext(
    state1,
    { basis: "reported", items: [skill, alphaResized, betaHidden] },
    midMeasure(9_024),
  );

  // Transition 3: reveal beta::lookup with 200 tokens; fresh free-space reading reflects alpha's 982 tokens.
  const betaRevealed = {
    ...betaHidden,
    tokens: 200,
    loaded: true,
    inContext: true,
    definitionInContext: true,
  };
  const pred3Target = predictionInputWithTarget(state2, betaHidden, 0);
  const pred3 = calculateFirstDefinitionCost(
    pred3Target.input,
    pred3Target.itemIndex,
    200,
  );
  const state3 = applyUsageContext(
    state2,
    { basis: "reported", items: [skill, alphaResized, betaRevealed] },
    midMeasure(8_042),
  );

  const report = diagnoseUsageCheckpoints([state0, state1, state2, state3]);
  const [cp0, cp1, cp2, cp3] = report.checkpoints;

  // Independently derived totals for every checkpoint.
  const exp0 = expectedScore(1, 976, 10_000);
  const exp1 = expectedScore(2, 976, 10_000);
  const exp2 = expectedScore(2, 1_958, 10_000);
  const exp3 = expectedScore(3, 2_158, 10_000);

  assert.equal(exp0.display, "24.9");
  assert.equal(exp0.level, "good");
  assert.equal(exp1.display, "25.4");
  assert.equal(exp1.level, "warning");
  assert.equal(exp2.rawScore, 49.95);
  assert.equal(exp2.display, "50");
  assert.equal(exp2.level, "slow-down");
  assert.equal(exp3.rawScore, 55.45);
  assert.equal(exp3.display, "55.5");
  assert.equal(exp3.level, "slow-down");

  // Checkpoint 0: resident skill measured, both same-name tools undisclosed.
  assert.equal(cp0.capacityTokens, exp0.capacity);
  assert.equal(cp0.capacityBasis, "free-space");
  assert.equal(cp0.estimate, false);
  assert.equal(cp0.score.itemCount, exp0.itemCount);
  assert.equal(cp0.score.tokensUsed, exp0.tokensUsed);
  assert.equal(cp0.score.display, exp0.display);
  assert.equal(cp0.score.level, exp0.level);
  assert.equal(
    cp0.items.find((item) => item.id === alphaId)?.status,
    "definition-not-in-context",
  );
  assert.equal(
    cp0.items.find((item) => item.id === betaId)?.status,
    "definition-not-in-context",
  );

  // Transition 1 agreement (count-only threshold crossing).
  assert.equal(pred1.firstDisclosure, true);
  assert.equal(pred1.itemCountDelta, cp1.score.itemCount - cp0.score.itemCount);
  assert.equal(pred1.itemCountDelta, 1);
  assert.equal(pred1.tokenDelta, cp1.score.tokensUsed - cp0.score.tokensUsed);
  assert.equal(pred1.tokenDelta, 0);
  assert.equal(pred1.countChange.scoreDelta, 0.5);
  assert.equal(pred1.tokenChange.scoreDelta, 0);
  assertNear(pred1.rawScoreDelta, 0.5, "transition 1 rawScoreDelta");
  assert.deepEqual(pred1.crossedLevels, ["warning"]);
  assert.equal(pred1.before.display, cp0.score.display);
  assert.equal(pred1.before.level, cp0.score.level);
  assert.equal(pred1.after.display, cp1.score.display);
  assert.equal(pred1.after.level, cp1.score.level);
  assert.equal(pred1.after.contextCapacity, cp1.capacityTokens);
  assert.equal(cp1.capacityTokens, exp1.capacity);
  assert.equal(cp1.capacityBasis, "free-space");
  assert.equal(cp1.estimate, false);
  assert.equal(
    cp1.items.find((item) => item.id === alphaId)?.status,
    "arrived-after-measurement",
  );
  assert.equal(
    cp1.items.find((item) => item.id === betaId)?.status,
    "definition-not-in-context",
  );

  // Transition 2 agreement (token-driven crossing with half-up rounding).
  assert.equal(pred2.firstDisclosure, false);
  assert.equal(pred2.itemCountDelta, cp2.score.itemCount - cp1.score.itemCount);
  assert.equal(pred2.itemCountDelta, 0);
  assert.equal(pred2.tokenDelta, cp2.score.tokensUsed - cp1.score.tokensUsed);
  assert.equal(pred2.tokenDelta, 982);
  assert.equal(pred2.countChange.scoreDelta, 0);
  assertNear(pred2.tokenChange.scoreDelta, 24.55, "transition 2 token delta");
  assertNear(pred2.rawScoreDelta, 24.55, "transition 2 rawScoreDelta");
  assert.deepEqual(pred2.crossedLevels, ["slow-down"]);
  assert.equal(pred2.before.display, cp1.score.display);
  assert.equal(pred2.before.level, cp1.score.level);
  assert.equal(pred2.after.display, cp2.score.display);
  assert.equal(pred2.after.level, cp2.score.level);
  assert.equal(pred2.after.contextCapacity, cp2.capacityTokens);
  assert.equal(cp2.capacityTokens, exp2.capacity);
  assert.equal(
    cp2.items.find((item) => item.id === alphaId)?.measuredTokens,
    0,
  );
  assert.equal(
    cp2.items.find((item) => item.id === alphaId)?.currentTokens,
    982,
  );
  assert.equal(
    cp2.items.find((item) => item.id === betaId)?.status,
    "definition-not-in-context",
  );

  // Transition 3 agreement (second same-name tool revealed).
  assert.equal(pred3.firstDisclosure, true);
  assert.equal(pred3.itemCountDelta, cp3.score.itemCount - cp2.score.itemCount);
  assert.equal(pred3.itemCountDelta, 1);
  assert.equal(pred3.tokenDelta, cp3.score.tokensUsed - cp2.score.tokensUsed);
  assert.equal(pred3.tokenDelta, 200);
  assert.equal(pred3.countChange.scoreDelta, 0.5);
  assertNear(pred3.tokenChange.scoreDelta, 5, "transition 3 token delta");
  assertNear(pred3.rawScoreDelta, 5.5, "transition 3 rawScoreDelta");
  assert.deepEqual(pred3.crossedLevels, []);
  assert.equal(pred3.before.display, cp2.score.display);
  assert.equal(pred3.before.level, cp2.score.level);
  assert.equal(pred3.after.display, cp3.score.display);
  assert.equal(pred3.after.level, cp3.score.level);
  assert.equal(pred3.after.contextCapacity, cp3.capacityTokens);
  assert.equal(cp3.capacityTokens, exp3.capacity);
  assert.equal(
    cp3.items.find((item) => item.id === alphaId)?.status,
    "measured-resident",
  );
  assert.equal(
    cp3.items.find((item) => item.id === alphaId)?.measuredTokens,
    982,
  );
  assert.equal(
    cp3.items.find((item) => item.id === betaId)?.status,
    "arrived-after-measurement",
  );

  // History rows reconcile with measured resident tokens at every checkpoint.
  assert.deepEqual(
    report.history.map((entry) => entry.residentTokens),
    [976, 976, 976, 1_958],
  );
});

test("first-definition cost follows a fresh free-space reading that lowers the measured denominator", () => {
  const skill = {
    kind: "skill",
    name: "guide",
    tokens: 976,
    loaded: true,
    resident: true,
    residentTokens: 976,
  };
  const alphaHidden = {
    kind: "tool",
    serverId: "alpha",
    name: "lookup",
    tokens: 0,
    loaded: false,
    resident: false,
    definitionInContext: false,
  };
  const betaHidden = {
    kind: "tool",
    serverId: "beta",
    name: "lookup",
    tokens: 0,
    loaded: false,
    resident: false,
    definitionInContext: false,
  };

  const state0 = applyUsageContext(
    startUsageContext(startMeasure(100_000)),
    { basis: "reported", items: [skill, alphaHidden, betaHidden] },
    midMeasure(9_024),
  );

  // Reveal alpha::lookup under a tighter free-space reading (capacity 10_000 -> 8_000).
  const alphaRevealed = {
    ...alphaHidden,
    tokens: 0,
    loaded: true,
    inContext: true,
    definitionInContext: true,
  };
  const state1 = applyUsageContext(
    state0,
    { basis: "reported", items: [skill, alphaRevealed, betaHidden] },
    midMeasure(7_024),
  );
  const pred1Base = predictionInputWithTarget(state0, alphaHidden, 0);
  const pred1 = calculateFirstDefinitionCost(
    { ...pred1Base.input, freeContext: 7_024 },
    pred1Base.itemIndex,
    0,
  );

  // Resize alpha::lookup to 500 under a fresh free-space reading (capacity 8_000 -> 6_000).
  const alphaResized = { ...alphaRevealed, tokens: 500 };
  const state2 = applyUsageContext(
    state1,
    { basis: "reported", items: [skill, alphaResized, betaHidden] },
    midMeasure(5_024),
  );
  const pred2Base = predictionInputWithTarget(state1, alphaRevealed);
  const pred2 = calculateFirstDefinitionCost(
    { ...pred2Base.input, freeContext: 5_024 },
    pred2Base.itemIndex,
    500,
  );

  // Reveal beta::lookup at 200 tokens; residentSnapshot now includes alpha's 500 tokens (capacity stays 6_000).
  const betaRevealed = {
    ...betaHidden,
    tokens: 200,
    loaded: true,
    inContext: true,
    definitionInContext: true,
  };
  const state3 = applyUsageContext(
    state2,
    { basis: "reported", items: [skill, alphaResized, betaRevealed] },
    midMeasure(4_524),
  );
  const pred3Base = predictionInputWithTarget(state2, betaHidden, 0);
  const pred3 = calculateFirstDefinitionCost(
    pred3Base.input,
    pred3Base.itemIndex,
    200,
  );

  const report = diagnoseUsageCheckpoints([state0, state1, state2, state3]);
  const [cp0, cp1, cp2, cp3] = report.checkpoints;

  const exp0 = expectedScore(1, 976, 10_000);
  const exp1 = expectedScore(2, 976, 8_000);
  const exp2 = expectedScore(2, 1_476, 6_000);
  const exp3 = expectedScore(3, 1_676, 6_000);

  assert.equal(cp0.capacityTokens, exp0.capacity);
  assert.equal(cp1.capacityTokens, exp1.capacity);
  assert.equal(cp2.capacityTokens, exp2.capacity);
  assert.equal(cp3.capacityTokens, exp3.capacity);

  for (const [label, pred, cp, exp] of [
    ["reveal alpha", pred1, cp1, exp1],
    ["resize alpha", pred2, cp2, exp2],
    ["reveal beta", pred3, cp3, exp3],
  ]) {
    assert.equal(pred.after.contextCapacity, cp.capacityTokens, `${label} cap`);
    assert.equal(pred.after.itemCount, cp.score.itemCount, `${label} count`);
    assert.equal(pred.after.tokensUsed, cp.score.tokensUsed, `${label} tokens`);
    assert.equal(pred.after.display, cp.score.display, `${label} display`);
    assert.equal(pred.after.level, cp.score.level, `${label} level`);
    assert.equal(cp.score.display, exp.display, `${label} exp display`);
    assert.equal(cp.score.level, exp.level, `${label} exp level`);
    assert.equal(cp.capacityBasis, "free-space");
    assert.equal(cp.estimate, false);
  }

  assert.equal(pred1.itemCountDelta, 1);
  assert.equal(pred1.tokenDelta, 0);
  assert.equal(pred2.itemCountDelta, 0);
  assert.equal(pred2.tokenDelta, 500);
  assert.equal(pred3.itemCountDelta, 1);
  assert.equal(pred3.tokenDelta, 200);
  assert.deepEqual(
    report.history.map((entry) => entry.residentTokens),
    [976, 976, 976, 1_476],
  );
});

test("first-definition cost agrees with checkpoints across reveal, resize, and second same-name tool (unknown window)", () => {
  const skill = {
    kind: "skill",
    name: "guide",
    tokens: 976,
    loaded: true,
    resident: true,
    residentTokens: 976,
  };
  const alphaHidden = {
    kind: "tool",
    serverId: "alpha",
    name: "lookup",
    tokens: 0,
    loaded: false,
    resident: false,
    definitionInContext: false,
  };
  const betaHidden = {
    kind: "tool",
    serverId: "beta",
    name: "lookup",
    tokens: 0,
    loaded: false,
    resident: false,
    definitionInContext: false,
  };

  const alphaId = usageItemId(alphaHidden);
  const betaId = usageItemId(betaHidden);

  const state0 = applyUsageContext(
    startUsageContext(unknownStart()),
    { basis: "reported", items: [skill, alphaHidden, betaHidden] },
    unknownMid(),
  );

  const alphaRevealed = {
    ...alphaHidden,
    tokens: 0,
    loaded: true,
    inContext: true,
    definitionInContext: true,
  };
  const pred1Target = predictionInputWithTarget(state0, alphaHidden, 0);
  const pred1 = calculateFirstDefinitionCost(
    pred1Target.input,
    pred1Target.itemIndex,
    0,
  );
  const state1 = applyUsageContext(
    state0,
    { basis: "reported", items: [skill, alphaRevealed, betaHidden] },
    unknownMid(),
  );

  const alphaResized = { ...alphaRevealed, tokens: 982 };
  const pred2Target = predictionInputWithTarget(state1, alphaRevealed);
  const pred2 = calculateFirstDefinitionCost(
    pred2Target.input,
    pred2Target.itemIndex,
    982,
  );
  const state2 = applyUsageContext(
    state1,
    { basis: "reported", items: [skill, alphaResized, betaHidden] },
    unknownMid(),
  );

  const betaRevealed = {
    ...betaHidden,
    tokens: 200,
    loaded: true,
    inContext: true,
    definitionInContext: true,
  };
  const pred3Target = predictionInputWithTarget(state2, betaHidden, 0);
  const pred3 = calculateFirstDefinitionCost(
    pred3Target.input,
    pred3Target.itemIndex,
    200,
  );
  const state3 = applyUsageContext(
    state2,
    { basis: "reported", items: [skill, alphaResized, betaRevealed] },
    unknownMid(),
  );

  const report = diagnoseUsageCheckpoints([state0, state1, state2, state3]);
  const [cp0, cp1, cp2, cp3] = report.checkpoints;

  const expected = [
    expectedScore(1, 976, null),
    expectedScore(2, 976, null),
    expectedScore(2, 1_958, null),
    expectedScore(3, 2_158, null),
  ];

  for (let i = 0; i < report.checkpoints.length; i++) {
    const cp = report.checkpoints[i];
    const exp = expected[i];
    assert.equal(cp.capacityTokens, null);
    assert.equal(cp.capacityBasis, "unknown");
    assert.equal(cp.estimate, true);
    assert.equal(cp.score.itemCount, exp.itemCount);
    assert.equal(cp.score.tokensUsed, exp.tokensUsed);
    assert.equal(cp.score.percentUsed, null);
    assert.equal(cp.score.rawScore, null);
    assert.equal(cp.score.display, "unknown");
    assert.equal(cp.score.level, null);
  }

  for (const [pred, before, after, itemDelta, tokenDelta, first] of [
    [pred1, cp0, cp1, 1, 0, true],
    [pred2, cp1, cp2, 0, 982, false],
    [pred3, cp2, cp3, 1, 200, true],
  ]) {
    assert.equal(pred.firstDisclosure, first);
    assert.equal(pred.itemCountDelta, itemDelta);
    assert.equal(
      pred.itemCountDelta,
      after.score.itemCount - before.score.itemCount,
    );
    assert.equal(pred.tokenDelta, tokenDelta);
    assert.equal(
      pred.tokenDelta,
      after.score.tokensUsed - before.score.tokensUsed,
    );
    assert.equal(pred.rawScoreDelta, null);
    assert.equal(pred.countChange.scoreDelta, null);
    assert.equal(pred.tokenChange.scoreDelta, null);
    assert.deepEqual(pred.crossedLevels, []);
    assert.equal(pred.before.display, "unknown");
    assert.equal(pred.before.level, null);
    assert.equal(pred.after.display, "unknown");
    assert.equal(pred.after.level, null);
    assert.equal(pred.after.contextCapacity, null);
  }

  assert.equal(
    cp0.items.find((item) => item.id === alphaId)?.status,
    "definition-not-in-context",
  );
  assert.equal(
    cp0.items.find((item) => item.id === betaId)?.status,
    "definition-not-in-context",
  );
  assert.equal(
    cp1.items.find((item) => item.id === alphaId)?.status,
    "capacity-unmeasured",
  );
  assert.equal(
    cp2.items.find((item) => item.id === betaId)?.status,
    "definition-not-in-context",
  );
  assert.equal(
    cp3.items.find((item) => item.id === betaId)?.status,
    "capacity-unmeasured",
  );
  assert.deepEqual(
    report.history.map((entry) => entry.residentTokens),
    [0, 0, 0, 0],
  );
});
