import assert from "node:assert/strict";
import test from "node:test";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";

const SKILL_ID = usageItemId({ kind: "skill", name: "guide" });
const TOOL_ID = usageItemId({
  kind: "tool",
  serverId: "docs-srv",
  name: "guide",
});

const WINDOW = 2_000;

const startMeasure = (totalWindow = WINDOW) => ({
  phase: "start",
  report: { totalWindow, freeSpace: null },
  userSetting: null,
});

const midSession = (freeSpace, totalWindow = WINDOW) => ({
  phase: "mid-session",
  report: { totalWindow, freeSpace },
  userSetting: null,
});

function assertLabels(state, expected) {
  const report = getScoreInput(state);
  const actualState = {
    usageBasis: state.usageBasis,
    contextBasis: state.contextBasis,
    usageEstimate: state.usageEstimate,
    contextEstimate: state.contextEstimate,
    estimate: state.estimate,
  };
  const actualReport = {
    usageBasis: report.usageBasis,
    contextBasis: report.contextBasis,
    usageEstimate: report.usageEstimate,
    contextEstimate: report.contextEstimate,
    estimate: report.estimate,
  };
  assert.deepEqual(actualState, expected);
  assert.deepEqual(actualReport, expected);
}

function tokensById(items) {
  return Object.fromEntries(items.map((item) => [item.id, item.tokens]));
}

function baseEvents() {
  return [
    {
      kind: "skill",
      name: "guide",
      event: "loaded",
      text: "a".repeat(80), // 20 tokens
      resident: true,
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      part: "intro",
      text: "b".repeat(40), // +10 tokens -> 30 tokens
      resident: true,
    },
    {
      kind: "tool",
      serverId: "docs-srv",
      name: "guide",
      event: "loaded",
      text: "c".repeat(60), // 15 tokens
      resident: true,
    },
  ];
}

function firstExpansionEvents() {
  return [
    ...baseEvents(),
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      part: "workflow",
      text: "d".repeat(120), // +30 tokens -> 60 tokens
      resident: true,
    },
  ];
}

function unloadedRetainedEvents() {
  return [
    ...firstExpansionEvents(),
    {
      kind: "skill",
      name: "guide",
      event: "unloaded",
    },
  ];
}

