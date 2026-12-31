import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  applyUsageContext,
  startUsageContext,
} from "../packages/core/src/usage-context-bridge.ts";

const startMeasurement = {
  report: { totalWindow: 100_000, freeSpace: null },
  userSetting: null,
};

function snapshot(expandedTokens = 400) {
  return {
    basis: "reported",
    items: [
      {
        kind: "skill",
        name: "writer",
        tokens: expandedTokens,
        loaded: true,
        resident: true,
      },
      {
        kind: "skill",
        name: "lookup",
        tokens: 200,
        loaded: true,
        resident: true,
      },
    ],
  };
}

function scores(state) {
  const score = calculateLoadScore(state.scoreInput);
  return {
    input: state.scoreInput,
    itemCount: score.itemCount,
    tokensUsed: score.tokensUsed,
    capacity: score.contextCapacity,
    raw: score.rawScore,
    display: score.display,
  };
}

test("chat observations do not freeze later measurements or change their score", () => {
  const cleanStart = startUsageContext(startMeasurement);
  const chatStart = startUsageContext(startMeasurement);
  const initialUsage = snapshot();
  const cleanLoaded = applyUsageContext(cleanStart, initialUsage, {
    phase: "start",
    ...startMeasurement,
  });
  let chatLoaded = applyUsageContext(chatStart, initialUsage, {
    phase: "start",
    ...startMeasurement,
  });

  for (const chatLength of [1, 4, 12, 30]) {
    const chatOnlyUsage = {
      basis: "reported",
      items: initialUsage.items.map((item) => ({ ...item })),
    };
    chatLoaded = applyUsageContext(chatLoaded, chatOnlyUsage, {
      phase: "mid-session",
      report: { totalWindow: 100_000, freeSpace: 40_000 - chatLength * 1_000 },
      userSetting: null,
    });
  }
  assert.equal(chatLoaded, applyUsageContext(chatLoaded, initialUsage));
  assert.deepEqual(chatLoaded.scoreInput, cleanLoaded.scoreInput);

  const expandedUsage = snapshot(800);
  const cleanExpanded = applyUsageContext(cleanLoaded, expandedUsage, {
    phase: "mid-session",
    report: { totalWindow: 100_000, freeSpace: 40_000 },
    userSetting: null,
  });
  const chatExpanded = applyUsageContext(chatLoaded, expandedUsage, {
    phase: "mid-session",
    report: { totalWindow: 100_000, freeSpace: 40_000 },
    userSetting: null,
  });

  // 40,000 free + pre-change residents (400 + 200) = 40,600 capacity.
  assert.deepEqual(scores(cleanExpanded), scores(chatExpanded));
  assert.deepEqual(scores(chatExpanded), {
    input: {
      items: [
        {
          kind: "skill",
          tokens: 800,
          loaded: true,
          resident: true,
          residentTokens: 400,
        },
        {
          kind: "skill",
          tokens: 200,
          loaded: true,
          resident: true,
          residentTokens: 200,
        },
      ],
      freeContext: 40_000,
    },
    itemCount: 2,
    tokensUsed: 1_000,
    capacity: 40_600,
    raw: (2 + (5 * 1_000 * 100) / 40_600) / 2,
    display: "7.2",
  });

  const removedUsage = {
    basis: "reported",
    items: [
      { ...expandedUsage.items[0] },
      {
        ...expandedUsage.items[1],
        loaded: false,
        resident: false,
        inContext: false,
      },
    ],
  };
  const cleanRemoved = applyUsageContext(cleanExpanded, removedUsage, {
    phase: "mid-session",
    report: { totalWindow: 100_000, freeSpace: 39_200 },
    userSetting: null,
  });
  const chatRemoved = applyUsageContext(chatExpanded, removedUsage, {
    phase: "mid-session",
    report: { totalWindow: 100_000, freeSpace: 39_200 },
    userSetting: null,
  });

  // 39,200 free + pre-change residents (800 + 200) = 40,200 capacity.
  assert.deepEqual(scores(cleanRemoved), scores(chatRemoved));
  assert.deepEqual(scores(chatRemoved), {
    input: {
      items: [
        {
          kind: "skill",
          tokens: 800,
          loaded: true,
          resident: true,
          residentTokens: 800,
        },
        {
          kind: "skill",
          tokens: 200,
          loaded: false,
          inContext: false,
          resident: true,
          residentTokens: 200,
        },
      ],
      freeContext: 39_200,
    },
    itemCount: 1,
    tokensUsed: 800,
    capacity: 40_200,
    raw: (1 + 5 * ((800 / 40_200) * 100)) / 2,
    display: "5.5",
  });

  const settingFallback = startUsageContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: 80_000,
  });
  assert.equal(settingFallback.scoreInput.totalContext, 80_000);
  assert.equal(settingFallback.contextBasis, "user-setting");
  assert.equal(settingFallback.contextEstimate, true);
  assert.equal(settingFallback.estimate, true);
});
