import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";

async function createTempAnswerFile(t) {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "ct-toolbelts-shared-model-")),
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
          if (error && error.code === "ENOENT") return undefined;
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

test("same model name keeps manual, skipped, and unasked agent answers independent", async (t) => {
  const tempFile = await createTempAnswerFile(t);
  const store = openContextSizes(tempFile.openHandle());
  const flow = createContextPromptFlow(store);
  const unreported = { totalWindow: null, freeSpace: null };
  const first = { agent: "codex", model: "shared-model" };
  const second = { agent: "claude-code", model: "shared-model" };
  const third = { agent: "pi", model: "shared-model" };

  const firstPrompt = await flow.open({
    key: first,
    report: unreported,
    personPresent: true,
  });
  assert.equal(firstPrompt.shouldPrompt, true);
  assert.deepEqual(firstPrompt.saved, { state: "unasked" });
  assert.equal(firstPrompt.freeSpaceLabel, "Free space not known");
  assert.equal(firstPrompt.scoreInput.totalContext, undefined);

  const firstSaved = await flow.handle({
    action: ["save-context-size"],
    agent: [first.agent],
    model: [first.model],
    tokens: ["32000"],
  });
  assert.deepEqual(firstSaved.saved, { state: "set", tokens: 32_000 });
  assert.deepEqual(firstSaved.chosen, { tokens: 32_000, estimate: true });
  assert.equal(
    firstSaved.freeSpaceLabel,
    "Free space: 32000 tokens (estimate)",
  );
  assert.equal(firstSaved.scoreInput.totalContext, 32_000);

  const secondPrompt = await flow.open({
    key: second,
    report: unreported,
    personPresent: true,
  });
  assert.equal(secondPrompt.shouldPrompt, true);
  assert.deepEqual(secondPrompt.saved, { state: "unasked" });
  assert.equal(secondPrompt.freeSpaceLabel, "Free space not known");
  const secondSkipped = await flow.handle({
    action: ["skip-context-size"],
    agent: [second.agent],
    model: [second.model],
  });
  assert.deepEqual(secondSkipped.saved, { state: "skipped" });
  assert.equal(secondSkipped.shouldPrompt, false);
  assert.equal(secondSkipped.freeSpaceLabel, "Free space not known");
  assert.equal(tempFile.writes, 2);

  const reopenedStore = openContextSizes(tempFile.openHandle());
  const reopenedFlow = createContextPromptFlow(reopenedStore);
  const reopenedFirst = await reopenedFlow.open({
    key: first,
    report: unreported,
    personPresent: true,
  });
  assert.deepEqual(reopenedFirst.saved, { state: "set", tokens: 32_000 });
  assert.equal(reopenedFirst.shouldPrompt, false);
  assert.equal(
    reopenedFirst.freeSpaceLabel,
    "Free space: 32000 tokens (estimate)",
  );
  assert.equal(reopenedFirst.scoreInput.totalContext, 32_000);

  const editingFirst = await reopenedFlow.edit({
    key: first,
    report: unreported,
    personPresent: true,
  });
  assert.ok(editingFirst.view !== null);
  const firstUpdated = await reopenedFlow.handle({
    action: ["save-context-size"],
    agent: [first.agent],
    model: [first.model],
    tokens: ["64000"],
  });
  assert.deepEqual(firstUpdated.saved, { state: "set", tokens: 64_000 });
  assert.deepEqual(firstUpdated.chosen, { tokens: 64_000, estimate: true });
  assert.equal(
    firstUpdated.freeSpaceLabel,
    "Free space: 64000 tokens (estimate)",
  );
  assert.equal(firstUpdated.scoreInput.totalContext, 64_000);
  assert.deepEqual(await reopenedStore.get(first), {
    state: "set",
    tokens: 64_000,
  });

  const secondMeasured = await reopenedFlow.open({
    key: second,
    report: { totalWindow: 200_000, freeSpace: null },
    personPresent: true,
  });
  assert.deepEqual(secondMeasured.saved, { state: "skipped" });
  assert.equal(secondMeasured.shouldPrompt, false);
  assert.equal(secondMeasured.view, null);
  assert.equal(secondMeasured.chosen.tokens, 200_000);
  assert.equal(secondMeasured.chosen.estimate, false);
  assert.equal(secondMeasured.context.available.basis, "total-window");
  assert.equal(
    secondMeasured.freeSpaceLabel,
    "Free space: 200000 tokens (estimate)",
  );
  assert.equal(secondMeasured.scoreInput.totalContext, 200_000);
  assert.deepEqual(await reopenedStore.get(second), { state: "skipped" });

  const secondReportRemoved = await reopenedFlow.open({
    key: second,
    report: unreported,
    personPresent: true,
  });
  assert.deepEqual(secondReportRemoved.saved, { state: "skipped" });
  assert.equal(secondReportRemoved.shouldPrompt, false);
  assert.equal(secondReportRemoved.view, null);
  assert.equal(secondReportRemoved.chosen, null);
  assert.equal(secondReportRemoved.estimate, true);
  assert.equal(secondReportRemoved.freeSpaceLabel, "Free space not known");
  assert.equal(secondReportRemoved.scoreInput.totalContext, undefined);

  const thirdUnasked = await reopenedFlow.open({
    key: third,
    report: unreported,
    personPresent: true,
  });
  assert.deepEqual(thirdUnasked.saved, { state: "unasked" });
  assert.equal(thirdUnasked.shouldPrompt, true);
  assert.ok(thirdUnasked.view !== null);
  assert.equal(thirdUnasked.freeSpaceLabel, "Free space not known");
  assert.equal(thirdUnasked.scoreInput.totalContext, undefined);
  assert.deepEqual(await reopenedStore.get(first), {
    state: "set",
    tokens: 64_000,
  });
  assert.deepEqual(await reopenedStore.get(second), { state: "skipped" });
  assert.deepEqual(await reopenedStore.get(third), { state: "unasked" });
});
