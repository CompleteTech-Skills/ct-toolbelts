import test from "node:test";
import assert from "node:assert/strict";
import {
  changeContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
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

function inventoryOf(state) {
  return state.context.items.map(
    ({ id, kind, tokens, definitionInContext }) => ({
      id,
      kind,
      tokens,
      ...(definitionInContext === undefined ? {} : { definitionInContext }),
    }),
  );
}

test("changing fallback context size twice during retention preserves resident inventory and updates score", () => {
  const skillId = usageItemId({ kind: "skill", name: "writer" });
  const toolId = usageItemId({
    kind: "tool",
    serverId: "server-a",
    name: "search",
  });
  const laterToolId = usageItemId({
    kind: "tool",
    serverId: "server-b",
    name: "lookup",
  });

  // Start with missing reported measurements and an initial fallback setting.
  const start = startUsageContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: 10_000,
  });
  const startReport = getScoreInput(start);
  assert.equal(startReport.contextBasis, "user-setting");
  assert.equal(startReport.contextEstimate, true);
  assert.equal(startReport.estimate, true);
  assert.equal(calculateLoadScore(startReport.input).contextCapacity, 10_000);

  // Observe an initial skill (100 tokens) and tool (200 tokens).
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
  const loadedReport = getScoreInput(loaded);
  const loadedScore = calculateLoadScore(loadedReport.input);
  assert.equal(loadedReport.usageBasis, "estimated");
  assert.equal(loadedReport.contextBasis, "user-setting");
  assert.equal(loadedReport.usageEstimate, true);
  assert.equal(loadedReport.contextEstimate, true);
  assert.equal(loadedReport.estimate, true);
  assert.equal(loadedScore.itemCount, 2);
  assert.equal(loadedScore.tokensUsed, 300);
  assert.equal(loadedScore.contextCapacity, 10_000);
  assert.equal(loadedScore.rawScore, expectedRawScore(2, 300, 10_000));

  // Retain the expanded skill (200 tokens) and remove the tool completely.
  const retentionEvents = [
    ...baseEvents,
    {
      kind: "skill",
      name: "writer",
      event: "instructions-read",
      text: "c".repeat(400),
    },
    { kind: "skill", name: "writer", event: "unloaded" },
    {
      kind: "tool",
      serverId: "server-a",
      name: "search",
      event: "unloaded",
      text: "",
      textMode: "current",
    },
  ];
  const retained = applyUsageContext(
    loaded,
    contextUsage({ events: retentionEvents }),
    missingMeasure(10_000),
  );
  const retainedReport = getScoreInput(retained);
  const retainedScore = calculateLoadScore(retainedReport.input);
  const residentInventory = inventoryOf(retained);
  assert.deepEqual(residentInventory, [
    { id: skillId, kind: "skill", tokens: 200 },
  ]);
  assert.equal(
    retained.items.find((item) => item.id === skillId)?.loaded,
    false,
  );
  assert.equal(
    retained.items.find((item) => item.id === skillId)?.inContext,
    true,
  );
  assert.equal(
    retained.items.find((item) => item.id === toolId)?.inContext,
    false,
  );
  assert.equal(retainedReport.usageBasis, "estimated");
  assert.equal(retainedReport.contextBasis, "user-setting");
  assert.equal(retainedReport.usageEstimate, true);
  assert.equal(retainedReport.contextEstimate, true);
  assert.equal(retainedReport.estimate, true);
  assert.equal(retainedScore.itemCount, 1);
  assert.equal(retainedScore.tokensUsed, 200);
  assert.equal(retainedScore.contextCapacity, 10_000);
  assert.equal(retainedScore.rawScore, expectedRawScore(1, 200, 10_000));

  // First fallback context size change before another load.
  const firstChange = updateUsageContextSetting(retained, 4_000);
  const firstReport = getScoreInput(firstChange);
  const firstScore = calculateLoadScore(firstReport.input);
  assert.deepEqual(inventoryOf(firstChange), residentInventory);
  assert.deepEqual(firstChange.items, retained.items);
  assert.equal(firstReport.usageBasis, "estimated");
  assert.equal(firstReport.contextBasis, "user-setting");
  assert.equal(firstReport.usageEstimate, true);
  assert.equal(firstReport.contextEstimate, true);
  assert.equal(firstReport.estimate, true);
  assert.equal(firstScore.itemCount, 1);
  assert.equal(firstScore.tokensUsed, 200);
  assert.equal(firstScore.contextCapacity, 4_000);
  assert.equal(firstScore.rawScore, expectedRawScore(1, 200, 4_000));
  assert.equal(firstScore.display, "13");

  // Second fallback context size change before another load.
  const secondChange = updateUsageContextSetting(firstChange, 20_000);
  const secondReport = getScoreInput(secondChange);
  const secondScore = calculateLoadScore(secondReport.input);
  assert.deepEqual(inventoryOf(secondChange), residentInventory);
  assert.deepEqual(secondChange.items, retained.items);
  assert.equal(secondReport.usageBasis, "estimated");
  assert.equal(secondReport.contextBasis, "user-setting");
  assert.equal(secondReport.usageEstimate, true);
  assert.equal(secondReport.contextEstimate, true);
  assert.equal(secondReport.estimate, true);
  assert.equal(secondScore.itemCount, 1);
  assert.equal(secondScore.tokensUsed, 200);
  assert.equal(secondScore.contextCapacity, 20_000);
  assert.equal(secondScore.rawScore, expectedRawScore(1, 200, 20_000));
  assert.equal(secondScore.display, "3");

  // Another load uses the latest fallback context size and preserves the removed tool absence.
  const reloadedEvents = [
    ...retentionEvents,
    {
      kind: "tool",
      serverId: "server-b",
      name: "lookup",
      event: "loaded",
      text: "d".repeat(1_200),
    },
  ];
  const afterLoad = applyUsageContext(
    secondChange,
    contextUsage({ events: reloadedEvents }),
    missingMeasure(20_000),
  );
  const afterLoadReport = getScoreInput(afterLoad);
  const afterLoadScore = calculateLoadScore(afterLoadReport.input);
  assert.deepEqual(inventoryOf(afterLoad), [
    { id: skillId, kind: "skill", tokens: 200 },
    {
      id: laterToolId,
      kind: "tool",
      tokens: 300,
      definitionInContext: true,
    },
  ]);
  assert.equal(afterLoadReport.contextBasis, "user-setting");
  assert.equal(afterLoadReport.contextEstimate, true);
  assert.equal(afterLoadReport.estimate, true);
  assert.equal(afterLoadScore.itemCount, 2);
  assert.equal(afterLoadScore.tokensUsed, 500);
  assert.equal(afterLoadScore.contextCapacity, 20_000);
  assert.equal(afterLoadScore.rawScore, expectedRawScore(2, 500, 20_000));
});

