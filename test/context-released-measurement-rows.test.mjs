import assert from "node:assert/strict";
import test from "node:test";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";
import {
  calculateLoadScore,
  calculateResidentTokenTotal,
} from "../packages/core/src/load-score.ts";
import { breakdownLoadScore } from "../packages/core/src/score-marginal-item-cost.ts";

const start = (totalWindow) => ({
  report: { totalWindow, freeSpace: null },
  userSetting: null,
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

function closeTo(actual, expected, label) {
  assert.ok(
    Math.abs(actual - expected) < 1e-10,
    `${label}: expected ${expected}, got ${actual}`,
  );
}

/**
 * Cross-check toLoadScoreInput, calculateResidentTokenTotal,
 * calculateLoadScore, and breakdownLoadScore after every transition.
 */
function assertAccounting(state, expected, label) {
  const input = toLoadScoreInput(state);
  const score = calculateLoadScore(input);
  const breakdown = breakdownLoadScore(input);
  const residentTotal = calculateResidentTokenTotal(input);

  assert.equal(state.available.basis, "free-space", `${label}: basis`);
  assert.equal(state.available.estimate, false, `${label}: estimate`);
  assert.equal(
    state.available.tokens,
    expected.capacity,
    `${label}: available tokens`,
  );
  assert.equal(
    input.freeContext,
    expected.freeSpace,
    `${label}: input freeContext`,
  );
  assert.equal(
    "totalContext" in input,
    false,
    `${label}: no totalContext fallback`,
  );
  assert.equal(
    residentTotal,
    expected.measuredResidentTokens,
    `${label}: measured resident total`,
  );

  assert.deepEqual(breakdown.score, score, `${label}: breakdown score parity`);
  assert.equal(
    score.contextCapacity,
    expected.capacity,
    `${label}: score capacity`,
  );
  assert.equal(
    score.itemCount,
    expected.rowTokens.length,
    `${label}: item count`,
  );
  assert.equal(
    score.tokensUsed,
    expected.rowTokens.reduce((sum, value) => sum + value, 0),
    `${label}: tokens used`,
  );

  assert.deepEqual(
    breakdown.rows.map((row) => ({
      position: row.position,
      tokens: row.tokens,
      itemCountContribution: row.itemCountContribution,
      contextCapacity: row.contextCapacity,
    })),
    expected.rowTokens.map((tokens, index) => ({
      position: expected.rowPositions[index],
      tokens,
      itemCountContribution: 0.5,
      contextCapacity: expected.capacity,
    })),
    `${label}: breakdown rows`,
  );

  const rowTotal = breakdown.rows.reduce(
    (sum, row) => sum + row.totalContribution,
    0,
  );
  closeTo(rowTotal, score.rawScore, `${label}: row sum matches rawScore`);

  const removedEntries = input.items.filter((item) => item.inContext === false);
  assert.deepEqual(
    removedEntries.map((item) => ({
      kind: item.kind,
      loaded: item.loaded,
      resident: item.resident,
      residentTokens: item.residentTokens,
    })),
    expected.removedResidents,
    `${label}: removed measurement-only entries`,
  );

  for (const [position, item] of input.items.entries()) {
    if (item.inContext === false) {
      assert.equal(
        breakdown.rows.some((row) => row.position === position),
        false,
        `${label}: removed resident at position ${position} must not produce a row`,
      );
    }
  }

  return { input, score, breakdown };
}

test("explains measured capacity after the entire original resident set leaves and reconciles on remeasurement", () => {
  const initial = deepFreeze(startContext(start(100_000)));
  const originalSnapshot = deepFreeze([
    skill("resident-a", 1_000),
    tool("resident-b", 2_000),
  ]);
  const initialFreeSpace = 17_000;
  const capacity = 20_000;

  // Baseline: two measured residents occupy 3,000 tokens; free space is 17,000.
  const seeded = deepFreeze(
    changeContext(
      initial,
      { type: "load", items: originalSnapshot },
      measured(initialFreeSpace),
      originalSnapshot,
    ),
  );
  assertAccounting(
    seeded,
    {
      freeSpace: initialFreeSpace,
      measuredResidentTokens: 3_000,
      capacity,
      rowPositions: [0, 1],
      rowTokens: [1_000, 2_000],
      removedResidents: [],
    },
    "baseline",
  );

  // Step 1: expand one original resident while keeping the original snapshot.
  const expanded = deepFreeze(
    changeContext(
      seeded,
      { type: "expand", items: [skill("resident-a", 3_000)] },
      measured(initialFreeSpace),
      originalSnapshot,
    ),
  );
  const expandedCheck = assertAccounting(
    expanded,
    {
      freeSpace: initialFreeSpace,
      measuredResidentTokens: 3_000,
      capacity,
      rowPositions: [0, 1],
      rowTokens: [3_000, 2_000],
      removedResidents: [],
    },
    "after expanding resident-a",
  );
  assert.equal(expandedCheck.input.items[0].residentTokens, 1_000);
  assert.equal(expandedCheck.input.items[0].tokens, 3_000);

  // Step 2: unload resident-a without removing its text.
  const unloadedA = deepFreeze(
    changeContext(
      expanded,
      { type: "unload", ids: ["resident-a"] },
      measured(initialFreeSpace),
      originalSnapshot,
    ),
  );
  assertAccounting(
    unloadedA,
    {
      freeSpace: initialFreeSpace,
      measuredResidentTokens: 3_000,
      capacity,
      rowPositions: [0, 1],
      rowTokens: [3_000, 2_000],
      removedResidents: [],
    },
    "after unloading resident-a without removing text",
  );

  // Step 3: add first newer item before removing resident-a's text.
  const withNewer1 = deepFreeze(
    changeContext(
      unloadedA,
      { type: "load", items: [skill("newer-1", 4_000)] },
      measured(initialFreeSpace),
      originalSnapshot,
    ),
  );
  assertAccounting(
    withNewer1,
    {
      freeSpace: initialFreeSpace,
      measuredResidentTokens: 3_000,
      capacity,
      rowPositions: [0, 1, 2],
      rowTokens: [3_000, 2_000, 4_000],
      removedResidents: [],
    },
    "after adding newer-1",
  );

  // Step 4: remove resident-a's text; it must leave current item rows but stay in capacity.
  const removedA = deepFreeze(
    changeContext(
      withNewer1,
      { type: "unload", ids: ["resident-a"], removedIds: ["resident-a"] },
      measured(initialFreeSpace),
      originalSnapshot,
    ),
  );
  assertAccounting(
    removedA,
    {
      freeSpace: initialFreeSpace,
      measuredResidentTokens: 3_000,
      capacity,
      rowPositions: [0, 1],
      rowTokens: [2_000, 4_000],
      removedResidents: [
        {
          kind: "skill",
          loaded: false,
          resident: true,
          residentTokens: 1_000,
        },
      ],
    },
    "after removing resident-a text",
  );

  // Step 5: add second newer item between removals.
  const withNewer2 = deepFreeze(
    changeContext(
      removedA,
      { type: "load", items: [tool("newer-2", 500)] },
      measured(initialFreeSpace),
      originalSnapshot,
    ),
  );
  assertAccounting(
    withNewer2,
    {
      freeSpace: initialFreeSpace,
      measuredResidentTokens: 3_000,
      capacity,
      rowPositions: [0, 1, 2],
      rowTokens: [2_000, 4_000, 500],
      removedResidents: [
        {
          kind: "skill",
          loaded: false,
          resident: true,
          residentTokens: 1_000,
        },
      ],
    },
    "after adding newer-2",
  );

  // Step 6: unload resident-b without removing its text.
  const unloadedB = deepFreeze(
    changeContext(
      withNewer2,
      { type: "unload", ids: ["resident-b"] },
      measured(initialFreeSpace),
      originalSnapshot,
    ),
  );
  assertAccounting(
    unloadedB,
    {
      freeSpace: initialFreeSpace,
      measuredResidentTokens: 3_000,
      capacity,
      rowPositions: [0, 1, 2],
      rowTokens: [2_000, 4_000, 500],
      removedResidents: [
        {
          kind: "skill",
          loaded: false,
          resident: true,
          residentTokens: 1_000,
        },
      ],
    },
    "after unloading resident-b without removing text",
  );

  // Step 7: remove resident-b's text so the entire original resident set is gone.
  const onlyNewer = deepFreeze(
    changeContext(
      unloadedB,
      { type: "unload", ids: ["resident-b"], removedIds: ["resident-b"] },
      measured(initialFreeSpace),
      originalSnapshot,
    ),
  );
  const beforeRemeasure = assertAccounting(
    onlyNewer,
    {
      freeSpace: initialFreeSpace,
      measuredResidentTokens: 3_000,
      capacity,
      rowPositions: [0, 1],
      rowTokens: [4_000, 500],
      removedResidents: [
        {
          kind: "skill",
          loaded: false,
          resident: true,
          residentTokens: 1_000,
        },
        {
          kind: "tool",
          loaded: false,
          resident: true,
          residentTokens: 2_000,
        },
      ],
    },
    "after removing resident-b text",
  );

  // Step 8: reconcile with a fresh free-space report representing the same capacity.
  // Current items occupy 4,500 tokens, so free space for 20,000 capacity is 15,500.
  const remeasured = deepFreeze(
    changeContext(onlyNewer, { type: "load", items: [] }, measured(15_500)),
  );
  assert.deepEqual(remeasured.measurement.residentItems, [
    { id: "newer-1", kind: "skill", tokens: 4_000 },
    { id: "newer-2", kind: "tool", tokens: 500 },
  ]);
  const afterRemeasure = assertAccounting(
    remeasured,
    {
      freeSpace: 15_500,
      measuredResidentTokens: 4_500,
      capacity,
      rowPositions: [0, 1],
      rowTokens: [4_000, 500],
      removedResidents: [],
    },
    "after fresh free-space remeasurement",
  );

  assert.deepEqual(afterRemeasure.score, beforeRemeasure.score);
  assert.deepEqual(
    afterRemeasure.breakdown.rows,
    beforeRemeasure.breakdown.rows,
  );
});

test("repeats full original resident release with a retained skill and a previously invisible tool definition", () => {
  const initial = deepFreeze(startContext(start(100_000)));
  const originalSnapshot = deepFreeze([
    skill("orig-skill", 1_200),
    tool("orig-tool", 800),
    skill("retained-skill", 1_500),
    tool("hidden-tool", 2_500, false),
  ]);
  // hidden-tool has definitionInContext: false, so measured residents total 3,500.
  const initialFreeSpace = 16_500;
  const capacity = 20_000;

  const seeded = deepFreeze(
    changeContext(
      initial,
      { type: "load", items: originalSnapshot },
      measured(initialFreeSpace),
      originalSnapshot,
    ),
  );
  const seededCheck = assertAccounting(
    seeded,
    {
      freeSpace: initialFreeSpace,
      measuredResidentTokens: 3_500,
      capacity,
      rowPositions: [0, 1, 2],
      rowTokens: [1_200, 800, 1_500],
      removedResidents: [],
    },
    "baseline with retained skill and hidden tool",
  );
  assert.equal(seededCheck.input.items[3].definitionInContext, false);
  assert.equal(seededCheck.input.items[3].resident, undefined);

  // Expand orig-skill while keeping retained-skill and hidden-tool.
  const expanded = deepFreeze(
    changeContext(
      seeded,
      { type: "expand", items: [skill("orig-skill", 2_200)] },
      measured(initialFreeSpace),
      originalSnapshot,
    ),
  );
  assertAccounting(
    expanded,
    {
      freeSpace: initialFreeSpace,
      measuredResidentTokens: 3_500,
      capacity,
      rowPositions: [0, 1, 2],
      rowTokens: [2_200, 800, 1_500],
      removedResidents: [],
    },
    "after expanding orig-skill",
  );

  // Unload orig-skill and remove its text while keeping orig-tool and retained-skill.
  const removedOrigSkill = deepFreeze(
    changeContext(
      expanded,
      { type: "unload", ids: ["orig-skill"], removedIds: ["orig-skill"] },
      measured(initialFreeSpace),
      originalSnapshot,
    ),
  );
  assertAccounting(
    removedOrigSkill,
    {
      freeSpace: initialFreeSpace,
      measuredResidentTokens: 3_500,
      capacity,
      rowPositions: [0, 1],
      rowTokens: [800, 1_500],
      removedResidents: [
        {
          kind: "skill",
          loaded: false,
          resident: true,
          residentTokens: 1_200,
        },
      ],
    },
    "after removing orig-skill text",
  );

  // Previously invisible tool definition enters context between removals.
  const revealedTool = deepFreeze(
    changeContext(
      removedOrigSkill,
      { type: "expand", items: [tool("hidden-tool", 2_500, true)] },
      measured(initialFreeSpace),
      originalSnapshot,
    ),
  );
  assertAccounting(
    revealedTool,
    {
      freeSpace: initialFreeSpace,
      measuredResidentTokens: 3_500,
      capacity,
      rowPositions: [0, 1, 2],
      rowTokens: [800, 1_500, 2_500],
      removedResidents: [
        {
          kind: "skill",
          loaded: false,
          resident: true,
          residentTokens: 1_200,
        },
      ],
    },
    "after hidden-tool definition enters context",
  );

  // Unload orig-tool without removing text, then remove its text.
  const unloadedOrigTool = deepFreeze(
    changeContext(
      revealedTool,
      { type: "unload", ids: ["orig-tool"] },
      measured(initialFreeSpace),
      originalSnapshot,
    ),
  );
  assertAccounting(
    unloadedOrigTool,
    {
      freeSpace: initialFreeSpace,
      measuredResidentTokens: 3_500,
      capacity,
      rowPositions: [0, 1, 2],
      rowTokens: [800, 1_500, 2_500],
      removedResidents: [
        {
          kind: "skill",
          loaded: false,
          resident: true,
          residentTokens: 1_200,
        },
      ],
    },
    "after unloading orig-tool without removing text",
  );

  const removedOrigTool = deepFreeze(
    changeContext(
      unloadedOrigTool,
      { type: "unload", ids: ["orig-tool"], removedIds: ["orig-tool"] },
      measured(initialFreeSpace),
      originalSnapshot,
    ),
  );
  const beforeRemeasure = assertAccounting(
    removedOrigTool,
    {
      freeSpace: initialFreeSpace,
      measuredResidentTokens: 3_500,
      capacity,
      rowPositions: [0, 1],
      rowTokens: [1_500, 2_500],
      removedResidents: [
        {
          kind: "skill",
          loaded: false,
          resident: true,
          residentTokens: 1_200,
        },
        {
          kind: "tool",
          loaded: false,
          resident: true,
          residentTokens: 800,
        },
      ],
    },
    "after removing orig-tool text",
  );

  // Fresh remeasurement: retained-skill (1,500) + hidden-tool (2,500) = 4,000 current tokens.
  const remeasured = deepFreeze(
    changeContext(
      removedOrigTool,
      { type: "load", items: [] },
      measured(16_000),
    ),
  );
  assert.deepEqual(remeasured.measurement.residentItems, [
    { id: "retained-skill", kind: "skill", tokens: 1_500 },
    { id: "hidden-tool", kind: "tool", tokens: 2_500 },
  ]);
  const afterRemeasure = assertAccounting(
    remeasured,
    {
      freeSpace: 16_000,
      measuredResidentTokens: 4_000,
      capacity,
      rowPositions: [0, 1],
      rowTokens: [1_500, 2_500],
      removedResidents: [],
    },
    "after fresh remeasurement with retained skill and visible tool",
  );

  assert.deepEqual(afterRemeasure.score, beforeRemeasure.score);
  assert.deepEqual(
    afterRemeasure.breakdown.rows,
    beforeRemeasure.breakdown.rows,
  );
});

test("chat-only changes leave the post-release score and breakdown unchanged", () => {
  const initial = deepFreeze(startContext(start(100_000)));
  const originalSnapshot = deepFreeze([
    skill("resident-a", 1_000),
    tool("resident-b", 2_000),
  ]);
  const seeded = deepFreeze(
    changeContext(
      initial,
      { type: "load", items: originalSnapshot },
      measured(17_000),
      originalSnapshot,
    ),
  );
  const withNewer = deepFreeze(
    changeContext(
      seeded,
      { type: "load", items: [skill("newer-1", 4_000)] },
      measured(17_000),
      originalSnapshot,
    ),
  );
  const released = deepFreeze(
    changeContext(
      withNewer,
      {
        type: "unload",
        ids: ["resident-a", "resident-b"],
        removedIds: ["resident-a", "resident-b"],
      },
      measured(17_000),
      originalSnapshot,
    ),
  );

  const baselineInput = toLoadScoreInput(released);
  const baselineBreakdown = breakdownLoadScore(baselineInput);

  // Repeat scoring without any item load, unload, or expansion (longer chat only).
  for (let turn = 1; turn <= 3; turn += 1) {
    const input = toLoadScoreInput(released);
    const breakdown = breakdownLoadScore(input);
    assert.deepEqual(
      input,
      baselineInput,
      `chat turn ${turn}: input unchanged`,
    );
    assert.deepEqual(
      breakdown,
      baselineBreakdown,
      `chat turn ${turn}: breakdown unchanged`,
    );
  }
});
