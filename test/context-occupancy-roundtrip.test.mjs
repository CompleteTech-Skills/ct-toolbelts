import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateLoadScore,
  calculateResidentTokenTotal,
} from "../packages/core/src/load-score.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";

const FIXED_CAPACITY = 10_000;

const freeSpaceFor = (capacity, occupiedTokens) => {
  const free = capacity - occupiedTokens;
  assert.ok(free >= 0, "occupied tokens must not exceed fixed capacity");
  return free;
};

const totalWindow = (tokens) => ({
  report: { totalWindow: tokens, freeSpace: null },
  userSetting: null,
});

const userSettingWindow = (tokens) => ({
  report: { totalWindow: null, freeSpace: null },
  userSetting: tokens,
});

const midSessionFreeSpace = (freeSpace, window = FIXED_CAPACITY) => ({
  phase: "mid-session",
  report: { totalWindow: window, freeSpace },
  userSetting: null,
});

const reportedSnapshot = (items) => ({
  basis: "reported",
  items,
});

const sumTokens = (items) => items.reduce((sum, item) => sum + item.tokens, 0);

const textForTokens = (char, tokens) => char.repeat(tokens * 4);

test("reported occupancy roundtrip matches across measured and unmeasured paths", () => {
  const initialItems = [
    { kind: "skill", name: "alpha", tokens: 200, loaded: true, resident: true },
    { kind: "skill", name: "beta", tokens: 300, loaded: true, resident: true },
    {
      kind: "skill",
      name: "gamma",
      tokens: 150,
      loaded: false,
      inContext: true,
      resident: true,
    },
  ];
  const expandedItems = [
    {
      kind: "skill",
      name: "alpha",
      tokens: 700,
      loaded: true,
      resident: true,
      residentTokens: 200,
    },
    {
      kind: "skill",
      name: "beta",
      tokens: 550,
      loaded: true,
      resident: true,
      residentTokens: 300,
    },
    {
      kind: "skill",
      name: "gamma",
      tokens: 150,
      loaded: false,
      inContext: true,
      resident: true,
      residentTokens: 150,
    },
  ];
  const finalItems = [
    {
      kind: "skill",
      name: "alpha",
      tokens: 250,
      loaded: true,
      resident: true,
      residentTokens: 700,
    },
    {
      kind: "skill",
      name: "beta",
      tokens: 550,
      loaded: true,
      resident: true,
      residentTokens: 550,
    },
    {
      kind: "skill",
      name: "gamma",
      tokens: 150,
      loaded: false,
      inContext: true,
      resident: true,
      residentTokens: 150,
    },
  ];

  // Path A: fresh free-space measurement between each change, derived independently.
  const initialFree = freeSpaceFor(FIXED_CAPACITY, sumTokens(initialItems));
  const expandedFree = freeSpaceFor(FIXED_CAPACITY, sumTokens(expandedItems));

  const pathAStart = startUsageContext(totalWindow(FIXED_CAPACITY));
  const pathAInitial = applyUsageContext(
    pathAStart,
    reportedSnapshot(initialItems),
    midSessionFreeSpace(initialFree),
  );
  const pathAExpanded = applyUsageContext(
    pathAInitial,
    reportedSnapshot(expandedItems),
    midSessionFreeSpace(initialFree),
  );
  const pathAFinal = applyUsageContext(
    pathAExpanded,
    reportedSnapshot(finalItems),
    midSessionFreeSpace(expandedFree),
  );

  // Path B: user-setting start, no free-space measurement between changes.
  const pathBStart = startUsageContext(userSettingWindow(FIXED_CAPACITY));
  const pathBInitial = applyUsageContext(
    pathBStart,
    reportedSnapshot(initialItems),
  );
  const pathBExpanded = applyUsageContext(
    pathBInitial,
    reportedSnapshot(expandedItems),
  );
  const pathBFinal = applyUsageContext(
    pathBExpanded,
    reportedSnapshot(finalItems),
  );

  const scoreA = calculateLoadScore(pathAFinal.scoreInput);
  const scoreB = calculateLoadScore(pathBFinal.scoreInput);

  assert.deepEqual(scoreA, scoreB);
  assert.equal(scoreA.itemCount, 3);
  assert.equal(scoreA.tokensUsed, 950);
  assert.equal(scoreA.contextCapacity, FIXED_CAPACITY);
  assert.equal(scoreA.percentUsed, 9.5);
  assert.equal(scoreA.display, "25.3");
  assert.equal(scoreA.level, "warning");

  // Resident tokens are counted once on the measured path.
  assert.equal(
    calculateResidentTokenTotal(pathAFinal.scoreInput),
    sumTokens(expandedItems),
  );
  assert.equal(pathAFinal.context.measurement.freeSpace, expandedFree);
  assert.equal(pathAFinal.context.measurement.residentItems.length, 3);
  assert.equal(
    pathAFinal.context.available.tokens,
    expandedFree + calculateResidentTokenTotal(pathAFinal.scoreInput),
  );

  // Retained unloaded item stays in context and counted once on both paths.
  const gammaId = usageItemId({ kind: "skill", name: "gamma" });
  for (const state of [pathAFinal, pathBFinal]) {
    assert.equal(
      state.context.items.filter((item) => item.id === gammaId).length,
      1,
    );
    const gammaBridged = state.items.find((item) => item.id === gammaId);
    assert.equal(gammaBridged.loaded, false);
    assert.equal(gammaBridged.inContext, true);
    assert.equal(gammaBridged.tokens, 150);
  }

  // Estimate labels stay distinct: measured path is exact, user-setting path is estimated.
  const reportA = getScoreInput(pathAFinal);
  const reportB = getScoreInput(pathBFinal);
  assert.equal(reportA.contextBasis, "free-space");
  assert.equal(reportA.contextEstimate, false);
  assert.equal(reportA.usageEstimate, false);
  assert.equal(reportA.estimate, false);

  assert.equal(reportB.contextBasis, "user-setting");
  assert.equal(reportB.contextEstimate, true);
  assert.equal(reportB.usageEstimate, false);
  assert.equal(reportB.estimate, true);
});

