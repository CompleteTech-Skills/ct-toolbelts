import assert from "node:assert/strict";
import test from "node:test";
import {
  changeContext,
  startContext,
} from "../packages/core/src/available-context.ts";
import { buildContextMeasurementContributions } from "../packages/core/src/context-measurement-contributions.ts";
import {
  contextMeasurementExplanationView,
  explainContextMeasurement,
} from "../packages/picker/src/context-measurement-explanation.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const skill = (id, tokens) => ({ id, kind: "skill", tokens });
const tool = (id, tokens) => ({ id, kind: "tool", tokens });

function assertParity(state) {
  const table = buildContextMeasurementContributions(state);
  const explanation = explainContextMeasurement(state);
  const html = renderNodes(contextMeasurementExplanationView(state).body);

  assert.equal(table.currentResidentTokens, explanation.currentTokensUsed);
  assert.equal(table.scoreCapacityTokens, explanation.contextCapacity);
  assert.equal(table.status === "measured", state.measurement !== undefined);
  if (state.measurement === undefined) {
    assert.equal(table.freeSpaceTokens, null);
    assert.equal(table.measuredResidentTokens, null);
    assert.equal(explanation.reportedFreeSpace, null);
    assert.equal(explanation.residentTokensAtMeasurement, null);
  } else {
    assert.equal(table.freeSpaceTokens, explanation.reportedFreeSpace);
    assert.equal(
      table.measuredResidentTokens,
      explanation.residentTokensAtMeasurement,
    );
    assert.equal(table.measuredCapacityTokens, explanation.contextCapacity);
    assert.equal(table.reconciled, true);
    assert.match(
      html,
      new RegExp(
        `${state.measurement.freeSpace.toLocaleString("en-US")} \\+ ${table.measuredResidentTokens.toLocaleString("en-US")} = ${table.measuredCapacityTokens.toLocaleString("en-US")} tokens`,
      ),
    );
  }
  assert.match(
    html,
    new RegExp(
      `${explanation.currentTokensUsed.toLocaleString("en-US")} tokens across`,
    ),
  );
  return { table, explanation, html };
}

test("picker explanation and contribution ledger agree across a measurement interval", () => {
  let state = startContext({
    report: { totalWindow: 100_000, freeSpace: null },
    userSetting: null,
  });
  state = changeContext(
    state,
    { type: "load", items: [skill("planner", 2_000), tool("lookup", 1_500)] },
    {
      phase: "start",
      report: { totalWindow: 100_000, freeSpace: null },
      userSetting: null,
    },
  );

  state = changeContext(
    state,
    { type: "load", items: [] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 40_000 },
      userSetting: null,
    },
    [skill("planner", 2_000), tool("lookup", 1_500)],
  );
  const measured = assertParity(state);
  assert.equal(measured.table.measuredResidentTokens, 3_500);
  assert.equal(measured.table.measuredCapacityTokens, 43_500);
  assert.equal(measured.explanation.currentTokensUsed, 3_500);
  assert.match(measured.html, /40,000 \+ 3,500 = 43,500 tokens/);

  state = {
    ...state,
    items: [skill("planner", 6_000), tool("lookup", 1_500)],
  };
  const expanded = assertParity(state);
  assert.equal(expanded.table.measuredResidentTokens, 3_500);
  assert.equal(expanded.table.currentResidentTokens, 7_500);
  assert.equal(expanded.table.measuredCapacityTokens, 43_500);
  assert.equal(expanded.explanation.residentItems[0]?.expansionDelta, 4_000);
  assert.match(expanded.html, /Expanding a skill or tool after measurement/);

  state = { ...state, items: [skill("planner", 6_000)] };
  const removed = assertParity(state);
  assert.equal(removed.table.measuredResidentTokens, 3_500);
  assert.equal(removed.table.currentResidentTokens, 6_000);
  assert.deepEqual(
    removed.table.measurementOnly.map(({ id, measuredTokens }) => ({
      id,
      measuredTokens,
    })),
    [{ id: "lookup", measuredTokens: 1_500 }],
  );
  assert.equal(
    removed.explanation.residentItems.find((item) => item.id === "lookup")
      ?.status,
    "removed",
  );
  assert.match(removed.html, /still counted at measured size/);

  state = { ...state, items: [skill("planner", 6_000), skill("arrival", 900)] };
  const arrived = assertParity(state);
  assert.equal(arrived.table.measuredResidentTokens, 3_500);
  assert.equal(arrived.table.currentResidentTokens, 6_900);
  assert.deepEqual(
    arrived.table.laterArrivals.map(({ id, currentTokens }) => ({
      id,
      currentTokens,
    })),
    [{ id: "arrival", currentTokens: 900 }],
  );
  assert.equal(arrived.table.measuredCapacityTokens, 43_500);
  assert.equal(arrived.explanation.contextCapacity, 43_500);

  state = changeContext(
    state,
    { type: "load", items: [] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 38_000 },
      userSetting: null,
    },
    [skill("planner", 6_000), skill("arrival", 900)],
  );
  const fresh = assertParity(state);
  assert.equal(fresh.table.freeSpaceTokens, 38_000);
  assert.equal(fresh.table.measuredResidentTokens, 6_900);
  assert.equal(fresh.table.measuredCapacityTokens, 44_900);
  assert.equal(fresh.table.measurementOnly.length, 0);
  assert.equal(fresh.table.laterArrivals.length, 0);
  assert.deepEqual(
    fresh.explanation.residentItems.map(({ id, tokensAtMeasurement }) => ({
      id,
      tokensAtMeasurement,
    })),
    [
      { id: "planner", tokensAtMeasurement: 6_000 },
      { id: "arrival", tokensAtMeasurement: 900 },
    ],
  );
});

test("missing reports, estimated windows, and zero free space retain distinct wording and values", () => {
  const missing = startContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: null,
  });
  const unknown = assertParity(missing);
  assert.equal(unknown.table.status, "no-measurement");
  assert.equal(unknown.table.scoreCapacityTokens, null);
  assert.match(unknown.html, /Unknown size/);
  assert.match(unknown.html, /Estimate/);

  const estimated = changeContext(
    missing,
    { type: "load", items: [skill("resident", 1_200)] },
    {
      phase: "mid-session",
      report: { totalWindow: 80_000, freeSpace: null },
      userSetting: null,
    },
  );
  const estimate = assertParity(estimated);
  assert.equal(estimate.table.status, "no-measurement");
  assert.equal(estimate.table.scoreCapacityTokens, 80_000);
  assert.equal(estimate.explanation.estimate, true);
  assert.match(estimate.html, /Mid-session total window \(estimate\)/);

  const zero = changeContext(
    estimated,
    { type: "load", items: [] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 0 },
      userSetting: null,
    },
    [skill("resident", 1_200)],
  );
  const zeroFree = assertParity(zero);
  assert.equal(zeroFree.table.freeSpaceTokens, 0);
  assert.equal(zeroFree.table.measuredResidentTokens, 1_200);
  assert.equal(zeroFree.table.measuredCapacityTokens, 1_200);
  assert.equal(zeroFree.explanation.estimate, false);
  assert.match(zeroFree.html, /agent reported 0 tokens of free space/i);
  assert.doesNotMatch(zeroFree.html, /0 tokens of free space \(estimate\)/i);
});
