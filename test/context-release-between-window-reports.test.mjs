import test from "node:test";
import assert from "node:assert/strict";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
  updateUsageContextSetting,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";
import {
  calculateLoadScore,
  calculateResidentTokenTotal,
} from "../packages/core/src/load-score.ts";

const TOTAL_WINDOW = 100_000;
const FIRST_FREE_SPACE = 49_000;
const SKILL_INITIAL = 400;
const SKILL_EXPANDED = 1_000;
const REMOVED_TOOL_TOKENS = 600;
const DEFERRED_TOOL_TOKENS = 500;
const EXPECTED_CAPACITY =
  FIRST_FREE_SPACE + SKILL_INITIAL + REMOVED_TOOL_TOKENS; // 50_000
const REBASED_FREE_SPACE =
  EXPECTED_CAPACITY - (SKILL_EXPANDED + DEFERRED_TOOL_TOKENS); // 48_500

const SKILL_NAME = "guide-skill";
const SERVER_ID = "fixture-server";
const REMOVED_TOOL_NAME = "leaving-tool";
const DEFERRED_TOOL_NAME = "later-tool";

const SKILL_ID = usageItemId({ kind: "skill", name: SKILL_NAME });
const REMOVED_TOOL_ID = usageItemId({
  kind: "tool",
  serverId: SERVER_ID,
  name: REMOVED_TOOL_NAME,
});
const DEFERRED_TOOL_ID = usageItemId({
  kind: "tool",
  serverId: SERVER_ID,
  name: DEFERRED_TOOL_NAME,
});

const startReport = (totalWindow, userSetting = null) => ({
  report: { totalWindow, freeSpace: null },
  userSetting,
});

const atStart = (totalWindow, userSetting = null) => ({
  phase: "start",
  report: { totalWindow, freeSpace: null },
  userSetting,
});

const midSession = (
  freeSpace,
  totalWindow = TOTAL_WINDOW,
  userSetting = null,
) => ({
  phase: "mid-session",
  report: { totalWindow, freeSpace },
  userSetting,
});

const missingReading = (userSetting = null, phase = "mid-session") => ({
  phase,
  report: { totalWindow: null, freeSpace: null },
  userSetting,
});

const ctxSkill = (tokens) => ({ id: SKILL_ID, kind: "skill", tokens });
const ctxTool = (id, tokens, extra = {}) => ({
  id,
  kind: "tool",
  tokens,
  ...extra,
});

const usageSkill = (tokens, extra = {}) => ({
  kind: "skill",
  name: SKILL_NAME,
  tokens,
  loaded: true,
  resident: true,
  ...extra,
});

const usageTool = (name, tokens, extra = {}) => ({
  kind: "tool",
  serverId: SERVER_ID,
  name,
  tokens,
  loaded: true,
  resident: true,
  ...extra,
});

function assertScoresEqual(actual, expected, label) {
  assert.equal(actual.itemCount, expected.itemCount, `${label}: itemCount`);
  assert.equal(actual.tokensUsed, expected.tokensUsed, `${label}: tokensUsed`);
  assert.equal(
    actual.contextCapacity,
    expected.contextCapacity,
    `${label}: contextCapacity`,
  );
  assert.equal(
    actual.percentUsed,
    expected.percentUsed,
    `${label}: percentUsed`,
  );
  assert.equal(actual.rawScore, expected.rawScore, `${label}: rawScore`);
  assert.equal(actual.display, expected.display, `${label}: display`);
  assert.equal(actual.level, expected.level, `${label}: level`);
}

function initialReportedUsage() {
  return {
    basis: "reported",
    items: [
      usageSkill(SKILL_INITIAL, { residentTokens: SKILL_INITIAL }),
      usageTool(REMOVED_TOOL_NAME, REMOVED_TOOL_TOKENS, {
        residentTokens: REMOVED_TOOL_TOKENS,
      }),
      usageTool(DEFERRED_TOOL_NAME, DEFERRED_TOOL_TOKENS, {
        loaded: false,
        inContext: false,
        resident: false,
        definitionInContext: false,
      }),
    ],
  };
}

