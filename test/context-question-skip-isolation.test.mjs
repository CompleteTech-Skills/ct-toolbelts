import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

async function createTempStoreFile(t) {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "ct-toolbelts-skip-isolation-")),
  );
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const filePath = join(dir, "context-sizes.json");
  let writes = 0;

  return {
    get writes() {
      return writes;
    },
    openHandle() {
      return {
        async read() {
          try {
            return await readFile(filePath, "utf8");
          } catch (error) {
            if (error && error.code === "ENOENT") return undefined;
            throw error;
          }
        },
        async replace(text) {
          writes += 1;
          await writeFile(filePath, text, "utf8");
        },
      };
    },
  };
}

const unreported = { totalWindow: null, freeSpace: null };
const temporaryWindow = { totalWindow: 200_000, freeSpace: null };
const secondWindow = { totalWindow: 150_000, freeSpace: null };

test("skipped and answered siblings stay isolated across alternating reported windows, later edits, and a second agent with the same model", async (t) => {
  const tempFile = await createTempStoreFile(t);
  const skippedKey = { agent: "agent-a", model: "model-alpha" };
  const answeredKey = { agent: "agent-a", model: "model-beta" };
  const sameModelOtherAgent = { agent: "agent-b", model: "model-alpha" };

  // 1. Skip one model and save a numeric answer for its sibling under the same agent.
  const initialFlow = createContextPromptFlow(
    openContextSizes(tempFile.openHandle()),
  );

  const skipPrompt = await initialFlow.open({
    key: skippedKey,
    report: unreported,
    personPresent: true,
  });
  assert.equal(skipPrompt.shouldPrompt, true);
  assert.deepEqual(skipPrompt.saved, { state: "unasked" });
  assert.ok(skipPrompt.view !== null);

  const skipped = await initialFlow.handle({
    action: ["skip-context-size"],
    agent: [skippedKey.agent],
    model: [skippedKey.model],
  });
  assert.equal(skipped.problem, null);
  assert.deepEqual(skipped.saved, { state: "skipped" });
  assert.equal(skipped.chosen, null);
  assert.equal(skipped.userSetting, null);
  assert.equal(skipped.estimate, true);
  assert.equal(skipped.freeSpaceLabel, "Free space not known");
  assert.equal(skipped.scoreInput.totalContext, undefined);
  assert.equal(skipped.shouldPrompt, false);
  assert.equal(skipped.view, null);

  const answerPrompt = await initialFlow.open({
    key: answeredKey,
    report: unreported,
    personPresent: true,
  });
  assert.equal(answerPrompt.shouldPrompt, true);
  assert.deepEqual(answerPrompt.saved, { state: "unasked" });
  assert.ok(answerPrompt.view !== null);

  const answered = await initialFlow.handle({
    action: ["save-context-size"],
    agent: [answeredKey.agent],
    model: [answeredKey.model],
    tokens: ["48000"],
  });
  assert.equal(answered.problem, null);
  assert.deepEqual(answered.saved, { state: "set", tokens: 48_000 });
  assert.deepEqual(answered.chosen, { tokens: 48_000, estimate: true });
  assert.equal(answered.userSetting, 48_000);
  assert.equal(answered.estimate, true);
  assert.equal(answered.freeSpaceLabel, "Free space: 48000 tokens (estimate)");
  assert.equal(answered.scoreInput.totalContext, 48_000);
  assert.equal(answered.shouldPrompt, false);
  assert.equal(answered.view, null);
  assert.equal(tempFile.writes, 2);

  // 2. Reopen in alternating order as a temporary reported window appears and disappears.
  const reopenedFlow = createContextPromptFlow(
    openContextSizes(tempFile.openHandle()),
  );

  // Temporary window appears: skipped model uses reported window without saving it.
  const skippedWithWindow = await reopenedFlow.open({
    key: skippedKey,
    report: temporaryWindow,
    personPresent: true,
  });
  assert.equal(skippedWithWindow.shouldPrompt, false);
  assert.equal(skippedWithWindow.view, null);
  assert.deepEqual(skippedWithWindow.saved, { state: "skipped" });
  assert.deepEqual(skippedWithWindow.chosen, {
    tokens: 200_000,
    estimate: false,
  });
  assert.equal(skippedWithWindow.userSetting, null);
  assert.equal(skippedWithWindow.estimate, false);
  assert.equal(skippedWithWindow.context.available.basis, "total-window");
  assert.equal(skippedWithWindow.freeSpaceLabel, "Free space: 200000 tokens");
  assert.equal(skippedWithWindow.scoreInput.totalContext, 200_000);

  // Temporary window appears: answered model uses reported window while keeping saved value.
  const answeredWithWindow = await reopenedFlow.open({
    key: answeredKey,
    report: temporaryWindow,
    personPresent: true,
  });
  assert.equal(answeredWithWindow.shouldPrompt, false);
  assert.equal(answeredWithWindow.view, null);
  assert.deepEqual(answeredWithWindow.saved, { state: "set", tokens: 48_000 });
  assert.deepEqual(answeredWithWindow.chosen, {
    tokens: 200_000,
    estimate: false,
  });
  assert.equal(answeredWithWindow.estimate, false);
  assert.equal(answeredWithWindow.context.available.basis, "total-window");
  assert.equal(answeredWithWindow.freeSpaceLabel, "Free space: 200000 tokens");
  assert.equal(answeredWithWindow.scoreInput.totalContext, 200_000);

  // Window disappears: skipped model never inherits sibling's 48,000 or temporary 200,000.
  const skippedAfterLoss = await reopenedFlow.open({
    key: skippedKey,
    report: unreported,
    personPresent: true,
  });
  assert.equal(skippedAfterLoss.shouldPrompt, false);
  assert.equal(skippedAfterLoss.view, null);
  assert.deepEqual(skippedAfterLoss.saved, { state: "skipped" });
  assert.equal(skippedAfterLoss.chosen, null);
  assert.equal(skippedAfterLoss.userSetting, null);
  assert.equal(skippedAfterLoss.estimate, true);
  assert.equal(skippedAfterLoss.freeSpaceLabel, "Free space not known");
  assert.equal(skippedAfterLoss.scoreInput.totalContext, undefined);

  // Window disappears: answered model falls back to saved 48,000, still labelled as estimate.
  const answeredAfterLoss = await reopenedFlow.open({
    key: answeredKey,
    report: unreported,
    personPresent: true,
  });
  assert.equal(answeredAfterLoss.shouldPrompt, false);
  assert.equal(answeredAfterLoss.view, null);
  assert.deepEqual(answeredAfterLoss.saved, { state: "set", tokens: 48_000 });
  assert.deepEqual(answeredAfterLoss.chosen, {
    tokens: 48_000,
    estimate: true,
  });
  assert.equal(answeredAfterLoss.userSetting, 48_000);
  assert.equal(answeredAfterLoss.estimate, true);
  assert.equal(answeredAfterLoss.context.available.basis, "user-setting");
  assert.equal(
    answeredAfterLoss.freeSpaceLabel,
    "Free space: 48000 tokens (estimate)",
  );
  assert.equal(answeredAfterLoss.scoreInput.totalContext, 48_000);

  // Mid-session estimate keeps subtracting loaded items only for the answered model.
  const loadedSkill = { id: "skill-check", kind: "skill", tokens: 8_000 };
  const skippedMid = await reopenedFlow.open({
    key: skippedKey,
    report: unreported,
    personPresent: true,
    phase: "mid-session",
    previousContext: skippedAfterLoss.context,
    change: { type: "load", items: [loadedSkill] },
  });
  assert.equal(skippedMid.estimate, true);
  assert.equal(skippedMid.freeSpaceLabel, "Free space not known");
  assert.equal(skippedMid.scoreInput.totalContext, undefined);

  const answeredMid = await reopenedFlow.open({
    key: answeredKey,
    report: unreported,
    personPresent: true,
    phase: "mid-session",
    previousContext: answeredAfterLoss.context,
    change: { type: "load", items: [loadedSkill] },
  });
  assert.equal(answeredMid.estimate, true);
  assert.equal(answeredMid.context.available.basis, "user-setting");
  assert.equal(
    answeredMid.freeSpaceLabel,
    "Free space: 40000 tokens (estimate)",
  );
  assert.equal(answeredMid.scoreInput.totalContext, 48_000);

  // Repeat in reverse order with a second temporary window.
  const reverseFlow = createContextPromptFlow(
    openContextSizes(tempFile.openHandle()),
  );
  const answeredSecondWindow = await reverseFlow.open({
    key: answeredKey,
    report: secondWindow,
    personPresent: true,
  });
  assert.equal(
    answeredSecondWindow.freeSpaceLabel,
    "Free space: 150000 tokens",
  );
  assert.deepEqual(answeredSecondWindow.saved, {
    state: "set",
    tokens: 48_000,
  });

  const skippedSecondWindow = await reverseFlow.open({
    key: skippedKey,
    report: secondWindow,
    personPresent: true,
  });
  assert.equal(skippedSecondWindow.freeSpaceLabel, "Free space: 150000 tokens");
  assert.deepEqual(skippedSecondWindow.saved, { state: "skipped" });

  const answeredAfterSecondLoss = await reverseFlow.open({
    key: answeredKey,
    report: unreported,
    personPresent: true,
  });
  assert.equal(answeredAfterSecondLoss.estimate, true);
  assert.equal(
    answeredAfterSecondLoss.freeSpaceLabel,
    "Free space: 48000 tokens (estimate)",
  );

  const skippedAfterSecondLoss = await reverseFlow.open({
    key: skippedKey,
    report: unreported,
    personPresent: true,
  });
  assert.equal(skippedAfterSecondLoss.estimate, true);
  assert.equal(skippedAfterSecondLoss.freeSpaceLabel, "Free space not known");
  assert.equal(skippedAfterSecondLoss.scoreInput.totalContext, undefined);
  assert.equal(tempFile.writes, 2);

  // 3. Second agent with the same model name stays unasked and independent.
  const otherAgentBeforeEdit = await reverseFlow.open({
    key: sameModelOtherAgent,
    report: unreported,
    personPresent: true,
  });
  assert.deepEqual(otherAgentBeforeEdit.saved, { state: "unasked" });
  assert.equal(otherAgentBeforeEdit.shouldPrompt, true);
  assert.ok(otherAgentBeforeEdit.view !== null);
  assert.equal(otherAgentBeforeEdit.estimate, true);
  assert.equal(otherAgentBeforeEdit.freeSpaceLabel, "Free space not known");
  assert.equal(otherAgentBeforeEdit.scoreInput.totalContext, undefined);
  const otherAgentHtml = renderNodes(otherAgentBeforeEdit.view.body);
  assert.match(otherAgentHtml, /name="agent" value="agent-b"/);
  assert.match(otherAgentHtml, /name="model" value="model-alpha"/);

  const otherAgentSaved = await reverseFlow.handle({
    action: ["save-context-size"],
    agent: [sameModelOtherAgent.agent],
    model: [sameModelOtherAgent.model],
    tokens: ["128000"],
  });
  assert.deepEqual(otherAgentSaved.saved, { state: "set", tokens: 128_000 });
  assert.equal(
    otherAgentSaved.freeSpaceLabel,
    "Free space: 128000 tokens (estimate)",
  );
  assert.equal(tempFile.writes, 3);

  // 4. Edit the skipped entry later; mismatched submission is refused without side effects.
  const editingSkipped = await reverseFlow.edit({
    key: skippedKey,
    report: unreported,
    personPresent: true,
  });
  assert.ok(editingSkipped.view !== null);
  assert.match(
    renderNodes(editingSkipped.view.body),
    /chose not to set a context size/i,
  );

  const wrongSiblingSubmit = await reverseFlow.handle({
    action: ["save-context-size"],
    agent: [answeredKey.agent],
    model: [answeredKey.model],
    tokens: ["96000"],
  });
  assert.match(wrongSiblingSubmit.problem ?? "", /does not match/i);
  assert.deepEqual(wrongSiblingSubmit.saved, { state: "skipped" });
  assert.equal(tempFile.writes, 3);

  const wrongAgentSubmit = await reverseFlow.handle({
    action: ["save-context-size"],
    agent: [sameModelOtherAgent.agent],
    model: [sameModelOtherAgent.model],
    tokens: ["96000"],
  });
  assert.match(wrongAgentSubmit.problem ?? "", /does not match/i);
  assert.deepEqual(wrongAgentSubmit.saved, { state: "skipped" });
  assert.equal(tempFile.writes, 3);

  const editedSkipped = await reverseFlow.handle({
    action: ["save-context-size"],
    agent: [skippedKey.agent],
    model: [skippedKey.model],
    tokens: ["96000"],
  });
  assert.equal(editedSkipped.problem, null);
  assert.deepEqual(editedSkipped.saved, { state: "set", tokens: 96_000 });
  assert.deepEqual(editedSkipped.chosen, { tokens: 96_000, estimate: true });
  assert.equal(editedSkipped.estimate, true);
  assert.equal(
    editedSkipped.freeSpaceLabel,
    "Free space: 96000 tokens (estimate)",
  );
  assert.equal(tempFile.writes, 4);

  // 5. Reopen a fresh store and flow and verify all three keys independently.
  const finalStore = openContextSizes(tempFile.openHandle());
  const finalFlow = createContextPromptFlow(finalStore);

  const finalSkippedEdited = await finalFlow.open({
    key: skippedKey,
    report: unreported,
    personPresent: true,
  });
  assert.equal(finalSkippedEdited.shouldPrompt, false);
  assert.equal(finalSkippedEdited.view, null);
  assert.deepEqual(finalSkippedEdited.saved, { state: "set", tokens: 96_000 });
  assert.equal(finalSkippedEdited.userSetting, 96_000);
  assert.equal(finalSkippedEdited.estimate, true);
  assert.equal(
    finalSkippedEdited.freeSpaceLabel,
    "Free space: 96000 tokens (estimate)",
  );
  assert.equal(finalSkippedEdited.scoreInput.totalContext, 96_000);

  const finalAnswered = await finalFlow.open({
    key: answeredKey,
    report: unreported,
    personPresent: true,
  });
  assert.equal(finalAnswered.shouldPrompt, false);
  assert.equal(finalAnswered.view, null);
  assert.deepEqual(finalAnswered.saved, { state: "set", tokens: 48_000 });
  assert.equal(finalAnswered.userSetting, 48_000);
  assert.equal(finalAnswered.estimate, true);
  assert.equal(
    finalAnswered.freeSpaceLabel,
    "Free space: 48000 tokens (estimate)",
  );
  assert.equal(finalAnswered.scoreInput.totalContext, 48_000);

  const finalOtherAgent = await finalFlow.open({
    key: sameModelOtherAgent,
    report: unreported,
    personPresent: true,
  });
  assert.equal(finalOtherAgent.shouldPrompt, false);
  assert.equal(finalOtherAgent.view, null);
  assert.deepEqual(finalOtherAgent.saved, { state: "set", tokens: 128_000 });
  assert.equal(finalOtherAgent.userSetting, 128_000);
  assert.equal(finalOtherAgent.estimate, true);
  assert.equal(
    finalOtherAgent.freeSpaceLabel,
    "Free space: 128000 tokens (estimate)",
  );
  assert.equal(finalOtherAgent.scoreInput.totalContext, 128_000);

  assert.deepEqual(await finalStore.get(skippedKey), {
    state: "set",
    tokens: 96_000,
  });
  assert.deepEqual(await finalStore.get(answeredKey), {
    state: "set",
    tokens: 48_000,
  });
  assert.deepEqual(await finalStore.get(sameModelOtherAgent), {
    state: "set",
    tokens: 128_000,
  });
});