test("bridges estimated partial skill through free-space reading, unload, full report and second expansion", () => {
  assert.notEqual(SKILL_ID, TOOL_ID);

  // 1. Start with a known total window and no items.
  const start = startUsageContext({
    report: { totalWindow: WINDOW, freeSpace: null },
    userSetting: null,
  });
  assertLabels(start, {
    usageBasis: "reported",
    contextBasis: "total-window",
    usageEstimate: false,
    contextEstimate: false,
    estimate: false,
  });
  assert.deepEqual(start.scoreInput, {
    items: [],
    totalContext: 2_000,
  });

  // 2. Rely on estimated events for a partially read skill and a same-named tool.
  const estimated = applyUsageContext(
    start,
    { events: baseEvents() },
    startMeasure(WINDOW),
  );
  assert.equal(estimated.items.length, 2);
  assert.equal(new Set(estimated.items.map((item) => item.id)).size, 2);
  assert.equal(estimated.context.measurement, undefined);
  assertLabels(estimated, {
    usageBasis: "estimated",
    contextBasis: "total-window",
    usageEstimate: true,
    contextEstimate: false,
    estimate: true,
  });
  assert.deepEqual(estimated.scoreInput, {
    items: [
      { kind: "skill", tokens: 30, loaded: true },
      {
        kind: "tool",
        tokens: 15,
        loaded: true,
        definitionInContext: true,
      },
    ],
    totalContext: 2_000,
  });
  const estimatedScore = calculateLoadScore(estimated.scoreInput);
  assert.equal(estimatedScore.itemCount, 2);
  assert.equal(estimatedScore.tokensUsed, 45);
  assert.equal(estimatedScore.contextCapacity, 2_000);

  // Observed synthetic text must not be persisted in bridged state or score input.
  const serialized = JSON.stringify({
    state: estimated,
    scoreInput: getScoreInput(estimated),
  });
  assert.equal(serialized.includes("a".repeat(20)), false);
  assert.equal(serialized.includes("b".repeat(20)), false);

  // 3. Supply a free-space reading while expanding the skill with a second part.
  // Pre-observation resident snapshot: skill 30 + tool 15 = 45.
  // Available capacity: 955 free + 45 resident = 1,000.
  const expandedFirst = applyUsageContext(
    estimated,
    { events: firstExpansionEvents() },
    midSession(955, WINDOW),
  );
  assert.equal(expandedFirst.context.measurement.freeSpace, 955);
  assert.deepEqual(
    tokensById(expandedFirst.context.measurement.residentItems),
    {
      [SKILL_ID]: 30,
      [TOOL_ID]: 15,
    },
  );
  assert.deepEqual(tokensById(expandedFirst.context.items), {
    [SKILL_ID]: 60,
    [TOOL_ID]: 15,
  });
  assertLabels(expandedFirst, {
    usageBasis: "estimated",
    contextBasis: "free-space",
    usageEstimate: true,
    contextEstimate: false,
    estimate: true,
  });
  assert.deepEqual(expandedFirst.scoreInput, {
    items: [
      {
        kind: "skill",
        tokens: 60,
        loaded: true,
        resident: true,
        residentTokens: 30,
      },
      {
        kind: "tool",
        tokens: 15,
        loaded: true,
        definitionInContext: true,
        resident: true,
        residentTokens: 15,
      },
    ],
    freeContext: 955,
  });
  const firstExpansionScore = calculateLoadScore(expandedFirst.scoreInput);
  assert.equal(firstExpansionScore.itemCount, 2);
  assert.equal(firstExpansionScore.tokensUsed, 75);
  assert.equal(firstExpansionScore.contextCapacity, 1_000);

  // 4. Unload the skill with text retained.
  // Pre-observation resident snapshot: skill 60 + tool 15 = 75.
  // Available capacity: 925 free + 75 resident = 1,000.
  const unloaded = applyUsageContext(
    expandedFirst,
    { events: unloadedRetainedEvents() },
    midSession(925, WINDOW),
  );
  const retainedSkill = unloaded.items.find((item) => item.id === SKILL_ID);
  assert.equal(retainedSkill.loaded, false);
  assert.equal(retainedSkill.inContext, true);
  assert.equal(retainedSkill.resident, true);
  assert.equal(retainedSkill.estimated, true);
  assert.deepEqual(tokensById(unloaded.context.measurement.residentItems), {
    [SKILL_ID]: 60,
    [TOOL_ID]: 15,
  });
  assertLabels(unloaded, {
    usageBasis: "estimated",
    contextBasis: "free-space",
    usageEstimate: true,
    contextEstimate: false,
    estimate: true,
  });
  assert.deepEqual(unloaded.scoreInput, {
    items: [
      {
        kind: "skill",
        tokens: 60,
        loaded: true,
        resident: true,
        residentTokens: 60,
      },
      {
        kind: "tool",
        tokens: 15,
        loaded: true,
        definitionInContext: true,
        resident: true,
        residentTokens: 15,
      },
    ],
    freeContext: 925,
  });
  const unloadedScore = calculateLoadScore(unloaded.scoreInput);
  assert.equal(unloadedScore.itemCount, 2);
  assert.equal(unloadedScore.tokensUsed, 75);
  assert.equal(unloadedScore.contextCapacity, 1_000);

  // 5. Replace estimates with a complete reported snapshot.
  // Refuse a mid-session correction without a fresh measurement and keep state untouched.
  const completeReport = {
    basis: "reported",
    items: [
      {
        kind: "skill",
        name: "guide",
        tokens: 50,
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 60,
      },
      {
        kind: "tool",
        serverId: "docs-srv",
        name: "guide",
        tokens: 25,
        loaded: true,
        resident: true,
        residentTokens: 15,
      },
    ],
  };
  const beforeRefusal = structuredClone(unloaded);
  assert.throws(
    () => applyUsageContext(unloaded, completeReport),
    /fresh measurement/,
  );
  assert.deepEqual(unloaded, beforeRefusal);

  // Apply the complete report with a fresh free-space reading.
  // Pre-correction resident snapshot remains 60 + 15 = 75 -> 925 + 75 = 1,000.
  const reported = applyUsageContext(
    unloaded,
    completeReport,
    midSession(925, WINDOW),
  );
  assert.deepEqual(tokensById(reported.context.measurement.residentItems), {
    [SKILL_ID]: 60,
    [TOOL_ID]: 15,
  });
  assert.deepEqual(tokensById(reported.context.items), {
    [SKILL_ID]: 50,
    [TOOL_ID]: 25,
  });
  assert.equal(
    reported.items.every((item) => item.estimated === false),
    true,
  );
  assertLabels(reported, {
    usageBasis: "reported",
    contextBasis: "free-space",
    usageEstimate: false,
    contextEstimate: false,
    estimate: false,
  });
  assert.deepEqual(reported.scoreInput, {
    items: [
      {
        kind: "skill",
        tokens: 50,
        loaded: true,
        resident: true,
        residentTokens: 60,
      },
      {
        kind: "tool",
        tokens: 25,
        loaded: true,
        definitionInContext: true,
        resident: true,
        residentTokens: 15,
      },
    ],
    freeContext: 925,
  });
  const reportedScore = calculateLoadScore(reported.scoreInput);
  assert.equal(reportedScore.itemCount, 2);
  assert.equal(reportedScore.tokensUsed, 75);
  assert.equal(reportedScore.contextCapacity, 1_000);

  // 6. Second expansion after the complete report.
  // Pre-expansion resident snapshot uses the reported sizes: 50 + 25 = 75.
  // Available capacity: 885 free + 75 resident = 960; numerator follows current usage 90 + 25 = 115.
  const expandedSecond = applyUsageContext(
    reported,
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "guide",
          tokens: 90,
          loaded: false,
          inContext: true,
          resident: true,
          residentTokens: 50,
        },
        {
          kind: "tool",
          serverId: "docs-srv",
          name: "guide",
          tokens: 25,
          loaded: true,
          resident: true,
          residentTokens: 25,
        },
      ],
    },
    midSession(885, WINDOW),
  );
  assert.deepEqual(
    tokensById(expandedSecond.context.measurement.residentItems),
    {
      [SKILL_ID]: 50,
      [TOOL_ID]: 25,
    },
  );
  assert.deepEqual(tokensById(expandedSecond.context.items), {
    [SKILL_ID]: 90,
    [TOOL_ID]: 25,
  });
  assertLabels(expandedSecond, {
    usageBasis: "reported",
    contextBasis: "free-space",
    usageEstimate: false,
    contextEstimate: false,
    estimate: false,
  });
  assert.deepEqual(expandedSecond.scoreInput, {
    items: [
      {
        kind: "skill",
        tokens: 90,
        loaded: true,
        resident: true,
        residentTokens: 50,
      },
      {
        kind: "tool",
        tokens: 25,
        loaded: true,
        definitionInContext: true,
        resident: true,
        residentTokens: 25,
      },
    ],
    freeContext: 885,
  });
  const secondExpansionScore = calculateLoadScore(expandedSecond.scoreInput);
  assert.equal(secondExpansionScore.itemCount, 2);
  assert.equal(secondExpansionScore.tokensUsed, 115);
  assert.equal(secondExpansionScore.contextCapacity, 960);

  // 7. Chat growth alone (same items, smaller freeSpace) must not alter capacity or score.
  const afterChat = applyUsageContext(
    expandedSecond,
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "guide",
          tokens: 90,
          loaded: false,
          inContext: true,
          resident: true,
          residentTokens: 50,
        },
        {
          kind: "tool",
          serverId: "docs-srv",
          name: "guide",
          tokens: 25,
          loaded: true,
          resident: true,
          residentTokens: 25,
        },
      ],
    },
    midSession(500, WINDOW),
  );
  assert.equal(afterChat, expandedSecond);
  assert.equal(afterChat.context.available.tokens, 960);
  assert.deepEqual(
    calculateLoadScore(afterChat.scoreInput),
    secondExpansionScore,
  );
});

