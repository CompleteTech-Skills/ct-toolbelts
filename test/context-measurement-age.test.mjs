import test from "node:test";
import assert from "node:assert/strict";
import { reportContextMeasurementAge } from "../packages/core/src/context-measurement-age.ts";

const startWindow = (totalWindow = 100_000, userSetting = null) => ({
  report: { totalWindow, freeSpace: null },
  userSetting,
});

const midFreeSpace = (freeSpace, totalWindow = null, userSetting = null) => ({
  phase: "mid-session",
  report: { totalWindow, freeSpace },
  userSetting,
});

const midWindowOnly = (totalWindow, userSetting = null) => ({
  phase: "mid-session",
  report: { totalWindow, freeSpace: null },
  userSetting,
});

const reported = (items) => ({ basis: "reported", items });

test("reports initial total-window state with no free-space measurement yet", () => {
  const report = reportContextMeasurementAge(startWindow(100_000), []);

  assert.equal(report.observationCount, 0);
  assert.equal(report.lastMeasurementPosition, null);
  assert.equal(report.lastTotalWindowPosition, null);
  assert.equal(report.observationsSinceMeasurement, null);
  assert.equal(report.deliveriesSinceMeasurement, 0);
  assert.equal(report.releasesSinceMeasurement, 0);
  assert.equal(report.retainedUnloadsSinceMeasurement, 0);
  assert.equal(report.currentDenominatorBasis, "total-window");
  assert.equal(report.currentDenominatorTokens, 100_000);
  assert.equal(report.restingOnPriorFreeSpace, false);
  assert.equal(report.freeSpaceTokens, null);
  assert.equal(report.measuredResidentTokens, 0);
  assert.equal(report.estimate, false);
  assert.equal(report.contextEstimate, false);
  assert.equal(report.usageEstimate, false);
  assert.equal(report.score.display, "0");
});

test("tracks expansion of an already resident skill against prior measurement", () => {
  const skillBase = {
    kind: "skill",
    name: "guide",
    tokens: 400,
    loaded: true,
    resident: true,
    residentTokens: 400,
  };
  const skillExpanded = {
    ...skillBase,
    tokens: 1_200,
  };

  const report = reportContextMeasurementAge(startWindow(100_000), [
    {
      usage: reported([skillBase]),
      measured: midFreeSpace(50_000),
    },
    {
      usage: reported([skillExpanded]),
      measured: midFreeSpace(50_000),
      freshMeasurement: false,
    },
  ]);

  assert.equal(report.lastMeasurementPosition, 0);
  assert.equal(report.observationsSinceMeasurement, 1);
  assert.equal(report.deliveriesSinceMeasurement, 1);
  assert.equal(report.releasesSinceMeasurement, 0);
  assert.equal(report.retainedUnloadsSinceMeasurement, 0);
  assert.equal(report.currentDenominatorBasis, "free-space");
  assert.equal(report.restingOnPriorFreeSpace, true);
  assert.equal(report.freeSpaceTokens, 50_000);
  assert.equal(report.measuredResidentTokens, 400);
  assert.equal(report.currentDenominatorTokens, 50_400);
  assert.equal(report.score.tokensUsed, 1_200);
  assert.equal(report.postMeasurementTokenDelta, 800);
  assert.equal(report.estimate, false);
});

test("keeps the resident snapshot across repeated stale free-space readings", () => {
  const skill = {
    kind: "skill",
    name: "guide",
    tokens: 400,
    loaded: true,
    resident: true,
    residentTokens: 400,
  };
  const expanded = (tokens) => ({ ...skill, tokens });

  const report = reportContextMeasurementAge(startWindow(100_000), [
    { usage: reported([skill]), measured: midFreeSpace(50_000) },
    {
      usage: reported([expanded(1_200)]),
      measured: midFreeSpace(50_000),
      freshMeasurement: false,
    },
    {
      usage: reported([expanded(2_000)]),
      measured: midFreeSpace(50_000),
      freshMeasurement: false,
    },
  ]);

  assert.equal(report.currentDenominatorTokens, 50_400);
  assert.equal(report.measuredResidentTokens, 400);
  assert.equal(report.postMeasurementTokenDelta, 1_600);
});

