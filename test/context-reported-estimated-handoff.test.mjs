import assert from "node:assert/strict";
import test from "node:test";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
} from "../packages/core/src/usage-context-bridge.ts";

const skill = { kind: "skill", name: "guide" };
const tool = { kind: "tool", serverId: "docs", name: "lookup" };

function reading(freeSpace) {
  return {
    phase: "mid-session",
    report: { totalWindow: 2_000, freeSpace },
    userSetting: null,
  };
}

// One item of each kind. Separate the sizes at measurement from the text
// counted now, especially on the step that removes the tool.
function sizes(items) {
  return Object.fromEntries(items.map(({ kind, tokens }) => [kind, tokens]));
}

function check(state, expected) {
  const { input, ...labels } = getScoreInput(state);
  const { usageBasis, freeSpace, residents, current, capacity } = expected;
  const usageEstimate = usageBasis === "estimated";
  const contextEstimate = freeSpace === null;
  const contextBasis = contextEstimate ? "total-window" : "free-space";
  assert.deepEqual(labels, {
    usageBasis,
    contextBasis,
    usageEstimate,
    contextEstimate,
    estimate: usageEstimate || contextEstimate,
  });
  for (const item of state.items) assert.equal(item.estimated, usageEstimate);
  assert.deepEqual(state.context.available, {
    basis: contextBasis,
    estimate: contextEstimate,
    tokens: capacity,
  });
  assert.deepEqual(sizes(state.context.items), current);
  if (freeSpace === null) {
    assert.equal(state.context.measurement, undefined);
    assert.equal(input.totalContext, 2_000);
    assert.equal(input.freeContext, undefined);
  } else {
    assert.equal(input.freeContext, freeSpace);
    assert.equal(state.context.measurement.freeSpace, freeSpace);
    assert.deepEqual(sizes(state.context.measurement.residentItems), residents);
  }
  assert.deepEqual(
    Object.fromEntries(
      input.items
        .filter((item) => item.resident)
        .map((item) => [item.kind, item.residentTokens]),
    ),
    residents,
  );

  const { itemCount, tokensUsed, contextCapacity, rawScore, display, level } =
    calculateLoadScore(input);
  assert.equal(contextCapacity, capacity);
  assert.equal(itemCount, Object.keys(current).length);
  assert.equal(tokensUsed, expected.used);
  assert.equal(rawScore, expected.raw);
  assert.equal(display, expected.display);
  assert.equal(level, expected.level);
}

test("a known window survives a gap in item reports through expansion, unload and removal", () => {
  const start = startUsageContext({
    report: { totalWindow: 2_000, freeSpace: null },
    userSetting: null,
  });
  const events = [
    { ...skill, event: "loaded", text: "s".repeat(77) },
    { ...tool, event: "loaded", text: "t".repeat(117) },
  ];
  const initial = contextUsage({
    events,
    reported: [
      { ...skill, loaded: true, resident: true, tokens: 16 },
      { ...tool, loaded: true, resident: true, tokens: 24 },
    ],
  });
  const measured = applyUsageContext(start, initial, reading(960));
  // Score = item count / 2 + 250 × used / capacity.
  check(measured, {
    usageBasis: "reported",
    freeSpace: 960,
    residents: { skill: 16, tool: 24 },
    current: { skill: 16, tool: 24 },
    capacity: 1_000,
    used: 40,
    raw: 11,
    display: "11",
    level: "good",
  });

  // Round 77/4 and 117/4 up separately. Only the total window is known.
  const estimated = applyUsageContext(
    measured,
    contextUsage({ events }),
    reading(null),
  );
  check(estimated, {
    usageBasis: "estimated",
    freeSpace: null,
    residents: {},
    current: { skill: 20, tool: 30 },
    capacity: 2_000,
    used: 50,
    raw: 7.25,
    display: "7.3",
    level: "good",
  });

  // The reading includes the 20-token summary, before 280 more characters.
  events.push({ ...skill, event: "instructions-read", text: "i".repeat(280) });
  const expanded = applyUsageContext(
    estimated,
    contextUsage({ events }),
    reading(750),
  );
  check(expanded, {
    usageBasis: "estimated",
    freeSpace: 750,
    residents: { skill: 20, tool: 30 },
    current: { skill: 90, tool: 30 },
    capacity: 800,
    used: 120,
    raw: 38.5,
    display: "38.5",
    level: "warning",
  });

  events.push({ ...tool, event: "unloaded" });
  const unloaded = applyUsageContext(
    expanded,
    contextUsage({ events }),
    reading(630),
  );
  const retained = unloaded.items.find((item) => item.kind === "tool");
  assert.equal(retained.loaded, false);
  assert.equal(retained.inContext, true);
  const duringGap = {
    usageBasis: "estimated",
    freeSpace: 630,
    residents: { skill: 90, tool: 30 },
    current: { skill: 90, tool: 30 },
    capacity: 750,
    used: 120,
    raw: 41,
    display: "41",
    level: "warning",
  };
  check(unloaded, duringGap);

  // Chat alone supplies neither new item events nor a new reading.
  const afterChat = applyUsageContext(unloaded, contextUsage({ events }));
  check(afterChat, duringGap);

  const correctedSkill = { ...skill, loaded: true, resident: true, tokens: 80 };
  const correctedTool = {
    ...tool,
    loaded: false,
    inContext: true,
    resident: true,
    tokens: 50,
  };
  const resumed = contextUsage({
    events,
    reported: [correctedSkill, correctedTool],
  });
  const beforeRetry = structuredClone(afterChat);
  assert.throws(
    () => applyUsageContext(afterChat, resumed),
    /fresh measurement/,
  );
  assert.deepEqual(afterChat, beforeRetry);

  // Free space was measured against 90 + 30, before both corrections.
  const corrected = applyUsageContext(afterChat, resumed, reading(530));
  check(corrected, {
    usageBasis: "reported",
    freeSpace: 530,
    residents: { skill: 90, tool: 30 },
    current: { skill: 80, tool: 50 },
    capacity: 650,
    used: 130,
    raw: 51,
    display: "51",
    level: "slow-down",
  });

  // Confirmed removal drops the tool from usage immediately. Its corrected
  // size still contributes to capacity for this reading only.
  const clearedTool = {
    ...correctedTool,
    inContext: false,
    resident: false,
    tokens: 0,
  };
  const removed = applyUsageContext(
    corrected,
    contextUsage({ events, reported: [correctedSkill, clearedTool] }),
    reading(370),
  );
  check(removed, {
    usageBasis: "reported",
    freeSpace: 370,
    residents: { skill: 80, tool: 50 },
    current: { skill: 80 },
    capacity: 500,
    used: 80,
    raw: 40.5,
    display: "40.5",
    level: "warning",
  });

  const next = applyUsageContext(
    removed,
    contextUsage({
      events,
      reported: [{ ...correctedSkill, tokens: 85 }, clearedTool],
    }),
    reading(420),
  );
  check(next, {
    usageBasis: "reported",
    freeSpace: 420,
    residents: { skill: 80 },
    current: { skill: 85 },
    capacity: 500,
    used: 85,
    raw: 43,
    display: "43",
    level: "warning",
  });
});