function afterTransitionUsage() {
  return {
    basis: "reported",
    items: [
      usageSkill(SKILL_EXPANDED, { residentTokens: SKILL_INITIAL }),
      usageTool(REMOVED_TOOL_NAME, REMOVED_TOOL_TOKENS, {
        loaded: false,
        inContext: false,
        resident: false,
      }),
      usageTool(DEFERRED_TOOL_NAME, DEFERRED_TOOL_TOKENS, {
        loaded: true,
        inContext: true,
        resident: false,
        definitionInContext: true,
      }),
    ],
  };
}

function buildBaselinePair() {
  const initialItems = [
    ctxSkill(SKILL_INITIAL),
    ctxTool(REMOVED_TOOL_ID, REMOVED_TOOL_TOKENS),
    ctxTool(DEFERRED_TOOL_ID, DEFERRED_TOOL_TOKENS, {
      definitionInContext: false,
    }),
  ];

  // Available context path: load at start, then take measurement 1.
  let ctx = startContext(startReport(TOTAL_WINDOW));
  ctx = changeContext(
    ctx,
    { type: "load", items: initialItems },
    atStart(TOTAL_WINDOW),
  );
  const ctxM1 = changeContext(
    ctx,
    { type: "load", items: [] },
    midSession(FIRST_FREE_SPACE),
  );

  // Usage bridge path: load at start, then take measurement 1.
  let bridge = startUsageContext(startReport(TOTAL_WINDOW));
  bridge = applyUsageContext(
    bridge,
    initialReportedUsage(),
    atStart(TOTAL_WINDOW),
  );
  // Note: the bridge keeps the prior measurement when there is no context delta,
  // so establish measurement 1 when the initial items are observed.
  const bridgeM1 = applyUsageContext(
    startUsageContext(startReport(TOTAL_WINDOW)),
    initialReportedUsage(),
    midSession(FIRST_FREE_SPACE),
  );

  return { initialItems, ctxM1, bridgeAtStart: bridge, bridgeM1 };
}

