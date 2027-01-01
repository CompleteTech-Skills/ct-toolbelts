import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { createContextAnswerLostReport } from "../packages/picker/src/context-answer-lost-report.ts";
import { contextAnswerUnitPreview } from "../packages/picker/src/context-answer-unit-preview.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function memoryFile() {
  let content;
  let writes = 0;
  return {
    async read() {
      return content;
    },
    async replace(next) {
      writes += 1;
      content = next;
    },
    get content() {
      return content;
    },
    get writes() {
      return writes;
    },
  };
}

function copy(view) {
  return `${renderNodes(view.body)} ${view.announcement ?? ""}`;
}

async function save(flow, key, tokens) {
  return flow.handle({
    action: ["save-context-size"],
    agent: [key.agent],
    model: [key.model],
    tokens: [String(tokens)],
  });
}

async function skip(flow, key) {
  return flow.handle({
    action: ["skip-context-size"],
    agent: [key.agent],
    model: [key.model],
  });
}

test("restoring a report while previewing an edit keeps the saved estimate on cancel and re-loss", async () => {
  const file = memoryFile();
  const flow = createContextPromptFlow(openContextSizes(file));
  const reporter = createContextAnswerLostReport(flow);
  const key = { agent: "codex", model: "saved-model" };

  const initial = await flow.open({
    key,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
  });
  assert.equal(initial.shouldPrompt, true);
  assert.ok(initial.view);
  assert.equal(file.writes, 0);

  const savedState = await save(flow, key, 64_000);
  assert.deepEqual(savedState.saved, { state: "set", tokens: 64_000 });
  assert.equal(file.writes, 1);
  const savedSnapshot = file.content;

  const reported = await flow.open({
    key,
    report: { totalWindow: 96_000, freeSpace: 18_000 },
    personPresent: true,
  });
  assert.equal(reporter.update(reported), null);

  const lost = await flow.open({
    key,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
  });
  assert.equal(lost.shouldPrompt, false);
  assert.equal(lost.view, null);
  assert.deepEqual(lost.chosen, { tokens: 64_000, estimate: true });
  assert.equal(lost.freeSpaceLabel, "Free space: 64000 tokens (estimate)");

  const transition = reporter.update(lost);
  assert.ok(transition);
  assert.equal(
    transition.message,
    "The model stopped reporting context size. Using your saved estimate of 64000 tokens.",
  );

  const editing = await transition.edit();
  assert.ok(editing.view);
  assert.deepEqual(editing.saved, { state: "set", tokens: 64_000 });

  const draftWhileLost = contextAnswerUnitPreview({
    key,
    report: editing.report,
    saved: editing.saved,
    values: { tokens: ["128000"] },
  });
  const lostPreviewText = copy(draftWhileLost);
  assert.match(
    lostPreviewText,
    /Current full context window setting: 64000 tokens \(estimate\)/,
  );
  assert.match(lostPreviewText, /Proposed full context window: 128000 tokens/);
  assert.match(lostPreviewText, /Estimated free space: not known/);
  assert.equal(file.writes, 1);
  assert.equal(file.content, savedSnapshot);

  const restored = await flow.open({
    key,
    report: { totalWindow: 160_000, freeSpace: 22_000 },
    personPresent: true,
  });
  assert.equal(reporter.update(restored), null);
  assert.equal(restored.shouldPrompt, false);
  assert.equal(restored.view, null);
  assert.deepEqual(restored.saved, { state: "set", tokens: 64_000 });
  assert.deepEqual(restored.chosen, { tokens: 160_000, estimate: false });

  const draftWhileReported = contextAnswerUnitPreview({
    key,
    report: restored.report,
    saved: restored.saved,
    values: { tokens: ["128000"] },
  });
  const restoredPreviewText = copy(draftWhileReported);
  assert.match(
    restoredPreviewText,
    /Agent reported full context window: 160000 tokens/,
  );
  assert.match(restoredPreviewText, /Agent reported free space: 22000 tokens/);
  assert.match(
    restoredPreviewText,
    /Proposed full context window: 128000 tokens/,
  );
  assert.match(
    restoredPreviewText,
    /agent report takes precedence over a saved or proposed context size/i,
  );
  assert.doesNotMatch(restoredPreviewText, /64000/);
  assert.equal(file.writes, 1);
  assert.equal(file.content, savedSnapshot);

  const refusedSave = await save(flow, key, 128_000);
  assert.match(refusedSave.problem ?? "", /No context size prompt is open/);
  assert.deepEqual(refusedSave.saved, { state: "set", tokens: 64_000 });
  assert.equal(file.writes, 1);
  assert.equal(file.content, savedSnapshot);

  const lostAgain = await flow.open({
    key,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
  });
  assert.equal(lostAgain.shouldPrompt, false);
  assert.equal(lostAgain.view, null);
  assert.deepEqual(lostAgain.saved, { state: "set", tokens: 64_000 });
  assert.deepEqual(lostAgain.chosen, { tokens: 64_000, estimate: true });
  assert.equal(lostAgain.freeSpaceLabel, "Free space: 64000 tokens (estimate)");

  const secondTransition = reporter.update(lostAgain);
  assert.ok(secondTransition);
  assert.equal(
    secondTransition.message,
    "The model stopped reporting context size. Using your saved estimate of 64000 tokens.",
  );
  assert.equal(file.writes, 1);
  assert.equal(file.content, savedSnapshot);
});

