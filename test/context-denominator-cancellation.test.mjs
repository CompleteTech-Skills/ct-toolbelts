import assert from "node:assert/strict";
import test from "node:test";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";
import { breakdownContextCapacity } from "../packages/core/src/context-capacity-ledger.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const CAPACITY = 60_000;

const skill = (id, tokens) => ({ id, kind: "skill", tokens });
const tool = (id, tokens, definitionInContext = true) => ({
  id,
  kind: "tool",
  tokens,
  definitionInContext,
});

const startReport = (totalWindow, userSetting = null) => ({
  report: { totalWindow, freeSpace: null },
  userSetting,
});

const midMeasured = (
  freeSpace,
  userSetting = CAPACITY,
  totalWindow = null,
) => ({
  phase: "mid-session",
  report: { totalWindow, freeSpace },
  userSetting,
});

function expectedScore(itemCount, tokensUsed, contextCapacity, multiplier = 5) {
  const percentUsed = (tokensUsed / contextCapacity) * 100;
  const rawScore = (itemCount + multiplier * percentUsed) / 2;
  const tenths = Math.floor(rawScore * 10 + 0.5);
  const whole = Math.floor(tenths / 10);
  const frac = tenths % 10;
  const level =
    tenths >= 750
      ? "strong-warning"
      : tenths >= 500
        ? "slow-down"
        : tenths >= 250
          ? "warning"
          : "good";
  return {
    percentUsed,
    rawScore,
    display: frac === 0 ? `${whole}` : `${whole}.${frac}`,
    level,
  };
}

function assertMatchesLedgerAndScore(state, ledgerExpected, availableExpected) {
  assert.deepEqual(state.available, availableExpected);
  const ledger = breakdownContextCapacity(state);
  assert.deepEqual(ledger, ledgerExpected);

  const score = calculateLoadScore(toLoadScoreInput(state));
  assert.equal(score.contextCapacity, ledgerExpected.availableTokens);
  assert.equal(score.tokensUsed, ledgerExpected.current.residentTokens);
  return score;
}

function assertSameDisplayedScoreIfEqualLoad(left, right) {
  assert.equal(left.itemCount, right.itemCount);
  assert.equal(left.tokensUsed, right.tokensUsed);
  assert.equal(left.display, right.display);
  assert.equal(left.level, right.level);
  assert.equal(left.percentUsed, right.percentUsed);
  assert.equal(left.rawScore, right.rawScore);
}