test("actual reported capacity wins over fallback setting and return to missing measurements sets estimate", () => {
  const skillId = usageItemId({ kind: "skill", name: "writer" });

  // Start with reported usage and a reported mid-session free-space reading.
  const start = startUsageContext({
    report: { totalWindow: 50_000, freeSpace: null },
    userSetting: 4_000,
  });
  const reportedLoaded = applyUsageContext(
    start,
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "writer",
          tokens: 100,
          loaded: true,
          resident: true,
        },
        {
          kind: "tool",
          serverId: "server-a",
          name: "search",
          tokens: 200,
          loaded: true,
          resident: true,
          definitionInContext: true,
        },
      ],
    },
    {
      phase: "mid-session",
      report: { totalWindow: 50_000, freeSpace: 15_000 },
      userSetting: 4_000,
    },
  );
  const reportedLoadedReport = getScoreInput(reportedLoaded);
  assert.equal(reportedLoadedReport.usageBasis, "reported");
  assert.equal(reportedLoadedReport.contextBasis, "free-space");
  assert.equal(reportedLoadedReport.usageEstimate, false);
  assert.equal(reportedLoadedReport.contextEstimate, false);
  assert.equal(reportedLoadedReport.estimate, false);

  // Retain the expanded skill (200 tokens) and remove the tool completely while
  // passing a conflicting fallback setting: reported free space must still win.
  const withFreeSpace = applyUsageContext(
    reportedLoaded,
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "writer",
          tokens: 200,
          loaded: false,
          inContext: true,
          resident: true,
          residentTokens: 200,
        },
        {
          kind: "tool",
          serverId: "server-a",
          name: "search",
          tokens: 0,
          loaded: false,
          inContext: false,
          definitionInContext: false,
          resident: false,
        },
      ],
    },
    {
      phase: "mid-session",
      report: { totalWindow: 50_000, freeSpace: 15_000 },
      userSetting: 4_000,
    },
  );
  const freeReport = getScoreInput(withFreeSpace);
  const freeScore = calculateLoadScore(freeReport.input);
  assert.equal(freeReport.contextBasis, "free-space");
  assert.equal(freeReport.contextEstimate, false);
  assert.equal(freeReport.usageEstimate, false);
  assert.equal(freeReport.estimate, false);
  assert.equal(withFreeSpace.context.available.tokens, 15_300);
  assert.equal(freeScore.itemCount, 1);
  assert.equal(freeScore.tokensUsed, 200);
  assert.equal(freeScore.contextCapacity, 15_300);
  assert.equal(freeScore.rawScore, expectedRawScore(1, 200, 15_300));

  // When only reported totalWindow is available mid-session, it beats userSetting
  // and is marked as an estimate.
  const totalWindowContext = changeContext(
    withFreeSpace.context,
    { type: "load", items: [] },
    {
      phase: "mid-session",
      report: { totalWindow: 50_000, freeSpace: null },
      userSetting: 4_000,
    },
    withFreeSpace.context.items,
  );
  assert.equal(totalWindowContext.available.basis, "total-window");
  assert.equal(totalWindowContext.available.tokens, 50_000);
  assert.equal(totalWindowContext.available.estimate, true);
  assert.equal(
    calculateLoadScore(toLoadScoreInput(totalWindowContext)).contextCapacity,
    50_000,
  );

  // Return to missing measurements with a fallback setting: estimate flips to true
  // and the resident inventory stays intact.
  const backToFallback = updateUsageContextSetting(withFreeSpace, 8_000);
  const fallbackReport = getScoreInput(backToFallback);
  const fallbackScore = calculateLoadScore(fallbackReport.input);
  assert.deepEqual(inventoryOf(backToFallback), [
    { id: skillId, kind: "skill", tokens: 200 },
  ]);
  assert.equal(backToFallback.context.measurement, undefined);
  assert.equal(fallbackReport.usageBasis, "reported");
  assert.equal(fallbackReport.contextBasis, "user-setting");
  assert.equal(fallbackReport.usageEstimate, false);
  assert.equal(fallbackReport.contextEstimate, true);
  assert.equal(fallbackReport.estimate, true);
  assert.equal(fallbackScore.itemCount, 1);
  assert.equal(fallbackScore.tokensUsed, 200);
  assert.equal(fallbackScore.contextCapacity, 8_000);
  assert.equal(fallbackScore.rawScore, expectedRawScore(1, 200, 8_000));

  // Return to missing measurements with no fallback setting: capacity is unknown
  // and estimate remains true while resident usage is preserved.
  const backToUnknown = updateUsageContextSetting(backToFallback, null);
  const unknownReport = getScoreInput(backToUnknown);
  const unknownScore = calculateLoadScore(unknownReport.input);
  assert.deepEqual(inventoryOf(backToUnknown), [
    { id: skillId, kind: "skill", tokens: 200 },
  ]);
  assert.equal(unknownReport.contextBasis, "unknown");
  assert.equal(unknownReport.contextEstimate, true);
  assert.equal(unknownReport.usageEstimate, false);
  assert.equal(unknownReport.estimate, true);
  assert.equal(unknownScore.itemCount, 1);
  assert.equal(unknownScore.tokensUsed, 200);
  assert.equal(unknownScore.contextCapacity, null);
  assert.equal(unknownScore.rawScore, null);
  assert.equal(unknownScore.display, "unknown");
  assert.equal(unknownScore.level, null);
});

test("invalid fallback context size is rejected without changing retained state", () => {
  const start = startUsageContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: 10_000,
  });
  const retained = applyUsageContext(
    start,
    contextUsage({
      events: [
        {
          kind: "skill",
          name: "writer",
          event: "loaded",
          text: "a".repeat(400),
        },
        { kind: "skill", name: "writer", event: "unloaded" },
      ],
    }),
    missingMeasure(10_000),
  );
  const before = getScoreInput(retained);
  const beforeInventory = inventoryOf(retained);

  assert.throws(() => updateUsageContextSetting(retained, -1), RangeError);
  assert.throws(
    () => updateUsageContextSetting(retained, Number.NaN),
    RangeError,
  );
  assert.throws(
    () => updateUsageContextSetting(retained, Number.POSITIVE_INFINITY),
    RangeError,
  );

  assert.deepEqual(getScoreInput(retained), before);
  assert.deepEqual(inventoryOf(retained), beforeInventory);
});
