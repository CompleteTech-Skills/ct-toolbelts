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

test("resolves supplied total window first and skips prompting", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);
  const flow = createContextPromptFlow(store);

  const state = await flow.open({
    key: { agent: "codex", model: "model-a" },
    report: { totalWindow: 200_000, freeSpace: null },
    personPresent: true,
  });

  assert.equal(state.shouldPrompt, false);
  assert.equal(state.view, null);
  assert.deepEqual(state.chosen, { tokens: 200_000, estimate: false });
  assert.equal(state.userSetting, null);
  assert.equal(state.estimate, false);
  assert.equal(state.context.available.tokens, 200_000);
  assert.equal(state.context.available.basis, "total-window");
  assert.equal(state.context.available.estimate, false);
  assert.equal(state.scoreInput.totalContext, 200_000);
  assert.equal(state.freeSpaceLabel, "Free space: 200000 tokens");
  assert.equal(file.writes.length, 0);
});

test("prompts only when unasked and person is present; reopen after skip stays quiet", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);
  const key = { agent: "codex", model: "model-a" };
  const unreported = { totalWindow: null, freeSpace: null };

  const flow = createContextPromptFlow(store);
  const unattended = await flow.open({
    key,
    report: unreported,
    personPresent: false,
  });
  assert.equal(unattended.shouldPrompt, false);
  assert.equal(unattended.view, null);
  assert.equal(unattended.estimate, true);
  assert.equal(unattended.freeSpaceLabel, "Free space not known");
  assert.equal(file.writes.length, 0);

  const prompted = await flow.open({
    key,
    report: unreported,
    personPresent: true,
  });
  assert.equal(prompted.shouldPrompt, true);
  assert.ok(prompted.view !== null);
  const html = renderNodes(prompted.view.body);
  assert.match(html, /name="action" value="save-context-size"/);
  assert.match(html, /name="action" value="skip-context-size"/);
  assert.match(html, /name="agent" value="codex"/);
  assert.match(html, /name="model" value="model-a"/);

  const skipped = await flow.handle({
    action: ["skip-context-size"],
    agent: ["codex"],
    model: ["model-a"],
  });
  assert.deepEqual(skipped.saved, { state: "skipped" });
  assert.equal(skipped.chosen, null);
  assert.equal(skipped.userSetting, null);
  assert.equal(skipped.shouldPrompt, false);
  assert.equal(skipped.view, null);
  assert.equal(skipped.estimate, true);
  assert.equal(skipped.freeSpaceLabel, "Free space not known");
  assert.equal(skipped.problem, null);
  assert.equal(file.writes.length, 1);

  const reopenedFlow = createContextPromptFlow(openContextSizes(file));
  const reopened = await reopenedFlow.open({
    key,
    report: unreported,
    personPresent: true,
  });
  assert.deepEqual(reopened.saved, { state: "skipped" });
  assert.equal(reopened.shouldPrompt, false);
  assert.equal(reopened.view, null);
  assert.equal(reopened.freeSpaceLabel, "Free space not known");
});

