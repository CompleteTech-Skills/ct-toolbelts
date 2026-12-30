import assert from "node:assert/strict";
import test from "node:test";
import { resolve } from "node:path";
import { createPinManagementKeyboardScreen } from "../packages/adapters/pi/src/pin-management-keyboard.ts";

const project = resolve("/workspace/parent/project");
const nestedProject = resolve(project, "nested");

function press(screen, ...keys) {
  for (const key of keys) screen.handleInput(key);
}

function save(screen) {
  press(screen, "\x1b[Z", "\x1b[Z", "\r");
}

test("project targeting and current agent are the only implicit pin selection", async () => {
  const intents = [];
  const screen = await createPinManagementKeyboardScreen(
    { belt: "shared", madeIn: "pi", project },
    [],
    (intent) => intents.push(intent),
  );

  press(screen, "\t");
  save(screen);
  assert.deepEqual(intents, [
    { type: "pin", belt: "shared", agent: "pi", project },
  ]);

  intents.length = 0;
  // Select the other agent explicitly, then choose every session.
  press(screen, "\t", "\t", "\x1b[B", " ");
  press(screen, "\x1b[B", " ");
  save(screen);
  assert.deepEqual(intents, [
    { type: "pin", belt: "shared", agent: "claude-code", project: null },
    { type: "pin", belt: "shared", agent: "pi", project: null },
  ]);
});

test("same-name pins remain distinct by agent and nested project; preview precedes confirmed intent", async () => {
  const pins = [
    { belt: "shared", agent: "pi", project },
    { belt: "shared", agent: "pi", project: nestedProject },
    { belt: "shared", agent: "pi", project: null },
    { belt: "shared", agent: "codex", project },
  ];
  const intents = [];
  const screen = await createPinManagementKeyboardScreen(
    { belt: "shared", madeIn: "pi", project: nestedProject },
    pins,
    (intent) => intents.push(intent),
  );

  const lines = screen.render(120);
  assert.ok(
    lines.some((line) => line.includes("still applies through every session")),
  );
  assert.ok(lines.some((line) => line.includes("codex")));

  // Focus the nested project's exact Pi record, then enter the remove action.
  press(
    screen,
    "\t",
    "\x1b[B",
    "\x1b[B",
    "\x1b[B",
    "\x1b[B",
    "\x1b[B",
    "\x1b[B",
    "\x1b[B",
    " ",
  );
  press(screen, "\x1b[Z", "\x1b[Z", "\x1b[B", "\r");
  assert.deepEqual(intents, []);
  press(screen, "\r");
  assert.deepEqual(intents, [
    {
      type: "unpin",
      pin: { belt: "shared", agent: "pi", project: nestedProject },
    },
  ]);
});

test("scope changes followed by cancellation emit no pin or removal intent", async () => {
  const intents = [];
  const screen = await createPinManagementKeyboardScreen(
    { belt: "cancel-me", madeIn: "pi", project },
    [{ belt: "cancel-me", agent: "pi", project }],
    (intent) => intents.push(intent),
  );

  press(screen, "\t", " ", "\x1b[B", " ");
  press(screen, "\x1b", "\x1b");
  assert.deepEqual(intents, []);
});

test("without a project, project targeting is absent and every-session remains available", async () => {
  const intents = [];
  const screen = await createPinManagementKeyboardScreen(
    { belt: "global", madeIn: "pi", project: null },
    [],
    (intent) => intents.push(intent),
  );
  const lines = screen.render(120);
  assert.ok(
    lines.some((line) => line.includes("Project targeting unavailable")),
  );
  assert.ok(!lines.some((line) => line.includes("This project (")));
  press(screen, "\x1b[Z", "\r");
  assert.deepEqual(intents, [
    { type: "pin", belt: "global", agent: "pi", project: null },
  ]);
});

test("the originating agent stays selected when its row is toggled", async () => {
  const intents = [];
  const screen = await createPinManagementKeyboardScreen(
    { belt: "origin", madeIn: "pi", project: null },
    [],
    (intent) => intents.push(intent),
  );

  const lines = screen.render(120);
  assert.ok(
    lines.some((line) => line.includes("current agent, always included")),
  );
  press(screen, "\t", "\x1b[B", "\x1b[B", "\x1b[B", "\x1b[B", " ");
  press(screen, "\x1b[Z", "\x1b[Z", "\r");

  assert.deepEqual(intents, [
    { type: "pin", belt: "origin", agent: "pi", project: null },
  ]);
});

test("Escape closes once and ignores later input", async () => {
  const intents = [];
  let closeCount = 0;
  const screen = await createPinManagementKeyboardScreen(
    { belt: "closed", madeIn: "pi", project: null },
    [],
    (intent) => intents.push(intent),
    () => closeCount++,
  );

  press(screen, "\x1b", "\x1b[Z", "\r", "\x1b");

  assert.equal(closeCount, 1);
  assert.deepEqual(intents, []);
});
