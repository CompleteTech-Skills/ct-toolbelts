import test from "node:test";
import assert from "node:assert/strict";
import { explainContextRemeasurementDrift } from "../packages/core/src/context-remeasurement-drift.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
  updateUsageContextSetting,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";

const TOTAL_WINDOW = 10_000;
const SKILL_DESCRIPTION = "d".repeat(40); // 10 tokens
const SKILL_INSTRUCTIONS = "i".repeat(80); // 20 tokens (30 total)
const TOOL_DEFINITION = "t".repeat(60); // 15 tokens

const SKILL_ID = usageItemId({ kind: "skill", name: "guide" });
const TOOL_ID = usageItemId({
  kind: "tool",
  serverId: "code-srv",
  name: "inspect",
});

const startWindow = (tokens = TOTAL_WINDOW) => ({
  report: { totalWindow: tokens, freeSpace: null },
  userSetting: null,
});

const measuredFree = (freeSpace, totalWindow = TOTAL_WINDOW) => ({
  phase: "mid-session",
  report: { totalWindow, freeSpace },
  userSetting: null,
});

const unmeasured = (totalWindow = TOTAL_WINDOW, userSetting = null) => ({
  phase: "mid-session",
  report: { totalWindow, freeSpace: null },
  userSetting,
});

function toSnapshot(state, freeSpace, totalWindow = TOTAL_WINDOW) {
  const estimatedById = new Map(
    state.items.map((item) => [item.id, item.estimated]),
  );
  return {
    freeSpace,
    totalWindow,
    residentItems: state.context.measurement.residentItems.map((item) => ({
      id: item.id,
      tokens: item.tokens,
      estimated: estimatedById.get(item.id) ?? false,
    })),
  };
}

function toVisibleItems(state) {
  const estimatedById = new Map(
    state.items.map((item) => [item.id, item.estimated]),
  );
  return state.context.items.map((item) => ({
    id: item.id,
    tokens: item.tokens,
    estimated: estimatedById.get(item.id) ?? false,
  }));
}

function buildSyntheticEvents() {
  const step1 = [
    {
      kind: "skill",
      name: "guide",
      event: "loaded",
      text: SKILL_DESCRIPTION,
      resident: true,
    },
    {
      kind: "tool",
      serverId: "code-srv",
      name: "inspect",
      event: "loaded",
      codeMode: true,
    },
  ];
  const step2Expand = [
    ...step1,
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: SKILL_INSTRUCTIONS,
    },
  ];
  const step3UnloadRetain = [
    ...step2Expand,
    {
      kind: "skill",
      name: "guide",
      event: "unloaded",
    },
  ];
  const step4RevealTool = [
    ...step3UnloadRetain,
    {
      kind: "tool",
      serverId: "code-srv",
      name: "inspect",
      event: "definition-shown",
      text: TOOL_DEFINITION,
    },
  ];
  return { step1, step2Expand, step3UnloadRetain, step4RevealTool };
}

