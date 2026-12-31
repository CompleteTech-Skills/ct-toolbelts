import test from "node:test";
import assert from "node:assert/strict";
import { replayUsageEstimate } from "../packages/core/src/usage-estimate-replay-cost.ts";

const skill = (tokens) => ({
  kind: "skill",
  name: "guide",
  tokens,
  loaded: true,
  resident: false,
});

const tool = (serverId, tokens, loaded = true) => ({
  kind: "tool",
  serverId,
  name: "run",
  tokens,
  loaded,
  resident: false,
  inContext: true,
  definitionInContext: true,
});

test("replays summary expansion and identifies the first per-identity divergence", () => {
  const result = replayUsageEstimate({
    events: [
      { kind: "skill", name: "guide", event: "loaded", text: "brief" },
      {
        kind: "skill",
        name: "guide",
        event: "instructions-read",
        text: "expanded",
        textMode: "additional",
      },
      {
        kind: "tool",
        serverId: "server-a",
        name: "run",
        event: "loaded",
        text: "abcd",
      },
      {
        kind: "tool",
        serverId: "server-b",
        name: "run",
        event: "loaded",
        text: "abcdefgh",
      },
      { kind: "tool", serverId: "server-b", name: "run", event: "unloaded" },
    ],
    measurements: [
      { afterEvent: 1, reported: [skill(2)] },
      { afterEvent: 2, reported: [skill(5)] },
      {
        afterEvent: 4,
        reported: [
          skill(4),
          tool("server-a", 1),
          tool("server-b", 2),
          tool("other", 9),
        ],
      },
      {
        afterEvent: 5,
        reported: [skill(4), tool("server-a", 1), tool("server-b", 2)],
      },
    ],
  });

  assert.equal(result.snapshots[0].status, "match");
  assert.equal(result.snapshots[1].status, "diverged");
  assert.equal(result.firstDivergence.afterEvent, 2);
  assert.deepEqual(result.firstDivergence.tokenMismatches, [
    {
      identity: { kind: "skill", name: "guide" },
      estimatedTokens: 4,
      reportedTokens: 5,
    },
  ]);

  const later = result.snapshots[2];
  assert.deepEqual(later.estimatedOnly, []);
  assert.deepEqual(later.reportedOnly, [
    { kind: "tool", serverId: "other", name: "run" },
  ]);
  assert.deepEqual(later.tokenMismatches, []);
  assert.deepEqual(result.snapshots[3].reportedOnly, []);
  assert.equal(result.snapshots[3].status, "match");
  assert.equal(JSON.stringify(result).includes("expanded"), false);
});

test("preserves unknown observations and treats an empty report as measured", () => {
  const result = replayUsageEstimate({
    events: [{ kind: "skill", name: "guide", event: "loaded", text: "abcde" }],
    measurements: [
      { afterEvent: 1, reported: null },
      { afterEvent: 1, reported: [] },
    ],
  });

  assert.equal(result.snapshots[0].status, "unknown");
  assert.equal(result.snapshots[0].reportedItems, null);
  assert.equal(result.snapshots[1].status, "diverged");
  assert.deepEqual(result.snapshots[1].estimatedOnly, [
    { kind: "skill", name: "guide" },
  ]);
  assert.deepEqual(result.snapshots[1].reportedOnly, []);
  assert.equal(result.firstDivergence.afterEvent, 1);
});
