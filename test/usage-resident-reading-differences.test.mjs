import test from "node:test";
import assert from "node:assert/strict";
import { replayUsageEstimate } from "../packages/core/src/usage-estimate-replay-cost.ts";

const skill = (tokens, residentTokens, resident = true) => ({
  kind: "skill",
  name: "guide",
  tokens,
  resident,
  loaded: true,
  ...(residentTokens === undefined ? {} : { residentTokens }),
});

const tool = (serverId, tokens, residentTokens) => ({
  kind: "tool",
  serverId,
  name: "run",
  tokens,
  resident: true,
  loaded: true,
  inContext: true,
  definitionInContext: true,
  ...(residentTokens === undefined ? {} : { residentTokens }),
});

test("separates current size from measurement-time resident amounts", () => {
  const result = replayUsageEstimate({
    events: [
      {
        kind: "skill",
        name: "guide",
        event: "loaded",
        text: "abcd",
        resident: true,
      },
      {
        kind: "skill",
        name: "guide",
        event: "instructions-read",
        text: "efgh",
        textMode: "additional",
      },
      {
        kind: "skill",
        name: "guide",
        event: "instructions-read",
        text: "ijkl",
        textMode: "additional",
        resident: true,
      },
      { kind: "skill", name: "guide", event: "unloaded", resident: false },
      {
        kind: "tool",
        serverId: "server-a",
        name: "run",
        event: "loaded",
        text: "abcd",
        resident: true,
      },
      {
        kind: "tool",
        serverId: "server-b",
        name: "run",
        event: "loaded",
        text: "abcd",
        resident: true,
      },
    ],
    measurements: [
      { afterEvent: 2, reported: [skill(2, 1)] },
      { afterEvent: 3, reported: [skill(3, 1)] },
      { afterEvent: 3, reported: [skill(3, 0)] },
      { afterEvent: 4, reported: [skill(3, undefined, false)] },
      {
        afterEvent: 6,
        reported: [tool("server-a", 1, 0), tool("server-b", 1, 1)],
      },
    ],
  });

  const [expanded, remeasured, explicitZero, released, sameNamedTools] =
    result.snapshots;
  assert.equal(expanded.status, "match");
  assert.equal(expanded.residentTokenStatus, "match");
  assert.deepEqual(expanded.residentTokenMismatches, []);

  assert.equal(remeasured.status, "match");
  assert.equal(remeasured.residentTokenStatus, "diverged");
  assert.deepEqual(remeasured.residentTokenMismatches, [
    {
      identity: { kind: "skill", name: "guide" },
      estimatedTokens: 3,
      reportedTokens: 1,
    },
  ]);
  assert.deepEqual(remeasured.tokenMismatches, []);

  assert.equal(explicitZero.residentTokenStatus, "diverged");
  assert.equal(explicitZero.residentTokenMismatches[0].reportedTokens, 0);
  assert.equal(released.residentTokenStatus, "unknown");
  assert.deepEqual(released.residentTokenEvidenceGaps, [
    {
      identity: { kind: "skill", name: "guide" },
      estimatedReported: false,
      reportedReported: false,
    },
  ]);

  assert.equal(sameNamedTools.residentTokenStatus, "diverged");
  assert.deepEqual(sameNamedTools.residentTokenMismatches, [
    {
      identity: { kind: "tool", serverId: "server-a", name: "run" },
      estimatedTokens: 1,
      reportedTokens: 0,
    },
  ]);
  assert.equal(sameNamedTools.tokenMismatches.length, 0);
  assert.equal(JSON.stringify(result).includes("abcd"), false);
  assert.equal(JSON.stringify(result).includes("efgh"), false);
});

test("distinguishes an absent reading from a measured empty set", () => {
  const result = replayUsageEstimate({
    events: [
      {
        kind: "skill",
        name: "guide",
        event: "loaded",
        text: "synthetic",
        resident: true,
      },
    ],
    measurements: [
      { afterEvent: 1, reported: null },
      { afterEvent: 1, reported: [] },
    ],
  });

  assert.equal(result.snapshots[0].status, "unknown");
  assert.equal(result.snapshots[0].residentTokenStatus, "unknown");
  assert.equal(result.snapshots[1].status, "diverged");
  assert.equal(result.snapshots[1].reportedItems, 0);
  assert.equal(result.snapshots[1].residentTokenStatus, "unknown");
});
