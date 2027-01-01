import assert from "node:assert/strict";
import test from "node:test";
import {
  createRetainedSessionScreen,
  retainedSessionScreenView,
  resolveRetainedSessionEvent,
} from "../packages/adapters/pi/src/retained-session-keyboard.ts";

function item(id, overrides = {}) {
  return {
    id,
    kind: "skill",
    name: id,
    tokens: 100,
    loaded: false,
    inContext: true,
    ...overrides,
  };
}

const supported = { supported: true };

test("retained session screen lists only retained items with reasons and supported choice", () => {
  const view = retainedSessionScreenView(
    [
      item("small", { tokens: 20 }),
      item("tool:large", { kind: "tool", name: "lookup", tokens: 800 }),
      item("hidden", {
        kind: "tool",
        definitionInContext: false,
      }),
      item("loaded-again", { loaded: true }),
      item("not-in-context", { inContext: false }),
    ],
    supported,
  );

  assert.equal(view.title, "Still in the conversation");
  assert.deepEqual(
    view.rows.map((row) => row.id),
    ["retained:tool:large", "retained:small"],
  );
  assert.ok(view.rows[0].text.includes("tool: lookup"));
  assert.ok(view.rows[0].detail.includes("800 tokens"));
  assert.ok(view.rows[0].detail.includes("unloaded, still in context"));
  assert.deepEqual(view.actions, [
    {
      id: "new-session",
      label: "Start a new session",
      enabled: true,
      confirm: true,
    },
  ]);
});

test("keyboard navigation follows mixed rows and requests only a supported new session", () => {
  const intents = [];
  const screen = createRetainedSessionScreen(
    [
      item("skill", { tokens: 50 }),
      item("tool", { kind: "tool", tokens: 300 }),
      item("hidden", { kind: "tool", definitionInContext: false }),
    ],
    supported,
    (intent) => intents.push(intent),
  );

  screen.handleInput("\t");
  assert.ok(
    screen.render(100).some((line) => line.includes("> [ ] tool: tool")),
  );
  screen.handleInput("\x1b[B");
  assert.ok(
    screen.render(100).some((line) => line.includes("> [ ] skill: skill")),
  );
  screen.handleInput("\t");
  screen.handleInput("\r");
  assert.deepEqual(intents, []);
  screen.handleInput("\r");
  assert.deepEqual(intents, [{ type: "new-session" }]);
});

test("updates track a highlighted identity when it loads again and support is lost", () => {
  const intents = [];
  const screen = createRetainedSessionScreen(
    [item("a", { tokens: 300 }), item("b", { tokens: 200 }), item("c")],
    supported,
    (intent) => intents.push(intent),
  );
  screen.handleInput("\t");
  screen.handleInput("\x1b[B");
  screen.refresh(
    [
      item("a", { tokens: 300 }),
      item("b", { tokens: 200, loaded: true }),
      item("c"),
    ],
    { supported: false, reason: "This agent cannot start a new session." },
  );
  const rendered = screen.render(100).join("\n");
  assert.ok(!rendered.includes("skill: b"));
  assert.ok(rendered.includes("This agent cannot start a new session."));
  assert.ok(!rendered.split("\n").includes("  Start a new session"));
  assert.ok(!rendered.includes("> [ ] skill: c"));
  screen.handleInput("\t");
  screen.handleInput("\r");
  assert.deepEqual(intents, []);

  screen.refresh([], supported);
  screen.handleInput("\r");
  assert.deepEqual(intents, []);

  screen.refresh([item("c")], supported);
  screen.handleInput("\r");
  screen.handleInput("\r");
  assert.deepEqual(intents, [{ type: "new-session" }]);
});

test("closing returns without a session request and unsupported events are refused", () => {
  const intents = [];
  const items = [item("kept")];
  const screen = createRetainedSessionScreen(
    items,
    { supported: false, reason: "Use the agent to start a new session." },
    (intent) => intents.push(intent),
  );
  screen.handleInput("\x1b");
  assert.deepEqual(intents, [{ type: "close" }]);
  assert.equal(
    resolveRetainedSessionEvent(
      { type: "action", actionId: "new-session", rowId: null },
      items,
      { supported: false, reason: "No support." },
    ),
    null,
  );
  assert.equal(
    resolveRetainedSessionEvent({ type: "close" }, items, supported).type,
    "close",
  );
});
