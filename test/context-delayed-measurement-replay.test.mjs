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

const unknownObservation = (phase = "mid-session") => ({
  phase,
  report: { totalWindow: null, freeSpace: null },
  userSetting: null,
});

const userWindowObservation = (userSetting, phase = "mid-session") => ({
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

function countViaScoreInput(state) {
  const input = toLoadScoreInput(state);
  const score = calculateLoadScore(input);
  const residentTokens = calculateResidentTokenTotal(input);
  return { input, score, residentTokens };
}

function assertMatchesReference(actual, expected, label) {
  assert.deepEqual(actual.available, expected.available, `${label}: available`);
  assert.deepEqual(actual.items, expected.items, `${label}: items`);
  assert.deepEqual(
    actual.measurement,
    expected.measurement,
    `${label}: measurement`,
  );

  const actualView = countViaScoreInput(actual);
  const expectedView = countViaScoreInput(expected);
  assert.deepEqual(actualView.input, expectedView.input, `${label}: input`);
  assert.equal(
    actualView.residentTokens,
    expectedView.residentTokens,
    `${label}: residentTokens`,
  );
  assert.deepEqual(actualView.score, expectedView.score, `${label}: score`);
}

function buildBaselineTrace(initialObservation) {
  const start = startContext({
    report: initialObservation.report,
    userSetting: initialObservation.userSetting,
  });
  const loaded = changeContext(
    start,
    {
      type: "load",
      items: [
        skill("retained-skill", 400),
        tool("measured-tool", 600),
        tool("hidden-tool", 500, { definitionInContext: false }),
      ],
    },
    initialObservation,
  );
  // Unload without removedIds so the retained skill stays counted in context.
  return changeContext(
    loaded,
    { type: "unload", ids: ["retained-skill"] },
    initialObservation,
  );
}

const laterSteps = [
  {
    name: "expand-retained-skill",
    chatGapBefore: 4_000,
    change: { type: "expand", items: [skill("retained-skill", 1_200)] },
    expectedCount: 2,
    expectedTokens: 1_800,
    expectedMeasuredToolDetached: false,
  },
  {
    name: "unload-measured-tool",
    chatGapBefore: 0,
    change: {
      type: "unload",
      ids: ["measured-tool"],
      removedIds: ["measured-tool"],
    },
    expectedCount: 1,
    expectedTokens: 1_200,
    expectedMeasuredToolDetached: true,
  },
  {
    name: "reveal-hidden-tool",
    chatGapBefore: 3_500,
    change: {
      type: "expand",
      items: [tool("hidden-tool", 500, { definitionInContext: true })],
    },
    expectedCount: 2,
    expectedTokens: 1_700,
    expectedMeasuredToolDetached: true,
  },
  {
    name: "load-new-definition",
    chatGapBefore: 0,
    change: { type: "load", items: [tool("new-tool", 300)] },
    expectedCount: 3,
    expectedTokens: 2_000,
    expectedMeasuredToolDetached: true,
  },
];

test("replaying a delayed measurement from an earlier snapshot matches synchronous reference at every step", () => {
  const baseline = buildBaselineTrace(atStart(100_000));
  const baselineCopy = structuredClone(baseline);
  const snapshotItems = structuredClone(baseline.items);
  const delayedMeasurement = midSession(50_000);
  const expectedCapacity = 51_000;
  const expectedResident = 1_000;

  // Synchronous reference run: every later change is paired with the snapshot
  // measurement captured at its actual position.
  let refState = baseline;
  const referenceStates = [];
  for (const step of laterSteps) {
    refState = changeContext(
      refState,
      step.change,
      delayedMeasurement,
      snapshotItems,
    );
    referenceStates.push(refState);
  }

  // Delayed run: changes first arrive while only a fallback measurement exists;
  // once the delayed measurement lands, we capture the snapshot at its actual
  // position and replay all subsequent changes.
  let pendingState = baseline;
  const pendingChangeLog = [];
  for (const step of laterSteps) {
    // Synthetic chat gaps occur without item changes and do not trigger updates.
    pendingChangeLog.push(step.change);
    pendingState = changeContext(
      pendingState,
      step.change,
      midSession(null, { totalWindow: 100_000 }),
    );
    assert.equal(pendingState.measurement, undefined);
    assert.equal(pendingState.available.estimate, true);
  }

  let rebuiltState = baseline;
  for (let i = 0; i < laterSteps.length; i++) {
    const step = laterSteps[i];
    const beforeStep = structuredClone(rebuiltState);
    rebuiltState = changeContext(
      rebuiltState,
      pendingChangeLog[i],
      delayedMeasurement,
      snapshotItems,
    );

    assertMatchesReference(rebuiltState, referenceStates[i], step.name);

    const { input, score, residentTokens } = countViaScoreInput(rebuiltState);
    assert.deepEqual(rebuiltState.available, {
      tokens: expectedCapacity,
      basis: "free-space",
      estimate: false,
    });
    assert.equal(input.freeContext, 50_000);
    assert.equal("totalContext" in input, false);
    assert.equal(residentTokens, expectedResident);
    assert.equal(score.contextCapacity, expectedCapacity);
    assert.equal(score.itemCount, step.expectedCount);
    assert.equal(score.tokensUsed, step.expectedTokens);

    const detachedEntries = input.items.filter(
      (item) => item.inContext === false,
    );
    if (step.expectedMeasuredToolDetached) {
      assert.deepEqual(detachedEntries, [
        {
          kind: "tool",
          tokens: 600,
          loaded: false,
          inContext: false,
          resident: true,
          residentTokens: 600,
        },
      ]);
    } else {
      assert.deepEqual(detachedEntries, []);
    }

    // Prior state was not mutated by the replay step.
    assert.notDeepEqual(rebuiltState.items, beforeStep.items);
  }

  assert.deepEqual(baseline, baselineCopy);
  assert.deepEqual(snapshotItems, baseline.items);
});

test("unknown window control reports unknown capacity and estimate across delayed replay", () => {
  const baseline = buildBaselineTrace(unknownObservation("start"));
  const snapshotItems = structuredClone(baseline.items);

  let refState = baseline;
  let rebuiltState = baseline;

  for (const step of laterSteps) {
    const beforeReplay = structuredClone(rebuiltState);
    refState = changeContext(
      refState,
      step.change,
      unknownObservation("mid-session"),
    );
    rebuiltState = changeContext(
      rebuiltState,
      step.change,
      unknownObservation("mid-session"),
      snapshotItems,
    );

    assertMatchesReference(rebuiltState, refState, `unknown:${step.name}`);

    const { input, score, residentTokens } = countViaScoreInput(rebuiltState);
    assert.deepEqual(rebuiltState.available, {
      tokens: null,
      basis: "unknown",
      estimate: true,
    });
    assert.equal(rebuiltState.measurement, undefined);
    assert.equal("freeContext" in input, false);
    assert.equal("totalContext" in input, false);
    assert.equal(residentTokens, 0);
    assert.equal(score.contextCapacity, null);
    assert.equal(score.display, "unknown");
    assert.equal(score.level, null);
    assert.equal(score.itemCount, step.expectedCount);
    assert.equal(score.tokensUsed, step.expectedTokens);
    assert.notDeepEqual(rebuiltState.items, beforeReplay.items);
  }
});

test("user-supplied window control labels capacity as an estimate and reconciles on delayed replay", () => {
  const userWindow = 40_000;
  const baseline = buildBaselineTrace(
    userWindowObservation(userWindow, "start"),
  );
  const snapshotItems = structuredClone(baseline.items);

  let refEstimateState = baseline;
  const estimatedHistory = [];

  for (const step of laterSteps) {
    refEstimateState = changeContext(
      refEstimateState,
      step.change,
      userWindowObservation(userWindow, "mid-session"),
    );
    estimatedHistory.push(refEstimateState);

    const { input, score } = countViaScoreInput(refEstimateState);
    assert.deepEqual(refEstimateState.available, {
      tokens: userWindow,
      basis: "user-setting",
      estimate: true,
    });
    assert.equal(refEstimateState.measurement, undefined);
    assert.equal(input.totalContext, userWindow);
    assert.equal("freeContext" in input, false);
    assert.equal(score.contextCapacity, userWindow);
    assert.equal(score.itemCount, step.expectedCount);
    assert.equal(score.tokensUsed, step.expectedTokens);
  }

  // Later, a delayed mid-session free-space measurement arrives referring to
  // the baseline snapshot. Replaying transitions cleanly from estimate to measured.
  const delayedMeasurement = midSession(32_000, {
    totalWindow: null,
    userSetting: userWindow,
  });
  let measuredRef = baseline;
  let rebuilt = baseline;

  for (let i = 0; i < laterSteps.length; i++) {
    const step = laterSteps[i];
    measuredRef = changeContext(
      measuredRef,
      step.change,
      delayedMeasurement,
      snapshotItems,
    );
    rebuilt = changeContext(
      rebuilt,
      step.change,
      delayedMeasurement,
      snapshotItems,
    );

    assertMatchesReference(rebuilt, measuredRef, `user-reconcile:${step.name}`);
    const { score, residentTokens } = countViaScoreInput(rebuilt);
    assert.deepEqual(rebuilt.available, {
      tokens: 33_000,
      basis: "free-space",
      estimate: false,
    });
    assert.equal(residentTokens, 1_000);
    assert.equal(score.contextCapacity, 33_000);
    assert.equal(score.itemCount, step.expectedCount);
    assert.equal(
      score.itemCount,
      countViaScoreInput(estimatedHistory[i]).score.itemCount,
    );
    assert.equal(score.tokensUsed, step.expectedTokens);
  }
});

test("chat gaps without item changes preserve capacity and score until a new measurement is applied", () => {
  const baseline = buildBaselineTrace(atStart(100_000));
  const snapshotItems = structuredClone(baseline.items);
  const preChatMeasurement = midSession(50_000);

  const afterExpand = changeContext(
    baseline,
    laterSteps[0].change,
    preChatMeasurement,
    snapshotItems,
  );
  const beforeGapSnapshot = structuredClone(afterExpand);
  const beforeGapView = countViaScoreInput(afterExpand);

  // Simulate synthetic chat turns with no item change: state is untouched.
  const chatDeltas = [1_500, 4_000, 2_500];
  let cumulativeChat = 0;
  for (const delta of chatDeltas) {
    cumulativeChat += delta;
    assert.deepEqual(afterExpand, beforeGapSnapshot);
    const currentView = countViaScoreInput(afterExpand);
    assert.deepEqual(currentView.input, beforeGapView.input);
    assert.deepEqual(currentView.score, beforeGapView.score);
  }

  // When a post-chat free-space report is explicitly applied with no item change,
  // capacity drops by the chat gap while counted item tokens stay unchanged.
  const postChatState = changeContext(
    afterExpand,
    { type: "load", items: [] },
    midSession(50_000 - cumulativeChat),
    snapshotItems,
  );
  const postChatView = countViaScoreInput(postChatState);
  assert.equal(postChatView.score.contextCapacity, 51_000 - cumulativeChat);
  assert.equal(postChatView.score.itemCount, beforeGapView.score.itemCount);
  assert.equal(postChatView.score.tokensUsed, beforeGapView.score.tokensUsed);
  assert.equal(postChatView.residentTokens, beforeGapView.residentTokens);
  assert.ok(postChatView.score.percentUsed > beforeGapView.score.percentUsed);

  // Replaying against the pre-chat delayed measurement restores pre-chat capacity.
  const replayedPreChat = changeContext(
    baseline,
    laterSteps[0].change,
    preChatMeasurement,
    snapshotItems,
  );
  assertMatchesReference(replayedPreChat, afterExpand, "pre-chat-replay");
});

test("rejected delayed replay inputs throw without mutating state", () => {
  const baseline = startContext(startWindow(100_000));
  const baselineCopy = structuredClone(baseline);

  assert.throws(
    () =>
      changeContext(
        baseline,
        { type: "load", items: [tool("t", 100)] },
        midSession(50_000),
        [tool("dup", 100), tool("dup", 200)],
      ),
    /duplicate ids in resident snapshot/,
  );
  assert.throws(
    () =>
      changeContext(
        baseline,
        { type: "load", items: [tool("t", 100)] },
        midSession(-1),
        [],
      ),
    RangeError,
  );
  assert.deepEqual(baseline, baselineCopy);
});
