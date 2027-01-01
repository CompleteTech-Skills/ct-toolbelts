import assert from "node:assert/strict";
import test from "node:test";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function fakeAnswerStore() {
  const entries = new Map();
  const writes = [];
  const keyOf = (key) => JSON.stringify([key.agent, key.model]);
  const clone = (answer) =>
    answer === undefined
      ? { state: "unasked" }
      : answer.state === "set"
        ? { state: "set", tokens: answer.tokens }
        : { state: "skipped" };

  return {
    writes,
    async get(key) {
      return clone(entries.get(keyOf(key)));
    },
    async set(key, tokens) {
      entries.set(keyOf(key), { state: "set", tokens });
      writes.push({ op: "set", key: { ...key }, tokens });
    },
    async skip(key) {
      entries.set(keyOf(key), { state: "skipped" });
      writes.push({ op: "skip", key: { ...key } });
    },
    async setIfSkipped(key, tokens) {
      if (entries.get(keyOf(key))?.state !== "skipped") return false;
      entries.set(keyOf(key), { state: "set", tokens });
      writes.push({ op: "setIfSkipped", key: { ...key }, tokens });
      return true;
    },
    async skipIfSkipped(key) {
      if (entries.get(keyOf(key))?.state !== "skipped") return false;
      entries.set(keyOf(key), { state: "skipped" });
      writes.push({ op: "skipIfSkipped", key: { ...key } });
      return true;
    },
    async setIfUnasked(key, tokens) {
      if (entries.has(keyOf(key))) return false;
      entries.set(keyOf(key), { state: "set", tokens });
      writes.push({ op: "setIfUnasked", key: { ...key }, tokens });
      return true;
    },
    async skipIfUnasked(key) {
      if (entries.has(keyOf(key))) return false;
      entries.set(keyOf(key), { state: "skipped" });
      writes.push({ op: "skipIfUnasked", key: { ...key } });
      return true;
    },
  };
}

const missingReport = { totalWindow: null, freeSpace: null };

function req(key, report = missingReport, extra = {}) {
  return {
    key: { agent: key.agent, model: key.model },
    report: { ...report },
    personPresent: true,
    ...extra,
  };
}

function saveValues(key, tokens, editId) {
  return {
    action: ["save-context-size"],
    agent: [key.agent],
    model: [key.model],
    tokens: [String(tokens)],
    ...(editId === undefined ? {} : { editId: [editId] }),
  };
}

function skipValues(key, editId) {
  return {
    action: ["skip-context-size"],
    agent: [key.agent],
    model: [key.model],
    ...(editId === undefined ? {} : { editId: [editId] }),
  };
}

function cancelValues(key, editId) {
  return {
    action: ["cancel-context-size"],
    agent: [key.agent],
    model: [key.model],
    ...(editId === undefined ? {} : { editId: [editId] }),
  };
}

function assertPromptIdentity(state, key) {
  assert.ok(state.view !== null);
  const html = renderNodes(state.view.body);
  assert.match(html, new RegExp(`name="agent" value="${key.agent}"`));
  assert.match(html, new RegExp(`name="model" value="${key.model}"`));
  return html;
}

