import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateLoadScore,
  calculateResidentTokenTotal,
} from "../packages/core/src/load-score.ts";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";

const startWindow = (totalWindow, userSetting = null) => ({
  report: { totalWindow, freeSpace: null },
  userSetting,
});

const atStart = (totalWindow, userSetting = null) => ({
  phase: "start",
  report: { totalWindow, freeSpace: null },
  userSetting,
});

const midSession = (
  freeSpace,
  { totalWindow = 100_000, userSetting = null } = {},
) => ({
  phase: "mid-session",
  report: { totalWindow, freeSpace },
  userSetting,
});

const userSettingOnly = (userSetting, phase = "mid-session") => ({
  phase,
  report: { totalWindow: null, freeSpace: null },
  userSetting,
});

const skill = (id, tokens) => ({ id, kind: "skill", tokens });
const tool = (id, tokens, extra = {}) => ({
  id,
  kind: "tool",
  tokens,
  ...extra,
});

function buildFixture() {
  const retained = skill("retained-skill", 400);
  const removed = tool("removed-tool", 600);
  const hiddenDeferred = tool("deferred-tool", 500, {
    definitionInContext: false,
  });
  const visibleDeferred = tool("deferred-tool", 500, {
    definitionInContext: true,
  });

  const initial = startContext(startWindow(100_000));
  const loaded = changeContext(
    initial,
    { type: "load", items: [retained, removed, hiddenDeferred] },
    atStart(100_000),
  );
  return { retained, removed, hiddenDeferred, visibleDeferred, loaded };
}

function assertScoreMatches(actual, expected) {
  assert.equal(actual.itemCount, expected.itemCount);
  assert.equal(actual.tokensUsed, expected.tokensUsed);
  assert.equal(actual.contextCapacity, expected.contextCapacity);
  assert.equal(actual.percentUsed, expected.percentUsed);
  assert.equal(actual.rawScore, expected.rawScore);
  assert.equal(actual.display, expected.display);
  assert.equal(actual.level, expected.level);
}

