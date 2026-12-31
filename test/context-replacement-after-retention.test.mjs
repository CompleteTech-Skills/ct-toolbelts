import assert from "node:assert/strict";
import test from "node:test";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
} from "../packages/core/src/usage-context-bridge.ts";

const startReport = (totalWindow = 100_000, userSetting = null) => ({
  report: { totalWindow, freeSpace: null },
  userSetting,
});

const atStart = (totalWindow = 100_000, userSetting = null) => ({
  phase: "start",
  report: { totalWindow, freeSpace: null },
  userSetting,
});

const midSession = (freeSpace, totalWindow = 100_000, userSetting = null) => ({
  phase: "mid-session",
  report: { totalWindow, freeSpace },
  userSetting,
});

const skill = (id, tokens) => ({ id, kind: "skill", tokens });
const tool = (id, tokens) => ({ id, kind: "tool", tokens });

function assertBridgeStep(state, expected) {
  const report = getScoreInput(state);
  const score = calculateLoadScore(report.input);
  assert.equal(report.usageBasis, expected.usageBasis);
  assert.equal(report.contextBasis, expected.contextBasis);
  assert.equal(report.usageEstimate, expected.usageEstimate);
  assert.equal(report.contextEstimate, expected.contextEstimate);
  assert.equal(report.estimate, expected.estimate);
  assert.equal(state.context.available.basis, expected.contextBasis);
  assert.equal(state.context.available.estimate, expected.contextEstimate);
  assert.equal(state.context.available.tokens, expected.capacity);
  assert.equal(score.contextCapacity, expected.capacity);
  assert.equal(score.itemCount, expected.itemCount);
  assert.equal(score.tokensUsed, expected.tokensUsed);
  assert.equal(score.display, expected.display);
  return { report, score };
}

function assertContextStep(state, expected) {
  const score = calculateLoadScore(toLoadScoreInput(state));
  assert.deepEqual(state.available, {
    tokens: expected.capacity,
    basis: expected.basis,
    estimate: expected.estimate,
  });
  assert.equal(score.contextCapacity, expected.capacity);
  assert.equal(score.itemCount, expected.itemCount);
  assert.equal(score.tokensUsed, expected.tokensUsed);
  assert.equal(score.display, expected.display);
  return score;
}