test("offsetting free space and measured resident changes preserve available context across the full sequence", () => {
  // Step 0: fixed user estimate vs equivalent initial window
  const est0 = startContext(startReport(null, CAPACITY));
  const win0 = startContext(startReport(CAPACITY, null));

  const est0Score = assertMatchesLedgerAndScore(
    est0,
    {
      basis: "estimate",
      availableTokens: CAPACITY,
      freeSpaceTokens: null,
      measured: null,
      current: { residentTokens: 0, byKind: { skill: 0, tool: 0 } },
      sinceMeasurement: null,
    },
    { tokens: CAPACITY, basis: "user-setting", estimate: true },
  );
  const win0Score = assertMatchesLedgerAndScore(
    win0,
    {
      basis: "total-window",
      availableTokens: CAPACITY,
      freeSpaceTokens: null,
      measured: null,
      current: { residentTokens: 0, byKind: { skill: 0, tool: 0 } },
      sinceMeasurement: null,
    },
    { tokens: CAPACITY, basis: "total-window", estimate: false },
  );
  assertSameDisplayedScoreIfEqualLoad(est0Score, win0Score);
  assert.equal(est0Score.display, "0");

  // Step 1: load partially retained skill instructions, a resident tool, and a deferred tool
  const initialItems = [
    skill("guide", 4_000),
    tool("search", 3_000),
    tool("deferred", 2_000, false),
  ];
  const est1 = changeContext(
    est0,
    { type: "load", items: initialItems },
    midMeasured(null, CAPACITY),
  );
  const win1 = changeContext(
    win0,
    { type: "load", items: initialItems },
    {
      phase: "start",
      report: { totalWindow: CAPACITY, freeSpace: null },
      userSetting: null,
    },
  );

  const est1Score = assertMatchesLedgerAndScore(
    est1,
    {
      basis: "estimate",
      availableTokens: CAPACITY,
      freeSpaceTokens: null,
      measured: null,
      current: { residentTokens: 7_000, byKind: { skill: 4_000, tool: 3_000 } },
      sinceMeasurement: null,
    },
    { tokens: CAPACITY, basis: "user-setting", estimate: true },
  );
  const win1Score = assertMatchesLedgerAndScore(
    win1,
    {
      basis: "total-window",
      availableTokens: CAPACITY,
      freeSpaceTokens: null,
      measured: null,
      current: { residentTokens: 7_000, byKind: { skill: 4_000, tool: 3_000 } },
      sinceMeasurement: null,
    },
    { tokens: CAPACITY, basis: "total-window", estimate: false },
  );
  assertSameDisplayedScoreIfEqualLoad(est1Score, win1Score);
  assert.equal(est1Score.display, expectedScore(2, 7_000, CAPACITY).display);

  // Step 2: first supplied observation (freeSpace = 53_000, measured resident = 7_000 -> 60_000)
  // while expanding partially retained instructions from 4_000 to 6_000
  const obs2 = changeContext(
    est1,
    { type: "expand", items: [skill("guide", 6_000)] },
    midMeasured(53_000, CAPACITY),
  );
  const win2 = changeContext(
    win0,
    {
      type: "load",
      items: [
        skill("guide", 6_000),
        tool("search", 3_000),
        tool("deferred", 2_000, false),
      ],
    },
    {
      phase: "start",
      report: { totalWindow: CAPACITY, freeSpace: null },
      userSetting: null,
    },
  );

  const obs2Score = assertMatchesLedgerAndScore(
    obs2,
    {
      basis: "measurement",
      availableTokens: CAPACITY,
      freeSpaceTokens: 53_000,
      measured: {
        residentTokens: 7_000,
        byKind: { skill: 4_000, tool: 3_000 },
      },
      current: { residentTokens: 9_000, byKind: { skill: 6_000, tool: 3_000 } },
      sinceMeasurement: {
        additions: { skill: 0, tool: 0 },
        expansions: { skill: 2_000, tool: 0 },
        released: { skill: 0, tool: 0 },
      },
    },
    { tokens: CAPACITY, basis: "free-space", estimate: false },
  );
  const win2Score = calculateLoadScore(toLoadScoreInput(win2));
  assertSameDisplayedScoreIfEqualLoad(obs2Score, win2Score);
  assert.equal(obs2Score.display, "38.5");

  // Step 3: freeSpace drops by 2_000 (53_000 -> 51_000) and measured resident rises by 2_000 (7_000 -> 9_000)
  // while revealing the deferred tool definition (2_000)
  const obs3 = changeContext(
    obs2,
    { type: "expand", items: [tool("deferred", 2_000, true)] },
    midMeasured(51_000, CAPACITY),
  );
  const win3 = changeContext(
    win0,
    {
      type: "load",
      items: [
        skill("guide", 6_000),
        tool("search", 3_000),
        tool("deferred", 2_000, true),
      ],
    },
    {
      phase: "start",
      report: { totalWindow: CAPACITY, freeSpace: null },
      userSetting: null,
    },
  );

  const obs3Score = assertMatchesLedgerAndScore(
    obs3,
    {
      basis: "measurement",
      availableTokens: CAPACITY,
      freeSpaceTokens: 51_000,
      measured: {
        residentTokens: 9_000,
        byKind: { skill: 6_000, tool: 3_000 },
      },
      current: {
        residentTokens: 11_000,
        byKind: { skill: 6_000, tool: 5_000 },
      },
      sinceMeasurement: {
        additions: { skill: 0, tool: 2_000 },
        expansions: { skill: 0, tool: 0 },
        released: { skill: 0, tool: 0 },
      },
    },
    { tokens: CAPACITY, basis: "free-space", estimate: false },
  );
  const win3Score = calculateLoadScore(toLoadScoreInput(win3));
  assertSameDisplayedScoreIfEqualLoad(obs3Score, win3Score);
  assert.equal(obs3Score.display, expectedScore(3, 11_000, CAPACITY).display);

  // Step 4: freeSpace drops by 2_000 (51_000 -> 49_000) and measured resident rises by 2_000 (9_000 -> 11_000)
  // while unloading guide (retained) and releasing search after the measurement
  const obs4 = changeContext(
    obs3,
    { type: "unload", ids: ["guide", "search"], removedIds: ["search"] },
    midMeasured(49_000, CAPACITY),
  );
  const win4 = changeContext(
    win0,
    {
      type: "load",
      items: [skill("guide", 6_000), tool("deferred", 2_000, true)],
    },
    {
      phase: "start",
      report: { totalWindow: CAPACITY, freeSpace: null },
      userSetting: null,
    },
  );

  const obs4Score = assertMatchesLedgerAndScore(
    obs4,
    {
      basis: "measurement",
      availableTokens: CAPACITY,
      freeSpaceTokens: 49_000,
      measured: {
        residentTokens: 11_000,
        byKind: { skill: 6_000, tool: 5_000 },
      },
      current: { residentTokens: 8_000, byKind: { skill: 6_000, tool: 2_000 } },
      sinceMeasurement: {
        additions: { skill: 0, tool: 0 },
        expansions: { skill: 0, tool: 0 },
        released: { skill: 0, tool: 3_000 },
      },
    },
    { tokens: CAPACITY, basis: "free-space", estimate: false },
  );
  const win4Score = calculateLoadScore(toLoadScoreInput(win4));
  assertSameDisplayedScoreIfEqualLoad(obs4Score, win4Score);
  assert.equal(obs4Score.display, expectedScore(2, 8_000, CAPACITY).display);

  // Step 5: freeSpace rises by 3_000 (49_000 -> 52_000) and measured resident drops by 3_000 (11_000 -> 8_000)
  // with no load change
  const obs5 = changeContext(
    obs4,
    { type: "load", items: [] },
    midMeasured(52_000, CAPACITY),
  );

  const obs5Score = assertMatchesLedgerAndScore(
    obs5,
    {
      basis: "measurement",
      availableTokens: CAPACITY,
      freeSpaceTokens: 52_000,
      measured: {
        residentTokens: 8_000,
        byKind: { skill: 6_000, tool: 2_000 },
      },
      current: { residentTokens: 8_000, byKind: { skill: 6_000, tool: 2_000 } },
      sinceMeasurement: {
        additions: { skill: 0, tool: 0 },
        expansions: { skill: 0, tool: 0 },
        released: { skill: 0, tool: 0 },
      },
    },
    { tokens: CAPACITY, basis: "free-space", estimate: false },
  );
  assertSameDisplayedScoreIfEqualLoad(obs5Score, obs4Score);
  assertSameDisplayedScoreIfEqualLoad(obs5Score, win4Score);

  // Verify the sequence spans distinct item counts/tokens so score comparisons
  // are only performed at matched steps.
  assert.notEqual(obs2Score.itemCount, obs3Score.itemCount);
  assert.notEqual(obs3Score.tokensUsed, obs4Score.tokensUsed);

  // Chat-only step: no load change keeps the state and displayed score identical
  const afterChatSnapshot = structuredClone(obs5);
  const afterChatScore = calculateLoadScore(toLoadScoreInput(obs5));
  assert.deepEqual(obs5, afterChatSnapshot);
  assertSameDisplayedScoreIfEqualLoad(afterChatScore, obs5Score);
});

