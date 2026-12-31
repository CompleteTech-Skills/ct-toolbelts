import assert from "node:assert/strict";
import test from "node:test";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";

const TOTAL_WINDOW = 10_000;
const CHAT_OVERHEAD = 1_500;

const SKILL_NAME = "guide";
const SKILL_SUMMARY = "s".repeat(800); // 200 tokens
const SKILL_EXTRA = "x".repeat(1_200); // +300 tokens -> 500 total

const VISIBLE_TOOL_SERVER = "srv-a";
const VISIBLE_TOOL_NAME = "search";
const VISIBLE_TOOL_DEF = "v".repeat(1_200); // 300 tokens
const VISIBLE_TOOL_EXTRA = "e".repeat(800); // +200 tokens -> 500 total

const REVEALED_TOOL_SERVER = "srv-b";
const REVEALED_TOOL_NAME = "fetch";
const REVEALED_TOOL_DEF = "f".repeat(1_600); // 400 tokens

const ABSENT_TOOL_1_SERVER = "srv-b";
const ABSENT_TOOL_1_NAME = "write";
const ABSENT_TOOL_1_TOKENS = 350;

const ABSENT_TOOL_2_SERVER = "srv-c";
const ABSENT_TOOL_2_NAME = "inspect";
const ABSENT_TOOL_2_TOKENS = 250;

const SKILL_ID = usageItemId({ kind: "skill", name: SKILL_NAME });
const VISIBLE_ID = usageItemId({
  kind: "tool",
  serverId: VISIBLE_TOOL_SERVER,
  name: VISIBLE_TOOL_NAME,
});
const REVEALED_ID = usageItemId({
  kind: "tool",
  serverId: REVEALED_TOOL_SERVER,
  name: REVEALED_TOOL_NAME,
});
const ABSENT_1_ID = usageItemId({
  kind: "tool",
  serverId: ABSENT_TOOL_1_SERVER,
  name: ABSENT_TOOL_1_NAME,
});
const ABSENT_2_ID = usageItemId({
  kind: "tool",
  serverId: ABSENT_TOOL_2_SERVER,
  name: ABSENT_TOOL_2_NAME,
});

function startMeasure(totalWindow = TOTAL_WINDOW) {
  return {
    phase: "start",
    report: { totalWindow, freeSpace: null },
    userSetting: null,
  };
}

function midMeasure(freeSpace, totalWindow = TOTAL_WINDOW) {
  return {
    phase: "mid-session",
    report: { totalWindow, freeSpace },
    userSetting: null,
  };
}

function expectedScore(itemCount, tokensUsed, contextCapacity) {
  const percentUsed = (tokensUsed / contextCapacity) * 100;
  const rawScore = (itemCount + 5 * percentUsed) / 2;
  const tenths = Math.round(rawScore * 10);
  const display =
    tenths % 10 === 0 ? String(tenths / 10) : (tenths / 10).toFixed(1);
  const level =
    tenths >= 750
      ? "strong-warning"
      : tenths >= 500
        ? "slow-down"
        : tenths >= 250
          ? "warning"
          : "good";
  return {
    itemCount,
    tokensUsed,
    contextCapacity,
    percentUsed,
    rawScore,
    display,
    level,
  };
}

function assertScoreMatches(actual, expected) {
  assert.equal(actual.itemCount, expected.itemCount);
  assert.equal(actual.tokensUsed, expected.tokensUsed);
  assert.equal(actual.contextCapacity, expected.contextCapacity);
  assert.ok(Math.abs(actual.percentUsed - expected.percentUsed) < 1e-12);
  assert.ok(Math.abs(actual.rawScore - expected.rawScore) < 1e-12);
  assert.equal(actual.display, expected.display);
  assert.equal(actual.level, expected.level);
}