test("tracks usage and capacity estimate labels independently when a report disappears", () => {
  const start = startUsageContext({
    report: { totalWindow: WINDOW, freeSpace: null },
    userSetting: null,
  });

  // Reported usage + free-space reading: neither is estimated.
  const reported = applyUsageContext(
    start,
    contextUsage({
      events: baseEvents(),
      reported: [
        {
          kind: "skill",
          name: "guide",
          tokens: 40,
          loaded: true,
          resident: true,
        },
        {
          kind: "tool",
          serverId: "docs-srv",
          name: "guide",
          tokens: 20,
          loaded: true,
          resident: true,
        },
      ],
    }),
    midSession(940, WINDOW),
  );
  assertLabels(reported, {
    usageBasis: "reported",
    contextBasis: "free-space",
    usageEstimate: false,
    contextEstimate: false,
    estimate: false,
  });
  assert.deepEqual(reported.scoreInput, {
    items: [
      {
        kind: "skill",
        tokens: 40,
        loaded: true,
        resident: true,
        residentTokens: 40,
      },
      {
        kind: "tool",
        tokens: 20,
        loaded: true,
        definitionInContext: true,
        resident: true,
        residentTokens: 20,
      },
    ],
    freeContext: 940,
  });
  assert.equal(calculateLoadScore(reported.scoreInput).contextCapacity, 1_000);

  // Report disappears (both item report and free-space reading vanish).
  const afterDisappear = applyUsageContext(
    reported,
    contextUsage({ events: baseEvents() }),
    midSession(null, WINDOW),
  );
  assert.equal(afterDisappear.context.measurement, undefined);
  assertLabels(afterDisappear, {
    usageBasis: "estimated",
    contextBasis: "total-window",
    usageEstimate: true,
    contextEstimate: true,
    estimate: true,
  });
  assert.deepEqual(afterDisappear.scoreInput, {
    items: [
      { kind: "skill", tokens: 30, loaded: true },
      {
        kind: "tool",
        tokens: 15,
        loaded: true,
        definitionInContext: true,
      },
    ],
    totalContext: 2_000,
  });
  const disappearScore = calculateLoadScore(afterDisappear.scoreInput);
  assert.equal(disappearScore.itemCount, 2);
  assert.equal(disappearScore.tokensUsed, 45);
  assert.equal(disappearScore.contextCapacity, 2_000);

  // Reported usage with only a user setting: capacity is estimated, usage is not.
  const userSettingStart = startUsageContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: 1_500,
  });
  const reportedWithUserSetting = applyUsageContext(userSettingStart, {
    basis: "reported",
    items: [
      {
        kind: "skill",
        name: "guide",
        tokens: 50,
        loaded: true,
        resident: false,
      },
    ],
  });
  assertLabels(reportedWithUserSetting, {
    usageBasis: "reported",
    contextBasis: "user-setting",
    usageEstimate: false,
    contextEstimate: true,
    estimate: true,
  });
  assert.deepEqual(reportedWithUserSetting.scoreInput, {
    items: [{ kind: "skill", tokens: 50, loaded: true }],
    totalContext: 1_500,
  });

  // Estimated usage with unknown capacity: both are estimated.
  const unknownStart = startUsageContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: null,
  });
  const unknownEstimated = applyUsageContext(unknownStart, {
    events: baseEvents(),
  });
  assertLabels(unknownEstimated, {
    usageBasis: "estimated",
    contextBasis: "unknown",
    usageEstimate: true,
    contextEstimate: true,
    estimate: true,
  });
  assert.deepEqual(unknownEstimated.scoreInput, {
    items: [
      { kind: "skill", tokens: 30, loaded: true },
      {
        kind: "tool",
        tokens: 15,
        loaded: true,
        definitionInContext: true,
      },
    ],
  });
});