test("user-setting path clears context estimate once given a final free-space reading", () => {
  const initialItems = [
    { kind: "skill", name: "alpha", tokens: 200, loaded: true, resident: true },
    { kind: "skill", name: "beta", tokens: 300, loaded: true, resident: true },
    {
      kind: "skill",
      name: "gamma",
      tokens: 150,
      loaded: false,
      inContext: true,
      resident: true,
    },
  ];
  const expandedItems = [
    {
      kind: "skill",
      name: "alpha",
      tokens: 700,
      loaded: true,
      resident: true,
      residentTokens: 200,
    },
    {
      kind: "skill",
      name: "beta",
      tokens: 550,
      loaded: true,
      resident: true,
      residentTokens: 300,
    },
    {
      kind: "skill",
      name: "gamma",
      tokens: 150,
      loaded: false,
      inContext: true,
      resident: true,
      residentTokens: 150,
    },
  ];
  const finalItems = [
    {
      kind: "skill",
      name: "alpha",
      tokens: 250,
      loaded: true,
      resident: true,
      residentTokens: 700,
    },
    {
      kind: "skill",
      name: "beta",
      tokens: 550,
      loaded: true,
      resident: true,
      residentTokens: 550,
    },
    {
      kind: "skill",
      name: "gamma",
      tokens: 150,
      loaded: false,
      inContext: true,
      resident: true,
      residentTokens: 150,
    },
  ];

  const expandedFree = freeSpaceFor(FIXED_CAPACITY, sumTokens(expandedItems));

  const pathBStart = startUsageContext(userSettingWindow(FIXED_CAPACITY));
  const pathBInitial = applyUsageContext(
    pathBStart,
    reportedSnapshot(initialItems),
  );
  assert.equal(pathBInitial.contextBasis, "user-setting");
  assert.equal(pathBInitial.contextEstimate, true);
  assert.equal(pathBInitial.estimate, true);

  const pathBExpanded = applyUsageContext(
    pathBInitial,
    reportedSnapshot(expandedItems),
  );
  assert.equal(pathBExpanded.contextEstimate, true);
  assert.equal(pathBExpanded.estimate, true);

  const pathBMeasured = applyUsageContext(
    pathBExpanded,
    reportedSnapshot(finalItems),
    midSessionFreeSpace(expandedFree, null),
  );

  const score = calculateLoadScore(pathBMeasured.scoreInput);
  assert.equal(score.itemCount, 3);
  assert.equal(score.tokensUsed, 950);
  assert.equal(score.contextCapacity, FIXED_CAPACITY);
  assert.equal(score.display, "25.3");
  assert.equal(score.level, "warning");
  assert.equal(
    calculateResidentTokenTotal(pathBMeasured.scoreInput),
    sumTokens(expandedItems),
  );
  assert.equal(pathBMeasured.contextBasis, "free-space");
  assert.equal(pathBMeasured.contextEstimate, false);
  assert.equal(pathBMeasured.estimate, false);
});

