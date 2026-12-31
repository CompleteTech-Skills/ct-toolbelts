import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function memoryFile(initial) {
  let content = initial;
  const writes = [];
  let failReplace = false;
  return {
    get content() {
      return content;
    },
    get writes() {
      return writes;
    },
    set failReplace(value) {
      failReplace = value;
    },
    async read() {
      return content;
    },
    async replace(text) {
      if (failReplace) {
        throw new Error("EIO: disk full");
      }
      writes.push(text);
      content = text;
    },
  };
}

const unreported = { totalWindow: null, freeSpace: null };
const primary = { agent: "agent-a", model: "model-1" };
const secondary = { agent: "agent-b", model: "model-2" };

test("skip prevents automatic prompts, failed edit preserves skip, successful edit survives reopen and drives mid-session score input", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);

  // 1. Initial prompt for primary pair; person skips.
  const firstFlow = createContextPromptFlow(store);
  const prompted = await firstFlow.open({
    key: primary,
    report: unreported,
    personPresent: true,
  });
  assert.equal(prompted.shouldPrompt, true);
  assert.deepEqual(prompted.saved, { state: "unasked" });
  assert.equal(prompted.estimate, true);
  assert.equal(prompted.freeSpaceLabel, "Free space not known");
  assert.ok(prompted.view !== null);
  const initialHtml = renderNodes(prompted.view.body);
  assert.match(initialHtml, /name="action" value="save-context-size"/);
  assert.match(initialHtml, /name="action" value="skip-context-size"/);
  assert.match(initialHtml, /name="agent" value="agent-a"/);
  assert.match(initialHtml, /name="model" value="model-1"/);

  const skipped = await firstFlow.handle({
    action: ["skip-context-size"],
    agent: ["agent-a"],
    model: ["model-1"],
  });
  assert.equal(skipped.problem, null);
  assert.deepEqual(skipped.saved, { state: "skipped" });
  assert.equal(skipped.chosen, null);
  assert.equal(skipped.userSetting, null);
  assert.equal(skipped.shouldPrompt, false);
  assert.equal(skipped.view, null);
  assert.equal(skipped.estimate, true);
  assert.equal(skipped.freeSpaceLabel, "Free space not known");
  assert.equal(file.writes.length, 1);

  // 2. Fresh flow using the same injected store does not re-prompt automatically.
  const afterSkipFlow = createContextPromptFlow(store);
  const afterSkip = await afterSkipFlow.open({
    key: primary,
    report: unreported,
    personPresent: true,
  });
  assert.deepEqual(afterSkip.saved, { state: "skipped" });
  assert.equal(afterSkip.shouldPrompt, false);
  assert.equal(afterSkip.view, null);
  assert.equal(afterSkip.estimate, true);
  assert.equal(afterSkip.freeSpaceLabel, "Free space not known");
  assert.equal(file.writes.length, 1);

  // Unsolicited submission while no prompt is open is refused with no side effects.
  const closedSubmit = await afterSkipFlow.handle({
    action: ["save-context-size"],
    agent: ["agent-a"],
    model: ["model-1"],
    tokens: ["64000"],
  });
  assert.match(closedSubmit.problem ?? "", /no context size prompt is open/i);
  assert.deepEqual(closedSubmit.saved, { state: "skipped" });
  assert.equal(closedSubmit.view, null);
  assert.equal(file.writes.length, 1);

  // 3. Explicit edit fails validation and storage write; skipped choice stays intact.
  const failedEditView = await afterSkipFlow.edit();
  assert.ok(failedEditView.view !== null);
  assert.match(
    renderNodes(failedEditView.view.body),
    /chose not to set a context size/i,
  );
  const contentAfterSkip = file.content;

  const invalidEdit = await afterSkipFlow.handle({
    action: ["save-context-size"],
    agent: ["agent-a"],
    model: ["model-1"],
    tokens: ["500"],
  });
  assert.ok(invalidEdit.problem !== null);
  assert.deepEqual(invalidEdit.saved, { state: "skipped" });
  assert.equal(invalidEdit.userSetting, null);
  assert.equal(invalidEdit.freeSpaceLabel, "Free space not known");
  assert.ok(invalidEdit.view !== null);
  assert.equal(invalidEdit.view.announcement, invalidEdit.problem);
  assert.equal(file.writes.length, 1);
  assert.equal(file.content, contentAfterSkip);

  file.failReplace = true;
  const writeFailedEdit = await afterSkipFlow.handle({
    action: ["save-context-size"],
    agent: ["agent-a"],
    model: ["model-1"],
    tokens: ["64000"],
  });
  assert.match(writeFailedEdit.problem ?? "", /could not save/i);
  assert.deepEqual(writeFailedEdit.saved, { state: "skipped" });
  assert.equal(writeFailedEdit.userSetting, null);
  assert.equal(writeFailedEdit.freeSpaceLabel, "Free space not known");
  assert.ok(writeFailedEdit.view !== null);
  assert.equal(file.writes.length, 1);
  assert.equal(file.content, contentAfterSkip);
  file.failReplace = false;

  // Fresh flow after failed edits still sees the skipped choice without prompting.
  const afterFailureFlow = createContextPromptFlow(store);
  const afterFailure = await afterFailureFlow.open({
    key: primary,
    report: unreported,
    personPresent: true,
  });
  assert.deepEqual(afterFailure.saved, { state: "skipped" });
  assert.equal(afterFailure.shouldPrompt, false);
  assert.equal(afterFailure.view, null);
  assert.equal(afterFailure.estimate, true);
  assert.equal(afterFailure.freeSpaceLabel, "Free space not known");

  // 4. Successful explicit edit saves the capacity for the primary pair.
  await afterFailureFlow.edit();
  const saved = await afterFailureFlow.handle({
    action: ["save-context-size"],
    agent: ["agent-a"],
    model: ["model-1"],
    tokens: ["64000"],
  });
  assert.equal(saved.problem, null);
  assert.deepEqual(saved.saved, { state: "set", tokens: 64_000 });
  assert.deepEqual(saved.chosen, { tokens: 64_000, estimate: true });
  assert.equal(saved.userSetting, 64_000);
  assert.equal(saved.shouldPrompt, false);
  assert.equal(saved.view, null);
  assert.equal(saved.estimate, true);
  assert.equal(saved.scoreInput.totalContext, 64_000);
  assert.equal(saved.freeSpaceLabel, "Free space: 64000 tokens (estimate)");
  assert.equal(file.writes.length, 2);

  // 5. Fresh flow after successful edit preserves the saved value and feeds mid-session load.
  const reopenedFlow = createContextPromptFlow(store);
  const reopened = await reopenedFlow.open({
    key: primary,
    report: unreported,
    personPresent: true,
  });
  assert.deepEqual(reopened.saved, { state: "set", tokens: 64_000 });
  assert.equal(reopened.shouldPrompt, false);
  assert.equal(reopened.view, null);
  assert.equal(reopened.userSetting, 64_000);
  assert.equal(reopened.estimate, true);
  assert.equal(reopened.scoreInput.totalContext, 64_000);
  assert.equal(reopened.freeSpaceLabel, "Free space: 64000 tokens (estimate)");

  const midLoadItem = { id: "skill-1", kind: "skill", tokens: 12_000 };
  const midPrimary = await reopenedFlow.open({
    key: primary,
    report: unreported,
    personPresent: true,
    phase: "mid-session",
    previousContext: reopened.context,
    change: { type: "load", items: [midLoadItem] },
  });
  assert.equal(midPrimary.shouldPrompt, false);
  assert.equal(midPrimary.view, null);
  assert.deepEqual(midPrimary.saved, { state: "set", tokens: 64_000 });
  assert.equal(midPrimary.context.available.basis, "user-setting");
  assert.equal(midPrimary.context.available.tokens, 64_000);
  assert.equal(midPrimary.context.available.estimate, true);
  assert.equal(midPrimary.scoreInput.totalContext, 64_000);
  assert.equal(midPrimary.scoreInput.items.length, 1);
  assert.equal(midPrimary.scoreInput.items[0].tokens, 12_000);
  assert.equal(midPrimary.estimate, true);
  assert.equal(
    midPrimary.freeSpaceLabel,
    "Free space: 52000 tokens (estimate)",
  );

  // 6. Compare against a second untouched agent and model pair in a fresh flow.
  const untouchedFlow = createContextPromptFlow(store);
  const untouched = await untouchedFlow.open({
    key: secondary,
    report: unreported,
    personPresent: true,
  });
  assert.deepEqual(untouched.saved, { state: "unasked" });
  assert.equal(untouched.chosen, null);
  assert.equal(untouched.userSetting, null);
  assert.equal(untouched.shouldPrompt, true);
  assert.ok(untouched.view !== null);
  const untouchedHtml = renderNodes(untouched.view.body);
  assert.match(untouchedHtml, /name="agent" value="agent-b"/);
  assert.match(untouchedHtml, /name="model" value="model-2"/);
  assert.equal(untouched.scoreInput.totalContext, undefined);
  assert.equal(untouched.estimate, true);
  assert.equal(untouched.freeSpaceLabel, "Free space not known");

  const midUntouched = await untouchedFlow.open({
    key: secondary,
    report: unreported,
    personPresent: true,
    phase: "mid-session",
    previousContext: untouched.context,
    change: { type: "load", items: [midLoadItem] },
  });
  assert.deepEqual(midUntouched.saved, { state: "unasked" });
  assert.equal(midUntouched.scoreInput.totalContext, undefined);
  assert.equal(midUntouched.estimate, true);
  assert.equal(midUntouched.freeSpaceLabel, "Free space not known");

  // Store still holds exact independent states for both pairs.
  assert.deepEqual(await store.get(primary), { state: "set", tokens: 64_000 });
  assert.deepEqual(await store.get(secondary), { state: "unasked" });
});

