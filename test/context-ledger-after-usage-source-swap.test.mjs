import assert from "node:assert/strict";
import test from "node:test";
import { breakdownContextCapacity } from "../packages/core/src/context-capacity-ledger.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
  updateUsageContextSetting,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";

const TOTAL_WINDOW = 20_000;
const INITIAL_FREE = 19_000;
const CHAT_GROWTH = 1_200;

const midMeasured = (freeSpace, userSetting = null, totalWindow = null) => ({
  phase: "mid-session",
  report: { totalWindow, freeSpace },
  userSetting,
});

const textOfTokens = (tokens) => "x".repeat(tokens * 4);

const reported = (items) => ({ basis: "reported", items });

const skillItem = (name, tokens, extra = {}) => ({
  kind: "skill",
  name,
  tokens,
  loaded: true,
  inContext: true,
  ...extra,
});

const toolItem = (serverId, name, tokens, extra = {}) => ({
  kind: "tool",
  serverId,
  name,
  tokens,
  loaded: true,
  inContext: true,
  ...extra,
});

function assertParity(
  state,
  directInput,
  expectedLedger,
  expectedBasis,
  label,
) {
  const ledger = breakdownContextCapacity(state.context);
  assert.deepEqual(ledger, expectedLedger, `${label}: capacity ledger`);

  const report = getScoreInput(state);
  assert.equal(
    report.usageBasis,
    expectedBasis.usageBasis,
    `${label}: usageBasis`,
  );
  assert.equal(
    report.usageEstimate,
    expectedBasis.usageEstimate,
    `${label}: usageEstimate`,
  );
  assert.equal(
    report.contextBasis,
    expectedBasis.contextBasis,
    `${label}: contextBasis`,
  );
  assert.equal(
    report.contextEstimate,
    expectedBasis.contextEstimate,
    `${label}: contextEstimate`,
  );
  assert.equal(report.estimate, expectedBasis.estimate, `${label}: estimate`);

  const fromBridge = calculateLoadScore(report.input);
  const fromDirect = calculateLoadScore(directInput);
  assert.deepEqual(fromBridge, fromDirect, `${label}: bridge vs direct score`);
  assert.equal(
    fromBridge.contextCapacity,
    ledger.availableTokens,
    `${label}: score capacity matches ledger`,
  );
  assert.equal(
    fromBridge.tokensUsed,
    ledger.current.residentTokens,
    `${label}: score tokens match current ledger residents`,
  );
  return fromBridge;
}

