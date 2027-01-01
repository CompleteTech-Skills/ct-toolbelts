import assert from "node:assert/strict";
import test from "node:test";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import {
  calculateLoadScore,
  calculateResidentTokenTotal,
} from "../packages/core/src/load-score.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
  updateUsageContextSetting,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";

const missingMeasure = (userSetting) => ({
  phase: "mid-session",
  report: { totalWindow: null, freeSpace: null },
  userSetting,
});

function expectedRawScore(itemCount, tokensUsed, capacity, multiplier = 5) {
  const percentUsed = (tokensUsed / capacity) * 100;
  return (itemCount + multiplier * percentUsed) / 2;
}

function assertSnapshot(state, expected, label) {
  const report = getScoreInput(state);
  const residentTokens = calculateResidentTokenTotal(report.input);
  const score = calculateLoadScore(report.input);

  assert.equal(report.usageBasis, expected.usageBasis, `${label}: usageBasis`);
  assert.equal(
    report.contextBasis,
    expected.contextBasis,
    `${label}: contextBasis`,
  );
  assert.equal(
    report.usageEstimate,
    expected.usageEstimate,
    `${label}: usageEstimate`,
  );
  assert.equal(
    report.contextEstimate,
    expected.contextEstimate,
    `${label}: contextEstimate`,
  );
  assert.equal(report.estimate, expected.estimate, `${label}: estimate`);
  assert.equal(
    residentTokens,
    expected.residentTokens,
    `${label}: resident contribution`,
  );
  assert.equal(
    score.contextCapacity,
    expected.capacity,
    `${label}: denominator`,
  );
  assert.equal(score.tokensUsed, expected.tokensUsed, `${label}: tokensUsed`);
  assert.equal(score.itemCount, expected.itemCount, `${label}: itemCount`);
  if (expected.capacity !== null) {
    assert.equal(
      score.rawScore,
      expectedRawScore(
        expected.itemCount,
        expected.tokensUsed,
        expected.capacity,
      ),
      `${label}: rawScore`,
    );
  }
  return { report, score, residentTokens };
}

