import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function memoryFile() {
  let content;
  let writes = 0;
  return {
    get writes() {
      return writes;
    },
    async read() {
      return content;
    },
    async replace(next) {
      content = next;
      writes += 1;
    },
  };
}

function saveValues(key, tokens) {
  return {
    action: ["save-context-size"],
    agent: [key.agent],
    model: [key.model],
    tokens: [String(tokens)],
  };
}

function skipValues(key) {
  return {
    action: ["skip-context-size"],
    agent: [key.agent],
    model: [key.model],
  };
}

test("manual context answer survives intermittent reports and reopened picker flows", async () => {
  const file = memoryFile();
  const key = { agent: "codex", model: "cycle-model" };
  const skippedKey = { agent: "codex", model: "skipped-model" };
  const controlKey = { agent: "codex", model: "control-model" };
  const missing = { totalWindow: null, freeSpace: null };

  // Save a manual window and inspect the prompt, score input, and label together.
  const firstFlow = createContextPromptFlow(openContextSizes(file));
  const firstPrompt = await firstFlow.open({
    key,
    report: missing,
    personPresent: true,
  });
  assert.equal(firstPrompt.shouldPrompt, true);
  assert.ok(firstPrompt.view !== null);
  assert.match(renderNodes(firstPrompt.view.body), /name="tokens"/);
  assert.equal(firstPrompt.freeSpaceLabel, "Free space not known");
  assert.deepEqual(firstPrompt.scoreInput, { items: [] });

  const saved = await firstFlow.handle(saveValues(key, 64_000));
  assert.deepEqual(saved.saved, { state: "set", tokens: 64_000 });
  assert.deepEqual(saved.chosen, { tokens: 64_000, estimate: true });
  assert.equal(saved.shouldPrompt, false);
  assert.equal(saved.view, null);
  assert.equal(saved.freeSpaceLabel, "Free space: 64000 tokens (estimate)");
  assert.deepEqual(saved.scoreInput, { items: [], totalContext: 64_000 });

  // A new session supplies a measured window, which takes precedence while
  // retaining the manual answer for a later session with missing reporting.
  const measuredFlow = createContextPromptFlow(openContextSizes(file));
  const measured = await measuredFlow.open({
    key,
    report: { totalWindow: 96_000, freeSpace: null },
    personPresent: true,
  });
  assert.deepEqual(measured.saved, { state: "set", tokens: 64_000 });
  assert.deepEqual(measured.chosen, { tokens: 96_000, estimate: false });
  assert.equal(measured.shouldPrompt, false);
  assert.equal(measured.view, null);
  assert.equal(measured.estimate, true);
  assert.equal(measured.freeSpaceLabel, "Free space: 96000 tokens (estimate)");
  assert.deepEqual(measured.scoreInput, { items: [], totalContext: 96_000 });

  const returnedFlow = createContextPromptFlow(openContextSizes(file));
  const returned = await returnedFlow.open({
    key,
    report: missing,
    personPresent: true,
  });
  assert.deepEqual(returned.saved, { state: "set", tokens: 64_000 });
  assert.deepEqual(returned.chosen, { tokens: 64_000, estimate: true });
  assert.equal(returned.shouldPrompt, false);
  assert.equal(returned.view, null);
  assert.equal(returned.estimate, true);
  assert.equal(returned.freeSpaceLabel, "Free space: 64000 tokens (estimate)");
  assert.deepEqual(returned.scoreInput, { items: [], totalContext: 64_000 });

  // An explicit edit displays the saved answer and updates it; missing reports
  // continue to identify the resulting capacity as estimated.
  const editing = await returnedFlow.edit();
  assert.ok(editing.view !== null);
  assert.match(renderNodes(editing.view.body), /value="64000"/);
  assert.equal(editing.freeSpaceLabel, "Free space: 64000 tokens (estimate)");
  assert.deepEqual(editing.scoreInput, { items: [], totalContext: 64_000 });
  const updated = await returnedFlow.handle(saveValues(key, 80_000));
  assert.deepEqual(updated.saved, { state: "set", tokens: 80_000 });
  assert.deepEqual(updated.chosen, { tokens: 80_000, estimate: true });
  assert.equal(updated.shouldPrompt, false);
  assert.equal(updated.view, null);
  assert.equal(updated.freeSpaceLabel, "Free space: 80000 tokens (estimate)");
  assert.deepEqual(updated.scoreInput, { items: [], totalContext: 80_000 });

  // A skipped answer remains quiet after reopening, and does not suppress the
  // prompt for a different model with no saved response.
  const skipFlow = createContextPromptFlow(openContextSizes(file));
  const skipPrompt = await skipFlow.open({
    key: skippedKey,
    report: missing,
    personPresent: true,
  });
  assert.equal(skipPrompt.shouldPrompt, true);
  assert.ok(skipPrompt.view !== null);
  const skipped = await skipFlow.handle(skipValues(skippedKey));
  assert.deepEqual(skipped.saved, { state: "skipped" });
  assert.equal(skipped.shouldPrompt, false);
  assert.equal(skipped.view, null);
  assert.equal(skipped.freeSpaceLabel, "Free space not known");
  assert.deepEqual(skipped.scoreInput, { items: [] });

  const reopenedFlow = createContextPromptFlow(openContextSizes(file));
  const reopenedSkipped = await reopenedFlow.open({
    key: skippedKey,
    report: missing,
    personPresent: true,
  });
  assert.deepEqual(reopenedSkipped.saved, { state: "skipped" });
  assert.equal(reopenedSkipped.shouldPrompt, false);
  assert.equal(reopenedSkipped.view, null);
  assert.equal(reopenedSkipped.freeSpaceLabel, "Free space not known");
  assert.deepEqual(reopenedSkipped.scoreInput, { items: [] });

  const control = await reopenedFlow.open({
    key: controlKey,
    report: missing,
    personPresent: true,
  });
  assert.deepEqual(control.saved, { state: "unasked" });
  assert.equal(control.shouldPrompt, true);
  assert.ok(control.view !== null);
  const controlHtml = renderNodes(control.view.body);
  assert.match(controlHtml, /name="tokens"/);
  assert.match(controlHtml, /name="model" value="control-model"/);
  assert.equal(control.freeSpaceLabel, "Free space not known");
  assert.deepEqual(control.scoreInput, { items: [] });
  assert.equal(file.writes, 3);
});
