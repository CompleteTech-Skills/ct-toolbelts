import assert from "node:assert/strict";
import test from "node:test";
import { breakdownContextCapacity } from "../packages/core/src/context-capacity-ledger.ts";
import { reportContextMeasurementAge } from "../packages/core/src/context-measurement-age.ts";

const START_WINDOW = 100_000;
const USER_WINDOW = 40_000;
const RETAINED_TOKENS = 600;
const EQUAL_SWAP_TOKENS = 400;
const INITIAL_FREE = 49_000;
const IGNORED_FREE = 46_000;
const FRESH_FREE = 45_000;

const startWindow = (totalWindow = START_WINDOW, userSetting = null) => ({
  report: { totalWindow, freeSpace: null },
  userSetting,
});

const midFreeSpace = (freeSpace, userSetting = null) => ({
  phase: "mid-session",
  report: { totalWindow: null, freeSpace },
  userSetting,
});

const reported = (items) => ({ basis: "reported", items });

function makeItems({
  retainedLoaded = true,
  leavingPresent = true,
  toolDefined = false,
} = {}) {
  return [
    {
      kind: "skill",
      name: "guide",
      tokens: RETAINED_TOKENS,
      loaded: retainedLoaded,
      resident: true,
      residentTokens: RETAINED_TOKENS,
      inContext: true,
    },
    {
      kind: "skill",
      name: "legacy",
      tokens: EQUAL_SWAP_TOKENS,
      loaded: leavingPresent,
      resident: true,
      residentTokens: EQUAL_SWAP_TOKENS,
      inContext: leavingPresent,
    },
    {
      kind: "tool",
      serverId: "docs",
      name: "lookup",
      tokens: EQUAL_SWAP_TOKENS,
      loaded: true,
      resident: false,
      inContext: toolDefined,
      definitionInContext: toolDefined,
    },
  ];
}

function reconcilePrefix(report, breakdown, expected) {
  assert.equal(report.observationCount, expected.observationCount);
  assert.equal(
    report.lastMeasurementPosition,
    expected.lastMeasurementPosition,
  );
  assert.equal(
    report.observationsSinceMeasurement,
    expected.observationsSinceMeasurement,
  );
  assert.equal(
    report.deliveriesSinceMeasurement,
    expected.deliveriesSinceMeasurement,
  );
  assert.equal(
    report.releasesSinceMeasurement,
    expected.releasesSinceMeasurement,
  );
  assert.equal(
    report.retainedUnloadsSinceMeasurement,
    expected.retainedUnloadsSinceMeasurement,
  );
  assert.equal(
    report.ignoredFreeSpaceObservations,
    expected.ignoredFreeSpaceObservations,
  );
  assert.equal(report.currentDenominatorBasis, expected.denominatorBasis);
  assert.equal(report.currentDenominatorTokens, expected.denominatorTokens);
  assert.equal(breakdown.basis, expected.ledgerBasis);
  assert.equal(breakdown.availableTokens, expected.denominatorTokens);
  assert.equal(report.freeSpaceTokens, expected.freeSpaceTokens);
  assert.equal(breakdown.freeSpaceTokens, expected.freeSpaceTokens);
  assert.equal(report.restingOnPriorFreeSpace, expected.restingOnPrior);
  assert.equal(report.estimate, expected.estimate);
  assert.equal(report.contextEstimate, expected.estimate);
  assert.equal(report.usageEstimate, false);

  if (expected.measuredByKind === null) {
    assert.equal(breakdown.measured, null);
    assert.equal(breakdown.sinceMeasurement, null);
    assert.equal(report.postMeasurementTokenDelta, null);
    assert.equal(report.measuredResidentTokens, 0);
  } else {
    assert.deepEqual(breakdown.measured, {
      residentTokens: expected.measuredResidentTokens,
      byKind: expected.measuredByKind,
    });
    assert.equal(
      report.measuredResidentTokens,
      expected.measuredResidentTokens,
    );
    assert.deepEqual(breakdown.sinceMeasurement, expected.sinceMeasurement);
    assert.equal(
      report.postMeasurementTokenDelta,
      expected.currentResidentTokens - expected.measuredResidentTokens,
    );
  }

  assert.deepEqual(breakdown.current, {
    residentTokens: expected.currentResidentTokens,
    byKind: expected.currentByKind,
  });
  assert.equal(report.score.tokensUsed, expected.currentResidentTokens);
  assert.equal(report.score.contextCapacity, expected.denominatorTokens);

  const step = report.steps.at(-1);
  assert.equal(step.appliedFreeSpaceMeasurement, expected.stepAppliedFreeSpace);
  assert.equal(step.ignoredFreeSpaceMeasurement, expected.stepIgnoredFreeSpace);
  assert.equal(step.deliveries, expected.stepDeliveries);
  assert.equal(step.releases, expected.stepReleases);
  assert.equal(step.retainedUnloads, expected.stepRetainedUnloads);
  assert.equal(step.denominatorBasis, expected.denominatorBasis);
  assert.equal(step.denominatorTokens, expected.denominatorTokens);
  assert.equal(step.estimate, expected.estimate);
}