test("keeps the original agent and model pair fixed during skip and edit submissions", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);
  const flow = createContextPromptFlow(store);

  const mutableKey = { agent: primary.agent, model: primary.model };
  await flow.open({
    key: mutableKey,
    report: unreported,
    personPresent: true,
  });
  // Mutating caller key after opening must not redirect the active prompt.
  mutableKey.agent = secondary.agent;
  mutableKey.model = secondary.model;

  const wrongAgentSkip = await flow.handle({
    action: ["skip-context-size"],
    agent: [secondary.agent],
    model: [primary.model],
  });
  assert.match(wrongAgentSkip.problem ?? "", /does not match/i);
  assert.deepEqual(wrongAgentSkip.key, primary);
  assert.equal(file.writes.length, 0);

  const wrongModelSkip = await flow.handle({
    action: ["skip-context-size"],
    agent: [primary.agent],
    model: [secondary.model],
  });
  assert.match(wrongModelSkip.problem ?? "", /does not match/i);
  assert.deepEqual(wrongModelSkip.key, primary);
  assert.equal(file.writes.length, 0);

  const skipped = await flow.handle({
    action: ["skip-context-size"],
    agent: [primary.agent],
    model: [primary.model],
  });
  assert.deepEqual(skipped.saved, { state: "skipped" });
  assert.deepEqual(skipped.key, primary);
  assert.equal(file.writes.length, 1);

  // Fresh flow explicitly edits the original pair and rejects mismatched targets.
  const editFlow = createContextPromptFlow(store);
  await editFlow.edit({
    key: primary,
    report: unreported,
    personPresent: true,
  });

  const mismatchedEdit = await editFlow.handle({
    action: ["save-context-size"],
    agent: [secondary.agent],
    model: [secondary.model],
    tokens: ["48000"],
  });
  assert.match(mismatchedEdit.problem ?? "", /does not match/i);
  assert.deepEqual(mismatchedEdit.key, primary);
  assert.deepEqual(mismatchedEdit.saved, { state: "skipped" });
  assert.equal(file.writes.length, 1);

  const missingModelEdit = await editFlow.handle({
    action: ["save-context-size"],
    agent: [primary.agent],
    tokens: ["48000"],
  });
  assert.match(missingModelEdit.problem ?? "", /does not match/i);
  assert.deepEqual(missingModelEdit.key, primary);
  assert.deepEqual(missingModelEdit.saved, { state: "skipped" });
  assert.equal(file.writes.length, 1);

  const saved = await editFlow.handle({
    action: ["save-context-size"],
    agent: [primary.agent],
    model: [primary.model],
    tokens: ["48000"],
  });
  assert.equal(saved.problem, null);
  assert.deepEqual(saved.saved, { state: "set", tokens: 48_000 });
  assert.equal(file.writes.length, 2);

  assert.deepEqual(await store.get(primary), { state: "set", tokens: 48_000 });
  assert.deepEqual(await store.get(secondary), { state: "unasked" });
});
