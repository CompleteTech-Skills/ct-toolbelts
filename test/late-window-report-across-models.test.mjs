import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { explainContextAnswerCrossModelImpact } from "../packages/picker/src/context-answer-cross-model-impact.ts";
import { summarizeLateReportEdit } from "../packages/picker/src/context-editor-late-report-review.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function memoryFile(initial) {
  let content = initial;
  let writes = 0;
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
      writes += 1;
    },
  };
}

function seeded(entries) {
  const map = {};
  for (const [key, value] of entries) {
    map[JSON.stringify([key.agent, key.model])] = value;
  }
  return JSON.stringify(map);
}

const noReport = { totalWindow: null, freeSpace: null };
const items = [{ kind: "skill", tokens: 9_800 }];

test("distinguishes equal numeric windows from different sources across two models", async () => {
  const firstKey = { agent: "codex", model: "model-alpha" };
  const secondKey = { agent: "claude", model: "model-beta" };
  const file = memoryFile(
    seeded([
      [firstKey, 100_000],
      [secondKey, 100_000],
    ]),
  );
  const flow = createContextPromptFlow(openContextSizes(file));
  const report = { totalWindow: 100_000, freeSpace: null };

  const editing = await flow.edit({
    key: firstKey,
    report,
    personPresent: true,
  });
  const summary = summarizeLateReportEdit({
    state: editing,
    draft: "120000",
    previousReport: noReport,
  });

  assert.equal(summary.agent, firstKey.agent);
  assert.equal(summary.model, firstKey.model);
  assert.equal(summary.reportStatus, "arrived");
  assert.equal(summary.draftText, "120000");
  assert.equal(summary.draftStatus, "candidate");
  assert.equal(summary.savedFallbackLabel, "100000 tokens (estimate)");
  assert.equal(summary.reportedWindowLabel, "100000 tokens");
  assert.equal(summary.reportedFreeSpaceLabel, "Not reported");
  assert.equal(
    summary.appliesNow,
    "Applies now: reported total window (100000 tokens).",
  );
  assert.match(
    summary.ifReportingStops,
    /saved fallback \(100000 tokens, estimate\) would apply for codex \/ model-alpha/,
  );
  assert.equal(summary.freeSpaceLabel, "Free space: 100000 tokens");

  const secondState = await flow.open({
    key: secondKey,
    report: noReport,
    personPresent: true,
  });
  assert.equal(secondState.shouldPrompt, false);
  assert.equal(secondState.view, null);
  assert.deepEqual(secondState.saved, { state: "set", tokens: 100_000 });
  assert.equal(secondState.estimate, true);
  assert.equal(
    secondState.freeSpaceLabel,
    "Free space: 100000 tokens (estimate)",
  );

  const impact = explainContextAnswerCrossModelImpact({
    current: {
      key: editing.key,
      savedWindow: editing.saved.state === "set" ? editing.saved.tokens : 0,
      reportedWindow: editing.report.totalWindow,
    },
    reference: {
      key: secondState.key,
      savedWindow:
        secondState.saved.state === "set" ? secondState.saved.tokens : null,
    },
    items,
  });
  const html = renderNodes(impact.nodes);

  assert.equal(impact.available, true);
  assert.equal(impact.current.window, 100_000);
  assert.equal(impact.current.windowSource, "agent-reported");
  assert.equal(impact.reference?.window, 100_000);
  assert.equal(impact.reference?.windowSource, "saved-answer");
  assert.equal(impact.current.level, "warning");
  assert.equal(impact.reference?.level, "warning");
  assert.equal(impact.activeSavedWindow, 100_000);
  assert.match(impact.levelChange, /stays Warning/i);
  assert.match(
    impact.details[0],
    /codex \/ model-alpha: 100000 tokens \(agent reported; takes precedence\)/,
  );
  assert.match(
    impact.details[1],
    /claude \/ model-beta: 100000 tokens \(saved answer, estimate\)/,
  );
  assert.match(html, /data-comparison-available="true"/);
  assert.match(
    html,
    /remains 100000 tokens for codex \/ model-alpha; this comparison does not copy settings/,
  );
  assert.equal(file.writes, 0);
});