test("available context replaces removed retained skill at larger and smaller sizes", () => {
  const started = startContext(startReport(100_000));
  const loaded = changeContext(
    started,
    { type: "load", items: [skill("guide", 1_000)] },
    atStart(100_000),
  );
  assertContextStep(loaded, {
    basis: "total-window",
    estimate: false,
    capacity: 100_000,
    itemCount: 1,
    tokensUsed: 1_000,
    display: "3",
  });

  // Measure while unloaded skill text still occupies space.
  const retained = changeContext(
    loaded,
    { type: "unload", ids: ["guide"] },
    midSession(49_000),
  );
  assert.deepEqual(retained.measurement, {
    freeSpace: 49_000,
    residentItems: [skill("guide", 1_000)],
  });
  assertContextStep(retained, {
    basis: "free-space",
    estimate: false,
    capacity: 50_000,
    itemCount: 1,
    tokensUsed: 1_000,
    display: "5.5",
  });

  // Remove the retained text while keeping the pre-removal measurement.
  const removed = changeContext(
    retained,
    { type: "unload", ids: ["guide"], removedIds: ["guide"] },
    midSession(49_000),
  );
  assert.deepEqual(removed.items, []);
  assert.deepEqual(removed.measurement, {
    freeSpace: 49_000,
    residentItems: [skill("guide", 1_000)],
  });
  assert.deepEqual(toLoadScoreInput(removed).items, [
    {
      kind: "skill",
      tokens: 1_000,
      loaded: false,
      inContext: false,
      resident: true,
      residentTokens: 1_000,
    },
  ]);
  assertContextStep(removed, {
    basis: "free-space",
    estimate: false,
    capacity: 50_000,
    itemCount: 0,
    tokensUsed: 0,
    display: "0",
  });

  // Reload the same identity at a larger size before remeasurement.
  const reloadedLarger = changeContext(
    removed,
    { type: "load", items: [skill("guide", 2_500)] },
    midSession(49_000),
    removed.measurement.residentItems,
  );
  assert.deepEqual(reloadedLarger.measurement.residentItems, [
    skill("guide", 1_000),
  ]);
  assert.deepEqual(toLoadScoreInput(reloadedLarger).items, [
    {
      kind: "skill",
      tokens: 2_500,
      loaded: true,
      resident: true,
      residentTokens: 1_000,
    },
  ]);
  assertContextStep(reloadedLarger, {
    basis: "free-space",
    estimate: false,
    capacity: 50_000,
    itemCount: 1,
    tokensUsed: 2_500,
    display: "13",
  });

  // Reload the same identity at a smaller size before remeasurement.
  const reloadedSmaller = changeContext(
    removed,
    { type: "load", items: [skill("guide", 400)] },
    midSession(49_000),
    removed.measurement.residentItems,
  );
  assert.deepEqual(reloadedSmaller.measurement.residentItems, [
    skill("guide", 1_000),
  ]);
  assert.deepEqual(toLoadScoreInput(reloadedSmaller).items, [
    {
      kind: "skill",
      tokens: 400,
      loaded: true,
      resident: true,
      residentTokens: 1_000,
    },
  ]);
  assertContextStep(reloadedSmaller, {
    basis: "free-space",
    estimate: false,
    capacity: 50_000,
    itemCount: 1,
    tokensUsed: 400,
    display: "2.5",
  });

  // Chat consumes 10,000 tokens with no load; existing state stays unchanged.
  assertContextStep(reloadedLarger, {
    basis: "free-space",
    estimate: false,
    capacity: 50_000,
    itemCount: 1,
    tokensUsed: 2_500,
    display: "13",
  });

  // Refresh at the next item change with the post-chat free space (37,500 + 2,500 = 40,000).
  const refreshedLarger = changeContext(
    reloadedLarger,
    { type: "load", items: [tool("lookup", 500)] },
    midSession(37_500),
  );
  assert.deepEqual(refreshedLarger.measurement, {
    freeSpace: 37_500,
    residentItems: [skill("guide", 2_500)],
  });
  assertContextStep(refreshedLarger, {
    basis: "free-space",
    estimate: false,
    capacity: 40_000,
    itemCount: 2,
    tokensUsed: 3_000,
    display: "19.8",
  });

  // Same refresh path for the smaller reload (39,600 + 400 = 40,000).
  const refreshedSmaller = changeContext(
    reloadedSmaller,
    { type: "load", items: [tool("lookup", 500)] },
    midSession(39_600),
  );
  assert.deepEqual(refreshedSmaller.measurement, {
    freeSpace: 39_600,
    residentItems: [skill("guide", 400)],
  });
  assertContextStep(refreshedSmaller, {
    basis: "free-space",
    estimate: false,
    capacity: 40_000,
    itemCount: 2,
    tokensUsed: 900,
    display: "6.6",
  });

  // Fallback to user setting is labelled as an estimate.
  const userEstimate = changeContext(
    refreshedLarger,
    { type: "load", items: [] },
    midSession(null, null, 40_000),
  );
  assertContextStep(userEstimate, {
    basis: "user-setting",
    estimate: true,
    capacity: 40_000,
    itemCount: 2,
    tokensUsed: 3_000,
    display: "19.8",
  });
});

