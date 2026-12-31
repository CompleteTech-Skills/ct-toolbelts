import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
} from "../packages/core/src/usage-context-bridge.ts";

const TOTAL_WINDOW = 100_000;
const startMeasurement = {
  report: { totalWindow: TOTAL_WINDOW, freeSpace: null },
  userSetting: null,
};

const fragmentEvents = [
  {
    kind: "skill",
    name: "guide",
    event: "loaded",
    text: "a",
    textMode: "additional",
    part: "overview",
  },
  {
    kind: "tool",
    serverId: "retained-server",
    name: "lookup",
    event: "loaded",
    text: "r".repeat(20),
  },
  {
    kind: "skill",
    name: "guide",
    event: "instructions-read",
    part: "workflow",
    text: "b",
    textMode: "additional",
  },
  {
    kind: "tool",
    serverId: "later-server",
    name: "search",
    event: "definition-shown",
    text: "s".repeat(12),
  },
  {
    kind: "skill",
    name: "guide",
    event: "instructions-read",
    part: "examples",
    text: "cdefg",
    textMode: "additional",
  },
];

function measuredAtCut(cut) {
  const events = fragmentEvents.slice(0, cut).map((event) => ({ ...event }));
  const guide = events.find((event) => event.kind === "skill");
  const retainedTool = events.find(
    (event) => event.kind === "tool" && event.serverId === "retained-server",
  );
  guide.resident = true;
  retainedTool.resident = true;
  const laterTool = events.find(
    (event) => event.kind === "tool" && event.serverId === "later-server",
  );
  if (laterTool) laterTool.resident = true;

  const usageAtCut = applyUsageContext(
    startUsageContext(startMeasurement),
    { events },
    {
      phase: "mid-session",
      report: {
        totalWindow: TOTAL_WINDOW,
        freeSpace:
          TOTAL_WINDOW -
          usageOccupancy(events, "guide") -
          usageOccupancy(events, "lookup", "retained-server") -
          usageOccupancy(events, "search", "later-server"),
      },
      userSetting: null,
    },
  );

  return { events, state: usageAtCut };
}

function usageOccupancy(events, name, serverId) {
  const matching = events.filter(
    (event) =>
      event.name === name &&
      (serverId === undefined || event.serverId === serverId),
  );
  const codePoints = matching.reduce(
    (sum, event) => sum + [...(event.text ?? "")].length,
    0,
  );
  return Math.ceil(codePoints / 4);
}

function finishReplay(cut) {
  const { events, state: measured } = measuredAtCut(cut);
  const remaining = fragmentEvents.slice(cut).map((event) => ({ ...event }));
  const allEvents = [...events, ...remaining];
  const released = allEvents.map((event) => ({ ...event }));
  released.push({
    kind: "tool",
    serverId: "retained-server",
    name: "lookup",
    event: "unloaded",
    text: "",
    textMode: "current",
    resident: false,
  });
  const afterRelease = applyUsageContext(
    measured,
    { events: released },
    {
      phase: "mid-session",
      report: {
        totalWindow: TOTAL_WINDOW,
        freeSpace:
          TOTAL_WINDOW -
          usageOccupancy(events, "guide") -
          usageOccupancy(events, "lookup", "retained-server") -
          usageOccupancy(events, "search", "later-server"),
      },
      userSetting: null,
    },
  );

  const beforeChat = calculateLoadScore(getScoreInput(afterRelease).input);
  const chatOnly = applyUsageContext(afterRelease, {
    events: released,
  });
  const duringChat = calculateLoadScore(getScoreInput(chatOnly).input);
  assert.equal(duringChat.contextCapacity, beforeChat.contextCapacity);
  assert.equal(duringChat.tokensUsed, beforeChat.tokensUsed);
  assert.equal(duringChat.display, beforeChat.display);

  const final = applyUsageContext(chatOnly, { events: released });
  const score = calculateLoadScore(getScoreInput(final).input);
  return { measured, final, score };
}

test("split delivery measurements converge across fragment cuts, release, and chat-only time", () => {
  // Cuts 2 and 4 fall before and after the second tiny additive guide part.
  // The two parts occupy one token together, versus two when rounded apart.
  assert.equal(Math.ceil("a".length / 4) + Math.ceil("b".length / 4), 2);
  assert.equal(Math.ceil(("a" + "b").length / 4), 1);
  const runs = [2, 4].map(finishReplay);
  for (const { measured } of runs) {
    assert.equal(measured.usageBasis, "estimated");
    assert.equal(measured.usageEstimate, true);
    assert.equal(measured.contextEstimate, false);
    assert.equal(measured.estimate, true);
  }

  assert.equal(runs[0].measured.context.measurement.freeSpace, 99_994);
  assert.equal(runs[1].measured.context.measurement.freeSpace, 99_991);
  assert.equal(runs[0].measured.context.available.tokens, TOTAL_WINDOW);
  assert.equal(runs[1].measured.context.available.tokens, TOTAL_WINDOW);
  assert.equal(runs[0].final.context.available.tokens, TOTAL_WINDOW);
  assert.equal(runs[1].final.context.available.tokens, TOTAL_WINDOW);
  assert.equal(
    runs[0].final.context.available.tokens,
    runs[1].final.context.available.tokens,
  );
  assert.equal(runs[0].score.contextCapacity, runs[1].score.contextCapacity);
  assert.equal(runs[0].score.display, runs[1].score.display);
  assert.equal(runs[0].score.display, "1");
  assert.equal(runs[0].score.tokensUsed, 5);
  assert.equal(runs[0].score.itemCount, 2);
  assert.deepEqual(runs[0].score, runs[1].score);
});

test("usage and capacity estimate labels are independent", () => {
  const settingCapacity = startUsageContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: 64_000,
  });
  const reportedUsage = applyUsageContext(settingCapacity, {
    basis: "reported",
    items: [
      {
        kind: "tool",
        serverId: "reported-server",
        name: "tool",
        tokens: 40,
        loaded: true,
        resident: false,
      },
    ],
  });
  assert.equal(reportedUsage.usageEstimate, false);
  assert.equal(reportedUsage.contextEstimate, true);
  assert.equal(reportedUsage.estimate, true);

  const measuredCapacity = applyUsageContext(
    startUsageContext(startMeasurement),
    {
      events: [
        { kind: "skill", name: "estimated", event: "loaded", text: "abc" },
      ],
    },
  );
  assert.equal(measuredCapacity.usageEstimate, true);
  assert.equal(measuredCapacity.contextEstimate, false);
  assert.equal(measuredCapacity.estimate, true);
});