test("reconciles equal-size definition turnover, retained unload, stale chat reading, and fresh measurement", () => {
  const initial = startWindow(START_WINDOW);
  const observations = [
    // 0: Initial accepted free-space reading with both skills resident and tool definition absent.
    {
      usage: reported(makeItems()),
      measured: midFreeSpace(INITIAL_FREE),
    },
    // 1: First lookup of tool definition (400) coincides with legacy skill (400) leaving context.
    {
      usage: reported(
        makeItems({
          retainedLoaded: true,
          leavingPresent: false,
          toolDefined: true,
        }),
      ),
      measured: midFreeSpace(INITIAL_FREE),
      freshMeasurement: false,
    },
    // 2: Retained unload of guide skill (600) keeps its tokens in context.
    {
      usage: reported(
        makeItems({
          retainedLoaded: false,
          leavingPresent: false,
          toolDefined: true,
        }),
      ),
      measured: midFreeSpace(INITIAL_FREE),
      freshMeasurement: false,
    },
    // 3: Conversation-only step carries a stale free-space reading with no load change.
    {
      usage: reported(
        makeItems({
          retainedLoaded: false,
          leavingPresent: false,
          toolDefined: true,
        }),
      ),
      measured: midFreeSpace(IGNORED_FREE),
    },
    // 4: Reloading guide accepts a genuinely fresh free-space reading and rebases the baseline.
    {
      usage: reported(
        makeItems({
          retainedLoaded: true,
          leavingPresent: false,
          toolDefined: true,
        }),
      ),
      measured: midFreeSpace(FRESH_FREE),
      freshMeasurement: true,
    },
  ];

  const expectedPrefixes = [
    {
      observationCount: 1,
      lastMeasurementPosition: 0,
      observationsSinceMeasurement: 0,
      deliveriesSinceMeasurement: 0,
      releasesSinceMeasurement: 0,
      retainedUnloadsSinceMeasurement: 0,
      ignoredFreeSpaceObservations: 0,
      denominatorBasis: "free-space",
      ledgerBasis: "measurement",
      denominatorTokens: INITIAL_FREE + 1_000,
      freeSpaceTokens: INITIAL_FREE,
      restingOnPrior: true,
      estimate: false,
      measuredResidentTokens: 1_000,
      measuredByKind: { skill: 1_000, tool: 0 },
      currentResidentTokens: 1_000,
      currentByKind: { skill: 1_000, tool: 0 },
      sinceMeasurement: {
        additions: { skill: 0, tool: 0 },
        expansions: { skill: 0, tool: 0 },
        released: { skill: 0, tool: 0 },
      },
      stepAppliedFreeSpace: true,
      stepIgnoredFreeSpace: false,
      stepDeliveries: 2,
      stepReleases: 0,
      stepRetainedUnloads: 0,
    },
    {
      observationCount: 2,
      lastMeasurementPosition: 0,
      observationsSinceMeasurement: 1,
      deliveriesSinceMeasurement: 1,
      releasesSinceMeasurement: 1,
      retainedUnloadsSinceMeasurement: 0,
      ignoredFreeSpaceObservations: 0,
      denominatorBasis: "free-space",
      ledgerBasis: "measurement",
      denominatorTokens: INITIAL_FREE + 1_000,
      freeSpaceTokens: INITIAL_FREE,
      restingOnPrior: true,
      estimate: false,
      measuredResidentTokens: 1_000,
      measuredByKind: { skill: 1_000, tool: 0 },
      currentResidentTokens: 1_000,
      currentByKind: { skill: 600, tool: 400 },
      sinceMeasurement: {
        additions: { skill: 0, tool: 400 },
        expansions: { skill: 0, tool: 0 },
        released: { skill: 400, tool: 0 },
      },
      stepAppliedFreeSpace: false,
      stepIgnoredFreeSpace: false,
      stepDeliveries: 1,
      stepReleases: 1,
      stepRetainedUnloads: 0,
    },
    {
      observationCount: 3,
      lastMeasurementPosition: 0,
      observationsSinceMeasurement: 2,
      deliveriesSinceMeasurement: 1,
      releasesSinceMeasurement: 2,
      retainedUnloadsSinceMeasurement: 1,
      ignoredFreeSpaceObservations: 0,
      denominatorBasis: "free-space",
      ledgerBasis: "measurement",
      denominatorTokens: INITIAL_FREE + 1_000,
      freeSpaceTokens: INITIAL_FREE,
      restingOnPrior: true,
      estimate: false,
      measuredResidentTokens: 1_000,
      measuredByKind: { skill: 1_000, tool: 0 },
      currentResidentTokens: 1_000,
      currentByKind: { skill: 600, tool: 400 },
      sinceMeasurement: {
        additions: { skill: 0, tool: 400 },
        expansions: { skill: 0, tool: 0 },
        released: { skill: 400, tool: 0 },
      },
      stepAppliedFreeSpace: false,
      stepIgnoredFreeSpace: false,
      stepDeliveries: 0,
      stepReleases: 1,
      stepRetainedUnloads: 1,
    },
    {
      observationCount: 4,
      lastMeasurementPosition: 0,
      observationsSinceMeasurement: 3,
      deliveriesSinceMeasurement: 1,
      releasesSinceMeasurement: 2,
      retainedUnloadsSinceMeasurement: 1,
      ignoredFreeSpaceObservations: 1,
      denominatorBasis: "free-space",
      ledgerBasis: "measurement",
      denominatorTokens: INITIAL_FREE + 1_000,
      freeSpaceTokens: INITIAL_FREE,
      restingOnPrior: true,
      estimate: false,
      measuredResidentTokens: 1_000,
      measuredByKind: { skill: 1_000, tool: 0 },
      currentResidentTokens: 1_000,
      currentByKind: { skill: 600, tool: 400 },
      sinceMeasurement: {
        additions: { skill: 0, tool: 400 },
        expansions: { skill: 0, tool: 0 },
        released: { skill: 400, tool: 0 },
      },
      stepAppliedFreeSpace: false,
      stepIgnoredFreeSpace: true,
      stepDeliveries: 0,
      stepReleases: 0,
      stepRetainedUnloads: 0,
    },
    {
      observationCount: 5,
      lastMeasurementPosition: 4,
      observationsSinceMeasurement: 0,
      deliveriesSinceMeasurement: 0,
      releasesSinceMeasurement: 0,
      retainedUnloadsSinceMeasurement: 0,
      ignoredFreeSpaceObservations: 1,
      denominatorBasis: "free-space",
      ledgerBasis: "measurement",
      denominatorTokens: FRESH_FREE + 1_000,
      freeSpaceTokens: FRESH_FREE,
      restingOnPrior: true,
      estimate: false,
      measuredResidentTokens: 1_000,
      measuredByKind: { skill: 600, tool: 400 },
      currentResidentTokens: 1_000,
      currentByKind: { skill: 600, tool: 400 },
      sinceMeasurement: {
        additions: { skill: 0, tool: 0 },
        expansions: { skill: 0, tool: 0 },
        released: { skill: 0, tool: 0 },
      },
      stepAppliedFreeSpace: true,
      stepIgnoredFreeSpace: false,
      stepDeliveries: 1,
      stepReleases: 0,
      stepRetainedUnloads: 0,
    },
  ];

  const snapshots = observations.map((_, index) => {
    const report = reportContextMeasurementAge(
      initial,
      observations.slice(0, index + 1),
    );
    const breakdown = breakdownContextCapacity(report.state.context);
    reconcilePrefix(report, breakdown, expectedPrefixes[index]);
    return { report, breakdown, measurement: report.state.context.measurement };
  });

  // Measured baseline snapshot stays identical until the genuinely fresh reading at position 4.
  for (let i = 1; i <= 3; i++) {
    assert.deepEqual(snapshots[i].measurement, snapshots[0].measurement);
    assert.deepEqual(
      snapshots[i].breakdown.measured,
      snapshots[0].breakdown.measured,
    );
  }
  assert.notDeepEqual(snapshots[4].measurement, snapshots[0].measurement);
  assert.equal(snapshots[4].measurement.freeSpace, FRESH_FREE);
  assert.deepEqual(snapshots[4].breakdown.measured.byKind, {
    skill: 600,
    tool: 400,
  });
});

