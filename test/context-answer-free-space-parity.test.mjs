import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";

function memoryFile() {
  let content;
  let writes = 0;
  return {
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

function answerValues(key, tokens) {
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

test("saved answers stay model-specific in populated-session free-space estimates", async () => {
  const file = memoryFile();
  const store = openContextSizes(file);
  const flow = createContextPromptFlow(store);
  const agent = "shared-agent";
  const modelA = { agent, model: "model-a" };
  const modelB = { agent, model: "model-b" };
  const skippedModel = { agent, model: "model-skipped" };
  const unreported = { totalWindow: null, freeSpace: null };

  for (const [key, tokens] of [
    [modelA, 64_000],
    [modelB, 48_000],
  ]) {
    const prompt = await flow.open({
      key,
      report: unreported,
      personPresent: true,
    });
    assert.equal(prompt.shouldPrompt, true);
    assert.ok(prompt.view !== null);
    const saved = await flow.handle(answerValues(key, tokens));
    assert.deepEqual(saved.saved, { state: "set", tokens });
    assert.equal(saved.shouldPrompt, false);
    assert.equal(saved.view, null);
  }

  const skipPrompt = await flow.open({
    key: skippedModel,
    report: unreported,
    personPresent: true,
  });
  assert.equal(skipPrompt.shouldPrompt, true);
  const skipped = await flow.handle(skipValues(skippedModel));
  assert.deepEqual(skipped.saved, { state: "skipped" });
  assert.equal(skipped.shouldPrompt, false);
  assert.equal(file.writes, 3);

  const initialItems = [
    { id: "skill-guide", kind: "skill", tokens: 8_000 },
    { id: "used-tool", kind: "tool", tokens: 3_000 },
  ];
  const modelAInitial = await flow.open({
    key: modelA,
    report: unreported,
    personPresent: true,
    phase: "mid-session",
    change: { type: "load", items: initialItems },
  });
  assert.equal(modelAInitial.shouldPrompt, false);
  assert.equal(modelAInitial.view, null);
  assert.equal(
    modelAInitial.freeSpaceLabel,
    "Free space: 53000 tokens (estimate)",
  );
  assert.equal(modelAInitial.scoreInput.totalContext, 64_000);

  const modelBInitial = await flow.open({
    key: modelB,
    report: unreported,
    personPresent: true,
    phase: "mid-session",
    change: { type: "load", items: initialItems },
  });
  assert.equal(modelBInitial.shouldPrompt, false);
  assert.equal(modelBInitial.view, null);
  assert.equal(
    modelBInitial.freeSpaceLabel,
    "Free space: 37000 tokens (estimate)",
  );
  assert.equal(modelBInitial.scoreInput.totalContext, 48_000);

  const expandedItems = [{ id: "skill-guide", kind: "skill", tokens: 14_000 }];
  const modelAExpanded = await flow.open({
    key: modelA,
    report: unreported,
    personPresent: true,
    phase: "mid-session",
    previousContext: modelAInitial.context,
    change: { type: "expand", items: expandedItems },
  });
  assert.equal(
    modelAExpanded.freeSpaceLabel,
    "Free space: 47000 tokens (estimate)",
  );
  assert.equal(modelAExpanded.scoreInput.totalContext, 64_000);
  assert.deepEqual(modelAExpanded.context.items, [
    { id: "skill-guide", kind: "skill", tokens: 14_000 },
    { id: "used-tool", kind: "tool", tokens: 3_000 },
  ]);

  const modelBExpanded = await flow.open({
    key: modelB,
    report: unreported,
    personPresent: true,
    phase: "mid-session",
    previousContext: modelBInitial.context,
    change: { type: "expand", items: expandedItems },
  });
  assert.equal(
    modelBExpanded.freeSpaceLabel,
    "Free space: 31000 tokens (estimate)",
  );
  assert.equal(modelBExpanded.scoreInput.totalContext, 48_000);
  assert.deepEqual(modelBExpanded.context.items, modelAExpanded.context.items);

  const measuredA = await flow.open({
    key: modelA,
    report: { totalWindow: null, freeSpace: 39_000 },
    personPresent: true,
    phase: "mid-session",
    previousContext: modelAExpanded.context,
  });
  assert.equal(measuredA.context.available.basis, "free-space");
  assert.equal(measuredA.context.available.tokens, 56_000);
  assert.equal(measuredA.freeSpaceLabel, "Free space: 39000 tokens");
  assert.equal(measuredA.scoreInput.freeContext, 39_000);
  assert.equal(measuredA.scoreInput.totalContext, undefined);
  assert.equal(measuredA.shouldPrompt, false);
  assert.equal(measuredA.view, null);

  const manualAgainA = await flow.open({
    key: modelA,
    report: unreported,
    personPresent: true,
    phase: "mid-session",
    previousContext: measuredA.context,
  });
  assert.equal(manualAgainA.context.available.basis, "user-setting");
  assert.equal(
    manualAgainA.freeSpaceLabel,
    "Free space: 47000 tokens (estimate)",
  );
  assert.equal(manualAgainA.scoreInput.totalContext, 64_000);
  assert.equal(manualAgainA.scoreInput.freeContext, undefined);
  assert.deepEqual(manualAgainA.context.items, modelAExpanded.context.items);
  assert.equal(manualAgainA.shouldPrompt, false);
  assert.equal(manualAgainA.view, null);

  assert.deepEqual(await store.get(modelA), { state: "set", tokens: 64_000 });
  assert.deepEqual(await store.get(modelB), { state: "set", tokens: 48_000 });
  assert.deepEqual(await store.get(skippedModel), { state: "skipped" });
  assert.equal(file.writes, 3);
});