test("counts a retained unload as a release while keeping its tokens in context", () => {
  const skillLoaded = {
    kind: "skill",
    name: "retained",
    tokens: 700,
    loaded: true,
    resident: true,
    residentTokens: 700,
    inContext: true,
  };
  const skillUnloadedRetained = {
    ...skillLoaded,
    loaded: false,
    inContext: true,
  };

  const report = reportContextMeasurementAge(startWindow(100_000), [
    {
      usage: reported([skillLoaded]),
      measured: midFreeSpace(9_300),
    },
    {
      usage: reported([skillUnloadedRetained]),
      measured: midFreeSpace(9_300),
      freshMeasurement: false,
    },
  ]);

  assert.equal(report.lastMeasurementPosition, 0);
  assert.equal(report.deliveriesSinceMeasurement, 0);
  assert.equal(report.releasesSinceMeasurement, 1);
  assert.equal(report.retainedUnloadsSinceMeasurement, 1);
  assert.equal(report.currentDenominatorBasis, "free-space");
  assert.equal(report.restingOnPriorFreeSpace, true);
  assert.equal(report.freeSpaceTokens, 9_300);
  assert.equal(report.measuredResidentTokens, 700);
  assert.equal(report.currentDenominatorTokens, 10_000);
  assert.equal(report.score.tokensUsed, 700);
  assert.equal(report.postMeasurementTokenDelta, 0);
});

test("does not count removed text as a retained unload", () => {
  const loaded = {
    kind: "skill",
    name: "removed",
    tokens: 700,
    loaded: true,
    resident: true,
    residentTokens: 700,
    inContext: true,
  };
  const report = reportContextMeasurementAge(startWindow(100_000), [
    { usage: reported([loaded]), measured: midFreeSpace(9_300) },
    {
      usage: reported([{ ...loaded, loaded: false, inContext: false }]),
      measured: midFreeSpace(9_300),
    },
  ]);

  assert.equal(report.releasesSinceMeasurement, 0);
  assert.equal(report.retainedUnloadsSinceMeasurement, 0);
  assert.equal(report.steps[1].retainedUnloads, 0);
  assert.equal(report.currentDenominatorTokens, 10_000);
  assert.equal(report.score.tokensUsed, 0);
});

test("resets delivery and release counts when a later fresh measurement arrives", () => {
  const skillA = {
    kind: "skill",
    name: "alpha",
    tokens: 400,
    loaded: true,
    resident: true,
    residentTokens: 400,
  };
  const skillAExpanded = {
    ...skillA,
    tokens: 800,
  };
  const toolB = {
    kind: "tool",
    serverId: "docs",
    name: "search",
    tokens: 300,
    loaded: true,
    resident: false,
    inContext: true,
  };

  const report = reportContextMeasurementAge(startWindow(100_000), [
    {
      usage: reported([skillA]),
      measured: midFreeSpace(50_000),
    },
    {
      usage: reported([skillAExpanded]),
      measured: midFreeSpace(50_000),
      freshMeasurement: false,
    },
    {
      usage: reported([skillAExpanded, toolB]),
      measured: midFreeSpace(49_200),
      freshMeasurement: true,
    },
  ]);

  assert.equal(report.lastMeasurementPosition, 2);
  assert.equal(report.observationsSinceMeasurement, 0);
  assert.equal(report.deliveriesSinceMeasurement, 0);
  assert.equal(report.releasesSinceMeasurement, 0);
  assert.equal(report.retainedUnloadsSinceMeasurement, 0);
  assert.equal(report.currentDenominatorBasis, "free-space");
  assert.equal(report.restingOnPriorFreeSpace, true);
  assert.equal(report.freeSpaceTokens, 49_200);
  assert.equal(report.measuredResidentTokens, 800);
  assert.equal(report.currentDenominatorTokens, 50_000);
  assert.equal(report.score.tokensUsed, 1_100);
});

