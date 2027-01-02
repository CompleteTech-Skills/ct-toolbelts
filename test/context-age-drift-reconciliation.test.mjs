import assert from "node:assert/strict";
import test from "node:test";
import { reportContextMeasurementAge } from "../packages/core/src/context-measurement-age.ts";
import { explainContextRemeasurementDrift } from "../packages/core/src/context-remeasurement-drift.ts";
import { explainLoadScoreChange } from "../packages/core/src/score-change-attribution.ts";

const startWindow = (totalWindow = 20_000, userSetting = 40_000) => ({
  report: { totalWindow, freeSpace: null },
  userSetting,
});

const midReading = (freeSpace, totalWindow = null, userSetting = 40_000) => ({
  phase: "mid-session",
  report: { totalWindow, freeSpace },
  userSetting,
});

const skill = (name, tokens, extra = {}) => ({
  kind: "skill",
  name,
  tokens,
  loaded: true,
  resident: true,
  inContext: true,
  ...extra,
});

const tool = (serverId, name, tokens, extra = {}) => ({
  kind: "tool",
  serverId,
  name,
  tokens,
  loaded: true,
  resident: true,
  inContext: true,
  ...extra,
});

const reported = (items) => ({ basis: "reported", items });
const estimatedUsage = (items) => ({ basis: "estimated", items });

function snapshotFromState(state, totalWindow) {
  assert.ok(
    state.context.measurement,
    "expected an active free-space measurement",
  );
  return {
    freeSpace: state.context.measurement.freeSpace,
    totalWindow,
    residentItems: state.context.measurement.residentItems.map(
      ({ id, tokens }) => ({ id, tokens }),
    ),
  };
}

function independentCapacity(freeSpace, residentItems) {
  return (
    freeSpace + residentItems.reduce((total, item) => total + item.tokens, 0)
  );
}

