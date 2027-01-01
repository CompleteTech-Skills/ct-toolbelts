import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import {
  BACK_TO_SKIPPED_CONTEXT_SIZES_ACTION,
  EDIT_SKIPPED_CONTEXT_SIZE_ACTION,
  OPEN_SKIPPED_CONTEXT_SIZES_ACTION,
  PREVIEW_CONTEXT_SIZE_ACTION,
  RETURN_FROM_CONTEXT_PREVIEW_ACTION,
  SAVE_CONTEXT_SIZE_ACTION,
  SKIP_CONTEXT_SIZE_ACTION,
  createContextAnswerPage,
} from "../packages/picker/src/context-answer-page.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function memoryFile(initial) {
  let content = initial;
  const writes = [];
  return {
    get content() {
      return content;
    },
    get writes() {
      return writes;
    },
    async read() {
      return content;
    },
    async replace(text) {
      writes.push(text);
      content = text;
    },
  };
}

function viewText(state) {
  return `${state.view.title} ${renderNodes(state.view.body)} ${state.view.announcement ?? ""}`;
}

const unreported = { totalWindow: null, freeSpace: null };

test("previews interpreted token count before saving and labels free space as estimate", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);
  const key = { agent: "codex", model: "model-a" };
  const page = createContextAnswerPage({ store, keys: [key] });

  const opened = await page.open({
    key,
    report: unreported,
    personPresent: true,
  });
  assert.equal(opened.mode, "prompt");
  assert.equal(opened.shouldPrompt, true);
  assert.equal(opened.estimate, true);
  assert.equal(opened.freeSpaceLabel, "Free space not known");
  assert.match(viewText(opened), /Free space not known/);

  const previewed = await page.preview({ tokens: ["200000"] });
  assert.equal(previewed.mode, "preview");
  assert.equal(previewed.previewValid, true);
  assert.equal(previewed.previewTokens, 200_000);
  assert.equal(previewed.draftTokens, "200000");
  assert.equal(previewed.estimate, true);
  assert.match(
    viewText(previewed),
    /Proposed full context window: 200000 tokens/,
  );
  assert.match(viewText(previewed), /Estimated free space: not known/);
  assert.equal(file.writes.length, 0);

  const saved = await page.handle({
    action: [SAVE_CONTEXT_SIZE_ACTION],
    agent: [key.agent],
    model: [key.model],
    tokens: ["200000"],
  });
  assert.equal(saved.mode, "quiet");
  assert.deepEqual(saved.saved, { state: "set", tokens: 200_000 });
  assert.equal(saved.estimate, true);
  assert.equal(saved.freeSpaceLabel, "Free space: 200000 tokens (estimate)");
  assert.match(viewText(saved), /Free space: 200000 tokens \(estimate\)/);
  assert.equal(file.writes.length, 1);
});

test("rejects invalid units in preview and save with no writes", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);
  const key = { agent: "codex", model: "model-a" };
  const page = createContextAnswerPage({ store, keys: [key] });

  await page.open({ key, report: unreported, personPresent: true });

  for (const bad of [
    "",
    "1,000",
    "1e6",
    "1000.0",
    " 1000",
    "999",
    "100000001",
    "128k",
  ]) {
    const previewed = await page.preview({ tokens: [bad] });
    assert.equal(previewed.mode, "preview", bad);
    assert.equal(previewed.previewValid, false, bad);
    assert.equal(previewed.previewTokens, null, bad);
    assert.doesNotMatch(
      viewText(previewed),
      /Proposed full context window: \d/,
      bad,
    );
    assert.match(
      viewText(previewed),
      /whole number using digits only|context size from 1,000 to 100,000,000 tokens/i,
      bad,
    );
  }

  const repeated = await page.handle({
    action: [PREVIEW_CONTEXT_SIZE_ACTION],
    agent: [key.agent],
    model: [key.model],
    tokens: ["12000", "13000"],
  });
  assert.equal(repeated.previewValid, false);
  assert.equal(repeated.previewTokens, null);
  assert.match(viewText(repeated), /whole number using digits only/);

  const refusedSave = await page.handle({
    action: [SAVE_CONTEXT_SIZE_ACTION],
    agent: [key.agent],
    model: [key.model],
    tokens: ["128k"],
  });
  assert.equal(refusedSave.mode, "editing");
  assert.ok(refusedSave.problem !== null);
  assert.equal(file.writes.length, 0);
});

