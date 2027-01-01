import assert from "node:assert/strict";
import test from "node:test";
import { breakdownContextCapacity } from "../packages/core/src/context-capacity-ledger.ts";
import { reportContextMeasurementAge } from "../packages/core/src/context-measurement-age.ts";

const start = {
  report: { totalWindow: 20_000, freeSpace: null },
  userSetting: 16_000,
};

function midFreeSpace(freeSpace, totalWindow = null, userSetting = 16_000) {
  return {
    phase: "mid-session",
    report: { totalWindow, freeSpace },
    userSetting,
  };
}

function reported(items) {
  return { basis: "reported", items };
}

const guideBase = {
  kind: "skill",
  name: "guide",
  tokens: 600,
  loaded: true,
  resident: true,
  residentTokens: 600,
  inContext: true,
};
const guideExpanded = {
  ...guideBase,
  tokens: 1_100,
};

const notesBase = {
  kind: "skill",
  name: "notes",
  tokens: 1_400,
  loaded: true,
  resident: true,
  residentTokens: 1_400,
  inContext: true,
};
const notesShrunk = {
  ...notesBase,
  tokens: 400,
};
const notesRetainedUnload = {
  ...notesShrunk,
  loaded: false,
  inContext: true,
};

const searchHidden = {
  kind: "tool",
  serverId: "docs",
  name: "search",
  tokens: 500,
  loaded: false,
  resident: false,
  inContext: false,
  definitionInContext: false,
};
const searchShown = {
  ...searchHidden,
  loaded: true,
  inContext: true,
  definitionInContext: true,
};

const baselineReading = midFreeSpace(8_000);

function assertNonEstimate(report) {
  assert.equal(report.usageBasis, "reported");
  assert.equal(report.contextBasis, "free-space");
  assert.equal(report.usageEstimate, false);
  assert.equal(report.contextEstimate, false);
  assert.equal(report.estimate, false);
}

function assertMeasuredSnapshot(report, ledger, expectedByKind) {
  assert.equal(report.restingOnPriorFreeSpace, true);
  assert.equal(report.freeSpaceTokens, 8_000);
  assert.equal(report.measuredResidentTokens, 2_000);
  assert.equal(report.currentDenominatorBasis, "free-space");
  assert.equal(report.currentDenominatorTokens, 10_000);
  assert.equal(ledger.basis, "measurement");
  assert.equal(ledger.freeSpaceTokens, 8_000);
  assert.equal(ledger.availableTokens, 10_000);
  assert.deepEqual(ledger.measured, {
    residentTokens: 2_000,
    byKind: expectedByKind,
  });
}

test("simultaneous offsetting changes cancel in tokens while item count raises the score", () => {
  const report = reportContextMeasurementAge(start, [
    {
      usage: reported([guideBase, notesBase, searchHidden]),
      measured: baselineReading,
    },
    {
      usage: reported([guideExpanded, notesShrunk, searchShown]),
      measured: baselineReading,
      freshMeasurement: false,
    },
  ]);
  const ledger = breakdownContextCapacity(report.state.context);

  assert.equal(report.observationCount, 2);
  assert.equal(report.lastMeasurementPosition, 0);
  assert.equal(report.lastTotalWindowPosition, null);
  assert.equal(report.observationsSinceMeasurement, 1);
  assert.equal(report.deliveriesSinceMeasurement, 2);
  assert.equal(report.releasesSinceMeasurement, 1);
  assert.equal(report.retainedUnloadsSinceMeasurement, 0);
  assert.equal(report.ignoredFreeSpaceObservations, 0);
  assert.equal(report.postMeasurementTokenDelta, 0);
  assertNonEstimate(report);
  assertMeasuredSnapshot(report, ledger, { skill: 2_000, tool: 0 });

  assert.deepEqual(ledger.current, {
    residentTokens: 2_000,
    byKind: { skill: 1_500, tool: 500 },
  });
  assert.deepEqual(ledger.sinceMeasurement, {
    additions: { skill: 0, tool: 500 },
    expansions: { skill: 500, tool: 0 },
    released: { skill: 1_000, tool: 0 },
  });
  assert.equal(
    ledger.sinceMeasurement.additions.skill +
      ledger.sinceMeasurement.additions.tool +
      ledger.sinceMeasurement.expansions.skill +
      ledger.sinceMeasurement.expansions.tool -
      ledger.sinceMeasurement.released.skill -
      ledger.sinceMeasurement.released.tool,
    report.postMeasurementTokenDelta,
  );

  // 3 items and 2,000 / 10,000 (20%): (3 + 5 * 20) / 2 = 51.5
  assert.equal(report.score.itemCount, 3);
  assert.equal(report.score.tokensUsed, 2_000);
  assert.equal(report.score.contextCapacity, 10_000);
  assert.equal(report.score.percentUsed, 20);
  assert.equal(report.score.rawScore, 51.5);
  assert.equal(report.score.display, "51.5");
  assert.equal(report.score.level, "slow-down");

  assert.deepEqual(report.steps, [
    {
      position: 0,
      appliedFreeSpaceMeasurement: true,
      ignoredFreeSpaceMeasurement: false,
      updatedTotalWindow: false,
      deliveries: 2,
      releases: 0,
      retainedUnloads: 0,
      denominatorBasis: "free-space",
      denominatorTokens: 10_000,
      estimate: false,
    },
    {
      position: 1,
      appliedFreeSpaceMeasurement: false,
      ignoredFreeSpaceMeasurement: false,
      updatedTotalWindow: false,
      deliveries: 2,
      releases: 1,
      retainedUnloads: 0,
      denominatorBasis: "free-space",
      denominatorTokens: 10_000,
      estimate: false,
    },
  ]);
});

