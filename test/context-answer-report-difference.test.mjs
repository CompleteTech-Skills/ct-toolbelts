import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { startContext } from "../packages/core/src/available-context.ts";
import {
  contextAnswerReportNodes,
  decorateContextEditorView,
  explainContextAnswerReportDifference,
} from "../packages/picker/src/context-answer-report-difference.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function memoryFile(initial) {
  let content = initial;
  let writes = 0;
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
    async replace(next) {
      if (failReplace) throw new Error("Simulated write failure");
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

function seed(entries) {
  const map = Object.create(null);
  for (const [key, value] of entries) {
    map[JSON.stringify([key.agent, key.model])] = value;
  }
  return JSON.stringify(map);
}

test("matching reported total window and saved answer", async () => {
  const key = { agent: "codex", model: "match-model" };
  const file = memoryFile(seed([[key, 64_000]]));
  const flow = createContextPromptFlow(openContextSizes(file));

  const state = await flow.edit({
    key,
    report: { totalWindow: 64_000, freeSpace: null },
    personPresent: true,
  });

  const explanation = explainContextAnswerReportDifference(state);
  assert.equal(explanation.status, "matches");
  assert.equal(explanation.differsFromSaved, false);
  assert.equal(explanation.comparedToSaved, true);
  assert.equal(explanation.savedState, "set");
  assert.equal(explanation.savedTokens, 64_000);
  assert.equal(explanation.reportedTotalWindow, 64_000);
  assert.equal(explanation.reportedFreeSpace, null);
  assert.equal(explanation.usedSource, "reported-total-window");
  assert.equal(explanation.usedTokens, 64_000);
  assert.equal(explanation.chosenTokens, 64_000);
  assert.equal(explanation.chosenEstimate, false);
  assert.equal(explanation.contextBasis, "total-window");
  assert.equal(explanation.estimate, true);
  assert.equal(
    explanation.freeSpaceLabel,
    "Free space: 64000 tokens (estimate)",
  );
  assert.match(explanation.headline, /64000 tokens.*matches.*64000 tokens/i);
  assert.ok(Object.isFrozen(explanation));
  assert.ok(Object.isFrozen(explanation.key));
  assert.ok(Object.isFrozen(explanation.details));

  const html = renderNodes(contextAnswerReportNodes(state));
  assert.match(html, /data-report-status="matches"/);
  assert.match(html, /64000 tokens/);
  assert.doesNotMatch(html, /<form|<input|<button/);
  assert.equal(file.writes, 0);
});

test("differing reported total window shows both values, active source, and estimate label", async () => {
  const key = { agent: "claude", model: "diff-model" };
  const file = memoryFile(seed([[key, 64_000]]));
  const flow = createContextPromptFlow(openContextSizes(file));

  // Start phase: reported totalWindow is used without an estimate label.
  const startState = await flow.edit({
    key,
    report: { totalWindow: 128_000, freeSpace: null },
    personPresent: true,
    phase: "start",
  });
  const startSnapshot = structuredClone(startState);
  const startExp = explainContextAnswerReportDifference(startState);

  assert.equal(startExp.status, "differs");
  assert.equal(startExp.differsFromSaved, true);
  assert.equal(startExp.comparedToSaved, true);
  assert.equal(startExp.savedTokens, 64_000);
  assert.equal(startExp.reportedTotalWindow, 128_000);
  assert.equal(startExp.usedSource, "reported-total-window");
  assert.equal(startExp.usedTokens, 128_000);
  assert.equal(startExp.estimate, true);
  assert.equal(startExp.freeSpaceLabel, "Free space: 128000 tokens (estimate)");
  assert.match(startExp.headline, /128000 tokens.*differs.*64000 tokens/i);

  const decorated = decorateContextEditorView(startState);
  assert.ok(decorated !== null);
  assert.equal(decorated.title, startState.view.title);
  assert.equal(decorated.announcement, startExp.headline);
  const decoratedHtml = renderNodes(decorated.body);
  assert.match(decoratedHtml, /data-report-status="differs"/);
  assert.match(decoratedHtml, /128000 tokens/);
  assert.match(decoratedHtml, /64000 tokens/);
  assert.match(decoratedHtml, /existing flow uses the reported total window/i);
  assert.match(decoratedHtml, /value="64000"/);
  // Original state and view remain unchanged.
  assert.deepEqual(startState, startSnapshot);

  // Mid-session phase without freeSpace: inferred free space must keep (estimate).
  const previousContext = {
    ...startContext({
      report: { totalWindow: 128_000, freeSpace: null },
      userSetting: 64_000,
    }),
    items: [{ id: "skill:one", kind: "skill", tokens: 8_000 }],
  };
  const midState = await flow.edit({
    key,
    report: { totalWindow: 128_000, freeSpace: null },
    personPresent: true,
    phase: "mid-session",
    previousContext,
  });
  const midExp = explainContextAnswerReportDifference(midState);

  assert.equal(midExp.status, "differs");
  assert.equal(midExp.differsFromSaved, true);
  assert.equal(midExp.usedSource, "reported-total-window");
  assert.equal(midExp.usedTokens, 128_000);
  assert.equal(midExp.estimate, true);
  assert.equal(midExp.freeSpaceLabel, "Free space: 120000 tokens (estimate)");
  const midHtml = renderNodes(contextAnswerReportNodes(midState));
  assert.match(midHtml, /Free space: 120000 tokens \(estimate\)/);
  assert.match(midHtml, /inferred free space is shown as an estimate/i);

  // Mid-session with BOTH totalWindow and freeSpace compares totalWindow only.
  const bothState = await flow.edit({
    key,
    report: { totalWindow: 128_000, freeSpace: 90_000 },
    personPresent: true,
    phase: "mid-session",
    previousContext,
  });
  const bothExp = explainContextAnswerReportDifference(bothState);

  assert.equal(bothExp.status, "differs");
  assert.equal(bothExp.differsFromSaved, true);
  assert.equal(bothExp.comparedToSaved, true);
  assert.equal(bothExp.reportedTotalWindow, 128_000);
  assert.equal(bothExp.reportedFreeSpace, 90_000);
  assert.equal(bothExp.usedSource, "reported-free-space");
  assert.equal(bothExp.usedTokens, 90_000);
  assert.equal(bothExp.freeSpaceLabel, "Free space: 90000 tokens");
  assert.ok(
    bothExp.details.some((line) =>
      /free space \(90000 tokens\) is not compared/i.test(line),
    ),
  );
  assert.equal(file.writes, 0);
});

test("free-only report is never compared to a saved total window", async () => {
  const key = { agent: "codex", model: "free-only-model" };
  const file = memoryFile(seed([[key, 64_000]]));
  const flow = createContextPromptFlow(openContextSizes(file));

  // Mid-session free-only report: uses reported free space, does not compare to 64000.
  const midState = await flow.edit({
    key,
    report: { totalWindow: null, freeSpace: 50_000 },
    personPresent: true,
    phase: "mid-session",
  });
  const midExp = explainContextAnswerReportDifference(midState);

  assert.equal(midExp.status, "free-space-only");
  assert.equal(midExp.differsFromSaved, false);
  assert.equal(midExp.comparedToSaved, false);
  assert.equal(midExp.savedTokens, 64_000);
  assert.equal(midExp.reportedTotalWindow, null);
  assert.equal(midExp.reportedFreeSpace, 50_000);
  assert.equal(midExp.usedSource, "reported-free-space");
  assert.equal(midExp.usedTokens, 50_000);
  assert.equal(midExp.chosenTokens, 64_000);
  assert.equal(midExp.chosenEstimate, true);
  assert.equal(midExp.contextBasis, "free-space");
  assert.equal(midExp.estimate, false);
  assert.equal(midExp.freeSpaceLabel, "Free space: 50000 tokens");
  assert.ok(
    midExp.details.some((line) =>
      /not compared to the saved total window \(64000 tokens\)/i.test(line),
    ),
  );
  const midHtml = renderNodes(contextAnswerReportNodes(midState));
  assert.match(midHtml, /data-report-status="free-space-only"/);
  assert.doesNotMatch(midHtml, /differs from saved/i);

  // Start-phase free-only report: falls back to saved answer as an estimate.
  const startState = await flow.edit({
    key,
    report: { totalWindow: null, freeSpace: 50_000 },
    personPresent: true,
    phase: "start",
  });
  const startExp = explainContextAnswerReportDifference(startState);

  assert.equal(startExp.status, "free-space-only");
  assert.equal(startExp.differsFromSaved, false);
  assert.equal(startExp.comparedToSaved, false);
  assert.equal(startExp.usedSource, "saved-answer");
  assert.equal(startExp.usedTokens, 64_000);
  assert.equal(startExp.estimate, true);
  assert.equal(startExp.freeSpaceLabel, "Free space: 64000 tokens (estimate)");
  assert.ok(startExp.details.some((line) => /as an estimate/i.test(line)));
  assert.equal(file.writes, 0);
});

test("skipped answers stay quiet across missing, total, and free-only reports", async () => {
  const key = { agent: "claude", model: "skipped-model" };
  const file = memoryFile(undefined);
  const flow = createContextPromptFlow(openContextSizes(file));

  const initial = await flow.open({
    key,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
  });
  assert.equal(initial.shouldPrompt, true);
  const unaskedExp = explainContextAnswerReportDifference(initial);
  assert.equal(unaskedExp.status, "unasked");
  assert.equal(unaskedExp.usedSource, "none");
  assert.equal(unaskedExp.differsFromSaved, false);
  assert.equal(unaskedExp.comparedToSaved, false);

  const skipped = await flow.handle(skipValues(key));
  assert.deepEqual(skipped.saved, { state: "skipped" });
  assert.equal(skipped.shouldPrompt, false);
  assert.equal(skipped.view, null);
  assert.equal(decorateContextEditorView(skipped), null);

  const missingExp = explainContextAnswerReportDifference(skipped);
  assert.equal(missingExp.status, "skipped");
  assert.equal(missingExp.differsFromSaved, false);
  assert.equal(missingExp.comparedToSaved, false);
  assert.equal(missingExp.savedTokens, null);
  assert.equal(missingExp.usedSource, "none");
  assert.equal(missingExp.freeSpaceLabel, "Free space not known");

  // Reopen with a total window report: still no automatic prompt.
  const withTotal = await flow.open({
    key,
    report: { totalWindow: 96_000, freeSpace: null },
    personPresent: true,
  });
  assert.equal(withTotal.shouldPrompt, false);
  assert.equal(withTotal.view, null);
  assert.equal(decorateContextEditorView(withTotal), null);
  const totalExp = explainContextAnswerReportDifference(withTotal);
  assert.equal(totalExp.status, "skipped");
  assert.equal(totalExp.differsFromSaved, false);
  assert.equal(totalExp.comparedToSaved, false);
  assert.equal(totalExp.reportedTotalWindow, 96_000);
  assert.equal(totalExp.usedSource, "reported-total-window");
  assert.equal(totalExp.usedTokens, 96_000);

  // Reopen with a free-only report: still no automatic prompt and no comparison.
  const withFree = await flow.open({
    key,
    report: { totalWindow: null, freeSpace: 40_000 },
    personPresent: true,
    phase: "mid-session",
  });
  assert.equal(withFree.shouldPrompt, false);
  assert.equal(withFree.view, null);
  assert.equal(decorateContextEditorView(withFree), null);
  const freeExp = explainContextAnswerReportDifference(withFree);
  assert.equal(freeExp.status, "skipped");
  assert.equal(freeExp.differsFromSaved, false);
  assert.equal(freeExp.comparedToSaved, false);
  assert.equal(freeExp.usedSource, "reported-free-space");
  assert.equal(freeExp.usedTokens, 40_000);
  assert.ok(
    freeExp.details.some((line) =>
      /not compared to a total window/i.test(line),
    ),
  );

  // Stored skipped choice survives.
  const reopenedFlow = createContextPromptFlow(openContextSizes(file));
  const afterReportLost = await reopenedFlow.open({
    key,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
  });
  assert.deepEqual(afterReportLost.saved, { state: "skipped" });
  assert.equal(afterReportLost.shouldPrompt, false);
  assert.equal(afterReportLost.view, null);
  assert.equal(file.writes, 1);
});

test("editing fallback while a report exists preserves stored answer after report is lost", async () => {
  const key = { agent: "codex", model: "cycle-diff-model" };
  const file = memoryFile(seed([[key, 64_000]]));
  const flow = createContextPromptFlow(openContextSizes(file));

  // Open automatically with a differing report: no prompt, stored answer stays.
  const reported = await flow.open({
    key,
    report: { totalWindow: 128_000, freeSpace: null },
    personPresent: true,
  });
  assert.equal(reported.shouldPrompt, false);
  assert.equal(reported.view, null);
  assert.equal(decorateContextEditorView(reported), null);
  assert.deepEqual(reported.saved, { state: "set", tokens: 64_000 });
  assert.equal(
    explainContextAnswerReportDifference(reported).status,
    "differs",
  );

  // Explicitly open editor while report exists.
  const editing = await flow.edit();
  assert.ok(editing.view !== null);
  const editorView = decorateContextEditorView(editing);
  assert.ok(editorView !== null);
  const editorHtml = renderNodes(editorView.body);
  assert.match(editorHtml, /128000 tokens.*differs.*64000 tokens/i);
  assert.match(editorHtml, /value="64000"/);

  // Update the fallback answer while the report is active.
  const updated = await flow.handle(saveValues(key, 96_000));
  assert.deepEqual(updated.saved, { state: "set", tokens: 96_000 });
  assert.deepEqual(updated.chosen, { tokens: 128_000, estimate: false });
  assert.equal(updated.shouldPrompt, false);
  assert.equal(updated.view, null);
  assert.equal(file.writes, 1);

  const updatedExp = explainContextAnswerReportDifference(updated);
  assert.equal(updatedExp.status, "differs");
  assert.equal(updatedExp.savedTokens, 96_000);
  assert.equal(updatedExp.reportedTotalWindow, 128_000);
  assert.equal(updatedExp.usedSource, "reported-total-window");
  assert.equal(updatedExp.usedTokens, 128_000);

  // Failed write keeps previous stored answer and preserves error announcement.
  const failEdit = await flow.edit();
  assert.ok(failEdit.view !== null);
  file.failReplace = true;
  const failed = await flow.handle(saveValues(key, 200_000));
  assert.deepEqual(failed.saved, { state: "set", tokens: 96_000 });
  assert.match(failed.problem, /Could not save context size/i);
  const failedView = decorateContextEditorView(failed);
  assert.ok(failedView !== null);
  assert.equal(failedView.announcement, failed.problem);
  file.failReplace = false;

  // Later lose the report in a fresh flow: stored 96000 survives, no second prompt.
  const lostFlow = createContextPromptFlow(openContextSizes(file));
  const lost = await lostFlow.open({
    key,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
  });
  assert.deepEqual(lost.saved, { state: "set", tokens: 96_000 });
  assert.deepEqual(lost.chosen, { tokens: 96_000, estimate: true });
  assert.equal(lost.shouldPrompt, false);
  assert.equal(lost.view, null);
  assert.equal(decorateContextEditorView(lost), null);

  const lostExp = explainContextAnswerReportDifference(lost);
  assert.equal(lostExp.status, "saved-only");
  assert.equal(lostExp.differsFromSaved, false);
  assert.equal(lostExp.comparedToSaved, false);
  assert.equal(lostExp.savedTokens, 96_000);
  assert.equal(lostExp.usedSource, "saved-answer");
  assert.equal(lostExp.usedTokens, 96_000);
  assert.equal(lostExp.estimate, true);
  assert.equal(lostExp.freeSpaceLabel, "Free space: 96000 tokens (estimate)");
});
