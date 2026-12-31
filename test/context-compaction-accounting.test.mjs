import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";
import {
  applyUsageContext,
  startUsageContext,
} from "../packages/core/src/usage-context-bridge.ts";

const startMeasurement = {
  phase: "start",
  report: { totalWindow: 10_000, freeSpace: null },
  userSetting: null,
};
const beforeMeasurement = {
  phase: "mid-session",
  report: { totalWindow: 10_000, freeSpace: 9_700 },
  userSetting: null,
};
const afterMeasurement = {
  phase: "mid-session",
  report: { totalWindow: 10_000, freeSpace: 9_800 },
  userSetting: null,
};

const item = (id, kind, tokens) => ({ id, kind, tokens });
const usageItem = (kind, name, tokens, extra = {}) => ({
  kind,
  name,
  tokens,
  loaded: true,
  resident: true,
  ...extra,
});
const score = (context) => calculateLoadScore(toLoadScoreInput(context));

function initialContext() {
  const start = startContext(startMeasurement);
  return changeContext(
    start,
    {
      type: "load",
      items: [
        item("skill:retained", "skill", 100),
        item("skill:expands", "skill", 100),
        item("tool:steady", "tool", 100),
      ],
    },
    startMeasurement,
  );
}

function takeBeforeObservation(context) {
  return changeContext(
    context,
    { type: "load", items: [] },
    beforeMeasurement,
    [
      item("skill:retained", "skill", 100),
      item("skill:expands", "skill", 100),
      item("tool:steady", "tool", 100),
    ],
  );
}

function takeAfterCompaction(context) {
  const survivingSnapshot = [
    item("skill:expands", "skill", 100),
    item("tool:steady", "tool", 100),
  ];
  const expanded = changeContext(
    context,
    { type: "expand", items: [item("skill:expands", "skill", 220)] },
    afterMeasurement,
    survivingSnapshot,
  );
  return changeContext(
    expanded,
    {
      type: "unload",
      ids: ["skill:retained"],
      removedIds: ["skill:retained"],
    },
    afterMeasurement,
    survivingSnapshot,
  );
}

test("fresh compaction observation follows measured residents and ignores chat growth", () => {
  const base = initialContext();
  const before = takeBeforeObservation(base);
  const beforeScore = score(before);
  assert.equal(beforeScore.contextCapacity, 10_000);
  assert.equal(beforeScore.tokensUsed, 300);

  const usageStart = startUsageContext({
    report: startMeasurement.report,
    userSetting: null,
  });
  const reportedBefore = {
    basis: "reported",
    items: [
      usageItem("skill", "retained", 100, { loaded: false }),
      usageItem("skill", "expands", 100),
      usageItem("tool", "steady", 100, { serverId: "srv" }),
    ],
  };
  const usageAtBefore = applyUsageContext(
    usageStart,
    reportedBefore,
    startMeasurement,
  );
  const chatOnly = applyUsageContext(
    usageAtBefore,
    {
      basis: "reported",
      items: reportedBefore.items.map((entry) => ({ ...entry })),
    },
    {
      phase: "mid-session",
      report: { totalWindow: 10_000, freeSpace: 9_650 },
      userSetting: null,
    },
  );
  assert.equal(chatOnly, usageAtBefore);
  assert.equal(score(before).display, beforeScore.display);

  const after = takeAfterCompaction(before);
  const afterScore = score(after);
  assert.equal(after.available.tokens, 10_000);
  assert.deepEqual(after.measurement.residentItems, [
    { id: "skill:expands", kind: "skill", tokens: 100 },
    { id: "tool:steady", kind: "tool", tokens: 100 },
  ]);
  assert.deepEqual(after.items, [
    item("skill:expands", "skill", 220),
    item("tool:steady", "tool", 100),
  ]);

  const reportedAfter = {
    basis: "reported",
    items: [
      usageItem("skill", "retained", 100, {
        loaded: false,
        resident: false,
        inContext: false,
      }),
      usageItem("skill", "expands", 220),
      usageItem("tool", "steady", 100, { serverId: "srv" }),
    ],
  };
  const usageAfter = applyUsageContext(
    usageAtBefore,
    reportedAfter,
    afterMeasurement,
  );
  assert.deepEqual(
    usageAfter.items
      .filter((entry) => entry.inContext)
      .map(({ name, tokens }) => ({ name, tokens })),
    [
      { name: "expands", tokens: 220 },
      { name: "steady", tokens: 100 },
    ],
  );
  assert.equal(afterScore.tokensUsed, 320);
  assert.equal(afterScore.itemCount, 2);
  assert.equal(afterScore.contextCapacity, 10_000);
  assert.equal(afterScore.display, beforeScore.display);

  const usageAfterChat = applyUsageContext(
    chatOnly,
    reportedAfter,
    afterMeasurement,
  );
  assert.deepEqual(usageAfterChat.scoreInput, usageAfter.scoreInput);
  assert.equal(
    calculateLoadScore(usageAfterChat.scoreInput).display,
    calculateLoadScore(usageAfter.scoreInput).display,
  );
});