test("first tool definition arrival and expansion match across explicit context API and usage bridge (estimated events)", () => {
  const skillBase = estimateItemSize(SKILL_SUMMARY);
  const skillExpanded = estimateItemSize(SKILL_SUMMARY + SKILL_EXTRA);
  const visibleBase = estimateItemSize(VISIBLE_TOOL_DEF);
  const revealedTokens = estimateItemSize(REVEALED_TOOL_DEF);

  assert.equal(skillBase, 200);
  assert.equal(skillExpanded, 500);
  assert.equal(visibleBase, 300);
  assert.equal(revealedTokens, 400);

  // Independently tabulated capacities:
  // Initial residents = guide (200) + search (300) = 500.
  // Absent deferred tools (fetch, write, inspect) occupy 0 resident tokens.
  const initialResidents = skillBase + visibleBase;
  const freeAtFirstObservation =
    TOTAL_WINDOW - CHAT_OVERHEAD - initialResidents;
  const tabulatedCapacity1 = freeAtFirstObservation + initialResidents;
  assert.equal(freeAtFirstObservation, 8_000);
  assert.equal(tabulatedCapacity1, 8_500);

  // After fetch definition arrives (+400) and guide expands (+300):
  const arrivalDelta = revealedTokens + (skillExpanded - skillBase);
  const freeAtSecondObservation = freeAtFirstObservation - arrivalDelta;
  const updatedResidents = skillExpanded + visibleBase + revealedTokens;
  const tabulatedCapacity2 = freeAtSecondObservation + updatedResidents;
  assert.equal(arrivalDelta, 700);
  assert.equal(freeAtSecondObservation, 7_300);
  assert.equal(tabulatedCapacity2, tabulatedCapacity1);

  // --- Stage 1: Initial load with resident skill, visible tool, and 3 absent deferred tools ---
  const initialEvents = [
    {
      kind: "skill",
      name: SKILL_NAME,
      event: "loaded",
      text: SKILL_SUMMARY,
      resident: true,
    },
    {
      kind: "tool",
      serverId: VISIBLE_TOOL_SERVER,
      name: VISIBLE_TOOL_NAME,
      event: "loaded",
      text: VISIBLE_TOOL_DEF,
      resident: true,
    },
    {
      kind: "tool",
      serverId: REVEALED_TOOL_SERVER,
      name: REVEALED_TOOL_NAME,
      event: "loaded",
      codeMode: true,
    },
    {
      kind: "tool",
      serverId: ABSENT_TOOL_1_SERVER,
      name: ABSENT_TOOL_1_NAME,
      event: "loaded",
      codeMode: true,
    },
    {
      kind: "tool",
      serverId: ABSENT_TOOL_2_SERVER,
      name: ABSENT_TOOL_2_NAME,
      event: "loaded",
      codeMode: true,
    },
  ];

  const ctxStart = startContext({
    report: { totalWindow: TOTAL_WINDOW, freeSpace: null },
    userSetting: null,
  });
  const ctxLoaded = changeContext(
    ctxStart,
    {
      type: "load",
      items: [
        { id: SKILL_ID, kind: "skill", tokens: skillBase },
        {
          id: VISIBLE_ID,
          kind: "tool",
          tokens: visibleBase,
          definitionInContext: true,
        },
        {
          id: REVEALED_ID,
          kind: "tool",
          tokens: 0,
          definitionInContext: false,
        },
        {
          id: ABSENT_1_ID,
          kind: "tool",
          tokens: 0,
          definitionInContext: false,
        },
        {
          id: ABSENT_2_ID,
          kind: "tool",
          tokens: 0,
          definitionInContext: false,
        },
      ],
    },
    startMeasure(),
  );

  const bridgeStart = startUsageContext({
    report: { totalWindow: TOTAL_WINDOW, freeSpace: null },
    userSetting: null,
  });
  const bridgeLoaded = applyUsageContext(
    bridgeStart,
    { events: initialEvents },
    startMeasure(),
  );

  const expectedInitial = expectedScore(2, initialResidents, TOTAL_WINDOW);
  assertScoreMatches(
    calculateLoadScore(toLoadScoreInput(ctxLoaded)),
    expectedInitial,
  );
  assertScoreMatches(
    calculateLoadScore(bridgeLoaded.scoreInput),
    expectedInitial,
  );
  assert.equal(ctxLoaded.available.tokens, TOTAL_WINDOW);
  assert.equal(bridgeLoaded.context.available.tokens, TOTAL_WINDOW);

  // --- Stage 2: Supply free space, reveal one definition, and expand the skill ---
  const m1 = midMeasure(freeAtFirstObservation);
  const arrivalEvents = [
    ...initialEvents,
    {
      kind: "tool",
      serverId: REVEALED_TOOL_SERVER,
      name: REVEALED_TOOL_NAME,
      event: "definition-shown",
      text: REVEALED_TOOL_DEF,
    },
    {
      kind: "skill",
      name: SKILL_NAME,
      event: "instructions-read",
      text: SKILL_EXTRA,
      textMode: "additional",
    },
  ];

  // Explicit context API uses the pre-observation resident snapshot so neither
  // the newly revealed tool nor the expanded skill bytes enter resident capacity.
  const ctxRevealed = changeContext(
    ctxLoaded,
    {
      type: "expand",
      items: [
        {
          id: REVEALED_ID,
          kind: "tool",
          tokens: revealedTokens,
          definitionInContext: true,
        },
        { id: SKILL_ID, kind: "skill", tokens: skillExpanded },
      ],
    },
    m1,
    ctxLoaded.items,
  );

  const bridgeRevealed = applyUsageContext(
    bridgeLoaded,
    { events: arrivalEvents },
    m1,
  );

  const expectedAfterArrival = expectedScore(
    3,
    updatedResidents,
    tabulatedCapacity1,
  );

  assert.equal(ctxRevealed.available.basis, "free-space");
  assert.equal(ctxRevealed.available.estimate, false);
  assert.equal(ctxRevealed.available.tokens, tabulatedCapacity1);
  assert.equal(bridgeRevealed.context.available.basis, "free-space");
  assert.equal(bridgeRevealed.context.available.estimate, false);
  assert.equal(bridgeRevealed.context.available.tokens, tabulatedCapacity1);

  // Capacity adds back only the measured residents (guide: 200, search: 300).
  assert.deepEqual(ctxRevealed.measurement.residentItems, [
    { id: SKILL_ID, kind: "skill", tokens: skillBase },
    { id: VISIBLE_ID, kind: "tool", tokens: visibleBase },
  ]);
  assert.deepEqual(
    bridgeRevealed.context.measurement.residentItems,
    ctxRevealed.measurement.residentItems,
  );

  // Bridge keeps usage estimate flag true for event-derived usage while context itself is measured.
  const bridgeReport1 = getScoreInput(bridgeRevealed);
  assert.equal(bridgeReport1.usageBasis, "estimated");
  assert.equal(bridgeReport1.usageEstimate, true);
  assert.equal(bridgeReport1.contextBasis, "free-space");
  assert.equal(bridgeReport1.contextEstimate, false);
  assert.equal(bridgeReport1.estimate, true);

  const ctxScore1 = calculateLoadScore(toLoadScoreInput(ctxRevealed));
  const bridgeScore1 = calculateLoadScore(bridgeReport1.input);
  assertScoreMatches(ctxScore1, expectedAfterArrival);
  assertScoreMatches(bridgeScore1, expectedAfterArrival);
  assert.deepEqual(bridgeScore1, ctxScore1);

  // --- Stage 3: Remeasure with the corresponding drop in free space ---
  const m2 = midMeasure(freeAtSecondObservation);
  const ctxRemeasured = changeContext(
    ctxRevealed,
    { type: "load", items: [] },
    m2,
  );
  // Repeating the same definition-shown event must not double-count fetch.
  const remeasuredEvents = [
    ...arrivalEvents,
    {
      kind: "tool",
      serverId: REVEALED_TOOL_SERVER,
      name: REVEALED_TOOL_NAME,
      event: "definition-shown",
      text: REVEALED_TOOL_DEF,
    },
  ];
  const bridgeRemeasured = applyUsageContext(
    bridgeRevealed,
    { events: remeasuredEvents },
    m2,
  );

  assert.equal(ctxRemeasured.available.tokens, tabulatedCapacity2);
  assert.equal(bridgeRemeasured.context.available.tokens, tabulatedCapacity2);
  assert.equal(bridgeRemeasured, bridgeRevealed);
  assert.deepEqual(ctxRemeasured.measurement.residentItems, [
    { id: SKILL_ID, kind: "skill", tokens: skillExpanded },
    { id: VISIBLE_ID, kind: "tool", tokens: visibleBase },
    { id: REVEALED_ID, kind: "tool", tokens: revealedTokens },
  ]);
  // Without a new context delta, the bridge retains the prior snapshot and does
  // not double-count the repeated definition-shown event.
  assert.deepEqual(
    bridgeRemeasured.context.measurement.residentItems,
    ctxRevealed.measurement.residentItems,
  );

  const expectedAfterRemeasure = expectedScore(
    3,
    updatedResidents,
    tabulatedCapacity2,
  );
  const ctxScore2 = calculateLoadScore(toLoadScoreInput(ctxRemeasured));
  const bridgeScore2 = calculateLoadScore(bridgeRemeasured.scoreInput);
  assertScoreMatches(ctxScore2, expectedAfterRemeasure);
  assertScoreMatches(bridgeScore2, expectedAfterRemeasure);
  assert.deepEqual(bridgeScore2, ctxScore2);
  assert.deepEqual(ctxScore2, ctxScore1);
});