test("skips prompt and later edits that model from skipped list with preview", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);
  const keyA = { agent: "codex", model: "model-a" };
  const keyB = { agent: "codex", model: "model-b" };
  const page = createContextAnswerPage({ store, keys: [keyA, keyB] });

  await page.open({ key: keyA, report: unreported, personPresent: true });
  const skipped = await page.handle({
    action: [SKIP_CONTEXT_SIZE_ACTION],
    agent: [keyA.agent],
    model: [keyA.model],
  });
  assert.equal(skipped.mode, "quiet");
  assert.deepEqual(skipped.saved, { state: "skipped" });
  assert.equal(skipped.estimate, true);
  assert.equal(file.writes.length, 1);

  const list = await page.handle({
    action: [OPEN_SKIPPED_CONTEXT_SIZES_ACTION],
  });
  assert.equal(list.mode, "skipped-list");
  assert.equal(list.skipped?.entries.length, 1);
  assert.deepEqual(list.skipped?.entries[0].key, keyA);
  assert.equal(list.skipped?.unansweredKeys.length, 1);
  assert.deepEqual(list.skipped?.unansweredKeys[0], keyB);
  assert.match(viewText(list), /codex.*model-a/);
  assert.match(viewText(list), /1 unanswered agent and model pair/);

  const editing = await page.handle({
    action: [EDIT_SKIPPED_CONTEXT_SIZE_ACTION],
    agent: [keyA.agent],
    model: [keyA.model],
  });
  assert.equal(editing.mode, "skipped-editing");
  assert.deepEqual(editing.key, keyA);
  assert.equal(editing.estimate, true);

  const previewed = await page.preview({ tokens: ["128000"] });
  assert.equal(previewed.mode, "preview");
  assert.equal(previewed.previewValid, true);
  assert.equal(previewed.previewTokens, 128_000);
  assert.match(
    viewText(previewed),
    /Proposed full context window: 128000 tokens/,
  );

  const returned = await page.handle({
    action: [RETURN_FROM_CONTEXT_PREVIEW_ACTION],
  });
  assert.equal(returned.mode, "skipped-editing");
  assert.equal(returned.draftTokens, "128000");
  assert.equal(file.writes.length, 1);

  const savedFromSkipped = await page.handle({
    action: [SAVE_CONTEXT_SIZE_ACTION],
    agent: [keyA.agent],
    model: [keyA.model],
    tokens: ["128000"],
  });
  assert.equal(savedFromSkipped.mode, "skipped-list");
  assert.equal(savedFromSkipped.skipped?.entries.length, 0);
  assert.deepEqual(savedFromSkipped.saved, { state: "set", tokens: 128_000 });
  assert.equal(
    savedFromSkipped.freeSpaceLabel,
    "Free space: 128000 tokens (estimate)",
  );
  assert.deepEqual(await store.get(keyA), { state: "set", tokens: 128_000 });
  assert.deepEqual(await store.get(keyB), { state: "unasked" });

  const backToList = await page.handle({
    action: [BACK_TO_SKIPPED_CONTEXT_SIZES_ACTION],
  });
  assert.equal(backToList.mode, "skipped-list");
});

