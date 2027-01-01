import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";
import { createContextPromptReturnToPreview } from "../packages/picker/src/context-prompt-return-to-preview.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function memoryFile(initial) {
  let content = initial;
  let failReplace = false;
  let lockTail = Promise.resolve();
  let replacements = 0;
  return {
    get content() {
      return content;
    },
    set failReplace(value) {
      failReplace = value;
    },
    get replacements() {
      return replacements;
    },
    async read() {
      return content;
    },
    async replace(text) {
      if (failReplace) throw new Error("synthetic write failure");
      replacements += 1;
      content = text;
    },
    async withLock(operation) {
      const previous = lockTail;
      let release;
      lockTail = new Promise((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        return await operation();
      } finally {
        release();
      }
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

function assertStoredPreview(state, answer, problem = null) {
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
  if (problem === null) assert.equal(state.view, null);
  else assert.ok(state.view);
  assert.equal(state.problem, problem);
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
  assertStoredPreview(
    await skipping.handle(input(key, "skip-context-size")),
    {
      state: "set",
      tokens: 48_000,
    },
    "Already saved as 48000 tokens; your skip was not applied.",
  );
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
    "This answer was skipped elsewhere; 48000 tokens was not saved.",
  );
});

for (const mode of ["shared queue", "independent handles with a shared lock"]) {
  test(`overlapping first answers write once using ${mode}`, async () => {
    for (const saveFirst of [true, false]) {
      const file = memoryFile(undefined);
      const started = Promise.withResolvers();
      const release = Promise.withResolvers();
      const handle = {
        read: file.read,
        async replace(text) {
          started.resolve();
          await release.promise;
          await file.replace(text);
        },
      };
      // Distinct handles have distinct queues and must rely on the lock alone.
      const openFile = () =>
        mode === "shared queue"
          ? handle
          : { ...handle, withLock: file.withLock };
      const first = createContextPromptFlow(openContextSizes(openFile()));
      const second = createContextPromptFlow(openContextSizes(openFile()));
      const key = { agent: "codex", model: "model-a" };
      const request = { key, report, personPresent: true };
      await Promise.all([first.open(request), second.open(request)]);
      const save = input(key, "save-context-size", 48_000);
      const skip = input(key, "skip-context-size");

      const pending = first.handle(saveFirst ? save : skip);
      await started.promise;
      const competing = second.handle(saveFirst ? skip : save);
      // Let the competing write reach the queue or lock before committing.
      await new Promise((resolve) => setImmediate(resolve));
      release.resolve();
      const [winner, loser] = await Promise.all([pending, competing]);

      const saved = saveFirst
        ? { state: "set", tokens: 48_000 }
        : { state: "skipped" };
      assertStoredPreview(winner, saved);
      assertStoredPreview(
        loser,
        saved,
        saveFirst
          ? "Already saved as 48000 tokens; your skip was not applied."
          : "This answer was skipped elsewhere; 48000 tokens was not saved.",
      );
      assert.equal(file.replacements, 1);
      assert.deepEqual(JSON.parse(file.content), {
        '["codex","model-a"]': saveFirst ? 48_000 : "skipped",
      });
    }
  });
}

test("a refused first answer can be cancelled and changed by an explicit edit", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);
  const key = { agent: "codex", model: "model-a" };
  const stale = createContextPromptFlow(store);
  const other = createContextPromptFlow(store);
  await stale.open({ key, report, personPresent: true });
  await other.open({ key, report, personPresent: true });
  await other.handle(input(key, "skip-context-size"));

  const save = input(key, "save-context-size", 32_000);
  const lost = await stale.handle(save);
  assert.ok(lost.view.editId);
  const retry = await stale.handle({ ...save, editId: [lost.view.editId] });
  assertStoredPreview(
    retry,
    { state: "skipped" },
    "This answer was skipped elsewhere; 32000 tokens was not saved.",
  );
  assert.match(renderNodes(retry.view.body), /cancel-context-size/);
  const cancelled = await stale.handle({
    ...input(key, "cancel-context-size"),
    editId: [retry.view.editId],
  });
  assert.equal(cancelled.cancelled, true);
  assertStoredPreview(cancelled, { state: "skipped" });
  assert.deepEqual(await store.get(key), { state: "skipped" });
  assert.equal(file.replacements, 1);

  const edit = await stale.edit();
  const edited = await stale.handle({ ...save, editId: [edit.view.editId] });
  assertStoredPreview(edited, { state: "set", tokens: 32_000 });
  assert.deepEqual(await store.get(key), edited.saved);
  assert.equal(file.replacements, 2);
});

test("the suspended preview coordinator keeps an initial answer conditional", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);
  const key = { agent: "codex", model: "model-a" };
  const request = { key, report, personPresent: true };
  const preview = createContextPromptReturnToPreview(store);
  const other = createContextPromptFlow(store);
  await preview.suspend(request, [], () => {});
  await other.open(request);
  await other.handle(input(key, "skip-context-size"));

  const result = await preview.handle(
    input(key, "save-context-size", 48_000),
    request,
  );
  assert.equal(result.resumed, false);
  assert.deepEqual(result.state.saved, { state: "skipped" });
  assert.match(result.state.problem ?? "", /48000 tokens was not saved/);
  assert.deepEqual(await store.get(key), { state: "skipped" });
});

test("a corrected invalid first answer stays conditional after a suspended refresh", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);
  const key = { agent: "codex", model: "model-a" };
  const request = { key, report, personPresent: true };
  const preview = createContextPromptReturnToPreview(store);
  const other = createContextPromptFlow(store);
  await preview.suspend(request, [], () => {});
  await other.open(request);
  await other.handle(input(key, "skip-context-size"));

  const invalid = await preview.handle(
    input(key, "save-context-size", 999),
    request,
  );
  assert.equal(invalid.resumed, false);
  assert.match(invalid.state.problem ?? "", /context size/i);
  assert.ok(invalid.state.view?.editId);

  const corrected = await preview.handle(
    {
      ...input(key, "save-context-size", 48_000),
      editId: [invalid.state.view.editId],
    },
    request,
  );
  assert.equal(corrected.resumed, false);
  assert.deepEqual(corrected.state.saved, { state: "skipped" });
  assert.match(corrected.state.problem ?? "", /48000 tokens was not saved/);
  assert.deepEqual(await store.get(key), { state: "skipped" });
  assert.equal(file.replacements, 1);
});

test("first answers are independent by agent and model, and failed writes can retry", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);
  const firstKey = { agent: "codex", model: "model-a" };
  const otherKey = { agent: "codex", model: "model-b" };
  const retrying = createContextPromptFlow(store);
  const editor = createContextPromptFlow(store);
  await retrying.open({ key: firstKey, report, personPresent: true });
  await editor.open({ key: firstKey, report, personPresent: true });

  file.failReplace = true;
  const failed = await retrying.handle(
    input(firstKey, "save-context-size", 32_000),
  );
  assert.match(failed.problem ?? "", /could not save/i);
  assert.deepEqual(failed.saved, { state: "unasked" });
  file.failReplace = false;
  assertStoredPreview(
    await retrying.handle(input(firstKey, "save-context-size", 32_000)),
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
  await editor.open({
    key: firstKey,
    report,
    personPresent: true,
  });
  assert.match(renderNodes((await editor.edit()).view.body), /value="32000"/);
});