test("estimated event roundtrip keeps usage estimate label and equal scores across paths", () => {
  const initialEvents = [
    {
      kind: "skill",
      name: "alpha",
      event: "loaded",
      text: textForTokens("a", 200),
      resident: true,
    },
    {
      kind: "skill",
      name: "beta",
      event: "loaded",
      text: textForTokens("b", 300),
      resident: true,
    },
    {
      kind: "skill",
      name: "gamma",
      event: "loaded",
      text: textForTokens("g", 150),
      resident: true,
    },
    { kind: "skill", name: "gamma", event: "unloaded" },
  ];
  const expandedEvents = [
    ...initialEvents,
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: textForTokens("A", 500),
    },
    {
      kind: "skill",
      name: "beta",
      event: "instructions-read",
      text: textForTokens("B", 250),
    },
  ];
  const finalEvents = [
    ...expandedEvents,
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: textForTokens("c", 250),
      textMode: "current",
    },
  ];

  const initialFree = freeSpaceFor(FIXED_CAPACITY, 200 + 300 + 150);
  const expandedFree = freeSpaceFor(FIXED_CAPACITY, 700 + 550 + 150);

  // Path A: fresh free-space measurement between changes.
  const pathAStart = startUsageContext(totalWindow(FIXED_CAPACITY));
  const pathAInitial = applyUsageContext(
    pathAStart,
    { events: initialEvents },
    midSessionFreeSpace(initialFree),
  );
  const pathAExpanded = applyUsageContext(
    pathAInitial,
    { events: expandedEvents },
    midSessionFreeSpace(initialFree),
  );
  const pathAFinal = applyUsageContext(
    pathAExpanded,
    { events: finalEvents },
    midSessionFreeSpace(expandedFree),
  );

  // Path B: user-setting initially, no free-space measurement between changes.
  const pathBStart = startUsageContext(userSettingWindow(FIXED_CAPACITY));
  const pathBInitial = applyUsageContext(pathBStart, { events: initialEvents });
  const pathBExpanded = applyUsageContext(pathBInitial, {
    events: expandedEvents,
  });
  const pathBFinal = applyUsageContext(pathBExpanded, { events: finalEvents });

  const scoreA = calculateLoadScore(pathAFinal.scoreInput);
  const scoreB = calculateLoadScore(pathBFinal.scoreInput);

  assert.deepEqual(scoreA, scoreB);
  assert.equal(scoreA.itemCount, 3);
  assert.equal(scoreA.tokensUsed, 950);
  assert.equal(scoreA.contextCapacity, FIXED_CAPACITY);
  assert.equal(calculateResidentTokenTotal(pathAFinal.scoreInput), 1_400);

  // Estimated usage remains labelled as an estimate on both paths,
  // while contextEstimate reflects whether free-space was measured.
  assert.equal(pathAFinal.contextBasis, "free-space");
  assert.equal(pathAFinal.contextEstimate, false);
  assert.equal(pathAFinal.usageEstimate, true);
  assert.equal(pathAFinal.estimate, true);

  assert.equal(pathBFinal.contextBasis, "user-setting");
  assert.equal(pathBFinal.contextEstimate, true);
  assert.equal(pathBFinal.usageEstimate, true);
  assert.equal(pathBFinal.estimate, true);
});

test("rejects unmeasured mid-session changes after a free-space reading without mutating state", () => {
  const initialItems = [
    { kind: "skill", name: "alpha", tokens: 200, loaded: true, resident: true },
    { kind: "skill", name: "beta", tokens: 300, loaded: true, resident: true },
  ];
  const expandedItems = [
    {
      kind: "skill",
      name: "alpha",
      tokens: 700,
      loaded: true,
      resident: true,
      residentTokens: 200,
    },
    {
      kind: "skill",
      name: "beta",
      tokens: 550,
      loaded: true,
      resident: true,
      residentTokens: 300,
    },
  ];

  const start = startUsageContext(totalWindow(FIXED_CAPACITY));
  const measured = applyUsageContext(
    start,
    reportedSnapshot(initialItems),
    midSessionFreeSpace(freeSpaceFor(FIXED_CAPACITY, sumTokens(initialItems))),
  );
  const before = structuredClone(measured);

  assert.throws(
    () => applyUsageContext(measured, reportedSnapshot(expandedItems)),
    /fresh measurement/,
  );
  assert.deepEqual(measured, before);

  // Chat growth alone (smaller freeSpace with unchanged items) does not alter score or state.
  const chatOnly = applyUsageContext(
    measured,
    reportedSnapshot(initialItems),
    midSessionFreeSpace(
      freeSpaceFor(FIXED_CAPACITY, sumTokens(initialItems) + 2_000),
    ),
  );
  assert.equal(chatOnly, measured);
  assert.deepEqual(
    calculateLoadScore(chatOnly.scoreInput),
    calculateLoadScore(measured.scoreInput),
  );
});