test("saves a manual value, labels it as an estimate, and allows explicit edits later", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);
  const key = { agent: "claude", model: "sonnet" };
  const unreported = { totalWindow: null, freeSpace: null };
  const flow = createContextPromptFlow(store);

  await flow.open({ key, report: unreported, personPresent: true });
  const saved = await flow.handle({
    action: ["save-context-size"],
    agent: ["claude"],
    model: ["sonnet"],
    tokens: ["32000"],
  });
  assert.deepEqual(saved.saved, { state: "set", tokens: 32_000 });
  assert.deepEqual(saved.chosen, { tokens: 32_000, estimate: true });
  assert.equal(saved.userSetting, 32_000);
  assert.equal(saved.context.available.tokens, 32_000);
  assert.equal(saved.context.available.basis, "user-setting");
  assert.equal(saved.context.available.estimate, true);
  assert.equal(saved.scoreInput.totalContext, 32_000);
  assert.equal(saved.estimate, true);
  assert.equal(saved.freeSpaceLabel, "Free space: 32000 tokens (estimate)");
  assert.equal(saved.view, null);
  assert.equal(saved.problem, null);

  // Explicit edit after saving pre-fills the prior value.
  const editing = await flow.edit();
  assert.ok(editing.view !== null);
  assert.match(renderNodes(editing.view.body), /value="32000"/);

  const updated = await flow.handle({
    action: ["save-context-size"],
    agent: ["claude"],
    model: ["sonnet"],
    tokens: ["64000"],
  });
  assert.deepEqual(updated.saved, { state: "set", tokens: 64_000 });
  assert.equal(updated.userSetting, 64_000);
  assert.equal(updated.context.available.tokens, 64_000);
  assert.equal(updated.context.available.estimate, true);
  assert.equal(updated.estimate, true);
  assert.equal(updated.freeSpaceLabel, "Free space: 64000 tokens (estimate)");
  assert.equal(updated.view, null);

  // Explicit edit also works after a skip.
  await flow.edit();
  const skipped = await flow.handle({
    action: ["skip-context-size"],
    agent: ["claude"],
    model: ["sonnet"],
  });
  assert.deepEqual(skipped.saved, { state: "skipped" });

  const editAfterSkip = await flow.edit({
    key,
    report: unreported,
    personPresent: false,
  });
  assert.ok(editAfterSkip.view !== null);
  assert.match(
    renderNodes(editAfterSkip.view.body),
    /chose not to set a context size/i,
  );
  const restored = await flow.handle({
    action: ["save-context-size"],
    agent: ["claude"],
    model: ["sonnet"],
    tokens: ["48000"],
  });
  assert.deepEqual(restored.saved, { state: "set", tokens: 48_000 });
  assert.equal(restored.freeSpaceLabel, "Free space: 48000 tokens (estimate)");
});

test("tracks model and agent pairs independently", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);
  const unreported = { totalWindow: null, freeSpace: null };
  const flow = createContextPromptFlow(store);

  await flow.open({
    key: { agent: "codex", model: "model-a" },
    report: unreported,
    personPresent: true,
  });
  await flow.handle({
    action: ["save-context-size"],
    agent: ["codex"],
    model: ["model-a"],
    tokens: ["32000"],
  });

  // Same agent, different model still prompts.
  const otherModel = await flow.open({
    key: { agent: "codex", model: "model-b" },
    report: unreported,
    personPresent: true,
  });
  assert.equal(otherModel.shouldPrompt, true);
  assert.deepEqual(otherModel.saved, { state: "unasked" });
  await flow.handle({
    action: ["skip-context-size"],
    agent: ["codex"],
    model: ["model-b"],
  });

  // Different agent, same model still prompts.
  const otherAgent = await flow.open({
    key: { agent: "claude", model: "model-a" },
    report: unreported,
    personPresent: true,
  });
  assert.equal(otherAgent.shouldPrompt, true);
  assert.deepEqual(otherAgent.saved, { state: "unasked" });
  const savedOtherAgent = await flow.handle({
    action: ["save-context-size"],
    agent: ["claude"],
    model: ["model-a"],
    tokens: ["128000"],
  });
  assert.equal(
    savedOtherAgent.freeSpaceLabel,
    "Free space: 128000 tokens (estimate)",
  );

  // Original pair remains intact.
  const original = await flow.open({
    key: { agent: "codex", model: "model-a" },
    report: unreported,
    personPresent: true,
  });
  assert.deepEqual(original.saved, { state: "set", tokens: 32_000 });
  assert.equal(original.shouldPrompt, false);
  assert.equal(original.freeSpaceLabel, "Free space: 32000 tokens (estimate)");
});