test("histories measured before and after unload match visible items, capacity, and displayed score", () => {
  const { retained, removed, hiddenDeferred, visibleDeferred, loaded } =
    buildFixture();
  const loadedCopy = structuredClone(loaded);

  const freeBeforeRemoval = 50_000;
  const freeAfterRemoval = freeBeforeRemoval + removed.tokens;
  const expectedCapacity = freeBeforeRemoval + retained.tokens + removed.tokens;

  // History A: free space is measured BEFORE removing the unloaded tool.
  // Both retained-skill and removed-tool are still resident in that reading.
  const preUnloadSnapshot = structuredClone([
    retained,
    removed,
    hiddenDeferred,
  ]);
  const beforeUnloaded = changeContext(
    loaded,
    {
      type: "unload",
      ids: [retained.id, removed.id],
      removedIds: [removed.id],
    },
    midSession(freeBeforeRemoval),
  );
  const beforeFinal = changeContext(
    beforeUnloaded,
    { type: "expand", items: [visibleDeferred] },
    midSession(freeBeforeRemoval),
    preUnloadSnapshot,
  );

  // History B: the tool is unloaded and removed FIRST; free space is measured
  // AFTER removal so the freed tokens appear in freeSpace instead of residents.
  const afterUnloaded = changeContext(
    loaded,
    {
      type: "unload",
      ids: [retained.id, removed.id],
      removedIds: [removed.id],
    },
    atStart(100_000),
  );
  const postUnloadSnapshot = structuredClone([retained, hiddenDeferred]);
  const afterMeasured = changeContext(
    afterUnloaded,
    { type: "load", items: [] },
    midSession(freeAfterRemoval),
  );
  const afterFinal = changeContext(
    afterMeasured,
    { type: "expand", items: [visibleDeferred] },
    midSession(freeAfterRemoval),
    postUnloadSnapshot,
  );

  assert.deepEqual(loaded, loadedCopy);

  // Both histories end with the exact same visible items.
  assert.deepEqual(beforeFinal.items, [retained, visibleDeferred]);
  assert.deepEqual(afterFinal.items, beforeFinal.items);

  // Resident records distinguish before-removal from after-removal readings.
  assert.equal(beforeFinal.measurement.freeSpace, freeBeforeRemoval);
  assert.equal(afterFinal.measurement.freeSpace, freeAfterRemoval);
  assert.deepEqual(beforeFinal.measurement.residentItems, [retained, removed]);
  assert.deepEqual(afterFinal.measurement.residentItems, [retained]);

  // Score inputs expose the removed tool as a detached resident only in History A.
  const inputBefore = toLoadScoreInput(beforeFinal);
  const inputAfter = toLoadScoreInput(afterFinal);
  assert.deepEqual(inputBefore, {
    items: [
      {
        kind: "skill",
        tokens: retained.tokens,
        loaded: true,
        resident: true,
        residentTokens: retained.tokens,
      },
      {
        kind: "tool",
        tokens: visibleDeferred.tokens,
        loaded: true,
        definitionInContext: true,
      },
      {
        kind: "tool",
        tokens: removed.tokens,
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: removed.tokens,
      },
    ],
    freeContext: freeBeforeRemoval,
  });
  assert.deepEqual(inputAfter, {
    items: [
      {
        kind: "skill",
        tokens: retained.tokens,
        loaded: true,
        resident: true,
        residentTokens: retained.tokens,
      },
      {
        kind: "tool",
        tokens: visibleDeferred.tokens,
        loaded: true,
        definitionInContext: true,
      },
    ],
    freeContext: freeAfterRemoval,
  });

  assert.equal(
    calculateResidentTokenTotal(inputBefore),
    retained.tokens + removed.tokens,
  );
  assert.equal(calculateResidentTokenTotal(inputAfter), retained.tokens);

  // Capacity and displayed score agree despite different measurement timing.
  assert.deepEqual(beforeFinal.available, {
    tokens: expectedCapacity,
    basis: "free-space",
    estimate: false,
  });
  assert.deepEqual(afterFinal.available, beforeFinal.available);

  const scoreBefore = calculateLoadScore(inputBefore);
  const scoreAfter = calculateLoadScore(inputAfter);
  assertScoreMatches(scoreBefore, scoreAfter);
  assert.equal(scoreBefore.contextCapacity, expectedCapacity);
  assert.equal(scoreBefore.itemCount, 2);
  assert.equal(
    scoreBefore.tokensUsed,
    retained.tokens + visibleDeferred.tokens,
  );
});

test("only an explicit free-space measurement updates the measured basis and score", () => {
  const { retained, removed, visibleDeferred, loaded } = buildFixture();

  const unloaded = changeContext(
    loaded,
    {
      type: "unload",
      ids: [retained.id, removed.id],
      removedIds: [removed.id],
    },
    midSession(50_000),
  );
  const baseline = changeContext(
    unloaded,
    { type: "expand", items: [visibleDeferred] },
    midSession(50_000),
    loaded.items,
  );
  const baselineCopy = structuredClone(baseline);
  const baselineScore = calculateLoadScore(toLoadScoreInput(baseline));

  // Re-evaluating the state without a new measurement leaves basis, capacity,
  // and displayed score unchanged.
  assert.deepEqual(baseline.available, {
    tokens: 51_000,
    basis: "free-space",
    estimate: false,
  });
  assertScoreMatches(
    calculateLoadScore(toLoadScoreInput(baseline)),
    baselineScore,
  );
  assert.deepEqual(baseline, baselineCopy);

  // A mid-session change without a free-space report falls back rather than
  // keeping or fabricating a free-space measurement.
  const withoutFreeSpace = changeContext(
    baseline,
    { type: "load", items: [] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: null },
      userSetting: null,
    },
  );
  assert.equal(withoutFreeSpace.measurement, undefined);
  assert.deepEqual(withoutFreeSpace.available, {
    tokens: null,
    basis: "unknown",
    estimate: true,
  });
  assert.equal(
    calculateLoadScore(toLoadScoreInput(withoutFreeSpace)).display,
    "unknown",
  );
  assert.deepEqual(baseline, baselineCopy);

  // An explicit different measured free space updates the basis, capacity,
  // and displayed score without changing item count or used tokens.
  const differentFreeSpace = 30_000;
  const remeasured = changeContext(
    baseline,
    { type: "load", items: [] },
    midSession(differentFreeSpace),
  );
  const remeasuredInput = toLoadScoreInput(remeasured);
  const remeasuredScore = calculateLoadScore(remeasuredInput);
  const expectedNewCapacity =
    differentFreeSpace + retained.tokens + visibleDeferred.tokens;

  assert.deepEqual(baseline, baselineCopy);
  assert.deepEqual(remeasured.available, {
    tokens: expectedNewCapacity,
    basis: "free-space",
    estimate: false,
  });
  assert.equal(remeasuredInput.freeContext, differentFreeSpace);
  assert.equal(remeasuredScore.contextCapacity, expectedNewCapacity);
  assert.equal(remeasuredScore.itemCount, baselineScore.itemCount);
  assert.equal(remeasuredScore.tokensUsed, baselineScore.tokensUsed);
  assert.notEqual(remeasuredScore.display, baselineScore.display);
  assert.ok(remeasuredScore.rawScore > baselineScore.rawScore);

  // Calling changeContext with an explicit free space equal to the fallback
  // state also switches the basis back to free-space.
  const restored = changeContext(
    withoutFreeSpace,
    { type: "load", items: [] },
    midSession(differentFreeSpace),
  );
  assert.deepEqual(restored.available, {
    tokens: expectedNewCapacity,
    basis: "free-space",
    estimate: false,
  });
  assert.equal(restored.measurement.freeSpace, differentFreeSpace);
});