test("usage source swap keeps flat totals, separates measured residents from current per-kind totals, and exposes basis changes", () => {
  const serverAId = usageItemId({
    kind: "tool",
    serverId: "server-a",
    name: "search",
  });
  const serverBId = usageItemId({
    kind: "tool",
    serverId: "server-b",
    name: "search",
  });
  assert.notEqual(serverAId, serverBId);

  const start = startUsageContext({
    report: { totalWindow: TOTAL_WINDOW, freeSpace: null },
    userSetting: null,
  });
  assertParity(
    start,
    { items: [], totalContext: TOTAL_WINDOW },
    {
      basis: "total-window",
      availableTokens: TOTAL_WINDOW,
      freeSpaceTokens: null,
      measured: null,
      current: { residentTokens: 0, byKind: { skill: 0, tool: 0 } },
      sinceMeasurement: null,
    },
    {
      usageBasis: "reported",
      usageEstimate: false,
      contextBasis: "total-window",
      contextEstimate: false,
      estimate: false,
    },
    "start",
  );

  // Stage 1: estimated events with identical tool names on two servers.
  const estimatedBefore = applyUsageContext(
    start,
    {
      events: [
        {
          kind: "skill",
          name: "guide",
          event: "loaded",
          text: textOfTokens(400),
          resident: true,
        },
        {
          kind: "tool",
          serverId: "server-a",
          name: "search",
          event: "loaded",
          text: textOfTokens(400),
          resident: true,
        },
        {
          kind: "tool",
          serverId: "server-b",
          name: "search",
          event: "loaded",
          text: textOfTokens(200),
          resident: true,
        },
      ],
    },
    midMeasured(INITIAL_FREE),
  );
  assert.equal(estimatedBefore.items.length, 3);
  assert.deepEqual(
    estimatedBefore.items.map((item) => item.id),
    ['["skill","guide"]', serverAId, serverBId],
  );

  const scoreBefore = assertParity(
    estimatedBefore,
    {
      freeContext: INITIAL_FREE,
      items: [
        {
          kind: "skill",
          tokens: 400,
          loaded: true,
          resident: true,
          residentTokens: 400,
        },
        {
          kind: "tool",
          tokens: 400,
          loaded: true,
          resident: true,
          residentTokens: 400,
        },
        {
          kind: "tool",
          tokens: 200,
          loaded: true,
          resident: true,
          residentTokens: 200,
        },
      ],
    },
    {
      basis: "measurement",
      availableTokens: TOTAL_WINDOW,
      freeSpaceTokens: INITIAL_FREE,
      measured: {
        residentTokens: 1_000,
        byKind: { skill: 400, tool: 600 },
      },
      current: {
        residentTokens: 1_000,
        byKind: { skill: 400, tool: 600 },
      },
      sinceMeasurement: {
        additions: { skill: 0, tool: 0 },
        expansions: { skill: 0, tool: 0 },
        released: { skill: 0, tool: 0 },
      },
    },
    {
      usageBasis: "estimated",
      usageEstimate: true,
      contextBasis: "free-space",
      contextEstimate: false,
      estimate: true,
    },
    "estimated before handoff",
  );
  assert.equal(scoreBefore.display, "14");
  assert.equal(scoreBefore.level, "good");

  // Stage 2: hand off to reported snapshot. The skill expands by 200 tokens
  // while the retained tool on server-a releases 200 tokens, keeping total
  // usage flat at 1,000 and the displayed score fixed at 14.
  const reportedAfter = applyUsageContext(
    estimatedBefore,
    reported([
      skillItem("guide", 600, { resident: true, residentTokens: 400 }),
      toolItem("server-a", "search", 200, {
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 400,
      }),
      toolItem("server-b", "search", 200, {
        loaded: true,
        inContext: true,
        resident: true,
        residentTokens: 200,
      }),
    ]),
    midMeasured(INITIAL_FREE),
  );
  const scoreReported = assertParity(
    reportedAfter,
    {
      freeContext: INITIAL_FREE,
      items: [
        {
          kind: "skill",
          tokens: 600,
          loaded: true,
          resident: true,
          residentTokens: 400,
        },
        {
          kind: "tool",
          tokens: 200,
          loaded: true,
          resident: true,
          residentTokens: 400,
        },
        {
          kind: "tool",
          tokens: 200,
          loaded: true,
          resident: true,
          residentTokens: 200,
        },
      ],
    },
    {
      basis: "measurement",
      availableTokens: TOTAL_WINDOW,
      freeSpaceTokens: INITIAL_FREE,
      measured: {
        residentTokens: 1_000,
        byKind: { skill: 400, tool: 600 },
      },
      current: {
        residentTokens: 1_000,
        byKind: { skill: 600, tool: 400 },
      },
      sinceMeasurement: {
        additions: { skill: 0, tool: 0 },
        expansions: { skill: 200, tool: 0 },
        released: { skill: 0, tool: 200 },
      },
    },
    {
      usageBasis: "reported",
      usageEstimate: false,
      contextBasis: "free-space",
      contextEstimate: false,
      estimate: false,
    },
    "reported after equal-token swap",
  );
  assert.equal(scoreReported.display, scoreBefore.display);
  assert.equal(scoreReported.rawScore, scoreBefore.rawScore);

  // Stage 3: a chat-only interval changes free space without any item delta.
  const duringChat = applyUsageContext(
    reportedAfter,
    reported([
      skillItem("guide", 600, { resident: true, residentTokens: 400 }),
      toolItem("server-a", "search", 200, {
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 400,
      }),
      toolItem("server-b", "search", 200, {
        loaded: true,
        inContext: true,
        resident: true,
        residentTokens: 200,
      }),
    ]),
    midMeasured(INITIAL_FREE - CHAT_GROWTH),
  );
  assert.equal(duringChat, reportedAfter);
  assert.equal(duringChat.context.measurement.freeSpace, INITIAL_FREE);

  // Stage 4: swap back to estimated events with the same flat totals. The
  // displayed score remains 14 while the evidence basis flips back to estimated.
  const estimatedBack = applyUsageContext(
    duringChat,
    {
      events: [
        {
          kind: "skill",
          name: "guide",
          event: "loaded",
          text: textOfTokens(600),
          resident: true,
        },
        {
          kind: "tool",
          serverId: "server-a",
          name: "search",
          event: "loaded",
          text: textOfTokens(200),
          resident: true,
        },
        {
          kind: "tool",
          serverId: "server-a",
          name: "search",
          event: "unloaded",
          resident: true,
        },
        {
          kind: "tool",
          serverId: "server-b",
          name: "search",
          event: "loaded",
          text: textOfTokens(200),
          resident: true,
        },
      ],
    },
    midMeasured(INITIAL_FREE),
  );
  const scoreEstimatedBack = assertParity(
    estimatedBack,
    {
      freeContext: INITIAL_FREE,
      items: [
        {
          kind: "skill",
          tokens: 600,
          loaded: true,
          resident: true,
          residentTokens: 400,
        },
        {
          kind: "tool",
          tokens: 200,
          loaded: true,
          resident: true,
          residentTokens: 400,
        },
        {
          kind: "tool",
          tokens: 200,
          loaded: true,
          resident: true,
          residentTokens: 200,
        },
      ],
    },
    {
      basis: "measurement",
      availableTokens: TOTAL_WINDOW,
      freeSpaceTokens: INITIAL_FREE,
      measured: {
        residentTokens: 1_000,
        byKind: { skill: 400, tool: 600 },
      },
      current: {
        residentTokens: 1_000,
        byKind: { skill: 600, tool: 400 },
      },
      sinceMeasurement: {
        additions: { skill: 0, tool: 0 },
        expansions: { skill: 200, tool: 0 },
        released: { skill: 0, tool: 200 },
      },
    },
    {
      usageBasis: "estimated",
      usageEstimate: true,
      contextBasis: "free-space",
      contextEstimate: false,
      estimate: true,
    },
    "estimated after return swap",
  );
  assert.equal(scoreEstimatedBack.display, scoreReported.display);
  assert.equal(scoreEstimatedBack.rawScore, scoreReported.rawScore);

  // Stage 5: a fresh free-space measurement carried by a zero-token marker
  // refreshes measured residents to the post-swap per-kind totals.
  const freshFreeSpace = INITIAL_FREE - CHAT_GROWTH;
  const afterFresh = applyUsageContext(
    estimatedBack,
    {
      events: [
        {
          kind: "skill",
          name: "guide",
          event: "loaded",
          text: textOfTokens(600),
          resident: true,
        },
        {
          kind: "tool",
          serverId: "server-a",
          name: "search",
          event: "loaded",
          text: textOfTokens(200),
          resident: true,
        },
        {
          kind: "tool",
          serverId: "server-a",
          name: "search",
          event: "unloaded",
          resident: true,
        },
        {
          kind: "tool",
          serverId: "server-b",
          name: "search",
          event: "loaded",
          text: textOfTokens(200),
          resident: true,
        },
        {
          kind: "skill",
          name: "checkpoint",
          event: "loaded",
          text: "",
          resident: false,
        },
      ],
    },
    midMeasured(freshFreeSpace),
  );
  assertParity(
    afterFresh,
    {
      freeContext: freshFreeSpace,
      items: [
        {
          kind: "skill",
          tokens: 600,
          loaded: true,
          resident: true,
          residentTokens: 600,
        },
        {
          kind: "tool",
          tokens: 200,
          loaded: true,
          resident: true,
          residentTokens: 200,
        },
        {
          kind: "tool",
          tokens: 200,
          loaded: true,
          resident: true,
          residentTokens: 200,
        },
        {
          kind: "skill",
          tokens: 0,
          loaded: true,
        },
      ],
    },
    {
      basis: "measurement",
      availableTokens: freshFreeSpace + 1_000,
      freeSpaceTokens: freshFreeSpace,
      measured: {
        residentTokens: 1_000,
        byKind: { skill: 600, tool: 400 },
      },
      current: {
        residentTokens: 1_000,
        byKind: { skill: 600, tool: 400 },
      },
      sinceMeasurement: {
        additions: { skill: 0, tool: 0 },
        expansions: { skill: 0, tool: 0 },
        released: { skill: 0, tool: 0 },
      },
    },
    {
      usageBasis: "estimated",
      usageEstimate: true,
      contextBasis: "free-space",
      contextEstimate: false,
      estimate: true,
    },
    "fresh free-space measurement",
  );
});

