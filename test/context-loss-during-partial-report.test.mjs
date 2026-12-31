import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { createContextAnswerLostReport } from "../packages/picker/src/context-answer-lost-report.ts";
import {
  contextAnswerReportNodes,
  decorateContextEditorView,
  explainContextAnswerReportDifference,
} from "../packages/picker/src/context-answer-report-difference.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";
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
    async replace(next) {
      content = next;
      writes.push(next);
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

function midSessionOpen(flow, key, report, previousContext, resident) {
  return flow.open({
    key,
    report,
    personPresent: true,
    phase: "mid-session",
    previousContext,
    change: { type: "load", items: [resident] },
  });
}

test("compares lost report with saved-answer comparison as readings drop and return (saved estimate)", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);
  const flow = createContextPromptFlow(store);
  const reporter = createContextAnswerLostReport(flow);

  const modelA = { agent: "codex", model: "model-a" };
  const modelB = { agent: "codex", model: "model-b" };
  const resident = { id: "skill:resident", kind: "skill", tokens: 12_000 };
  const numericWindow = 128_000;
  const reportedFree = 50_000;

  // Record initial saved estimates for two models that will share the same numeric window.
  const initialA = await flow.open({
    key: modelA,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
  });
  assert.equal(initialA.shouldPrompt, true);
  await flow.handle(saveValues(modelA, 64_000));

  const initialB = await flow.open({
    key: modelB,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
  });
  assert.equal(initialB.shouldPrompt, true);
  await flow.handle(saveValues(modelB, numericWindow));

  const writesAfterSetup = file.writes.length;
  const contentAfterSetup = file.content;

  // Start model A with both total window and free space reported.
  const both = await midSessionOpen(
    flow,
    modelA,
    { totalWindow: numericWindow, freeSpace: reportedFree },
    undefined,
    resident,
  );
  assert.equal(both.shouldPrompt, false);
  assert.equal(reporter.update(both), null);
  const bothDiff = explainContextAnswerReportDifference(both);
  assert.equal(bothDiff.status, "differs");
  assert.equal(bothDiff.usedSource, "reported-free-space");
  assert.equal(bothDiff.usedTokens, reportedFree);
  assert.equal(bothDiff.estimate, false);
  assert.equal(bothDiff.freeSpaceLabel, "Free space: 50000 tokens");

  // Drop free space first: total window remains, so no lost report yet.
  const totalOnly = await midSessionOpen(
    flow,
    modelA,
    { totalWindow: numericWindow, freeSpace: null },
    both.context,
    resident,
  );
  assert.equal(totalOnly.shouldPrompt, false);
  assert.equal(reporter.update(totalOnly), null);
  const totalOnlyDiff = explainContextAnswerReportDifference(totalOnly);
  assert.equal(totalOnlyDiff.status, "differs");
  assert.equal(totalOnlyDiff.usedSource, "reported-total-window");
  assert.equal(totalOnlyDiff.usedTokens, numericWindow);
  assert.equal(totalOnlyDiff.estimate, true);
  assert.equal(
    totalOnlyDiff.freeSpaceLabel,
    "Free space: 116000 tokens (estimate)",
  );
  assert.match(totalOnlyDiff.freeSpaceLabel, /\(estimate\)/);

  // Drop final reading: lost report appears and comparison switches to saved answer.
  const neither = await midSessionOpen(
    flow,
    modelA,
    { totalWindow: null, freeSpace: null },
    totalOnly.context,
    resident,
  );
  assert.equal(neither.shouldPrompt, false);
  const lost = reporter.update(neither);
  assert.ok(lost !== null);
  assert.equal(
    lost.message,
    "The model stopped reporting context size. Using your saved estimate of 64000 tokens.",
  );
  const neitherDiff = explainContextAnswerReportDifference(neither);
  assert.equal(neitherDiff.status, "saved-only");
  assert.equal(neitherDiff.usedSource, "saved-answer");
  assert.equal(neitherDiff.usedTokens, 64_000);
  assert.equal(neitherDiff.estimate, true);
  assert.equal(
    neitherDiff.freeSpaceLabel,
    "Free space: 52000 tokens (estimate)",
  );
  assert.match(neitherDiff.freeSpaceLabel, /\(estimate\)/);

  // Reviewing the message and comparison must be read-only and must not prompt again.
  const comparisonHtml = renderNodes(contextAnswerReportNodes(neither));
  assert.doesNotMatch(comparisonHtml, /<form|<input|<button/);
  assert.match(comparisonHtml, /using saved answer \(64000 tokens\)/i);
  assert.match(comparisonHtml, /Free space: 52000 tokens \(estimate\)/);

  const editView = await lost.edit();
  assert.equal(editView.shouldPrompt, false);
  assert.ok(editView.view !== null);
  const decorated = decorateContextEditorView(editView);
  assert.ok(decorated !== null);
  assert.match(
    renderNodes(decorated.body),
    /using saved answer \(64000 tokens\)/i,
  );
  assert.deepEqual(editView.saved, { state: "set", tokens: 64_000 });
  assert.equal(reporter.update(neither)?.message, lost.message);

  // Restore readings in reverse order: total window first, then free space.
  const restoredTotal = await midSessionOpen(
    flow,
    modelA,
    { totalWindow: numericWindow, freeSpace: null },
    neither.context,
    resident,
  );
  assert.equal(restoredTotal.shouldPrompt, false);
  assert.equal(reporter.update(restoredTotal), null);
  const restoredTotalDiff = explainContextAnswerReportDifference(restoredTotal);
  assert.equal(restoredTotalDiff.usedSource, "reported-total-window");
  assert.equal(restoredTotalDiff.estimate, true);
  assert.equal(
    restoredTotalDiff.freeSpaceLabel,
    "Free space: 116000 tokens (estimate)",
  );

  const restoredBoth = await midSessionOpen(
    flow,
    modelA,
    { totalWindow: numericWindow, freeSpace: reportedFree },
    restoredTotal.context,
    resident,
  );
  assert.equal(restoredBoth.shouldPrompt, false);
  assert.equal(reporter.update(restoredBoth), null);
  const restoredBothDiff = explainContextAnswerReportDifference(restoredBoth);
  assert.equal(restoredBothDiff.usedSource, "reported-free-space");
  assert.equal(restoredBothDiff.estimate, false);
  assert.equal(restoredBothDiff.freeSpaceLabel, "Free space: 50000 tokens");

  // Repeat drop/restore in the opposite order: drop total window first, then free space.
  const freeOnly = await midSessionOpen(
    flow,
    modelA,
    { totalWindow: null, freeSpace: reportedFree },
    restoredBoth.context,
    resident,
  );
  assert.equal(freeOnly.shouldPrompt, false);
  assert.equal(reporter.update(freeOnly), null);
  const freeOnlyDiff = explainContextAnswerReportDifference(freeOnly);
  assert.equal(freeOnlyDiff.status, "free-space-only");
  assert.equal(freeOnlyDiff.comparedToSaved, false);
  assert.equal(freeOnlyDiff.usedSource, "reported-free-space");
  assert.equal(freeOnlyDiff.estimate, false);
  assert.equal(freeOnlyDiff.freeSpaceLabel, "Free space: 50000 tokens");

  const lostAfterFree = await midSessionOpen(
    flow,
    modelA,
    { totalWindow: null, freeSpace: null },
    freeOnly.context,
    resident,
  );
  const lostAgain = reporter.update(lostAfterFree);
  assert.ok(lostAgain !== null);
  assert.equal(lostAgain.message, lost.message);

  const restoredFree = await midSessionOpen(
    flow,
    modelA,
    { totalWindow: null, freeSpace: reportedFree },
    lostAfterFree.context,
    resident,
  );
  assert.equal(reporter.update(restoredFree), null);
  assert.equal(
    explainContextAnswerReportDifference(restoredFree).status,
    "free-space-only",
  );

  // Repeat with the second model using the same numeric window (matching its saved answer).
  const bBoth = await midSessionOpen(
    flow,
    modelB,
    { totalWindow: numericWindow, freeSpace: reportedFree },
    undefined,
    resident,
  );
  assert.equal(bBoth.shouldPrompt, false);
  assert.equal(reporter.update(bBoth), null);
  const bBothDiff = explainContextAnswerReportDifference(bBoth);
  assert.equal(bBothDiff.status, "matches");
  assert.equal(bBothDiff.usedSource, "reported-free-space");
  assert.equal(bBothDiff.estimate, false);

  const bTotalOnly = await midSessionOpen(
    flow,
    modelB,
    { totalWindow: numericWindow, freeSpace: null },
    bBoth.context,
    resident,
  );
  assert.equal(reporter.update(bTotalOnly), null);
  const bTotalDiff = explainContextAnswerReportDifference(bTotalOnly);
  assert.equal(bTotalDiff.status, "matches");
  assert.equal(bTotalDiff.usedSource, "reported-total-window");
  assert.equal(bTotalDiff.estimate, true);
  assert.match(bTotalDiff.freeSpaceLabel, /\(estimate\)/);

  const bLostState = await midSessionOpen(
    flow,
    modelB,
    { totalWindow: null, freeSpace: null },
    bTotalOnly.context,
    resident,
  );
  const bLost = reporter.update(bLostState);
  assert.ok(bLost !== null);
  assert.equal(
    bLost.message,
    `The model stopped reporting context size. Using your saved estimate of ${numericWindow} tokens.`,
  );
  const bLostDiff = explainContextAnswerReportDifference(bLostState);
  assert.equal(bLostDiff.status, "saved-only");
  assert.equal(bLostDiff.usedSource, "saved-answer");
  assert.equal(bLostDiff.estimate, true);
  assert.equal(
    bLostDiff.freeSpaceLabel,
    "Free space: 116000 tokens (estimate)",
  );

  // Restore model B in reverse order.
  const bRestoredTotal = await midSessionOpen(
    flow,
    modelB,
    { totalWindow: numericWindow, freeSpace: null },
    bLostState.context,
    resident,
  );
  assert.equal(reporter.update(bRestoredTotal), null);
  const bRestoredBoth = await midSessionOpen(
    flow,
    modelB,
    { totalWindow: numericWindow, freeSpace: reportedFree },
    bRestoredTotal.context,
    resident,
  );
  assert.equal(reporter.update(bRestoredBoth), null);

  // Neither saved answer was overwritten during the entire drop/restore/review cycle.
  assert.equal(file.writes.length, writesAfterSetup);
  assert.equal(file.content, contentAfterSetup);
  assert.deepEqual(await store.get(modelA), { state: "set", tokens: 64_000 });
  assert.deepEqual(await store.get(modelB), {
    state: "set",
    tokens: numericWindow,
  });
});