test("control: changing only one offset breaks cancellation and shifts the score", () => {
  const base = changeContext(
    startContext(startReport(CAPACITY, null)),
    {
      type: "load",
      items: [skill("guide", 6_000), tool("deferred", 2_000, true)],
    },
    midMeasured(52_000, CAPACITY),
    [skill("guide", 6_000), tool("deferred", 2_000, true)],
  );
  const baseScore = assertMatchesLedgerAndScore(
    base,
    {
      basis: "measurement",
      availableTokens: CAPACITY,
      freeSpaceTokens: 52_000,
      measured: {
        residentTokens: 8_000,
        byKind: { skill: 6_000, tool: 2_000 },
      },
      current: { residentTokens: 8_000, byKind: { skill: 6_000, tool: 2_000 } },
      sinceMeasurement: {
        additions: { skill: 0, tool: 0 },
        expansions: { skill: 0, tool: 0 },
        released: { skill: 0, tool: 0 },
      },
    },
    { tokens: CAPACITY, basis: "free-space", estimate: false },
  );

  // Only free space changes (-2_000); measured resident stays 8_000.
  const onlyFreeChanged = changeContext(
    base,
    { type: "load", items: [] },
    midMeasured(50_000, CAPACITY),
    [skill("guide", 6_000), tool("deferred", 2_000, true)],
  );
  const lowerCapacityScore = assertMatchesLedgerAndScore(
    onlyFreeChanged,
    {
      basis: "measurement",
      availableTokens: 58_000,
      freeSpaceTokens: 50_000,
      measured: {
        residentTokens: 8_000,
        byKind: { skill: 6_000, tool: 2_000 },
      },
      current: { residentTokens: 8_000, byKind: { skill: 6_000, tool: 2_000 } },
      sinceMeasurement: {
        additions: { skill: 0, tool: 0 },
        expansions: { skill: 0, tool: 0 },
        released: { skill: 0, tool: 0 },
      },
    },
    { tokens: 58_000, basis: "free-space", estimate: false },
  );
  assert.equal(lowerCapacityScore.itemCount, baseScore.itemCount);
  assert.equal(lowerCapacityScore.tokensUsed, baseScore.tokensUsed);
  assert.ok(lowerCapacityScore.rawScore > baseScore.rawScore);

  // Only measured resident changes (+3_000); free space stays 52_000.
  const onlyResidentChanged = changeContext(
    base,
    { type: "load", items: [] },
    midMeasured(52_000, CAPACITY),
    [
      skill("guide", 6_000),
      tool("search", 3_000),
      tool("deferred", 2_000, true),
    ],
  );
  const higherCapacityScore = assertMatchesLedgerAndScore(
    onlyResidentChanged,
    {
      basis: "measurement",
      availableTokens: 63_000,
      freeSpaceTokens: 52_000,
      measured: {
        residentTokens: 11_000,
        byKind: { skill: 6_000, tool: 5_000 },
      },
      current: { residentTokens: 8_000, byKind: { skill: 6_000, tool: 2_000 } },
      sinceMeasurement: {
        additions: { skill: 0, tool: 0 },
        expansions: { skill: 0, tool: 0 },
        released: { skill: 0, tool: 3_000 },
      },
    },
    { tokens: 63_000, basis: "free-space", estimate: false },
  );
  assert.equal(higherCapacityScore.itemCount, baseScore.itemCount);
  assert.equal(higherCapacityScore.tokensUsed, baseScore.tokensUsed);
  assert.ok(higherCapacityScore.rawScore < baseScore.rawScore);
});