test("user window fallback stays labeled as an estimate across source swaps and reports unknown when cleared", () => {
  const start = startUsageContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: TOTAL_WINDOW,
  });

  const estimated = applyUsageContext(
    start,
    {
      events: [
        {
          kind: "skill",
          name: "guide",
          event: "loaded",
          text: textOfTokens(400),
        },
        {
          kind: "tool",
          serverId: "server-a",
          name: "search",
          event: "loaded",
          text: textOfTokens(400),
        },
        {
          kind: "tool",
          serverId: "server-b",
          name: "search",
          event: "loaded",
          text: textOfTokens(200),
        },
      ],
    },
    midMeasured(null, TOTAL_WINDOW),
  );
  const scoreEstimated = assertParity(
    estimated,
    {
      totalContext: TOTAL_WINDOW,
      items: [
        { kind: "skill", tokens: 400, loaded: true },
        { kind: "tool", tokens: 400, loaded: true },
        { kind: "tool", tokens: 200, loaded: true },
      ],
    },
    {
      basis: "estimate",
      availableTokens: TOTAL_WINDOW,
      freeSpaceTokens: null,
      measured: null,
      current: { residentTokens: 1_000, byKind: { skill: 400, tool: 600 } },
      sinceMeasurement: null,
    },
    {
      usageBasis: "estimated",
      usageEstimate: true,
      contextBasis: "user-setting",
      contextEstimate: true,
      estimate: true,
    },
    "user window fallback with estimated events",
  );
  assert.equal(scoreEstimated.display, "14");

  // Switching to reported usage clears usageEstimate, but the user-window
  // fallback keeps contextEstimate and overall estimate true.
  const reportedFallback = applyUsageContext(
    estimated,
    reported([
      skillItem("guide", 600),
      toolItem("server-a", "search", 200, { loaded: false, inContext: true }),
      toolItem("server-b", "search", 200),
    ]),
    midMeasured(null, TOTAL_WINDOW),
  );
  const scoreReported = assertParity(
    reportedFallback,
    {
      totalContext: TOTAL_WINDOW,
      items: [
        { kind: "skill", tokens: 600, loaded: true },
        { kind: "tool", tokens: 200, loaded: true },
        { kind: "tool", tokens: 200, loaded: true },
      ],
    },
    {
      basis: "estimate",
      availableTokens: TOTAL_WINDOW,
      freeSpaceTokens: null,
      measured: null,
      current: { residentTokens: 1_000, byKind: { skill: 600, tool: 400 } },
      sinceMeasurement: null,
    },
    {
      usageBasis: "reported",
      usageEstimate: false,
      contextBasis: "user-setting",
      contextEstimate: true,
      estimate: true,
    },
    "user window fallback with reported snapshot",
  );
  assert.equal(scoreReported.display, scoreEstimated.display);
  assert.equal(scoreReported.rawScore, scoreEstimated.rawScore);

  // Clearing the user window setting falls back to unknown capacity.
  const cleared = updateUsageContextSetting(reportedFallback, null);
  const scoreUnknown = assertParity(
    cleared,
    {
      items: [
        { kind: "skill", tokens: 600, loaded: true },
        { kind: "tool", tokens: 200, loaded: true },
        { kind: "tool", tokens: 200, loaded: true },
      ],
    },
    {
      basis: "unknown",
      availableTokens: null,
      freeSpaceTokens: null,
      measured: null,
      current: { residentTokens: 1_000, byKind: { skill: 600, tool: 400 } },
      sinceMeasurement: null,
    },
    {
      usageBasis: "reported",
      usageEstimate: false,
      contextBasis: "unknown",
      contextEstimate: true,
      estimate: true,
    },
    "cleared user window fallback",
  );
  assert.equal(scoreUnknown.display, "unknown");
  assert.equal(scoreUnknown.level, null);
});