test("reported usage bridge matches explicit context API when visible tool expands and one deferred definition arrives", () => {
  const skillTokens = 200;
  const visibleBase = 300;
  const visibleExpanded = 500;
  const revealedTokens = 400;

  const initialResidents = skillTokens + visibleBase; // 500
  const free1 = TOTAL_WINDOW - CHAT_OVERHEAD - initialResidents; // 8,000
  const tabulatedCapacity = free1 + initialResidents; // 8,500
  const arrivalDelta = revealedTokens + (visibleExpanded - visibleBase); // 600
  const free2 = free1 - arrivalDelta; // 7,400
  const finalVisibleTokens = skillTokens + visibleExpanded + revealedTokens; // 1,100

  assert.equal(free2 + finalVisibleTokens, tabulatedCapacity);

  const initialReported = [
    {
      kind: "skill",
      name: SKILL_NAME,
      tokens: skillTokens,
      loaded: true,
      resident: true,
    },
    {
      kind: "tool",
      serverId: VISIBLE_TOOL_SERVER,
      name: VISIBLE_TOOL_NAME,
      tokens: visibleBase,
      loaded: true,
      resident: true,
      definitionInContext: true,
    },
    {
      kind: "tool",
      serverId: REVEALED_TOOL_SERVER,
      name: REVEALED_TOOL_NAME,
      tokens: revealedTokens,
      loaded: true,
      resident: false,
      definitionInContext: false,
    },
    {
      kind: "tool",
      serverId: ABSENT_TOOL_1_SERVER,
      name: ABSENT_TOOL_1_NAME,
      tokens: ABSENT_TOOL_1_TOKENS,
      loaded: true,
      resident: false,
      definitionInContext: false,
    },
    {
      kind: "tool",
      serverId: ABSENT_TOOL_2_SERVER,
      name: ABSENT_TOOL_2_NAME,
      tokens: ABSENT_TOOL_2_TOKENS,
      loaded: true,
      resident: false,
      definitionInContext: false,
    },
  ];

  const afterArrivalReported = [
    {
      kind: "skill",
      name: SKILL_NAME,
      tokens: skillTokens,
      loaded: true,
      resident: true,
    },
    {
      kind: "tool",
      serverId: VISIBLE_TOOL_SERVER,
      name: VISIBLE_TOOL_NAME,
      tokens: visibleExpanded,
      loaded: true,
      resident: true,
      definitionInContext: true,
    },
    {
      kind: "tool",
      serverId: REVEALED_TOOL_SERVER,
      name: REVEALED_TOOL_NAME,
      tokens: revealedTokens,
      loaded: true,
      resident: false,
      definitionInContext: true,
    },
    {
      kind: "tool",
      serverId: ABSENT_TOOL_1_SERVER,
      name: ABSENT_TOOL_1_NAME,
      tokens: ABSENT_TOOL_1_TOKENS,
      loaded: true,
      resident: false,
      definitionInContext: false,
    },
    {
      kind: "tool",
      serverId: ABSENT_TOOL_2_SERVER,
      name: ABSENT_TOOL_2_NAME,
      tokens: ABSENT_TOOL_2_TOKENS,
      loaded: true,
      resident: false,
      definitionInContext: false,
    },
  ];

  const ctx0 = startContext({
    report: { totalWindow: TOTAL_WINDOW, freeSpace: null },
    userSetting: null,
  });
  const ctx1 = changeContext(
    ctx0,
    {
      type: "load",
      items: [
        { id: SKILL_ID, kind: "skill", tokens: skillTokens },
        {
          id: VISIBLE_ID,
          kind: "tool",
          tokens: visibleBase,
          definitionInContext: true,
        },
        {
          id: REVEALED_ID,
          kind: "tool",
          tokens: revealedTokens,
          definitionInContext: false,
        },
        {
          id: ABSENT_1_ID,
          kind: "tool",
          tokens: ABSENT_TOOL_1_TOKENS,
          definitionInContext: false,
        },
        {
          id: ABSENT_2_ID,
          kind: "tool",
          tokens: ABSENT_TOOL_2_TOKENS,
          definitionInContext: false,
        },
      ],
    },
    startMeasure(),
  );
  const ctx2 = changeContext(
    ctx1,
    {
      type: "expand",
      items: [
        {
          id: VISIBLE_ID,
          kind: "tool",
          tokens: visibleExpanded,
          definitionInContext: true,
        },
        {
          id: REVEALED_ID,
          kind: "tool",
          tokens: revealedTokens,
          definitionInContext: true,
        },
      ],
    },
    midMeasure(free1),
    ctx1.items,
  );
  const ctx3 = changeContext(
    ctx2,
    { type: "load", items: [] },
    midMeasure(free2),
  );

  const bridge0 = startUsageContext({
    report: { totalWindow: TOTAL_WINDOW, freeSpace: null },
    userSetting: null,
  });
  const bridge1 = applyUsageContext(
    bridge0,
    { reported: initialReported, events: [] },
    startMeasure(),
  );
  const bridge2 = applyUsageContext(
    bridge1,
    { reported: afterArrivalReported, events: [] },
    midMeasure(free1),
  );
  const bridge3 = applyUsageContext(
    bridge2,
    {
      reported: afterArrivalReported.map((item) =>
        item.name === REVEALED_TOOL_NAME &&
        item.serverId === REVEALED_TOOL_SERVER
          ? { ...item, resident: true }
          : item,
      ),
      events: [],
    },
    midMeasure(free2),
  );

  // Confirm usage stays reported and start-phase context is marked estimated.
  for (const [index, state] of [bridge1, bridge2, bridge3].entries()) {
    const report = getScoreInput(state);
    assert.equal(report.usageBasis, "reported");
    assert.equal(report.usageEstimate, false);
    assert.equal(report.contextEstimate, index === 0);
    assert.equal(report.estimate, index === 0);
  }

  // Absent deferred tools never inflate capacity or numerator.
  assert.equal(bridge2.context.available.tokens, tabulatedCapacity);
  assert.equal(ctx2.available.tokens, tabulatedCapacity);
  assert.equal(bridge3.context.available.tokens, tabulatedCapacity);
  assert.equal(ctx3.available.tokens, tabulatedCapacity);

  const expected = expectedScore(3, finalVisibleTokens, tabulatedCapacity);
  assertScoreMatches(calculateLoadScore(toLoadScoreInput(ctx2)), expected);
  assertScoreMatches(calculateLoadScore(bridge2.scoreInput), expected);
  assertScoreMatches(calculateLoadScore(toLoadScoreInput(ctx3)), expected);
  assertScoreMatches(calculateLoadScore(bridge3.scoreInput), expected);
  assert.deepEqual(
    calculateLoadScore(bridge2.scoreInput),
    calculateLoadScore(bridge3.scoreInput),
  );

  // A further drop in free space with no item change (chat growth only) does not change state or score.
  const afterChatGrowth = applyUsageContext(
    bridge3,
    {
      reported: afterArrivalReported.map((item) =>
        item.name === REVEALED_TOOL_NAME &&
        item.serverId === REVEALED_TOOL_SERVER
          ? { ...item, resident: true }
          : item,
      ),
      events: [],
    },
    midMeasure(free2 - 1_000),
  );
  assert.equal(afterChatGrowth, bridge3);
  assert.deepEqual(
    calculateLoadScore(afterChatGrowth.scoreInput),
    calculateLoadScore(bridge3.scoreInput),
  );
});