test("reconciles second observation across estimated gap and matches uninterrupted control", () => {
  const { step1, step2Expand, step3UnloadRetain, step4RevealTool } =
    buildSyntheticEvents();

  // First real free-space observation: only the skill description (10 tokens) is resident.
  const start = startUsageContext(startWindow());
  const obs1 = applyUsageContext(start, { events: step1 }, measuredFree(9_990));
  assert.deepEqual(obs1.context.available, {
    tokens: 10_000,
    basis: "free-space",
    estimate: false,
  });
  assert.equal(calculateLoadScore(obs1.scoreInput).contextCapacity, 10_000);
  assert.equal(calculateLoadScore(obs1.scoreInput).tokensUsed, 10);

  const baseline = toSnapshot(obs1, 9_990);
  assert.deepEqual(baseline.residentItems, [
    { id: SKILL_ID, tokens: 10, estimated: true },
  ]);

  // Gap step A: expand the skill with no free-space report.
  const afterExpand = applyUsageContext(
    obs1,
    { events: step2Expand },
    unmeasured(),
  );
  assert.equal(afterExpand.context.measurement, undefined);
  assert.equal(afterExpand.context.available.basis, "total-window");
  assert.equal(afterExpand.context.available.estimate, true);
  assert.equal(afterExpand.estimate, true);
  assert.equal(getScoreInput(afterExpand).estimate, true);
  assert.equal(calculateLoadScore(afterExpand.scoreInput).tokensUsed, 30);
  assert.equal(
    calculateLoadScore(afterExpand.scoreInput).contextCapacity,
    10_000,
  );

  // Gap step B: unload the skill while retaining its expanded text.
  const afterUnload = applyUsageContext(
    afterExpand,
    { events: step3UnloadRetain },
    unmeasured(),
  );
  const retainedGuide = afterUnload.items.find((item) => item.id === SKILL_ID);
  assert.equal(retainedGuide.loaded, false);
  assert.equal(retainedGuide.inContext, true);
  assert.equal(retainedGuide.tokens, 30);
  assert.equal(retainedGuide.estimated, true);
  assert.equal(calculateLoadScore(afterUnload.scoreInput).tokensUsed, 30);
  assert.equal(
    calculateLoadScore(afterUnload.scoreInput).contextCapacity,
    10_000,
  );

  // Gap step C: reveal the deferred code-mode tool definition (15 tokens).
  const afterReveal = applyUsageContext(
    afterUnload,
    { events: step4RevealTool },
    unmeasured(),
  );
  const revealedTool = afterReveal.items.find((item) => item.id === TOOL_ID);
  assert.equal(revealedTool.definitionInContext, true);
  assert.equal(revealedTool.tokens, 15);
  assert.equal(revealedTool.estimated, true);
  assert.equal(calculateLoadScore(afterReveal.scoreInput).itemCount, 2);
  assert.equal(calculateLoadScore(afterReveal.scoreInput).tokensUsed, 45);
  assert.equal(
    calculateLoadScore(afterReveal.scoreInput).contextCapacity,
    10_000,
  );

  // While no next free-space observation exists, drift remains explicitly unavailable.
  const duringGapDrift = explainContextRemeasurementDrift({
    previous: baseline,
    next: { freeSpace: null, totalWindow: TOTAL_WINDOW },
    currentVisibleItems: toVisibleItems(afterReveal),
  });
  assert.deepEqual(duringGapDrift, {
    status: "missing-next-measurement",
    observedFreeSpaceChange: null,
    expectedFreeSpaceChange: null,
    unexplainedFreeSpaceChange: null,
    estimated: false,
    estimatedInputs: [],
  });

  // Second real free-space observation: 9,990 - (20 expansion + 15 tool) = 9,955.
  const obs2 = applyUsageContext(
    afterReveal,
    { events: step4RevealTool },
    measuredFree(9_955),
  );
  // Repeated events with identical item state keep the previous state when no item delta occurs.
  // Re-apply with a fresh real observation via a reported snapshot or by checking the final visible items.
  const obs2Visible = toVisibleItems(obs2);
  const driftAfterGap = explainContextRemeasurementDrift({
    previous: baseline,
    next: { freeSpace: 9_955, totalWindow: TOTAL_WINDOW },
    currentVisibleItems: obs2Visible,
  });
  assert.deepEqual(driftAfterGap, {
    status: "measured",
    observedFreeSpaceChange: -35,
    expectedFreeSpaceChange: -35,
    unexplainedFreeSpaceChange: 0,
    estimated: true,
    estimatedInputs: [SKILL_ID, TOOL_ID].sort(),
  });

  // Uninterrupted control: real free-space observation at every step using the same final items.
  const ctrl1 = applyUsageContext(
    start,
    { events: step1 },
    measuredFree(9_990),
  );
  const ctrl2 = applyUsageContext(
    ctrl1,
    { events: step2Expand },
    measuredFree(9_990),
  );
  const ctrl3 = applyUsageContext(
    ctrl2,
    { events: step3UnloadRetain },
    measuredFree(9_970),
  );
  const ctrl4 = applyUsageContext(
    ctrl3,
    { events: step4RevealTool },
    measuredFree(9_970),
  );

  assert.deepEqual(toVisibleItems(ctrl4), obs2Visible);
  assert.equal(
    calculateLoadScore(ctrl4.scoreInput).contextCapacity,
    calculateLoadScore(afterReveal.scoreInput).contextCapacity,
  );
  assert.equal(
    calculateLoadScore(ctrl4.scoreInput).tokensUsed,
    calculateLoadScore(afterReveal.scoreInput).tokensUsed,
  );
  assert.equal(
    calculateLoadScore(ctrl4.scoreInput).display,
    calculateLoadScore(afterReveal.scoreInput).display,
  );

  const driftControl = explainContextRemeasurementDrift({
    previous: toSnapshot(ctrl1, 9_990),
    next: { freeSpace: 9_955, totalWindow: TOTAL_WINDOW },
    currentVisibleItems: toVisibleItems(ctrl4),
  });
  assert.deepEqual(driftControl, driftAfterGap);
});

