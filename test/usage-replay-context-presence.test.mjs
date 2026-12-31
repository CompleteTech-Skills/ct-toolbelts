import test from "node:test";
import assert from "node:assert/strict";
import { replayUsageEstimate } from "../packages/core/src/usage-estimate-replay-cost.ts";

const skill = (name, tokens, values = {}) => ({
  kind: "skill",
  name,
  tokens,
  loaded: true,
  resident: false,
  ...values,
});

const tool = (serverId, name, tokens, values = {}) => ({
  kind: "tool",
  serverId,
  name,
  tokens,
  loaded: true,
  resident: false,
  ...values,
});

test("separates equal-token skill use presence after unload", () => {
  const result = replayUsageEstimate({
    events: [
      {
        kind: "skill",
        name: "used",
        event: "loaded",
        text: "abcd",
        resident: true,
      },
      { kind: "skill", name: "used", event: "instructions-read" },
      { kind: "skill", name: "used", event: "unloaded" },
      {
        kind: "skill",
        name: "unused",
        event: "loaded",
        text: "abcd",
        resident: false,
      },
      { kind: "skill", name: "unused", event: "unloaded" },
    ],
    measurements: [
      {
        afterEvent: 5,
        reported: [
          skill("used", 1, { loaded: false, resident: false, inContext: true }),
          skill("unused", 1, {
            loaded: false,
            resident: false,
            inContext: true,
          }),
        ],
      },
    ],
  });

  const snapshot = result.snapshots[0];
  assert.equal(snapshot.status, "match");
  assert.equal(snapshot.presenceStatus, "diverged");
  assert.deepEqual(snapshot.presenceMismatches, [
    {
      identity: { kind: "skill", name: "used" },
      field: "resident",
      estimated: true,
      reported: false,
    },
  ]);
  assert.equal(snapshot.estimatedItems, snapshot.reportedItems);
});

test("compares tool definition presence before and after lookup", () => {
  const result = replayUsageEstimate({
    events: [
      {
        kind: "tool",
        serverId: "server-a",
        name: "lookup",
        event: "loaded",
        codeMode: true,
      },
      {
        kind: "tool",
        serverId: "server-a",
        name: "lookup",
        event: "definition-shown",
        text: "abcd",
      },
    ],
    measurements: [
      {
        afterEvent: 1,
        reported: [
          tool("server-a", "lookup", 0, { definitionInContext: false }),
        ],
      },
      {
        afterEvent: 2,
        reported: [
          tool("server-a", "lookup", 1, { definitionInContext: true }),
        ],
      },
    ],
  });

  assert.equal(result.snapshots[0].presenceStatus, "match");
  assert.deepEqual(result.snapshots[0].presenceMismatches, []);
  assert.equal(result.snapshots[1].presenceStatus, "match");
  assert.deepEqual(result.snapshots[1].presenceMismatches, []);
});

test("keeps same-named tools on different servers distinct", () => {
  const result = replayUsageEstimate({
    events: [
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
        text: "abcd",
      },
      { kind: "tool", serverId: "server-a", name: "run", event: "unloaded" },
    ],
    measurements: [
      {
        afterEvent: 3,
        reported: [
          tool("server-a", "run", 1, {
            loaded: false,
            inContext: true,
            definitionInContext: true,
          }),
          tool("server-b", "run", 1, {
            loaded: true,
            inContext: true,
            definitionInContext: true,
          }),
        ],
      },
    ],
  });

  assert.equal(result.snapshots[0].presenceStatus, "match");
  assert.deepEqual(result.snapshots[0].presenceMismatches, []);
});

test("treats missing, null, and empty reports distinctly and ignores omitted optional facts", () => {
  const result = replayUsageEstimate({
    events: [
      { kind: "tool", serverId: "server-a", name: "run", event: "loaded" },
    ],
    measurements: [
      { afterEvent: 1 },
      { afterEvent: 1, reported: null },
      { afterEvent: 1, reported: [] },
      { afterEvent: 1, reported: [tool("server-a", "run", 0)] },
    ],
  });

  assert.equal(result.snapshots[0].presenceStatus, "unknown");
  assert.equal(result.snapshots[1].presenceStatus, "unknown");
  assert.equal(result.snapshots[2].presenceStatus, "match");
  assert.equal(result.snapshots[2].status, "diverged");
  assert.equal(result.snapshots[3].presenceStatus, "match");
  assert.deepEqual(result.snapshots[3].presenceMismatches, []);
});

test("later corrected observations update presence comparison without changing token comparison", () => {
  const result = replayUsageEstimate({
    events: [{ kind: "skill", name: "guide", event: "loaded", text: "abcd" }],
    measurements: [
      {
        afterEvent: 1,
        reported: [skill("guide", 1, { loaded: true, inContext: false })],
      },
      {
        afterEvent: 1,
        reported: [skill("guide", 1, { loaded: true, inContext: true })],
      },
    ],
  });

  assert.equal(result.snapshots[0].status, "match");
  assert.equal(result.snapshots[0].presenceStatus, "diverged");
  assert.deepEqual(result.snapshots[0].presenceMismatches, [
    {
      identity: { kind: "skill", name: "guide" },
      field: "inContext",
      estimated: true,
      reported: false,
    },
  ]);
  assert.equal(result.snapshots[1].status, "match");
  assert.equal(result.snapshots[1].presenceStatus, "match");
  assert.deepEqual(result.snapshots[1].presenceMismatches, []);
});
