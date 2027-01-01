import test from "node:test";
import assert from "node:assert/strict";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const TOTAL_WINDOW = 100_000;
const INITIAL_FREE = 18_000;
const SKILL_OLD_TOKENS = 1_200;
const SKILL_ANCHOR_TOKENS = 800;
const TOOL_NEW_TOKENS = 1_200; // Matches SKILL_OLD_TOKENS exactly
const TOOL_NEW_EXPANDED_TOKENS = 1_700;
const CHAT_DROP_TOKENS = 2_500;
const FALLBACK_CAPACITY = 25_000;
const UPDATED_FALLBACK_CAPACITY = 30_000;

const skill = (id, tokens) => ({ id, kind: "skill", tokens });
const tool = (id, tokens, extra = {}) => ({
  id,
  kind: "tool",
  tokens,
  ...extra,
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

const fallbackMeasured = (userSetting, totalWindow = null) => ({
  phase: "mid-session",
  report: { totalWindow, freeSpace: null },
  userSetting,
});

function independentScore({ count, tokens, capacity, multiplier = 5n }) {
  if (capacity === null || capacity === 0) {
    return {
      itemCount: count,
      tokensUsed: tokens,
      contextCapacity: capacity,
      display: "unknown",
      level: null,
    };
  }
  const c = BigInt(count);
  const t = BigInt(tokens);
  const cap = BigInt(capacity);
  // score = (count + multiplier * (tokens / capacity) * 100) / 2
  const num = c * cap + 100n * multiplier * t;
  const den = 2n * cap;
  const tenths = (20n * num + den) / (2n * den);
  const whole = tenths / 10n;
  const frac = tenths % 10n;
  const display = frac === 0n ? `${whole}` : `${whole}.${frac}`;
  const level =
    tenths >= 750n
      ? "strong-warning"
      : tenths >= 500n
        ? "slow-down"
        : tenths >= 250n
          ? "warning"
          : "good";
  return {
    itemCount: count,
    tokensUsed: tokens,
    contextCapacity: capacity,
    display,
    level,
  };
}

function assertArithmeticAndScore(state, expected, label) {
  const input = toLoadScoreInput(state);
  const score = calculateLoadScore(input);

  assert.equal(state.available.basis, expected.basis, `${label}: basis`);
  assert.equal(
    state.available.estimate,
    expected.estimate,
    `${label}: estimate`,
  );
  assert.equal(
    state.available.tokens,
    expected.capacity,
    `${label}: available.tokens`,
  );

  if (expected.freeSpace !== undefined) {
    assert.ok(state.measurement, `${label}: measurement must be present`);
    assert.equal(
      state.measurement.freeSpace,
      expected.freeSpace,
      `${label}: measurement.freeSpace`,
    );
    const measuredResidentSum = state.measurement.residentItems.reduce(
      (sum, item) => sum + item.tokens,
      0,
    );
    assert.equal(
      measuredResidentSum,
      expected.measuredResidentSum,
      `${label}: measured resident sum`,
    );
    assert.equal(
      expected.freeSpace + measuredResidentSum,
      expected.capacity,
      `${label}: explicit free + measured resident`,
    );
    assert.equal(
      input.freeContext,
      expected.freeSpace,
      `${label}: input.freeContext`,
    );
    assert.equal(
      input.totalContext,
      undefined,
      `${label}: input.totalContext omitted when measured`,
    );
  } else {
    assert.equal(
      state.measurement,
      undefined,
      `${label}: measurement must be omitted without free space`,
    );
    assert.equal(
      input.freeContext,
      undefined,
      `${label}: input.freeContext omitted without free space`,
    );
    assert.equal(
      input.totalContext,
      expected.capacity ?? undefined,
      `${label}: input.totalContext`,
    );
  }

  const ref = independentScore({
    count: expected.itemCount,
    tokens: expected.tokensUsed,
    capacity: expected.capacity,
  });
  assert.equal(
    score.contextCapacity,
    ref.contextCapacity,
    `${label}: capacity`,
  );
  assert.equal(score.itemCount, ref.itemCount, `${label}: itemCount`);
  assert.equal(score.tokensUsed, ref.tokensUsed, `${label}: tokensUsed`);
  assert.equal(score.display, ref.display, `${label}: display`);
  assert.equal(score.level, ref.level, `${label}: level`);
  return { input, score };
}

test("same-size resident exchange with removed skill never transfers measured ownership before remeasurement", () => {
  const skillOld = skill("skill-old", SKILL_OLD_TOKENS);
  const skillAnchor = skill("skill-anchor", SKILL_ANCHOR_TOKENS);
  const toolNew = tool("tool-new", TOOL_NEW_TOKENS);
  const toolNewExpanded = tool("tool-new", TOOL_NEW_EXPANDED_TOKENS);
  const baselineSnapshot = [skillOld, skillAnchor];
  const baselineResidentSum = SKILL_OLD_TOKENS + SKILL_ANCHOR_TOKENS;
  const baselineCapacity = INITIAL_FREE + baselineResidentSum;

  const start = startContext({
    report: { totalWindow: TOTAL_WINDOW, freeSpace: null },
    userSetting: null,
  });
  assertArithmeticAndScore(
    start,
    {
      basis: "total-window",
      estimate: false,
      capacity: TOTAL_WINDOW,
      itemCount: 0,
      tokensUsed: 0,
    },
    "start",
  );

  // Establish a measured baseline with two resident skills.
  const baseline = changeContext(
    start,
    { type: "load", items: baselineSnapshot },
    midSession(INITIAL_FREE),
    baselineSnapshot,
  );
  const baselineCopy = structuredClone(baseline);
  assertArithmeticAndScore(
    baseline,
    {
      basis: "free-space",
      estimate: false,
      freeSpace: INITIAL_FREE,
      measuredResidentSum: baselineResidentSum,
      capacity: baselineCapacity,
      itemCount: 2,
      tokensUsed: baselineResidentSum,
    },
    "baseline",
  );

  // Step 1: Remove skill-old before the next free-space report.
  const afterRemoval = changeContext(
    baseline,
    { type: "unload", ids: ["skill-old"], removedIds: ["skill-old"] },
    midSession(INITIAL_FREE),
    baselineSnapshot,
  );
  assert.deepEqual(baseline, baselineCopy, "baseline state must not mutate");
  const afterRemovalCopy = structuredClone(afterRemoval);
  assert.deepEqual(afterRemoval.items, [skillAnchor]);
  assert.deepEqual(afterRemoval.measurement.residentItems, [
    skillOld,
    skillAnchor,
  ]);
  const removalCheck = assertArithmeticAndScore(
    afterRemoval,
    {
      basis: "free-space",
      estimate: false,
      freeSpace: INITIAL_FREE,
      measuredResidentSum: baselineResidentSum,
      capacity: baselineCapacity,
      itemCount: 1,
      tokensUsed: SKILL_ANCHOR_TOKENS,
    },
    "after removal",
  );
  assert.deepEqual(removalCheck.input.items, [
    {
      kind: "skill",
      tokens: SKILL_ANCHOR_TOKENS,
      loaded: true,
      resident: true,
      residentTokens: SKILL_ANCHOR_TOKENS,
    },
    {
      kind: "skill",
      tokens: SKILL_OLD_TOKENS,
      loaded: false,
      inContext: false,
      resident: true,
      residentTokens: SKILL_OLD_TOKENS,
    },
  ]);

  // Step 2: Load a tool occupying the exact same number of tokens as skill-old.
  const afterReplacement = changeContext(
    afterRemoval,
    { type: "load", items: [toolNew] },
    midSession(INITIAL_FREE),
    baselineSnapshot,
  );
  assert.deepEqual(
    afterRemoval,
    afterRemovalCopy,
    "afterRemoval state must not mutate",
  );
  const afterReplacementCopy = structuredClone(afterReplacement);
  assert.deepEqual(afterReplacement.items, [
    skillAnchor,
    tool("tool-new", TOOL_NEW_TOKENS),
  ]);
  // Measured ownership stays with skill-old and skill-anchor, NOT tool-new.
  assert.deepEqual(afterReplacement.measurement.residentItems, [
    skillOld,
    skillAnchor,
  ]);
  const replacementCheck = assertArithmeticAndScore(
    afterReplacement,
    {
      basis: "free-space",
      estimate: false,
      freeSpace: INITIAL_FREE,
      measuredResidentSum: baselineResidentSum,
      capacity: baselineCapacity,
      itemCount: 2,
      tokensUsed: SKILL_ANCHOR_TOKENS + TOOL_NEW_TOKENS,
    },
    "after equal-size replacement",
  );
  assert.equal(
    replacementCheck.score.tokensUsed,
    baselineResidentSum,
    "equal-size replacement keeps the same current token total",
  );
  assert.deepEqual(replacementCheck.input.items, [
    {
      kind: "skill",
      tokens: SKILL_ANCHOR_TOKENS,
      loaded: true,
      resident: true,
      residentTokens: SKILL_ANCHOR_TOKENS,
    },
    {
      kind: "tool",
      tokens: TOOL_NEW_TOKENS,
      loaded: true,
    },
    {
      kind: "skill",
      tokens: SKILL_OLD_TOKENS,
      loaded: false,
      inContext: false,
      resident: true,
      residentTokens: SKILL_OLD_TOKENS,
    },
  ]);
  // Confirm tool-new specifically did not inherit resident ownership.
  const toolNewEntry = replacementCheck.input.items.find(
    (entry) => entry.kind === "tool",
  );
  assert.equal(toolNewEntry.resident, undefined);
  assert.equal(toolNewEntry.residentTokens, undefined);

  // Step 3: Expand tool-new before the next free-space report.
  const afterExpansion = changeContext(
    afterReplacement,
    { type: "expand", items: [toolNewExpanded] },
    midSession(INITIAL_FREE),
    baselineSnapshot,
  );
  assert.deepEqual(
    afterReplacement,
    afterReplacementCopy,
    "afterReplacement state must not mutate",
  );
  assert.deepEqual(afterExpansion.measurement.residentItems, [
    skillOld,
    skillAnchor,
  ]);
  const expansionCheck = assertArithmeticAndScore(
    afterExpansion,
    {
      basis: "free-space",
      estimate: false,
      freeSpace: INITIAL_FREE,
      measuredResidentSum: baselineResidentSum,
      capacity: baselineCapacity,
      itemCount: 2,
      tokensUsed: SKILL_ANCHOR_TOKENS + TOOL_NEW_EXPANDED_TOKENS,
    },
    "after expansion before remeasurement",
  );
  const expandedToolEntry = expansionCheck.input.items.find(
    (entry) => entry.kind === "tool",
  );
  assert.equal(expandedToolEntry.resident, undefined);
  assert.equal(expandedToolEntry.residentTokens, undefined);

  // Chat-only interval: without a context change, score and capacity stay continuous.
  const preChatScore = expansionCheck.score;
  const postChatCheckScore = calculateLoadScore(
    toLoadScoreInput(afterExpansion),
  );
  assert.equal(postChatCheckScore.display, preChatScore.display);
  assert.equal(
    postChatCheckScore.contextCapacity,
    preChatScore.contextCapacity,
  );
  assert.equal(postChatCheckScore.tokensUsed, preChatScore.tokensUsed);
  assert.equal(postChatCheckScore.itemCount, preChatScore.itemCount);
  assert.equal(afterExpansion.measurement.freeSpace, INITIAL_FREE);

  // Step 4: Remeasure with fresh free space reflecting the expansion and chat growth.
  const expansionDelta = TOOL_NEW_EXPANDED_TOKENS - SKILL_OLD_TOKENS;
  const freshFree = INITIAL_FREE - expansionDelta - CHAT_DROP_TOKENS;
  const freshSnapshot = [skillAnchor, toolNewExpanded];
  const freshResidentSum = SKILL_ANCHOR_TOKENS + TOOL_NEW_EXPANDED_TOKENS;
  const afterRemeasurement = changeContext(
    afterExpansion,
    { type: "load", items: [] },
    midSession(freshFree),
    freshSnapshot,
  );
  assert.deepEqual(afterRemeasurement.measurement.residentItems, [
    skillAnchor,
    { id: "tool-new", kind: "tool", tokens: TOOL_NEW_EXPANDED_TOKENS },
  ]);
  const remeasureCheck = assertArithmeticAndScore(
    afterRemeasurement,
    {
      basis: "free-space",
      estimate: false,
      freeSpace: freshFree,
      measuredResidentSum: freshResidentSum,
      capacity: baselineCapacity - CHAT_DROP_TOKENS,
      itemCount: 2,
      tokensUsed: freshResidentSum,
    },
    "after remeasurement post-chat",
  );
  assert.deepEqual(remeasureCheck.input.items, [
    {
      kind: "skill",
      tokens: SKILL_ANCHOR_TOKENS,
      loaded: true,
      resident: true,
      residentTokens: SKILL_ANCHOR_TOKENS,
    },
    {
      kind: "tool",
      tokens: TOOL_NEW_EXPANDED_TOKENS,
      loaded: true,
      resident: true,
      residentTokens: TOOL_NEW_EXPANDED_TOKENS,
    },
  ]);

  // Removing tool-new after remeasurement keeps its measured tokens in capacity.
  const afterToolRemoval = changeContext(
    afterRemeasurement,
    { type: "unload", ids: ["tool-new"], removedIds: ["tool-new"] },
    midSession(freshFree),
    freshSnapshot,
  );
  const toolRemovalCheck = assertArithmeticAndScore(
    afterToolRemoval,
    {
      basis: "free-space",
      estimate: false,
      freeSpace: freshFree,
      measuredResidentSum: freshResidentSum,
      capacity: baselineCapacity - CHAT_DROP_TOKENS,
      itemCount: 1,
      tokensUsed: SKILL_ANCHOR_TOKENS,
    },
    "after removing remeasured tool",
  );
  assert.deepEqual(toolRemovalCheck.input.items, [
    {
      kind: "skill",
      tokens: SKILL_ANCHOR_TOKENS,
      loaded: true,
      resident: true,
      residentTokens: SKILL_ANCHOR_TOKENS,
    },
    {
      kind: "tool",
      tokens: TOOL_NEW_EXPANDED_TOKENS,
      loaded: false,
      inContext: false,
      resident: true,
      residentTokens: TOOL_NEW_EXPANDED_TOKENS,
    },
  ]);
});

test("same-size exchange variant where unloaded skill remains in conversation keeps ownership and avoids double counting", () => {
  const skillOld = skill("skill-old", SKILL_OLD_TOKENS);
  const skillAnchor = skill("skill-anchor", SKILL_ANCHOR_TOKENS);
  const toolNew = tool("tool-new", TOOL_NEW_TOKENS);
  const toolNewExpanded = tool("tool-new", TOOL_NEW_EXPANDED_TOKENS);
  const baselineSnapshot = [skillOld, skillAnchor];
  const baselineResidentSum = SKILL_OLD_TOKENS + SKILL_ANCHOR_TOKENS;
  const baselineCapacity = INITIAL_FREE + baselineResidentSum;

  const start = startContext({
    report: { totalWindow: TOTAL_WINDOW, freeSpace: null },
    userSetting: null,
  });
  const baseline = changeContext(
    start,
    { type: "load", items: baselineSnapshot },
    midSession(INITIAL_FREE),
    baselineSnapshot,
  );

  // Unload skill-old WITHOUT removedIds so its text remains in conversation.
  const retainedUnload = changeContext(
    baseline,
    { type: "unload", ids: ["skill-old"] },
    midSession(INITIAL_FREE),
    baselineSnapshot,
  );
  assert.deepEqual(retainedUnload.items, [skillOld, skillAnchor]);
  assertArithmeticAndScore(
    retainedUnload,
    {
      basis: "free-space",
      estimate: false,
      freeSpace: INITIAL_FREE,
      measuredResidentSum: baselineResidentSum,
      capacity: baselineCapacity,
      itemCount: 2,
      tokensUsed: baselineResidentSum,
    },
    "retained unload",
  );

  // Load same-size tool-new; skill-old remains counted once and keeps ownership.
  const afterReplacement = changeContext(
    retainedUnload,
    { type: "load", items: [toolNew] },
    midSession(INITIAL_FREE),
    baselineSnapshot,
  );
  assert.deepEqual(afterReplacement.items, [skillOld, skillAnchor, toolNew]);
  assert.deepEqual(afterReplacement.measurement.residentItems, [
    skillOld,
    skillAnchor,
  ]);
  const replacementCheck = assertArithmeticAndScore(
    afterReplacement,
    {
      basis: "free-space",
      estimate: false,
      freeSpace: INITIAL_FREE,
      measuredResidentSum: baselineResidentSum,
      capacity: baselineCapacity,
      itemCount: 3,
      tokensUsed: SKILL_OLD_TOKENS + SKILL_ANCHOR_TOKENS + TOOL_NEW_TOKENS,
    },
    "retained replacement",
  );
  const replacementTool = replacementCheck.input.items.find(
    (entry) => entry.kind === "tool",
  );
  assert.equal(replacementTool.resident, undefined);
  assert.equal(replacementTool.residentTokens, undefined);

  // Expand tool-new before remeasurement.
  const afterExpansion = changeContext(
    afterReplacement,
    { type: "expand", items: [toolNewExpanded] },
    midSession(INITIAL_FREE),
    baselineSnapshot,
  );
  assertArithmeticAndScore(
    afterExpansion,
    {
      basis: "free-space",
      estimate: false,
      freeSpace: INITIAL_FREE,
      measuredResidentSum: baselineResidentSum,
      capacity: baselineCapacity,
      itemCount: 3,
      tokensUsed:
        SKILL_OLD_TOKENS + SKILL_ANCHOR_TOKENS + TOOL_NEW_EXPANDED_TOKENS,
    },
    "retained expansion before remeasurement",
  );

  // Remeasure with fresh free space reflecting retained skill-old + expanded tool-new.
  const freshFree = INITIAL_FREE - TOOL_NEW_EXPANDED_TOKENS;
  const freshSnapshot = [skillOld, skillAnchor, toolNewExpanded];
  const freshResidentSum =
    SKILL_OLD_TOKENS + SKILL_ANCHOR_TOKENS + TOOL_NEW_EXPANDED_TOKENS;
  const afterRemeasurement = changeContext(
    afterExpansion,
    { type: "load", items: [] },
    midSession(freshFree),
    freshSnapshot,
  );
  assert.deepEqual(afterRemeasurement.measurement.residentItems, [
    skillOld,
    skillAnchor,
    { id: "tool-new", kind: "tool", tokens: TOOL_NEW_EXPANDED_TOKENS },
  ]);
  const remeasureCheck = assertArithmeticAndScore(
    afterRemeasurement,
    {
      basis: "free-space",
      estimate: false,
      freeSpace: freshFree,
      measuredResidentSum: freshResidentSum,
      capacity: baselineCapacity,
      itemCount: 3,
      tokensUsed: freshResidentSum,
    },
    "retained remeasurement",
  );
  assert.equal(
    remeasureCheck.input.items.every((entry) => entry.resident === true),
    true,
    "all three items own their measured tokens after remeasurement",
  );
});

test("user setting fallback and missing-report paths stay labelled as estimates across exchange steps", () => {
  const skillOld = skill("skill-old", SKILL_OLD_TOKENS);
  const skillAnchor = skill("skill-anchor", SKILL_ANCHOR_TOKENS);
  const toolNew = tool("tool-new", TOOL_NEW_TOKENS);
  const toolNewExpanded = tool("tool-new", TOOL_NEW_EXPANDED_TOKENS);

  const startFallback = startContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: FALLBACK_CAPACITY,
  });
  assertArithmeticAndScore(
    startFallback,
    {
      basis: "user-setting",
      estimate: true,
      capacity: FALLBACK_CAPACITY,
      itemCount: 0,
      tokensUsed: 0,
    },
    "fallback start",
  );

  const loaded = changeContext(
    startFallback,
    { type: "load", items: [skillOld, skillAnchor] },
    fallbackMeasured(FALLBACK_CAPACITY),
  );
  assertArithmeticAndScore(
    loaded,
    {
      basis: "user-setting",
      estimate: true,
      capacity: FALLBACK_CAPACITY,
      itemCount: 2,
      tokensUsed: SKILL_OLD_TOKENS + SKILL_ANCHOR_TOKENS,
    },
    "fallback loaded",
  );

  const removed = changeContext(
    loaded,
    { type: "unload", ids: ["skill-old"], removedIds: ["skill-old"] },
    fallbackMeasured(FALLBACK_CAPACITY),
  );
  assertArithmeticAndScore(
    removed,
    {
      basis: "user-setting",
      estimate: true,
      capacity: FALLBACK_CAPACITY,
      itemCount: 1,
      tokensUsed: SKILL_ANCHOR_TOKENS,
    },
    "fallback removed",
  );

  const replaced = changeContext(
    removed,
    { type: "load", items: [toolNew] },
    fallbackMeasured(FALLBACK_CAPACITY),
  );
  assertArithmeticAndScore(
    replaced,
    {
      basis: "user-setting",
      estimate: true,
      capacity: FALLBACK_CAPACITY,
      itemCount: 2,
      tokensUsed: SKILL_ANCHOR_TOKENS + TOOL_NEW_TOKENS,
    },
    "fallback replaced",
  );

  const expanded = changeContext(
    replaced,
    { type: "expand", items: [toolNewExpanded] },
    fallbackMeasured(FALLBACK_CAPACITY),
  );
  assertArithmeticAndScore(
    expanded,
    {
      basis: "user-setting",
      estimate: true,
      capacity: FALLBACK_CAPACITY,
      itemCount: 2,
      tokensUsed: SKILL_ANCHOR_TOKENS + TOOL_NEW_EXPANDED_TOKENS,
    },
    "fallback expanded",
  );

  // Updating the user setting preserves items and keeps the estimate label.
  const updatedSetting = changeContext(
    expanded,
    { type: "load", items: [] },
    fallbackMeasured(UPDATED_FALLBACK_CAPACITY),
  );
  assertArithmeticAndScore(
    updatedSetting,
    {
      basis: "user-setting",
      estimate: true,
      capacity: UPDATED_FALLBACK_CAPACITY,
      itemCount: 2,
      tokensUsed: SKILL_ANCHOR_TOKENS + TOOL_NEW_EXPANDED_TOKENS,
    },
    "fallback setting updated",
  );

  // Mid-session totalWindow fallback without freeSpace is also labelled as an estimate.
  const totalWindowEstimate = changeContext(
    updatedSetting,
    { type: "load", items: [] },
    fallbackMeasured(UPDATED_FALLBACK_CAPACITY, TOTAL_WINDOW),
  );
  assertArithmeticAndScore(
    totalWindowEstimate,
    {
      basis: "total-window",
      estimate: true,
      capacity: TOTAL_WINDOW,
      itemCount: 2,
      tokensUsed: SKILL_ANCHOR_TOKENS + TOOL_NEW_EXPANDED_TOKENS,
    },
    "mid-session totalWindow estimate",
  );

  // Missing report and missing userSetting produces unknown estimate.
  const unknown = changeContext(
    totalWindowEstimate,
    { type: "load", items: [] },
    fallbackMeasured(null, null),
  );
  assertArithmeticAndScore(
    unknown,
    {
      basis: "unknown",
      estimate: true,
      capacity: null,
      itemCount: 2,
      tokensUsed: SKILL_ANCHOR_TOKENS + TOOL_NEW_EXPANDED_TOKENS,
    },
    "unknown fallback",
  );
});