test("same model across two agents: skip/answer, reports appear and vanish in reverse order, and cross-pair edits stay isolated", async () => {
  const store = fakeAnswerStore();
  const alpha = { agent: "agent-alpha", model: "shared-model" };
  const beta = { agent: "agent-beta", model: "shared-model" };

  // 1. Both start unasked with no report; each pair prompts for itself.
  const alphaFlow = createContextPromptFlow(store);
  const betaFlow = createContextPromptFlow(store);

  const alphaOpen = await alphaFlow.open(req(alpha));
  assert.equal(alphaOpen.shouldPrompt, true);
  assert.deepEqual(alphaOpen.saved, { state: "unasked" });
  assert.equal(alphaOpen.chosen, null);
  assert.equal(alphaOpen.context.available.basis, "unknown");
  assert.equal(alphaOpen.context.available.tokens, null);
  assert.equal(alphaOpen.estimate, true);
  assert.equal(alphaOpen.freeSpaceLabel, "Free space not known");
  assertPromptIdentity(alphaOpen, alpha);

  const betaOpen = await betaFlow.open(req(beta));
  assert.equal(betaOpen.shouldPrompt, true);
  assert.deepEqual(betaOpen.saved, { state: "unasked" });
  assert.equal(betaOpen.chosen, null);
  assert.equal(betaOpen.context.available.basis, "unknown");
  assert.equal(betaOpen.estimate, true);
  assert.equal(betaOpen.freeSpaceLabel, "Free space not known");
  assertPromptIdentity(betaOpen, beta);

  // Skip alpha while beta's first-question preview is still open.
  const alphaSkipped = await alphaFlow.handle(skipValues(alpha));
  assert.equal(alphaSkipped.problem, null);
  assert.deepEqual(alphaSkipped.saved, { state: "skipped" });
  assert.equal(alphaSkipped.shouldPrompt, false);
  assert.equal(alphaSkipped.view, null);
  assert.equal(alphaSkipped.context.available.basis, "unknown");
  assert.equal(alphaSkipped.estimate, true);
  assert.equal(alphaSkipped.freeSpaceLabel, "Free space not known");

  // Beta's preview must reject alpha's key without changing either entry.
  const writesBeforeWrongPair = store.writes.length;
  const wrongKeyOnBeta = await betaFlow.handle(saveValues(alpha, 99_000));
  assert.match(wrongKeyOnBeta.problem ?? "", /does not match/i);
  assert.deepEqual(wrongKeyOnBeta.key, beta);
  assert.deepEqual(wrongKeyOnBeta.saved, { state: "unasked" });
  assert.equal(store.writes.length, writesBeforeWrongPair);

  // Answer beta with a synthetic context size.
  const betaAnswered = await betaFlow.handle(saveValues(beta, 128_000));
  assert.equal(betaAnswered.problem, null);
  assert.deepEqual(betaAnswered.saved, { state: "set", tokens: 128_000 });
  assert.deepEqual(betaAnswered.chosen, { tokens: 128_000, estimate: true });
  assert.equal(betaAnswered.userSetting, 128_000);
  assert.equal(betaAnswered.shouldPrompt, false);
  assert.equal(betaAnswered.view, null);
  assert.equal(betaAnswered.context.available.basis, "user-setting");
  assert.equal(betaAnswered.context.available.tokens, 128_000);
  assert.equal(betaAnswered.context.available.estimate, true);
  assert.equal(betaAnswered.estimate, true);
  assert.equal(
    betaAnswered.freeSpaceLabel,
    "Free space: 128000 tokens (estimate)",
  );

  // 2. Introduce reports temporarily supplying context: alpha first, then beta.
  const alphaWithReport = alphaFlow.refresh(
    req(alpha, { totalWindow: 200_000, freeSpace: null }),
  );
  assert.equal(alphaWithReport.shouldPrompt, false);
  assert.equal(alphaWithReport.view, null);
  assert.deepEqual(alphaWithReport.saved, { state: "skipped" });
  assert.deepEqual(alphaWithReport.chosen, {
    tokens: 200_000,
    estimate: false,
  });
  assert.equal(alphaWithReport.context.available.basis, "total-window");
  assert.equal(alphaWithReport.context.available.tokens, 200_000);
  assert.equal(alphaWithReport.context.available.estimate, false);
  assert.equal(alphaWithReport.estimate, false);
  assert.equal(alphaWithReport.freeSpaceLabel, "Free space: 200000 tokens");

  const betaWithReport = betaFlow.refresh(
    req(beta, { totalWindow: 256_000, freeSpace: null }),
  );
  assert.equal(betaWithReport.shouldPrompt, false);
  assert.equal(betaWithReport.view, null);
  assert.deepEqual(betaWithReport.saved, { state: "set", tokens: 128_000 });
  assert.deepEqual(betaWithReport.chosen, {
    tokens: 256_000,
    estimate: false,
  });
  assert.equal(betaWithReport.context.available.basis, "total-window");
  assert.equal(betaWithReport.context.available.tokens, 256_000);
  assert.equal(betaWithReport.context.available.estimate, false);
  assert.equal(betaWithReport.estimate, false);
  assert.equal(betaWithReport.freeSpaceLabel, "Free space: 256000 tokens");

  // 3. Reports disappear in reverse order: beta first, then alpha.
  const betaReportLost = betaFlow.refresh(req(beta, missingReport));
  assert.equal(betaReportLost.shouldPrompt, false);
  assert.equal(betaReportLost.view, null);
  assert.deepEqual(betaReportLost.saved, { state: "set", tokens: 128_000 });
  assert.deepEqual(betaReportLost.chosen, { tokens: 128_000, estimate: true });
  assert.equal(betaReportLost.context.available.basis, "user-setting");
  assert.equal(betaReportLost.context.available.tokens, 128_000);
  assert.equal(betaReportLost.context.available.estimate, true);
  assert.equal(betaReportLost.estimate, true);
  assert.equal(
    betaReportLost.freeSpaceLabel,
    "Free space: 128000 tokens (estimate)",
  );

  // While beta has lost its report, alpha still uses its reported window.
  const alphaStillReported = alphaFlow.refresh(
    req(alpha, { totalWindow: 200_000, freeSpace: null }),
  );
  assert.equal(alphaStillReported.context.available.basis, "total-window");
  assert.equal(alphaStillReported.context.available.tokens, 200_000);
  assert.equal(alphaStillReported.estimate, false);
  assert.equal(alphaStillReported.freeSpaceLabel, "Free space: 200000 tokens");

  // Now alpha loses its report too; skipping still suppresses the question.
  const alphaReportLost = alphaFlow.refresh(req(alpha, missingReport));
  assert.equal(alphaReportLost.shouldPrompt, false);
  assert.equal(alphaReportLost.view, null);
  assert.deepEqual(alphaReportLost.saved, { state: "skipped" });
  assert.equal(alphaReportLost.chosen, null);
  assert.equal(alphaReportLost.context.available.basis, "unknown");
  assert.equal(alphaReportLost.context.available.tokens, null);
  assert.equal(alphaReportLost.estimate, true);
  assert.equal(alphaReportLost.freeSpaceLabel, "Free space not known");

  // 4. Reopen both pairs in fresh flows and edit each while the other preview is open.
  const reopenedAlpha = createContextPromptFlow(store);
  const reopenedBeta = createContextPromptFlow(store);

  const alphaReopenState = await reopenedAlpha.open(req(alpha));
  assert.equal(alphaReopenState.shouldPrompt, false);
  assert.equal(alphaReopenState.view, null);
  assert.deepEqual(alphaReopenState.saved, { state: "skipped" });
  assert.equal(alphaReopenState.freeSpaceLabel, "Free space not known");

  const betaReopenState = await reopenedBeta.open(req(beta));
  assert.equal(betaReopenState.shouldPrompt, false);
  assert.equal(betaReopenState.view, null);
  assert.deepEqual(betaReopenState.saved, { state: "set", tokens: 128_000 });
  assert.equal(
    betaReopenState.freeSpaceLabel,
    "Free space: 128000 tokens (estimate)",
  );

  // Open beta's edit preview and leave it outstanding while editing alpha.
  const betaEditPreview = await reopenedBeta.edit(req(beta));
  assert.equal(betaEditPreview.shouldPrompt, false);
  assert.ok(betaEditPreview.view?.editId);
  const betaEditHtml = assertPromptIdentity(betaEditPreview, beta);
  assert.match(betaEditHtml, /value="128000"/);
  assert.equal(
    betaEditPreview.freeSpaceLabel,
    "Free space: 128000 tokens (estimate)",
  );

  // Edit alpha from skipped to a saved estimate while beta's preview stays open.
  const alphaEditPreview = await reopenedAlpha.edit(req(alpha));
  assert.equal(alphaEditPreview.shouldPrompt, false);
  assert.ok(alphaEditPreview.view?.editId);
  const alphaEditHtml = assertPromptIdentity(alphaEditPreview, alpha);
  assert.match(alphaEditHtml, /chose not to set a context size/i);

  const alphaEdited = await reopenedAlpha.handle(
    saveValues(alpha, 64_000, alphaEditPreview.view.editId),
  );
  assert.equal(alphaEdited.problem, null);
  assert.deepEqual(alphaEdited.saved, { state: "set", tokens: 64_000 });
  assert.deepEqual(alphaEdited.chosen, { tokens: 64_000, estimate: true });
  assert.equal(alphaEdited.context.available.basis, "user-setting");
  assert.equal(alphaEdited.estimate, true);
  assert.equal(
    alphaEdited.freeSpaceLabel,
    "Free space: 64000 tokens (estimate)",
  );
  assert.equal(alphaEdited.view, null);

  // Verify beta's still-open preview cannot be submitted with alpha's editId or key.
  const writesBeforeWrongEdit = store.writes.length;
  const wrongEditOnBeta = await reopenedBeta.handle(
    saveValues(beta, 50_000, alphaEditPreview.view.editId),
  );
  assert.match(wrongEditOnBeta.problem ?? "", /does not match/i);
  assert.equal(store.writes.length, writesBeforeWrongEdit);

  // Open a new edit preview on alpha, leave it open, and save beta's edit.
  const alphaSecondPreview = await reopenedAlpha.edit(req(alpha));
  assert.ok(alphaSecondPreview.view?.editId);
  assert.match(renderNodes(alphaSecondPreview.view.body), /value="64000"/);

  const betaEdited = await reopenedBeta.handle(
    saveValues(beta, 96_000, betaEditPreview.view.editId),
  );
  assert.equal(betaEdited.problem, null);
  assert.deepEqual(betaEdited.saved, { state: "set", tokens: 96_000 });
  assert.equal(betaEdited.context.available.basis, "user-setting");
  assert.equal(betaEdited.estimate, true);
  assert.equal(
    betaEdited.freeSpaceLabel,
    "Free space: 96000 tokens (estimate)",
  );
  assert.equal(betaEdited.view, null);

  // Cancelling alpha's outstanding edit preview keeps alpha's saved estimate intact.
  const alphaCancelled = await reopenedAlpha.handle(
    cancelValues(alpha, alphaSecondPreview.view.editId),
  );
  assert.equal(alphaCancelled.cancelled, true);
  assert.equal(alphaCancelled.problem, null);
  assert.deepEqual(alphaCancelled.saved, { state: "set", tokens: 64_000 });
  assert.equal(
    alphaCancelled.freeSpaceLabel,
    "Free space: 64000 tokens (estimate)",
  );

  assert.deepEqual(await store.get(alpha), { state: "set", tokens: 64_000 });
  assert.deepEqual(await store.get(beta), { state: "set", tokens: 96_000 });
});

