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

const numericWindow = 128_000;
const resident = { id: "skill:resident", kind: "skill", tokens: 12_000 };
const missing = { totalWindow: null, freeSpace: null };

async function midSessionOpen(flow, key, report, previousContext) {
  const state = await flow.open({
    key,
    report,
    personPresent: true,
    phase: "mid-session",
    previousContext,
    change: { type: "load", items: [resident] },
  });
  assert.equal(state.shouldPrompt, false);
  assert.equal(state.view, null);
  return state;
}

async function checkReportCycles(
  flow,
  reporter,
  key,
  { reportedFree, totalStatus, savedTokens, fallbackLabel },
  previousContext,
) {
  const fullReport = { totalWindow: numericWindow, freeSpace: reportedFree };
  const totalReport = { totalWindow: numericWindow, freeSpace: null };
  const freeReport = { totalWindow: null, freeSpace: reportedFree };
  const skipped = savedTokens === null;
  const freeStatus = skipped ? "skipped" : "free-space-only";

  async function reported(report, context, status) {
    const state = await midSessionOpen(flow, key, report, context);
    assert.equal(reporter.update(state), null);
    const diff = explainContextAnswerReportDifference(state);
    assert.equal(diff.status, status);
    assert.equal(diff.savedTokens, savedTokens);
    assert.equal(diff.reportedTotalWindow, report.totalWindow);
    assert.equal(diff.reportedFreeSpace, report.freeSpace);
    assert.equal(diff.comparedToSaved, !skipped && report.totalWindow !== null);
    assert.equal(diff.differsFromSaved, status === "differs");
    if (report.freeSpace === null) {
      assert.equal(diff.usedSource, "reported-total-window");
      assert.equal(diff.contextBasis, "total-window");
      assert.equal(diff.usedTokens, numericWindow);
      assert.equal(diff.estimate, true);
      assert.equal(diff.freeSpaceLabel, "Free space: 116000 tokens (estimate)");
    } else {
      assert.equal(diff.usedSource, "reported-free-space");
      assert.equal(diff.contextBasis, "free-space");
      assert.equal(diff.usedTokens, reportedFree);
      assert.equal(diff.estimate, false);
      assert.equal(diff.freeSpaceLabel, `Free space: ${reportedFree} tokens`);
    }
    return state;
  }

  async function loseReport(context) {
    const state = await midSessionOpen(flow, key, missing, context);
    const lost = reporter.update(state);
    assert.ok(lost !== null);
    assert.equal(
      lost.message,
      skipped
        ? "The model stopped reporting context size. You chose not to save a size, so capacity is unknown."
        : `The model stopped reporting context size. Using your saved estimate of ${savedTokens} tokens.`,
    );
    const diff = explainContextAnswerReportDifference(state);
    assert.equal(diff.status, skipped ? "skipped" : "saved-only");
    assert.equal(diff.usedSource, skipped ? "none" : "saved-answer");
    assert.equal(diff.contextBasis, skipped ? "unknown" : "user-setting");
    assert.equal(diff.usedTokens, savedTokens);
    if (!skipped) assert.equal(diff.estimate, true);
    assert.equal(diff.freeSpaceLabel, fallbackLabel);
    return { state, lost };
  }

  // Drop free space first. Review the loss before restoring the total.
  const both = await reported(fullReport, previousContext, totalStatus);
  const totalOnly = await reported(totalReport, both.context, totalStatus);
  const { state: neither, lost } = await loseReport(totalOnly.context);

  const comparisonHtml = renderNodes(contextAnswerReportNodes(neither));
  assert.doesNotMatch(comparisonHtml, /<form|<input|<button/);
  const headline = skipped
    ? "Saved answer skipped"
    : `using saved answer (${savedTokens} tokens)`;
  assert.ok(comparisonHtml.includes(headline));
  assert.ok(comparisonHtml.includes(fallbackLabel));

  const editView = await lost.edit();
  assert.equal(editView.shouldPrompt, false);
  assert.deepEqual(editView.key, key);
  assert.deepEqual(
    editView.saved,
    skipped ? { state: "skipped" } : { state: "set", tokens: savedTokens },
  );
  const decorated = decorateContextEditorView(editView);
  assert.ok(decorated !== null);
  assert.ok(renderNodes(decorated.body).includes(headline));
  assert.equal(reporter.update(neither)?.message, lost.message);

  const restoredTotal = await reported(
    totalReport,
    neither.context,
    totalStatus,
  );
  const restoredBoth = await reported(
    fullReport,
    restoredTotal.context,
    totalStatus,
  );

  // Drop the total first. Restore free space before the total returns.
  const freeOnly = await reported(freeReport, restoredBoth.context, freeStatus);
  const { state: lostAfterFree } = await loseReport(freeOnly.context);
  const restoredFree = await reported(
    freeReport,
    lostAfterFree.context,
    freeStatus,
  );
  return reported(fullReport, restoredFree.context, totalStatus);
}

test("compares lost report with saved-answer comparison as readings drop and return (saved estimate)", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);
  const flow = createContextPromptFlow(store);
  const reporter = createContextAnswerLostReport(flow);

  const modelA = { agent: "codex", model: "model-a" };
  const modelB = { agent: "codex", model: "model-b" };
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

  await checkReportCycles(flow, reporter, modelA, {
    reportedFree,
    totalStatus: "differs",
    savedTokens: 64_000,
    fallbackLabel: "Free space: 52000 tokens (estimate)",
  });
  await checkReportCycles(flow, reporter, modelB, {
    reportedFree,
    totalStatus: "matches",
    savedTokens: numericWindow,
    fallbackLabel: "Free space: 116000 tokens (estimate)",
  });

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

  const recovered = await checkReportCycles(flow, reporter, skippedModel, {
    reportedFree,
    totalStatus: "skipped",
    savedTokens: null,
    fallbackLabel: "Free space not known",
  });

  // Lose the report again so the switch tests isolation with an active message.
  const lostAgain = await midSessionOpen(
    flow,
    skippedModel,
    missing,
    recovered.context,
  );
  assert.equal(
    reporter.update(lostAgain)?.message,
    "The model stopped reporting context size. You chose not to save a size, so capacity is unknown.",
  );
  const switchedMissing = await midSessionOpen(flow, secondModel, missing);
  assert.equal(reporter.update(switchedMissing), null);
  const switchedDiff = explainContextAnswerReportDifference(switchedMissing);
  assert.equal(switchedDiff.status, "saved-only");
  assert.equal(switchedDiff.usedSource, "saved-answer");
  assert.equal(switchedDiff.contextBasis, "user-setting");
  assert.equal(switchedDiff.usedTokens, 96_000);
  assert.equal(switchedDiff.estimate, true);
  assert.equal(
    switchedDiff.freeSpaceLabel,
    "Free space: 84000 tokens (estimate)",
  );

  await checkReportCycles(
    flow,
    reporter,
    secondModel,
    {
      reportedFree,
      totalStatus: "differs",
      savedTokens: 96_000,
      fallbackLabel: "Free space: 84000 tokens (estimate)",
    },
    switchedMissing.context,
  );

  assert.equal(file.writes.length, writesAfterSetup);
  assert.equal(file.content, contentAfterSetup);
  assert.deepEqual(await store.get(skippedModel), { state: "skipped" });
  assert.deepEqual(await store.get(secondModel), {
    state: "set",
    tokens: 96_000,
  });
});