test("fallback window change between estimated resident measurement and reported measurements updates denominator, flags, and final score", () => {
  const skillId = usageItemId({ kind: "skill", name: "writer" });
  const toolId = usageItemId({
    kind: "tool",
    serverId: "server-a",
    name: "search",
  });

  // 1. Start with missing reported sizes and an initial user fallback window.
  const start = startUsageContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: 12_000,
  });
  assertSnapshot(
    start,
    {
      usageBasis: "reported",
      contextBasis: "user-setting",
      usageEstimate: false,
      contextEstimate: true,
      estimate: true,
      residentTokens: 0,
      capacity: 12_000,
      tokensUsed: 0,
      itemCount: 0,
    },
    "start",
  );

  // 2. Initial estimated load of a skill (100 tokens) and a tool (200 tokens).
  const initialEvents = [
    { kind: "skill", name: "writer", event: "loaded", text: "a".repeat(400) },
    {
      kind: "tool",
      serverId: "server-a",
      name: "search",
      event: "loaded",
      text: "b".repeat(800),
    },
  ];
  const loaded = applyUsageContext(
    start,
    contextUsage({ events: initialEvents }),
    missingMeasure(12_000),
  );
  assertSnapshot(
    loaded,
    {
      usageBasis: "estimated",
      contextBasis: "user-setting",
      usageEstimate: true,
      contextEstimate: true,
      estimate: true,
      residentTokens: 0,
      capacity: 12_000,
      tokensUsed: 300,
      itemCount: 2,
    },
    "initial estimated load",
  );

  // 3. Estimated resident measurement while the skill expands (+150 -> 250)
  //    and the tool is called (+50 -> 250) and unloaded while remaining in context.
  const turnoverEvents = [
    ...initialEvents,
    {
      kind: "skill",
      name: "writer",
      event: "instructions-read",
      text: "c".repeat(600),
    },
    {
      kind: "tool",
      serverId: "server-a",
      name: "search",
      event: "called",
      text: "d".repeat(200),
    },
    {
      kind: "tool",
      serverId: "server-a",
      name: "search",
      event: "unloaded",
    },
  ];
  const estimatedResident = applyUsageContext(
    loaded,
    contextUsage({ events: turnoverEvents }),
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 8_000 },
      userSetting: 12_000,
    },
  );
  assert.deepEqual(estimatedResident.context.items, [
    { id: skillId, kind: "skill", tokens: 250 },
    { id: toolId, kind: "tool", tokens: 250, definitionInContext: true },
  ]);
  assert.equal(
    estimatedResident.items.find((item) => item.id === toolId)?.loaded,
    false,
  );
  assert.equal(
    estimatedResident.items.find((item) => item.id === toolId)?.inContext,
    true,
  );
  assertSnapshot(
    estimatedResident,
    {
      usageBasis: "estimated",
      contextBasis: "free-space",
      usageEstimate: true,
      contextEstimate: false,
      estimate: true,
      residentTokens: 300,
      capacity: 8_300,
      tokensUsed: 500,
      itemCount: 2,
    },
    "estimated resident measurement after skill expansion and called tool unload",
  );

  // 4. Fallback window change clears the prior free-space measurement, keeps the
  //    retained items and estimated token usage, and switches denominator to 4,000.
  const afterFallbackChange = updateUsageContextSetting(
    estimatedResident,
    4_000,
  );
  assert.equal(afterFallbackChange.context.measurement, undefined);
  assert.deepEqual(
    afterFallbackChange.context.items,
    estimatedResident.context.items,
  );
  assert.deepEqual(afterFallbackChange.items, estimatedResident.items);
  assertSnapshot(
    afterFallbackChange,
    {
      usageBasis: "estimated",
      contextBasis: "user-setting",
      usageEstimate: true,
      contextEstimate: true,
      estimate: true,
      residentTokens: 0,
      capacity: 4_000,
      tokensUsed: 500,
      itemCount: 2,
    },
    "after fallback window change",
  );

  // 5. Next reported measurement overrides the fallback setting with reported
  //    free space plus resident contribution from the retained items.
  const firstReportedItems = [
    {
      kind: "skill",
      name: "writer",
      tokens: 260,
      loaded: true,
      inContext: true,
      resident: true,
      residentTokens: 250,
    },
    {
      kind: "tool",
      serverId: "server-a",
      name: "search",
      tokens: 250,
      loaded: false,
      inContext: true,
      definitionInContext: true,
      resident: true,
      residentTokens: 250,
    },
  ];
  const reported = applyUsageContext(
    afterFallbackChange,
    { basis: "reported", items: firstReportedItems },
    {
      phase: "mid-session",
      report: { totalWindow: 12_000, freeSpace: 6_000 },
      userSetting: 4_000,
    },
  );
  const { score: reportedScore } = assertSnapshot(
    reported,
    {
      usageBasis: "reported",
      contextBasis: "free-space",
      usageEstimate: false,
      contextEstimate: false,
      estimate: false,
      residentTokens: 500,
      capacity: 6_500,
      tokensUsed: 510,
      itemCount: 2,
    },
    "next reported measurement",
  );
  const freshFirstScore = calculateLoadScore({
    freeContext: 6_000,
    items: firstReportedItems,
  });
  assert.deepEqual(reportedScore, freshFirstScore);

  // 6. Smaller reported free window tightens the denominator and matches a fresh
  //    computation from the actual reported snapshot.
  const smallerWindowItems = [
    {
      kind: "skill",
      name: "writer",
      tokens: 270,
      loaded: true,
      inContext: true,
      resident: true,
      residentTokens: 260,
    },
    {
      kind: "tool",
      serverId: "server-a",
      name: "search",
      tokens: 250,
      loaded: false,
      inContext: true,
      definitionInContext: true,
      resident: true,
      residentTokens: 250,
    },
  ];
  const smallerReported = applyUsageContext(
    reported,
    { basis: "reported", items: smallerWindowItems },
    {
      phase: "mid-session",
      report: { totalWindow: 12_000, freeSpace: 1_500 },
      userSetting: 4_000,
    },
  );
  const { score: finalScore } = assertSnapshot(
    smallerReported,
    {
      usageBasis: "reported",
      contextBasis: "free-space",
      usageEstimate: false,
      contextEstimate: false,
      estimate: false,
      residentTokens: 510,
      capacity: 2_010,
      tokensUsed: 520,
      itemCount: 2,
    },
    "smaller reported free window",
  );
  const freshFinalScore = calculateLoadScore({
    freeContext: 1_500,
    items: smallerWindowItems,
  });
  assert.deepEqual(finalScore, freshFinalScore);
  assert.ok(finalScore.rawScore > reportedScore.rawScore);
});

