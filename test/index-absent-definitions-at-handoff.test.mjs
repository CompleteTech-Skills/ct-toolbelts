import assert from "node:assert/strict";
import test from "node:test";
import {
  applyUsageContext,
  startUsageContext,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { handoffUsageContext } from "../packages/server/src/active-context-handoff.ts";
import {
  scoreSession,
  toSessionScoreInput,
} from "../packages/server/src/session-score-input.ts";
import { itemKey } from "../packages/server/src/unload-plan.ts";

const makeTool = (serverId, name, tokens, options = {}) => ({
  kind: "tool",
  serverId,
  name,
  tokens,
  loaded: true,
  resident: false,
  ...options,
});

const makeSkill = (name, tokens, options = {}) => ({
  kind: "skill",
  name,
  tokens,
  loaded: true,
  resident: false,
  ...options,
});

const loadedTool = (server, name, tokens) => ({
  kind: "tool",
  server,
  name,
  shown: "x".repeat(tokens * 4),
});

const midSession = (freeSpace) => ({
  phase: "mid-session",
  report: { totalWindow: null, freeSpace },
  userSetting: null,
});

function assertMatchesDirect(usage, sessionState, label) {
  const handoff = handoffUsageContext(usage);
  const input = toSessionScoreInput(sessionState, handoff.context);
  const sessionScore = scoreSession(sessionState, handoff.context);
  const directScore = calculateLoadScore(usage.scoreInput);

  assert.equal(
    sessionScore.contextCapacity,
    directScore.contextCapacity,
    `${label}: contextCapacity`,
  );
  assert.equal(
    sessionScore.itemCount,
    directScore.itemCount,
    `${label}: itemCount`,
  );
  assert.equal(
    sessionScore.tokensUsed,
    directScore.tokensUsed,
    `${label}: tokensUsed`,
  );
  assert.equal(sessionScore.display, directScore.display, `${label}: display`);
  assert.equal(sessionScore.level, directScore.level, `${label}: level`);
  assert.deepEqual(
    calculateLoadScore(input),
    directScore,
    `${label}: toSessionScoreInput score`,
  );
  return { handoff, input, sessionScore, directScore };
}

test("26,000 free plus 6,000 resident across same-named tools, removal, visibility, and resize", () => {
  const start = startUsageContext({
    report: { totalWindow: 32_000, freeSpace: null },
    userSetting: null,
  });

  // 20 tools of 300 tokens each = 6,000 resident tokens.
  // Two servers share tool names ("search" on alpha and beta).
  const initialTools = [];
  const alphaLoads = [];
  const betaLoads = [];
  for (let i = 0; i < 10; i++) {
    const name = i === 0 ? "search" : `op_${i}`;
    initialTools.push(
      makeTool("alpha", name, 300, {
        resident: true,
        residentTokens: 300,
        definitionInContext: i < 5,
      }),
    );
    alphaLoads.push(loadedTool("alpha", name, 300));
    initialTools.push(
      makeTool("beta", name, 300, {
        resident: true,
        residentTokens: 300,
        definitionInContext: i < 5,
      }),
    );
    betaLoads.push(loadedTool("beta", name, 300));
  }

  // First check: all 20 tools visible as 26,000 free + 6,000 resident = 32,000 capacity.
  const allVisibleUsage = applyUsageContext(
    start,
    {
      basis: "reported",
      items: initialTools.map((tool) => ({
        ...tool,
        definitionInContext: true,
      })),
    },
    midSession(26_000),
  );
  const fullState = {
    loads: { alpha: alphaLoads, beta: betaLoads },
    inContext: {},
  };
  const step1 = assertMatchesDirect(
    allVisibleUsage,
    fullState,
    "all 20 visible resident",
  );
  assert.equal(step1.sessionScore.contextCapacity, 32_000);
  assert.equal(step1.sessionScore.itemCount, 20);
  assert.equal(step1.sessionScore.tokensUsed, 6_000);
  assert.equal(step1.sessionScore.display, "56.9");
  assert.equal(step1.sessionScore.level, "slow-down");
  assert.equal(step1.handoff.context.definitionAbsentKeys, undefined);

  // Verify same-named tools on different servers are tracked separately.
  assert.equal(
    step1.handoff.context.residentTokens[
      itemKey(loadedTool("alpha", "search", 300))
    ],
    300,
  );
  assert.equal(
    step1.handoff.context.residentTokens[
      itemKey(loadedTool("beta", "search", 300))
    ],
    300,
  );

  // Second check: half hidden, including same-named "search" hidden on beta only.
  const mixedUsage = applyUsageContext(
    start,
    {
      basis: "reported",
      items: [
        makeTool("alpha", "search", 300, {
          resident: true,
          residentTokens: 300,
          definitionInContext: true,
        }),
        makeTool("beta", "search", 300, {
          resident: true,
          residentTokens: 300,
          definitionInContext: false,
        }),
        ...initialTools
          .filter((tool) => tool.name !== "search")
          .map((tool) => ({ ...tool })),
      ],
    },
    midSession(26_000),
  );
  const step2 = assertMatchesDirect(
    mixedUsage,
    fullState,
    "mixed visible and hidden",
  );
  assert.equal(step2.sessionScore.contextCapacity, 32_000);
  assert.equal(step2.sessionScore.itemCount, 9);
  assert.equal(step2.sessionScore.tokensUsed, 2_700);
  assert.deepEqual(step2.handoff.context.definitionAbsentKeys, [
    "tool:beta/search",
    "tool:alpha/op_5",
    "tool:beta/op_5",
    "tool:alpha/op_6",
    "tool:beta/op_6",
    "tool:alpha/op_7",
    "tool:beta/op_7",
    "tool:alpha/op_8",
    "tool:beta/op_8",
    "tool:alpha/op_9",
    "tool:beta/op_9",
  ]);

  // Third check: remove a resident (beta/search) so it is capacity-only.
  const removedUsage = applyUsageContext(
    mixedUsage,
    {
      basis: "reported",
      items: [
        makeTool("alpha", "search", 300, {
          resident: true,
          residentTokens: 300,
          definitionInContext: true,
        }),
        makeTool("beta", "search", 300, {
          loaded: false,
          inContext: false,
          resident: true,
          residentTokens: 300,
          definitionInContext: false,
        }),
        ...initialTools
          .filter((tool) => tool.name !== "search")
          .map((tool) => ({ ...tool })),
      ],
    },
    midSession(26_300),
  );
  const removedState = {
    loads: {
      alpha: alphaLoads,
      beta: betaLoads.filter((tool) => tool.name !== "search"),
    },
    inContext: {},
  };
  const step3 = assertMatchesDirect(
    removedUsage,
    removedState,
    "removed resident",
  );
  assert.equal(step3.sessionScore.contextCapacity, 32_000);
  assert.equal(step3.sessionScore.itemCount, 9);
  assert.equal(step3.sessionScore.tokensUsed, 2_700);
  const expectedAbsent = [
    { key: "tool:beta/search", kind: "tool" },
    { key: "tool:alpha/op_5", kind: "tool" },
    { key: "tool:beta/op_5", kind: "tool" },
    { key: "tool:alpha/op_6", kind: "tool" },
    { key: "tool:beta/op_6", kind: "tool" },
    { key: "tool:alpha/op_7", kind: "tool" },
    { key: "tool:beta/op_7", kind: "tool" },
    { key: "tool:alpha/op_8", kind: "tool" },
    { key: "tool:beta/op_8", kind: "tool" },
    { key: "tool:alpha/op_9", kind: "tool" },
    { key: "tool:beta/op_9", kind: "tool" },
  ];
  assert.deepEqual(step2.handoff.context.capacityOnlyResidents, expectedAbsent);
  assert.deepEqual(step3.handoff.context.capacityOnlyResidents, expectedAbsent);

  // Fourth check: a hidden definition (alpha/op_5) becomes visible again and
  // its measured size changes (300 -> 450).
  const resizedItems = [
    makeTool("alpha", "search", 300, {
      resident: true,
      residentTokens: 300,
      definitionInContext: true,
    }),
    makeTool("beta", "search", 300, {
      loaded: false,
      inContext: false,
      resident: true,
      residentTokens: 300,
      definitionInContext: false,
    }),
    ...initialTools
      .filter((tool) => tool.name !== "search")
      .map((tool) =>
        tool.serverId === "alpha" && tool.name === "op_5"
          ? {
              ...tool,
              tokens: 450,
              definitionInContext: true,
            }
          : { ...tool },
      ),
  ];
  const visibleAndResizedUsage = applyUsageContext(
    removedUsage,
    { basis: "reported", items: resizedItems },
    midSession(25_850),
  );
  const resizedState = {
    loads: {
      alpha: alphaLoads.map((tool) =>
        tool.name === "op_5" ? loadedTool("alpha", "op_5", 450) : tool,
      ),
      beta: betaLoads.filter((tool) => tool.name !== "search"),
    },
    inContext: {},
  };
  const step4 = assertMatchesDirect(
    visibleAndResizedUsage,
    resizedState,
    "definition visible again and resized",
  );
  assert.equal(
    step4.handoff.context.definitionAbsentKeys.includes("tool:alpha/op_5"),
    false,
  );
  assert.equal(
    step4.handoff.context.definitionAbsentKeys.includes("tool:beta/op_5"),
    true,
  );
  assert.equal(step4.sessionScore.itemCount, 10);
  assert.equal(step4.sessionScore.tokensUsed, 3_150);

  // Estimate labels match usage bridge metadata.
  assert.deepEqual(step4.handoff.estimates, {
    usageBasis: visibleAndResizedUsage.usageBasis,
    contextBasis: visibleAndResizedUsage.contextBasis,
    usageEstimate: visibleAndResizedUsage.usageEstimate,
    contextEstimate: visibleAndResizedUsage.contextEstimate,
    estimate: visibleAndResizedUsage.estimate,
  });
});

test("preserves input order, duplicate measurement errors, and estimate labels", () => {
  const start = startUsageContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: 16_000,
  });
  const usage = applyUsageContext(
    start,
    {
      basis: "estimated",
      items: [
        makeTool("srv-b", "zeta", 100, { definitionInContext: false }),
        makeSkill("guide", 200),
        makeTool("srv-a", "alpha", 150, { definitionInContext: false }),
        makeTool("srv-b", "alpha", 150, { definitionInContext: false }),
      ],
    },
    midSession(15_000),
  );

  // Duplicate absent definition item in items list must be deduplicated in
  // first-seen order without changing returned array order.
  const duplicatedUsage = {
    ...usage,
    items: [...usage.items, usage.items[0]],
  };
  const handoff = handoffUsageContext(duplicatedUsage);
  assert.deepEqual(handoff.context.definitionAbsentKeys, [
    "tool:srv-b/zeta",
    "tool:srv-a/alpha",
    "tool:srv-b/alpha",
  ]);
  assert.deepEqual(handoff.estimates, {
    usageBasis: "estimated",
    contextBasis: "free-space",
    usageEstimate: true,
    contextEstimate: false,
    estimate: true,
  });

  // Duplicate measured resident items must still throw.
  const dupId = usageItemId({ kind: "tool", serverId: "srv-a", name: "alpha" });
  const duplicateMeasurement = {
    ...usage,
    context: {
      ...usage.context,
      measurement: {
        freeSpace: 15_000,
        residentItems: [
          { id: dupId, kind: "tool", tokens: 150 },
          { id: dupId, kind: "tool", tokens: 150 },
        ],
      },
    },
  };
  assert.throws(
    () => handoffUsageContext(duplicateMeasurement),
    /Duplicate measured session item: tool:srv-a\/alpha/,
  );

  // Missing identity for a measured resident must still throw.
  const missingIdentity = {
    ...usage,
    context: {
      ...usage.context,
      measurement: {
        freeSpace: 15_000,
        residentItems: [
          { id: '["tool","ghost","missing"]', kind: "tool", tokens: 50 },
        ],
      },
    },
  };
  assert.throws(
    () => handoffUsageContext(missingIdentity),
    /Measured usage item has no identity/,
  );

  // Without a measurement, absent definitions are still preserved in order.
  const noMeasurement = applyUsageContext(start, {
    basis: "estimated",
    items: [
      makeTool("srv-z", "last", 50, {
        loaded: false,
        definitionInContext: false,
      }),
      makeTool("srv-a", "first", 50, {
        loaded: false,
        definitionInContext: false,
      }),
    ],
  });
  const noMeasurementHandoff = handoffUsageContext(noMeasurement);
  assert.deepEqual(noMeasurementHandoff.context, {
    totalContext: 16_000,
    definitionAbsentKeys: ["tool:srv-z/last", "tool:srv-a/first"],
  });
});

