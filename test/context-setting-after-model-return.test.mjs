import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";

function memoryFile(initial) {
  let content = initial;
  return {
    async read() {
      return content;
    },
    async replace(text) {
      content = text;
    },
  };
}

test("a returning model keeps its estimate across reports and another model's edit", async () => {
  const store = openContextSizes(memoryFile(undefined));
  const firstKey = { agent: "codex", model: "model-a" };
  const secondKey = { agent: "codex", model: "model-b" };
  const noReport = { totalWindow: null, freeSpace: null };

  const initialFlow = createContextPromptFlow(store);
  const firstPrompt = await initialFlow.open({
    key: firstKey,
    report: noReport,
    personPresent: true,
  });
  assert.equal(firstPrompt.shouldPrompt, true);
  assert.equal(firstPrompt.chosen, null);
  assert.equal(firstPrompt.scoreInput.totalContext, undefined);
  assert.equal(firstPrompt.freeSpaceLabel, "Free space not known");

  const firstSaved = await initialFlow.handle({
    action: ["save-context-size"],
    agent: [firstKey.agent],
    model: [firstKey.model],
    tokens: ["32000"],
  });
  assert.equal(firstSaved.shouldPrompt, false);
  assert.deepEqual(firstSaved.chosen, { tokens: 32_000, estimate: true });
  assert.equal(firstSaved.scoreInput.totalContext, 32_000);
  assert.equal(
    firstSaved.freeSpaceLabel,
    "Free space: 32000 tokens (estimate)",
  );

  const secondFlow = createContextPromptFlow(store);
  const secondPrompt = await secondFlow.open({
    key: secondKey,
    report: noReport,
    personPresent: true,
  });
  assert.equal(secondPrompt.shouldPrompt, true);
  assert.equal(secondPrompt.chosen, null);
  assert.equal(secondPrompt.scoreInput.totalContext, undefined);
  assert.equal(secondPrompt.freeSpaceLabel, "Free space not known");

  const secondSkipped = await secondFlow.handle({
    action: ["skip-context-size"],
    agent: [secondKey.agent],
    model: [secondKey.model],
  });
  assert.equal(secondSkipped.shouldPrompt, false);
  assert.equal(secondSkipped.chosen, null);
  assert.equal(secondSkipped.scoreInput.totalContext, undefined);
  assert.equal(secondSkipped.freeSpaceLabel, "Free space not known");

  const returnedFlow = createContextPromptFlow(store);
  const returnedWithReport = await returnedFlow.open({
    key: firstKey,
    report: { totalWindow: 128_000, freeSpace: null },
    personPresent: true,
  });
  assert.equal(returnedWithReport.shouldPrompt, false);
  assert.deepEqual(returnedWithReport.chosen, {
    tokens: 128_000,
    estimate: false,
  });
  assert.equal(returnedWithReport.scoreInput.totalContext, 128_000);
  assert.equal(returnedWithReport.freeSpaceLabel, "Free space: 128000 tokens");

  const returnedWithoutReport = await createContextPromptFlow(store).open({
    key: firstKey,
    report: noReport,
    personPresent: true,
  });
  assert.equal(returnedWithoutReport.shouldPrompt, false);
  assert.deepEqual(returnedWithoutReport.chosen, {
    tokens: 32_000,
    estimate: true,
  });
  assert.equal(returnedWithoutReport.scoreInput.totalContext, 32_000);
  assert.equal(
    returnedWithoutReport.freeSpaceLabel,
    "Free space: 32000 tokens (estimate)",
  );

  const editFlow = createContextPromptFlow(store);
  const secondEditing = await editFlow.edit({
    key: secondKey,
    report: noReport,
    personPresent: true,
  });
  assert.equal(secondEditing.shouldPrompt, false);
  assert.equal(secondEditing.chosen, null);
  assert.equal(secondEditing.scoreInput.totalContext, undefined);
  assert.equal(secondEditing.freeSpaceLabel, "Free space not known");

  const secondSet = await editFlow.handle({
    action: ["save-context-size"],
    agent: [secondKey.agent],
    model: [secondKey.model],
    tokens: ["64000"],
  });
  assert.equal(secondSet.shouldPrompt, false);
  assert.deepEqual(secondSet.chosen, { tokens: 64_000, estimate: true });
  assert.equal(secondSet.scoreInput.totalContext, 64_000);
  assert.equal(secondSet.freeSpaceLabel, "Free space: 64000 tokens (estimate)");

  const firstAfterOtherEdit = await createContextPromptFlow(store).open({
    key: firstKey,
    report: noReport,
    personPresent: true,
  });
  assert.deepEqual(firstAfterOtherEdit.saved, { state: "set", tokens: 32_000 });
  assert.equal(firstAfterOtherEdit.shouldPrompt, false);
  assert.deepEqual(firstAfterOtherEdit.chosen, {
    tokens: 32_000,
    estimate: true,
  });
  assert.equal(firstAfterOtherEdit.scoreInput.totalContext, 32_000);
  assert.equal(
    firstAfterOtherEdit.freeSpaceLabel,
    "Free space: 32000 tokens (estimate)",
  );
});
