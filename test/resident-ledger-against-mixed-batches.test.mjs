import assert from "node:assert/strict";
import test from "node:test";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";
import { breakdownContextCapacity } from "../packages/core/src/context-capacity-ledger.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateLoadScoreMixedSequence } from "../packages/core/src/score-mixed-sequence.ts";

const measured = {
  phase: "mid-session",
  report: { totalWindow: 2_000, freeSpace: 1_000 },
  userSetting: null,
};

const initialInventory = [
  { id: "skill:growing", kind: "skill", tokens: 100 },
  { id: "tool:departing", kind: "tool", tokens: 40 },
  { id: "skill:fixed-a", kind: "skill", tokens: 10 },
  { id: "tool:fixed-b", kind: "tool", tokens: 20 },
];

function kindTotals(inventory) {
  return inventory.reduce(
    (totals, item) => {
      totals[item.kind] += item.tokens;
      return totals;
    },
    { skill: 0, tool: 0 },
  );
}

function assertLedger(state, inventory, measuredTotals, changeTotals) {
  const ledger = breakdownContextCapacity(state);
  const current = kindTotals(inventory);
  const measuredTokens = measuredTotals.skill + measuredTotals.tool;
  assert.equal(ledger.basis, "measurement");
  assert.equal(
    ledger.availableTokens,
    measured.report.freeSpace + measuredTokens,
  );
  assert.deepEqual(ledger.measured.byKind, measuredTotals);
  assert.equal(ledger.measured.residentTokens, measuredTokens);
  assert.deepEqual(ledger.current.byKind, current);
  assert.equal(ledger.current.residentTokens, current.skill + current.tool);
  assert.deepEqual(ledger.sinceMeasurement, changeTotals);
}

function loadItem(item, resident, residentTokens = item.tokens) {
  return {
    kind: item.kind,
    tokens: item.tokens,
    loaded: true,
    ...(resident ? { resident: true, residentTokens } : {}),
  };
}

