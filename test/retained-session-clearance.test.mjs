import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { reconcileRetainedSessionClearance } from "../packages/picker/src/retained-session-clearance.ts";

const item = (id, name = id, overrides = {}) => ({
  id,
  kind: "skill",
  name,
  tokens: 120,
  loaded: false,
  inContext: true,
  ...overrides,
});
const supported = { supported: true };
const retained = [item("skill:old", "helper")];
const base = {
  previousSessionId: "session-1",
  previousItems: retained,
  newSession: supported,
};

test("declined request leaves prior retained items and offer intact", () => {
  const result = reconcileRetainedSessionClearance({
    ...base,
    request: "declined",
    observation: { sessionId: "session-2", items: [] },
  });
  assert.equal(result.state, "declined");
  assert.deepEqual(
    result.remaining.map((entry) => entry.id),
    ["skill:old"],
  );
  assert.deepEqual(result.absent, []);
  assert.match(renderNodes(result.body), /Start a new session/);
});

test("unavailable and stale observations do not claim clearance", () => {
  for (const observation of [null, { sessionId: "session-1", items: [] }]) {
    const result = reconcileRetainedSessionClearance({
      ...base,
      request: "requested",
      observation,
    });
    assert.equal(result.state, observation === null ? "unavailable" : "stale");
    assert.deepEqual(
      result.remaining.map((entry) => entry.id),
      ["skill:old"],
    );
    assert.deepEqual(result.absent, []);
    assert.match(renderNodes(result.body), /Start a new session/);
  }
});

test("fresh observation reports partial clearance, active-again items and current retained text", () => {
  const result = reconcileRetainedSessionClearance({
    ...base,
    previousItems: [
      item("skill:gone", "gone"),
      item("skill:active", "active", { tokens: 120 }),
    ],
    request: "requested",
    observation: {
      sessionId: "session-2",
      items: [
        item("skill:active", "active", { loaded: true, tokens: 180 }),
        item("skill:still", "still"),
      ],
    },
  });
  assert.equal(result.state, "reconciled");
  assert.deepEqual(
    result.active.map((entry) => entry.id),
    ["skill:active"],
  );
  assert.equal(result.active[0].tokens, 120);
  assert.equal(result.activeObserved[0].tokens, 180);
  assert.deepEqual(
    result.remaining.map((entry) => entry.id),
    ["skill:still"],
  );
  assert.deepEqual(
    result.absent.map((entry) => entry.id),
    ["skill:gone"],
  );
  assert.match(renderNodes(result.body), /Active again: skill active/);
  assert.match(renderNodes(result.body), /Confirmed absent: skill gone/);
  assert.match(renderNodes(result.body), /Still in the conversation/);
  assert.match(renderNodes(result.body), /Start a new session/);
});

test("an observed empty fresh session confirms absence and removes the offer", () => {
  const result = reconcileRetainedSessionClearance({
    ...base,
    request: "requested",
    observation: { sessionId: "session-2", items: [] },
  });
  assert.deepEqual(
    result.absent.map((entry) => entry.id),
    ["skill:old"],
  );
  assert.deepEqual(result.remaining, []);
  assert.doesNotMatch(renderNodes(result.body), /Start a new session/);
});

test("active-again text keeps the new-session offer available", () => {
  const result = reconcileRetainedSessionClearance({
    ...base,
    request: "requested",
    observation: {
      sessionId: "session-2",
      items: [item("skill:old", "helper", { loaded: true })],
    },
  });
  assert.deepEqual(result.remaining, []);
  assert.deepEqual(
    result.active.map((entry) => entry.id),
    ["skill:old"],
  );
  assert.match(renderNodes(result.body), /Items still in the conversation/);
  assert.match(renderNodes(result.body), /Start a new session/);
});

test("loaded items outside context are absent instead of active again", () => {
  const previousItems = [
    item("skill:out", "out"),
    item("tool:undefined", "undefined", { kind: "tool" }),
  ];
  const result = reconcileRetainedSessionClearance({
    ...base,
    previousItems,
    request: "requested",
    observation: {
      sessionId: "session-2",
      items: [
        item("skill:out", "out", { loaded: true, inContext: false }),
        item("tool:undefined", "undefined", {
          kind: "tool",
          loaded: true,
          definitionInContext: false,
        }),
      ],
    },
  });
  assert.deepEqual(result.active, []);
  assert.deepEqual(
    result.absent.map((entry) => entry.id),
    ["skill:out", "tool:undefined"],
  );
  assert.doesNotMatch(
    renderNodes(result.body),
    /Items still in the conversation/,
  );
  assert.doesNotMatch(renderNodes(result.body), /Start a new session/);
});

test("same-name items with different identities do not count as the old item", () => {
  const result = reconcileRetainedSessionClearance({
    ...base,
    request: "requested",
    observation: {
      sessionId: "session-2",
      items: [item("skill:new", "helper")],
    },
  });
  assert.deepEqual(
    result.absent.map((entry) => entry.id),
    ["skill:old"],
  );
  assert.deepEqual(
    result.remaining.map((entry) => entry.id),
    ["skill:new"],
  );
  assert.match(renderNodes(result.body), /Still in the conversation/);
  assert.match(renderNodes(result.body), /Start a new session/);
});