test("compares a late different window while the other model retains its saved answer without re-prompting", async () => {
  const firstKey = { agent: "codex", model: "model-alpha" };
  const secondKey = { agent: "claude", model: "model-beta" };
  const file = memoryFile(
    seeded([
      [firstKey, 100_000],
      [secondKey, 100_000],
    ]),
  );
  const flow = createContextPromptFlow(openContextSizes(file));
  const lateReport = { totalWindow: 100_300, freeSpace: null };

  const editing = await flow.edit({
    key: firstKey,
    report: lateReport,
    personPresent: true,
  });
  const summary = summarizeLateReportEdit({
    state: editing,
    draft: "95000",
    previousReport: noReport,
  });

  assert.equal(summary.reportStatus, "arrived");
  assert.equal(summary.reportedWindowLabel, "100300 tokens");
  assert.equal(summary.savedFallbackLabel, "100000 tokens (estimate)");
  assert.equal(
    summary.appliesNow,
    "Applies now: reported total window (100300 tokens).",
  );
  assert.match(
    summary.ifReportingStops,
    /saved fallback \(100000 tokens, estimate\) would apply for codex \/ model-alpha/,
  );

  const impact = explainContextAnswerCrossModelImpact({
    current: {
      key: editing.key,
      savedWindow: editing.saved.state === "set" ? editing.saved.tokens : 0,
      reportedWindow: editing.report.totalWindow,
    },
    reference: {
      key: secondKey,
      savedWindow: 100_000,
    },
    items,
  });

  assert.equal(impact.available, true);
  assert.equal(impact.current.window, 100_300);
  assert.equal(impact.current.windowSource, "agent-reported");
  assert.equal(impact.current.score.display, "24.9");
  assert.equal(impact.current.level, "good");
  assert.equal(impact.reference?.window, 100_000);
  assert.equal(impact.reference?.windowSource, "saved-answer");
  assert.equal(impact.reference?.score.display, "25");
  assert.equal(impact.reference?.level, "warning");
  assert.equal(impact.activeSavedWindow, 100_000);
  assert.match(
    impact.levelChange,
    /Warning level changes from Good for model-alpha to Warning for model-beta/,
  );

  const returned = await flow.open({
    key: secondKey,
    report: noReport,
    personPresent: true,
  });
  assert.equal(returned.shouldPrompt, false);
  assert.equal(returned.view, null);
  assert.deepEqual(returned.saved, { state: "set", tokens: 100_000 });
  assert.equal(returned.estimate, true);
  assert.equal(returned.freeSpaceLabel, "Free space: 100000 tokens (estimate)");
  assert.equal(file.writes, 0);
});

