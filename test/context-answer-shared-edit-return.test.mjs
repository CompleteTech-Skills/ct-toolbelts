import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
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
        throw new Error("Simulated write failure");
      }
      writes.push(text);
      content = text;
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

const primary = { agent: "agent-a", model: "model-1" };
const otherModel = { agent: "agent-a", model: "model-2" };
const missingReport = { totalWindow: null, freeSpace: null };
const zeroFreeReport = { totalWindow: null, freeSpace: 0 };
const zeroTotalReport = { totalWindow: 0, freeSpace: null };

test("shared store edit after skip updates first flow on fresh open, survives resident free-space and zero reports, and isolates another skipped model", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);
  const firstFlow = createContextPromptFlow(store);
  const secondFlow = createContextPromptFlow(store);

  // 1. First flow opens primary model with no report and skips it.
  const firstPrompt = await firstFlow.open({
    key: primary,
    report: missingReport,
    personPresent: true,
  });
  assert.equal(firstPrompt.shouldPrompt, true);
  assert.deepEqual(firstPrompt.saved, { state: "unasked" });
  assert.equal(firstPrompt.freeSpaceLabel, "Free space not known");
  assert.equal(file.writes.length, 0);

  const firstSkipped = await firstFlow.handle(skipValues(primary));
  assert.equal(firstSkipped.problem, null);
  assert.deepEqual(firstSkipped.saved, { state: "skipped" });
  assert.equal(firstSkipped.shouldPrompt, false);
  assert.equal(firstSkipped.view, null);
  assert.equal(decorateContextEditorView(firstSkipped), null);
  assert.equal(firstSkipped.estimate, true);
  assert.equal(firstSkipped.freeSpaceLabel, "Free space not known");
  assert.equal(file.writes.length, 1);

  const skippedExp = explainContextAnswerReportDifference(firstSkipped);
  assert.equal(skippedExp.status, "skipped");
  assert.equal(skippedExp.differsFromSaved, false);
  assert.equal(skippedExp.comparedToSaved, false);
  assert.equal(skippedExp.usedSource, "none");
  assert.equal(skippedExp.usedTokens, null);
  assert.equal(skippedExp.freeSpaceLabel, firstSkipped.freeSpaceLabel);

  // 2. Another model on the same agent is prompted separately and skipped.
  const otherFlow = createContextPromptFlow(store);
  const otherPrompt = await otherFlow.open({
    key: otherModel,
    report: missingReport,
    personPresent: true,
  });
  assert.equal(otherPrompt.shouldPrompt, true);
  assert.deepEqual(otherPrompt.saved, { state: "unasked" });
  assert.ok(otherPrompt.view !== null);
  assert.match(
    renderNodes(otherPrompt.view.body),
    /name="model" value="model-2"/,
  );

  const otherSkipped = await otherFlow.handle(skipValues(otherModel));
  assert.equal(otherSkipped.problem, null);
  assert.deepEqual(otherSkipped.saved, { state: "skipped" });
  assert.equal(otherSkipped.shouldPrompt, false);
  assert.equal(otherSkipped.view, null);
  assert.equal(file.writes.length, 2);

  // 3. Second independently opened flow sees primary as skipped and edits it later.
  const secondOpened = await secondFlow.open({
    key: primary,
    report: missingReport,
    personPresent: true,
  });
  assert.deepEqual(secondOpened.saved, { state: "skipped" });
  assert.equal(secondOpened.shouldPrompt, false);
  assert.equal(secondOpened.view, null);
  assert.equal(secondOpened.freeSpaceLabel, "Free space not known");
  assert.equal(file.writes.length, 2);

  // Refused actions before saving must not write to the store or change state.
  const closedSubmit = await secondFlow.handle(saveValues(primary, 64_000));
  assert.match(closedSubmit.problem ?? "", /no context size prompt is open/i);
  assert.deepEqual(closedSubmit.saved, { state: "skipped" });
  assert.equal(file.writes.length, 2);

  const editView = await secondFlow.edit();
  assert.ok(editView.view !== null);
  assert.match(
    renderNodes(editView.view.body),
    /chose not to set a context size/i,
  );
  const editDecorated = decorateContextEditorView(editView);
  assert.ok(editDecorated !== null);
  const editDecoratedHtml = renderNodes(editDecorated.body);
  assert.match(editDecoratedHtml, /data-report-status="skipped"/);

  const wrongModel = await secondFlow.handle(saveValues(otherModel, 64_000));
  assert.match(wrongModel.problem ?? "", /does not match/i);
  assert.deepEqual(wrongModel.saved, { state: "skipped" });
  assert.equal(file.writes.length, 2);

  const invalidValue = await secondFlow.handle(saveValues(primary, 500));
  assert.ok(invalidValue.problem !== null);
  assert.deepEqual(invalidValue.saved, { state: "skipped" });
  assert.equal(file.writes.length, 2);

  file.failReplace = true;
  const failedWrite = await secondFlow.handle(saveValues(primary, 64_000));
  assert.match(failedWrite.problem ?? "", /could not save/i);
  assert.deepEqual(failedWrite.saved, { state: "skipped" });
  assert.equal(file.writes.length, 2);
  file.failReplace = false;

  const edited = await secondFlow.handle(saveValues(primary, 64_000));
  assert.equal(edited.problem, null);
  assert.deepEqual(edited.saved, { state: "set", tokens: 64_000 });
  assert.deepEqual(edited.chosen, { tokens: 64_000, estimate: true });
  assert.equal(edited.userSetting, 64_000);
  assert.equal(edited.shouldPrompt, false);
  assert.equal(edited.view, null);
  assert.equal(edited.estimate, true);
  assert.equal(edited.freeSpaceLabel, "Free space: 64000 tokens (estimate)");
  assert.equal(file.writes.length, 3);

  const editedExp = explainContextAnswerReportDifference(edited);
  assert.equal(editedExp.status, "saved-only");
  assert.equal(editedExp.usedSource, "saved-answer");
  assert.equal(editedExp.usedTokens, 64_000);
  assert.equal(editedExp.estimate, true);
  assert.equal(editedExp.freeSpaceLabel, edited.freeSpaceLabel);

  // 4. Return to the first flow via a fresh open for the same agent and model.
  const returned = await firstFlow.open({
    key: primary,
    report: missingReport,
    personPresent: true,
  });
  assert.deepEqual(returned.saved, { state: "set", tokens: 64_000 });
  assert.deepEqual(returned.chosen, { tokens: 64_000, estimate: true });
  assert.equal(returned.userSetting, 64_000);
  assert.equal(returned.shouldPrompt, false);
  assert.equal(returned.view, null);
  assert.equal(decorateContextEditorView(returned), null);
  assert.equal(returned.estimate, true);
  assert.deepEqual(returned.context.available, {
    tokens: 64_000,
    basis: "user-setting",
    estimate: true,
  });
  assert.equal(returned.scoreInput.totalContext, 64_000);
  assert.equal(returned.freeSpaceLabel, "Free space: 64000 tokens (estimate)");
  assert.equal(file.writes.length, 3);

  const returnedExp = explainContextAnswerReportDifference(returned);
  assert.equal(returnedExp.status, "saved-only");
  assert.equal(returnedExp.differsFromSaved, false);
  assert.equal(returnedExp.comparedToSaved, false);
  assert.equal(returnedExp.savedState, "set");
  assert.equal(returnedExp.savedTokens, 64_000);
  assert.equal(returnedExp.usedSource, "saved-answer");
  assert.equal(returnedExp.usedTokens, 64_000);
  assert.equal(returnedExp.estimate, true);
  assert.equal(returnedExp.freeSpaceLabel, returned.freeSpaceLabel);

  // 5. Supply a mid-session free-space measurement with resident and non-resident items.
  const residentContext = {
    available: { tokens: 64_000, basis: "user-setting", estimate: true },
    items: [
      { id: "skill-resident", kind: "skill", tokens: 12_000 },
      {
        id: "tool-deferred",
        kind: "tool",
        tokens: 8_000,
        definitionInContext: false,
      },
    ],
  };
  const measured = await firstFlow.open({
    key: primary,
    report: { totalWindow: null, freeSpace: 50_000 },
    personPresent: true,
    phase: "mid-session",
    previousContext: residentContext,
    change: { type: "load", items: [] },
  });
  assert.deepEqual(measured.saved, { state: "set", tokens: 64_000 });
  assert.equal(measured.shouldPrompt, false);
  assert.equal(measured.view, null);
  assert.equal(measured.estimate, false);
  assert.deepEqual(measured.context.available, {
    tokens: 62_000,
    basis: "free-space",
    estimate: false,
  });
  assert.deepEqual(measured.context.measurement, {
    freeSpace: 50_000,
    residentItems: [{ id: "skill-resident", kind: "skill", tokens: 12_000 }],
  });
  assert.equal(measured.scoreInput.freeContext, 50_000);
  assert.equal(measured.scoreInput.totalContext, undefined);
  assert.equal(measured.freeSpaceLabel, "Free space: 50000 tokens");
  assert.equal(file.writes.length, 3);

  const measuredExp = explainContextAnswerReportDifference(measured);
  assert.equal(measuredExp.status, "free-space-only");
  assert.equal(measuredExp.differsFromSaved, false);
  assert.equal(measuredExp.comparedToSaved, false);
  assert.equal(measuredExp.savedTokens, 64_000);
  assert.equal(measuredExp.reportedFreeSpace, 50_000);
  assert.equal(measuredExp.usedSource, "reported-free-space");
  assert.equal(measuredExp.usedTokens, 50_000);
  assert.equal(measuredExp.estimate, false);
  assert.equal(measuredExp.freeSpaceLabel, measured.freeSpaceLabel);
  assert.ok(
    measuredExp.details.some((line) =>
      /not compared to the saved total window \(64000 tokens\)/i.test(line),
    ),
  );
  const measuredNodesHtml = renderNodes(contextAnswerReportNodes(measured));
  assert.match(measuredNodesHtml, /data-report-status="free-space-only"/);
  assert.match(measuredNodesHtml, /Free space: 50000 tokens/);
  assert.doesNotMatch(measuredNodesHtml, /<form|<input|<button/);

  // 6. Cross-check reported zero free space (with residents) and reported zero total window.
  const zeroFree = await firstFlow.open({
    key: primary,
    report: zeroFreeReport,
    personPresent: true,
    phase: "mid-session",
    previousContext: residentContext,
    change: { type: "load", items: [] },
  });
  assert.deepEqual(zeroFree.saved, { state: "set", tokens: 64_000 });
  assert.equal(zeroFree.shouldPrompt, false);
  assert.equal(zeroFree.view, null);
  assert.equal(zeroFree.estimate, false);
  assert.deepEqual(zeroFree.context.available, {
    tokens: 12_000,
    basis: "free-space",
    estimate: false,
  });
  assert.deepEqual(zeroFree.context.measurement, {
    freeSpace: 0,
    residentItems: [{ id: "skill-resident", kind: "skill", tokens: 12_000 }],
  });
  assert.equal(zeroFree.scoreInput.freeContext, 0);
  assert.equal(zeroFree.scoreInput.totalContext, undefined);
  assert.equal(zeroFree.freeSpaceLabel, "Free space: 0 tokens");
  assert.equal(file.writes.length, 3);

  const zeroFreeExp = explainContextAnswerReportDifference(zeroFree);
  assert.equal(zeroFreeExp.status, "free-space-only");
  assert.equal(zeroFreeExp.differsFromSaved, false);
  assert.equal(zeroFreeExp.comparedToSaved, false);
  assert.equal(zeroFreeExp.reportedFreeSpace, 0);
  assert.equal(zeroFreeExp.usedSource, "reported-free-space");
  assert.equal(zeroFreeExp.usedTokens, 0);
  assert.equal(zeroFreeExp.estimate, false);
  assert.equal(zeroFreeExp.freeSpaceLabel, zeroFree.freeSpaceLabel);
  assert.ok(
    zeroFreeExp.details.some((line) =>
      /Free space \(0 tokens\) is not compared to the saved total window \(64000 tokens\)/i.test(
        line,
      ),
    ),
  );

  const zeroTotal = await firstFlow.open({
    key: primary,
    report: zeroTotalReport,
    personPresent: true,
    phase: "start",
  });
  assert.deepEqual(zeroTotal.saved, { state: "set", tokens: 64_000 });
  assert.deepEqual(zeroTotal.chosen, { tokens: 0, estimate: false });
  assert.equal(zeroTotal.shouldPrompt, false);
  assert.equal(zeroTotal.view, null);
  assert.equal(zeroTotal.estimate, false);
  assert.deepEqual(zeroTotal.context.available, {
    tokens: 0,
    basis: "total-window",
    estimate: false,
  });
  assert.equal(zeroTotal.scoreInput.totalContext, 0);
  assert.equal(zeroTotal.freeSpaceLabel, "Free space: 0 tokens");
  assert.equal(file.writes.length, 3);

  const zeroTotalExp = explainContextAnswerReportDifference(zeroTotal);
  assert.equal(zeroTotalExp.status, "differs");
  assert.equal(zeroTotalExp.differsFromSaved, true);
  assert.equal(zeroTotalExp.comparedToSaved, true);
  assert.equal(zeroTotalExp.reportedTotalWindow, 0);
  assert.equal(zeroTotalExp.savedTokens, 64_000);
  assert.equal(zeroTotalExp.usedSource, "reported-total-window");
  assert.equal(zeroTotalExp.usedTokens, 0);
  assert.equal(zeroTotalExp.estimate, false);
  assert.equal(zeroTotalExp.freeSpaceLabel, zeroTotal.freeSpaceLabel);
  assert.match(zeroTotalExp.headline, /0 tokens.*differs.*64000 tokens/i);

  const zeroTotalEdit = await firstFlow.edit({
    key: primary,
    report: zeroTotalReport,
    personPresent: true,
    phase: "start",
  });
  const zeroTotalDecorated = decorateContextEditorView(zeroTotalEdit);
  assert.ok(zeroTotalDecorated !== null);
  assert.equal(zeroTotalDecorated.announcement, zeroTotalExp.headline);
  const zeroTotalHtml = renderNodes(zeroTotalDecorated.body);
  assert.match(zeroTotalHtml, /data-report-status="differs"/);
  assert.match(zeroTotalHtml, /Free space: 0 tokens/);
  assert.match(zeroTotalHtml, /value="64000"/);
  assert.equal(file.writes.length, 3);

  // 7. Remove reporting and verify the saved estimate remains available with no re-prompt.
  const reportRemoved = await firstFlow.open({
    key: primary,
    report: missingReport,
    personPresent: true,
  });
  assert.deepEqual(reportRemoved.saved, { state: "set", tokens: 64_000 });
  assert.deepEqual(reportRemoved.chosen, { tokens: 64_000, estimate: true });
  assert.equal(reportRemoved.userSetting, 64_000);
  assert.equal(reportRemoved.shouldPrompt, false);
  assert.equal(reportRemoved.view, null);
  assert.equal(decorateContextEditorView(reportRemoved), null);
  assert.equal(reportRemoved.estimate, true);
  assert.deepEqual(reportRemoved.context.available, {
    tokens: 64_000,
    basis: "user-setting",
    estimate: true,
  });
  assert.equal(reportRemoved.scoreInput.totalContext, 64_000);
  assert.equal(
    reportRemoved.freeSpaceLabel,
    "Free space: 64000 tokens (estimate)",
  );

  const removedExp = explainContextAnswerReportDifference(reportRemoved);
  assert.equal(removedExp.status, "saved-only");
  assert.equal(removedExp.differsFromSaved, false);
  assert.equal(removedExp.comparedToSaved, false);
  assert.equal(removedExp.usedSource, "saved-answer");
  assert.equal(removedExp.usedTokens, 64_000);
  assert.equal(removedExp.estimate, true);
  assert.equal(removedExp.freeSpaceLabel, reportRemoved.freeSpaceLabel);

  // 8. Fresh reopen of the other model confirms its skipped answer stayed isolated.
  const otherReopened = await createContextPromptFlow(store).open({
    key: otherModel,
    report: missingReport,
    personPresent: true,
  });
  assert.deepEqual(otherReopened.saved, { state: "skipped" });
  assert.equal(otherReopened.chosen, null);
  assert.equal(otherReopened.userSetting, null);
  assert.equal(otherReopened.shouldPrompt, false);
  assert.equal(otherReopened.view, null);
  assert.equal(otherReopened.estimate, true);
  assert.equal(otherReopened.freeSpaceLabel, "Free space not known");

  const otherExp = explainContextAnswerReportDifference(otherReopened);
  assert.equal(otherExp.status, "skipped");
  assert.equal(otherExp.usedSource, "none");
  assert.equal(otherExp.freeSpaceLabel, otherReopened.freeSpaceLabel);

  // Only the two explicit skips and the one successful edit wrote to the store.
  assert.equal(file.writes.length, 3);
  assert.deepEqual(await store.get(primary), { state: "set", tokens: 64_000 });
  assert.deepEqual(await store.get(otherModel), { state: "skipped" });
});
