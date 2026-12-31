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

const tool = (serverId, tokens) => ({
  kind: "tool",
  serverId,
  name: "run",
  tokens,
  loaded: true,
  resident: false,
  inContext: true,
  definitionInContext: true,
});

test("identity swaps diverge while totals agree, then recover", () => {
  const skillSummary = "abcd";
  const skillExpansion = "efgh";
  const skillLaterExpansion = "ijkl";
  const serverADefinition = "abcdefgh";
  const serverBDefinition = "abcdefghijkl";
  const characterCounts = {
    skill: [...skillSummary, ...skillExpansion, ...skillLaterExpansion].length,
    serverA: [...serverADefinition].length,
    serverB: [...serverBDefinition].length,
  };
  assert.deepEqual(characterCounts, { skill: 12, serverA: 8, serverB: 12 });
  assert.deepEqual(
    Object.fromEntries(
      Object.entries(characterCounts).map(([identity, count]) => [
        identity,
        Math.ceil(count / 4),
      ]),
    ),
    { skill: 3, serverA: 2, serverB: 3 },
  );

  const result = replayUsageEstimate({
    events: [
      {
        kind: "skill",
        name: "guide",
        event: "loaded",
        text: skillSummary,
      },
      {
        kind: "skill",
        name: "guide",
        event: "instructions-read",
        text: skillExpansion,
        textMode: "additional",
      },
      {
        kind: "tool",
        serverId: "server-a",
        name: "run",
        event: "definition-shown",
        text: serverADefinition,
      },
      {
        kind: "tool",
        serverId: "server-b",
        name: "run",
        event: "definition-shown",
        text: serverBDefinition,
      },
      {
        kind: "skill",
        name: "guide",
        event: "instructions-read",
        text: skillLaterExpansion,
        textMode: "additional",
      },
      {
        kind: "tool",
        serverId: "server-a",
        name: "run",
        event: "called",
      },
      {
        kind: "tool",
        serverId: "server-b",
        name: "run",
        event: "called",
      },
    ],
    measurements: [
      { afterEvent: 2, reported: [skill(2)] },
      {
        afterEvent: 4,
        reported: [skill(2), tool("server-a", 3), tool("server-b", 2)],
      },
      {
        afterEvent: 5,
        reported: [skill(3), tool("server-a", 5)],
      },
      { afterEvent: 6, reported: null },
      {
        afterEvent: 7,
        reported: [skill(3), tool("server-a", 2), tool("server-b", 3)],
      },
      { afterEvent: 7, reported: [] },
    ],
  });

  const [initialMatch, swapped, omitted, unknown, recovered, empty] =
    result.snapshots;
  assert.equal(initialMatch.status, "match");
  assert.equal(swapped.status, "diverged");
  assert.equal(result.firstDivergence.afterEvent, 4);
  assert.deepEqual(swapped.tokenMismatches, [
    {
      identity: { kind: "tool", serverId: "server-a", name: "run" },
      estimatedTokens: 2,
      reportedTokens: 3,
    },
    {
      identity: { kind: "tool", serverId: "server-b", name: "run" },
      estimatedTokens: 3,
      reportedTokens: 2,
    },
  ]);
  assert.deepEqual(swapped.estimatedOnly, []);
  assert.deepEqual(swapped.reportedOnly, []);
  assert.equal(2 + 2 + 3, 2 + 3 + 2);

  assert.equal(omitted.status, "diverged");
  assert.deepEqual(omitted.estimatedOnly, [
    { kind: "tool", serverId: "server-b", name: "run" },
  ]);
  assert.deepEqual(omitted.reportedOnly, []);
  assert.deepEqual(omitted.tokenMismatches, [
    {
      identity: { kind: "tool", serverId: "server-a", name: "run" },
      estimatedTokens: 2,
      reportedTokens: 5,
    },
  ]);
  assert.equal(3 + 2 + 3, 3 + 5);

  assert.equal(unknown.status, "unknown");
  assert.equal(unknown.reportedItems, null);
  assert.equal(recovered.status, "match");
  assert.deepEqual(recovered.tokenMismatches, []);
  assert.deepEqual(recovered.estimatedOnly, []);
  assert.deepEqual(recovered.reportedOnly, []);
  assert.equal(3 + 2 + 3, 3 + 2 + 3);

  assert.equal(empty.status, "diverged");
  assert.equal(empty.reportedItems, 0);
  assert.deepEqual(empty.estimatedOnly, [
    { kind: "skill", name: "guide" },
    { kind: "tool", serverId: "server-a", name: "run" },
    { kind: "tool", serverId: "server-b", name: "run" },
  ]);
  assert.deepEqual(empty.reportedOnly, []);
});
