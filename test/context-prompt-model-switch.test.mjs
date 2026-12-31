import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

async function createTempAnswerFile(t) {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "ct-toolbelts-model-switch-")),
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

test("rejects stale model form after switching models and prompts only unanswered pair on reopen", async (t) => {
  const tempFile = await createTempAnswerFile(t);
  const store = openContextSizes(tempFile.openHandle());
  const flow = createContextPromptFlow(store);
  const unreported = { totalWindow: null, freeSpace: null };
  const modelA = { agent: "codex", model: "model-a" };
  const modelB = { agent: "codex", model: "model-b" };

  // Open prompt for the first model.
  const firstPrompt = await flow.open({
    key: modelA,
    report: unreported,
    personPresent: true,
  });
  assert.equal(firstPrompt.shouldPrompt, true);
  assert.ok(firstPrompt.view !== null);
  const firstHtml = renderNodes(firstPrompt.view.body);
  assert.match(firstHtml, /name="agent" value="codex"/);
  assert.match(firstHtml, /name="model" value="model-a"/);

  // Switch to a second unreported model while the first question is still open.
  const secondPrompt = await flow.open({
    key: modelB,
    report: unreported,
    personPresent: true,
  });
  assert.equal(secondPrompt.shouldPrompt, true);
  assert.ok(secondPrompt.view !== null);
  const secondHtml = renderNodes(secondPrompt.view.body);
  assert.match(secondHtml, /name="model" value="model-b"/);

  // Submit the stale save form from the first model.
  const staleSave = await flow.handle({
    action: ["save-context-size"],
    agent: ["codex"],
    model: ["model-a"],
    tokens: ["32000"],
  });
  assert.match(staleSave.problem ?? "", /does not match/i);
  assert.deepEqual(staleSave.key, modelB);
  assert.deepEqual(staleSave.saved, { state: "unasked" });
  assert.equal(staleSave.userSetting, null);
  assert.equal(staleSave.estimate, true);
  assert.equal(staleSave.freeSpaceLabel, "Free space not known");
  assert.ok(staleSave.view !== null);
  assert.equal(staleSave.view.announcement, staleSave.problem);
  assert.equal(tempFile.writes, 0);
  assert.deepEqual(await store.get(modelA), { state: "unasked" });
  assert.deepEqual(await store.get(modelB), { state: "unasked" });

  // Submit the stale skip form from the first model.
  const staleSkip = await flow.handle({
    action: ["skip-context-size"],
    agent: ["codex"],
    model: ["model-a"],
  });
  assert.match(staleSkip.problem ?? "", /does not match/i);
  assert.equal(tempFile.writes, 0);
  assert.deepEqual(await store.get(modelA), { state: "unasked" });
  assert.deepEqual(await store.get(modelB), { state: "unasked" });

  // Complete the current question for model-b.
  const saved = await flow.handle({
    action: ["save-context-size"],
    agent: ["codex"],
    model: ["model-b"],
    tokens: ["64000"],
  });
  assert.equal(saved.problem, null);
  assert.deepEqual(saved.saved, { state: "set", tokens: 64_000 });
  assert.deepEqual(saved.chosen, { tokens: 64_000, estimate: true });
  assert.equal(saved.userSetting, 64_000);
  assert.equal(saved.shouldPrompt, false);
  assert.equal(saved.view, null);
  assert.equal(saved.estimate, true);
  assert.equal(saved.freeSpaceLabel, "Free space: 64000 tokens (estimate)");
  assert.equal(tempFile.writes, 1);

  // Reopen the temporary answer store in a new flow.
  const reopenedStore = openContextSizes(tempFile.openHandle());
  const reopenedFlow = createContextPromptFlow(reopenedStore);

  const reopenedB = await reopenedFlow.open({
    key: modelB,
    report: unreported,
    personPresent: true,
  });
  assert.deepEqual(reopenedB.saved, { state: "set", tokens: 64_000 });
  assert.equal(reopenedB.shouldPrompt, false);
  assert.equal(reopenedB.view, null);
  assert.equal(reopenedB.estimate, true);
  assert.equal(reopenedB.freeSpaceLabel, "Free space: 64000 tokens (estimate)");

  const reopenedAUnattended = await reopenedFlow.open({
    key: modelA,
    report: unreported,
    personPresent: false,
  });
  assert.deepEqual(reopenedAUnattended.saved, { state: "unasked" });
  assert.equal(reopenedAUnattended.shouldPrompt, false);
  assert.equal(reopenedAUnattended.view, null);
  assert.equal(reopenedAUnattended.estimate, true);
  assert.equal(reopenedAUnattended.freeSpaceLabel, "Free space not known");

  const reopenedA = await reopenedFlow.open({
    key: modelA,
    report: unreported,
    personPresent: true,
  });
  assert.deepEqual(reopenedA.saved, { state: "unasked" });
  assert.equal(reopenedA.shouldPrompt, true);
  assert.ok(reopenedA.view !== null);
  assert.match(
    renderNodes(reopenedA.view.body),
    /name="model" value="model-a"/,
  );
  assert.equal(reopenedA.estimate, true);
  assert.equal(reopenedA.freeSpaceLabel, "Free space not known");
});

