import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

async function createTempStoreFile(t) {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "ct-toolbelts-agent-handoff-")),
  );
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const filePath = join(dir, "context-sizes.json");
  let writes = 0;

  function openHandle() {
    return {
      async read() {
        try {
          return await readFile(filePath, "utf8");
        } catch (error) {
          if (error && error.code === "ENOENT") {
            return undefined;
          }
          throw error;
        }
      },
      async replace(text) {
        writes += 1;
        await writeFile(filePath, text, "utf8");
      },
    };
  }

  return {
    get writes() {
      return writes;
    },
    openHandle,
  };
}

const sharedModel = "shared-synthetic-model";
const agentAlpha = { agent: "agent-alpha", model: sharedModel };
const agentBeta = { agent: "agent-beta", model: sharedModel };
const unreported = { totalWindow: null, freeSpace: null };

test("tracks same model across two agents through reporting reversal, edit, and reopen", async (t) => {
  const tempFile = await createTempStoreFile(t);
  const store = openContextSizes(tempFile.openHandle());
  const flowAlpha = createContextPromptFlow(store);
  const flowBeta = createContextPromptFlow(store);
  const questions = {
    [agentAlpha.agent]: 0,
    [agentBeta.agent]: 0,
  };
  const countQuestion = (state) => {
    if (state.shouldPrompt) {
      questions[state.key.agent] += 1;
    }
  };

  // Phase 1: agent-alpha reports its window directly; agent-beta needs a manual answer.
  const alphaReported = await flowAlpha.open({
    key: agentAlpha,
    report: { totalWindow: 120_000, freeSpace: null },
    personPresent: true,
  });
  countQuestion(alphaReported);
  assert.equal(alphaReported.shouldPrompt, false);
  assert.equal(alphaReported.view, null);
  assert.deepEqual(alphaReported.saved, { state: "unasked" });
  assert.deepEqual(alphaReported.chosen, { tokens: 120_000, estimate: false });
  assert.equal(alphaReported.userSetting, null);
  assert.equal(alphaReported.estimate, true);
  assert.equal(
    alphaReported.freeSpaceLabel,
    "Free space: 120000 tokens (estimate)",
  );
  assert.equal(tempFile.writes, 0);

  // Unsolicited submission on a closed reporting prompt is refused without writes.
  const closedAlphaSave = await flowAlpha.handle({
    action: ["save-context-size"],
    agent: [agentAlpha.agent],
    model: [sharedModel],
    tokens: ["64000"],
  });
  assert.match(
    closedAlphaSave.problem ?? "",
    /no context size prompt is open/i,
  );
  assert.equal(closedAlphaSave.view, null);
  assert.equal(tempFile.writes, 0);

  const betaPrompt = await flowBeta.open({
    key: agentBeta,
    report: unreported,
    personPresent: true,
  });
  countQuestion(betaPrompt);
  assert.equal(betaPrompt.shouldPrompt, true);
  assert.ok(betaPrompt.view !== null);
  assert.deepEqual(betaPrompt.saved, { state: "unasked" });
  assert.equal(betaPrompt.estimate, true);
  assert.equal(betaPrompt.freeSpaceLabel, "Free space not known");
  const betaHtml = renderNodes(betaPrompt.view.body);
  assert.match(betaHtml, /name="agent" value="agent-beta"/);
  assert.match(betaHtml, /name="model" value="shared-synthetic-model"/);

  // Submitting agent-alpha's identifier against agent-beta's prompt is refused.
  const mismatchedSave = await flowBeta.handle({
    action: ["save-context-size"],
    agent: [agentAlpha.agent],
    model: [sharedModel],
    tokens: ["32000"],
  });
  assert.match(mismatchedSave.problem ?? "", /does not match/i);
  assert.equal(tempFile.writes, 0);
  assert.deepEqual(await store.get(agentAlpha), { state: "unasked" });
  assert.deepEqual(await store.get(agentBeta), { state: "unasked" });

  const betaSaved = await flowBeta.handle({
    action: ["save-context-size"],
    agent: [agentBeta.agent],
    model: [sharedModel],
    tokens: ["32000"],
  });
  assert.equal(betaSaved.problem, null);
  assert.deepEqual(betaSaved.saved, { state: "set", tokens: 32_000 });
  assert.deepEqual(betaSaved.chosen, { tokens: 32_000, estimate: true });
  assert.equal(betaSaved.userSetting, 32_000);
  assert.equal(betaSaved.shouldPrompt, false);
  assert.equal(betaSaved.view, null);
  assert.equal(betaSaved.estimate, true);
  assert.equal(betaSaved.freeSpaceLabel, "Free space: 32000 tokens (estimate)");
  assert.equal(tempFile.writes, 1);

  assert.deepEqual(await store.get(agentAlpha), { state: "unasked" });
  assert.deepEqual(await store.get(agentBeta), {
    state: "set",
    tokens: 32_000,
  });

  // Phase 2: Reverse reporting capabilities.
  // agent-alpha stops reporting: previous reported window must not silently answer it.
  const alphaUnreported = await flowAlpha.open({
    key: agentAlpha,
    report: unreported,
    personPresent: true,
  });
  countQuestion(alphaUnreported);
  assert.equal(alphaUnreported.shouldPrompt, true);
  assert.ok(alphaUnreported.view !== null);
  assert.deepEqual(alphaUnreported.saved, { state: "unasked" });
  assert.equal(alphaUnreported.chosen, null);
  assert.equal(alphaUnreported.userSetting, null);
  assert.equal(alphaUnreported.estimate, true);
  assert.equal(alphaUnreported.freeSpaceLabel, "Free space not known");
  const alphaHtml = renderNodes(alphaUnreported.view.body);
  assert.match(alphaHtml, /name="agent" value="agent-alpha"/);
  assert.match(alphaHtml, /name="model" value="shared-synthetic-model"/);

  // agent-beta starts reporting: reported window wins while saved answer stays intact.
  const betaReported = await flowBeta.open({
    key: agentBeta,
    report: { totalWindow: 150_000, freeSpace: null },
    personPresent: true,
  });
  countQuestion(betaReported);
  assert.equal(betaReported.shouldPrompt, false);
  assert.equal(betaReported.view, null);
  assert.deepEqual(betaReported.saved, { state: "set", tokens: 32_000 });
  assert.deepEqual(betaReported.chosen, { tokens: 150_000, estimate: false });
  assert.equal(betaReported.userSetting, 32_000);
  assert.equal(betaReported.estimate, true);
  assert.equal(
    betaReported.freeSpaceLabel,
    "Free space: 150000 tokens (estimate)",
  );
  assert.equal(tempFile.writes, 1);

  // Mid-session with only totalWindow reported marks free space as an estimate.
  const betaMidEstimated = await flowBeta.open({
    key: agentBeta,
    report: { totalWindow: 150_000, freeSpace: null },
    personPresent: true,
    phase: "mid-session",
    previousContext: betaReported.context,
    change: {
      type: "load",
      items: [{ id: "skill-1", kind: "skill", tokens: 10_000 }],
    },
  });
  countQuestion(betaMidEstimated);
  assert.equal(betaMidEstimated.estimate, true);
  assert.equal(
    betaMidEstimated.freeSpaceLabel,
    "Free space: 140000 tokens (estimate)",
  );

  // Mid-session with exact freeSpace reported drops the estimate label.
  const betaMidMeasured = await flowBeta.open({
    key: agentBeta,
    report: { totalWindow: 150_000, freeSpace: 112_000 },
    personPresent: true,
    phase: "mid-session",
    previousContext: betaMidEstimated.context,
  });
  countQuestion(betaMidMeasured);
  assert.equal(betaMidMeasured.estimate, false);
  assert.equal(betaMidMeasured.freeSpaceLabel, "Free space: 112000 tokens");

  // Complete agent-alpha's manual answer.
  const alphaSaved = await flowAlpha.handle({
    action: ["save-context-size"],
    agent: [agentAlpha.agent],
    model: [sharedModel],
    tokens: ["48000"],
  });
  assert.equal(alphaSaved.problem, null);
  assert.deepEqual(alphaSaved.saved, { state: "set", tokens: 48_000 });
  assert.equal(alphaSaved.userSetting, 48_000);
  assert.equal(alphaSaved.shouldPrompt, false);
  assert.equal(alphaSaved.view, null);
  assert.equal(alphaSaved.estimate, true);
  assert.equal(
    alphaSaved.freeSpaceLabel,
    "Free space: 48000 tokens (estimate)",
  );
  assert.equal(tempFile.writes, 2);

  // Phase 3: agent-beta stops reporting again; its previous manual answer remains available.
  const betaFallback = await flowBeta.open({
    key: agentBeta,
    report: unreported,
    personPresent: true,
  });
  countQuestion(betaFallback);
  assert.equal(betaFallback.shouldPrompt, false);
  assert.equal(betaFallback.view, null);
  assert.deepEqual(betaFallback.saved, { state: "set", tokens: 32_000 });
  assert.deepEqual(betaFallback.chosen, { tokens: 32_000, estimate: true });
  assert.equal(betaFallback.userSetting, 32_000);
  assert.equal(betaFallback.estimate, true);
  assert.equal(
    betaFallback.freeSpaceLabel,
    "Free space: 32000 tokens (estimate)",
  );

  // Phase 4: Edit agent-alpha's answer, reopen both flows, and verify independently.
  const editingAlpha = await flowAlpha.edit({
    key: agentAlpha,
    report: unreported,
    personPresent: true,
  });
  assert.ok(editingAlpha.view !== null);
  assert.match(renderNodes(editingAlpha.view.body), /value="48000"/);

  const editedAlpha = await flowAlpha.handle({
    action: ["save-context-size"],
    agent: [agentAlpha.agent],
    model: [sharedModel],
    tokens: ["64000"],
  });
  assert.equal(editedAlpha.problem, null);
  assert.deepEqual(editedAlpha.saved, { state: "set", tokens: 64_000 });
  assert.equal(editedAlpha.estimate, true);
  assert.equal(
    editedAlpha.freeSpaceLabel,
    "Free space: 64000 tokens (estimate)",
  );
  assert.equal(tempFile.writes, 3);

  const reopenedAlphaFlow = createContextPromptFlow(
    openContextSizes(tempFile.openHandle()),
  );
  const reopenedBetaFlow = createContextPromptFlow(
    openContextSizes(tempFile.openHandle()),
  );

  const reopenedAlpha = await reopenedAlphaFlow.open({
    key: agentAlpha,
    report: unreported,
    personPresent: true,
  });
  countQuestion(reopenedAlpha);
  assert.equal(reopenedAlpha.shouldPrompt, false);
  assert.equal(reopenedAlpha.view, null);
  assert.deepEqual(reopenedAlpha.saved, { state: "set", tokens: 64_000 });
  assert.equal(reopenedAlpha.userSetting, 64_000);
  assert.equal(reopenedAlpha.estimate, true);
  assert.equal(
    reopenedAlpha.freeSpaceLabel,
    "Free space: 64000 tokens (estimate)",
  );

  const reopenedBeta = await reopenedBetaFlow.open({
    key: agentBeta,
    report: unreported,
    personPresent: true,
  });
  countQuestion(reopenedBeta);
  assert.equal(reopenedBeta.shouldPrompt, false);
  assert.equal(reopenedBeta.view, null);
  assert.deepEqual(reopenedBeta.saved, { state: "set", tokens: 32_000 });
  assert.equal(reopenedBeta.userSetting, 32_000);
  assert.equal(reopenedBeta.estimate, true);
  assert.equal(
    reopenedBeta.freeSpaceLabel,
    "Free space: 32000 tokens (estimate)",
  );

  // Mid-session load produces independent free-space estimates and labels.
  const sharedLoad = {
    type: "load",
    items: [{ id: "skill-shared", kind: "skill", tokens: 8_000 }],
  };
  const midAlpha = await reopenedAlphaFlow.open({
    key: agentAlpha,
    report: unreported,
    personPresent: true,
    phase: "mid-session",
    previousContext: reopenedAlpha.context,
    change: sharedLoad,
  });
  countQuestion(midAlpha);
  assert.equal(midAlpha.estimate, true);
  assert.equal(midAlpha.scoreInput.totalContext, 64_000);
  assert.equal(midAlpha.freeSpaceLabel, "Free space: 56000 tokens (estimate)");

  const midBeta = await reopenedBetaFlow.open({
    key: agentBeta,
    report: unreported,
    personPresent: true,
    phase: "mid-session",
    previousContext: reopenedBeta.context,
    change: sharedLoad,
  });
  countQuestion(midBeta);
  assert.equal(midBeta.estimate, true);
  assert.equal(midBeta.scoreInput.totalContext, 32_000);
  assert.equal(midBeta.freeSpaceLabel, "Free space: 24000 tokens (estimate)");

  assert.deepEqual(questions, {
    [agentAlpha.agent]: 1,
    [agentBeta.agent]: 1,
  });
});