test("chat alone preserves active capacity while skill expansion and partial tool release attribute drift", () => {
  const initial = startWindow(20_000, 40_000);
  const guideInitial = skill("guide", 500, { residentTokens: 500 });
  const searchInitial = tool("docs", "search", 1_000, {
    residentTokens: 1_000,
  });

  const guideExpanded = skill("guide", 1_200, { residentTokens: 500 });
  const searchPartialRelease = tool("docs", "search", 400, {
    loaded: false,
    resident: true,
    inContext: true,
    residentTokens: 1_000,
  });

  const observations = [
    {
      usage: reported([guideInitial, searchInitial]),
      measured: midReading(18_500, 20_000),
    },
    {
      usage: reported([guideInitial, searchInitial]),
      measured: midReading(17_000, 20_000),
    },
    {
      usage: reported([guideInitial, searchInitial]),
      measured: midReading(15_500, 20_000),
    },
    {
      usage: reported([guideExpanded, searchPartialRelease]),
      measured: midReading(14_400, 20_000),
    },
    {
      usage: reported([guideExpanded, searchPartialRelease]),
      measured: midReading(13_900, 20_000),
    },
  ];

  const [obs0, obs1, obs2, obs3, obs4] = observations.map((_, index) =>
    reportContextMeasurementAge(initial, observations.slice(0, index + 1)),
  );

  // Observation 0 establishes the active free-space measurement.
  assert.equal(obs0.lastMeasurementPosition, 0);
  assert.equal(obs0.observationsSinceMeasurement, 0);
  assert.equal(obs0.currentDenominatorBasis, "free-space");
  assert.equal(obs0.restingOnPriorFreeSpace, true);
  assert.equal(obs0.freeSpaceTokens, 18_500);
  assert.equal(obs0.measuredResidentTokens, 1_500);
  assert.equal(
    obs0.currentDenominatorTokens,
    independentCapacity(18_500, obs0.state.context.measurement.residentItems),
  );
  assert.equal(obs0.currentDenominatorTokens, 20_000);
  assert.equal(obs0.score.tokensUsed, 1_500);
  assert.equal(obs0.postMeasurementTokenDelta, 0);
  assert.equal(obs0.estimate, false);
  assert.equal(obs0.steps[0].appliedFreeSpaceMeasurement, true);

  // Without a prior free-space measurement, drift reports missing prior evidence.
  assert.deepEqual(
    explainContextRemeasurementDrift({
      previous: null,
      next: { freeSpace: 18_500, totalWindow: 20_000 },
      currentVisibleItems: [
        { id: '["skill","guide"]', tokens: 500 },
        { id: '["tool","docs","search"]', tokens: 1_000 },
      ],
    }),
    {
      status: "missing-prior-measurement",
      observedFreeSpaceChange: null,
      expectedFreeSpaceChange: null,
      unexplainedFreeSpaceChange: null,
      estimated: false,
      estimatedInputs: [],
    },
  );

  const snap0 = snapshotFromState(obs0.state, 20_000);

  // Chat-only observations vary reported free space without shifting capacity or score.
  for (const [report, expectedIndex, expectedFree] of [
    [obs1, 1, 17_000],
    [obs2, 2, 15_500],
  ]) {
    assert.equal(report.lastMeasurementPosition, 0);
    assert.equal(report.observationsSinceMeasurement, expectedIndex);
    assert.equal(report.ignoredFreeSpaceObservations, expectedIndex);
    assert.equal(report.deliveriesSinceMeasurement, 0);
    assert.equal(report.releasesSinceMeasurement, 0);
    assert.equal(report.retainedUnloadsSinceMeasurement, 0);
    assert.equal(report.freeSpaceTokens, 18_500);
    assert.equal(report.measuredResidentTokens, 1_500);
    assert.equal(report.currentDenominatorTokens, 20_000);
    assert.equal(report.score.rawScore, obs0.score.rawScore);
    assert.equal(report.score.tokensUsed, 1_500);
    assert.equal(report.postMeasurementTokenDelta, 0);
    assert.equal(report.estimate, false);
    assert.equal(
      report.steps[expectedIndex].appliedFreeSpaceMeasurement,
      false,
    );
    assert.equal(report.steps[expectedIndex].ignoredFreeSpaceMeasurement, true);

    const drift = explainContextRemeasurementDrift({
      previous: snap0,
      next: { freeSpace: expectedFree, totalWindow: 20_000 },
      currentVisibleItems: snap0.residentItems,
    });
    assert.deepEqual(drift, {
      status: "measured",
      observedFreeSpaceChange: expectedFree - 18_500,
      expectedFreeSpaceChange: 0,
      unexplainedFreeSpaceChange: expectedFree - 18_500,
      estimated: false,
      estimatedInputs: [],
    });
  }

  // Observation 3 expands the skill (+700) and partially releases the tool (-600,
  // 400 retained in context). Active capacity sums new free space + pre-observation
  // resident snapshot (14_400 + 1_500 = 15_900).
  assert.equal(obs3.lastMeasurementPosition, 3);
  assert.equal(obs3.observationsSinceMeasurement, 0);
  assert.equal(obs3.ignoredFreeSpaceObservations, 2);
  assert.equal(obs3.deliveriesSinceMeasurement, 0);
  assert.equal(obs3.releasesSinceMeasurement, 0);
  assert.equal(obs3.retainedUnloadsSinceMeasurement, 0);
  assert.equal(obs3.steps[3].appliedFreeSpaceMeasurement, true);
  assert.equal(obs3.steps[3].deliveries, 1);
  assert.equal(obs3.steps[3].releases, 1);
  assert.equal(obs3.steps[3].retainedUnloads, 1);
  assert.equal(obs3.freeSpaceTokens, 14_400);
  assert.equal(obs3.measuredResidentTokens, 1_500);
  assert.equal(
    obs3.currentDenominatorTokens,
    independentCapacity(14_400, obs3.state.context.measurement.residentItems),
  );
  assert.equal(obs3.currentDenominatorTokens, 15_900);
  assert.equal(obs3.score.tokensUsed, 1_600);
  assert.equal(obs3.postMeasurementTokenDelta, 100);
  assert.equal(obs3.estimate, false);

  const visibleAtObs3 = [
    { id: '["skill","guide"]', tokens: 1_200 },
    { id: '["tool","docs","search"]', tokens: 400 },
  ];
  const drift0To3 = explainContextRemeasurementDrift({
    previous: snap0,
    next: { freeSpace: 14_400, totalWindow: 20_000 },
    currentVisibleItems: visibleAtObs3,
  });
  assert.deepEqual(drift0To3, {
    status: "measured",
    observedFreeSpaceChange: -4_100,
    expectedFreeSpaceChange: -100,
    unexplainedFreeSpaceChange: -4_000,
    estimated: false,
    estimatedInputs: [],
  });

  // Verify score change attribution separates item token growth from capacity drop.
  const attribution = explainLoadScoreChange(
    obs2.state.scoreInput,
    obs3.state.scoreInput,
  );
  assert.equal(attribution.before.tokensUsed, 1_500);
  assert.equal(attribution.after.tokensUsed, 1_600);
  assert.equal(attribution.before.contextCapacity, 20_000);
  assert.equal(attribution.after.contextCapacity, 15_900);
  assert.equal(attribution.after.itemCount, 2);

  // Subsequent chat-only observation leaves observation 3 as the active source.
  assert.equal(obs4.lastMeasurementPosition, 3);
  assert.equal(obs4.observationsSinceMeasurement, 1);
  assert.equal(obs4.ignoredFreeSpaceObservations, 3);
  assert.equal(obs4.freeSpaceTokens, 14_400);
  assert.equal(obs4.currentDenominatorTokens, 15_900);
  assert.equal(obs4.score.rawScore, obs3.score.rawScore);
});