test("skipping current model after stale submission leaves only unanswered pair prompting on reopen", async (t) => {
  const tempFile = await createTempAnswerFile(t);
  const store = openContextSizes(tempFile.openHandle());
  const flow = createContextPromptFlow(store);
  const unreported = { totalWindow: null, freeSpace: null };
  const modelA = { agent: "codex", model: "model-a" };
  const modelB = { agent: "codex", model: "model-b" };

  await flow.open({ key: modelA, report: unreported, personPresent: true });
  await flow.open({ key: modelB, report: unreported, personPresent: true });

  const stale = await flow.handle({
    action: ["save-context-size"],
    agent: ["codex"],
    model: ["model-a"],
    tokens: ["48000"],
  });
  assert.match(stale.problem ?? "", /does not match/i);
  assert.equal(tempFile.writes, 0);

  const skipped = await flow.handle({
    action: ["skip-context-size"],
    agent: ["codex"],
    model: ["model-b"],
  });
  assert.equal(skipped.problem, null);
  assert.deepEqual(skipped.saved, { state: "skipped" });
  assert.equal(skipped.shouldPrompt, false);
  assert.equal(skipped.view, null);
  assert.equal(skipped.freeSpaceLabel, "Free space not known");
  assert.equal(tempFile.writes, 1);

  const reopenedFlow = createContextPromptFlow(
    openContextSizes(tempFile.openHandle()),
  );
  const reopenedB = await reopenedFlow.open({
    key: modelB,
    report: unreported,
    personPresent: true,
  });
  assert.deepEqual(reopenedB.saved, { state: "skipped" });
  assert.equal(reopenedB.shouldPrompt, false);
  assert.equal(reopenedB.view, null);

  const reopenedA = await reopenedFlow.open({
    key: modelA,
    report: unreported,
    personPresent: true,
  });
  assert.deepEqual(reopenedA.saved, { state: "unasked" });
  assert.equal(reopenedA.shouldPrompt, true);
  assert.ok(reopenedA.view !== null);
});

test("switching to a reporting model hides the prompt and follows estimate wording", async (t) => {
  const tempFile = await createTempAnswerFile(t);
  const store = openContextSizes(tempFile.openHandle());
  const flow = createContextPromptFlow(store);
  const unreported = { totalWindow: null, freeSpace: null };
  const modelA = { agent: "codex", model: "model-a" };
  const reportingModel = { agent: "codex", model: "model-reported" };

  // Start on an unreported model where the prompt is open.
  const openUnreported = await flow.open({
    key: modelA,
    report: unreported,
    personPresent: true,
  });
  assert.equal(openUnreported.shouldPrompt, true);
  assert.ok(openUnreported.view !== null);

  // Switch to a model that reports its total window.
  const reportedStart = await flow.open({
    key: reportingModel,
    report: { totalWindow: 200_000, freeSpace: null },
    personPresent: true,
  });
  assert.equal(reportedStart.shouldPrompt, false);
  assert.equal(reportedStart.view, null);
  assert.deepEqual(reportedStart.chosen, { tokens: 200_000, estimate: false });
  assert.equal(reportedStart.context.available.basis, "total-window");
  assert.equal(reportedStart.estimate, true);
  assert.equal(
    reportedStart.freeSpaceLabel,
    "Free space: 200000 tokens (estimate)",
  );

  // Stale submission from the previous unreported model is rejected with no writes.
  const stale = await flow.handle({
    action: ["save-context-size"],
    agent: ["codex"],
    model: ["model-a"],
    tokens: ["32000"],
  });
  assert.match(stale.problem ?? "", /no context size prompt is open/i);
  assert.equal(stale.view, null);
  assert.equal(tempFile.writes, 0);
  assert.deepEqual(await store.get(modelA), { state: "unasked" });
  assert.deepEqual(await store.get(reportingModel), { state: "unasked" });

  // Mid-session with only totalWindow reported produces an estimated free-space label.
  const midEstimated = await flow.open({
    key: reportingModel,
    report: { totalWindow: 200_000, freeSpace: null },
    personPresent: true,
    phase: "mid-session",
    previousContext: reportedStart.context,
    change: {
      type: "load",
      items: [{ id: "skill-a", kind: "skill", tokens: 12_000 }],
    },
  });
  assert.equal(midEstimated.shouldPrompt, false);
  assert.equal(midEstimated.view, null);
  assert.equal(midEstimated.estimate, true);
  assert.equal(
    midEstimated.freeSpaceLabel,
    "Free space: 188000 tokens (estimate)",
  );

  // Mid-session with exact freeSpace reported drops the estimate label.
  const midMeasured = await flow.open({
    key: reportingModel,
    report: { totalWindow: 200_000, freeSpace: 150_000 },
    personPresent: true,
    phase: "mid-session",
    previousContext: midEstimated.context,
  });
  assert.equal(midMeasured.shouldPrompt, false);
  assert.equal(midMeasured.view, null);
  assert.equal(midMeasured.context.available.basis, "free-space");
  assert.equal(midMeasured.estimate, false);
  assert.equal(midMeasured.freeSpaceLabel, "Free space: 150000 tokens");

  // Reopen the store: reporting model stays quiet, unanswered model still prompts.
  const reopenedFlow = createContextPromptFlow(
    openContextSizes(tempFile.openHandle()),
  );
  const reopenedReported = await reopenedFlow.open({
    key: reportingModel,
    report: { totalWindow: 200_000, freeSpace: null },
    personPresent: true,
  });
  assert.equal(reopenedReported.shouldPrompt, false);
  assert.equal(reopenedReported.view, null);
  assert.equal(
    reopenedReported.freeSpaceLabel,
    "Free space: 200000 tokens (estimate)",
  );

  const reopenedUnanswered = await reopenedFlow.open({
    key: modelA,
    report: unreported,
    personPresent: true,
  });
  assert.equal(reopenedUnanswered.shouldPrompt, true);
  assert.ok(reopenedUnanswered.view !== null);
  assert.equal(reopenedUnanswered.freeSpaceLabel, "Free space not known");
});
