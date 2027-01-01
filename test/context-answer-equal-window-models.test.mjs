import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function fakeSettingsFile() {
  let content;
  let reads = 0;
  let writes = 0;

  return {
    get reads() {
      return reads;
    },
    get writes() {
      return writes;
    },
    openHandle() {
      return {
        async read() {
          reads += 1;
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

function reopenFlow(file) {
  const store = openContextSizes(file.openHandle());
  return { store, flow: createContextPromptFlow(store) };
}

function saveValues(key, tokens) {
  return {
    action: ["save-context-size"],
    agent: [key.agent],
    model: [key.model],
    tokens: [String(tokens)],
  };
}

const SHARED_WINDOW = 64_000;
const EDITED_WINDOW = 96_000;
const missingReport = { totalWindow: null, freeSpace: null };
const sharedWindowReport = { totalWindow: SHARED_WINDOW, freeSpace: null };

test("equal window sizes track question and estimate label by information source across reopened stores", async () => {
  const file = fakeSettingsFile();
  const manualKey = { agent: "codex", model: "equal-window-a" };
  const reportedKey = { agent: "codex", model: "equal-window-b" };

  // Supply manualKey explicitly while its report is missing.
  const firstSession = reopenFlow(file);
  const manualPrompt = await firstSession.flow.open({
    key: manualKey,
    report: missingReport,
    personPresent: true,
  });
  assert.deepEqual(manualPrompt.saved, { state: "unasked" });
  assert.equal(manualPrompt.shouldPrompt, true);
  assert.ok(manualPrompt.view !== null);
  const manualPromptHtml = renderNodes(manualPrompt.view.body);
  assert.match(manualPromptHtml, /name="tokens"/);
  assert.match(manualPromptHtml, /name="agent" value="codex"/);
  assert.match(manualPromptHtml, /name="model" value="equal-window-a"/);
  assert.equal(manualPrompt.chosen, null);
  assert.equal(manualPrompt.estimate, true);
  assert.equal(manualPrompt.freeSpaceLabel, "Free space not known");
  assert.deepEqual(manualPrompt.scoreInput, { items: [] });

  const manualSaved = await firstSession.flow.handle(
    saveValues(manualKey, SHARED_WINDOW),
  );
  assert.deepEqual(manualSaved.saved, { state: "set", tokens: SHARED_WINDOW });
  assert.deepEqual(manualSaved.chosen, {
    tokens: SHARED_WINDOW,
    estimate: true,
  });
  assert.equal(manualSaved.shouldPrompt, false);
  assert.equal(manualSaved.view, null);
  assert.equal(manualSaved.estimate, true);
  assert.equal(
    manualSaved.freeSpaceLabel,
    "Free space: 64000 tokens (estimate)",
  );
  assert.deepEqual(manualSaved.scoreInput, {
    items: [],
    totalContext: SHARED_WINDOW,
  });
  assert.equal(file.writes, 1);

  // Reopen and obtain the exact same window size for reportedKey from a report.
  const secondSession = reopenFlow(file);
  const reportedInitial = await secondSession.flow.open({
    key: reportedKey,
    report: sharedWindowReport,
    personPresent: true,
  });
  assert.deepEqual(reportedInitial.saved, { state: "unasked" });
  assert.deepEqual(reportedInitial.chosen, {
    tokens: SHARED_WINDOW,
    estimate: false,
  });
  assert.equal(reportedInitial.shouldPrompt, false);
  assert.equal(reportedInitial.view, null);
  assert.equal(reportedInitial.estimate, false);
  assert.equal(reportedInitial.freeSpaceLabel, "Free space: 64000 tokens");
  assert.deepEqual(reportedInitial.scoreInput, {
    items: [],
    totalContext: SHARED_WINDOW,
  });
  assert.equal(file.writes, 1);

  // Drop both reports, reopening the store between transitions.
  const droppedManualSession = reopenFlow(file);
  const manualDropped = await droppedManualSession.flow.open({
    key: manualKey,
    report: missingReport,
    personPresent: true,
  });
  assert.deepEqual(manualDropped.saved, {
    state: "set",
    tokens: SHARED_WINDOW,
  });
  assert.deepEqual(manualDropped.chosen, {
    tokens: SHARED_WINDOW,
    estimate: true,
  });
  assert.equal(manualDropped.shouldPrompt, false);
  assert.equal(manualDropped.view, null);
  assert.equal(manualDropped.estimate, true);
  assert.equal(
    manualDropped.freeSpaceLabel,
    "Free space: 64000 tokens (estimate)",
  );
  assert.deepEqual(manualDropped.scoreInput, {
    items: [],
    totalContext: SHARED_WINDOW,
  });

  const droppedReportedSession = reopenFlow(file);
  const reportedDropped = await droppedReportedSession.flow.open({
    key: reportedKey,
    report: missingReport,
    personPresent: true,
  });
  assert.deepEqual(reportedDropped.saved, { state: "unasked" });
  assert.equal(reportedDropped.shouldPrompt, true);
  assert.ok(reportedDropped.view !== null);
  const reportedPromptHtml = renderNodes(reportedDropped.view.body);
  assert.match(reportedPromptHtml, /name="tokens"/);
  assert.match(reportedPromptHtml, /name="model" value="equal-window-b"/);
  assert.equal(reportedDropped.chosen, null);
  assert.equal(reportedDropped.estimate, true);
  assert.equal(reportedDropped.freeSpaceLabel, "Free space not known");
  assert.deepEqual(reportedDropped.scoreInput, { items: [] });

  // Reopen and edit only manualKey's saved answer.
  const editSession = reopenFlow(file);
  const editingManual = await editSession.flow.edit({
    key: manualKey,
    report: missingReport,
    personPresent: true,
  });
  assert.ok(editingManual.view !== null);
  assert.match(renderNodes(editingManual.view.body), /value="64000"/);
  assert.equal(editingManual.estimate, true);
  assert.equal(
    editingManual.freeSpaceLabel,
    "Free space: 64000 tokens (estimate)",
  );

  const manualUpdated = await editSession.flow.handle(
    saveValues(manualKey, EDITED_WINDOW),
  );
  assert.deepEqual(manualUpdated.saved, {
    state: "set",
    tokens: EDITED_WINDOW,
  });
  assert.deepEqual(manualUpdated.chosen, {
    tokens: EDITED_WINDOW,
    estimate: true,
  });
  assert.equal(manualUpdated.shouldPrompt, false);
  assert.equal(manualUpdated.view, null);
  assert.equal(manualUpdated.estimate, true);
  assert.equal(
    manualUpdated.freeSpaceLabel,
    "Free space: 96000 tokens (estimate)",
  );
  assert.deepEqual(manualUpdated.scoreInput, {
    items: [],
    totalContext: EDITED_WINDOW,
  });
  assert.equal(file.writes, 2);

  // Return the original reports in reverse order (reportedKey first, manualKey second).
  const returnReportedSession = reopenFlow(file);
  const reportedReturned = await returnReportedSession.flow.open({
    key: reportedKey,
    report: sharedWindowReport,
    personPresent: true,
  });
  assert.deepEqual(reportedReturned.saved, { state: "unasked" });
  assert.deepEqual(reportedReturned.chosen, {
    tokens: SHARED_WINDOW,
    estimate: false,
  });
  assert.equal(reportedReturned.shouldPrompt, false);
  assert.equal(reportedReturned.view, null);
  assert.equal(reportedReturned.estimate, false);
  assert.equal(reportedReturned.freeSpaceLabel, "Free space: 64000 tokens");
  assert.deepEqual(reportedReturned.scoreInput, {
    items: [],
    totalContext: SHARED_WINDOW,
  });

  const returnManualSession = reopenFlow(file);
  const manualReturnedMissing = await returnManualSession.flow.open({
    key: manualKey,
    report: missingReport,
    personPresent: true,
  });
  assert.deepEqual(manualReturnedMissing.saved, {
    state: "set",
    tokens: EDITED_WINDOW,
  });
  assert.deepEqual(manualReturnedMissing.chosen, {
    tokens: EDITED_WINDOW,
    estimate: true,
  });
  assert.equal(manualReturnedMissing.shouldPrompt, false);
  assert.equal(manualReturnedMissing.view, null);
  assert.equal(manualReturnedMissing.estimate, true);
  assert.equal(
    manualReturnedMissing.freeSpaceLabel,
    "Free space: 96000 tokens (estimate)",
  );
  assert.deepEqual(manualReturnedMissing.scoreInput, {
    items: [],
    totalContext: EDITED_WINDOW,
  });

  // If the shared report also appears for manualKey, the report takes precedence
  // without the estimate label while preserving the edited manual answer underneath.
  const manualReportedSession = reopenFlow(file);
  const manualMeasured = await manualReportedSession.flow.open({
    key: manualKey,
    report: sharedWindowReport,
    personPresent: true,
  });
  assert.deepEqual(manualMeasured.saved, {
    state: "set",
    tokens: EDITED_WINDOW,
  });
  assert.deepEqual(manualMeasured.chosen, {
    tokens: SHARED_WINDOW,
    estimate: false,
  });
  assert.equal(manualMeasured.shouldPrompt, false);
  assert.equal(manualMeasured.view, null);
  assert.equal(manualMeasured.estimate, false);
  assert.equal(manualMeasured.freeSpaceLabel, "Free space: 64000 tokens");
  assert.deepEqual(manualMeasured.scoreInput, {
    items: [],
    totalContext: SHARED_WINDOW,
  });

  // Reopen once more and verify dropping both reports reflects each model's own source.
  const finalManualSession = reopenFlow(file);
  const finalManual = await finalManualSession.flow.open({
    key: manualKey,
    report: missingReport,
    personPresent: true,
  });
  assert.deepEqual(finalManual.saved, { state: "set", tokens: EDITED_WINDOW });
  assert.equal(finalManual.shouldPrompt, false);
  assert.equal(finalManual.estimate, true);
  assert.equal(
    finalManual.freeSpaceLabel,
    "Free space: 96000 tokens (estimate)",
  );

  const finalReportedSession = reopenFlow(file);
  const finalReported = await finalReportedSession.flow.open({
    key: reportedKey,
    report: missingReport,
    personPresent: true,
  });
  assert.deepEqual(finalReported.saved, { state: "unasked" });
  assert.equal(finalReported.shouldPrompt, true);
  assert.equal(finalReported.freeSpaceLabel, "Free space not known");
  assert.deepEqual(finalReported.scoreInput, { items: [] });
  assert.equal(file.writes, 2);
});

test("second agent sharing the same model label keeps independent prompt, report, and saved state", async () => {
  const file = fakeSettingsFile();
  const codexKey = { agent: "codex", model: "equal-window-shared" };
  const claudeKey = { agent: "claude-code", model: "equal-window-shared" };

  // Save a manual answer for codex only.
  const firstSession = reopenFlow(file);
  await firstSession.flow.open({
    key: codexKey,
    report: missingReport,
    personPresent: true,
  });
  const codexSaved = await firstSession.flow.handle(
    saveValues(codexKey, SHARED_WINDOW),
  );
  assert.deepEqual(codexSaved.saved, { state: "set", tokens: SHARED_WINDOW });
  assert.equal(
    codexSaved.freeSpaceLabel,
    "Free space: 64000 tokens (estimate)",
  );
  assert.equal(file.writes, 1);

  // Reopen for claude-code with the same model label: still unasked and prompted.
  const secondAgentSession = reopenFlow(file);
  const claudePrompt = await secondAgentSession.flow.open({
    key: claudeKey,
    report: missingReport,
    personPresent: true,
  });
  assert.deepEqual(claudePrompt.saved, { state: "unasked" });
  assert.equal(claudePrompt.shouldPrompt, true);
  assert.ok(claudePrompt.view !== null);
  const claudeHtml = renderNodes(claudePrompt.view.body);
  assert.match(claudeHtml, /name="agent" value="claude-code"/);
  assert.match(claudeHtml, /name="model" value="equal-window-shared"/);
  assert.equal(claudePrompt.freeSpaceLabel, "Free space not known");
  assert.deepEqual(claudePrompt.scoreInput, { items: [] });

  // Submitting an answer addressed to codex while claude-code is open is refused without writing.
  const rejected = await secondAgentSession.flow.handle(
    saveValues(codexKey, EDITED_WINDOW),
  );
  assert.equal(
    rejected.problem,
    "This answer does not match the displayed agent and model.",
  );
  assert.deepEqual(rejected.saved, { state: "unasked" });
  assert.equal(rejected.shouldPrompt, true);
  assert.equal(file.writes, 1);

  // Obtain the same window size from a report for claude-code; it is unestimated and unsaved.
  const claudeMeasuredSession = reopenFlow(file);
  const claudeMeasured = await claudeMeasuredSession.flow.open({
    key: claudeKey,
    report: sharedWindowReport,
    personPresent: true,
  });
  assert.deepEqual(claudeMeasured.saved, { state: "unasked" });
  assert.deepEqual(claudeMeasured.chosen, {
    tokens: SHARED_WINDOW,
    estimate: false,
  });
  assert.equal(claudeMeasured.shouldPrompt, false);
  assert.equal(claudeMeasured.estimate, false);
  assert.equal(claudeMeasured.freeSpaceLabel, "Free space: 64000 tokens");

  // Edit codex after reopening; claude-code still prompts once its report drops.
  const editCodexSession = reopenFlow(file);
  await editCodexSession.flow.edit({
    key: codexKey,
    report: missingReport,
    personPresent: true,
  });
  const codexUpdated = await editCodexSession.flow.handle(
    saveValues(codexKey, EDITED_WINDOW),
  );
  assert.deepEqual(codexUpdated.saved, { state: "set", tokens: EDITED_WINDOW });
  assert.equal(
    codexUpdated.freeSpaceLabel,
    "Free space: 96000 tokens (estimate)",
  );
  assert.equal(file.writes, 2);

  const verifyIsolation = reopenFlow(file);
  const claudeAfterDrop = await verifyIsolation.flow.open({
    key: claudeKey,
    report: missingReport,
    personPresent: true,
  });
  assert.deepEqual(claudeAfterDrop.saved, { state: "unasked" });
  assert.equal(claudeAfterDrop.shouldPrompt, true);
  assert.equal(claudeAfterDrop.freeSpaceLabel, "Free space not known");

  assert.deepEqual(await verifyIsolation.store.get(codexKey), {
    state: "set",
    tokens: EDITED_WINDOW,
  });
  assert.deepEqual(await verifyIsolation.store.get(claudeKey), {
    state: "unasked",
  });
});