test("available context and usage bridge agree across partial unload and hold original denominator until rebased", () => {
  const { initialItems, ctxM1, bridgeM1 } = buildBaselinePair();
  const ctxM1Copy = structuredClone(ctxM1);
  const bridgeM1Copy = structuredClone(bridgeM1);

  // Measurement 1 baseline: freeSpace + guide(400) + leaving-tool(600) = 50_000.
  assert.deepEqual(ctxM1.available, {
    tokens: EXPECTED_CAPACITY,
    basis: "free-space",
    estimate: false,
  });
  assert.deepEqual(bridgeM1.context.available, ctxM1.available);
  assert.equal(bridgeM1.usageBasis, "reported");
  assert.equal(bridgeM1.contextBasis, "free-space");
  assert.equal(bridgeM1.contextEstimate, false);
  assert.equal(bridgeM1.estimate, false);

  const ctxM1Score = calculateLoadScore(toLoadScoreInput(ctxM1));
  const bridgeM1Score = calculateLoadScore(getScoreInput(bridgeM1).input);
  assertScoresEqual(bridgeM1Score, ctxM1Score, "measurement 1");
  assert.equal(ctxM1Score.itemCount, 2);
  assert.equal(ctxM1Score.tokensUsed, SKILL_INITIAL + REMOVED_TOOL_TOKENS);
  assert.equal(ctxM1Score.contextCapacity, EXPECTED_CAPACITY);

  // A longer chat alone (smaller reported free space, no item changes) must not change the bridge score.
  const afterChatOnly = applyUsageContext(
    bridgeM1,
    initialReportedUsage(),
    midSession(FIRST_FREE_SPACE - 10_000),
  );
  assert.equal(afterChatOnly, bridgeM1);
  assert.equal(afterChatOnly.context.measurement.freeSpace, FIRST_FREE_SPACE);
  assert.equal(afterChatOnly.context.available.tokens, EXPECTED_CAPACITY);
  assertScoresEqual(
    calculateLoadScore(afterChatOnly.scoreInput),
    bridgeM1Score,
    "chat growth only",
  );

  // Omitting a measurement during a mid-session context change throws without mutating state.
  assert.throws(
    () => applyUsageContext(bridgeM1, afterTransitionUsage()),
    /fresh measurement/,
  );
  assert.deepEqual(bridgeM1, bridgeM1Copy);

  // Transition between measurement 1 and measurement 2 using measurement 1's freeSpace:
  // - skill expands (400 -> 1_000)
  // - leaving-tool leaves completely (600 removed)
  // - later-tool's definition appears (500, definitionInContext: true)
  const originalSnapshot = structuredClone([
    ctxSkill(SKILL_INITIAL),
    ctxTool(REMOVED_TOOL_ID, REMOVED_TOOL_TOKENS),
  ]);

  let ctxBetween = changeContext(
    ctxM1,
    {
      type: "unload",
      ids: [REMOVED_TOOL_ID],
      removedIds: [REMOVED_TOOL_ID],
    },
    midSession(FIRST_FREE_SPACE),
    originalSnapshot,
  );
  ctxBetween = changeContext(
    ctxBetween,
    { type: "expand", items: [ctxSkill(SKILL_EXPANDED)] },
    midSession(FIRST_FREE_SPACE),
    originalSnapshot,
  );
  ctxBetween = changeContext(
    ctxBetween,
    {
      type: "expand",
      items: [
        ctxTool(DEFERRED_TOOL_ID, DEFERRED_TOOL_TOKENS, {
          definitionInContext: true,
        }),
      ],
    },
    midSession(FIRST_FREE_SPACE),
    originalSnapshot,
  );

  const bridgeBetween = applyUsageContext(
    bridgeM1,
    afterTransitionUsage(),
    midSession(FIRST_FREE_SPACE),
  );

  assert.deepEqual(ctxM1, ctxM1Copy);
  assert.deepEqual(bridgeM1, bridgeM1Copy);
  assert.equal(initialItems.length, 3);

  // Denominator remains freeSpace + original resident sizes (49_000 + 400 + 600 = 50_000).
  assert.deepEqual(ctxBetween.available, {
    tokens: EXPECTED_CAPACITY,
    basis: "free-space",
    estimate: false,
  });
  assert.deepEqual(bridgeBetween.context.available, ctxBetween.available);
  assert.equal(ctxBetween.measurement.freeSpace, FIRST_FREE_SPACE);
  assert.equal(bridgeBetween.context.measurement.freeSpace, FIRST_FREE_SPACE);
  assert.deepEqual(
    ctxBetween.measurement.residentItems,
    bridgeBetween.context.measurement.residentItems,
  );
  assert.equal(
    calculateResidentTokenTotal(toLoadScoreInput(ctxBetween)),
    SKILL_INITIAL + REMOVED_TOOL_TOKENS,
  );
  assert.equal(
    calculateResidentTokenTotal(getScoreInput(bridgeBetween).input),
    SKILL_INITIAL + REMOVED_TOOL_TOKENS,
  );

  const ctxBetweenScore = calculateLoadScore(toLoadScoreInput(ctxBetween));
  const bridgeBetweenReport = getScoreInput(bridgeBetween);
  const bridgeBetweenScore = calculateLoadScore(bridgeBetweenReport.input);
  assertScoresEqual(
    bridgeBetweenScore,
    ctxBetweenScore,
    "between measurements",
  );
  assert.equal(ctxBetweenScore.itemCount, 2);
  assert.equal(
    ctxBetweenScore.tokensUsed,
    SKILL_EXPANDED + DEFERRED_TOOL_TOKENS,
  );
  assert.equal(ctxBetweenScore.contextCapacity, EXPECTED_CAPACITY);
  assert.equal(ctxBetweenScore.display, "8.5");
  assert.equal(bridgeBetweenReport.contextBasis, "free-space");
  assert.equal(bridgeBetweenReport.contextEstimate, false);
  assert.equal(bridgeBetweenReport.estimate, false);
});

