import test from "node:test";
import assert from "node:assert/strict";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";
import { explainContextRemeasurementDrift } from "../packages/core/src/context-remeasurement-drift.ts";
import { explainLoadScoreChange } from "../packages/core/src/score-change-attribution.ts";

const item = (id, kind, tokens) => ({ id, kind, tokens });
const report = (freeSpace) => ({
  phase: "mid-session",
  report: { totalWindow: null, freeSpace },
  userSetting: 12_000,
});

function visible(state, estimatedIds = []) {
  const estimated = new Set(estimatedIds);
  return state.items.map(({ id, tokens }) => ({
    id,
    tokens,
    ...(estimated.has(id) ? { estimated: true } : {}),
  }));
}

test("reconciles measured score contributions with resident turnover drift", async (t) => {
  const initial = startContext({
    report: { totalWindow: 20_000, freeSpace: null },
    userSetting: 12_000,
  });
  const first = changeContext(
    initial,
    {
      type: "load",
      items: [item("expanding", "skill", 1_000), item("leaving", "skill", 800)],
    },
    {
      phase: "start",
      report: { totalWindow: 20_000, freeSpace: null },
      userSetting: 12_000,
    },
  );
  const measuredBefore = changeContext(
    first,
    { type: "load", items: [] },
    report(5_000),
    [item("expanding", "skill", 1_000), item("leaving", "skill", 800)],
  );
  const afterUnload = changeContext(
    measuredBefore,
    { type: "unload", ids: ["leaving"], removedIds: ["leaving"] },
    report(5_000),
    [item("expanding", "skill", 1_000)],
  );
  const afterTurnover = changeContext(
    afterUnload,
    {
      type: "load",
      items: [item("expanding", "skill", 1_500), item("arrival", "tool", 800)],
    },
    report(5_000),
    [item("expanding", "skill", 1_500), item("arrival", "tool", 800)],
  );
  const scoreChange = explainLoadScoreChange(
    toLoadScoreInput(measuredBefore),
    toLoadScoreInput(afterTurnover),
  );

  assert.equal(scoreChange.before.itemCount, 2);
  assert.equal(scoreChange.before.tokensUsed, 1_800);
  assert.equal(scoreChange.before.contextCapacity, 6_800);
  assert.equal(scoreChange.after.itemCount, 2);
  assert.equal(scoreChange.after.tokensUsed, 2_300);
  assert.equal(scoreChange.after.contextCapacity, 7_300);
  assert.deepEqual(
    scoreChange.components.map(({ name }) => name),
    ["item-count", "occupied-tokens", "available-capacity", "multiplier"],
  );
  assert.ok(scoreChange.components[1].delta > 0);
  assert.ok(scoreChange.components[2].delta < 0);
  assert.ok(
    Math.abs(
      scoreChange.components.reduce(
        (sum, component) => sum + component.delta,
        0,
      ) -
        (scoreChange.after.rawScore - scoreChange.before.rawScore),
    ) < 1e-9,
  );

  // The old skill is actually removed, and the arriving tool occupies exactly
  // its released 800 tokens. The expansion adds a further 500 occupied tokens.
  const drift = explainContextRemeasurementDrift({
    previous: {
      freeSpace: measuredBefore.measurement.freeSpace,
      totalWindow: null,
      residentItems: measuredBefore.measurement.residentItems,
    },
    next: { freeSpace: 5_000, totalWindow: null },
    currentVisibleItems: visible(afterTurnover),
  });
  assert.deepEqual(drift, {
    status: "measured",
    observedFreeSpaceChange: 0,
    expectedFreeSpaceChange: -500,
    unexplainedFreeSpaceChange: 500,
    estimated: true,
    estimatedInputs: ["total-window-change"],
  });
  assert.equal(afterTurnover.available.tokens, 7_300);

  await t.test(
    "retained unloaded text remains occupied while the new tool arrives",
    () => {
      const retained = changeContext(
        measuredBefore,
        {
          type: "unload",
          ids: ["leaving"],
        },
        report(5_000),
        [item("expanding", "skill", 1_500), item("leaving", "skill", 800)],
      );
      const withExpansion = changeContext(
        retained,
        { type: "expand", items: [item("expanding", "skill", 1_500)] },
        report(5_000),
        [item("expanding", "skill", 1_500), item("leaving", "skill", 800)],
      );
      const withArrival = changeContext(
        withExpansion,
        { type: "load", items: [item("arrival", "tool", 800)] },
        report(5_000),
        [
          item("expanding", "skill", 1_500),
          item("leaving", "skill", 800),
          item("arrival", "tool", 800),
        ],
      );
      const change = explainLoadScoreChange(
        toLoadScoreInput(measuredBefore),
        toLoadScoreInput(withArrival),
      );
      assert.equal(change.before.tokensUsed, 1_800);
      assert.equal(change.after.tokensUsed, 3_100);
      assert.equal(change.after.contextCapacity, 8_100);
      assert.equal(
        withArrival.items.find(({ id }) => id === "leaving").tokens,
        800,
      );
      const retainedDrift = explainContextRemeasurementDrift({
        previous: {
          freeSpace: measuredBefore.measurement.freeSpace,
          totalWindow: 20_000,
          residentItems: measuredBefore.measurement.residentItems,
        },
        next: { freeSpace: 5_000, totalWindow: 20_000 },
        currentVisibleItems: visible(withArrival),
      });
      assert.equal(retainedDrift.expectedFreeSpaceChange, -1_300);
      assert.equal(retainedDrift.unexplainedFreeSpaceChange, 1_300);
      assert.equal(retainedDrift.estimated, false);
      assert.deepEqual(retainedDrift.estimatedInputs, []);
    },
  );

  await t.test(
    "missing reports and estimated sizes keep their evidence labels",
    () => {
      const noNextReport = explainContextRemeasurementDrift({
        previous: {
          freeSpace: measuredBefore.measurement.freeSpace,
          totalWindow: 20_000,
          residentItems: measuredBefore.measurement.residentItems,
        },
        next: { freeSpace: null, totalWindow: 20_000 },
        currentVisibleItems: visible(afterTurnover),
      });
      assert.equal(noNextReport.status, "missing-next-measurement");
      assert.equal(noNextReport.observedFreeSpaceChange, null);
      assert.equal(noNextReport.estimated, false);

      const estimated = explainContextRemeasurementDrift({
        previous: {
          freeSpace: measuredBefore.measurement.freeSpace,
          totalWindow: 20_000,
          residentItems: measuredBefore.measurement.residentItems,
        },
        next: { freeSpace: 5_000, totalWindow: 20_000 },
        currentVisibleItems: visible(afterTurnover, ["arrival"]),
      });
      assert.equal(estimated.estimated, true);
      assert.deepEqual(estimated.estimatedInputs, ["arrival"]);

      const fallback = changeContext(
        startContext({
          report: { totalWindow: null, freeSpace: null },
          userSetting: 12_000,
        }),
        { type: "load", items: [item("estimated-size", "skill", 400)] },
        report(null),
      );
      assert.equal(fallback.available.basis, "user-setting");
      assert.equal(fallback.available.estimate, true);
      assert.equal(toLoadScoreInput(fallback).totalContext, 12_000);
    },
  );
});
