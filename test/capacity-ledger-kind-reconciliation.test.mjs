import assert from "node:assert/strict";
import test from "node:test";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";
import { breakdownContextCapacity } from "../packages/core/src/context-capacity-ledger.ts";
import { buildContextMeasurementContributions } from "../packages/core/src/context-measurement-contributions.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const start = (totalWindow, userSetting = null) => ({
  phase: "start",
  report: { totalWindow, freeSpace: null },
  userSetting,
});

const measured = (freeSpace, totalWindow = 100_000, userSetting = null) => ({
  phase: "mid-session",
  report: { totalWindow, freeSpace },
  userSetting,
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

function sumTokens(rows, field) {
  return rows.reduce((total, row) => total + (row[field] ?? 0), 0);
}

function assertLedgerMatchesContributions(state, label) {
  const frozen = deepFreeze(structuredClone(state));
  const ledger = breakdownContextCapacity(frozen);
  const table = buildContextMeasurementContributions(frozen);
  const score = calculateLoadScore(toLoadScoreInput(frozen));

  assert.equal(ledger.availableTokens, score.contextCapacity, label);
  assert.equal(table.scoreCapacityTokens, score.contextCapacity, label);
  assert.equal(ledger.current.residentTokens, score.tokensUsed, label);
  assert.equal(table.currentResidentTokens, score.tokensUsed, label);

  if (!frozen.measurement) {
    assert.equal(table.status, "no-measurement", label);
    assert.equal(table.reconciled, null, label);
    assert.equal(table.freeSpaceTokens, null, label);
    assert.equal(table.measuredResidentTokens, null, label);
    assert.equal(table.measuredCapacityTokens, null, label);
    assert.equal(ledger.freeSpaceTokens, null, label);
    assert.equal(ledger.measured, null, label);
    assert.equal(ledger.sinceMeasurement, null, label);
    assert.deepEqual(table.rows, [], label);
    assert.deepEqual(table.continuing, [], label);
    assert.deepEqual(table.measurementOnly, [], label);
    assert.deepEqual(table.laterArrivals, [], label);
    return { ledger, table, score };
  }

  assert.equal(ledger.basis, "measurement", label);
  assert.equal(table.status, "measured", label);
  assert.equal(table.reconciled, true, label);
  assert.equal(ledger.freeSpaceTokens, frozen.measurement.freeSpace, label);
  assert.equal(table.freeSpaceTokens, frozen.measurement.freeSpace, label);
  assert.equal(ledger.availableTokens, table.measuredCapacityTokens, label);
  assert.equal(
    ledger.measured.residentTokens,
    table.measuredResidentTokens,
    label,
  );

  for (const kind of ["skill", "tool"]) {
    const continuing = table.continuing.filter((row) => row.kind === kind);
    const measurementOnly = table.measurementOnly.filter(
      (row) => row.kind === kind,
    );
    const laterArrivals = table.laterArrivals.filter(
      (row) => row.kind === kind,
    );

    const measuredFromRows =
      sumTokens(continuing, "measuredTokens") +
      sumTokens(measurementOnly, "measuredTokens");
    const currentFromRows =
      sumTokens(continuing, "currentTokens") +
      sumTokens(laterArrivals, "currentTokens");
    const additionsFromRows = sumTokens(laterArrivals, "currentTokens");
    const expansionsFromRows = continuing.reduce(
      (total, row) => total + Math.max(0, row.deltaTokens ?? 0),
      0,
    );
    const releasedFromRows =
      sumTokens(measurementOnly, "measuredTokens") +
      continuing.reduce(
        (total, row) => total + Math.max(0, -(row.deltaTokens ?? 0)),
        0,
      );

    assert.equal(ledger.measured.byKind[kind], measuredFromRows, label);
    assert.equal(ledger.current.byKind[kind], currentFromRows, label);
    assert.equal(
      ledger.sinceMeasurement.additions[kind],
      additionsFromRows,
      label,
    );
    assert.equal(
      ledger.sinceMeasurement.expansions[kind],
      expansionsFromRows,
      label,
    );
    assert.equal(
      ledger.sinceMeasurement.released[kind],
      releasedFromRows,
      label,
    );
    assert.equal(
      ledger.measured.byKind[kind] +
        ledger.sinceMeasurement.additions[kind] +
        ledger.sinceMeasurement.expansions[kind] -
        ledger.sinceMeasurement.released[kind],
      ledger.current.byKind[kind],
      label,
    );
  }

  return { ledger, table, score };
}

test("ledger and contribution rows agree when a skill grows by the exact size of a released tool", () => {
  const deferred = tool("deferred-tool", 900, false);
  const baselineSnapshot = [
    skill("guide", 1_000),
    tool("search", 2_000),
    deferred,
  ];

  // Start with a total window before any free-space measurement.
  let state = startContext({
    report: { totalWindow: 100_000, freeSpace: null },
    userSetting: null,
  });
  state = changeContext(
    state,
    {
      type: "load",
      items: [skill("guide", 1_000), tool("search", 2_000), deferred],
    },
    start(100_000),
  );
  let check = assertLedgerMatchesContributions(state, "initial total window");
  assert.equal(check.ledger.basis, "total-window");
  assert.equal(check.score.contextCapacity, 100_000);
  assert.deepEqual(check.ledger.current.byKind, { skill: 1_000, tool: 2_000 });

  // First free-space measurement establishes a 43,000-token baseline (40,000 free + 3,000 resident).
  state = changeContext(
    state,
    { type: "load", items: [] },
    measured(40_000),
    baselineSnapshot,
  );
  check = assertLedgerMatchesContributions(state, "first measurement");
  assert.equal(check.score.contextCapacity, 43_000);
  assert.deepEqual(check.ledger.measured.byKind, { skill: 1_000, tool: 2_000 });
  assert.deepEqual(check.ledger.current.byKind, { skill: 1_000, tool: 2_000 });
  assert.deepEqual(check.table.continuing, [
    {
      id: "guide",
      kind: "skill",
      category: "continuing",
      measuredTokens: 1_000,
      currentTokens: 1_000,
      deltaTokens: 0,
    },
    {
      id: "search",
      kind: "tool",
      category: "continuing",
      measuredTokens: 2_000,
      currentTokens: 2_000,
      deltaTokens: 0,
    },
  ]);

  // Retention before release: unload without removedIds keeps the tool resident.
  state = changeContext(
    state,
    { type: "unload", ids: ["search"] },
    measured(40_000),
    baselineSnapshot,
  );
  check = assertLedgerMatchesContributions(state, "retained before release");
  assert.equal(check.score.contextCapacity, 43_000);
  assert.equal(check.score.tokensUsed, 3_000);
  assert.deepEqual(check.ledger.current.byKind, { skill: 1_000, tool: 2_000 });
  assert.deepEqual(check.ledger.sinceMeasurement, {
    additions: { skill: 0, tool: 0 },
    expansions: { skill: 0, tool: 0 },
    released: { skill: 0, tool: 0 },
  });
  assert.equal(check.table.measurementOnly.length, 0);

  // Skill grows by exactly the size of the tool (2,000 tokens).
  state = changeContext(
    state,
    { type: "expand", items: [skill("guide", 3_000)] },
    measured(40_000),
    baselineSnapshot,
  );
  check = assertLedgerMatchesContributions(state, "skill expanded by 2000");
  assert.equal(check.score.contextCapacity, 43_000);
  assert.equal(check.score.tokensUsed, 5_000);
  assert.deepEqual(check.ledger.current.byKind, { skill: 3_000, tool: 2_000 });
  assert.deepEqual(check.ledger.sinceMeasurement, {
    additions: { skill: 0, tool: 0 },
    expansions: { skill: 2_000, tool: 0 },
    released: { skill: 0, tool: 0 },
  });
  assert.deepEqual(check.table.continuing[0], {
    id: "guide",
    kind: "skill",
    category: "continuing",
    measuredTokens: 1_000,
    currentTokens: 3_000,
    deltaTokens: 2_000,
  });

  // Release the tool: total occupancy returns to 3,000, matching the measured total.
  state = changeContext(
    state,
    { type: "unload", ids: ["search"], removedIds: ["search"] },
    measured(40_000),
    baselineSnapshot,
  );
  check = assertLedgerMatchesContributions(state, "tool released after growth");
  assert.equal(check.score.contextCapacity, 43_000);
  assert.equal(check.score.tokensUsed, 3_000);
  assert.deepEqual(check.ledger.measured.byKind, { skill: 1_000, tool: 2_000 });
  assert.deepEqual(check.ledger.current.byKind, { skill: 3_000, tool: 0 });
  assert.deepEqual(check.ledger.sinceMeasurement, {
    additions: { skill: 0, tool: 0 },
    expansions: { skill: 2_000, tool: 0 },
    released: { skill: 0, tool: 2_000 },
  });
  assert.deepEqual(check.table.measurementOnly, [
    {
      id: "search",
      kind: "tool",
      category: "measurement-only",
      measuredTokens: 2_000,
      currentTokens: null,
      deltaTokens: null,
    },
  ]);

  // Second measurement while total occupancy is unchanged (still 3,000 tokens).
  const secondSnapshot = [skill("guide", 3_000), deferred];
  state = changeContext(
    state,
    { type: "load", items: [] },
    measured(38_000),
    secondSnapshot,
  );
  check = assertLedgerMatchesContributions(
    state,
    "second measurement with unchanged occupancy",
  );
  assert.equal(check.score.contextCapacity, 41_000);
  assert.equal(check.ledger.measured.residentTokens, 3_000);
  assert.equal(check.ledger.current.residentTokens, 3_000);
  assert.deepEqual(check.ledger.measured.byKind, { skill: 3_000, tool: 0 });
  assert.deepEqual(check.ledger.current.byKind, { skill: 3_000, tool: 0 });
  assert.deepEqual(check.ledger.sinceMeasurement, {
    additions: { skill: 0, tool: 0 },
    expansions: { skill: 0, tool: 0 },
    released: { skill: 0, tool: 0 },
  });
  assert.deepEqual(check.table.measurementOnly, []);
  assert.deepEqual(check.table.laterArrivals, []);

  // Arrival after the second measurement stays isolated as a later arrival.
  state = changeContext(
    state,
    { type: "load", items: [tool("late-tool", 500)] },
    measured(38_000),
    secondSnapshot,
  );
  check = assertLedgerMatchesContributions(
    state,
    "arrival after second measurement",
  );
  assert.equal(check.score.contextCapacity, 41_000);
  assert.equal(check.score.tokensUsed, 3_500);
  assert.deepEqual(check.ledger.measured.byKind, { skill: 3_000, tool: 0 });
  assert.deepEqual(check.ledger.current.byKind, { skill: 3_000, tool: 500 });
  assert.deepEqual(check.ledger.sinceMeasurement, {
    additions: { skill: 0, tool: 500 },
    expansions: { skill: 0, tool: 0 },
    released: { skill: 0, tool: 0 },
  });
  assert.deepEqual(check.table.laterArrivals, [
    {
      id: "late-tool",
      kind: "tool",
      category: "later-arrival",
      measuredTokens: null,
      currentTokens: 500,
      deltaTokens: null,
    },
  ]);
});

test("user setting fallback stays labelled as an estimate in ledger, contributions, and score", () => {
  let state = startContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: 25_000,
  });
  assert.deepEqual(state.available, {
    tokens: 25_000,
    basis: "user-setting",
    estimate: true,
  });
  let check = assertLedgerMatchesContributions(state, "estimate start");
  assert.equal(check.ledger.basis, "estimate");
  assert.equal(check.ledger.availableTokens, 25_000);
  assert.equal(check.score.contextCapacity, 25_000);
  assert.equal("measurement" in state, false);

  state = changeContext(
    state,
    { type: "load", items: [skill("notes", 1_200)] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: null },
      userSetting: 25_000,
    },
  );
  assert.deepEqual(state.available, {
    tokens: 25_000,
    basis: "user-setting",
    estimate: true,
  });
  check = assertLedgerMatchesContributions(state, "estimate after load");
  assert.equal(check.ledger.basis, "estimate");
  assert.deepEqual(check.ledger.current.byKind, { skill: 1_200, tool: 0 });
  assert.equal(check.score.contextCapacity, 25_000);
});

test("unknown capacity stays distinct from a user estimate and zero", () => {
  let state = startContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: null,
  });
  assert.deepEqual(state.available, {
    tokens: null,
    basis: "unknown",
    estimate: true,
  });
  let check = assertLedgerMatchesContributions(state, "unknown start");
  assert.equal(check.ledger.basis, "unknown");
  assert.equal(check.ledger.availableTokens, null);
  assert.equal(check.score.contextCapacity, null);
  assert.equal("totalContext" in toLoadScoreInput(state), false);
  assert.equal("freeContext" in toLoadScoreInput(state), false);

  state = changeContext(
    state,
    { type: "load", items: [tool("helper", 400)] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: null },
      userSetting: null,
    },
  );
  check = assertLedgerMatchesContributions(state, "unknown after load");
  assert.equal(check.ledger.basis, "unknown");
  assert.deepEqual(check.ledger.current.byKind, { skill: 0, tool: 400 });
  assert.equal(check.score.contextCapacity, null);
  assert.equal(check.score.tokensUsed, 400);
});