test("coincident window size change accounts for total window shift while keeping residual drift separate", () => {
  const initial = startWindow(20_000, 40_000);
  const guideInitial = skill("guide", 500, { residentTokens: 500 });
  const searchInitial = tool("docs", "search", 1_000, {
    residentTokens: 1_000,
  });
  const guideExpanded = skill("guide", 1_200, { residentTokens: 500 });
  const searchPartialRelease = tool("docs", "search", 400, {
    loaded: false,
    resident: true,
    inContext: true,
    residentTokens: 1_000,
  });

  const observations = [
    {
      usage: reported([guideInitial, searchInitial]),
      measured: midReading(18_500, 20_000),
    },
    {
      usage: reported([guideInitial, searchInitial]),
      measured: midReading(16_000, 20_000),
    },
    {
      usage: reported([guideExpanded, searchPartialRelease]),
      measured: midReading(18_400, 24_000),
    },
  ];

  const obs0 = reportContextMeasurementAge(initial, observations.slice(0, 1));
  const obs2 = reportContextMeasurementAge(initial, observations);

  // Free-space measurement takes precedence over total-window mid-session.
  assert.equal(obs2.lastMeasurementPosition, 2);
  assert.equal(obs2.lastTotalWindowPosition, null);
  assert.equal(obs2.currentDenominatorBasis, "free-space");
  assert.equal(obs2.restingOnPriorFreeSpace, true);
  assert.equal(obs2.freeSpaceTokens, 18_400);
  assert.equal(obs2.measuredResidentTokens, 1_500);
  assert.equal(
    obs2.currentDenominatorTokens,
    independentCapacity(18_400, obs2.state.context.measurement.residentItems),
  );
  assert.equal(obs2.currentDenominatorTokens, 19_900);
  assert.equal(obs2.score.tokensUsed, 1_600);
  assert.equal(obs2.postMeasurementTokenDelta, 100);
  assert.equal(obs2.estimate, false);

  const snap0 = snapshotFromState(obs0.state, 20_000);
  const drift = explainContextRemeasurementDrift({
    previous: snap0,
    next: { freeSpace: 18_400, totalWindow: 24_000 },
    currentVisibleItems: [
      { id: '["skill","guide"]', tokens: 1_200 },
      { id: '["tool","docs","search"]', tokens: 400 },
    ],
  });

  // +4_000 window increase minus +100 net occupancy = +3_900 expected.
  // Observed change is -100, leaving -4_000 unexplained (chat consumption).
  assert.deepEqual(drift, {
    status: "measured",
    observedFreeSpaceChange: -100,
    expectedFreeSpaceChange: 3_900,
    unexplainedFreeSpaceChange: -4_000,
    estimated: false,
    estimatedInputs: [],
  });

  // Window-only update (freeSpace: null) during the same item change marks estimate.
  const windowOnly = reportContextMeasurementAge(initial, [
    observations[0],
    {
      usage: reported([guideExpanded, searchPartialRelease]),
      measured: midReading(null, 24_000),
    },
  ]);
  assert.equal(windowOnly.lastMeasurementPosition, 0);
  assert.equal(windowOnly.lastTotalWindowPosition, 1);
  assert.equal(windowOnly.currentDenominatorBasis, "total-window");
  assert.equal(windowOnly.currentDenominatorTokens, 24_000);
  assert.equal(windowOnly.restingOnPriorFreeSpace, false);
  assert.equal(windowOnly.estimate, true);
  assert.equal(windowOnly.contextEstimate, true);
  assert.equal(windowOnly.steps[1].updatedTotalWindow, true);

  assert.deepEqual(
    explainContextRemeasurementDrift({
      previous: snap0,
      next: { freeSpace: null, totalWindow: 24_000 },
      currentVisibleItems: [
        { id: '["skill","guide"]', tokens: 1_200 },
        { id: '["tool","docs","search"]', tokens: 400 },
      ],
    }),
    {
      status: "missing-next-measurement",
      observedFreeSpaceChange: null,
      expectedFreeSpaceChange: null,
      unexplainedFreeSpaceChange: null,
      estimated: false,
      estimatedInputs: [],
    },
  );
});

