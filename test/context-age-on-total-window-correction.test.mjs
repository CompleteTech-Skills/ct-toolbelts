import assert from "node:assert/strict";
import test from "node:test";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";
import { reportContextMeasurementAge } from "../packages/core/src/context-measurement-age.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";

const guide = { kind: "skill", name: "guide" };
const id = usageItemId(guide);
const skill = (tokens) => ({ id, kind: "skill", tokens });

function guideUsage(tokens, { loaded = true, inContext = true } = {}) {
  return {
    basis: "reported",
    items: [{ ...guide, tokens, loaded, inContext, resident: false }],
  };
}

function checkBridge(state, direct) {
  const { basis, estimate } = direct.available;
  const { input, ...labels } = getScoreInput(state);
  assert.deepEqual(labels, {
    usageBasis: "reported",
    usageEstimate: false,
    contextBasis: basis,
    contextEstimate: estimate,
    estimate,
  });
  assert.deepEqual(state.context, direct);
  const expectedInput = toLoadScoreInput(direct);
  const score = calculateLoadScore(expectedInput);
  assert.deepEqual(input, expectedInput);
  assert.deepEqual(calculateLoadScore(input), score);
  return score;
}

function replay(
  { userSetting = null, totalWindow = null },
  correctionPhase,
  freeSpace,
) {
  const initial = {
    report: { totalWindow: null, freeSpace: null },
    userSetting,
  };
  const firstWindow = {
    phase: totalWindow === null ? "start" : "mid-session",
    report: { totalWindow, freeSpace: null },
    userSetting,
  };
  const correction = {
    phase: correctionPhase,
    report: { totalWindow: 10_000, freeSpace: null },
    userSetting,
  };
  const reading = {
    phase: "mid-session",
    report: { totalWindow: 10_000, freeSpace },
    userSetting,
  };
  const chat = {
    ...reading,
    report: { totalWindow: 10_000, freeSpace: 5_000 },
  };
  const expanded = guideUsage(1_000);
  const observations = [];
  const expectedSteps = [];
  let windowAt = null;
  let readingAt = null;
  let ignored = 0;
  let bridge = startUsageContext(initial);
  let direct = startContext(initial);
  let directBridge = direct;
  checkBridge(bridge, direct);

  function observe(observation, change, expected = {}) {
    const position = observations.length;
    observations.push(observation);
    const { usage, measured, freshMeasurement } = observation;
    bridge = applyUsageContext(bridge, usage, measured);

    // The bridge takes each supplied reading at face value. The age report
    // can also replay an old reading against its original resident snapshot.
    // Conversation alone has no corresponding change in either calculation.
    if (change) {
      directBridge = changeContext(directBridge, change, measured);
      direct = changeContext(
        direct,
        change,
        measured,
        freshMeasurement === false ? [skill(200)] : undefined,
      );
    }
    checkBridge(bridge, directBridge);

    const report = reportContextMeasurementAge(initial, observations);
    const score = checkBridge(report.state, direct);
    const { basis, tokens, estimate } = direct.available;
    assert.deepEqual(report.score, score);
    assert.equal(report.currentDenominatorBasis, basis);
    assert.equal(report.currentDenominatorTokens, tokens);
    assert.equal(report.contextBasis, basis);
    assert.equal(report.contextEstimate, estimate);
    assert.equal(report.usageEstimate, false);
    assert.equal(report.estimate, estimate);

    if (expected.updatedTotalWindow) windowAt = position;
    if (expected.appliedFreeSpaceMeasurement) readingAt = position;
    if (expected.ignoredFreeSpaceMeasurement) ignored++;
    const hasReading = readingAt !== null;
    assert.equal(report.lastTotalWindowPosition, windowAt);
    assert.equal(report.lastMeasurementPosition, readingAt);
    assert.equal(
      report.observationsSinceMeasurement,
      hasReading ? position - readingAt : null,
    );
    assert.equal(report.ignoredFreeSpaceObservations, ignored);
    assert.equal(report.restingOnPriorFreeSpace, hasReading);
    assert.equal(report.freeSpaceTokens, hasReading ? freeSpace : null);
    assert.equal(report.measuredResidentTokens, hasReading ? 200 : 0);
    assert.equal(
      report.postMeasurementTokenDelta,
      hasReading ? score.tokensUsed - 200 : null,
    );
    expectedSteps.push({
      position,
      denominatorBasis: basis,
      denominatorTokens: tokens,
      estimate,
      updatedTotalWindow: false,
      appliedFreeSpaceMeasurement: false,
      ignoredFreeSpaceMeasurement: false,
      deliveries: 0,
      releases: 0,
      retainedUnloads: 0,
      ...expected,
    });
    assert.deepEqual(report.steps, expectedSteps);
    return report;
  }

  const estimated = observe(
    { usage: guideUsage(200), measured: firstWindow },
    { type: "load", items: [skill(200)] },
    { deliveries: 1, updatedTotalWindow: totalWindow !== null },
  );
  assert.equal(
    estimated.currentDenominatorBasis,
    totalWindow === null ? "user-setting" : "total-window",
  );
  assert.equal(estimated.currentDenominatorTokens, totalWindow ?? userSetting);
  assert.equal(estimated.estimate, true);

  // Retaining the text triggers a context update with identical scored items.
  const corrected = observe(
    { usage: guideUsage(200, { loaded: false }), measured: correction },
    { type: "unload", ids: [id] },
    { releases: 1, retainedUnloads: 1, updatedTotalWindow: true },
  );
  assert.equal(corrected.currentDenominatorBasis, "total-window");
  assert.equal(corrected.currentDenominatorTokens, 10_000);
  assert.equal(corrected.estimate, correctionPhase === "mid-session");
  assert.equal(corrected.state.context.measurement, undefined);
  if (estimated.currentDenominatorTokens === 10_000) {
    assert.deepEqual(corrected.score, estimated.score);
  } else {
    assert.ok(corrected.score.rawScore > estimated.score.rawScore);
  }

  // The reading predates the reload. Only the 200-token summary was resident.
  const measured = observe(
    { usage: guideUsage(400), measured: reading },
    { type: "expand", items: [skill(400)] },
    { deliveries: 1, appliedFreeSpaceMeasurement: true },
  );
  assert.equal(measured.currentDenominatorBasis, "free-space");
  assert.equal(measured.currentDenominatorTokens, freeSpace + 200);
  assert.equal(measured.estimate, false);

  const full = observe(
    { usage: expanded, measured: reading, freshMeasurement: false },
    { type: "expand", items: [skill(1_000)] },
    { deliveries: 1 },
  );
  assert.equal(
    full.currentDenominatorTokens,
    measured.currentDenominatorTokens,
  );
  assert.equal(full.deliveriesSinceMeasurement, 1);
  assert.equal(full.score.tokensUsed, 1_000);
  assert.ok(full.score.rawScore > measured.score.rawScore);

  const afterChat = observe({ usage: expanded, measured: chat }, null, {
    ignoredFreeSpaceMeasurement: true,
  });
  assert.deepEqual(afterChat.score, full.score);
  assert.equal(afterChat.deliveriesSinceMeasurement, 1);

  const released = observe(
    {
      usage: guideUsage(1_000, { loaded: false, inContext: false }),
      measured: reading,
      freshMeasurement: false,
    },
    { type: "unload", ids: [id], removedIds: [id] },
    { releases: 1 },
  );
  assert.equal(
    released.currentDenominatorTokens,
    measured.currentDenominatorTokens,
  );
  assert.equal(released.releasesSinceMeasurement, 1);
  assert.equal(released.retainedUnloadsSinceMeasurement, 0);
  assert.equal(released.score.tokensUsed, 0);
  assert.equal(released.score.itemCount, 0);
}

for (const phase of ["start", "mid-session"]) {
  test(`a window correction at ${phase} does not count as a free-space reading`, () => {
    replay({ userSetting: 20_000 }, phase, 7_800);
  });

  test(`an equal window at ${phase} changes the source without changing the score`, () => {
    replay({ userSetting: 10_000 }, phase, 9_800);
  });
}

test("revising a mid-session total updates the window and keeps the estimate label", () => {
  replay({ totalWindow: 20_000 }, "mid-session", 7_800);
});
