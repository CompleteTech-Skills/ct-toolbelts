import test from "node:test";
import assert from "node:assert/strict";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";
import {
  calculateLoadScore,
  calculateResidentTokenTotal,
} from "../packages/core/src/load-score.ts";

const skill = (id, tokens) => ({ id, kind: "skill", tokens });

const originalSnapshot = [skill("alpha", 200), skill("beta", 300)];
const originalOccupancy = 500;
const reportedFreeSpace = 500;
const originalDenominator = reportedFreeSpace + originalOccupancy;

const startMeasurement = {
  phase: "start",
  report: { totalWindow: originalDenominator, freeSpace: null },
  userSetting: null,
};

const originalMidMeasurement = {
  phase: "mid-session",
  report: { totalWindow: originalDenominator, freeSpace: reportedFreeSpace },
  userSetting: null,
};

function createMeasuredState() {
  let state = startContext({
    report: startMeasurement.report,
    userSetting: null,
  });
  state = changeContext(
    state,
    {
      type: "load",
      items: originalSnapshot.map((item) => ({ ...item })),
    },
    startMeasurement,
  );
  return changeContext(
    state,
    { type: "load", items: [] },
    originalMidMeasurement,
    originalSnapshot,
  );
}

function assertMeasuredScore(state, expected) {
  assert.deepEqual(state.available, {
    tokens: expected.capacity,
    basis: "free-space",
    estimate: false,
  });
  const input = toLoadScoreInput(state);
  assert.equal(input.freeContext, expected.freeSpace);
  assert.equal("totalContext" in input, false);
  assert.equal(calculateResidentTokenTotal(input), expected.residentTokens);

  const score = calculateLoadScore(input);
  const expectedPercentUsed = (expected.tokensUsed / expected.capacity) * 100;
  const expectedRawScore = (expected.itemCount + 5 * expectedPercentUsed) / 2;
  assert.equal(score.contextCapacity, expected.capacity);
  assert.equal(score.itemCount, expected.itemCount);
  assert.equal(score.tokensUsed, expected.tokensUsed);
  assert.equal(score.percentUsed, expectedPercentUsed);
  assert.equal(score.rawScore, expectedRawScore);
  assert.equal(score.display, expected.display);
  assert.equal(score.level, expected.level);
  return { input, score };
}

