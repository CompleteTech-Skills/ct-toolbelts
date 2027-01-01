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

const guide = { kind: "skill", name: "guide" };
const notes = { kind: "skill", name: "notes" };

const guideId = usageItemId(guide);
const notesId = usageItemId(notes);

function fallbackWindow(userSetting) {
  return {
    phase: "mid-session",
    report: { totalWindow: null, freeSpace: null },
    userSetting,
  };
}

function measuredWindow(freeSpace) {
  return {
    phase: "mid-session",
    report: { totalWindow: null, freeSpace },
    userSetting: null,
  };
}

function skillTokenMap(items) {
  return Object.fromEntries(items.map(({ name, tokens }) => [name, tokens]));
}

function contextTokenMap(items) {
  return Object.fromEntries(items.map(({ id, tokens }) => [id, tokens]));
}

function checkState(state, expected) {
  const { input, ...labels } = getScoreInput(state);
  const {
    usageBasis,
    contextBasis,
    usageEstimate,
    contextEstimate,
    freeSpace,
    residents,
    current,
    capacity,
    itemCount,
    used,
    percentUsed,
    raw,
    display,
    level,
  } = expected;

  const estimate = usageEstimate || contextEstimate;
  assert.deepEqual(labels, {
    usageBasis,
    contextBasis,
    usageEstimate,
    contextEstimate,
    estimate,
  });

  for (const item of state.items) {
    assert.equal(item.estimated, usageEstimate);
  }

  assert.deepEqual(state.context.available, {
    basis: contextBasis,
    estimate: contextEstimate,
    tokens: capacity,
  });
  assert.deepEqual(contextTokenMap(state.context.items), current);

  if (freeSpace === null) {
    assert.equal(state.context.measurement, undefined);
    assert.equal(input.freeContext, undefined);
    assert.equal(input.totalContext, capacity);
  } else {
    assert.equal(input.freeContext, freeSpace);
    assert.equal(input.totalContext, undefined);
    assert.equal(state.context.measurement?.freeSpace, freeSpace);
    assert.deepEqual(
      contextTokenMap(state.context.measurement?.residentItems ?? []),
      residents,
    );
  }

  const inputResidents = Object.fromEntries(
    input.items
      .filter((item) => item.resident)
      .map((item) => [item.tokens, item.residentTokens]),
  );
  if (freeSpace === null) {
    assert.deepEqual(inputResidents, {});
  } else {
    const expectedResidentTotal = Object.values(residents).reduce(
      (sum, tokens) => sum + tokens,
      0,
    );
    const actualResidentTotal = input.items
      .filter((item) => item.resident)
      .reduce((sum, item) => sum + item.residentTokens, 0);
    assert.equal(actualResidentTotal, expectedResidentTotal);
  }

  const score = calculateLoadScore(input);
  assert.equal(score.itemCount, itemCount);
  assert.equal(score.tokensUsed, used);
  assert.equal(score.contextCapacity, capacity);
  assert.equal(score.percentUsed, percentUsed);
  assert.equal(score.rawScore, raw);
  assert.equal(score.display, display);
  assert.equal(score.level, level);
  return score;
}