test("successive timeline matches simultaneous result, survives chat and stale reuse, and refreshes on same numeric free space", () => {
  const observations = [
    // 0: initial baseline reading (2 items, 2,000 resident, 8,000 free -> 10,000 capacity)
    {
      usage: reported([guideBase, notesBase, searchHidden]),
      measured: baselineReading,
    },
    // 1: expand resident skill guide (+500)
    {
      usage: reported([guideExpanded, notesBase, searchHidden]),
      measured: baselineReading,
      freshMeasurement: false,
    },
    // 2: partially release resident skill notes (-1,000)
    {
      usage: reported([guideExpanded, notesShrunk, searchHidden]),
      measured: baselineReading,
      freshMeasurement: false,
    },
    // 3: reveal previously hidden tool docs/search (+500, +1 item)
    {
      usage: reported([guideExpanded, notesShrunk, searchShown]),
      measured: baselineReading,
      freshMeasurement: false,
    },
    // 4: chat-only observation with a lower free-space reading (ignored)
    {
      usage: reported([guideExpanded, notesShrunk, searchShown]),
      measured: midFreeSpace(7_200),
    },
    // 5: reuse prior reading explicitly marked stale with no load change
    {
      usage: reported([guideExpanded, notesShrunk, searchShown]),
      measured: baselineReading,
      freshMeasurement: false,
    },
    // 6: genuine new reading with the same numeric free space (8,000) on retained unload
    {
      usage: reported([guideExpanded, notesRetainedUnload, searchShown]),
      measured: midFreeSpace(8_000),
      freshMeasurement: true,
    },
  ];

  const timeline = [
    {
      lastMeasurementPosition: 0,
      observationsSinceMeasurement: 0,
      deliveriesSinceMeasurement: 0,
      releasesSinceMeasurement: 0,
      retainedUnloadsSinceMeasurement: 0,
      ignoredFreeSpaceObservations: 0,
      postMeasurementTokenDelta: 0,
      itemCount: 2,
      tokensUsed: 2_000,
      rawScore: 51,
      display: "51",
      measuredByKind: { skill: 2_000, tool: 0 },
      currentByKind: { skill: 2_000, tool: 0 },
      sinceMeasurement: {
        additions: { skill: 0, tool: 0 },
        expansions: { skill: 0, tool: 0 },
        released: { skill: 0, tool: 0 },
      },
      step: {
        position: 0,
        appliedFreeSpaceMeasurement: true,
        ignoredFreeSpaceMeasurement: false,
        updatedTotalWindow: false,
        deliveries: 2,
        releases: 0,
        retainedUnloads: 0,
        denominatorBasis: "free-space",
        denominatorTokens: 10_000,
        estimate: false,
      },
    },
    {
      lastMeasurementPosition: 0,
      observationsSinceMeasurement: 1,
      deliveriesSinceMeasurement: 1,
      releasesSinceMeasurement: 0,
      retainedUnloadsSinceMeasurement: 0,
      ignoredFreeSpaceObservations: 0,
      postMeasurementTokenDelta: 500,
      itemCount: 2,
      tokensUsed: 2_500,
      rawScore: 63.5,
      display: "63.5",
      measuredByKind: { skill: 2_000, tool: 0 },
      currentByKind: { skill: 2_500, tool: 0 },
      sinceMeasurement: {
        additions: { skill: 0, tool: 0 },
        expansions: { skill: 500, tool: 0 },
        released: { skill: 0, tool: 0 },
      },
      step: {
        position: 1,
        appliedFreeSpaceMeasurement: false,
        ignoredFreeSpaceMeasurement: false,
        updatedTotalWindow: false,
        deliveries: 1,
        releases: 0,
        retainedUnloads: 0,
        denominatorBasis: "free-space",
        denominatorTokens: 10_000,
        estimate: false,
      },
    },
    {
      lastMeasurementPosition: 0,
      observationsSinceMeasurement: 2,
      deliveriesSinceMeasurement: 1,
      releasesSinceMeasurement: 1,
      retainedUnloadsSinceMeasurement: 0,
      ignoredFreeSpaceObservations: 0,
      postMeasurementTokenDelta: -500,
      itemCount: 2,
      tokensUsed: 1_500,
      rawScore: 38.5,
      display: "38.5",
      measuredByKind: { skill: 2_000, tool: 0 },
      currentByKind: { skill: 1_500, tool: 0 },
      sinceMeasurement: {
        additions: { skill: 0, tool: 0 },
        expansions: { skill: 500, tool: 0 },
        released: { skill: 1_000, tool: 0 },
      },
      step: {
        position: 2,
        appliedFreeSpaceMeasurement: false,
        ignoredFreeSpaceMeasurement: false,
        updatedTotalWindow: false,
        deliveries: 0,
        releases: 1,
        retainedUnloads: 0,
        denominatorBasis: "free-space",
        denominatorTokens: 10_000,
        estimate: false,
      },
    },
    {
      lastMeasurementPosition: 0,
      observationsSinceMeasurement: 3,
      deliveriesSinceMeasurement: 2,
      releasesSinceMeasurement: 1,
      retainedUnloadsSinceMeasurement: 0,
      ignoredFreeSpaceObservations: 0,
      postMeasurementTokenDelta: 0,
      itemCount: 3,
      tokensUsed: 2_000,
      rawScore: 51.5,
      display: "51.5",
      measuredByKind: { skill: 2_000, tool: 0 },
      currentByKind: { skill: 1_500, tool: 500 },
      sinceMeasurement: {
        additions: { skill: 0, tool: 500 },
        expansions: { skill: 500, tool: 0 },
        released: { skill: 1_000, tool: 0 },
      },
      step: {
        position: 3,
        appliedFreeSpaceMeasurement: false,
        ignoredFreeSpaceMeasurement: false,
        updatedTotalWindow: false,
        deliveries: 1,
        releases: 0,
        retainedUnloads: 0,
        denominatorBasis: "free-space",
        denominatorTokens: 10_000,
        estimate: false,
      },
    },
    {
      lastMeasurementPosition: 0,
      observationsSinceMeasurement: 4,
      deliveriesSinceMeasurement: 2,
      releasesSinceMeasurement: 1,
      retainedUnloadsSinceMeasurement: 0,
      ignoredFreeSpaceObservations: 1,
      postMeasurementTokenDelta: 0,
      itemCount: 3,
      tokensUsed: 2_000,
      rawScore: 51.5,
      display: "51.5",
      measuredByKind: { skill: 2_000, tool: 0 },
      currentByKind: { skill: 1_500, tool: 500 },
      sinceMeasurement: {
        additions: { skill: 0, tool: 500 },
        expansions: { skill: 500, tool: 0 },
        released: { skill: 1_000, tool: 0 },
      },
      step: {
        position: 4,
        appliedFreeSpaceMeasurement: false,
        ignoredFreeSpaceMeasurement: true,
        updatedTotalWindow: false,
        deliveries: 0,
        releases: 0,
        retainedUnloads: 0,
        denominatorBasis: "free-space",
        denominatorTokens: 10_000,
        estimate: false,
      },
    },
    {
      lastMeasurementPosition: 0,
      observationsSinceMeasurement: 5,
      deliveriesSinceMeasurement: 2,
      releasesSinceMeasurement: 1,
      retainedUnloadsSinceMeasurement: 0,
      ignoredFreeSpaceObservations: 1,
      postMeasurementTokenDelta: 0,
      itemCount: 3,
      tokensUsed: 2_000,
      rawScore: 51.5,
      display: "51.5",
      measuredByKind: { skill: 2_000, tool: 0 },
      currentByKind: { skill: 1_500, tool: 500 },
      sinceMeasurement: {
        additions: { skill: 0, tool: 500 },
        expansions: { skill: 500, tool: 0 },
        released: { skill: 1_000, tool: 0 },
      },
      step: {
        position: 5,
        appliedFreeSpaceMeasurement: false,
        ignoredFreeSpaceMeasurement: false,
        updatedTotalWindow: false,
        deliveries: 0,
        releases: 0,
        retainedUnloads: 0,
        denominatorBasis: "free-space",
        denominatorTokens: 10_000,
        estimate: false,
      },
    },
    {
      lastMeasurementPosition: 6,
      observationsSinceMeasurement: 0,
      deliveriesSinceMeasurement: 0,
      releasesSinceMeasurement: 0,
      retainedUnloadsSinceMeasurement: 0,
      ignoredFreeSpaceObservations: 1,
      postMeasurementTokenDelta: 0,
      itemCount: 3,
      tokensUsed: 2_000,
      rawScore: 51.5,
      display: "51.5",
      measuredByKind: { skill: 1_500, tool: 500 },
      currentByKind: { skill: 1_500, tool: 500 },
      sinceMeasurement: {
        additions: { skill: 0, tool: 0 },
        expansions: { skill: 0, tool: 0 },
        released: { skill: 0, tool: 0 },
      },
      step: {
        position: 6,
        appliedFreeSpaceMeasurement: true,
        ignoredFreeSpaceMeasurement: false,
        updatedTotalWindow: false,
        deliveries: 0,
        releases: 1,
        retainedUnloads: 1,
        denominatorBasis: "free-space",
        denominatorTokens: 10_000,
        estimate: false,
      },
    },
  ];

  const simultaneous = reportContextMeasurementAge(start, [
    observations[0],
    {
      usage: reported([guideExpanded, notesShrunk, searchShown]),
      measured: baselineReading,
      freshMeasurement: false,
    },
  ]);
  const simultaneousLedger = breakdownContextCapacity(
    simultaneous.state.context,
  );

  for (let i = 0; i < timeline.length; i++) {
    const expected = timeline[i];
    const report = reportContextMeasurementAge(
      start,
      observations.slice(0, i + 1),
    );
    const ledger = breakdownContextCapacity(report.state.context);

    assert.equal(report.observationCount, i + 1, `step ${i} observationCount`);
    assert.equal(
      report.lastMeasurementPosition,
      expected.lastMeasurementPosition,
      `step ${i} lastMeasurementPosition`,
    );
    assert.equal(report.lastTotalWindowPosition, null, `step ${i} totalWindow`);
    assert.equal(
      report.observationsSinceMeasurement,
      expected.observationsSinceMeasurement,
      `step ${i} observationsSinceMeasurement`,
    );
    assert.equal(
      report.deliveriesSinceMeasurement,
      expected.deliveriesSinceMeasurement,
      `step ${i} deliveriesSinceMeasurement`,
    );
    assert.equal(
      report.releasesSinceMeasurement,
      expected.releasesSinceMeasurement,
      `step ${i} releasesSinceMeasurement`,
    );
    assert.equal(
      report.retainedUnloadsSinceMeasurement,
      expected.retainedUnloadsSinceMeasurement,
      `step ${i} retainedUnloadsSinceMeasurement`,
    );
    assert.equal(
      report.ignoredFreeSpaceObservations,
      expected.ignoredFreeSpaceObservations,
      `step ${i} ignoredFreeSpaceObservations`,
    );
    assert.equal(
      report.postMeasurementTokenDelta,
      expected.postMeasurementTokenDelta,
      `step ${i} postMeasurementTokenDelta`,
    );

    assertNonEstimate(report);
    assertMeasuredSnapshot(report, ledger, expected.measuredByKind);
    assert.deepEqual(ledger.current, {
      residentTokens: expected.tokensUsed,
      byKind: expected.currentByKind,
    });
    assert.deepEqual(ledger.sinceMeasurement, expected.sinceMeasurement);

    const netLedgerDelta =
      ledger.sinceMeasurement.additions.skill +
      ledger.sinceMeasurement.additions.tool +
      ledger.sinceMeasurement.expansions.skill +
      ledger.sinceMeasurement.expansions.tool -
      ledger.sinceMeasurement.released.skill -
      ledger.sinceMeasurement.released.tool;
    assert.equal(netLedgerDelta, report.postMeasurementTokenDelta);

    assert.equal(report.score.itemCount, expected.itemCount, `step ${i} count`);
    assert.equal(
      report.score.tokensUsed,
      expected.tokensUsed,
      `step ${i} tokensUsed`,
    );
    assert.equal(
      report.score.contextCapacity,
      10_000,
      `step ${i} contextCapacity`,
    );
    assert.equal(report.score.rawScore, expected.rawScore, `step ${i} raw`);
    assert.equal(report.score.display, expected.display, `step ${i} display`);
    assert.deepEqual(report.steps[i], expected.step, `step ${i} entry`);

    if (i === 3) {
      assert.equal(
        report.deliveriesSinceMeasurement,
        simultaneous.deliveriesSinceMeasurement,
      );
      assert.equal(
        report.releasesSinceMeasurement,
        simultaneous.releasesSinceMeasurement,
      );
      assert.equal(
        report.retainedUnloadsSinceMeasurement,
        simultaneous.retainedUnloadsSinceMeasurement,
      );
      assert.deepEqual(report.score, simultaneous.score);
      assert.deepEqual(ledger, simultaneousLedger);
    }
  }
});