test("stale measurement marked freshMeasurement: false keeps prior capacity and counts transitions", () => {
  const initial = startWindow(20_000, 40_000);
  const guideInitial = skill("guide", 500, { residentTokens: 500 });
  const searchInitial = tool("docs", "search", 1_000, {
    residentTokens: 1_000,
  });
  const guideExpanded = skill("guide", 1_200, { residentTokens: 500 });
  const searchPartialRelease = tool("docs", "search", 400, {
    loaded: false,
    resident: true,
    inContext: true,
    residentTokens: 1_000,
  });

  const report = reportContextMeasurementAge(initial, [
    {
      usage: reported([guideInitial, searchInitial]),
      measured: midReading(18_500, 20_000),
    },
    {
      usage: reported([guideExpanded, searchPartialRelease]),
      measured: midReading(14_400, 20_000),
      freshMeasurement: false,
    },
    {
      usage: reported([guideExpanded, searchPartialRelease]),
      measured: midReading(14_400, 20_000),
      freshMeasurement: true,
    },
  ]);

  assert.equal(report.lastMeasurementPosition, 0);
  assert.equal(report.observationsSinceMeasurement, 2);
  assert.equal(report.deliveriesSinceMeasurement, 1);
  assert.equal(report.releasesSinceMeasurement, 1);
  assert.equal(report.retainedUnloadsSinceMeasurement, 1);
  assert.equal(report.ignoredFreeSpaceObservations, 1);
  assert.equal(report.freeSpaceTokens, 18_500);
  assert.equal(report.measuredResidentTokens, 1_500);
  assert.equal(report.currentDenominatorTokens, 20_000);
  assert.equal(report.score.tokensUsed, 1_600);
  assert.equal(report.postMeasurementTokenDelta, 100);
  assert.equal(report.steps[1].appliedFreeSpaceMeasurement, false);
  assert.equal(report.steps[1].ignoredFreeSpaceMeasurement, false);
  assert.equal(report.steps[2].ignoredFreeSpaceMeasurement, true);
});