test("keeps a user-estimated window labelled as an estimate across the same turnover", () => {
  const initial = startWindow(null, USER_WINDOW);
  const observations = [
    {
      usage: reported(makeItems()),
    },
    {
      usage: reported(
        makeItems({
          retainedLoaded: true,
          leavingPresent: false,
          toolDefined: true,
        }),
      ),
    },
    {
      usage: reported(
        makeItems({
          retainedLoaded: false,
          leavingPresent: false,
          toolDefined: true,
        }),
      ),
    },
    {
      usage: reported(
        makeItems({
          retainedLoaded: false,
          leavingPresent: false,
          toolDefined: true,
        }),
      ),
    },
  ];

  const expectedPrefixes = [
    {
      observationCount: 1,
      deliveriesSinceMeasurement: 2,
      releasesSinceMeasurement: 0,
      retainedUnloadsSinceMeasurement: 0,
      currentByKind: { skill: 1_000, tool: 0 },
      stepDeliveries: 2,
      stepReleases: 0,
      stepRetainedUnloads: 0,
    },
    {
      observationCount: 2,
      deliveriesSinceMeasurement: 3,
      releasesSinceMeasurement: 1,
      retainedUnloadsSinceMeasurement: 0,
      currentByKind: { skill: 600, tool: 400 },
      stepDeliveries: 1,
      stepReleases: 1,
      stepRetainedUnloads: 0,
    },
    {
      observationCount: 3,
      deliveriesSinceMeasurement: 3,
      releasesSinceMeasurement: 2,
      retainedUnloadsSinceMeasurement: 1,
      currentByKind: { skill: 600, tool: 400 },
      stepDeliveries: 0,
      stepReleases: 1,
      stepRetainedUnloads: 1,
    },
    {
      observationCount: 4,
      deliveriesSinceMeasurement: 3,
      releasesSinceMeasurement: 2,
      retainedUnloadsSinceMeasurement: 1,
      currentByKind: { skill: 600, tool: 400 },
      stepDeliveries: 0,
      stepReleases: 0,
      stepRetainedUnloads: 0,
    },
  ];

  const scores = observations.map((_, index) => {
    const report = reportContextMeasurementAge(
      initial,
      observations.slice(0, index + 1),
    );
    const breakdown = breakdownContextCapacity(report.state.context);
    reconcilePrefix(report, breakdown, {
      ...expectedPrefixes[index],
      lastMeasurementPosition: null,
      observationsSinceMeasurement: null,
      ignoredFreeSpaceObservations: 0,
      denominatorBasis: "user-setting",
      ledgerBasis: "estimate",
      denominatorTokens: USER_WINDOW,
      freeSpaceTokens: null,
      restingOnPrior: false,
      estimate: true,
      measuredResidentTokens: 0,
      measuredByKind: null,
      currentResidentTokens: 1_000,
      sinceMeasurement: null,
      stepAppliedFreeSpace: false,
      stepIgnoredFreeSpace: false,
    });
    return report.score.rawScore;
  });

  // Equal-size turnover, retained unload, and chat-only step leave the score unchanged.
  assert.deepEqual(scores, [scores[0], scores[0], scores[0], scores[0]]);
});