test("sequential explicit context changes without residentSnapshot isolate newly revealed definition when passed snapshot explicitly", () => {
  const ctx0 = startContext({
    report: { totalWindow: TOTAL_WINDOW, freeSpace: null },
    userSetting: null,
  });
  const ctx1 = changeContext(
    ctx0,
    {
      type: "load",
      items: [
        { id: SKILL_ID, kind: "skill", tokens: 200 },
        {
          id: VISIBLE_ID,
          kind: "tool",
          tokens: 300,
          definitionInContext: true,
        },
        {
          id: REVEALED_ID,
          kind: "tool",
          tokens: 0,
          definitionInContext: false,
        },
        {
          id: ABSENT_1_ID,
          kind: "tool",
          tokens: 0,
          definitionInContext: false,
        },
      ],
    },
    startMeasure(),
  );

  const free1 = 8_000;
  const snapshot = ctx1.items;
  const ctxAfterReveal = changeContext(
    ctx1,
    {
      type: "expand",
      items: [
        {
          id: REVEALED_ID,
          kind: "tool",
          tokens: 400,
          definitionInContext: true,
        },
      ],
    },
    midMeasure(free1),
    snapshot,
  );
  const ctxAfterExpand = changeContext(
    ctxAfterReveal,
    {
      type: "expand",
      items: [{ id: SKILL_ID, kind: "skill", tokens: 500 }],
    },
    midMeasure(free1),
    snapshot,
  );

  assert.equal(ctxAfterReveal.available.tokens, 8_500);
  assert.equal(ctxAfterExpand.available.tokens, 8_500);
  assert.deepEqual(ctxAfterExpand.measurement.residentItems, [
    { id: SKILL_ID, kind: "skill", tokens: 200 },
    { id: VISIBLE_ID, kind: "tool", tokens: 300 },
  ]);

  const score = calculateLoadScore(toLoadScoreInput(ctxAfterExpand));
  assertScoreMatches(score, expectedScore(3, 1_200, 8_500));

  // Verify the hidden tool remains excluded when still not revealed.
  assert.equal(
    ctxAfterExpand.items.find((item) => item.id === ABSENT_1_ID)
      .definitionInContext,
    false,
  );
  // Original state was not mutated.
  assert.equal(
    ctx1.items.find((item) => item.id === REVEALED_ID).definitionInContext,
    false,
  );
  assert.equal(ctx1.items.find((item) => item.id === SKILL_ID).tokens, 200);
});

