import assert from "node:assert/strict";
import test from "node:test";
import { reportContextMeasurementAge } from "../packages/core/src/context-measurement-age.ts";
import { explainContextRemeasurementDrift } from "../packages/core/src/context-remeasurement-drift.ts";

const notes = {
  kind: "skill",
  name: "notes",
  tokens: 600,
  loaded: true,
  resident: true,
  inContext: true,
};
const guide = { ...notes, name: "guide", tokens: 1_000 };
const lookup = {
  kind: "tool",
  serverId: "docs",
  name: "lookup",
  tokens: 700,
  loaded: true,
  resident: false,
  definitionInContext: false,
};
const retained = { ...notes, loaded: false };
const revealed = { ...lookup, definitionInContext: true };
const corrected = { ...guide, tokens: 800 };
const fullGuide = { ...guide, tokens: 1_400 };
const reported = (...items) => ({ basis: "reported", items });

function checkReplay({ totalWindow, firstFreeSpace, userSetting = null }) {
  const start = { report: { totalWindow, freeSpace: null }, userSetting };
  const reading = (freeSpace) => ({
    phase: "mid-session",
    report: { totalWindow, freeSpace },
    userSetting,
  });
  const first = reading(firstFreeSpace);
  const reuse = (usage) => ({
    usage,
    measured: first,
    freshMeasurement: false,
  });
  const loaded = reported(notes, guide, lookup);
  const resized = reported(retained, corrected, revealed);
  const expanded = reported(retained, fullGuide, revealed);
  const observations = [
    { usage: loaded, measured: first },
    { usage: loaded, measured: reading(8_100) },
    reuse(reported(retained, guide, lookup)),
    reuse(reported(retained, guide, revealed)),
    reuse(resized),
    { usage: resized, measured: reading(7_200) },
    { usage: expanded, measured: reading(6_900) },
    { usage: expanded, measured: reading(4_000) },
  ];
  const reports = observations.map((_, index) =>
    reportContextMeasurementAge(start, observations.slice(0, index + 1)),
  );

  const { steps } = reports.at(-1);
  const applied = steps
    .filter((step) => step.appliedFreeSpaceMeasurement)
    .map((step) => step.position);
  const ignored = steps
    .filter((step) => step.ignoredFreeSpaceMeasurement)
    .map((step) => step.position);
  assert.deepEqual(applied, firstFreeSpace === null ? [6] : [0, 6]);
  assert.deepEqual(ignored, [1, 5, 7]);
  for (const position of ignored) {
    const before = reports[position - 1];
    const after = reports[position];
    assert.deepEqual(after.score, before.score);
    assert.deepEqual(
      after.state.context.measurement,
      before.state.context.measurement,
    );
    assert.equal(after.lastMeasurementPosition, before.lastMeasurementPosition);
  }

  // The reading precedes the change that triggered it. Use the residents
  // captured at that position, before the full instructions enter context.
  const accepted = applied.map((position) => ({
    ...reports[position].state.context.measurement,
    totalWindow: observations[position].measured.report.totalWindow,
  }));
  const latest = accepted.at(-1);
  const drift = explainContextRemeasurementDrift({
    previous: accepted.at(-2) ?? null,
    next: { freeSpace: latest.freeSpace, totalWindow: latest.totalWindow },
    currentVisibleItems: latest.residentItems,
  });
  return { reports, drift };
}