test("rebasing with equal total capacity and different free space keeps the score identical", () => {
  const { ctxM1, bridgeM1 } = buildBaselinePair();
  const originalSnapshot = structuredClone([
    ctxSkill(SKILL_INITIAL),
    ctxTool(REMOVED_TOOL_ID, REMOVED_TOOL_TOKENS),
  ]);

  let ctxBefore = changeContext(
    ctxM1,
    {
      type: "unload",
      ids: [REMOVED_TOOL_ID],
      removedIds: [REMOVED_TOOL_ID],
    },
    midSession(FIRST_FREE_SPACE),
    originalSnapshot,
  );
  ctxBefore = changeContext(
    ctxBefore,
    { type: "expand", items: [ctxSkill(SKILL_EXPANDED)] },
    midSession(FIRST_FREE_SPACE),
    originalSnapshot,
  );
  ctxBefore = changeContext(
    ctxBefore,
    {
      type: "expand",
      items: [
        ctxTool(DEFERRED_TOOL_ID, DEFERRED_TOOL_TOKENS, {
          definitionInContext: true,
        }),
      ],
    },
    midSession(FIRST_FREE_SPACE),
    originalSnapshot,
  );

  // Rebase available context at measurement 2: free space drops to 48_500,
  // resident items become guide(1_000) + later-tool(500), capacity stays 50_000.
  const ctxRebased = changeContext(
    ctxBefore,
    { type: "load", items: [] },
    midSession(REBASED_FREE_SPACE),
  );

  assert.notEqual(REBASED_FREE_SPACE, FIRST_FREE_SPACE);
  assert.equal(ctxBefore.measurement.freeSpace, FIRST_FREE_SPACE);
  assert.equal(ctxRebased.measurement.freeSpace, REBASED_FREE_SPACE);
  assert.deepEqual(ctxRebased.measurement.residentItems, [
    { id: SKILL_ID, kind: "skill", tokens: SKILL_EXPANDED },
    { id: DEFERRED_TOOL_ID, kind: "tool", tokens: DEFERRED_TOOL_TOKENS },
  ]);
  assert.deepEqual(ctxRebased.available, {
    tokens: EXPECTED_CAPACITY,
    basis: "free-space",
    estimate: false,
  });

  const scoreBefore = calculateLoadScore(toLoadScoreInput(ctxBefore));
  const scoreAfter = calculateLoadScore(toLoadScoreInput(ctxRebased));
  assertScoresEqual(scoreAfter, scoreBefore, "available-context rebase");

  // In the usage bridge, a no-delta call with the new free space preserves the prior state.
  const bridgeBefore = applyUsageContext(
    bridgeM1,
    afterTransitionUsage(),
    midSession(FIRST_FREE_SPACE),
  );
  const bridgeNoDelta = applyUsageContext(
    bridgeBefore,
    afterTransitionUsage(),
    midSession(REBASED_FREE_SPACE),
  );
  assert.equal(bridgeNoDelta, bridgeBefore);

  // Compare with a bridge sequence rebased at freeSpace2 after the release and expansion.
  const bridgePostRelease = applyUsageContext(
    startUsageContext(startReport(TOTAL_WINDOW)),
    {
      basis: "reported",
      items: [
        usageSkill(SKILL_EXPANDED, { residentTokens: SKILL_EXPANDED }),
        usageTool(DEFERRED_TOOL_NAME, DEFERRED_TOOL_TOKENS, {
          loaded: true,
          inContext: true,
          resident: true,
          residentTokens: DEFERRED_TOOL_TOKENS,
          definitionInContext: true,
        }),
      ],
    },
    midSession(REBASED_FREE_SPACE),
  );

  assert.equal(
    bridgePostRelease.context.measurement.freeSpace,
    REBASED_FREE_SPACE,
  );
  assert.deepEqual(bridgePostRelease.context.available, {
    tokens: EXPECTED_CAPACITY,
    basis: "free-space",
    estimate: false,
  });
  assertScoresEqual(
    calculateLoadScore(getScoreInput(bridgePostRelease).input),
    scoreBefore,
    "bridge post-release rebase",
  );
  assertScoresEqual(
    calculateLoadScore(getScoreInput(bridgePostRelease).input),
    scoreAfter,
    "bridge vs available-context after rebase",
  );
});

