import assert from "node:assert/strict";
import test from "node:test";
import { breakdownContextCapacity } from "../packages/core/src/context-capacity-ledger.ts";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const measured = (freeSpace, totalWindow = 100_000) => ({
  phase: "mid-session",
  report: { totalWindow, freeSpace },
  userSetting: null,
});

const start = (totalWindow, userSetting = null) => ({
  phase: "start",
  report: { totalWindow, freeSpace: null },
  userSetting,
});

const skill = (id, tokens) => ({ id, kind: "skill", tokens });
const tool = (id, tokens, definitionInContext = true) => ({
  id,
  kind: "tool",
  tokens,
  definitionInContext,
});

function assertScoreUsesLedger(state) {
  const ledger = breakdownContextCapacity(state);
  const score = calculateLoadScore(toLoadScoreInput(state));
  assert.equal(score.contextCapacity, ledger.availableTokens);
  assert.equal(score.tokensUsed, ledger.current.residentTokens);
  return score;
}

test("breakdown traces free space, measured residents, additions, expansion, and release", () => {
  let state = startContext({
    report: { totalWindow: 100_000, freeSpace: null },
    userSetting: null,
  });
  state = changeContext(
    state,
    { type: "load", items: [skill("guide", 100), tool("search", 200)] },
    start(100_000),
  );
  const hidden = tool("hidden", 900, false);
  state = changeContext(
    state,
    { type: "load", items: [hidden] },
    start(100_000),
  );
  state = changeContext(
    state,
    { type: "load", items: [skill("guide", 100), tool("search", 200)] },
    measured(0),
    [skill("guide", 100), tool("search", 200), hidden],
  );
  const originalResidents = [skill("guide", 100), tool("search", 200)];
  assert.deepEqual(breakdownContextCapacity(state), {
    basis: "measurement",
    availableTokens: 300,
    freeSpaceTokens: 0,
    measured: { residentTokens: 300, byKind: { skill: 100, tool: 200 } },
    current: { residentTokens: 300, byKind: { skill: 100, tool: 200 } },
    sinceMeasurement: {
      additions: { skill: 0, tool: 0 },
      expansions: { skill: 0, tool: 0 },
      released: { skill: 0, tool: 0 },
    },
  });
  assertScoreUsesLedger(state);

  state = changeContext(
    state,
    { type: "expand", items: [skill("guide", 150)] },
    measured(0),
    originalResidents,
  );
  state = changeContext(
    state,
    { type: "load", items: [skill("new", 40)] },
    measured(0),
    originalResidents,
  );
  // An unload without removedIds keeps the text resident and the score usage.
  state = changeContext(
    state,
    { type: "unload", ids: ["search"] },
    measured(0),
    originalResidents,
  );
  let ledger = breakdownContextCapacity(state);
  assert.deepEqual(ledger.measured, {
    residentTokens: 300,
    byKind: { skill: 100, tool: 200 },
  });
  assert.deepEqual(ledger.current, {
    residentTokens: 390,
    byKind: { skill: 190, tool: 200 },
  });
  assert.deepEqual(ledger.sinceMeasurement, {
    additions: { skill: 40, tool: 0 },
    expansions: { skill: 50, tool: 0 },
    released: { skill: 0, tool: 0 },
  });
  assert.equal(assertScoreUsesLedger(state).tokensUsed, 390);

  state = changeContext(
    state,
    { type: "unload", ids: ["search"], removedIds: ["search"] },
    measured(0),
    originalResidents,
  );
  ledger = breakdownContextCapacity(state);
  assert.equal(ledger.measured.byKind.tool, 200);
  assert.equal(ledger.current.byKind.tool, 0);
  assert.equal(ledger.sinceMeasurement.released.tool, 200);
  assert.equal(assertScoreUsesLedger(state).tokensUsed, 190);

  state = changeContext(
    state,
    { type: "load", items: [skill("refresh", 0)] },
    measured(10),
    [skill("guide", 150), skill("new", 40)],
  );
  ledger = breakdownContextCapacity(state);
  assert.equal(ledger.availableTokens, 200);
  assert.equal(ledger.freeSpaceTokens, 10);
  assert.deepEqual(ledger.measured.byKind, { skill: 190, tool: 0 });
  assert.deepEqual(ledger.sinceMeasurement, {
    additions: { skill: 0, tool: 0 },
    expansions: { skill: 0, tool: 0 },
    released: { skill: 0, tool: 0 },
  });
  assertScoreUsesLedger(state);
});

test("estimated start windows and missing capacity do not create measurements", () => {
  const estimated = startContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: 80_000,
  });
  const estimate = breakdownContextCapacity(estimated);
  assert.equal(estimate.basis, "estimate");
  assert.equal(estimate.availableTokens, 80_000);
  assert.equal(estimate.freeSpaceTokens, null);
  assert.equal(estimate.measured, null);
  assert.equal(estimate.sinceMeasurement, null);
  assert.equal("measurement" in estimated, false);

  const unknown = breakdownContextCapacity(
    startContext({
      report: { totalWindow: null, freeSpace: null },
      userSetting: null,
    }),
  );
  assert.equal(unknown.basis, "unknown");
  assert.equal(unknown.availableTokens, null);
  assert.equal(unknown.measured, null);
});

test("start window is kept distinct from an estimated capacity", () => {
  const state = startContext({
    report: { totalWindow: 32_000, freeSpace: null },
    userSetting: 90_000,
  });
  const ledger = breakdownContextCapacity(state);
  assert.equal(ledger.basis, "total-window");
  assert.equal(ledger.availableTokens, 32_000);
  assert.equal(ledger.freeSpaceTokens, null);
  assert.equal(ledger.measured, null);
  assert.equal("measurement" in state, false);
});