test("restoring a report while previewing an edit keeps a skipped model unknown without re-asking", async () => {
  const file = memoryFile();
  const flow = createContextPromptFlow(openContextSizes(file));
  const reporter = createContextAnswerLostReport(flow);
  const key = { agent: "codex", model: "skipped-model" };

  const initial = await flow.open({
    key,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
  });
  assert.equal(initial.shouldPrompt, true);
  assert.ok(initial.view);
  assert.equal(file.writes, 0);

  const skippedState = await skip(flow, key);
  assert.deepEqual(skippedState.saved, { state: "skipped" });
  assert.equal(file.writes, 1);
  const savedSnapshot = file.content;

  const reported = await flow.open({
    key,
    report: { totalWindow: 80_000, freeSpace: 14_500 },
    personPresent: true,
  });
  assert.equal(reporter.update(reported), null);

  const lost = await flow.open({
    key,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
  });
  assert.equal(lost.shouldPrompt, false);
  assert.equal(lost.view, null);
  assert.equal(lost.chosen, null);
  assert.equal(lost.freeSpaceLabel, "Free space not known");

  const transition = reporter.update(lost);
  assert.ok(transition);
  assert.equal(
    transition.message,
    "The model stopped reporting context size. You chose not to save a size, so capacity is unknown.",
  );

  const editing = await transition.edit();
  assert.ok(editing.view);
  assert.deepEqual(editing.saved, { state: "skipped" });

  const draftWhileLost = contextAnswerUnitPreview({
    key,
    report: editing.report,
    saved: editing.saved,
    values: { tokens: ["112000"] },
  });
  const lostPreviewText = copy(draftWhileLost);
  assert.match(lostPreviewText, /Current full context window: not set/);
  assert.match(lostPreviewText, /Proposed full context window: 112000 tokens/);
  assert.match(lostPreviewText, /Estimated free space: not known/);
  assert.equal(file.writes, 1);
  assert.equal(file.content, savedSnapshot);

  const restored = await flow.open({
    key,
    report: { totalWindow: 120_000, freeSpace: 9_000 },
    personPresent: true,
  });
  assert.equal(reporter.update(restored), null);
  assert.equal(restored.shouldPrompt, false);
  assert.equal(restored.view, null);
  assert.deepEqual(restored.saved, { state: "skipped" });
  assert.deepEqual(restored.chosen, { tokens: 120_000, estimate: false });

  const draftWhileReported = contextAnswerUnitPreview({
    key,
    report: restored.report,
    saved: restored.saved,
    values: { tokens: ["112000"] },
  });
  const restoredPreviewText = copy(draftWhileReported);
  assert.match(
    restoredPreviewText,
    /Agent reported full context window: 120000 tokens/,
  );
  assert.match(restoredPreviewText, /Agent reported free space: 9000 tokens/);
  assert.match(
    restoredPreviewText,
    /Proposed full context window: 112000 tokens/,
  );
  assert.match(
    restoredPreviewText,
    /agent report takes precedence over a saved or proposed context size/i,
  );
  assert.equal(file.writes, 1);
  assert.equal(file.content, savedSnapshot);

  const lostAgain = await flow.open({
    key,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
  });
  assert.equal(lostAgain.shouldPrompt, false);
  assert.equal(lostAgain.view, null);
  assert.deepEqual(lostAgain.saved, { state: "skipped" });
  assert.equal(lostAgain.chosen, null);
  assert.equal(lostAgain.freeSpaceLabel, "Free space not known");

  const secondTransition = reporter.update(lostAgain);
  assert.ok(secondTransition);
  assert.equal(
    secondTransition.message,
    "The model stopped reporting context size. You chose not to save a size, so capacity is unknown.",
  );
  assert.equal(file.writes, 1);
  assert.equal(file.content, savedSnapshot);
});