test("repeats the transition with a missing reading and checks unknown basis explicitly", () => {
  const initialItems = [
    ctxSkill(SKILL_INITIAL),
    ctxTool(REMOVED_TOOL_ID, REMOVED_TOOL_TOKENS),
    ctxTool(DEFERRED_TOOL_ID, DEFERRED_TOOL_TOKENS, {
      definitionInContext: false,
    }),
  ];

  // Missing reading from the start.
  let ctx = startContext(startReport(null, null));
  ctx = changeContext(
    ctx,
    { type: "load", items: initialItems },
    missingReading(),
  );
  ctx = changeContext(
    ctx,
    {
      type: "unload",
      ids: [REMOVED_TOOL_ID],
      removedIds: [REMOVED_TOOL_ID],
    },
    missingReading(),
  );
  ctx = changeContext(
    ctx,
    { type: "expand", items: [ctxSkill(SKILL_EXPANDED)] },
    missingReading(),
  );
  ctx = changeContext(
    ctx,
    {
      type: "expand",
      items: [
        ctxTool(DEFERRED_TOOL_ID, DEFERRED_TOOL_TOKENS, {
          definitionInContext: true,
        }),
      ],
    },
    missingReading(),
  );

  let bridge = startUsageContext(startReport(null, null));
  bridge = applyUsageContext(bridge, initialReportedUsage(), missingReading());
  bridge = applyUsageContext(bridge, afterTransitionUsage(), missingReading());

  assert.equal(ctx.measurement, undefined);
  assert.equal(bridge.context.measurement, undefined);
  assert.deepEqual(ctx.available, {
    tokens: null,
    basis: "unknown",
    estimate: true,
  });
  assert.deepEqual(bridge.context.available, ctx.available);

  const ctxInput = toLoadScoreInput(ctx);
  const bridgeReport = getScoreInput(bridge);
  assert.equal("freeContext" in ctxInput, false);
  assert.equal("totalContext" in ctxInput, false);
  assert.equal("freeContext" in bridgeReport.input, false);
  assert.equal("totalContext" in bridgeReport.input, false);
  assert.equal(bridgeReport.contextBasis, "unknown");
  assert.equal(bridgeReport.contextEstimate, true);
  assert.equal(bridgeReport.estimate, true);

  const ctxScore = calculateLoadScore(ctxInput);
  const bridgeScore = calculateLoadScore(bridgeReport.input);
  assertScoresEqual(bridgeScore, ctxScore, "missing reading");
  assert.equal(ctxScore.itemCount, 2);
  assert.equal(ctxScore.tokensUsed, SKILL_EXPANDED + DEFERRED_TOOL_TOKENS);
  assert.equal(ctxScore.contextCapacity, null);
  assert.equal(ctxScore.rawScore, null);
  assert.equal(ctxScore.display, "unknown");
  assert.equal(ctxScore.level, null);

  // Dropping a measured bridge state to a missing reading clears measurement and sets unknown basis.
  const { bridgeM1 } = buildBaselinePair();
  const dropped = updateUsageContextSetting(bridgeM1, null);
  assert.equal(dropped.context.measurement, undefined);
  assert.deepEqual(dropped.context.available, {
    tokens: null,
    basis: "unknown",
    estimate: true,
  });
  assert.equal(dropped.contextBasis, "unknown");
  assert.equal(dropped.contextEstimate, true);
  assert.equal(dropped.estimate, true);
  assert.equal(calculateLoadScore(dropped.scoreInput).display, "unknown");
});