test("estimate labels follow the actual capacity basis at each transition", () => {
  const userStart = startContext(startReport(null, CAPACITY));
  assert.deepEqual(userStart.available, {
    tokens: CAPACITY,
    basis: "user-setting",
    estimate: true,
  });
  assert.equal(breakdownContextCapacity(userStart).basis, "estimate");

  const windowStart = startContext(startReport(CAPACITY, CAPACITY));
  assert.deepEqual(windowStart.available, {
    tokens: CAPACITY,
    basis: "total-window",
    estimate: false,
  });
  assert.equal(breakdownContextCapacity(windowStart).basis, "total-window");

  const freeMeasured = changeContext(
    userStart,
    { type: "load", items: [skill("guide", 4_000)] },
    midMeasured(60_000, CAPACITY, CAPACITY),
  );
  assert.deepEqual(freeMeasured.available, {
    tokens: 60_000,
    basis: "free-space",
    estimate: false,
  });
  assert.equal(breakdownContextCapacity(freeMeasured).basis, "measurement");

  const totalFallback = changeContext(
    freeMeasured,
    { type: "load", items: [] },
    midMeasured(null, CAPACITY, CAPACITY),
  );
  assert.deepEqual(totalFallback.available, {
    tokens: CAPACITY,
    basis: "total-window",
    estimate: true,
  });
  assert.equal(breakdownContextCapacity(totalFallback).basis, "total-window");

  const userFallback = changeContext(
    totalFallback,
    { type: "load", items: [] },
    midMeasured(null, CAPACITY, null),
  );
  assert.deepEqual(userFallback.available, {
    tokens: CAPACITY,
    basis: "user-setting",
    estimate: true,
  });
  assert.equal(breakdownContextCapacity(userFallback).basis, "estimate");

  const unknownFallback = changeContext(
    userFallback,
    { type: "load", items: [] },
    midMeasured(null, null, null),
  );
  assert.deepEqual(unknownFallback.available, {
    tokens: null,
    basis: "unknown",
    estimate: true,
  });
  assert.equal(breakdownContextCapacity(unknownFallback).basis, "unknown");
});