test("new model in one agent still prompts independently and does not disturb the existing model", async () => {
  const store = fakeAnswerStore();
  const existingModel = { agent: "agent-alpha", model: "model-v1" };
  const newModel = { agent: "agent-alpha", model: "model-v2" };

  // Seed existing model as skipped, then temporarily reported, then report lost.
  const existingFlow = createContextPromptFlow(store);
  await existingFlow.open(req(existingModel));
  const existingSkipped = await existingFlow.handle(skipValues(existingModel));
  assert.deepEqual(existingSkipped.saved, { state: "skipped" });

  // Introducing a new model in the same agent must ask once.
  const newModelFlow = createContextPromptFlow(store);
  const newModelOpen = await newModelFlow.open(req(newModel));
  assert.equal(newModelOpen.shouldPrompt, true);
  assert.deepEqual(newModelOpen.saved, { state: "unasked" });
  assert.equal(newModelOpen.context.available.basis, "unknown");
  assert.equal(newModelOpen.estimate, true);
  assert.equal(newModelOpen.freeSpaceLabel, "Free space not known");
  assertPromptIdentity(newModelOpen, newModel);

  // A temporary report on the existing model does not suppress the new model's prompt.
  const existingReported = existingFlow.refresh(
    req(existingModel, { totalWindow: 150_000, freeSpace: null }),
  );
  assert.equal(existingReported.shouldPrompt, false);
  assert.equal(existingReported.context.available.basis, "total-window");
  assert.equal(existingReported.estimate, false);
  assert.equal(existingReported.freeSpaceLabel, "Free space: 150000 tokens");

  // Save the new model's context size while the existing model has a report.
  const newModelSaved = await newModelFlow.handle(saveValues(newModel, 80_000));
  assert.equal(newModelSaved.problem, null);
  assert.deepEqual(newModelSaved.saved, { state: "set", tokens: 80_000 });
  assert.equal(newModelSaved.context.available.basis, "user-setting");
  assert.equal(newModelSaved.estimate, true);
  assert.equal(
    newModelSaved.freeSpaceLabel,
    "Free space: 80000 tokens (estimate)",
  );

  // When the existing model loses its report, it stays skipped and does not borrow model-v2.
  const existingLost = existingFlow.refresh(req(existingModel, missingReport));
  assert.equal(existingLost.shouldPrompt, false);
  assert.equal(existingLost.view, null);
  assert.deepEqual(existingLost.saved, { state: "skipped" });
  assert.equal(existingLost.context.available.basis, "unknown");
  assert.equal(existingLost.estimate, true);
  assert.equal(existingLost.freeSpaceLabel, "Free space not known");

  // Reopening model-v2 still shows its own saved estimate with no prompt.
  const newModelReopened = await createContextPromptFlow(store).open(
    req(newModel),
  );
  assert.equal(newModelReopened.shouldPrompt, false);
  assert.equal(newModelReopened.view, null);
  assert.deepEqual(newModelReopened.saved, { state: "set", tokens: 80_000 });
  assert.equal(newModelReopened.context.available.basis, "user-setting");
  assert.equal(newModelReopened.estimate, true);
  assert.equal(
    newModelReopened.freeSpaceLabel,
    "Free space: 80000 tokens (estimate)",
  );
});