test("separates unrelated chat growth when reconciling against last measured baseline", () => {
  const { step1, step2Expand, step3UnloadRetain, step4RevealTool } =
    buildSyntheticEvents();

  const start = startUsageContext(startWindow());
  const obs1 = applyUsageContext(start, { events: step1 }, measuredFree(9_990));
  const baseline = toSnapshot(obs1, 9_990);

  const afterExpand = applyUsageContext(
    obs1,
    { events: step2Expand },
    unmeasured(),
  );
  const afterUnload = applyUsageContext(
    afterExpand,
    { events: step3UnloadRetain },
    unmeasured(),
  );
  const afterReveal = applyUsageContext(
    afterUnload,
    { events: step4RevealTool },
    unmeasured(),
  );

  // Unrelated chat consumed 400 extra tokens during the gap (9,955 - 400 = 9,555).
  const driftWithChat = explainContextRemeasurementDrift({
    previous: baseline,
    next: { freeSpace: 9_555, totalWindow: TOTAL_WINDOW },
    currentVisibleItems: toVisibleItems(afterReveal),
  });
  assert.deepEqual(driftWithChat, {
    status: "measured",
    observedFreeSpaceChange: -435,
    expectedFreeSpaceChange: -35,
    unexplainedFreeSpaceChange: -400,
    estimated: true,
    estimatedInputs: [SKILL_ID, TOOL_ID].sort(),
  });

  // Uninterrupted control with the same final items yields the same drift explanation.
  const ctrl1 = applyUsageContext(
    start,
    { events: step1 },
    measuredFree(9_990),
  );
  const ctrl2 = applyUsageContext(
    ctrl1,
    { events: step2Expand },
    measuredFree(9_990),
  );
  const ctrl3 = applyUsageContext(
    ctrl2,
    { events: step3UnloadRetain },
    measuredFree(9_970),
  );
  const ctrl4 = applyUsageContext(
    ctrl3,
    { events: step4RevealTool },
    measuredFree(9_970),
  );
  assert.deepEqual(
    explainContextRemeasurementDrift({
      previous: toSnapshot(ctrl1, 9_990),
      next: { freeSpace: 9_555, totalWindow: TOTAL_WINDOW },
      currentVisibleItems: toVisibleItems(ctrl4),
    }),
    driftWithChat,
  );

  // Chat growth alone after a real observation does not alter the score denominator.
  const beforeChatOnly = calculateLoadScore(obs1.scoreInput);
  const afterChatOnly = applyUsageContext(
    obs1,
    { events: step1 },
    measuredFree(5_000),
  );
  assert.equal(afterChatOnly, obs1);
  assert.deepEqual(
    calculateLoadScore(afterChatOnly.scoreInput),
    beforeChatOnly,
  );
});

test("keeps missing measurements distinct from measured zero and tracks estimated window changes", () => {
  const missingPrior = explainContextRemeasurementDrift({
    previous: null,
    next: { freeSpace: 0, totalWindow: TOTAL_WINDOW },
    currentVisibleItems: [{ id: SKILL_ID, tokens: 10, estimated: true }],
  });
  assert.deepEqual(missingPrior, {
    status: "missing-prior-measurement",
    observedFreeSpaceChange: null,
    expectedFreeSpaceChange: null,
    unexplainedFreeSpaceChange: null,
    estimated: false,
    estimatedInputs: [],
  });

  const missingNext = explainContextRemeasurementDrift({
    previous: {
      freeSpace: 0,
      totalWindow: TOTAL_WINDOW,
      residentItems: [{ id: SKILL_ID, tokens: 10, estimated: true }],
    },
    next: { freeSpace: null, totalWindow: TOTAL_WINDOW },
    currentVisibleItems: [{ id: SKILL_ID, tokens: 10, estimated: true }],
  });
  assert.deepEqual(missingNext, {
    status: "missing-next-measurement",
    observedFreeSpaceChange: null,
    expectedFreeSpaceChange: null,
    unexplainedFreeSpaceChange: null,
    estimated: false,
    estimatedInputs: [],
  });

  // Measured zero change with unknown total window stays measured and labels the window estimate.
  const measuredZero = explainContextRemeasurementDrift({
    previous: {
      freeSpace: 0,
      totalWindow: null,
      residentItems: [{ id: SKILL_ID, tokens: 10, estimated: true }],
    },
    next: { freeSpace: 0, totalWindow: null },
    currentVisibleItems: [{ id: SKILL_ID, tokens: 10, estimated: true }],
  });
  assert.deepEqual(measuredZero, {
    status: "measured",
    observedFreeSpaceChange: 0,
    expectedFreeSpaceChange: 0,
    unexplainedFreeSpaceChange: 0,
    estimated: true,
    estimatedInputs: [SKILL_ID, "total-window-change"],
  });
});