test("measured context survives temporary over-free-space expansions, retention, removal, replacement, and fresh report", () => {
  const snapshotBefore = structuredClone(originalSnapshot);
  const measured = createMeasuredState();
  const measuredBefore = structuredClone(measured);

  assertMeasuredScore(measured, {
    freeSpace: reportedFreeSpace,
    residentTokens: originalOccupancy,
    capacity: originalDenominator,
    itemCount: 2,
    tokensUsed: 500,
    display: "126",
    level: "strong-warning",
  });

  // Expand alpha beyond reported free space while reusing the original snapshot.
  const alphaExpanded = changeContext(
    measured,
    { type: "expand", items: [skill("alpha", 800)] },
    originalMidMeasurement,
    originalSnapshot,
  );
  const alphaExpandedResult = assertMeasuredScore(alphaExpanded, {
    freeSpace: reportedFreeSpace,
    residentTokens: originalOccupancy,
    capacity: originalDenominator,
    itemCount: 2,
    tokensUsed: 1_100,
    display: "276",
    level: "strong-warning",
  });
  assert.deepEqual(alphaExpandedResult.input.items, [
    {
      kind: "skill",
      tokens: 800,
      loaded: true,
      resident: true,
      residentTokens: 200,
    },
    {
      kind: "skill",
      tokens: 300,
      loaded: true,
      resident: true,
      residentTokens: 300,
    },
  ]);

  // Expand beta so both resident skills exceed the original measured denominator.
  const bothExpanded = changeContext(
    alphaExpanded,
    { type: "expand", items: [skill("beta", 700)] },
    originalMidMeasurement,
    originalSnapshot,
  );
  assertMeasuredScore(bothExpanded, {
    freeSpace: reportedFreeSpace,
    residentTokens: originalOccupancy,
    capacity: originalDenominator,
    itemCount: 2,
    tokensUsed: 1_500,
    display: "376",
    level: "strong-warning",
  });

  // Unload alpha without removing its text: it remains counted once.
  const alphaRetained = changeContext(
    bothExpanded,
    { type: "unload", ids: ["alpha"] },
    originalMidMeasurement,
    originalSnapshot,
  );
  assertMeasuredScore(alphaRetained, {
    freeSpace: reportedFreeSpace,
    residentTokens: originalOccupancy,
    capacity: originalDenominator,
    itemCount: 2,
    tokensUsed: 1_500,
    display: "376",
    level: "strong-warning",
  });

  // Remove beta's text: beta leaves usage and item count, but its original occupancy stays in the denominator.
  const betaRemoved = changeContext(
    alphaRetained,
    { type: "unload", ids: ["beta"], removedIds: ["beta"] },
    originalMidMeasurement,
    originalSnapshot,
  );
  const betaRemovedResult = assertMeasuredScore(betaRemoved, {
    freeSpace: reportedFreeSpace,
    residentTokens: originalOccupancy,
    capacity: originalDenominator,
    itemCount: 1,
    tokensUsed: 800,
    display: "200.5",
    level: "strong-warning",
  });
  assert.deepEqual(betaRemovedResult.input.items, [
    {
      kind: "skill",
      tokens: 800,
      loaded: true,
      resident: true,
      residentTokens: 200,
    },
    {
      kind: "skill",
      tokens: 300,
      loaded: false,
      inContext: false,
      resident: true,
      residentTokens: 300,
    },
  ]);

  // Reload a smaller replacement for beta: current text is counted once while the original denominator remains.
  const betaReplaced = changeContext(
    betaRemoved,
    { type: "load", items: [skill("beta", 150)] },
    originalMidMeasurement,
    originalSnapshot,
  );
  const betaReplacedResult = assertMeasuredScore(betaReplaced, {
    freeSpace: reportedFreeSpace,
    residentTokens: originalOccupancy,
    capacity: originalDenominator,
    itemCount: 2,
    tokensUsed: 950,
    display: "238.5",
    level: "strong-warning",
  });
  assert.deepEqual(betaReplacedResult.input.items, [
    {
      kind: "skill",
      tokens: 800,
      loaded: true,
      resident: true,
      residentTokens: 200,
    },
    {
      kind: "skill",
      tokens: 150,
      loaded: true,
      resident: true,
      residentTokens: 300,
    },
  ]);

  // Fresh mid-session report replaces the measurement so the old occupancy drops out.
  const freshFreeSpace = 1_200;
  const freshMeasurement = {
    phase: "mid-session",
    report: { totalWindow: null, freeSpace: freshFreeSpace },
    userSetting: null,
  };
  const refreshed = changeContext(
    betaReplaced,
    { type: "load", items: [] },
    freshMeasurement,
  );
  const refreshedExpectedCapacity = freshFreeSpace + 950;
  const refreshedResult = assertMeasuredScore(refreshed, {
    freeSpace: freshFreeSpace,
    residentTokens: 950,
    capacity: refreshedExpectedCapacity,
    itemCount: 2,
    tokensUsed: 950,
    display: "111.5",
    level: "strong-warning",
  });
  assert.deepEqual(refreshed.measurement, {
    freeSpace: freshFreeSpace,
    residentItems: [skill("alpha", 800), skill("beta", 150)],
  });
  assert.deepEqual(refreshedResult.input.items, [
    {
      kind: "skill",
      tokens: 800,
      loaded: true,
      resident: true,
      residentTokens: 800,
    },
    {
      kind: "skill",
      tokens: 150,
      loaded: true,
      resident: true,
      residentTokens: 150,
    },
  ]);

  // Earlier inputs are untouched.
  assert.deepEqual(measured, measuredBefore);
  assert.deepEqual(originalSnapshot, snapshotBefore);
});