test("mid-session free-space reports override saved estimates and label remaining space accurately when lost", async () => {
  const store = fakeAnswerStore();
  const alpha = { agent: "agent-alpha", model: "shared-model" };
  const beta = { agent: "agent-beta", model: "shared-model" };
  const item = { id: "skill-1", kind: "skill", tokens: 10_000 };

  const alphaFlow = createContextPromptFlow(store);
  const betaFlow = createContextPromptFlow(store);

  await alphaFlow.open(req(alpha));
  await alphaFlow.handle(skipValues(alpha));

  await betaFlow.open(req(beta));
  const betaSaved = await betaFlow.handle(saveValues(beta, 100_000));
  assert.equal(betaSaved.estimate, true);
  assert.equal(
    betaSaved.freeSpaceLabel,
    "Free space: 100000 tokens (estimate)",
  );

  // Mid-session free-space reports arrive for alpha then beta.
  const alphaMeasured = alphaFlow.refresh(
    req(
      alpha,
      { totalWindow: null, freeSpace: 50_000 },
      {
        phase: "mid-session",
        change: { type: "load", items: [item] },
      },
    ),
  );
  assert.equal(alphaMeasured.shouldPrompt, false);
  assert.equal(alphaMeasured.context.available.basis, "free-space");
  assert.equal(alphaMeasured.estimate, false);
  assert.equal(alphaMeasured.freeSpaceLabel, "Free space: 50000 tokens");
  assert.equal(alphaMeasured.scoreInput.freeContext, 50_000);

  const betaMeasured = betaFlow.refresh(
    req(
      beta,
      { totalWindow: null, freeSpace: 70_000 },
      {
        phase: "mid-session",
        change: { type: "load", items: [item] },
      },
    ),
  );
  assert.equal(betaMeasured.shouldPrompt, false);
  assert.equal(betaMeasured.context.available.basis, "free-space");
  assert.equal(betaMeasured.estimate, false);
  assert.equal(betaMeasured.freeSpaceLabel, "Free space: 70000 tokens");
  assert.equal(betaMeasured.scoreInput.freeContext, 70_000);

  // Reverse-order loss: beta loses free-space report first and falls back to saved estimate minus loaded item.
  const betaLost = betaFlow.refresh(
    req(beta, missingReport, {
      phase: "mid-session",
      previousContext: betaMeasured.context,
      change: { type: "load", items: [] },
    }),
  );
  assert.equal(betaLost.shouldPrompt, false);
  assert.equal(betaLost.context.available.basis, "user-setting");
  assert.equal(betaLost.context.available.tokens, 100_000);
  assert.equal(betaLost.estimate, true);
  assert.equal(betaLost.freeSpaceLabel, "Free space: 90000 tokens (estimate)");
  assert.equal(betaLost.scoreInput.totalContext, 100_000);
  assert.equal(betaLost.scoreInput.freeContext, undefined);

  // Alpha loses free-space report second and falls back to unknown (still skipped, no prompt).
  const alphaLost = alphaFlow.refresh(
    req(alpha, missingReport, {
      phase: "mid-session",
      previousContext: alphaMeasured.context,
      change: { type: "load", items: [] },
    }),
  );
  assert.equal(alphaLost.shouldPrompt, false);
  assert.equal(alphaLost.view, null);
  assert.deepEqual(alphaLost.saved, { state: "skipped" });
  assert.equal(alphaLost.context.available.basis, "unknown");
  assert.equal(alphaLost.estimate, true);
  assert.equal(alphaLost.freeSpaceLabel, "Free space not known");
});
