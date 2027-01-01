import test from "node:test";
import assert from "node:assert/strict";
import {
  applyUsageContext,
  startUsageContext,
} from "../packages/core/src/usage-context-bridge.ts";
import { toLoadScoreInput } from "../packages/core/src/available-context.ts";
import { replayContextDriftCheckpoints } from "../packages/core/src/context-drift-checkpoint-replay.ts";

const startMeasure = (totalWindow = 10_000, userSetting = null) => ({
  phase: "start",
  report: { totalWindow, freeSpace: null },
  userSetting,
});

const midMeasure = (freeSpace, totalWindow = null, userSetting = null) => ({
  phase: "mid-session",
  report: { totalWindow, freeSpace },
  userSetting,
});

function replaceMeasurement(
  state,
  freeSpace,
  residentItems,
  items = state.items,
) {
  const context = {
    ...state.context,
    available: {
      tokens:
        freeSpace + residentItems.reduce((sum, item) => sum + item.tokens, 0),
      basis: "free-space",
      estimate: false,
    },
    items: items
      .filter((item) => item.inContext)
      .map(({ id, kind, tokens, definitionInContext }) => ({
        id,
        kind,
        tokens,
        ...(definitionInContext === undefined ? {} : { definitionInContext }),
      })),
    measurement: {
      freeSpace,
      residentItems: residentItems.map(({ id, kind, tokens }) => ({
        id,
        kind,
        tokens,
      })),
    },
  };
  return {
    ...state,
    context,
    items,
    contextBasis: context.available.basis,
    contextEstimate: context.available.estimate,
    estimate: context.available.estimate || state.usageEstimate,
    scoreInput: toLoadScoreInput(context),
  };
}

test("returns an empty replay for zero observations", () => {
  const replay = replayContextDriftCheckpoints([]);
  assert.deepEqual(replay, {
    entries: [],
    checkpointReport: { checkpoints: [], history: [] },
    lastMeasurement: null,
  });
});

test("reconciles expansion, retained unloaded text, missing intermediate report, and final removal", () => {
  const skillId = '["skill","guide"]';
  const start = startUsageContext(startMeasure(10_000));

  // Observation 1: skill loaded and measured at 1,000 resident tokens.
  const measured1 = applyUsageContext(
    start,
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "guide",
          tokens: 1_000,
          loaded: true,
          resident: true,
          residentTokens: 1_000,
        },
      ],
    },
    midMeasure(8_000, 10_000),
  );

  // Observation 2 (missing intermediate report): skill expands to 2,200 estimated
  // tokens while its last measured resident size remains 1,000.
  const missingIntermediate = {
    ...measured1,
    context: {
      ...measured1.context,
      available: { tokens: 10_000, basis: "total-window", estimate: true },
      items: [{ id: skillId, kind: "skill", tokens: 2_200 }],
      measurement: undefined,
    },
    items: [
      {
        ...measured1.items[0],
        tokens: 2_200,
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 1_000,
        estimated: true,
      },
    ],
    usageBasis: "estimated",
    contextBasis: "total-window",
    contextEstimate: true,
    usageEstimate: true,
    estimate: true,
    scoreInput: {
      items: [{ kind: "skill", tokens: 2_200, loaded: true }],
      totalContext: 10_000,
    },
  };

  // Observation 3: retained unloaded text stays counted at the next genuine
  // measurement (freeSpace drops by 1,200 for the retained expansion).
  const retainedMeasured = replaceMeasurement(
    measured1,
    6_800,
    [{ id: skillId, kind: "skill", tokens: 2_200 }],
    [
      {
        ...measured1.items[0],
        tokens: 2_200,
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 2_200,
        estimated: false,
      },
    ],
  );

  // Observation 4: final removal releases the 2,200 tokens and explains the
  // free-space increase completely.
  const removed = replaceMeasurement(retainedMeasured, 9_000, [], []);

  const replay = replayContextDriftCheckpoints([
    { state: start, totalWindow: 10_000 },
    { state: measured1, totalWindow: 10_000 },
    { state: missingIntermediate, totalWindow: 10_000 },
    { state: retainedMeasured, totalWindow: 10_000 },
    { state: removed, totalWindow: 10_000 },
  ]);

  assert.equal(replay.entries.length, 5);

  // Missing intermediate report preserves the prior measurement and separates
  // lastMeasuredTokens (1,000) from currentTokens (2,200).
  const midEntry = replay.entries[2];
  assert.equal(midEntry.hasMeasurement, false);
  assert.equal(midEntry.drift.status, "missing-next-measurement");
  assert.equal(midEntry.estimate, true);
  assert.deepEqual(midEntry.items, [
    {
      id: skillId,
      kind: "skill",
      lastMeasuredTokens: 1_000,
      currentTokens: 2_200,
      presence: "present-in-context",
      estimated: true,
      capacityTokens: 0,
    },
  ]);

  // Next genuine measurement reconciles against observation 1 (8,000 -> 6,800)
  // and computes capacity as freeSpace + residentTokens exactly once.
  const retainedEntry = replay.entries[3];
  assert.equal(retainedEntry.hasMeasurement, true);
  assert.equal(retainedEntry.freeSpace, 6_800);
  assert.equal(retainedEntry.residentTokens, 2_200);
  assert.equal(retainedEntry.capacityTokens, 9_000);
  assert.deepEqual(retainedEntry.drift, {
    status: "measured",
    observedFreeSpaceChange: -1_200,
    expectedFreeSpaceChange: -1_200,
    unexplainedFreeSpaceChange: 0,
    estimated: false,
    estimatedInputs: [],
  });

  // Final removal reconciles 6,800 -> 9,000 (+2,200 observed and expected).
  const removedEntry = replay.entries[4];
  assert.equal(removedEntry.residentTokens, 0);
  assert.equal(removedEntry.capacityTokens, 9_000);
  assert.deepEqual(removedEntry.drift, {
    status: "measured",
    observedFreeSpaceChange: 2_200,
    expectedFreeSpaceChange: 2_200,
    unexplainedFreeSpaceChange: 0,
    estimated: false,
    estimatedInputs: [],
  });
  assert.equal(removedEntry.items[0].presence, "absent");
  assert.equal(removedEntry.items[0].lastMeasuredTokens, 2_200);
  assert.equal(removedEntry.items[0].capacityTokens, 0);
});