test("usage bridge reported session replaces retained skill and refreshes on next change", () => {
  const started = startUsageContext(startReport(100_000));
  const loaded = applyUsageContext(
    started,
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "guide",
          tokens: 1_000,
          loaded: true,
          inContext: true,
          resident: true,
        },
      ],
    },
    atStart(100_000),
  );
  assertBridgeStep(loaded, {
    usageBasis: "reported",
    contextBasis: "total-window",
    usageEstimate: false,
    contextEstimate: false,
    estimate: false,
    capacity: 100_000,
    itemCount: 1,
    tokensUsed: 1_000,
    display: "3",
  });

  // Unload while text remains resident and take mid-session measurement.
  const retained = applyUsageContext(
    loaded,
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "guide",
          tokens: 1_000,
          loaded: false,
          inContext: true,
          resident: true,
          residentTokens: 1_000,
        },
      ],
    },
    midSession(49_000),
  );
  assert.deepEqual(retained.context.measurement, {
    freeSpace: 49_000,
    residentItems: [
      { id: JSON.stringify(["skill", "guide"]), kind: "skill", tokens: 1_000 },
    ],
  });
  assertBridgeStep(retained, {
    usageBasis: "reported",
    contextBasis: "free-space",
    usageEstimate: false,
    contextEstimate: false,
    estimate: false,
    capacity: 50_000,
    itemCount: 1,
    tokensUsed: 1_000,
    display: "5.5",
  });

  // Clear retained text while keeping the pre-removal measurement.
  const cleared = applyUsageContext(
    retained,
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "guide",
          tokens: 0,
          loaded: false,
          inContext: false,
          resident: true,
          residentTokens: 1_000,
        },
      ],
    },
    midSession(49_000),
  );
  assert.deepEqual(cleared.context.items, []);
  assert.deepEqual(cleared.context.measurement.residentItems, [
    { id: JSON.stringify(["skill", "guide"]), kind: "skill", tokens: 1_000 },
  ]);
  assertBridgeStep(cleared, {
    usageBasis: "reported",
    contextBasis: "free-space",
    usageEstimate: false,
    contextEstimate: false,
    estimate: false,
    capacity: 50_000,
    itemCount: 0,
    tokensUsed: 0,
    display: "0",
  });

  // Fresh load after clearing with post-removal free space (50,000).
  const reloadedAfterClear = applyUsageContext(
    cleared,
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "guide",
          tokens: 2_500,
          loaded: true,
          inContext: true,
          resident: true,
          residentTokens: 1_000,
        },
      ],
    },
    midSession(50_000),
  );
  assertBridgeStep(reloadedAfterClear, {
    usageBasis: "reported",
    contextBasis: "free-space",
    usageEstimate: false,
    contextEstimate: false,
    estimate: false,
    capacity: 50_000,
    itemCount: 1,
    tokensUsed: 2_500,
    display: "13",
  });

  // Direct replacement from retained state before remeasurement counts old 1,000 once.
  const replacedLarger = applyUsageContext(
    retained,
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "guide",
          tokens: 2_500,
          loaded: true,
          inContext: true,
          resident: true,
          residentTokens: 1_000,
        },
      ],
    },
    midSession(49_000),
  );
  assert.deepEqual(replacedLarger.context.measurement.residentItems, [
    { id: JSON.stringify(["skill", "guide"]), kind: "skill", tokens: 1_000 },
  ]);
  assert.deepEqual(replacedLarger.scoreInput.items, [
    {
      kind: "skill",
      tokens: 2_500,
      loaded: true,
      resident: true,
      residentTokens: 1_000,
    },
  ]);
  assertBridgeStep(replacedLarger, {
    usageBasis: "reported",
    contextBasis: "free-space",
    usageEstimate: false,
    contextEstimate: false,
    estimate: false,
    capacity: 50_000,
    itemCount: 1,
    tokensUsed: 2_500,
    display: "13",
  });

  // Smaller direct replacement from retained state also keeps old 1,000 once.
  const replacedSmaller = applyUsageContext(
    retained,
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "guide",
          tokens: 400,
          loaded: true,
          inContext: true,
          resident: true,
          residentTokens: 1_000,
        },
      ],
    },
    midSession(49_000),
  );
  assert.deepEqual(replacedSmaller.context.measurement.residentItems, [
    { id: JSON.stringify(["skill", "guide"]), kind: "skill", tokens: 1_000 },
  ]);
  assert.deepEqual(replacedSmaller.scoreInput.items, [
    {
      kind: "skill",
      tokens: 400,
      loaded: true,
      resident: true,
      residentTokens: 1_000,
    },
  ]);
  assertBridgeStep(replacedSmaller, {
    usageBasis: "reported",
    contextBasis: "free-space",
    usageEstimate: false,
    contextEstimate: false,
    estimate: false,
    capacity: 50_000,
    itemCount: 1,
    tokensUsed: 400,
    display: "2.5",
  });

  // Changing chat free space with no item change does not alter state or score.
  const unchanged = applyUsageContext(
    replacedLarger,
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "guide",
          tokens: 2_500,
          loaded: true,
          inContext: true,
          resident: true,
          residentTokens: 1_000,
        },
      ],
    },
    midSession(37_500),
  );
  assert.equal(unchanged, replacedLarger);
  assertBridgeStep(unchanged, {
    usageBasis: "reported",
    contextBasis: "free-space",
    usageEstimate: false,
    contextEstimate: false,
    estimate: false,
    capacity: 50_000,
    itemCount: 1,
    tokensUsed: 2_500,
    display: "13",
  });

  // Next item change refreshes capacity using the new free space and current skill size.
  const refreshed = applyUsageContext(
    unchanged,
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "guide",
          tokens: 2_500,
          loaded: true,
          inContext: true,
          resident: true,
        },
        {
          kind: "tool",
          serverId: "docs",
          name: "lookup",
          tokens: 500,
          loaded: true,
          inContext: true,
          resident: false,
        },
      ],
    },
    midSession(37_500),
  );
  assert.deepEqual(refreshed.context.measurement, {
    freeSpace: 37_500,
    residentItems: [
      { id: JSON.stringify(["skill", "guide"]), kind: "skill", tokens: 2_500 },
    ],
  });
  assertBridgeStep(refreshed, {
    usageBasis: "reported",
    contextBasis: "free-space",
    usageEstimate: false,
    contextEstimate: false,
    estimate: false,
    capacity: 40_000,
    itemCount: 2,
    tokensUsed: 3_000,
    display: "19.8",
  });
});