test("only accepted readings bracket the visible token changes and unexplained drift", () => {
  const { reports, drift } = checkReplay({
    totalWindow: 20_000,
    firstFreeSpace: 8_400,
  });
  const [first, , unloaded, shown, resized, longerChat, fresh, last] = reports;
  assert.deepEqual(
    reports.map((r) => r.observationsSinceMeasurement),
    [0, 1, 2, 3, 4, 5, 0, 1],
  );
  assert.deepEqual(
    reports.map((r) => r.ignoredFreeSpaceObservations),
    [0, 1, 1, 1, 1, 2, 2, 3],
  );

  for (const report of reports.slice(0, 6)) {
    assert.equal(report.lastMeasurementPosition, 0);
    assert.equal(report.freeSpaceTokens, 8_400);
    assert.equal(report.measuredResidentTokens, 1_600);
    assert.equal(report.currentDenominatorTokens, 10_000);
    assert.equal(report.currentDenominatorBasis, "free-space");
    assert.equal(report.estimate, false);
  }
  assert.equal(first.score.itemCount, 2);
  assert.equal(first.score.display, "41");
  assert.deepEqual(unloaded.score, first.score);
  assert.equal(unloaded.retainedUnloadsSinceMeasurement, 1);
  assert.equal(unloaded.postMeasurementTokenDelta, 0);
  assert.equal(shown.score.itemCount, 3);
  assert.equal(shown.postMeasurementTokenDelta, revealed.tokens);
  assert.equal(longerChat.deliveriesSinceMeasurement, 1);
  assert.equal(longerChat.releasesSinceMeasurement, 2);
  assert.equal(longerChat.retainedUnloadsSinceMeasurement, 1);

  // The window is unchanged. Retained text still occupies its original size.
  const before = notes.tokens + guide.tokens;
  const after = retained.tokens + corrected.tokens + revealed.tokens;
  const expectedFreeSpaceChange = before - after;
  const observedFreeSpaceChange = 6_900 - 8_400;
  assert.equal(resized.postMeasurementTokenDelta, after - before);
  assert.equal(fresh.measuredResidentTokens, after);
  assert.equal(fresh.score.display, "76.5");
  assert.equal(
    fresh.postMeasurementTokenDelta,
    fullGuide.tokens - corrected.tokens,
  );
  assert.equal(fresh.currentDenominatorTokens, 6_900 + after);
  assert.equal(fresh.deliveriesSinceMeasurement, 0);
  assert.equal(fresh.releasesSinceMeasurement, 0);
  assert.equal(fresh.retainedUnloadsSinceMeasurement, 0);
  assert.equal(last.lastMeasurementPosition, 6);
  assert.equal(last.freeSpaceTokens, 6_900);
  assert.deepEqual(drift, {
    status: "measured",
    observedFreeSpaceChange,
    expectedFreeSpaceChange,
    unexplainedFreeSpaceChange:
      observedFreeSpaceChange - expectedFreeSpaceChange,
    estimated: false,
    estimatedInputs: [],
  });
  assert.equal(
    drift.unexplainedFreeSpaceChange,
    fresh.currentDenominatorTokens - first.currentDenominatorTokens,
  );
});

test("a user setting cannot supply a missing window change between real readings", () => {
  const { drift } = checkReplay({
    totalWindow: null,
    firstFreeSpace: 8_400,
    userSetting: 16_000,
  });
  assert.deepEqual(drift, {
    status: "measured",
    observedFreeSpaceChange: -1_500,
    expectedFreeSpaceChange: -500,
    unexplainedFreeSpaceChange: -1_000,
    estimated: true,
    estimatedInputs: ["total-window-change"],
  });
});

for (const userSetting of [16_000, null]) {
  const basis = userSetting === null ? "unknown" : "user-setting";
  test(`drift stays unknown without an initial reading (${basis})`, () => {
    const { reports, drift } = checkReplay({
      totalWindow: null,
      firstFreeSpace: null,
      userSetting,
    });
    for (const report of reports.slice(0, 6)) {
      assert.equal(report.currentDenominatorBasis, basis);
      assert.equal(report.currentDenominatorTokens, userSetting);
      assert.equal(report.contextEstimate, true);
      assert.equal(report.usageEstimate, false);
      assert.equal(report.estimate, true);
      assert.equal(report.steps.at(-1).estimate, true);
      assert.equal(report.restingOnPriorFreeSpace, false);
      assert.equal(report.lastMeasurementPosition, null);
      assert.equal(report.observationsSinceMeasurement, null);
      assert.equal(report.freeSpaceTokens, null);
      assert.equal(report.postMeasurementTokenDelta, null);
    }
    const [longerChat, fresh] = reports.slice(5);
    assert.equal(longerChat.ignoredFreeSpaceObservations, 2);
    assert.equal(longerChat.score.tokensUsed, 2_100);
    if (userSetting === null) {
      assert.equal(longerChat.score.display, "unknown");
      assert.equal(longerChat.score.rawScore, null);
      assert.equal(longerChat.score.level, null);
    } else {
      assert.equal(longerChat.score.display, "34.3");
    }
    assert.equal(fresh.lastMeasurementPosition, 6);
    assert.equal(fresh.observationsSinceMeasurement, 0);
    assert.equal(fresh.currentDenominatorBasis, "free-space");
    assert.equal(fresh.currentDenominatorTokens, 9_000);
    assert.equal(fresh.contextEstimate, false);
    assert.equal(fresh.estimate, false);
    assert.equal(fresh.score.display, "76.5");
    assert.deepEqual(drift, {
      status: "missing-prior-measurement",
      observedFreeSpaceChange: null,
      expectedFreeSpaceChange: null,
      unexplainedFreeSpaceChange: null,
      estimated: false,
      estimatedInputs: [],
    });
  });
}