test("accounts for model window change and surfaces unexplained discrepancy", () => {
  const start = startUsageContext(startMeasure(10_000));
  const first = applyUsageContext(
    start,
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "guide",
          tokens: 1_000,
          loaded: true,
          resident: true,
          residentTokens: 1_000,
        },
      ],
    },
    midMeasure(8_000, 10_000),
  );
  const windowChanged = replaceMeasurement(
    first,
    13_500,
    [{ id: '["skill","guide"]', kind: "skill", tokens: 1_000 }],
    first.items,
  );

  const replay = replayContextDriftCheckpoints([
    { state: first, totalWindow: 10_000 },
    { state: windowChanged, totalWindow: 16_000 },
  ]);

  assert.deepEqual(replay.entries[1].drift, {
    status: "measured",
    observedFreeSpaceChange: 5_500,
    expectedFreeSpaceChange: 6_000,
    unexplainedFreeSpaceChange: -500,
    estimated: false,
    estimatedInputs: [],
  });
});

test("chat-only interval never triggers a new load score and next eligible measurement counts resident once", () => {
  const start = startUsageContext(startMeasure(20_000));
  const baseline = applyUsageContext(
    start,
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "guide",
          tokens: 1_000,
          loaded: true,
          resident: true,
          residentTokens: 1_000,
        },
      ],
    },
    midMeasure(9_000, 20_000),
  );

  // Conversation grows by 2,500 tokens while Tool Belts items are unchanged.
  const chatOnly = replaceMeasurement(
    baseline,
    6_500,
    [{ id: '["skill","guide"]', kind: "skill", tokens: 1_000 }],
    baseline.items,
  );

  // Next eligible measurement: a tool loads after chat growth.
  const nextEligible = applyUsageContext(
    chatOnly,
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "guide",
          tokens: 1_000,
          loaded: true,
          resident: true,
          residentTokens: 1_000,
        },
        {
          kind: "tool",
          serverId: "docs",
          name: "search",
          tokens: 500,
          loaded: true,
          resident: true,
          residentTokens: 500,
        },
      ],
    },
    midMeasure(6_000, 20_000),
  );

  const replay = replayContextDriftCheckpoints([
    { state: start, totalWindow: 20_000 },
    { state: baseline, totalWindow: 20_000 },
    { state: chatOnly, totalWindow: 20_000, chatOnly: true },
    { state: nextEligible, totalWindow: 20_000 },
  ]);

  const [, baseEntry, chatEntry, eligibleEntry] = replay.entries;
  assert.equal(baseEntry.triggersLoadScore, true);
  assert.equal(chatEntry.triggersLoadScore, false);
  assert.deepEqual(chatEntry.score, baseEntry.score);
  assert.equal(chatEntry.drift.observedFreeSpaceChange, -2_500);
  assert.equal(chatEntry.drift.expectedFreeSpaceChange, 0);
  assert.equal(chatEntry.drift.unexplainedFreeSpaceChange, -2_500);

  // Next eligible measurement triggers a load score using freeSpace + residentTokens once.
  assert.equal(eligibleEntry.triggersLoadScore, true);
  assert.equal(eligibleEntry.freeSpace, 6_000);
  assert.equal(
    eligibleEntry.capacityTokens,
    eligibleEntry.freeSpace + eligibleEntry.residentTokens,
  );
  assert.equal(eligibleEntry.residentTokens, 1_500);
  assert.equal(eligibleEntry.capacityTokens, 7_500);
});

