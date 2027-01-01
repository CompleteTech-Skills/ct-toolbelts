import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function memoryFile(initial) {
  let content = initial;
  let failReplace = false;
  return {
    get content() {
      return content;
    },
    set failReplace(value) {
      failReplace = value;
    },
    async read() {
      return content;
    },
    async replace(text) {
      if (failReplace) throw new Error("synthetic write failure");
      content = text;
    },
  };
}

const report = { totalWindow: null, freeSpace: null };

function input(key, action, tokens) {
  return {
    action: [action],
    agent: [key.agent],
    model: [key.model],
    ...(tokens === undefined ? {} : { tokens: [String(tokens)] }),
  };
}

function assertStoredPreview(state, answer) {
  assert.deepEqual(state.saved, answer);
  const tokens = answer.state === "set" ? answer.tokens : null;
  assert.deepEqual(
    state.chosen,
    tokens === null ? null : { tokens, estimate: true },
  );
  assert.equal(state.estimate, true);
  assert.equal(
    state.freeSpaceLabel,
    tokens === null
      ? "Free space not known"
      : `Free space: ${tokens} tokens (estimate)`,
  );
  assert.equal(state.shouldPrompt, false);
  assert.equal(state.view, null);
  assert.equal(state.context.available.estimate, true);
  assert.equal(state.context.available.tokens, tokens);
}

test("first save wins over a stale skip and the losing flow uses the stored answer", async () => {
  const key = { agent: "codex", model: "model-a" };
  const store = openContextSizes(memoryFile(undefined));
  const saving = createContextPromptFlow(store);
  const skipping = createContextPromptFlow(store);
  await saving.open({ key, report, personPresent: true });
  await skipping.open({ key, report, personPresent: true });

  assertStoredPreview(
    await saving.handle(input(key, "save-context-size", 48_000)),
    { state: "set", tokens: 48_000 },
  );
  assertStoredPreview(await skipping.handle(input(key, "skip-context-size")), {
    state: "set",
    tokens: 48_000,
  });
});

test("first skip wins over a stale save and the losing flow uses the stored answer", async () => {
  const key = { agent: "codex", model: "model-a" };
  const store = openContextSizes(memoryFile(undefined));
  const skipping = createContextPromptFlow(store);
  const saving = createContextPromptFlow(store);
  await skipping.open({ key, report, personPresent: true });
  await saving.open({ key, report, personPresent: true });

  assertStoredPreview(await skipping.handle(input(key, "skip-context-size")), {
    state: "skipped",
  });
  assertStoredPreview(
    await saving.handle(input(key, "save-context-size", 48_000)),
    { state: "skipped" },
  );
});

test("first answers are independent by agent and model, and failed writes can retry", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);
  const firstKey = { agent: "codex", model: "model-a" };
  const otherKey = { agent: "codex", model: "model-b" };
  const stale = createContextPromptFlow(store);
  const winner = createContextPromptFlow(store);
  await stale.open({ key: firstKey, report, personPresent: true });
  await winner.open({ key: firstKey, report, personPresent: true });

  file.failReplace = true;
  const failed = await stale.handle(
    input(firstKey, "save-context-size", 32_000),
  );
  assert.match(failed.problem ?? "", /could not save/i);
  assert.deepEqual(failed.saved, { state: "unasked" });
  file.failReplace = false;
  assertStoredPreview(
    await stale.handle(input(firstKey, "save-context-size", 32_000)),
    { state: "set", tokens: 32_000 },
  );

  const other = createContextPromptFlow(store);
  const otherOpen = await other.open({
    key: otherKey,
    report,
    personPresent: true,
  });
  assert.equal(otherOpen.shouldPrompt, true);
  assert.deepEqual(otherOpen.saved, { state: "unasked" });
  assertStoredPreview(
    await other.handle(input(otherKey, "skip-context-size")),
    { state: "skipped" },
  );

  assert.deepEqual(await store.get(firstKey), { state: "set", tokens: 32_000 });
  assert.deepEqual(await store.get(otherKey), { state: "skipped" });
  await winner.open({
    key: firstKey,
    report,
    personPresent: true,
  });
  assert.match(renderNodes((await winner.edit()).view.body), /value="32000"/);
});