test("keeps a free-space-only report separate from total windows and flags unavailable comparisons", async () => {
  const firstKey = { agent: "codex", model: "model-alpha" };
  const secondKey = { agent: "claude", model: "model-beta" };
  const file = memoryFile(
    seeded([
      [firstKey, 100_000],
      [secondKey, 128_000],
    ]),
  );
  const flow = createContextPromptFlow(openContextSizes(file));
  const freeSpaceOnly = { totalWindow: null, freeSpace: 32_000 };

  const sessionStartEdit = await flow.edit({
    key: firstKey,
    report: freeSpaceOnly,
    personPresent: true,
  });
  const startSummary = summarizeLateReportEdit({
    state: sessionStartEdit,
    draft: "80000",
  });

  assert.equal(startSummary.reportStatus, "free-space-only");
  assert.equal(startSummary.reportedWindowLabel, "Not reported");
  assert.equal(startSummary.reportedFreeSpaceLabel, "Free space: 32000 tokens");
  assert.equal(
    startSummary.appliesNow,
    "Applies now: saved fallback (100000 tokens, estimate).",
  );
  assert.match(
    startSummary.ifReportingStops,
    /saved fallback \(100000 tokens, estimate\) would apply for codex \/ model-alpha/,
  );

  const impactWithSavedRef = explainContextAnswerCrossModelImpact({
    current: {
      key: sessionStartEdit.key,
      savedWindow:
        sessionStartEdit.saved.state === "set"
          ? sessionStartEdit.saved.tokens
          : 0,
      reportedWindow: sessionStartEdit.report.totalWindow,
    },
    reference: {
      key: secondKey,
      savedWindow: 128_000,
    },
    items,
  });

  assert.equal(impactWithSavedRef.available, true);
  assert.equal(impactWithSavedRef.current.window, 100_000);
  assert.equal(impactWithSavedRef.current.windowSource, "saved-answer");
  assert.equal(impactWithSavedRef.reference?.window, 128_000);
  assert.equal(impactWithSavedRef.activeSavedWindow, 100_000);

  const midSessionEdit = await flow.edit({
    key: firstKey,
    report: freeSpaceOnly,
    personPresent: true,
    phase: "mid-session",
  });
  const midSummary = summarizeLateReportEdit({
    state: midSessionEdit,
    draft: "80000",
  });

  assert.equal(midSummary.reportStatus, "free-space-only");
  assert.equal(
    midSummary.appliesNow,
    "Applies now: reported free space (32000 tokens).",
  );
  assert.match(
    midSummary.ifReportingStops,
    /saved fallback \(100000 tokens, estimate\) would apply for codex \/ model-alpha/,
  );

  const returned = await flow.open({
    key: secondKey,
    report: noReport,
    personPresent: true,
  });
  assert.equal(returned.shouldPrompt, false);
  assert.equal(returned.view, null);
  assert.deepEqual(returned.saved, { state: "set", tokens: 128_000 });
  assert.equal(returned.estimate, true);
  assert.equal(returned.freeSpaceLabel, "Free space: 128000 tokens (estimate)");
  assert.equal(file.writes, 0);
});