test("user-setting fallback keeps the estimate label even when capacity matches numerically", () => {
  const { retained, removed, visibleDeferred, loaded } = buildFixture();
  const measuredCapacity = 51_000;

  const measuredState = changeContext(
    changeContext(
      loaded,
      {
        type: "unload",
        ids: [retained.id, removed.id],
        removedIds: [removed.id],
      },
      atStart(100_000),
    ),
    { type: "expand", items: [visibleDeferred] },
    midSession(50_600, { totalWindow: null }),
  );
  assert.deepEqual(measuredState.available, {
    tokens: measuredCapacity,
    basis: "free-space",
    estimate: false,
  });

  // Fallback uses the user setting when neither totalWindow nor freeSpace is reported.
  const estimatedState = changeContext(
    measuredState,
    { type: "load", items: [] },
    userSettingOnly(measuredCapacity),
  );
  const estimatedInput = toLoadScoreInput(estimatedState);
  const estimatedScore = calculateLoadScore(estimatedInput);
  const measuredScore = calculateLoadScore(toLoadScoreInput(measuredState));

  assert.equal(estimatedState.measurement, undefined);
  assert.deepEqual(estimatedState.available, {
    tokens: measuredCapacity,
    basis: "user-setting",
    estimate: true,
  });
  assert.equal(estimatedInput.totalContext, measuredCapacity);
  assert.equal("freeContext" in estimatedInput, false);
  assertScoreMatches(estimatedScore, measuredScore);

  // Starting from a user-setting fallback also preserves the estimate label.
  const startedFromSetting = startContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: measuredCapacity,
  });
  assert.deepEqual(startedFromSetting.available, {
    tokens: measuredCapacity,
    basis: "user-setting",
    estimate: true,
  });

  // An explicit free-space measurement supersedes the user-setting fallback.
  const promoted = changeContext(
    estimatedState,
    { type: "load", items: [] },
    midSession(40_000, { totalWindow: null, userSetting: measuredCapacity }),
  );
  assert.deepEqual(promoted.available, {
    tokens: 40_000 + retained.tokens + visibleDeferred.tokens,
    basis: "free-space",
    estimate: false,
  });
  assert.equal(promoted.available.estimate, false);
});

test("invalid measurements and duplicate resident snapshots throw without mutating state", () => {
  const { retained, loaded } = buildFixture();
  const before = structuredClone(loaded);

  assert.throws(
    () => changeContext(loaded, { type: "load", items: [] }, midSession(-1)),
    RangeError,
  );
  assert.throws(
    () =>
      changeContext(loaded, { type: "load", items: [] }, midSession(50_000), [
        retained,
        retained,
      ]),
    /duplicate ids in resident snapshot/,
  );
  assert.deepEqual(loaded, before);
});