test("rejects chatOnly observation when items changed", () => {
  const start = startUsageContext(startMeasure(10_000));
  const added = applyUsageContext(
    start,
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "guide",
          tokens: 500,
          loaded: true,
          resident: true,
          residentTokens: 500,
        },
      ],
    },
    midMeasure(8_000, 10_000),
  );

  assert.throws(
    () =>
      replayContextDriftCheckpoints([
        { state: start, totalWindow: 10_000 },
        { state: added, totalWindow: 10_000, chatOnly: true },
      ]),
    /chat-only observation cannot contain item changes/,
  );
});

test("tracks estimate flag through transition from user setting back to reported window", () => {
  const estimatedStart = startUsageContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: 16_000,
  });
  const estimatedMid = applyUsageContext(
    estimatedStart,
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "guide",
          tokens: 1_000,
          loaded: true,
          resident: true,
          residentTokens: 1_000,
        },
      ],
    },
    midMeasure(7_000, null, 16_000),
  );
  const backToReported = replaceMeasurement(
    estimatedMid,
    6_500,
    [{ id: '["skill","guide"]', kind: "skill", tokens: 1_000 }],
    estimatedMid.items,
  );
  const steadyReported = replaceMeasurement(
    backToReported,
    6_200,
    [{ id: '["skill","guide"]', kind: "skill", tokens: 1_000 }],
    backToReported.items,
  );

  const replay = replayContextDriftCheckpoints([
    { state: estimatedStart },
    { state: estimatedMid, totalWindow: null },
    { state: backToReported, totalWindow: 12_000 },
    { state: steadyReported, totalWindow: 12_000 },
  ]);

  assert.equal(replay.entries[0].capacityBasis, "user-setting");
  assert.equal(replay.entries[0].estimate, true);

  assert.equal(replay.entries[1].capacityBasis, "free-space");
  assert.equal(replay.entries[1].estimate, false);
  assert.equal(replay.entries[1].drift.status, "missing-prior-measurement");

  // Transition back from null totalWindow to reported 12,000 marks drift as
  // estimated for total-window-change only while context capacity is reported.
  assert.equal(replay.entries[2].estimate, false);
  assert.equal(replay.entries[2].drift.estimated, true);
  assert.deepEqual(replay.entries[2].drift.estimatedInputs, [
    "total-window-change",
  ]);

  // Once both sides report a totalWindow, drift estimate clears completely.
  assert.equal(replay.entries[3].estimate, false);
  assert.equal(replay.entries[3].drift.estimated, false);
  assert.deepEqual(replay.entries[3].drift.estimatedInputs, []);
});

test("rejects negative totalWindow and does not mutate supplied observations", () => {
  const start = startUsageContext(startMeasure(10_000));
  assert.throws(
    () => replayContextDriftCheckpoints([{ state: start, totalWindow: -1 }]),
    RangeError,
  );

  const observations = [{ state: start, totalWindow: 10_000 }];
  const before = structuredClone(observations);
  replayContextDriftCheckpoints(observations);
  assert.deepEqual(observations, before);
});