test("user-setting estimate and estimated usage keep uncertainty visible across chat and remeasurement", () => {
  const initial = startWindow(null, 12_000);
  const guideInitial = skill("guide", 500, { residentTokens: 500 });
  const searchInitial = tool("docs", "search", 1_000, {
    residentTokens: 1_000,
  });
  const guideExpanded = skill("guide", 1_200, { residentTokens: 500 });
  const searchPartialRelease = tool("docs", "search", 400, {
    loaded: false,
    resident: true,
    inContext: true,
    residentTokens: 1_000,
  });

  const obs0 = reportContextMeasurementAge(initial, [
    {
      usage: estimatedUsage([guideInitial, searchInitial]),
    },
  ]);
  assert.equal(obs0.currentDenominatorBasis, "user-setting");
  assert.equal(obs0.currentDenominatorTokens, 12_000);
  assert.equal(obs0.restingOnPriorFreeSpace, false);
  assert.equal(obs0.usageBasis, "estimated");
  assert.equal(obs0.usageEstimate, true);
  assert.equal(obs0.contextEstimate, true);
  assert.equal(obs0.estimate, true);
  assert.equal(obs0.lastMeasurementPosition, null);

  // Chat-only observation with no reported free space stays on user estimate.
  const obs1 = reportContextMeasurementAge(initial, [
    { usage: estimatedUsage([guideInitial, searchInitial]) },
    {
      usage: estimatedUsage([guideInitial, searchInitial]),
      measured: midReading(null, null, 12_000),
    },
  ]);
  assert.equal(obs1.currentDenominatorBasis, "user-setting");
  assert.equal(obs1.currentDenominatorTokens, 12_000);
  assert.equal(obs1.estimate, true);
  assert.equal(obs1.contextEstimate, true);
  assert.equal(obs1.usageEstimate, true);

  // A mid-session free-space reading clears contextEstimate, while usageEstimate stays true.
  const obs2 = reportContextMeasurementAge(initial, [
    { usage: estimatedUsage([guideInitial, searchInitial]) },
    {
      usage: estimatedUsage([guideInitial, searchInitial]),
      measured: midReading(10_500, null, 12_000),
    },
    {
      usage: estimatedUsage([guideExpanded, searchPartialRelease]),
      measured: midReading(9_400, null, 12_000),
    },
  ]);
  assert.equal(obs2.lastMeasurementPosition, 2);
  assert.equal(obs2.currentDenominatorBasis, "free-space");
  assert.equal(obs2.restingOnPriorFreeSpace, true);
  assert.equal(obs2.freeSpaceTokens, 9_400);
  assert.equal(obs2.measuredResidentTokens, 1_500);
  assert.equal(
    obs2.currentDenominatorTokens,
    independentCapacity(9_400, obs2.state.context.measurement.residentItems),
  );
  assert.equal(obs2.currentDenominatorTokens, 10_900);
  assert.equal(obs2.contextEstimate, false);
  assert.equal(obs2.usageEstimate, true);
  assert.equal(obs2.estimate, true);

  // Drift explanation preserves estimated flags for both items and missing window size.
  const drift = explainContextRemeasurementDrift({
    previous: {
      freeSpace: 10_500,
      totalWindow: null,
      residentItems: [
        { id: '["skill","guide"]', tokens: 500, estimated: true },
        { id: '["tool","docs","search"]', tokens: 1_000, estimated: true },
      ],
    },
    next: { freeSpace: 9_400, totalWindow: null },
    currentVisibleItems: [
      { id: '["skill","guide"]', tokens: 1_200, estimated: true },
      { id: '["tool","docs","search"]', tokens: 400, estimated: true },
    ],
  });
  assert.deepEqual(drift, {
    status: "measured",
    observedFreeSpaceChange: -1_100,
    expectedFreeSpaceChange: -100,
    unexplainedFreeSpaceChange: -1_000,
    estimated: true,
    estimatedInputs: [
      '["skill","guide"]',
      '["tool","docs","search"]',
      "total-window-change",
    ],
  });
});