test("switches window and item-size sources in opposite directions and back with matching handoff scores", () => {
  // Start on a fallback user-setting window with no reported items yet.
  const start = startUsageContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: 1_000,
  });

  // Step 1: Measured (reported) item totals paired with a fallback window.
  // guide = 60, notes = 40 -> used = 100, capacity = 1,000, percent = 10%.
  // Score = (2 + 5 * 10) / 2 = 26.
  const initialReported = [
    { ...guide, loaded: true, resident: true, tokens: 60 },
    { ...notes, loaded: true, resident: true, tokens: 40 },
  ];
  const reportedFallback = applyUsageContext(
    start,
    contextUsage({ events: [], reported: initialReported }),
    fallbackWindow(1_000),
  );
  const score1 = checkState(reportedFallback, {
    usageBasis: "reported",
    contextBasis: "user-setting",
    usageEstimate: false,
    contextEstimate: true,
    freeSpace: null,
    residents: {},
    current: { [guideId]: 60, [notesId]: 40 },
    capacity: 1_000,
    itemCount: 2,
    used: 100,
    percentUsed: 10,
    raw: 26,
    display: "26",
    level: "warning",
  });
  const reportedFallbackSnapshot = structuredClone(reportedFallback);

  // Step 2: Simultaneous opposite-direction handoff in one refresh.
  // Item sizes switch reported -> estimated (90 + 60 = 150 tokens).
  // Context window switches user-setting -> free-space (1,400 + pre-refresh 100 = 1,500).
  // Score = (2 + 5 * (150 / 1,500 * 100)) / 2 = 26 (equal displayed score).
  const events = [
    { ...guide, event: "loaded", text: "g".repeat(360) },
    { ...notes, event: "loaded", text: "n".repeat(240) },
  ];
  const estimatedMeasured = applyUsageContext(
    reportedFallback,
    contextUsage({ events }),
    measuredWindow(1_400),
  );
  const score2 = checkState(estimatedMeasured, {
    usageBasis: "estimated",
    contextBasis: "free-space",
    usageEstimate: true,
    contextEstimate: false,
    freeSpace: 1_400,
    residents: { [guideId]: 60, [notesId]: 40 },
    current: { [guideId]: 90, [notesId]: 60 },
    capacity: 1_500,
    itemCount: 2,
    used: 150,
    percentUsed: 10,
    raw: 26,
    display: "26",
    level: "warning",
  });
  assert.equal(score2.display, score1.display);
  assert.deepEqual(reportedFallback, reportedFallbackSnapshot);

  // Refused mid-session change without a fresh measurement leaves state unchanged.
  const estimatedMeasuredSnapshot = structuredClone(estimatedMeasured);
  const eventsWithExpansion = [
    ...events,
    { ...guide, event: "instructions-read", text: "i".repeat(360) },
    { ...notes, event: "unloaded", text: "", textMode: "current" },
  ];
  assert.throws(
    () =>
      applyUsageContext(
        estimatedMeasured,
        contextUsage({ events: eventsWithExpansion }),
      ),
    /fresh measurement/,
  );
  assert.deepEqual(estimatedMeasured, estimatedMeasuredSnapshot);

  // Step 3: Expand guide (+90 -> 180) and release notes (removed from context).
  // Pre-refresh residents are guide (90) + notes (60) = 150.
  // With freeSpace = 1,050, capacity = 1,200; used = 180 (1 item); percent = 15%.
  // Score = (1 + 5 * 15) / 2 = 38.
  const expandedAndReleased = applyUsageContext(
    estimatedMeasured,
    contextUsage({ events: eventsWithExpansion }),
    measuredWindow(1_050),
  );
  const score3 = checkState(expandedAndReleased, {
    usageBasis: "estimated",
    contextBasis: "free-space",
    usageEstimate: true,
    contextEstimate: false,
    freeSpace: 1_050,
    residents: { [guideId]: 90, [notesId]: 60 },
    current: { [guideId]: 180 },
    capacity: 1_200,
    itemCount: 1,
    used: 180,
    percentUsed: 15,
    raw: 38,
    display: "38",
    level: "warning",
  });
  const releasedItem = expandedAndReleased.items.find(
    (item) => item.id === notesId,
  );
  assert.equal(releasedItem?.loaded, false);
  assert.equal(releasedItem?.inContext, false);
  assert.equal(releasedItem?.tokens, 0);

  // Step 4: Chat-only interval leaves state, flags, residents, capacity and score unchanged.
  const afterChat = applyUsageContext(
    expandedAndReleased,
    contextUsage({ events: eventsWithExpansion }),
  );
  assert.equal(afterChat, expandedAndReleased);
  const scoreAfterChat = checkState(afterChat, {
    usageBasis: "estimated",
    contextBasis: "free-space",
    usageEstimate: true,
    contextEstimate: false,
    freeSpace: 1_050,
    residents: { [guideId]: 90, [notesId]: 60 },
    current: { [guideId]: 180 },
    capacity: 1_200,
    itemCount: 1,
    used: 180,
    percentUsed: 15,
    raw: 38,
    display: "38",
    level: "warning",
  });
  assert.deepEqual(scoreAfterChat, score3);

  // Step 5: Reverse simultaneous opposite-direction handoff in one refresh.
  // Item sizes switch estimated -> reported (guide = 150, notes cleared = 0).
  // Context window switches free-space -> user-setting (1,000).
  // Score = (1 + 5 * (150 / 1,000 * 100)) / 2 = 38 (equal displayed score).
  const finalReported = [
    { ...guide, loaded: true, resident: true, tokens: 150 },
    { ...notes, loaded: false, inContext: false, resident: false, tokens: 0 },
  ];
  const reversed = applyUsageContext(
    afterChat,
    contextUsage({ events: eventsWithExpansion, reported: finalReported }),
    fallbackWindow(1_000),
  );
  const scoreReversed = checkState(reversed, {
    usageBasis: "reported",
    contextBasis: "user-setting",
    usageEstimate: false,
    contextEstimate: true,
    freeSpace: null,
    residents: {},
    current: { [guideId]: 150 },
    capacity: 1_000,
    itemCount: 1,
    used: 150,
    percentUsed: 15,
    raw: 38,
    display: "38",
    level: "warning",
  });
  assert.equal(scoreReversed.display, score3.display);
  assert.deepEqual(skillTokenMap(reversed.items), { guide: 150, notes: 0 });

  // Step 6: Compare with a fresh reconstruction from the final evidence.
  const fresh = applyUsageContext(
    startUsageContext({
      report: { totalWindow: null, freeSpace: null },
      userSetting: 1_000,
    }),
    contextUsage({ events: eventsWithExpansion, reported: finalReported }),
    fallbackWindow(1_000),
  );
  assert.deepEqual(reversed, fresh);
  assert.deepEqual(getScoreInput(reversed), getScoreInput(fresh));
  assert.deepEqual(
    calculateLoadScore(reversed.scoreInput),
    calculateLoadScore(fresh.scoreInput),
  );
});