test("falls back to the saved window when a report disappears mid-edit and leaves the other model intact", async () => {
  const firstKey = { agent: "codex", model: "model-alpha" };
  const secondKey = { agent: "claude", model: "model-beta" };
  const file = memoryFile(
    seeded([
      [firstKey, 100_000],
      [secondKey, 100_300],
    ]),
  );
  const flow = createContextPromptFlow(openContextSizes(file));
  const arrivedReport = { totalWindow: 128_000, freeSpace: null };
  const draft = "110000";

  const arrivedState = await flow.edit({
    key: firstKey,
    report: arrivedReport,
    personPresent: true,
  });
  const arrivedSummary = summarizeLateReportEdit({
    state: arrivedState,
    draft,
    previousReport: noReport,
  });
  assert.equal(arrivedSummary.reportStatus, "arrived");
  assert.equal(
    arrivedSummary.appliesNow,
    "Applies now: reported total window (128000 tokens).",
  );

  const arrivedImpact = explainContextAnswerCrossModelImpact({
    current: {
      key: arrivedState.key,
      savedWindow:
        arrivedState.saved.state === "set" ? arrivedState.saved.tokens : 0,
      reportedWindow: arrivedState.report.totalWindow,
    },
    reference: {
      key: secondKey,
      savedWindow: 100_300,
    },
    items,
  });
  assert.equal(arrivedImpact.current.window, 128_000);
  assert.equal(arrivedImpact.current.windowSource, "agent-reported");

  const disappearedState = await flow.edit({
    key: firstKey,
    report: noReport,
    personPresent: true,
  });
  const disappearedSummary = summarizeLateReportEdit({
    state: disappearedState,
    draft,
    previousReport: arrivedReport,
  });
  assert.equal(disappearedSummary.reportStatus, "disappeared");
  assert.equal(disappearedSummary.draftText, draft);
  assert.equal(disappearedSummary.draftStatus, "candidate");
  assert.equal(disappearedSummary.reportedWindowLabel, "Not reported");
  assert.equal(
    disappearedSummary.savedFallbackLabel,
    "100000 tokens (estimate)",
  );
  assert.equal(
    disappearedSummary.appliesNow,
    "Applies now: saved fallback (100000 tokens, estimate).",
  );
  assert.match(
    disappearedSummary.ifReportingStops,
    /saved fallback \(100000 tokens, estimate\) would apply for codex \/ model-alpha/,
  );
  assert.equal(
    disappearedSummary.freeSpaceLabel,
    "Free space: 100000 tokens (estimate)",
  );

  const disappearedImpact = explainContextAnswerCrossModelImpact({
    current: {
      key: disappearedState.key,
      savedWindow:
        disappearedState.saved.state === "set"
          ? disappearedState.saved.tokens
          : 0,
      reportedWindow: disappearedState.report.totalWindow,
    },
    reference: {
      key: secondKey,
      savedWindow: 100_300,
    },
    items,
  });
  assert.equal(disappearedImpact.available, true);
  assert.equal(disappearedImpact.current.window, 100_000);
  assert.equal(disappearedImpact.current.windowSource, "saved-answer");
  assert.equal(disappearedImpact.current.level, "warning");
  assert.equal(disappearedImpact.reference?.window, 100_300);
  assert.equal(disappearedImpact.reference?.level, "good");
  assert.equal(disappearedImpact.activeSavedWindow, 100_000);

  const returned = await flow.open({
    key: secondKey,
    report: noReport,
    personPresent: true,
  });
  assert.equal(returned.shouldPrompt, false);
  assert.equal(returned.view, null);
  assert.deepEqual(returned.saved, { state: "set", tokens: 100_300 });
  assert.equal(returned.estimate, true);
  assert.equal(returned.freeSpaceLabel, "Free space: 100300 tokens (estimate)");
  assert.equal(file.writes, 0);
});

test("reports cross-model comparison unavailable when the second model was skipped", async () => {
  const firstKey = { agent: "codex", model: "model-alpha" };
  const secondKey = { agent: "claude", model: "model-beta" };
  const file = memoryFile(
    seeded([
      [firstKey, 100_000],
      [secondKey, "skipped"],
    ]),
  );
  const flow = createContextPromptFlow(openContextSizes(file));

  const editing = await flow.edit({
    key: firstKey,
    report: { totalWindow: 128_000, freeSpace: null },
    personPresent: true,
  });
  const secondState = await flow.open({
    key: secondKey,
    report: noReport,
    personPresent: true,
  });
  assert.equal(secondState.shouldPrompt, false);
  assert.equal(secondState.view, null);
  assert.deepEqual(secondState.saved, { state: "skipped" });

  const impact = explainContextAnswerCrossModelImpact({
    current: {
      key: editing.key,
      savedWindow: editing.saved.state === "set" ? editing.saved.tokens : 0,
      reportedWindow: editing.report.totalWindow,
    },
    reference: {
      key: secondState.key,
      savedWindow:
        secondState.saved.state === "set" ? secondState.saved.tokens : null,
    },
    items,
  });
  const html = renderNodes(impact.nodes);

  assert.equal(impact.available, false);
  assert.equal(impact.reference, null);
  assert.equal(impact.activeSavedWindow, 100_000);
  assert.match(impact.levelChange, /unavailable/i);
  assert.match(
    impact.headline,
    /Cross-model comparison unavailable; codex \/ model-alpha remains active/,
  );
  assert.match(html, /data-comparison-available="false"/);
  assert.match(html, /reference window unavailable/i);
  assert.equal(file.writes, 0);
});