test("missing observations keep capacity unknown and never masquerade as measured zero", () => {
  const initial = startWindow(null, null);
  const empty = reportContextMeasurementAge(initial, []);
  assert.equal(empty.currentDenominatorBasis, "unknown");
  assert.equal(empty.currentDenominatorTokens, null);
  assert.equal(empty.restingOnPriorFreeSpace, false);
  assert.equal(empty.estimate, true);
  assert.equal(empty.contextEstimate, true);
  assert.equal(empty.score.rawScore, null);
  assert.equal(empty.score.display, "unknown");
  assert.equal(empty.lastMeasurementPosition, null);

  // Moving from a prior free-space reading to missing observations drops back to unknown.
  const guideInitial = skill("guide", 500, { residentTokens: 500 });
  const guideExpanded = skill("guide", 1_200, { residentTokens: 500 });
  const dropped = reportContextMeasurementAge(initial, [
    {
      usage: reported([guideInitial]),
      measured: midReading(9_500, null, null),
    },
    {
      usage: reported([guideExpanded]),
      measured: midReading(null, null, null),
    },
  ]);

  assert.equal(dropped.lastMeasurementPosition, 0);
  assert.equal(dropped.observationsSinceMeasurement, 1);
  assert.equal(dropped.deliveriesSinceMeasurement, 1);
  assert.equal(dropped.currentDenominatorBasis, "unknown");
  assert.equal(dropped.currentDenominatorTokens, null);
  assert.equal(dropped.restingOnPriorFreeSpace, false);
  assert.equal(dropped.freeSpaceTokens, null);
  assert.equal(dropped.estimate, true);
  assert.equal(dropped.contextEstimate, true);
  assert.equal(dropped.score.display, "unknown");

  assert.deepEqual(
    explainContextRemeasurementDrift({
      previous: {
        freeSpace: 9_500,
        totalWindow: null,
        residentItems: [{ id: '["skill","guide"]', tokens: 500 }],
      },
      next: { freeSpace: null, totalWindow: null },
      currentVisibleItems: [{ id: '["skill","guide"]', tokens: 1_200 }],
    }),
    {
      status: "missing-next-measurement",
      observedFreeSpaceChange: null,
      expectedFreeSpaceChange: null,
      unexplainedFreeSpaceChange: null,
      estimated: false,
      estimatedInputs: [],
    },
  );
});

test("reconciliation leaves supplied observations and snapshots unmutated", () => {
  const initial = startWindow(20_000, 40_000);
  const observations = [
    {
      usage: reported([skill("guide", 500, { residentTokens: 500 })]),
      measured: midReading(19_500, 20_000),
    },
    {
      usage: reported([skill("guide", 1_200, { residentTokens: 500 })]),
      measured: midReading(18_300, 20_000),
    },
  ];
  const previous = {
    freeSpace: 19_500,
    totalWindow: 20_000,
    residentItems: [{ id: '["skill","guide"]', tokens: 500 }],
  };
  const next = { freeSpace: 18_300, totalWindow: 20_000 };
  const currentVisibleItems = [{ id: '["skill","guide"]', tokens: 1_200 }];

  const obsCopy = structuredClone(observations);
  const driftCopy = structuredClone({ previous, next, currentVisibleItems });

  reportContextMeasurementAge(initial, observations);
  explainContextRemeasurementDrift({ previous, next, currentVisibleItems });

  assert.deepEqual(observations, obsCopy);
  assert.deepEqual({ previous, next, currentVisibleItems }, driftCopy);
});
