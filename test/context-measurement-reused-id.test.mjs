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

const startWindow = (totalWindow, userSetting = null) => ({
  report: { totalWindow, freeSpace: null },
  userSetting,
});

const atStart = (totalWindow, userSetting = null) => ({
  phase: "start",
  report: { totalWindow, freeSpace: null },
  userSetting,
});

const midFreeSpace = (
  freeSpace,
  { totalWindow = 100_000, userSetting = null } = {},
) => ({
  phase: "mid-session",
  report: { totalWindow, freeSpace },
  userSetting,
});

const midFallback = ({ totalWindow = null, userSetting = null } = {}) => ({
  phase: "mid-session",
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

function assertStep(state, expected) {
  const input = toLoadScoreInput(state);
  const score = calculateLoadScore(input);
  const table = buildContextMeasurementContributions(state);

  assert.deepEqual(state.available, expected.available);
  assert.equal(score.contextCapacity, expected.available.tokens);
  assert.equal(table.scoreCapacityTokens, expected.available.tokens);

  assert.equal(calculateResidentTokenTotal(input), expected.measuredResident);
  if (state.measurement !== undefined) {
    assert.equal(table.status, "measured");
    assert.equal(table.measuredResidentTokens, expected.measuredResident);
    assert.equal(table.measuredCapacityTokens, expected.available.tokens);
    assert.equal(table.reconciled, true);
  } else {
    assert.equal(table.status, "no-measurement");
    assert.equal(table.measuredResidentTokens, null);
    assert.equal(table.measuredCapacityTokens, null);
    assert.equal(table.reconciled, null);
  }

  assert.equal(score.tokensUsed, expected.currentCounted);
  assert.equal(table.currentResidentTokens, expected.currentCounted);
  assert.equal(score.itemCount, expected.itemCount);

  return { input, score, table };
}

function assertFreshEquivalent(actual, fresh) {
  assert.deepEqual(actual.available, fresh.available);
  assert.deepEqual(actual.items, fresh.items);
  assert.deepEqual(actual.measurement, fresh.measurement);

  const actualInput = toLoadScoreInput(actual);
  const freshInput = toLoadScoreInput(fresh);
  assert.deepEqual(actualInput, freshInput);
  assert.deepEqual(
    calculateLoadScore(actualInput),
    calculateLoadScore(freshInput),
  );
  assert.deepEqual(
    buildContextMeasurementContributions(actual),
    buildContextMeasurementContributions(fresh),
  );
}

test("removed skill replaced with smaller item under same id diverges from retained unload", () => {
  const initial = startContext(startWindow(100_000));
  const summaryLoaded = changeContext(
    initial,
    { type: "load", items: [skill("guide", 400)] },
    atStart(100_000),
  );
  assertStep(summaryLoaded, {
    available: { tokens: 100_000, basis: "total-window", estimate: false },
    measuredResident: 0,
    currentCounted: 400,
    itemCount: 1,
  });

  // Skill grows from summary (400) to full instructions (2,000), then we measure.
  const expanded = changeContext(
    summaryLoaded,
    { type: "expand", items: [skill("guide", 2_000)] },
    midFreeSpace(50_000),
    [skill("guide", 2_000)],
  );
  assertStep(expanded, {
    available: { tokens: 52_000, basis: "free-space", estimate: false },
    measuredResident: 2_000,
    currentCounted: 2_000,
    itemCount: 1,
  });
  const staleSnapshot = expanded.items;

  // Path A: remove with text cleared, then load a smaller skill reusing id "guide".
  const removedCleared = changeContext(
    expanded,
    { type: "unload", ids: ["guide"], removedIds: ["guide"] },
    midFreeSpace(50_000),
    staleSnapshot,
  );
  const clearedTable = assertStep(removedCleared, {
    available: { tokens: 52_000, basis: "free-space", estimate: false },
    measuredResident: 2_000,
    currentCounted: 0,
    itemCount: 0,
  }).table;
  assert.deepEqual(clearedTable.measurementOnly, [
    {
      id: "guide",
      kind: "skill",
      category: "measurement-only",
      measuredTokens: 2_000,
      currentTokens: null,
      deltaTokens: null,
    },
  ]);

  const clearedReplaced = changeContext(
    removedCleared,
    { type: "load", items: [skill("guide", 700)] },
    midFreeSpace(50_000),
    staleSnapshot,
  );
  const clearedReplacedTable = assertStep(clearedReplaced, {
    available: { tokens: 52_000, basis: "free-space", estimate: false },
    measuredResident: 2_000,
    currentCounted: 700,
    itemCount: 1,
  }).table;
  assert.deepEqual(clearedReplacedTable.continuing, [
    {
      id: "guide",
      kind: "skill",
      category: "continuing",
      measuredTokens: 2_000,
      currentTokens: 700,
      deltaTokens: -1_300,
    },
  ]);
  assert.deepEqual(clearedReplacedTable.measurementOnly, []);

  // Fresh free-space measurement after 2,000 left and 700 entered context.
  const clearedMeasured = changeContext(
    clearedReplaced,
    { type: "load", items: [] },
    midFreeSpace(51_300),
    clearedReplaced.items,
  );
  assertStep(clearedMeasured, {
    available: { tokens: 52_000, basis: "free-space", estimate: false },
    measuredResident: 700,
    currentCounted: 700,
    itemCount: 1,
  });

  const freshCleared = changeContext(
    changeContext(
      startContext(startWindow(100_000)),
      { type: "load", items: [skill("guide", 700)] },
      atStart(100_000),
    ),
    { type: "load", items: [] },
    midFreeSpace(51_300),
    [skill("guide", 700)],
  );
  assertFreshEquivalent(clearedMeasured, freshCleared);

  // Path B: unload with text retained, then reload the same smaller skill "guide".
  const unloadedRetained = changeContext(
    expanded,
    { type: "unload", ids: ["guide"] },
    midFreeSpace(50_000),
    staleSnapshot,
  );
  assertStep(unloadedRetained, {
    available: { tokens: 52_000, basis: "free-space", estimate: false },
    measuredResident: 2_000,
    currentCounted: 2_000,
    itemCount: 1,
  });

  const retainedReloaded = changeContext(
    unloadedRetained,
    { type: "load", items: [skill("guide", 700)] },
    midFreeSpace(50_000),
    staleSnapshot,
  );
  assertStep(retainedReloaded, {
    available: { tokens: 52_000, basis: "free-space", estimate: false },
    measuredResident: 2_000,
    currentCounted: 2_000,
    itemCount: 1,
  });

  const retainedMeasured = changeContext(
    retainedReloaded,
    { type: "load", items: [] },
    midFreeSpace(50_000),
    retainedReloaded.items,
  );
  assertStep(retainedMeasured, {
    available: { tokens: 52_000, basis: "free-space", estimate: false },
    measuredResident: 2_000,
    currentCounted: 2_000,
    itemCount: 1,
  });

  const freshRetained = changeContext(
    changeContext(
      startContext(startWindow(100_000)),
      { type: "load", items: [skill("guide", 2_000)] },
      atStart(100_000),
    ),
    { type: "load", items: [] },
    midFreeSpace(50_000),
    [skill("guide", 2_000)],
  );
  assertFreshEquivalent(retainedMeasured, freshRetained);
});

test("removed and retained skill both converge to fresh state when replaced with a larger item", () => {
  const loaded = changeContext(
    startContext(startWindow(100_000)),
    { type: "load", items: [skill("playbook", 500)] },
    atStart(100_000),
  );
  const measuredSummary = changeContext(
    loaded,
    { type: "load", items: [] },
    midFreeSpace(40_000),
    [skill("playbook", 500)],
  );
  assertStep(measuredSummary, {
    available: { tokens: 40_500, basis: "free-space", estimate: false },
    measuredResident: 500,
    currentCounted: 500,
    itemCount: 1,
  });
  const summarySnapshot = measuredSummary.items;

  // Grow from summary (500) to full instructions (1,800) against the stale snapshot.
  const instructions = changeContext(
    measuredSummary,
    { type: "expand", items: [skill("playbook", 1_800)] },
    midFreeSpace(40_000),
    summarySnapshot,
  );
  const instructionsTable = assertStep(instructions, {
    available: { tokens: 40_500, basis: "free-space", estimate: false },
    measuredResident: 500,
    currentCounted: 1_800,
    itemCount: 1,
  }).table;
  assert.equal(instructionsTable.continuing[0].deltaTokens, 1_300);

  // Path A: clear text, then load a larger replacement under the same logical ID.
  const cleared = changeContext(
    instructions,
    { type: "unload", ids: ["playbook"], removedIds: ["playbook"] },
    midFreeSpace(40_000),
    summarySnapshot,
  );
  assertStep(cleared, {
    available: { tokens: 40_500, basis: "free-space", estimate: false },
    measuredResident: 500,
    currentCounted: 0,
    itemCount: 0,
  });
  const clearedReplaced = changeContext(
    cleared,
    { type: "load", items: [skill("playbook", 3_200)] },
    midFreeSpace(40_000),
    summarySnapshot,
  );
  const clearedReplacedTable = assertStep(clearedReplaced, {
    available: { tokens: 40_500, basis: "free-space", estimate: false },
    measuredResident: 500,
    currentCounted: 3_200,
    itemCount: 1,
  }).table;
  assert.equal(clearedReplacedTable.continuing[0].deltaTokens, 2_700);

  // Path B: retain text, then reload with the same larger size.
  const retained = changeContext(
    instructions,
    { type: "unload", ids: ["playbook"] },
    midFreeSpace(40_000),
    summarySnapshot,
  );
  assertStep(retained, {
    available: { tokens: 40_500, basis: "free-space", estimate: false },
    measuredResident: 500,
    currentCounted: 1_800,
    itemCount: 1,
  });
  const retainedReloaded = changeContext(
    retained,
    { type: "load", items: [skill("playbook", 3_200)] },
    midFreeSpace(40_000),
    summarySnapshot,
  );
  assertStep(retainedReloaded, {
    available: { tokens: 40_500, basis: "free-space", estimate: false },
    measuredResident: 500,
    currentCounted: 3_200,
    itemCount: 1,
  });

  // Once re-measured at 3,200, both paths match an equivalent freshly constructed state.
  const clearedFinal = changeContext(
    clearedReplaced,
    { type: "load", items: [] },
    midFreeSpace(37_300),
    clearedReplaced.items,
  );
  const retainedFinal = changeContext(
    retainedReloaded,
    { type: "load", items: [] },
    midFreeSpace(37_300),
    retainedReloaded.items,
  );
  const freshFinal = changeContext(
    changeContext(
      startContext(startWindow(100_000)),
      { type: "load", items: [skill("playbook", 3_200)] },
      atStart(100_000),
    ),
    { type: "load", items: [] },
    midFreeSpace(37_300),
    [skill("playbook", 3_200)],
  );

  assertStep(clearedFinal, {
    available: { tokens: 40_500, basis: "free-space", estimate: false },
    measuredResident: 3_200,
    currentCounted: 3_200,
    itemCount: 1,
  });
  assertFreshEquivalent(clearedFinal, freshFinal);
  assertFreshEquivalent(retainedFinal, freshFinal);
});

test("reused tool id handles deferred definition becoming visible after removal vs retained unload", () => {
  const loaded = changeContext(
    startContext(startWindow(90_000)),
    { type: "load", items: [tool("search", 1_500, true)] },
    atStart(90_000),
  );
  const measured = changeContext(
    loaded,
    { type: "load", items: [] },
    midFreeSpace(60_000, { totalWindow: 90_000 }),
    [tool("search", 1_500, true)],
  );
  assertStep(measured, {
    available: { tokens: 61_500, basis: "free-space", estimate: false },
    measuredResident: 1_500,
    currentCounted: 1_500,
    itemCount: 1,
  });
  const staleSnapshot = measured.items;

  // Path A: clear text, load deferred tool reusing "search" with new size 2,400.
  const removed = changeContext(
    measured,
    { type: "unload", ids: ["search"], removedIds: ["search"] },
    midFreeSpace(60_000, { totalWindow: 90_000 }),
    staleSnapshot,
  );
  assertStep(removed, {
    available: { tokens: 61_500, basis: "free-space", estimate: false },
    measuredResident: 1_500,
    currentCounted: 0,
    itemCount: 0,
  });

  const deferredReplaced = changeContext(
    removed,
    { type: "load", items: [tool("search", 2_400, false)] },
    midFreeSpace(60_000, { totalWindow: 90_000 }),
    staleSnapshot,
  );
  const deferredTable = assertStep(deferredReplaced, {
    available: { tokens: 61_500, basis: "free-space", estimate: false },
    measuredResident: 1_500,
    currentCounted: 0,
    itemCount: 0,
  }).table;
  assert.deepEqual(deferredTable.measurementOnly, [
    {
      id: "search",
      kind: "tool",
      category: "measurement-only",
      measuredTokens: 1_500,
      currentTokens: null,
      deltaTokens: null,
    },
  ]);

  // Later the deferred tool's definition enters context.
  const visible = changeContext(
    deferredReplaced,
    { type: "load", items: [tool("search", 2_400, true)] },
    midFreeSpace(60_000, { totalWindow: 90_000 }),
    staleSnapshot,
  );
  const visibleTable = assertStep(visible, {
    available: { tokens: 61_500, basis: "free-space", estimate: false },
    measuredResident: 1_500,
    currentCounted: 2_400,
    itemCount: 1,
  }).table;
  assert.deepEqual(visibleTable.continuing, [
    {
      id: "search",
      kind: "tool",
      category: "continuing",
      measuredTokens: 1_500,
      currentTokens: 2_400,
      deltaTokens: 900,
    },
  ]);
  assert.deepEqual(visibleTable.measurementOnly, []);

  // Path B: retain text, then reload with deferred definition flag and larger size.
  const retained = changeContext(
    measured,
    { type: "unload", ids: ["search"] },
    midFreeSpace(60_000, { totalWindow: 90_000 }),
    staleSnapshot,
  );
  const retainedReloaded = changeContext(
    retained,
    { type: "load", items: [tool("search", 2_400, false)] },
    midFreeSpace(60_000, { totalWindow: 90_000 }),
    staleSnapshot,
  );
  assert.deepEqual(retainedReloaded.items, [tool("search", 1_500, true)]);
  assertStep(retainedReloaded, {
    available: { tokens: 61_500, basis: "free-space", estimate: false },
    measuredResident: 1_500,
    currentCounted: 1_500,
    itemCount: 1,
  });

  // Only the visible definition adds the extra 900 tokens.
  const retainedVisible = changeContext(
    retainedReloaded,
    { type: "expand", items: [tool("search", 2_400, true)] },
    midFreeSpace(60_000, { totalWindow: 90_000 }),
    staleSnapshot,
  );
  assertFreshEquivalent(retainedVisible, visible);

  // Fresh free-space measurement converges both paths to a freshly built state.
  const fresh = changeContext(
    changeContext(
      startContext(startWindow(90_000)),
      { type: "load", items: [tool("search", 2_400, true)] },
      atStart(90_000),
    ),
    { type: "load", items: [] },
    midFreeSpace(59_100, { totalWindow: 90_000 }),
    [tool("search", 2_400, true)],
  );
  const clearedFinal = changeContext(
    visible,
    { type: "load", items: [] },
    midFreeSpace(59_100, { totalWindow: 90_000 }),
    visible.items,
  );
  const retainedFinal = changeContext(
    retainedVisible,
    { type: "load", items: [] },
    midFreeSpace(59_100, { totalWindow: 90_000 }),
    retainedVisible.items,
  );
  assertFreshEquivalent(clearedFinal, fresh);
  assertFreshEquivalent(retainedFinal, fresh);
});

test("estimated basis stays distinct from measured free-space across skill growth and tool visibility", () => {
  const initial = startContext(startWindow(100_000));
  const loaded = changeContext(
    initial,
    {
      type: "load",
      items: [skill("planner", 400), tool("lookup", 1_200, false)],
    },
    atStart(100_000),
  );
  assertStep(loaded, {
    available: { tokens: 100_000, basis: "total-window", estimate: false },
    measuredResident: 0,
    currentCounted: 400,
    itemCount: 1,
  });

  // Mid-session fallback to totalWindow marks the capacity as an estimate.
  const windowEstimate = changeContext(
    loaded,
    { type: "expand", items: [skill("planner", 1_600)] },
    midFallback({ totalWindow: 100_000 }),
  );
  assertStep(windowEstimate, {
    available: { tokens: 100_000, basis: "total-window", estimate: true },
    measuredResident: 0,
    currentCounted: 1_600,
    itemCount: 1,
  });

  // Fallback to userSetting when report has neither freeSpace nor totalWindow.
  const userEstimate = changeContext(
    windowEstimate,
    { type: "load", items: [tool("lookup", 1_200, true)] },
    midFallback({ userSetting: 64_000 }),
  );
  assertStep(userEstimate, {
    available: { tokens: 64_000, basis: "user-setting", estimate: true },
    measuredResident: 0,
    currentCounted: 2_800,
    itemCount: 2,
  });

  // Fresh free-space report clears the estimate label and matches a fresh state.
  const measured = changeContext(
    userEstimate,
    { type: "load", items: [] },
    midFreeSpace(61_200),
    userEstimate.items,
  );
  assertStep(measured, {
    available: { tokens: 64_000, basis: "free-space", estimate: false },
    measuredResident: 2_800,
    currentCounted: 2_800,
    itemCount: 2,
  });

  const fresh = changeContext(
    changeContext(
      startContext(startWindow(100_000)),
      {
        type: "load",
        items: [skill("planner", 1_600), tool("lookup", 1_200, true)],
      },
      atStart(100_000),
    ),
    { type: "load", items: [] },
    midFreeSpace(61_200),
    [skill("planner", 1_600), tool("lookup", 1_200, true)],
  );
  assertFreshEquivalent(measured, fresh);
});