test("compares lost report with saved-answer comparison for a skipped answer and isolated second model", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);
  const flow = createContextPromptFlow(store);
  const reporter = createContextAnswerLostReport(flow);

  const skippedModel = { agent: "codex", model: "skipped-model" };
  const secondModel = { agent: "codex", model: "other-model" };
  const resident = { id: "skill:resident", kind: "skill", tokens: 12_000 };
  const numericWindow = 128_000;
  const reportedFree = 40_000;

  await flow.open({
    key: skippedModel,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
  });
  await flow.handle(skipValues(skippedModel));

  await flow.open({
    key: secondModel,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
  });
  await flow.handle(saveValues(secondModel, 96_000));

  const writesAfterSetup = file.writes.length;
  const contentAfterSetup = file.content;

  // Both readings present -> exact reported free space, no lost report.
  const both = await midSessionOpen(
    flow,
    skippedModel,
    { totalWindow: numericWindow, freeSpace: reportedFree },
    undefined,
    resident,
  );
  assert.equal(both.shouldPrompt, false);
  assert.equal(reporter.update(both), null);
  const bothDiff = explainContextAnswerReportDifference(both);
  assert.equal(bothDiff.status, "skipped");
  assert.equal(bothDiff.usedSource, "reported-free-space");
  assert.equal(bothDiff.estimate, false);
  assert.equal(bothDiff.freeSpaceLabel, "Free space: 40000 tokens");

  // Drop free space -> total window still reported, estimate labelled, no lost report.
  const totalOnly = await midSessionOpen(
    flow,
    skippedModel,
    { totalWindow: numericWindow, freeSpace: null },
    both.context,
    resident,
  );
  assert.equal(totalOnly.shouldPrompt, false);
  assert.equal(reporter.update(totalOnly), null);
  const totalOnlyDiff = explainContextAnswerReportDifference(totalOnly);
  assert.equal(totalOnlyDiff.status, "skipped");
  assert.equal(totalOnlyDiff.usedSource, "reported-total-window");
  assert.equal(totalOnlyDiff.estimate, true);
  assert.equal(
    totalOnlyDiff.freeSpaceLabel,
    "Free space: 116000 tokens (estimate)",
  );

  // Drop final reading -> lost report explains skipped answer and unknown capacity.
  const neither = await midSessionOpen(
    flow,
    skippedModel,
    { totalWindow: null, freeSpace: null },
    totalOnly.context,
    resident,
  );
  assert.equal(neither.shouldPrompt, false);
  const lost = reporter.update(neither);
  assert.ok(lost !== null);
  assert.equal(
    lost.message,
    "The model stopped reporting context size. You chose not to save a size, so capacity is unknown.",
  );
  const neitherDiff = explainContextAnswerReportDifference(neither);
  assert.equal(neitherDiff.status, "skipped");
  assert.equal(neitherDiff.usedSource, "none");
  assert.equal(neitherDiff.freeSpaceLabel, "Free space not known");

  // Reviewing the skipped lost report does not re-prompt or overwrite either saved answer.
  const reviewHtml = renderNodes(contextAnswerReportNodes(neither));
  assert.doesNotMatch(reviewHtml, /<form|<input|<button/);
  assert.match(reviewHtml, /Saved answer skipped/i);
  assert.match(reviewHtml, /Free space not known/);

  const editView = await lost.edit();
  assert.equal(editView.shouldPrompt, false);
  assert.deepEqual(editView.saved, { state: "skipped" });

  // Switching to the second model with no report does not carry over the first model's lost message.
  const switchedMissing = await midSessionOpen(
    flow,
    secondModel,
    { totalWindow: null, freeSpace: null },
    undefined,
    resident,
  );
  assert.equal(switchedMissing.shouldPrompt, false);
  assert.equal(reporter.update(switchedMissing), null);

  // Second model uses the same numeric window and transitions cleanly through loss and recovery.
  const secondBoth = await midSessionOpen(
    flow,
    secondModel,
    { totalWindow: numericWindow, freeSpace: reportedFree },
    undefined,
    resident,
  );
  assert.equal(reporter.update(secondBoth), null);
  const secondTotalOnly = await midSessionOpen(
    flow,
    secondModel,
    { totalWindow: numericWindow, freeSpace: null },
    secondBoth.context,
    resident,
  );
  assert.equal(reporter.update(secondTotalOnly), null);
  const secondLostState = await midSessionOpen(
    flow,
    secondModel,
    { totalWindow: null, freeSpace: null },
    secondTotalOnly.context,
    resident,
  );
  const secondLost = reporter.update(secondLostState);
  assert.ok(secondLost !== null);
  assert.equal(
    secondLost.message,
    "The model stopped reporting context size. Using your saved estimate of 96000 tokens.",
  );
  const secondLostDiff = explainContextAnswerReportDifference(secondLostState);
  assert.equal(secondLostDiff.status, "saved-only");
  assert.equal(secondLostDiff.usedSource, "saved-answer");
  assert.equal(secondLostDiff.estimate, true);
  assert.equal(
    secondLostDiff.freeSpaceLabel,
    "Free space: 84000 tokens (estimate)",
  );

  // Restore skipped model's readings in reverse order.
  const restoredTotal = await midSessionOpen(
    flow,
    skippedModel,
    { totalWindow: numericWindow, freeSpace: null },
    undefined,
    resident,
  );
  assert.equal(reporter.update(restoredTotal), null);
  assert.equal(
    explainContextAnswerReportDifference(restoredTotal).usedSource,
    "reported-total-window",
  );
  const restoredBoth = await midSessionOpen(
    flow,
    skippedModel,
    { totalWindow: numericWindow, freeSpace: reportedFree },
    restoredTotal.context,
    resident,
  );
  assert.equal(reporter.update(restoredBoth), null);
  assert.equal(
    explainContextAnswerReportDifference(restoredBoth).usedSource,
    "reported-free-space",
  );

  assert.equal(file.writes.length, writesAfterSetup);
  assert.equal(file.content, contentAfterSetup);
  assert.deepEqual(await store.get(skippedModel), { state: "skipped" });
  assert.deepEqual(await store.get(secondModel), {
    state: "set",
    tokens: 96_000,
  });
});
