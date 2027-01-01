import assert from "node:assert/strict";
import test from "node:test";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";
import { buildContextMeasurementContributions } from "../packages/core/src/context-measurement-contributions.ts";
import {
  calculateLoadScore,
  calculateResidentTokenTotal,
} from "../packages/core/src/load-score.ts";

const start = (totalWindow, userSetting = null) => ({
  phase: "start",
  report: { totalWindow, freeSpace: null },
  userSetting,
});

const measured = (freeSpace, totalWindow = null) => ({
  phase: "mid-session",
  report: { totalWindow, freeSpace },
  userSetting: null,
});

const skill = (id, tokens) => ({ id, kind: "skill", tokens });
const tool = (id, tokens, definitionInContext = true) => ({
  id,
  kind: "tool",
  tokens,
  definitionInContext,
});

function deepFreeze(value) {
  if (value && typeof value === "object") {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function assertReconcilesWithScore(state, table) {
  const input = toLoadScoreInput(state);
  const score = calculateLoadScore(input);
  assert.equal(table.scoreCapacityTokens, score.contextCapacity);
  assert.equal(table.currentResidentTokens, score.tokensUsed);
  if (state.measurement !== undefined) {
    assert.equal(table.status, "measured");
    assert.equal(table.reconciled, true);
    assert.equal(table.freeSpaceTokens, state.measurement.freeSpace);
    assert.equal(
      table.measuredResidentTokens,
      calculateResidentTokenTotal(input),
    );
    assert.equal(table.measuredCapacityTokens, score.contextCapacity);
  } else {
    assert.equal(table.status, "no-measurement");
    assert.equal(table.reconciled, null);
    assert.equal(table.freeSpaceTokens, null);
    assert.equal(table.measuredResidentTokens, null);
    assert.equal(table.measuredCapacityTokens, null);
  }
}

test("missing measurement stays distinct from a measured zero", () => {
  const noMeasurement = startContext({
    report: { totalWindow: 80_000, freeSpace: null },
    userSetting: null,
  });
  const missingTable = buildContextMeasurementContributions(
    deepFreeze(structuredClone(noMeasurement)),
  );
  assertReconcilesWithScore(noMeasurement, missingTable);
  assert.equal(missingTable.status, "no-measurement");
  assert.equal(missingTable.freeSpaceTokens, null);
  assert.equal(missingTable.measuredResidentTokens, null);
  assert.equal(missingTable.measuredCapacityTokens, null);
  assert.equal(missingTable.scoreCapacityTokens, 80_000);
  assert.deepEqual(missingTable.rows, []);
  assert.deepEqual(missingTable.measurementOnly, []);
  assert.deepEqual(missingTable.continuing, []);
  assert.deepEqual(missingTable.laterArrivals, []);

  const zeroEmpty = changeContext(
    noMeasurement,
    { type: "load", items: [] },
    measured(0),
  );
  const zeroTable = buildContextMeasurementContributions(
    deepFreeze(structuredClone(zeroEmpty)),
  );
  assertReconcilesWithScore(zeroEmpty, zeroTable);
  assert.equal(zeroTable.status, "measured");
  assert.equal(zeroTable.freeSpaceTokens, 0);
  assert.equal(zeroTable.measuredResidentTokens, 0);
  assert.equal(zeroTable.measuredCapacityTokens, 0);
  assert.equal(zeroTable.scoreCapacityTokens, 0);
  assert.equal(zeroTable.reconciled, true);
  assert.deepEqual(zeroTable.rows, []);

  const withZeroTokenSkill = changeContext(
    noMeasurement,
    { type: "load", items: [skill("tiny", 0)] },
    measured(0),
    [skill("tiny", 0)],
  );
  const zeroSkillTable = buildContextMeasurementContributions(
    deepFreeze(structuredClone(withZeroTokenSkill)),
  );
  assertReconcilesWithScore(withZeroTokenSkill, zeroSkillTable);
  assert.deepEqual(zeroSkillTable.continuing, [
    {
      id: "tiny",
      kind: "skill",
      category: "continuing",
      measuredTokens: 0,
      currentTokens: 0,
      deltaTokens: 0,
    },
  ]);
});

test("retained unload stays continuing while actual removal becomes measurement-only", () => {
  let state = startContext({
    report: { totalWindow: 100_000, freeSpace: null },
    userSetting: null,
  });
  state = changeContext(
    state,
    { type: "load", items: [skill("kept", 2_000), tool("dropped", 1_500)] },
    start(100_000),
  );
  state = changeContext(
    state,
    { type: "unload", ids: ["kept", "dropped"], removedIds: ["dropped"] },
    measured(30_000),
  );

  const snapshot = structuredClone(state);
  const table = buildContextMeasurementContributions(deepFreeze(snapshot));
  assertReconcilesWithScore(state, table);
  assert.equal(table.freeSpaceTokens, 30_000);
  assert.equal(table.measuredResidentTokens, 3_500);
  assert.equal(table.currentResidentTokens, 2_000);
  assert.equal(table.measuredCapacityTokens, 33_500);
  assert.deepEqual(table.continuing, [
    {
      id: "kept",
      kind: "skill",
      category: "continuing",
      measuredTokens: 2_000,
      currentTokens: 2_000,
      deltaTokens: 0,
    },
  ]);
  assert.deepEqual(table.measurementOnly, [
    {
      id: "dropped",
      kind: "tool",
      category: "measurement-only",
      measuredTokens: 1_500,
      currentTokens: null,
      deltaTokens: null,
    },
  ]);
  assert.deepEqual(table.laterArrivals, []);
  assert.equal(Object.isFrozen(table), true);
  assert.equal(Object.isFrozen(table.rows), true);
  assert.equal(Object.isFrozen(table.continuing[0]), true);
});

test("skill expansion changes current tokens without rewriting measured contribution", () => {
  let state = startContext({
    report: { totalWindow: 100_000, freeSpace: null },
    userSetting: null,
  });
  state = changeContext(
    state,
    { type: "load", items: [skill("planner", 2_000)] },
    start(100_000),
  );
  state = changeContext(
    state,
    { type: "expand", items: [skill("planner", 6_500)] },
    measured(40_000),
    [skill("planner", 2_000)],
  );

  const table = buildContextMeasurementContributions(state);
  assertReconcilesWithScore(state, table);
  assert.equal(table.measuredResidentTokens, 2_000);
  assert.equal(table.currentResidentTokens, 6_500);
  assert.equal(table.measuredCapacityTokens, 42_000);
  assert.deepEqual(table.continuing, [
    {
      id: "planner",
      kind: "skill",
      category: "continuing",
      measuredTokens: 2_000,
      currentTokens: 6_500,
      deltaTokens: 4_500,
    },
  ]);
  assert.deepEqual(table.measurementOnly, []);
  assert.deepEqual(table.laterArrivals, []);
});

test("code-mode tool definition arriving after measurement is listed as a later arrival", () => {
  let state = startContext({
    report: { totalWindow: 100_000, freeSpace: null },
    userSetting: null,
  });
  const deferred = tool("code-search", 3_000, false);
  state = changeContext(
    state,
    { type: "load", items: [skill("guide", 1_000), deferred] },
    start(100_000),
  );

  // Measure while the tool definition is not yet in context.
  state = changeContext(state, { type: "load", items: [] }, measured(20_000), [
    skill("guide", 1_000),
    deferred,
  ]);
  const beforeArrival = buildContextMeasurementContributions(state);
  assertReconcilesWithScore(state, beforeArrival);
  assert.equal(beforeArrival.measuredResidentTokens, 1_000);
  assert.equal(beforeArrival.currentResidentTokens, 1_000);
  assert.equal(beforeArrival.measuredCapacityTokens, 21_000);
  assert.deepEqual(beforeArrival.laterArrivals, []);

  // Now the tool definition arrives after measurement, without a new report.
  const arrivedState = {
    ...state,
    items: state.items.map((item) =>
      item.id === "code-search" ? tool("code-search", 3_000, true) : item,
    ),
  };
  const afterArrival = buildContextMeasurementContributions(arrivedState);
  assertReconcilesWithScore(arrivedState, afterArrival);
  assert.equal(afterArrival.measuredResidentTokens, 1_000);
  assert.equal(afterArrival.currentResidentTokens, 4_000);
  assert.equal(afterArrival.measuredCapacityTokens, 21_000);
  assert.deepEqual(afterArrival.continuing, [
    {
      id: "guide",
      kind: "skill",
      category: "continuing",
      measuredTokens: 1_000,
      currentTokens: 1_000,
      deltaTokens: 0,
    },
  ]);
  assert.deepEqual(afterArrival.laterArrivals, [
    {
      id: "code-search",
      kind: "tool",
      category: "later-arrival",
      measuredTokens: null,
      currentTokens: 3_000,
      deltaTokens: null,
    },
  ]);
});

test("second observation replaces the first measurement snapshot", () => {
  let state = startContext({
    report: { totalWindow: 100_000, freeSpace: null },
    userSetting: null,
  });
  state = changeContext(
    state,
    { type: "load", items: [skill("alpha", 1_000), tool("beta", 2_000)] },
    start(100_000),
  );
  // First observation: remove beta, expand alpha, add gamma after snapshot.
  state = changeContext(
    state,
    { type: "unload", ids: ["beta"], removedIds: ["beta"] },
    measured(50_000),
    [skill("alpha", 1_000), tool("beta", 2_000)],
  );
  state = {
    ...state,
    items: [skill("alpha", 2_500), skill("gamma", 500)],
  };

  const first = buildContextMeasurementContributions(state);
  assertReconcilesWithScore(state, first);
  assert.equal(first.measuredResidentTokens, 3_000);
  assert.equal(first.measuredCapacityTokens, 53_000);
  assert.equal(first.continuing.length, 1);
  assert.equal(first.measurementOnly.length, 1);
  assert.equal(first.laterArrivals.length, 1);

  // Second observation replaces the first entirely.
  const secondState = changeContext(
    state,
    { type: "load", items: [] },
    measured(48_000),
    [skill("alpha", 2_500), skill("gamma", 500)],
  );
  const second = buildContextMeasurementContributions(secondState);
  assertReconcilesWithScore(secondState, second);
  assert.equal(second.freeSpaceTokens, 48_000);
  assert.equal(second.measuredResidentTokens, 3_000);
  assert.equal(second.currentResidentTokens, 3_000);
  assert.equal(second.measuredCapacityTokens, 51_000);
  assert.deepEqual(second.measurementOnly, []);
  assert.deepEqual(second.laterArrivals, []);
  assert.deepEqual(second.continuing, [
    {
      id: "alpha",
      kind: "skill",
      category: "continuing",
      measuredTokens: 2_500,
      currentTokens: 2_500,
      deltaTokens: 0,
    },
    {
      id: "gamma",
      kind: "skill",
      category: "continuing",
      measuredTokens: 500,
      currentTokens: 500,
      deltaTokens: 0,
    },
  ]);
});

test("reconciles exact decimal totals without modifying inputs or inferring measurement", () => {
  const state = deepFreeze({
    available: { tokens: 1.3, basis: "free-space", estimate: false },
    items: [skill("a", 0.1), skill("b", 0.2), skill("c", 0.4)],
    measurement: {
      freeSpace: 0.6,
      residentItems: [
        { id: "a", kind: "skill", tokens: 0.1 },
        { id: "b", kind: "skill", tokens: 0.2 },
      ],
    },
  });
  const scoreInputBefore = structuredClone(toLoadScoreInput(state));
  const table = buildContextMeasurementContributions(state);
  assertReconcilesWithScore(state, table);
  assert.equal(table.measuredResidentTokens, 0.3);
  assert.equal(table.measuredCapacityTokens, 0.9);
  assert.equal(table.currentResidentTokens, 0.7);
  assert.deepEqual(toLoadScoreInput(state), scoreInputBefore);
});

test("rejects duplicate ids and invalid negative or non-finite numbers", () => {
  assert.throws(
    () =>
      buildContextMeasurementContributions({
        available: { tokens: 100, basis: "free-space", estimate: false },
        items: [skill("dup", 10), skill("dup", 20)],
      }),
    /duplicate current item id/,
  );
  assert.throws(
    () =>
      buildContextMeasurementContributions({
        available: { tokens: 100, basis: "free-space", estimate: false },
        items: [],
        measurement: {
          freeSpace: -1,
          residentItems: [],
        },
      }),
    RangeError,
  );
  assert.throws(
    () =>
      buildContextMeasurementContributions({
        available: { tokens: 100, basis: "free-space", estimate: false },
        items: [],
        measurement: {
          freeSpace: 10,
          residentItems: [
            { id: "dup", kind: "skill", tokens: 5 },
            { id: "dup", kind: "skill", tokens: 5 },
          ],
        },
      }),
    /duplicate measurement resident item id/,
  );
});
