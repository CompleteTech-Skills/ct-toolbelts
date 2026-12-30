import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  changeContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";

function summarizeInput(input) {
  const presentItems = input.items.filter(
    (item) =>
      item.inContext !== false &&
      (item.loaded || item.resident || item.inContext) &&
      !(item.kind === "tool" && item.definitionInContext === false),
  );
  const residentItems = input.items.filter(
    (item) =>
      item.resident &&
      (presentItems.includes(item) || item.residentTokens !== undefined),
  );
  return {
    freeContext: input.freeContext ?? null,
    totalContext: input.totalContext ?? null,
    presentCount: presentItems.length,
    presentTokens: presentItems.reduce((sum, item) => sum + item.tokens, 0),
    residentCount: residentItems.length,
    residentTokens: residentItems.reduce(
      (sum, item) => sum + (item.residentTokens ?? item.tokens),
      0,
    ),
  };
}

function makeInitialState() {
  const skill = { id: "skill-1", kind: "skill", tokens: 200 };
  const ordinaryTool = { id: "tool-1", kind: "tool", tokens: 400 };
  const deferredTool = {
    id: "tool-deferred",
    kind: "tool",
    tokens: 600,
    definitionInContext: false,
  };
  const residentSnapshot = [
    { ...skill },
    { ...ordinaryTool },
    { ...deferredTool },
  ];
  const observation = {
    phase: "mid-session",
    report: { totalWindow: 100_000, freeSpace: 50_000 },
    userSetting: null,
  };
  const state = {
    available: { tokens: 50_600, basis: "free-space", estimate: false },
    items: [{ ...skill }, { ...ordinaryTool }, { ...deferredTool }],
    measurement: {
      freeSpace: 50_000,
      residentItems: [
        { id: skill.id, kind: skill.kind, tokens: skill.tokens },
        {
          id: ordinaryTool.id,
          kind: ordinaryTool.kind,
          tokens: ordinaryTool.tokens,
        },
      ],
    },
  };
  return { state, residentSnapshot, observation };
}

test("batch load matches sequential expand, reveal, and add against one measurement", () => {
  const { state, residentSnapshot, observation } = makeInitialState();
  const stateBefore = structuredClone(state);
  const snapshotBefore = structuredClone(residentSnapshot);

  const expandedSkill = { id: "skill-1", kind: "skill", tokens: 800 };
  const revealedTool = {
    id: "tool-deferred",
    kind: "tool",
    tokens: 600,
    definitionInContext: true,
  };
  const addedTool = { id: "tool-2", kind: "tool", tokens: 300 };

  const batched = changeContext(
    state,
    { type: "load", items: [expandedSkill, revealedTool, addedTool] },
    observation,
    residentSnapshot,
  );

  let sequential = state;
  sequential = changeContext(
    sequential,
    { type: "expand", items: [expandedSkill] },
    observation,
    residentSnapshot,
  );
  sequential = changeContext(
    sequential,
    { type: "expand", items: [revealedTool] },
    observation,
    residentSnapshot,
  );
  sequential = changeContext(
    sequential,
    { type: "load", items: [addedTool] },
    observation,
    residentSnapshot,
  );

  assert.deepEqual(state, stateBefore);
  assert.deepEqual(residentSnapshot, snapshotBefore);

  assert.deepEqual(batched.available, {
    tokens: 50_600,
    basis: "free-space",
    estimate: false,
  });
  assert.deepEqual(sequential.available, batched.available);
  assert.deepEqual(sequential.measurement, batched.measurement);

  const batchedInput = toLoadScoreInput(batched);
  const sequentialInput = toLoadScoreInput(sequential);
  assert.deepEqual(sequentialInput, batchedInput);
  assert.deepEqual(summarizeInput(sequentialInput), {
    freeContext: 50_000,
    totalContext: null,
    presentCount: 4,
    presentTokens: 2100,
    residentCount: 2,
    residentTokens: 600,
  });
  assert.deepEqual(
    summarizeInput(sequentialInput),
    summarizeInput(batchedInput),
  );

  const batchedScore = calculateLoadScore(batchedInput);
  const sequentialScore = calculateLoadScore(sequentialInput);
  assert.deepEqual(sequentialScore, batchedScore);
  assert.equal(batchedScore.itemCount, 4);
  assert.equal(batchedScore.tokensUsed, 2100);
  assert.equal(batchedScore.contextCapacity, 50_600);
});