test("keeps two models in one agent and same model in another agent separate", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);
  const codexA = { agent: "codex", model: "model-a" };
  const codexB = { agent: "codex", model: "model-b" };
  const claudeA = { agent: "claude", model: "model-a" };
  const page = createContextAnswerPage({
    store,
    keys: [codexA, codexB, claudeA],
  });

  // Unattended open must not prompt.
  const unattended = await page.open({
    key: codexA,
    report: unreported,
    personPresent: false,
  });
  assert.equal(unattended.shouldPrompt, false);
  assert.equal(unattended.mode, "quiet");
  assert.equal(file.writes.length, 0);

  // Prompt and save codex / model-a.
  const promptCodexA = await page.open({
    key: codexA,
    report: unreported,
    personPresent: true,
  });
  assert.equal(promptCodexA.shouldPrompt, true);
  await page.handle({
    action: [SAVE_CONTEXT_SIZE_ACTION],
    agent: [codexA.agent],
    model: [codexA.model],
    tokens: ["100000"],
  });

  // Reopen codex / model-a: stays quiet.
  const reopenCodexA = await page.open({
    key: codexA,
    report: unreported,
    personPresent: true,
  });
  assert.equal(reopenCodexA.shouldPrompt, false);
  assert.equal(reopenCodexA.mode, "quiet");
  assert.equal(reopenCodexA.estimate, true);
  assert.equal(
    reopenCodexA.freeSpaceLabel,
    "Free space: 100000 tokens (estimate)",
  );

  // Second model in same agent (codex / model-b) still prompts once.
  const promptCodexB = await page.open({
    key: codexB,
    report: unreported,
    personPresent: true,
  });
  assert.equal(promptCodexB.shouldPrompt, true);
  assert.equal(promptCodexB.mode, "prompt");
  await page.handle({
    action: [SKIP_CONTEXT_SIZE_ACTION],
    agent: [codexB.agent],
    model: [codexB.model],
  });

  // Same model in another agent (claude / model-a) still prompts once.
  const promptClaudeA = await page.open({
    key: claudeA,
    report: unreported,
    personPresent: true,
  });
  assert.equal(promptClaudeA.shouldPrompt, true);
  assert.equal(promptClaudeA.mode, "prompt");
  await page.handle({
    action: [SAVE_CONTEXT_SIZE_ACTION],
    agent: [claudeA.agent],
    model: [claudeA.model],
    tokens: ["250000"],
  });

  assert.deepEqual(await store.get(codexA), { state: "set", tokens: 100_000 });
  assert.deepEqual(await store.get(codexB), { state: "skipped" });
  assert.deepEqual(await store.get(claudeA), { state: "set", tokens: 250_000 });
});

test("rechecks active agent and model on return from preview without transferring draft", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);
  const codexA = { agent: "codex", model: "model-a" };
  const codexB = { agent: "codex", model: "model-b" };
  const claudeA = { agent: "claude", model: "model-a" };
  const page = createContextAnswerPage({
    store,
    keys: [codexA, codexB, claudeA],
  });

  // Switch model within same agent during preview.
  await page.open({ key: codexA, report: unreported, personPresent: true });
  const previewA = await page.preview({ tokens: ["200000"] });
  assert.equal(previewA.mode, "preview");

  const switchedModel = await page.returnFromPreview({
    key: codexB,
    report: unreported,
    personPresent: true,
  });
  assert.deepEqual(switchedModel.key, codexB);
  assert.equal(switchedModel.draftTokens, null);
  assert.equal(switchedModel.previewTokens, null);
  assert.match(switchedModel.problem ?? "", /changed during preview/i);
  assert.equal(file.writes.length, 0);
  assert.deepEqual(await store.get(codexA), { state: "unasked" });
  assert.deepEqual(await store.get(codexB), { state: "unasked" });

  // Switch agent with same model name during preview via handle.
  await page.preview({ tokens: ["300000"] });
  const switchedAgent = await page.handle(
    {
      action: [SAVE_CONTEXT_SIZE_ACTION],
      agent: [codexB.agent],
      model: [codexB.model],
      tokens: ["300000"],
    },
    { key: claudeA, report: unreported, personPresent: true },
  );
  assert.deepEqual(switchedAgent.key, claudeA);
  assert.equal(switchedAgent.draftTokens, null);
  assert.match(switchedAgent.problem ?? "", /changed during preview/i);
  assert.equal(file.writes.length, 0);
  assert.deepEqual(await store.get(codexB), { state: "unasked" });
  assert.deepEqual(await store.get(claudeA), { state: "unasked" });

  // Mismatched hidden fields on save are rejected with no writes.
  const wrongFields = await page.handle({
    action: [SAVE_CONTEXT_SIZE_ACTION],
    agent: [codexA.agent],
    model: [codexA.model],
    tokens: ["150000"],
  });
  assert.ok(wrongFields.problem !== null);
  assert.match(wrongFields.problem, /does not match/i);
  assert.equal(file.writes.length, 0);
});