test("sequential replay matches equivalent single updates against the same measured snapshot", () => {
  const measured = createMeasuredState();

  const sequentialExpanded = changeContext(
    changeContext(
      measured,
      { type: "expand", items: [skill("alpha", 800)] },
      originalMidMeasurement,
      originalSnapshot,
    ),
    { type: "expand", items: [skill("beta", 700)] },
    originalMidMeasurement,
    originalSnapshot,
  );
  const singleExpanded = changeContext(
    measured,
    { type: "expand", items: [skill("alpha", 800), skill("beta", 700)] },
    originalMidMeasurement,
    originalSnapshot,
  );
  assert.deepEqual(
    toLoadScoreInput(sequentialExpanded),
    toLoadScoreInput(singleExpanded),
  );
  assert.deepEqual(
    calculateLoadScore(toLoadScoreInput(sequentialExpanded)),
    calculateLoadScore(toLoadScoreInput(singleExpanded)),
  );

  // Starting from alpha already loaded at 200 (beta not currently in state), a single load matches the remove-and-replace replay.
  const sequentialReplaced = changeContext(
    changeContext(
      changeContext(
        sequentialExpanded,
        { type: "unload", ids: ["alpha"] },
        originalMidMeasurement,
        originalSnapshot,
      ),
      { type: "unload", ids: ["beta"], removedIds: ["beta"] },
      originalMidMeasurement,
      originalSnapshot,
    ),
    { type: "load", items: [skill("beta", 150)] },
    originalMidMeasurement,
    originalSnapshot,
  );

  const alphaOnly = changeContext(
    startContext({ report: startMeasurement.report, userSetting: null }),
    { type: "load", items: [skill("alpha", 200)] },
    startMeasurement,
  );
  const singleReplaced = changeContext(
    alphaOnly,
    { type: "load", items: [skill("alpha", 800), skill("beta", 150)] },
    originalMidMeasurement,
    originalSnapshot,
  );
  assert.deepEqual(
    toLoadScoreInput(sequentialReplaced),
    toLoadScoreInput(singleReplaced),
  );
  assert.deepEqual(
    calculateLoadScore(toLoadScoreInput(sequentialReplaced)),
    calculateLoadScore(toLoadScoreInput(singleReplaced)),
  );
});

test("user-setting fallback carries its estimate flag and leaves over-window scores unclamped", () => {
  const measured = createMeasuredState();
  const expanded = changeContext(
    measured,
    { type: "expand", items: [skill("alpha", 800), skill("beta", 700)] },
    originalMidMeasurement,
    originalSnapshot,
  );

  const userFallbackMeasurement = {
    phase: "mid-session",
    report: { totalWindow: null, freeSpace: null },
    userSetting: originalDenominator,
  };
  const fallbackExpanded = changeContext(
    expanded,
    { type: "load", items: [] },
    userFallbackMeasurement,
  );
  assert.deepEqual(fallbackExpanded.available, {
    tokens: originalDenominator,
    basis: "user-setting",
    estimate: true,
  });
  assert.equal(fallbackExpanded.measurement, undefined);

  const fallbackInput = toLoadScoreInput(fallbackExpanded);
  assert.equal(fallbackInput.totalContext, originalDenominator);
  assert.equal("freeContext" in fallbackInput, false);
  assert.deepEqual(
    calculateLoadScore(fallbackInput),
    calculateLoadScore(toLoadScoreInput(expanded)),
  );
  assert.equal(calculateLoadScore(fallbackInput).percentUsed, 150);
  assert.equal(calculateLoadScore(fallbackInput).rawScore, 376);
  assert.equal(calculateLoadScore(fallbackInput).display, "376");

  const replaced = changeContext(
    changeContext(
      expanded,
      { type: "unload", ids: ["beta"], removedIds: ["beta"] },
      originalMidMeasurement,
      originalSnapshot,
    ),
    { type: "load", items: [skill("beta", 150)] },
    originalMidMeasurement,
    originalSnapshot,
  );
  const fallbackReplaced = changeContext(
    replaced,
    { type: "load", items: [] },
    userFallbackMeasurement,
  );
  assert.deepEqual(fallbackReplaced.available, {
    tokens: originalDenominator,
    basis: "user-setting",
    estimate: true,
  });
  assert.deepEqual(
    calculateLoadScore(toLoadScoreInput(fallbackReplaced)),
    calculateLoadScore(toLoadScoreInput(replaced)),
  );
});
