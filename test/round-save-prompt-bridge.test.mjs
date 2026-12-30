import assert from "node:assert/strict";
import test from "node:test";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { createRoundSaveDialog } from "../packages/picker/src/round-save-dialog.ts";
import { createRoundSavePromptBridge } from "../packages/picker/src/round-save-prompt-bridge.ts";
import { SAVE_QUESTION_ACTION } from "../packages/picker/src/save-belt-screen.ts";

const skill = {
  kind: "skill",
  name: "site-check",
  repo: "github.com/example/skills",
  path: "skills/site-check",
  commit: "a".repeat(40),
};
const tool = {
  kind: "tool",
  server: "site-tools",
  package: "npm:@example/site-tools@1.2.3",
  tools: [{ name: "check_links", fingerprint: `sha256:${"1".repeat(64)}` }],
};

function memoryFile() {
  let content;
  return {
    async read() {
      return content;
    },
    async replace(value) {
      content = value;
    },
    snapshot() {
      return content;
    },
  };
}

function eventStore() {
  const events = [];
  let sequence = 0;
  let round = 1;
  return {
    async record(input) {
      sequence++;
      const stored = {
        ...input,
        time: new Date(Date.UTC(2026, 11, 30, 12, 0, sequence)).toISOString(),
        round,
      };
      events.push(stored);
      if (input.type === "round-end") round++;
      return stored;
    },
    list() {
      return [...events];
    },
  };
}

function fakeLibrary() {
  const calls = [];
  const entries = new Map();
  return {
    calls,
    entries,
    async put(text, origin) {
      const parsed = JSON.parse(text);
      calls.push({ name: parsed.name, origin, items: parsed.items });
      const existing = entries.get(parsed.name);
      if (existing) return { status: "exists", entry: existing };
      const entry = {
        id: `saved:${parsed.name}`,
        name: parsed.name,
        origin,
        storedAt: "2026-12-30T12:00:00.000Z",
        version: parsed.version,
        text,
      };
      entries.set(parsed.name, entry);
      return { status: "stored", entry };
    },
  };
}

function values(name, selected, choice = "save") {
  return {
    action: [SAVE_QUESTION_ACTION],
    choice: [choice],
    name: [name],
    selected,
  };
}

test("bridges a pending question, correction, one submit, and an abandoned page", async () => {
  const library = fakeLibrary();
  library.entries.set("taken-name", {
    id: "saved:taken-name",
    name: "taken-name",
    origin: "saved",
    storedAt: "2026-12-30T12:00:00.000Z",
    version: "1.0.0",
    text: "{}",
  });
  const shown = [];
  const bridge = createRoundSavePromptBridge({
    show(view) {
      shown.push(view);
    },
  });
  const dialog = createRoundSaveDialog({ library, prompt: bridge.prompt });
  const events = eventStore();
  const memory = openSaveMemory(memoryFile());
  const coordinator = createRoundSaveCoordinator({
    project: "project-one",
    events,
    memory,
    beltItems: () => [],
    candidates: () => [
      { ref: { kind: "skill", id: "skill:site-check" }, item: skill },
      { ref: { kind: "tool", id: "tool:check_links" }, item: tool },
    ],
    job: () => "Check web links",
    takenNames: () => ["check-web-links", "taken-name"],
    present: dialog.present,
    onAnswer: dialog.onAnswer,
  });

  await coordinator.record({
    type: "load",
    item: { kind: "skill", id: "skill:site-check" },
    cause: "user",
  });
  await coordinator.record({
    type: "use",
    item: { kind: "skill", id: "skill:site-check" },
  });
  await coordinator.record({
    type: "load",
    item: { kind: "tool", id: "tool:check_links" },
    cause: "user",
  });
  await coordinator.record({ type: "round-end" });
  const awaitingAnswer = coordinator.record({ type: "round-end" });

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(shown.length, 1);
  const firstPage = renderPage(shown[0]);
  assert.match(firstPage, /name="name" value="check-web-links-2"/);
  assert.match(firstPage, /name="selected" value="0" checked/);
  assert.doesNotMatch(firstPage, /name="selected" value="1" checked/);
  assert.equal(library.calls.length, 0);

  assert.equal(bridge.handleAction(values("taken-name", ["0"])), true);
  assert.equal(
    bridge.handleAction(values("ignored-second-submit", ["0"])),
    false,
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(shown.length, 2);
  assert.match(shown[1].announcement, /already taken/);
  assert.match(renderPage(shown[1]), /value="taken-name"/);
  assert.match(renderPage(shown[1]), /name="selected" value="0" checked/);
  assert.equal(library.calls.length, 1);

  assert.equal(bridge.handleAction(values("corrected-name", ["0"])), true);
  assert.equal(bridge.handleAction(values("corrected-name", ["0"])), false);
  await awaitingAnswer;
  assert.deepEqual(
    library.calls.map((call) => call.name),
    ["taken-name", "corrected-name"],
  );
  assert.equal(library.calls[1].origin, "saved");
  assert.equal(library.calls[1].items.length, 1);
  assert.equal(library.entries.has("corrected-name"), true);

  const closeBridge = createRoundSavePromptBridge({
    show() {
      return new Promise(() => {});
    },
  });
  const closeDialog = createRoundSaveDialog({
    library,
    prompt: closeBridge.prompt,
  });
  const closeCoordinator = createRoundSaveCoordinator({
    project: "project-two",
    events: eventStore(),
    memory: openSaveMemory(memoryFile()),
    beltItems: () => [],
    candidates: () => [
      { ref: { kind: "skill", id: "skill:site-check" }, item: skill },
      { ref: { kind: "tool", id: "tool:check_links" }, item: tool },
    ],
    present: closeDialog.present,
    onAnswer: closeDialog.onAnswer,
  });
  await closeCoordinator.record({
    type: "load",
    item: { kind: "skill", id: "skill:site-check" },
    cause: "user",
  });
  await closeCoordinator.record({
    type: "load",
    item: { kind: "tool", id: "tool:check_links" },
    cause: "user",
  });
  await closeCoordinator.record({ type: "round-end" });
  const abandoned = closeCoordinator.record({ type: "round-end" });
  await new Promise((resolve) => setImmediate(resolve));
  closeBridge.close();
  await abandoned;
  assert.equal(library.calls.length, 2);
  assert.equal(bridge.handleAction(values("late-save", ["0"])), false);
});

test("rejects an invalid presenter and closes idempotently", async () => {
  assert.throws(() => createRoundSavePromptBridge({ show: null }), TypeError);
  const bridge = createRoundSavePromptBridge({ show() {} });
  bridge.close();
  bridge.close();
  assert.equal(await bridge.prompt({}), null);
  assert.equal(bridge.handleAction({ choice: ["save"] }), false);
});