test("skipping one agent does not suppress or leak into another agent using the same model", async (t) => {
  const tempFile = await createTempStoreFile(t);
  const firstAgent = { agent: "agent-a", model: "shared-model" };
  const secondAgent = { agent: "agent-b", model: "shared-model" };

  const store = openContextSizes(tempFile.openHandle());
  const flow = createContextPromptFlow(store);

  await flow.open({
    key: firstAgent,
    report: unreported,
    personPresent: true,
  });
  await flow.handle({
    action: ["save-context-size"],
    agent: [firstAgent.agent],
    model: [firstAgent.model],
    tokens: ["64000"],
  });

  const secondPrompt = await flow.open({
    key: secondAgent,
    report: unreported,
    personPresent: true,
  });
  assert.equal(secondPrompt.shouldPrompt, true);
  assert.deepEqual(secondPrompt.saved, { state: "unasked" });

  await flow.handle({
    action: ["skip-context-size"],
    agent: [secondAgent.agent],
    model: [secondAgent.model],
  });

  const reopened = createContextPromptFlow(
    openContextSizes(tempFile.openHandle()),
  );
  const secondWithWindow = await reopened.open({
    key: secondAgent,
    report: temporaryWindow,
    personPresent: true,
  });
  assert.equal(secondWithWindow.freeSpaceLabel, "Free space: 200000 tokens");

  const secondAfterLoss = await reopened.open({
    key: secondAgent,
    report: unreported,
    personPresent: true,
  });
  assert.deepEqual(secondAfterLoss.saved, { state: "skipped" });
  assert.equal(secondAfterLoss.shouldPrompt, false);
  assert.equal(secondAfterLoss.estimate, true);
  assert.equal(secondAfterLoss.freeSpaceLabel, "Free space not known");
  assert.equal(secondAfterLoss.scoreInput.totalContext, undefined);

  const firstAfterLoss = await reopened.open({
    key: firstAgent,
    report: unreported,
    personPresent: true,
  });
  assert.deepEqual(firstAfterLoss.saved, { state: "set", tokens: 64_000 });
  assert.equal(firstAfterLoss.shouldPrompt, false);
  assert.equal(firstAfterLoss.estimate, true);
  assert.equal(
    firstAfterLoss.freeSpaceLabel,
    "Free space: 64000 tokens (estimate)",
  );
  assert.equal(firstAfterLoss.scoreInput.totalContext, 64_000);
});