test("usage bridge estimated session tracks retained removal, reload, and chat refresh", () => {
  const initialEvents = [
    { kind: "skill", name: "guide", event: "loaded", text: "a".repeat(4_000) },
  ];
  const retainedEvents = [
    ...initialEvents,
    { kind: "skill", name: "guide", event: "unloaded", resident: true },
  ];
  const clearedEvents = [
    ...retainedEvents,
    {
      kind: "skill",
      name: "guide",
      event: "unloaded",
      text: "",
      textMode: "current",
    },
  ];
  const reloadedLargerEvents = [
    ...clearedEvents,
    {
      kind: "skill",
      name: "guide",
      event: "loaded",
      text: "b".repeat(10_000),
      textMode: "current",
    },
  ];
  const reloadedSmallerEvents = [
    ...clearedEvents,
    {
      kind: "skill",
      name: "guide",
      event: "loaded",
      text: "c".repeat(1_600),
      textMode: "current",
    },
  ];

  // Confirm contextUsage preserves the measured residentTokens across clear and reload.
  const largerUsage = contextUsage({ events: reloadedLargerEvents });
  assert.equal(largerUsage.basis, "estimated");
  assert.equal(largerUsage.items[0].tokens, 2_500);
  assert.equal(largerUsage.items[0].residentTokens, 1_000);
  assert.equal(largerUsage.items[0].resident, true);

  const started = startUsageContext(startReport(100_000));
  const loaded = applyUsageContext(
    started,
    { events: initialEvents },
    atStart(100_000),
  );
  assertBridgeStep(loaded, {
    usageBasis: "estimated",
    contextBasis: "total-window",
    usageEstimate: true,
    contextEstimate: false,
    estimate: true,
    capacity: 100_000,
    itemCount: 1,
    tokensUsed: 1_000,
    display: "3",
  });

  const retained = applyUsageContext(
    loaded,
    { events: retainedEvents },
    midSession(49_000),
  );
  assertBridgeStep(retained, {
    usageBasis: "estimated",
    contextBasis: "free-space",
    usageEstimate: true,
    contextEstimate: false,
    estimate: true,
    capacity: 50_000,
    itemCount: 1,
    tokensUsed: 1_000,
    display: "5.5",
  });

  const cleared = applyUsageContext(
    retained,
    { events: clearedEvents },
    midSession(49_000),
  );
  assert.deepEqual(cleared.context.items, []);
  assert.deepEqual(cleared.context.measurement.residentItems, [
    { id: JSON.stringify(["skill", "guide"]), kind: "skill", tokens: 1_000 },
  ]);
  assertBridgeStep(cleared, {
    usageBasis: "estimated",
    contextBasis: "free-space",
    usageEstimate: true,
    contextEstimate: false,
    estimate: true,
    capacity: 50_000,
    itemCount: 0,
    tokensUsed: 0,
    display: "0",
  });

  // Seeding a fresh bridge state from the post-reload estimated snapshot keeps old 1,000 once.
  const seededLarger = applyUsageContext(
    started,
    { events: reloadedLargerEvents },
    midSession(49_000),
  );
  assert.deepEqual(seededLarger.context.measurement.residentItems, [
    { id: JSON.stringify(["skill", "guide"]), kind: "skill", tokens: 1_000 },
  ]);
  assertBridgeStep(seededLarger, {
    usageBasis: "estimated",
    contextBasis: "free-space",
    usageEstimate: true,
    contextEstimate: false,
    estimate: true,
    capacity: 50_000,
    itemCount: 1,
    tokensUsed: 2_500,
    display: "13",
  });

  const seededSmaller = applyUsageContext(
    started,
    { events: reloadedSmallerEvents },
    midSession(49_000),
  );
  assert.deepEqual(seededSmaller.context.measurement.residentItems, [
    { id: JSON.stringify(["skill", "guide"]), kind: "skill", tokens: 1_000 },
  ]);
  assertBridgeStep(seededSmaller, {
    usageBasis: "estimated",
    contextBasis: "free-space",
    usageEstimate: true,
    contextEstimate: false,
    estimate: true,
    capacity: 50_000,
    itemCount: 1,
    tokensUsed: 400,
    display: "2.5",
  });

  // Changing chat free space without a load does not change state or score.
  const unchanged = applyUsageContext(
    seededLarger,
    { events: reloadedLargerEvents },
    midSession(37_500),
  );
  assert.equal(unchanged, seededLarger);
  assertBridgeStep(unchanged, {
    usageBasis: "estimated",
    contextBasis: "free-space",
    usageEstimate: true,
    contextEstimate: false,
    estimate: true,
    capacity: 50_000,
    itemCount: 1,
    tokensUsed: 2_500,
    display: "13",
  });

  // Next item change refreshes capacity from new free space + current text size.
  const refreshed = applyUsageContext(
    unchanged,
    {
      events: [
        ...reloadedLargerEvents,
        {
          kind: "tool",
          serverId: "docs",
          name: "lookup",
          event: "loaded",
          text: "d".repeat(2_000),
        },
      ],
    },
    midSession(37_500),
  );
  assert.deepEqual(refreshed.context.measurement, {
    freeSpace: 37_500,
    residentItems: [
      { id: JSON.stringify(["skill", "guide"]), kind: "skill", tokens: 2_500 },
    ],
  });
  assertBridgeStep(refreshed, {
    usageBasis: "estimated",
    contextBasis: "free-space",
    usageEstimate: true,
    contextEstimate: false,
    estimate: true,
    capacity: 40_000,
    itemCount: 2,
    tokensUsed: 3_000,
    display: "19.8",
  });

  // Sequential clear -> reload with post-removal measurement matches the same capacity and score.
  const reloadedAfterClear = applyUsageContext(
    cleared,
    { events: reloadedLargerEvents },
    midSession(50_000),
  );
  assertBridgeStep(reloadedAfterClear, {
    usageBasis: "estimated",
    contextBasis: "free-space",
    usageEstimate: true,
    contextEstimate: false,
    estimate: true,
    capacity: 50_000,
    itemCount: 1,
    tokensUsed: 2_500,
    display: "13",
  });

  // Estimated session with user-setting fallback marks both usage and context as estimates.
  const userEstimate = applyUsageContext(
    started,
    { events: reloadedLargerEvents },
    midSession(null, null, 50_000),
  );
  assertBridgeStep(userEstimate, {
    usageBasis: "estimated",
    contextBasis: "user-setting",
    usageEstimate: true,
    contextEstimate: true,
    estimate: true,
    capacity: 50_000,
    itemCount: 1,
    tokensUsed: 2_500,
    display: "13",
  });
});