test("resident ledger agrees with mixed batches through growth, unload, clear, and reveal", () => {
  const contextMeasurement = {
    report: measured.report,
    userSetting: measured.userSetting,
  };
  let state = startContext(contextMeasurement);
  state = changeContext(
    state,
    { type: "load", items: initialInventory },
    measured,
    initialInventory,
  );

  const fixedItems = initialInventory.slice(2);
  const movingItems = initialInventory.slice(0, 2);
  const allListedInitial = initialInventory.map((item) => ({
    key: item.id,
    item: loadItem(item, true),
  }));
  const fixedSubset = {
    residentCount: fixedItems.length,
    residentTokens: fixedItems.reduce((sum, item) => sum + item.tokens, 0),
  };
  const omittedFixedInitial = movingItems.map((item) => ({
    key: item.id,
    item: loadItem(item, true),
  }));

  const batches = [
    {
      changes: [
        {
          key: "skill:growing",
          item: loadItem({ ...movingItems[0], tokens: 140 }, true, 100),
        },
      ],
      removals: ["tool:departing"],
    },
    { clears: ["tool:departing"] },
    {
      additions: [
        {
          key: "tool:new-visible",
          item: loadItem({ kind: "tool", tokens: 40 }, false),
        },
      ],
    },
  ];
  const fullyListed = calculateLoadScoreMixedSequence({
    initial: { freeContext: 1_000 },
    items: allListedInitial,
    batches,
  });
  const fixedOmitted = calculateLoadScoreMixedSequence({
    initial: { freeContext: 1_000, ...fixedSubset },
    items: omittedFixedInitial,
    batches,
  });

  const expected = [
    {
      inventory: [
        { id: "skill:growing", kind: "skill", tokens: 140 },
        { id: "tool:departing", kind: "tool", tokens: 40 },
        ...fixedItems,
      ],
      measuredTotals: { skill: 110, tool: 60 },
      changes: {
        additions: { skill: 0, tool: 0 },
        expansions: { skill: 40, tool: 0 },
        released: { skill: 0, tool: 0 },
      },
      scoreTokens: 210,
      scoreCount: 4,
    },
    {
      inventory: [
        { id: "skill:growing", kind: "skill", tokens: 140 },
        ...fixedItems,
      ],
      measuredTotals: { skill: 110, tool: 60 },
      changes: {
        additions: { skill: 0, tool: 0 },
        expansions: { skill: 40, tool: 0 },
        released: { skill: 0, tool: 40 },
      },
      scoreTokens: 170,
      scoreCount: 3,
    },
    {
      inventory: [
        { id: "skill:growing", kind: "skill", tokens: 140 },
        { id: "tool:new-visible", kind: "tool", tokens: 40 },
        ...fixedItems,
      ],
      measuredTotals: { skill: 110, tool: 60 },
      changes: {
        additions: { skill: 0, tool: 40 },
        expansions: { skill: 40, tool: 0 },
        released: { skill: 0, tool: 40 },
      },
      scoreTokens: 210,
      scoreCount: 4,
    },
  ];

  assertLedger(
    state,
    initialInventory,
    { skill: 110, tool: 60 },
    {
      additions: { skill: 0, tool: 0 },
      expansions: { skill: 0, tool: 0 },
      released: { skill: 0, tool: 0 },
    },
  );
  const mixedScores = [fullyListed.initial];
  const omittedScores = [fixedOmitted.initial];
  for (let index = 0; index < batches.length; index += 1) {
    const batch = batches[index];
    if (index === 0) {
      state = changeContext(
        state,
        { type: "expand", items: [{ ...movingItems[0], tokens: 140 }] },
        measured,
        initialInventory,
      );
      state = changeContext(
        state,
        { type: "unload", ids: ["tool:departing"] },
        measured,
        initialInventory,
      );
    } else if (index === 1) {
      state = changeContext(
        state,
        {
          type: "unload",
          ids: ["tool:departing"],
          removedIds: ["tool:departing"],
        },
        measured,
        initialInventory,
      );
    } else {
      state = changeContext(
        state,
        {
          type: "load",
          items: [{ id: "tool:new-visible", kind: "tool", tokens: 40 }],
        },
        measured,
        initialInventory,
      );
    }
    assertLedger(
      state,
      expected[index].inventory,
      expected[index].measuredTotals,
      expected[index].changes,
    );

    const contextScore = calculateLoadScore(toLoadScoreInput(state));
    const fullyListedScore = fullyListed.steps[index].score;
    const omittedScore = fixedOmitted.steps[index].score;
    assert.deepEqual(fullyListedScore, contextScore);
    assert.deepEqual(omittedScore, contextScore);
    mixedScores.push(fullyListedScore);
    omittedScores.push(omittedScore);
    assert.equal(fullyListedScore.contextCapacity, 1_170);
    assert.equal(omittedScore.contextCapacity, 1_170);
    assert.equal(fullyListedScore.tokensUsed, contextScore.tokensUsed);
    assert.equal(omittedScore.tokensUsed, contextScore.tokensUsed);
    assert.equal(fullyListedScore.itemCount, contextScore.itemCount);
    assert.equal(contextScore.tokensUsed, expected[index].scoreTokens);
    assert.equal(contextScore.itemCount, expected[index].scoreCount);
  }

  assert.deepEqual(mixedScores, omittedScores);
  assert.equal(mixedScores[0].tokensUsed, 170);
  assert.equal(mixedScores[0].itemCount, 4);
  assert.equal(mixedScores[2].tokensUsed, 170);
  assert.equal(mixedScores[2].itemCount, 3);
  assert.equal(mixedScores[3].tokensUsed, 210);
  assert.equal(mixedScores[3].itemCount, 4);
  // Initial occupancy and post-clear occupancy are equal, with different
  // visible item counts after accounting for retained versus cleared text.
  assert.equal(mixedScores[0].tokensUsed, mixedScores[2].tokensUsed);
  assert.notEqual(mixedScores[0].itemCount, mixedScores[2].itemCount);
  // The retained tool and its replacement yield equal count and tokens, while
  // ledger attribution shows measured resident occupancy becoming new usage.
  assert.equal(mixedScores[1].itemCount, mixedScores[3].itemCount);
  assert.equal(mixedScores[1].tokensUsed, mixedScores[3].tokensUsed);
  assert.deepEqual(fullyListed.steps[0].score, fixedOmitted.steps[0].score);
});
