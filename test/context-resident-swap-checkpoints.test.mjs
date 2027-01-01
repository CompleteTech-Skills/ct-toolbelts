import test from "node:test";
import assert from "node:assert/strict";
import {
  changeContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
} from "../packages/core/src/usage-context-bridge.ts";
import { diagnoseUsageCheckpoints } from "../packages/core/src/context-usage-checkpoints.ts";

const totalWindow = 10_000;
const initialFree = 8_500;

const measured = (freeSpace, userSetting = null) => ({
  phase: "mid-session",
  report: { totalWindow: null, freeSpace },
  userSetting,
});

const item = (kind, name, tokens, extra = {}) => ({
  kind,
  ...(kind === "tool" ? { serverId: "local" } : {}),
  name,
  tokens,
  loaded: true,
  ...extra,
});

const usage = (items) => ({ basis: "reported", items });

function assertCapacityAndScore(state, { capacity, count, tokens }, label) {
  const report = getScoreInput(state);
  const score = calculateLoadScore(report.input);
  assert.equal(score.contextCapacity, capacity, `${label}: capacity`);
  assert.equal(score.itemCount, count, `${label}: item count`);
  assert.equal(score.tokensUsed, tokens, `${label}: current text counted once`);
  assert.equal(
    score.contextCapacity,
    report.input.freeContext +
      report.input.items.reduce(
        (sum, entry) => sum + (entry.resident ? entry.residentTokens : 0),
        0,
      ),
    `${label}: free space plus specific measured residents`,
  );
  return score;
}

test("resident swap checkpoints keep capacity stable, refresh identities, and release one item", () => {
  const start = startUsageContext({
    report: { totalWindow, freeSpace: null },
    userSetting: null,
  });
  const before = applyUsageContext(
    start,
    usage([
      item("skill", "expanding", 1_000, {
        resident: true,
        residentTokens: 1_000,
      }),
      item("tool", "departing", 500, {
        resident: true,
        residentTokens: 500,
      }),
    ]),
    measured(initialFree),
  );
  assertCapacityAndScore(
    before,
    { capacity: totalWindow, count: 2, tokens: 1_500 },
    "before swap",
  );

  // The skill grows by 500 tokens as the 500-token tool leaves context.
  const swapped = applyUsageContext(
    before,
    usage([
      item("skill", "expanding", 1_500, {
        resident: true,
        residentTokens: 1_000,
      }),
      item("tool", "departing", 500, {
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: 500,
      }),
    ]),
    measured(initialFree),
  );
  assertCapacityAndScore(
    swapped,
    { capacity: totalWindow, count: 1, tokens: 1_500 },
    "after equal-token swap before fresh report",
  );
  assert.deepEqual(
    swapped.context.measurement.residentItems.map(({ id, tokens }) => ({
      id,
      tokens,
    })),
    [
      { id: '["skill","expanding"]', tokens: 1_000 },
      { id: '["tool","local","departing"]', tokens: 500 },
    ],
  );

  // A chat-only report is ignored until an actual context transition arrives.
  const duringChat = applyUsageContext(
    swapped,
    usage([
      item("skill", "expanding", 1_500, {
        resident: true,
        residentTokens: 1_000,
      }),
      item("tool", "departing", 500, {
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: 500,
      }),
    ]),
    measured(initialFree - 700),
  );
  assert.equal(duringChat, swapped);
  assert.equal(duringChat.context.measurement.freeSpace, initialFree);
  assertCapacityAndScore(
    duringChat,
    { capacity: totalWindow, count: 1, tokens: 1_500 },
    "chat-only interval",
  );

  // A zero-sized local observation carries the fresh free-space reading.
  const fresh = applyUsageContext(
    duringChat,
    usage([
      item("skill", "expanding", 1_500, {
        resident: true,
        residentTokens: 1_500,
      }),
      item("tool", "departing", 500, {
        loaded: false,
        inContext: false,
        resident: false,
      }),
      item("skill", "checkpoint", 0, { resident: false }),
    ]),
    measured(initialFree - 700),
  );
  assertCapacityAndScore(
    fresh,
    { capacity: 9_300, count: 2, tokens: 1_500 },
    "fresh report after chat",
  );
  assert.deepEqual(
    fresh.context.measurement.residentItems.map(({ id, tokens }) => ({
      id,
      tokens,
    })),
    [{ id: '["skill","expanding"]', tokens: 1_500 }],
  );
  const [freshCheckpoint] = diagnoseUsageCheckpoints([fresh]).checkpoints;
  assert.deepEqual(
    freshCheckpoint.items.map(({ measuredTokens, released }) => ({
      measuredTokens,
      released,
    })),
    [
      { measuredTokens: 1_500, released: false },
      { measuredTokens: null, released: false },
      { measuredTokens: null, released: false },
    ],
  );

  // Release only the newly measured skill; its measured text still occupies capacity.
  const released = applyUsageContext(
    fresh,
    usage([
      item("skill", "expanding", 1_500, {
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: 1_500,
      }),
      item("tool", "departing", 500, {
        loaded: false,
        inContext: false,
        resident: false,
      }),
      item("skill", "checkpoint", 0, { resident: false }),
    ]),
    measured(initialFree - 700),
  );
  assertCapacityAndScore(
    released,
    { capacity: 9_300, count: 1, tokens: 0 },
    "after releasing one replacement item",
  );
  assert.equal(
    diagnoseUsageCheckpoints([released]).checkpoints[0].items[0].released,
    true,
  );

  // Exercise the available-context helper with the same measured snapshot.
  const directContext = changeContext(
    {
      available: {
        tokens: totalWindow,
        basis: "total-window",
        estimate: false,
      },
      items: [],
    },
    {
      type: "load",
      items: [{ id: '["skill","fallback"]', kind: "skill", tokens: 300 }],
    },
    measured(9_000),
    [{ id: '["skill","fallback"]', kind: "skill", tokens: 300 }],
  );
  assert.equal(
    calculateLoadScore(toLoadScoreInput(directContext)).contextCapacity,
    9_300,
  );

  const fallback = startUsageContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: 9_300,
  });
  const [fallbackCheckpoint] = diagnoseUsageCheckpoints([fallback]).checkpoints;
  assert.equal(fallbackCheckpoint.capacityTokens, 9_300);
  assert.equal(fallbackCheckpoint.capacityBasis, "user-setting");
  assert.equal(fallbackCheckpoint.estimate, true);
  assert.equal(fallbackCheckpoint.score.display, "0");
  assert.equal(getScoreInput(fallback).estimate, true);
});