test("intervening conversation with no load changes leaves counts and measurement intact", () => {
  const skill = {
    kind: "skill",
    name: "writer",
    tokens: 500,
    loaded: true,
    resident: true,
    residentTokens: 500,
  };

  const report = reportContextMeasurementAge(startWindow(100_000), [
    {
      usage: reported([skill]),
      measured: midFreeSpace(40_000),
    },
    {
      usage: reported([skill]),
      measured: midFreeSpace(38_000),
    },
    {
      usage: reported([skill]),
      measured: midFreeSpace(35_000),
    },
  ]);

  assert.equal(report.observationCount, 3);
  assert.equal(report.lastMeasurementPosition, 0);
  assert.equal(report.observationsSinceMeasurement, 2);
  assert.equal(report.deliveriesSinceMeasurement, 0);
  assert.equal(report.releasesSinceMeasurement, 0);
  assert.equal(report.retainedUnloadsSinceMeasurement, 0);
  assert.equal(report.currentDenominatorBasis, "free-space");
  assert.equal(report.restingOnPriorFreeSpace, true);
  assert.equal(report.freeSpaceTokens, 40_000);
  assert.equal(report.currentDenominatorTokens, 40_500);
  assert.equal(report.score.tokensUsed, 500);
  assert.equal(report.ignoredFreeSpaceObservations, 2);
});

test("distinguishes an updated total window from a fresh free-space observation", () => {
  const skill = {
    kind: "skill",
    name: "guide",
    tokens: 400,
    loaded: true,
    resident: true,
    residentTokens: 400,
  };
  const skillExpanded = {
    ...skill,
    tokens: 1_000,
  };

  const report = reportContextMeasurementAge(startWindow(100_000), [
    {
      usage: reported([skill]),
      measured: midFreeSpace(50_000),
    },
    {
      usage: reported([skillExpanded]),
      measured: midWindowOnly(120_000),
    },
  ]);

  assert.equal(report.lastMeasurementPosition, 0);
  assert.equal(report.lastTotalWindowPosition, 1);
  assert.equal(report.observationsSinceMeasurement, 1);
  assert.equal(report.deliveriesSinceMeasurement, 1);
  assert.equal(report.releasesSinceMeasurement, 0);
  assert.equal(report.currentDenominatorBasis, "total-window");
  assert.equal(report.currentDenominatorTokens, 120_000);
  assert.equal(report.restingOnPriorFreeSpace, false);
  assert.equal(report.freeSpaceTokens, null);
  assert.equal(report.estimate, true);
  assert.equal(report.contextEstimate, true);
});

test("does not report a total-window reading ignored without a context change", () => {
  const report = reportContextMeasurementAge(startWindow(100_000), [
    { usage: reported([]), measured: midWindowOnly(120_000) },
  ]);

  assert.equal(report.lastTotalWindowPosition, null);
  assert.equal(report.steps[0].updatedTotalWindow, false);
  assert.equal(report.currentDenominatorTokens, 100_000);
});

test("labels estimated usage and user-setting fallback without hiding estimates", () => {
  const report = reportContextMeasurementAge(startWindow(null, 80_000), [
    {
      usage: {
        events: [
          {
            kind: "skill",
            name: "secret-skill",
            event: "loaded",
            text: "sensitive instruction body",
          },
        ],
      },
    },
  ]);

  assert.equal(report.currentDenominatorBasis, "user-setting");
  assert.equal(report.currentDenominatorTokens, 80_000);
  assert.equal(report.restingOnPriorFreeSpace, false);
  assert.equal(report.estimate, true);
  assert.equal(report.contextEstimate, true);
  assert.equal(report.usageEstimate, true);
  assert.equal(report.usageBasis, "estimated");
  assert.equal(report.deliveriesSinceMeasurement, 1);
  assert.equal(report.lastMeasurementPosition, null);
  assert.equal(
    JSON.stringify(report).includes("sensitive instruction body"),
    false,
  );
});

test("validates inputs and rejects invalid observations", () => {
  assert.throws(
    () => reportContextMeasurementAge(startWindow(100_000), null),
    TypeError,
  );
  assert.throws(
    () => reportContextMeasurementAge(startWindow(100_000), [null]),
    TypeError,
  );
  assert.throws(
    () =>
      reportContextMeasurementAge(startWindow(100_000), [
        { usage: reported([]), freshMeasurement: "yes" },
      ]),
    TypeError,
  );
});