test("report arriving during editing or preview takes precedence and prevents manual overwrite", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);
  const key = { agent: "codex", model: "model-a" };
  const reported = { totalWindow: 180_000, freeSpace: 45_000 };
  const page = createContextAnswerPage({ store, keys: [key] });

  await page.open({ key, report: unreported, personPresent: true });
  const previewWithReport = await page.preview(
    { tokens: ["240000"] },
    { key, report: reported, personPresent: true },
  );
  assert.equal(previewWithReport.mode, "preview");
  assert.equal(previewWithReport.reportTakesPrecedence, true);
  assert.equal(previewWithReport.estimate, false);
  assert.equal(previewWithReport.freeSpaceLabel, "Free space: 45000 tokens");
  assert.match(viewText(previewWithReport), /report takes precedence/i);

  const refusedSave = await page.handle(
    {
      action: [SAVE_CONTEXT_SIZE_ACTION],
      agent: [key.agent],
      model: [key.model],
      tokens: ["240000"],
    },
    { key, report: reported, personPresent: true },
  );
  assert.ok(refusedSave.problem !== null);
  assert.match(refusedSave.problem, /reported a full context window/i);
  assert.equal(file.writes.length, 0);

  const returned = await page.returnFromPreview({
    key,
    report: reported,
    personPresent: true,
  });
  assert.equal(returned.mode, "quiet");
  assert.equal(returned.shouldPrompt, false);
  assert.equal(returned.estimate, false);
  assert.equal(returned.reportTakesPrecedence, true);
  // startContext bases the initial available context on totalWindow when present.
  assert.equal(returned.freeSpaceLabel, "Free space: 180000 tokens");
  assert.equal(file.writes.length, 0);
});

test("reopening temporary settings preserves answers, skipped state, and allows explicit editing later", async () => {
  const file = memoryFile(undefined);
  const codexA = { agent: "codex", model: "model-a" };
  const codexB = { agent: "codex", model: "model-b" };

  const firstPage = createContextAnswerPage({
    store: openContextSizes(file),
    keys: [codexA, codexB],
  });
  await firstPage.open({
    key: codexA,
    report: unreported,
    personPresent: true,
  });
  await firstPage.handle({
    action: [SAVE_CONTEXT_SIZE_ACTION],
    agent: [codexA.agent],
    model: [codexA.model],
    tokens: ["120000"],
  });
  await firstPage.open({
    key: codexB,
    report: unreported,
    personPresent: true,
  });
  await firstPage.handle({
    action: [SKIP_CONTEXT_SIZE_ACTION],
    agent: [codexB.agent],
    model: [codexB.model],
  });

  // Reopen with a fresh page and fresh store reading the same temporary file.
  const reopenedStore = openContextSizes(file);
  const reopenedPage = createContextAnswerPage({
    store: reopenedStore,
    keys: [codexA, codexB],
  });

  const quietA = await reopenedPage.open({
    key: codexA,
    report: unreported,
    personPresent: true,
  });
  assert.equal(quietA.mode, "quiet");
  assert.equal(quietA.shouldPrompt, false);
  assert.equal(quietA.estimate, true);
  assert.equal(quietA.freeSpaceLabel, "Free space: 120000 tokens (estimate)");

  // Explicitly editable later.
  const editA = await reopenedPage.edit({
    key: codexA,
    report: unreported,
    personPresent: true,
  });
  assert.equal(editA.mode, "editing");
  const updatedA = await reopenedPage.handle({
    action: [SAVE_CONTEXT_SIZE_ACTION],
    agent: [codexA.agent],
    model: [codexA.model],
    tokens: ["200000"],
  });
  assert.equal(updatedA.mode, "quiet");
  assert.equal(updatedA.freeSpaceLabel, "Free space: 200000 tokens (estimate)");

  // Skipped pair stays quiet on open and appears in skipped list.
  const quietB = await reopenedPage.open({
    key: codexB,
    report: unreported,
    personPresent: true,
  });
  assert.equal(quietB.mode, "quiet");
  assert.equal(quietB.shouldPrompt, false);
  const skippedList = await reopenedPage.openSkipped();
  assert.equal(skippedList.mode, "skipped-list");
  assert.equal(skippedList.skipped?.entries.length, 1);
  assert.deepEqual(skippedList.skipped?.entries[0].key, codexB);
});