test("keeps unattended loss of reporting silent and preserves skip independence across agents", async (t) => {
  const tempFile = await createTempStoreFile(t);
  const store = openContextSizes(tempFile.openHandle());
  const flowAlpha = createContextPromptFlow(store);
  const flowBeta = createContextPromptFlow(store);
  const questions = {
    [agentAlpha.agent]: 0,
    [agentBeta.agent]: 0,
  };
  const countQuestion = (state) => {
    if (state.shouldPrompt) {
      questions[state.key.agent] += 1;
    }
  };

  // agent-alpha reports initially, then loses reporting with no person present.
  const reported = await flowAlpha.open({
    key: agentAlpha,
    report: { totalWindow: 96_000, freeSpace: null },
    personPresent: true,
  });
  countQuestion(reported);
  assert.equal(reported.shouldPrompt, false);
  assert.equal(reported.freeSpaceLabel, "Free space: 96000 tokens (estimate)");

  const unattendedDrop = await flowAlpha.open({
    key: agentAlpha,
    report: unreported,
    personPresent: false,
  });
  countQuestion(unattendedDrop);
  assert.equal(unattendedDrop.shouldPrompt, false);
  assert.equal(unattendedDrop.view, null);
  assert.deepEqual(unattendedDrop.saved, { state: "unasked" });
  assert.equal(unattendedDrop.estimate, true);
  assert.equal(unattendedDrop.freeSpaceLabel, "Free space not known");

  // Meanwhile, agent-beta is prompted and skipped.
  const betaPrompt = await flowBeta.open({
    key: agentBeta,
    report: unreported,
    personPresent: true,
  });
  countQuestion(betaPrompt);
  assert.equal(betaPrompt.shouldPrompt, true);
  const betaSkipped = await flowBeta.handle({
    action: ["skip-context-size"],
    agent: [agentBeta.agent],
    model: [sharedModel],
  });
  assert.deepEqual(betaSkipped.saved, { state: "skipped" });
  assert.equal(betaSkipped.estimate, true);
  assert.equal(betaSkipped.freeSpaceLabel, "Free space not known");

  // When a person is present later, agent-alpha still asks once while agent-beta stays skipped.
  const alphaLater = await flowAlpha.open({
    key: agentAlpha,
    report: unreported,
    personPresent: true,
  });
  countQuestion(alphaLater);
  assert.equal(alphaLater.shouldPrompt, true);
  assert.deepEqual(alphaLater.saved, { state: "unasked" });
  assert.equal(alphaLater.freeSpaceLabel, "Free space not known");

  const betaLater = await flowBeta.open({
    key: agentBeta,
    report: unreported,
    personPresent: true,
  });
  countQuestion(betaLater);
  assert.equal(betaLater.shouldPrompt, false);
  assert.deepEqual(betaLater.saved, { state: "skipped" });
  assert.equal(betaLater.freeSpaceLabel, "Free space not known");

  assert.deepEqual(questions, {
    [agentAlpha.agent]: 1,
    [agentBeta.agent]: 1,
  });
});
