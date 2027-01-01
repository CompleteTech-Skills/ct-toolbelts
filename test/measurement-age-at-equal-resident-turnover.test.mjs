import assert from "node:assert/strict";
import test from "node:test";
import { reportContextMeasurementAge } from "../packages/core/src/context-measurement-age.ts";
import { explainContextResidentEstimateTurnover } from "../packages/core/src/context-resident-estimate-turnover.ts";

const totalWindow = 20_000;
const freeSpace = 5_000;

const guide = (tokens, residentTokens = 1_000) => ({
  kind: "skill",
  name: "guide",
  tokens,
  loaded: true,
  resident: true,
  residentTokens,
});
const leaving = {
  kind: "skill",
  name: "leaving",
  tokens: 800,
  loaded: true,
  resident: true,
  residentTokens: 800,
};
const retained = {
  kind: "skill",
  name: "retained",
  tokens: 600,
  loaded: true,
  resident: true,
  residentTokens: 600,
  inContext: true,
};
const arrival = {
  kind: "tool",
  serverId: "tools",
  name: "lookup",
  tokens: 800,
  loaded: true,
  resident: false,
  inContext: true,
};
const report = (items) => ({ basis: "reported", items });
const measurement = (space, window = totalWindow) => ({
  phase: "mid-session",
  report: { totalWindow: window, freeSpace: space },
  userSetting: 12_000,
});

test("measurement age survives equal resident turnover and a repeated fresh reading", () => {
  const history = reportContextMeasurementAge(
    { report: { totalWindow, freeSpace: null }, userSetting: 12_000 },
    [
      {
        usage: report([guide(1_000), leaving, retained]),
        measured: measurement(freeSpace),
      },
      {
        usage: report([
          guide(1_400),
          { ...leaving, loaded: false, inContext: false },
          { ...retained, loaded: false, inContext: true },
          arrival,
        ]),
        measured: measurement(freeSpace),
        freshMeasurement: false,
      },
      {
        usage: report([
          guide(1_600, 1_600),
          { ...retained, loaded: false, inContext: true },
          { ...arrival, resident: true, residentTokens: 800 },
        ]),
        measured: measurement(freeSpace),
        freshMeasurement: true,
      },
    ],
  );

  assert.equal(history.steps[1].appliedFreeSpaceMeasurement, false);
  assert.equal(history.steps[1].denominatorTokens, 7_400);
  assert.equal(history.lastMeasurementPosition, 2);
  assert.equal(history.observationsSinceMeasurement, 0);
  assert.equal(history.deliveriesSinceMeasurement, 0);
  assert.equal(history.releasesSinceMeasurement, 0);
  assert.equal(history.retainedUnloadsSinceMeasurement, 0);
  assert.equal(history.restingOnPriorFreeSpace, true);
  assert.equal(history.freeSpaceTokens, freeSpace);
  assert.equal(history.measuredResidentTokens, 2_800);
  assert.equal(history.currentDenominatorTokens, freeSpace + 2_800);
  assert.equal(history.currentDenominatorBasis, "free-space");

  const turnover = explainContextResidentEstimateTurnover({
    previous: {
      freeSpace,
      totalWindow,
      residentItems: [
        { id: "guide", tokens: 1_400 },
        { id: "leaving", tokens: 800, estimated: true },
        { id: "retained", tokens: 600 },
      ],
    },
    next: { freeSpace, totalWindow },
    currentVisibleItems: [
      { id: "guide", tokens: 1_400 },
      { id: "retained", tokens: 600 },
      { id: "arrival", tokens: 800, estimated: true },
    ],
  });

  assert.deepEqual(turnover.previous.estimatedInputs, ["leaving"]);
  assert.deepEqual(turnover.next.estimatedInputs, ["arrival"]);
  assert.equal(turnover.previous.availableContextTokens, 7_800);
  assert.equal(turnover.next.availableContextTokens, 7_800);
  assert.equal(turnover.drift.expectedFreeSpaceChange, 0);
  assert.equal(turnover.drift.observedFreeSpaceChange, 0);
  assert.equal(turnover.drift.unexplainedFreeSpaceChange, 0);
  assert.deepEqual(turnover.drift.estimatedInputs, ["arrival", "leaving"]);
  assert.equal(turnover.sameTotalWithEvidenceChange, true);
});