test("grouped removal leaving one item matches sequential removals against one measurement", () => {
  const { state, residentSnapshot, observation } = makeInitialState();
  const expanded = changeContext(
    state,
    {
      type: "load",
      items: [
        { id: "skill-1", kind: "skill", tokens: 800 },
        {
          id: "tool-deferred",
          kind: "tool",
          tokens: 600,
          definitionInContext: true,
        },
        { id: "tool-2", kind: "tool", tokens: 300 },
      ],
    },
    observation,
    residentSnapshot,
  );

  const idsToRemove = ["skill-1", "tool-deferred", "tool-2"];

  const batched = changeContext(
    expanded,
    { type: "unload", ids: idsToRemove, removedIds: idsToRemove },
    observation,
    residentSnapshot,
  );

  let sequential = expanded;
  for (const id of idsToRemove) {
    sequential = changeContext(
      sequential,
      { type: "unload", ids: [id], removedIds: [id] },
      observation,
      residentSnapshot,
    );
  }

  assert.deepEqual(batched.items, [
    { id: "tool-1", kind: "tool", tokens: 400 },
  ]);
  assert.deepEqual(sequential.items, batched.items);
  assert.deepEqual(batched.available, {
    tokens: 50_600,
    basis: "free-space",
    estimate: false,
  });
  assert.deepEqual(sequential.available, batched.available);
  assert.deepEqual(sequential.measurement, batched.measurement);

  const batchedInput = toLoadScoreInput(batched);
  const sequentialInput = toLoadScoreInput(sequential);
  assert.deepEqual(sequentialInput, batchedInput);
  assert.deepEqual(summarizeInput(sequentialInput), {
    freeContext: 50_000,
    totalContext: null,
    presentCount: 1,
    presentTokens: 400,
    residentCount: 2,
    residentTokens: 600,
  });
  assert.deepEqual(
    summarizeInput(sequentialInput),
    summarizeInput(batchedInput),
  );

  const batchedScore = calculateLoadScore(batchedInput);
  const sequentialScore = calculateLoadScore(sequentialInput);
  assert.deepEqual(sequentialScore, batchedScore);
  assert.equal(batchedScore.itemCount, 1);
  assert.equal(batchedScore.tokensUsed, 400);
  assert.equal(batchedScore.contextCapacity, 50_600);
});

test("genuinely new measurement diverges as control and reports basis and estimate flags", () => {
  const { state, residentSnapshot, observation } = makeInitialState();
  const changes = [
    { id: "skill-1", kind: "skill", tokens: 800 },
    {
      id: "tool-deferred",
      kind: "tool",
      tokens: 600,
      definitionInContext: true,
    },
    { id: "tool-2", kind: "tool", tokens: 300 },
  ];

  const singleMeasurement = changeContext(
    state,
    { type: "load", items: changes },
    observation,
    residentSnapshot,
  );

  // Control: new measurement taken after the items entered context with lower free space.
  const newSnapshot = [
    { id: "skill-1", kind: "skill", tokens: 800 },
    { id: "tool-1", kind: "tool", tokens: 400 },
    {
      id: "tool-deferred",
      kind: "tool",
      tokens: 600,
      definitionInContext: true,
    },
    { id: "tool-2", kind: "tool", tokens: 300 },
  ];
  const newObservation = {
    phase: "mid-session",
    report: { totalWindow: 100_000, freeSpace: 45_000 },
    userSetting: null,
  };
  const remeasured = changeContext(
    singleMeasurement,
    { type: "load", items: [] },
    newObservation,
    newSnapshot,
  );

  assert.deepEqual(remeasured.available, {
    tokens: 47_100,
    basis: "free-space",
    estimate: false,
  });
  assert.notEqual(
    remeasured.available.tokens,
    singleMeasurement.available.tokens,
  );

  const singleScore = calculateLoadScore(toLoadScoreInput(singleMeasurement));
  const remeasuredScore = calculateLoadScore(toLoadScoreInput(remeasured));
  assert.equal(remeasuredScore.tokensUsed, singleScore.tokensUsed);
  assert.equal(remeasuredScore.itemCount, singleScore.itemCount);
  assert.equal(remeasuredScore.contextCapacity, 47_100);
  assert.notEqual(remeasuredScore.rawScore, singleScore.rawScore);

  const totalWindowFallback = changeContext(
    remeasured,
    { type: "load", items: [] },
    {
      phase: "mid-session",
      report: { totalWindow: 100_000, freeSpace: null },
      userSetting: 80_000,
    },
  );
  assert.deepEqual(totalWindowFallback.available, {
    tokens: 100_000,
    basis: "total-window",
    estimate: true,
  });

  const userSettingFallback = changeContext(
    remeasured,
    { type: "load", items: [] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: null },
      userSetting: 80_000,
    },
  );
  assert.deepEqual(userSettingFallback.available, {
    tokens: 80_000,
    basis: "user-setting",
    estimate: true,
  });

  const unknownFallback = changeContext(
    remeasured,
    { type: "load", items: [] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: null },
      userSetting: null,
    },
  );
  assert.deepEqual(unknownFallback.available, {
    tokens: null,
    basis: "unknown",
    estimate: true,
  });
});