test("repeats the transition with a user estimate matching measured capacity and preserves estimate basis", () => {
  const userEstimate = EXPECTED_CAPACITY; // 50_000 — matches measured capacity numerically
  const initialItems = [
    ctxSkill(SKILL_INITIAL),
    ctxTool(REMOVED_TOOL_ID, REMOVED_TOOL_TOKENS),
    ctxTool(DEFERRED_TOOL_ID, DEFERRED_TOOL_TOKENS, {
      definitionInContext: false,
    }),
  ];

  let ctx = startContext(startReport(null, userEstimate));
  ctx = changeContext(
    ctx,
    { type: "load", items: initialItems },
    missingReading(userEstimate),
  );
  ctx = changeContext(
    ctx,
    {
      type: "unload",
      ids: [REMOVED_TOOL_ID],
      removedIds: [REMOVED_TOOL_ID],
    },
    missingReading(userEstimate),
  );
  ctx = changeContext(
    ctx,
    { type: "expand", items: [ctxSkill(SKILL_EXPANDED)] },
    missingReading(userEstimate),
  );
  ctx = changeContext(
    ctx,
    {
      type: "expand",
      items: [
        ctxTool(DEFERRED_TOOL_ID, DEFERRED_TOOL_TOKENS, {
          definitionInContext: true,
        }),
      ],
    },
    missingReading(userEstimate),
  );

  let bridge = startUsageContext(startReport(null, userEstimate));
  bridge = applyUsageContext(
    bridge,
    initialReportedUsage(),
    missingReading(userEstimate),
  );
  bridge = applyUsageContext(
    bridge,
    afterTransitionUsage(),
    missingReading(userEstimate),
  );

  assert.equal(ctx.measurement, undefined);
  assert.equal(bridge.context.measurement, undefined);
  assert.deepEqual(ctx.available, {
    tokens: userEstimate,
    basis: "user-setting",
    estimate: true,
  });
  assert.deepEqual(bridge.context.available, ctx.available);

  const ctxInput = toLoadScoreInput(ctx);
  const bridgeReport = getScoreInput(bridge);
  assert.equal(ctxInput.totalContext, userEstimate);
  assert.equal("freeContext" in ctxInput, false);
  assert.equal(bridgeReport.input.totalContext, userEstimate);
  assert.equal("freeContext" in bridgeReport.input, false);
  assert.equal(bridgeReport.contextBasis, "user-setting");
  assert.equal(bridgeReport.contextEstimate, true);
  assert.equal(bridgeReport.usageBasis, "reported");
  assert.equal(bridgeReport.estimate, true);

  const ctxScore = calculateLoadScore(ctxInput);
  const bridgeScore = calculateLoadScore(bridgeReport.input);
  assertScoresEqual(bridgeScore, ctxScore, "user estimate");
  assert.equal(ctxScore.itemCount, 2);
  assert.equal(ctxScore.tokensUsed, SKILL_EXPANDED + DEFERRED_TOOL_TOKENS);
  assert.equal(ctxScore.contextCapacity, userEstimate);
  assert.equal(ctxScore.display, "8.5");

  // Switching a measured bridge state to the user setting keeps the numeric score but marks estimate: true.
  const { bridgeM1 } = buildBaselinePair();
  const bridgeAfter = applyUsageContext(
    bridgeM1,
    afterTransitionUsage(),
    midSession(FIRST_FREE_SPACE),
  );
  const measuredScore = calculateLoadScore(bridgeAfter.scoreInput);
  const switched = updateUsageContextSetting(bridgeAfter, userEstimate);
  assert.equal(switched.context.measurement, undefined);
  assert.deepEqual(switched.context.available, {
    tokens: userEstimate,
    basis: "user-setting",
    estimate: true,
  });
  assert.equal(switched.contextBasis, "user-setting");
  assert.equal(switched.contextEstimate, true);
  assert.equal(switched.estimate, true);
  assertScoresEqual(
    calculateLoadScore(switched.scoreInput),
    measuredScore,
    "switched to user estimate",
  );

  // A subsequent free-space reading supersedes the user estimate back to measured basis.
  const restored = changeContext(
    ctx,
    { type: "load", items: [] },
    midSession(REBASED_FREE_SPACE, null, userEstimate),
  );
  assert.deepEqual(restored.available, {
    tokens: EXPECTED_CAPACITY,
    basis: "free-space",
    estimate: false,
  });
  assert.equal(restored.measurement.freeSpace, REBASED_FREE_SPACE);
});

test("invalid transitions throw without mutating prior state", () => {
  const { ctxM1, bridgeM1 } = buildBaselinePair();
  const ctxSnapshot = structuredClone(ctxM1);
  const bridgeSnapshot = structuredClone(bridgeM1);

  assert.throws(
    () => changeContext(ctxM1, { type: "load", items: [] }, midSession(-1)),
    RangeError,
  );
  assert.throws(
    () =>
      changeContext(
        ctxM1,
        { type: "load", items: [] },
        midSession(FIRST_FREE_SPACE),
        [ctxSkill(SKILL_INITIAL), ctxSkill(SKILL_INITIAL)],
      ),
    /duplicate ids in resident snapshot/,
  );
  assert.throws(
    () => applyUsageContext(bridgeM1, afterTransitionUsage(), midSession(-100)),
    RangeError,
  );

  assert.deepEqual(ctxM1, ctxSnapshot);
  assert.deepEqual(bridgeM1, bridgeSnapshot);
});