test("missing free space after offsetting changes labels the user-setting estimate", () => {
  const report = reportContextMeasurementAge(start, [
    {
      usage: reported([guideBase, notesBase, searchHidden]),
      measured: baselineReading,
    },
    {
      usage: reported([guideExpanded, notesShrunk, searchShown]),
      measured: midFreeSpace(null, null, 16_000),
    },
  ]);
  const ledger = breakdownContextCapacity(report.state.context);

  assert.equal(report.lastMeasurementPosition, 0);
  assert.equal(report.observationsSinceMeasurement, 1);
  assert.equal(report.deliveriesSinceMeasurement, 2);
  assert.equal(report.releasesSinceMeasurement, 1);
  assert.equal(report.restingOnPriorFreeSpace, false);
  assert.equal(report.freeSpaceTokens, null);
  assert.equal(report.currentDenominatorBasis, "user-setting");
  assert.equal(report.currentDenominatorTokens, 16_000);
  assert.equal(report.usageBasis, "reported");
  assert.equal(report.usageEstimate, false);
  assert.equal(report.contextBasis, "user-setting");
  assert.equal(report.contextEstimate, true);
  assert.equal(report.estimate, true);

  assert.equal(ledger.basis, "estimate");
  assert.equal(ledger.availableTokens, 16_000);
  assert.equal(ledger.measured, null);
  assert.equal(ledger.sinceMeasurement, null);
  assert.deepEqual(ledger.current, {
    residentTokens: 2_000,
    byKind: { skill: 1_500, tool: 500 },
  });

  // 3 items and 2,000 / 16,000 (12.5%): (3 + 5 * 12.5) / 2 = 32.75 -> "32.8"
  assert.equal(report.score.itemCount, 3);
  assert.equal(report.score.tokensUsed, 2_000);
  assert.equal(report.score.percentUsed, 12.5);
  assert.equal(report.score.rawScore, 32.75);
  assert.equal(report.score.display, "32.8");
  assert.equal(report.steps[1].estimate, true);
});