test("changes score denominator only on an applicable measurement or setting", () => {
  const { step1, step2Expand, step3UnloadRetain, step4RevealTool } =
    buildSyntheticEvents();

  const start = startUsageContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: 12_000,
  });
  assert.equal(calculateLoadScore(start.scoreInput).contextCapacity, 12_000);
  assert.equal(start.contextBasis, "user-setting");
  assert.equal(start.contextEstimate, true);

  // Estimated updates keep the user-setting denominator.
  const s1 = applyUsageContext(start, { events: step1 });
  const s2 = applyUsageContext(s1, { events: step2Expand });
  const s3 = applyUsageContext(s2, { events: step3UnloadRetain });
  const s4 = applyUsageContext(s3, { events: step4RevealTool });
  for (const state of [s1, s2, s3, s4]) {
    assert.equal(calculateLoadScore(state.scoreInput).contextCapacity, 12_000);
    assert.equal(state.contextBasis, "user-setting");
    assert.equal(state.estimate, true);
  }

  // Explicit user-setting change updates the denominator.
  const resized = updateUsageContextSetting(s4, 16_000);
  assert.equal(calculateLoadScore(resized.scoreInput).contextCapacity, 16_000);
  assert.equal(resized.contextBasis, "user-setting");
  assert.equal(resized.contextEstimate, true);

  // A new real free-space observation with no context delta keeps the existing denominator.
  const reportedSameItems = [
    {
      kind: "skill",
      name: "guide",
      tokens: 30,
      loaded: false,
      inContext: true,
      resident: true,
      residentTokens: 30,
    },
    {
      kind: "tool",
      serverId: "code-srv",
      name: "inspect",
      tokens: 15,
      loaded: true,
      inContext: true,
      definitionInContext: true,
      resident: true,
      residentTokens: 15,
    },
  ];
  const unchangedMeasurement = applyUsageContext(
    resized,
    {
      basis: "reported",
      items: reportedSameItems,
    },
    measuredFree(14_000, 18_000),
  );
  assert.equal(
    calculateLoadScore(unchangedMeasurement.scoreInput).contextCapacity,
    16_000,
  );
  assert.equal(unchangedMeasurement.contextBasis, "user-setting");

  // A new real free-space observation accompanied by a context delta updates the
  // denominator to freeSpace + pre-observation resident tokens (14,000 + 45).
  const measured = applyUsageContext(
    resized,
    {
      basis: "reported",
      items: [
        ...reportedSameItems,
        {
          kind: "skill",
          name: "extra",
          tokens: 5,
          loaded: true,
          resident: false,
        },
      ],
    },
    measuredFree(14_000, 18_000),
  );
  assert.equal(calculateLoadScore(measured.scoreInput).contextCapacity, 14_045);
  assert.equal(measured.contextBasis, "free-space");
  assert.equal(measured.contextEstimate, false);

  // Missing a fresh measurement after a real observation is rejected without changing prior state.
  assert.throws(
    () =>
      applyUsageContext(measured, {
        basis: "reported",
        items: [
          ...reportedSameItems,
          {
            kind: "skill",
            name: "extra",
            tokens: 5,
            loaded: true,
            resident: false,
          },
          {
            kind: "skill",
            name: "second-extra",
            tokens: 5,
            loaded: true,
            resident: false,
          },
        ],
      }),
    /fresh measurement/,
  );
  assert.equal(calculateLoadScore(measured.scoreInput).contextCapacity, 14_045);
});

test("does not mutate supplied snapshots or store raw event text in outputs", () => {
  const secret = "SYNTHETIC_SECRET_MARKER_NOT_STORED";
  const start = startUsageContext(startWindow());
  const state = applyUsageContext(
    start,
    {
      events: [
        {
          kind: "skill",
          name: "guide",
          event: "loaded",
          text: `${secret} ${SKILL_DESCRIPTION}`,
          resident: true,
        },
      ],
    },
    measuredFree(9_980),
  );

  const previous = toSnapshot(state, 9_980);
  const next = { freeSpace: 9_960, totalWindow: TOTAL_WINDOW };
  const currentVisibleItems = [{ id: SKILL_ID, tokens: 39, estimated: true }];
  const before = structuredClone({ previous, next, currentVisibleItems });

  const drift = explainContextRemeasurementDrift({
    previous,
    next,
    currentVisibleItems,
  });

  assert.deepEqual({ previous, next, currentVisibleItems }, before);
  const serialized = JSON.stringify({
    state,
    report: getScoreInput(state),
    drift,
  });
  assert.equal(serialized.includes(secret), false);
});