test("re-applying a fresh measurement without changing revealed items preserves visible count and rejects missing mid-session measurement", () => {
  const bridge0 = startUsageContext({
    report: { totalWindow: TOTAL_WINDOW, freeSpace: null },
    userSetting: null,
  });
  const baseEvents = [
    {
      kind: "skill",
      name: SKILL_NAME,
      event: "loaded",
      text: SKILL_SUMMARY,
      resident: true,
    },
    {
      kind: "tool",
      serverId: VISIBLE_TOOL_SERVER,
      name: VISIBLE_TOOL_NAME,
      event: "loaded",
      text: VISIBLE_TOOL_DEF,
      resident: true,
    },
    {
      kind: "tool",
      serverId: REVEALED_TOOL_SERVER,
      name: REVEALED_TOOL_NAME,
      event: "loaded",
      codeMode: true,
    },
  ];
  const bridge1 = applyUsageContext(
    bridge0,
    { events: baseEvents },
    midMeasure(8_000),
  );
  // Seeded resident items (guide: 200, search: 300) are added back to free space.
  assert.equal(bridge1.context.available.tokens, 8_500);

  // Attempting to reveal the tool definition mid-session without a fresh measurement throws.
  assert.throws(
    () =>
      applyUsageContext(bridge1, {
        events: [
          ...baseEvents,
          {
            kind: "tool",
            serverId: REVEALED_TOOL_SERVER,
            name: REVEALED_TOOL_NAME,
            event: "definition-shown",
            text: REVEALED_TOOL_DEF,
          },
        ],
      }),
    /fresh measurement/,
  );

  // Calling the unseen tool without revealing its definition keeps it out of context.
  const bridgeAfterCall = applyUsageContext(
    bridge1,
    {
      events: [
        ...baseEvents,
        {
          kind: "tool",
          serverId: REVEALED_TOOL_SERVER,
          name: REVEALED_TOOL_NAME,
          event: "called",
        },
      ],
    },
    midMeasure(7_500),
  );
  const callScore = calculateLoadScore(bridgeAfterCall.scoreInput);
  assert.equal(callScore.itemCount, 2);
  assert.equal(callScore.tokensUsed, 500);
});