test("rejects invalid digits, mismatched pair, unknown action, and closed prompt without side effects", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);
  const key = { agent: "codex", model: "model-a" };
  const unreported = { totalWindow: null, freeSpace: null };
  const flow = createContextPromptFlow(store);

  await flow.open({ key, report: unreported, personPresent: true });
  await flow.handle({
    action: ["save-context-size"],
    agent: ["codex"],
    model: ["model-a"],
    tokens: ["40000"],
  });
  const writesBefore = file.writes.length;
  const contentBefore = file.content;

  // Closed prompt refuses unsolicited actions.
  const whenClosed = await flow.handle({
    action: ["save-context-size"],
    agent: ["codex"],
    model: ["model-a"],
    tokens: ["50000"],
  });
  assert.ok(whenClosed.problem !== null);
  assert.equal(whenClosed.view, null);
  assert.equal(file.writes.length, writesBefore);

  // Reopen for explicit edit and submit invalid values.
  await flow.edit();
  for (const tokens of ["abc", "999", "100000001", "12.5", "1e5", ""]) {
    const invalid = await flow.handle({
      action: ["save-context-size"],
      agent: ["codex"],
      model: ["model-a"],
      tokens: [tokens],
    });
    assert.ok(invalid.problem !== null, `expected problem for ${tokens}`);
    assert.deepEqual(invalid.saved, { state: "set", tokens: 40_000 });
    assert.equal(invalid.userSetting, 40_000);
    assert.equal(invalid.freeSpaceLabel, "Free space: 40000 tokens (estimate)");
    assert.ok(invalid.view !== null);
    assert.equal(invalid.view.announcement, invalid.problem);
    assert.equal(file.writes.length, writesBefore);
    assert.equal(file.content, contentBefore);
  }

  // Mismatched agent or model is refused without writing.
  const wrongAgent = await flow.handle({
    action: ["save-context-size"],
    agent: ["claude"],
    model: ["model-a"],
    tokens: ["64000"],
  });
  assert.match(wrongAgent.problem ?? "", /does not match/i);
  assert.equal(file.writes.length, writesBefore);

  const wrongModel = await flow.handle({
    action: ["skip-context-size"],
    agent: ["codex"],
    model: ["other"],
  });
  assert.match(wrongModel.problem ?? "", /does not match/i);
  assert.equal(file.writes.length, writesBefore);

  // Unknown action is refused without writing.
  const unknown = await flow.handle({
    action: ["delete-context-size"],
    agent: ["codex"],
    model: ["model-a"],
  });
  assert.match(unknown.problem ?? "", /unknown/i);
  assert.equal(file.writes.length, writesBefore);
});

test("keeps prior value when storage replace fails", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);
  const key = { agent: "codex", model: "model-a" };
  const unreported = { totalWindow: null, freeSpace: null };
  const flow = createContextPromptFlow(store);

  await flow.open({ key, report: unreported, personPresent: true });
  await flow.handle({
    action: ["save-context-size"],
    agent: ["codex"],
    model: ["model-a"],
    tokens: ["24000"],
  });
  const contentBefore = file.content;

  await flow.edit();
  file.failReplace = true;

  const failedSave = await flow.handle({
    action: ["save-context-size"],
    agent: ["codex"],
    model: ["model-a"],
    tokens: ["48000"],
  });
  assert.match(failedSave.problem ?? "", /could not save/i);
  assert.deepEqual(failedSave.saved, { state: "set", tokens: 24_000 });
  assert.equal(
    failedSave.freeSpaceLabel,
    "Free space: 24000 tokens (estimate)",
  );
  assert.equal(file.content, contentBefore);

  const failedSkip = await flow.handle({
    action: ["skip-context-size"],
    agent: ["codex"],
    model: ["model-a"],
  });
  assert.match(failedSkip.problem ?? "", /could not save/i);
  assert.deepEqual(failedSkip.saved, { state: "set", tokens: 24_000 });
  assert.equal(file.content, contentBefore);
});