test("starts a new session cleanly without carrying retained items or measurements from an earlier session", () => {
  const firstStart = startUsageContext({
    report: { totalWindow: WINDOW, freeSpace: null },
    userSetting: null,
  });
  const firstLoaded = applyUsageContext(
    firstStart,
    { events: unloadedRetainedEvents() },
    midSession(925, WINDOW),
  );
  const firstSnapshot = structuredClone(firstLoaded);

  const secondSession = startUsageContext({
    report: { totalWindow: 1_200, freeSpace: null },
    userSetting: null,
  });
  assert.deepEqual(secondSession.items, []);
  assert.deepEqual(secondSession.context.items, []);
  assert.equal(secondSession.context.measurement, undefined);
  assert.deepEqual(secondSession.context.available, {
    tokens: 1_200,
    basis: "total-window",
    estimate: false,
  });
  assertLabels(secondSession, {
    usageBasis: "reported",
    contextBasis: "total-window",
    usageEstimate: false,
    contextEstimate: false,
    estimate: false,
  });
  assert.deepEqual(secondSession.scoreInput, {
    items: [],
    totalContext: 1_200,
  });

  // Loading only the same-named tool in the new session excludes prior session items.
  const secondLoaded = applyUsageContext(
    secondSession,
    {
      basis: "reported",
      items: [
        {
          kind: "tool",
          serverId: "docs-srv",
          name: "guide",
          tokens: 12,
          loaded: true,
          resident: true,
        },
      ],
    },
    startMeasure(1_200),
  );
  assert.equal(secondLoaded.items.length, 1);
  assert.deepEqual(secondLoaded.scoreInput, {
    items: [
      {
        kind: "tool",
        tokens: 12,
        loaded: true,
        definitionInContext: true,
      },
    ],
    totalContext: 1_200,
  });
  const secondScore = calculateLoadScore(secondLoaded.scoreInput);
  assert.equal(secondScore.itemCount, 1);
  assert.equal(secondScore.tokensUsed, 12);
  assert.equal(secondScore.contextCapacity, 1_200);

  // Earlier session state remains unchanged.
  assert.deepEqual(firstLoaded, firstSnapshot);
});

test("rejects duplicate same-named tool ids in a reported snapshot without mutating state", () => {
  const start = startUsageContext({
    report: { totalWindow: WINDOW, freeSpace: null },
    userSetting: null,
  });
  const measured = applyUsageContext(
    start,
    { events: baseEvents() },
    midSession(955, WINDOW),
  );
  const snapshot = structuredClone(measured);

  assert.throws(
    () =>
      applyUsageContext(
        measured,
        {
          basis: "reported",
          items: [
            {
              kind: "tool",
              serverId: "docs-srv",
              name: "guide",
              tokens: 10,
              loaded: true,
              resident: true,
            },
            {
              kind: "tool",
              serverId: "docs-srv",
              name: "guide",
              tokens: 20,
              loaded: true,
              resident: true,
            },
          ],
        },
        midSession(955, WINDOW),
      ),
    /Duplicate/,
  );

  assert.deepEqual(measured, snapshot);
});