test("handles a large mostly hidden inventory efficiently and matches direct scoring", () => {
  const hiddenCount = 4_000;
  const visibleCount = 20;
  const serverIds = ["srv-0", "srv-1"];

  const start = startUsageContext({
    report: { totalWindow: 100_000, freeSpace: null },
    userSetting: null,
  });

  const usageItems = [];
  const loads = { "srv-0": [], "srv-1": [] };
  const expectedHiddenKeys = [];

  for (let i = 0; i < hiddenCount; i++) {
    const serverId = serverIds[i % 2];
    const name = `hidden_${Math.floor(i / 2)}`;
    usageItems.push(
      makeTool(serverId, name, 10, {
        resident: true,
        residentTokens: 10,
        definitionInContext: false,
      }),
    );
    loads[serverId].push(loadedTool(serverId, name, 10));
    expectedHiddenKeys.push(`tool:${serverId}/${name}`);
  }

  for (let i = 0; i < visibleCount; i++) {
    const serverId = serverIds[i % 2];
    const name = `visible_${i}`;
    usageItems.push(
      makeTool(serverId, name, 100, {
        resident: true,
        residentTokens: 100,
        definitionInContext: true,
      }),
    );
    loads[serverId].push(loadedTool(serverId, name, 100));
  }

  const residentTotal = hiddenCount * 10 + visibleCount * 100;
  const freeSpace = 100_000 - residentTotal;
  const usage = applyUsageContext(
    start,
    { basis: "reported", items: usageItems },
    midSession(freeSpace),
  );
  const sessionState = { loads, inContext: {} };

  const result = assertMatchesDirect(
    usage,
    sessionState,
    "large mostly hidden inventory",
  );
  assert.deepEqual(
    result.handoff.context.definitionAbsentKeys,
    expectedHiddenKeys,
  );
  assert.equal(result.sessionScore.contextCapacity, 100_000);
  assert.equal(result.sessionScore.itemCount, visibleCount);
  assert.equal(result.sessionScore.tokensUsed, visibleCount * 100);
});
