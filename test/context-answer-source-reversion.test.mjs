import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { createContextAnswerLostReport } from "../packages/picker/src/context-answer-lost-report.ts";
import {
  contextAnswerReportNodes,
  explainContextAnswerReportDifference,
} from "../packages/picker/src/context-answer-report-difference.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function settingsDouble() {
  let content;
  let writes = 0;
  return {
    get writes() {
      return writes;
    },
    openHandle() {
      return {
        async read() {
          return content;
        },
        async replace(next) {
          content = next;
          writes += 1;
        },
      };
    },
  };
}

function openFlow(settings) {
  const flow = createContextPromptFlow(openContextSizes(settings.openHandle()));
  return { flow, lostReport: createContextAnswerLostReport(flow) };
}

function saveValues(key, tokens) {
  return {
    action: ["save-context-size"],
    agent: [key.agent],
    model: [key.model],
    tokens: [String(tokens)],
  };
}

const noReport = { totalWindow: null, freeSpace: null };

test("saved context answer remains the estimated fallback across report reversion", async () => {
  const settings = settingsDouble();
  const key = { agent: "codex", model: "reversion-model" };
  const otherKey = { agent: "codex", model: "other-model" };
  const reportedSnapshot = { totalWindow: 96_000, freeSpace: null };

  // Save an initial answer and a separate answer for another model.
  const initial = openFlow(settings);
  const firstQuestion = await initial.flow.open({
    key,
    report: structuredClone(noReport),
    personPresent: true,
  });
  assert.equal(firstQuestion.shouldPrompt, true);
  const saved = await initial.flow.handle(saveValues(key, 64_000));
  assert.deepEqual(saved.saved, { state: "set", tokens: 64_000 });
  assert.deepEqual(saved.chosen, { tokens: 64_000, estimate: true });
  assert.equal(saved.freeSpaceLabel, "Free space: 64000 tokens (estimate)");
  const otherSaved = await initial.flow.open({
    key: otherKey,
    report: structuredClone(noReport),
    personPresent: true,
  });
  assert.equal(otherSaved.shouldPrompt, true);
  const otherAnswer = await initial.flow.handle(saveValues(otherKey, 32_000));
  assert.deepEqual(otherAnswer.saved, { state: "set", tokens: 32_000 });

  // A distinct report snapshot takes precedence; the difference view displays
  // its current value and the saved value that will be used if reporting ends.
  const firstReportedSnapshot = structuredClone(reportedSnapshot);
  const duringReport = openFlow(settings);
  const reported = await duringReport.flow.open({
    key,
    report: firstReportedSnapshot,
    personPresent: true,
  });
  firstReportedSnapshot.totalWindow = 111_000;
  assert.deepEqual(reported.saved, { state: "set", tokens: 64_000 });
  assert.deepEqual(reported.chosen, { tokens: 96_000, estimate: false });
  assert.equal(reported.shouldPrompt, false);
  assert.equal(reported.freeSpaceLabel, "Free space: 96000 tokens");
  const reportedExplanation = explainContextAnswerReportDifference(reported);
  assert.equal(reportedExplanation.reportedTotalWindow, 96_000);
  assert.equal(reportedExplanation.savedTokens, 64_000);
  assert.equal(reportedExplanation.usedSource, "reported-total-window");
  assert.match(renderNodes(contextAnswerReportNodes(reported)), /96000 tokens/);
  assert.match(renderNodes(contextAnswerReportNodes(reported)), /64000 tokens/);
  assert.equal(duringReport.lostReport.update(reported), null);

  // Edit the saved answer while the report is active, matching the report's
  // number. Source labels still distinguish the report from the estimate.
  const editing = await duringReport.flow.edit({
    key,
    report: structuredClone(reportedSnapshot),
    personPresent: true,
  });
  assert.deepEqual(editing.chosen, { tokens: 96_000, estimate: false });
  assert.equal(editing.saved.tokens, 64_000);
  const edited = await duringReport.flow.handle(saveValues(key, 96_000));
  assert.deepEqual(edited.saved, { state: "set", tokens: 96_000 });
  assert.deepEqual(edited.chosen, { tokens: 96_000, estimate: false });
  const equalExplanation = explainContextAnswerReportDifference(edited);
  assert.equal(equalExplanation.status, "matches");
  assert.equal(equalExplanation.usedSource, "reported-total-window");
  assert.equal(equalExplanation.estimate, false);

  // First outage falls back to the edited answer and reports it as an estimate.
  const firstOutage = openFlow(settings);
  const missingFirst = await firstOutage.flow.open({
    key,
    report: structuredClone(noReport),
    personPresent: true,
  });
  assert.deepEqual(missingFirst.saved, { state: "set", tokens: 96_000 });
  assert.deepEqual(missingFirst.chosen, { tokens: 96_000, estimate: true });
  assert.equal(missingFirst.shouldPrompt, false);
  assert.equal(
    missingFirst.freeSpaceLabel,
    "Free space: 96000 tokens (estimate)",
  );
  firstOutage.lostReport.update(reported);
  assert.match(
    firstOutage.lostReport.update(missingFirst).message,
    /saved estimate of 96000 tokens/,
  );

  // Reporting returns and is lost a second time. The person’s latest answer
  // survives both transitions and reopening the settings store.
  const restored = openFlow(settings);
  const secondReported = await restored.flow.open({
    key,
    report: structuredClone(reportedSnapshot),
    personPresent: true,
  });
  assert.deepEqual(secondReported.chosen, { tokens: 96_000, estimate: false });
  assert.equal(restored.lostReport.update(secondReported), null);

  const secondOutage = openFlow(settings);
  const missingSecond = await secondOutage.flow.open({
    key,
    report: structuredClone(noReport),
    personPresent: true,
  });
  assert.deepEqual(missingSecond.saved, { state: "set", tokens: 96_000 });
  assert.deepEqual(missingSecond.chosen, { tokens: 96_000, estimate: true });
  assert.equal(missingSecond.shouldPrompt, false);
  secondOutage.lostReport.update(secondReported);
  assert.match(
    secondOutage.lostReport.update(missingSecond).message,
    /saved estimate of 96000 tokens/,
  );

  const reopened = openFlow(settings);
  const latest = await reopened.flow.open({
    key,
    report: structuredClone(noReport),
    personPresent: true,
  });
  assert.deepEqual(latest.saved, { state: "set", tokens: 96_000 });
  assert.deepEqual(latest.chosen, { tokens: 96_000, estimate: true });
  assert.equal(latest.shouldPrompt, false);
  assert.equal(latest.view, null);
  const other = await reopened.flow.open({
    key: otherKey,
    report: structuredClone(noReport),
    personPresent: true,
  });
  assert.deepEqual(other.saved, { state: "set", tokens: 32_000 });
  assert.deepEqual(other.chosen, { tokens: 32_000, estimate: true });
  assert.equal(other.shouldPrompt, false);
  assert.equal(settings.writes, 3);
});