test("recovers when real reporting resumes and preserves mid-session estimate labels", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);
  const key = { agent: "codex", model: "model-a" };
  const flow = createContextPromptFlow(store);

  // Start without reporting, save fallback value.
  await flow.open({
    key,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
  });
  const manual = await flow.handle({
    action: ["save-context-size"],
    agent: ["codex"],
    model: ["model-a"],
    tokens: ["32000"],
  });
  assert.equal(manual.estimate, true);
  assert.equal(manual.freeSpaceLabel, "Free space: 32000 tokens (estimate)");

  // Mid-session with no free space and no total window keeps user-setting estimate.
  const midFallback = await flow.open({
    key,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
    phase: "mid-session",
    previousContext: manual.context,
  });
  assert.equal(midFallback.context.available.basis, "user-setting");
  assert.equal(midFallback.estimate, true);
  assert.equal(
    midFallback.freeSpaceLabel,
    "Free space: 32000 tokens (estimate)",
  );

  // Real total-window reporting resumes at start -> reported value wins without estimate.
  const resumed = await flow.open({
    key,
    report: { totalWindow: 150_000, freeSpace: null },
    personPresent: true,
  });
  assert.equal(resumed.shouldPrompt, false);
  assert.equal(resumed.view, null);
  assert.deepEqual(resumed.chosen, { tokens: 150_000, estimate: false });
  assert.equal(resumed.context.available.tokens, 150_000);
  assert.equal(resumed.context.available.basis, "total-window");
  assert.equal(resumed.estimate, false);
  assert.equal(resumed.freeSpaceLabel, "Free space: 150000 tokens");
  // Saved setting is preserved in store.
  assert.deepEqual(resumed.saved, { state: "set", tokens: 32_000 });

  // Mid-session free-space reporting uses exact free space without estimate.
  const midFreeSpace = await flow.open({
    key,
    report: { totalWindow: 150_000, freeSpace: 110_000 },
    personPresent: true,
    phase: "mid-session",
    previousContext: resumed.context,
  });
  assert.equal(midFreeSpace.context.available.basis, "free-space");
  assert.equal(midFreeSpace.estimate, false);
  assert.equal(midFreeSpace.freeSpaceLabel, "Free space: 110000 tokens");
});

test("subtracts loaded items from mid-session free-space estimates", async () => {
  const item = { id: "skill-a", kind: "skill", tokens: 10_000 };
  const key = { agent: "codex", model: "model-a" };
  const file = memoryFile(undefined);
  const flow = createContextPromptFlow(openContextSizes(file));

  const reportedWindow = await flow.open({
    key,
    report: { totalWindow: 200_000, freeSpace: null },
    personPresent: true,
  });
  const midWindow = await flow.open({
    key,
    report: { totalWindow: 200_000, freeSpace: null },
    personPresent: true,
    phase: "mid-session",
    previousContext: reportedWindow.context,
    change: { type: "load", items: [item] },
  });
  assert.equal(midWindow.context.available.basis, "total-window");
  assert.equal(
    midWindow.freeSpaceLabel,
    "Free space: 190000 tokens (estimate)",
  );
  assert.equal(midWindow.scoreInput.totalContext, 200_000);
  assert.equal(midWindow.scoreInput.items[0].tokens, 10_000);

  const promptFlow = createContextPromptFlow(
    openContextSizes(memoryFile(undefined)),
  );
  await promptFlow.open({
    key,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
  });
  const manual = await promptFlow.handle({
    action: ["save-context-size"],
    agent: ["codex"],
    model: ["model-a"],
    tokens: ["32000"],
  });
  const midSetting = await promptFlow.open({
    key,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
    phase: "mid-session",
    previousContext: manual.context,
    change: { type: "load", items: [item] },
  });
  assert.equal(midSetting.context.available.basis, "user-setting");
  assert.equal(
    midSetting.freeSpaceLabel,
    "Free space: 22000 tokens (estimate)",
  );
  assert.equal(midSetting.scoreInput.totalContext, 32_000);
  assert.equal(midSetting.scoreInput.items[0].tokens, 10_000);
});

test("uses mid-session reports without a previous context", async () => {
  const flow = createContextPromptFlow(openContextSizes(memoryFile(undefined)));
  const key = { agent: "codex", model: "model-a" };

  const measured = await flow.open({
    key,
    report: { totalWindow: 150_000, freeSpace: 110_000 },
    personPresent: true,
    phase: "mid-session",
  });
  assert.equal(measured.context.available.basis, "free-space");
  assert.equal(measured.estimate, false);
  assert.equal(measured.freeSpaceLabel, "Free space: 110000 tokens");

  const estimated = await flow.open({
    key,
    report: { totalWindow: 200_000, freeSpace: null },
    personPresent: true,
    phase: "mid-session",
  });
  assert.equal(estimated.context.available.basis, "total-window");
  assert.equal(estimated.estimate, true);
  assert.equal(
    estimated.freeSpaceLabel,
    "Free space: 200000 tokens (estimate)",
  );
});

test("rejects handle before open", async () => {
  const flow = createContextPromptFlow(openContextSizes(memoryFile(undefined)));
  await assert.rejects(
    flow.handle({
      action: ["skip-context-size"],
      agent: ["codex"],
      model: ["model-a"],
    }),
    /opened before handling/i,
  );
});