test("varying only conversational free space leaves state, resident contribution, basis flags, and score unchanged", () => {
  const start = startUsageContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: 10_000,
  });
  const baseEvents = [
    { kind: "skill", name: "writer", event: "loaded", text: "a".repeat(400) },
    {
      kind: "tool",
      serverId: "server-a",
      name: "search",
      event: "loaded",
      text: "b".repeat(800),
    },
  ];
  const loaded = applyUsageContext(
    start,
    contextUsage({ events: baseEvents }),
    missingMeasure(10_000),
  );
  const turnoverEvents = [
    ...baseEvents,
    {
      kind: "skill",
      name: "writer",
      event: "instructions-read",
      text: "c".repeat(400),
    },
    {
      kind: "tool",
      serverId: "server-a",
      name: "search",
      event: "called",
      text: "d".repeat(200),
    },
    {
      kind: "tool",
      serverId: "server-a",
      name: "search",
      event: "unloaded",
    },
  ];
  const measured = applyUsageContext(
    loaded,
    contextUsage({ events: turnoverEvents }),
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 7_000 },
      userSetting: 10_000,
    },
  );
  const beforeChat = assertSnapshot(
    measured,
    {
      usageBasis: "estimated",
      contextBasis: "free-space",
      usageEstimate: true,
      contextEstimate: false,
      estimate: true,
      residentTokens: 300,
      capacity: 7_300,
      tokensUsed: 450,
      itemCount: 2,
    },
    "before chat-only change",
  );

  // Chat consumes 3,500 tokens with no skill/tool change.
  const afterChatOnly = applyUsageContext(
    measured,
    contextUsage({ events: turnoverEvents }),
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 3_500 },
      userSetting: 10_000,
    },
  );
  assert.equal(afterChatOnly, measured);
  const afterChat = assertSnapshot(
    afterChatOnly,
    {
      usageBasis: "estimated",
      contextBasis: "free-space",
      usageEstimate: true,
      contextEstimate: false,
      estimate: true,
      residentTokens: 300,
      capacity: 7_300,
      tokensUsed: 450,
      itemCount: 2,
    },
    "after chat-only change",
  );
  assert.deepEqual(afterChat.score, beforeChat.score);
});

test("invalid fallback window updates are rejected without changing retained resident state", () => {
  const start = startUsageContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: 10_000,
  });
  const baseEvents = [
    { kind: "skill", name: "writer", event: "loaded", text: "a".repeat(400) },
  ];
  const loaded = applyUsageContext(
    start,
    contextUsage({ events: baseEvents }),
    missingMeasure(10_000),
  );
  const measured = applyUsageContext(
    loaded,
    contextUsage({
      events: [
        ...baseEvents,
        {
          kind: "skill",
          name: "writer",
          event: "instructions-read",
          text: "b".repeat(400),
        },
      ],
    }),
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 6_000 },
      userSetting: 10_000,
    },
  );
  const beforeReport = getScoreInput(measured);

  assert.throws(() => updateUsageContextSetting(measured, -1), RangeError);
  assert.throws(
    () => updateUsageContextSetting(measured, Number.NaN),
    RangeError,
  );
  assert.throws(
    () => updateUsageContextSetting(measured, Number.POSITIVE_INFINITY),
    RangeError,
  );

  assert.deepEqual(getScoreInput(measured), beforeReport);
});
