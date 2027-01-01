import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { createContextPromptReturnToPreview } from "../packages/picker/src/context-prompt-return-to-preview.ts";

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

function trackedStore(file) {
  const inner = openContextSizes(file);
  const calls = {
    get: 0,
    set: 0,
    skip: 0,
    setIfUnasked: 0,
    skipIfUnasked: 0,
  };
  return {
    calls,
    get(key) {
      calls.get += 1;
      return inner.get(key);
    },
    set(key, tokens) {
      calls.set += 1;
      return inner.set(key, tokens);
    },
    skip(key) {
      calls.skip += 1;
      return inner.skip(key);
    },
    setIfUnasked(key, tokens) {
      calls.setIfUnasked += 1;
      return inner.setIfUnasked(key, tokens);
    },
    skipIfUnasked(key) {
      calls.skipIfUnasked += 1;
      return inner.skipIfUnasked(key);
    },
  };
}

const key = { agent: "codex", model: "model-alpha" };
const missing = { totalWindow: null, freeSpace: null };
const selectedItemIds = ["skill:one", "tool:two"];

function midSessionRequest(overrides = {}) {
  return {
    key: { ...key },
    report: { ...missing },
    personPresent: true,
    phase: "mid-session",
    previousContext: {
      available: { tokens: 64_000, basis: "user-setting", estimate: true },
      items: [{ id: "skill:one", kind: "skill", tokens: 1_500 }],
    },
    change: {
      type: "load",
      items: [{ id: "tool:two", kind: "tool", tokens: 2_500 }],
    },
    ...overrides,
  };
}

function saveValues(tokens, targetKey = key) {
  return {
    action: ["save-context-size"],
    agent: [targetKey.agent],
    model: [targetKey.model],
    tokens: [String(tokens)],
  };
}

function skipValues(targetKey = key) {
  return {
    action: ["skip-context-size"],
    agent: [targetKey.agent],
    model: [targetKey.model],
  };
}

function mutatePreview(preview) {
  preview.selectedItemIds.push("skill:injected");
  preview.state.key.agent = "corrupted-agent";
  preview.state.key.model = "corrupted-model";
  preview.state.estimate = false;
  preview.state.freeSpaceLabel = "Free space: 999999 tokens";
  preview.state.saved.state = "skipped";
  if ("tokens" in preview.state.saved) {
    preview.state.saved.tokens = 12_345;
  }
  preview.state.context.items[0].tokens = 99_999;
  preview.state.context.items.push({
    id: "skill:corrupted",
    kind: "skill",
    tokens: 50_000,
  });
  preview.state.scoreInput.items[0].tokens = 88_888;
  preview.state.scoreInput.items.push({
    kind: "tool",
    tokens: 77_777,
    loaded: true,
  });
}

test("failed callback mutations do not leak into retry; matches untouched control", async () => {
  const controlFile = memoryFile();
  const controlStore = trackedStore(controlFile);
  const control = createContextPromptReturnToPreview(controlStore);
  let controlPreview;
  const controlOpen = await control.suspend(
    midSessionRequest(),
    selectedItemIds,
    (preview) => {
      controlPreview = preview;
    },
  );
  assert.equal(controlOpen.shouldPrompt, true);
  const controlResult = await control.handle(saveValues(64_000));
  assert.equal(controlResult.resumed, true);

  const file = memoryFile();
  const store = trackedStore(file);
  const coordinator = createContextPromptReturnToPreview(store);
  let attempts = 0;
  let retriedPreview;

  const opened = await coordinator.suspend(
    midSessionRequest(),
    selectedItemIds,
    (preview) => {
      attempts += 1;
      if (attempts === 1) {
        mutatePreview(preview);
        throw new Error("preview render failed");
      }
      retriedPreview = preview;
    },
  );
  assert.equal(opened.shouldPrompt, true);
  // Mutating the state returned by suspend must not leak into suspended state.
  opened.key.model = "mutated-from-open";
  opened.context.items[0].tokens = 42_000;

  await assert.rejects(
    coordinator.handle(saveValues(64_000)),
    /preview render failed/,
  );
  assert.equal(attempts, 1);

  assert.equal(await coordinator.resume(), true);
  assert.equal(attempts, 2);

  assert.deepEqual(retriedPreview.selectedItemIds, selectedItemIds);
  assert.deepEqual(retriedPreview, controlPreview);
  assert.equal(retriedPreview.state.estimate, true);
  assert.match(retriedPreview.state.freeSpaceLabel, /\(estimate\)$/);
  assert.deepEqual(retriedPreview.state.key, key);
  assert.deepEqual(retriedPreview.state.saved, {
    state: "set",
    tokens: 64_000,
  });

  // Exactly one conditional write occurred.
  assert.equal(file.writes, 1);
  assert.equal(store.calls.setIfUnasked, 1);
  assert.equal(store.calls.set, 0);
  assert.equal(store.calls.skipIfUnasked, 0);
  assert.equal(store.calls.skip, 0);

  // No duplicate resumption after success.
  assert.equal(await coordinator.resume(), false);
  assert.equal(attempts, 2);

  // No second prompt for the saved pair.
  const second = await coordinator.suspend(
    midSessionRequest(),
    ["skill:three"],
    () => {},
  );
  assert.equal(second.shouldPrompt, false);
  assert.equal(second.view, null);
  assert.deepEqual(second.saved, { state: "set", tokens: 64_000 });
});

test("mutating state returned by edit or rejected handle does not corrupt suspended state", async () => {
  const file = memoryFile();
  const coordinator = createContextPromptReturnToPreview(trackedStore(file));
  let captured;
  await coordinator.suspend(midSessionRequest(), selectedItemIds, (preview) => {
    captured = preview;
  });

  const rejected = await coordinator.handle(saveValues(500));
  assert.equal(rejected.resumed, false);
  rejected.state.key.agent = "tampered";
  rejected.state.estimate = false;
  rejected.state.freeSpaceLabel = "tampered label";
  rejected.state.context.items[0].tokens = 1;

  const editState = await coordinator.edit();
  editState.key.model = "tampered-model";
  editState.scoreInput.items[0].tokens = 2;

  assert.equal(await coordinator.cancel(), true);
  assert.deepEqual(captured.selectedItemIds, selectedItemIds);
  assert.deepEqual(captured.state.key, key);
  assert.equal(captured.state.estimate, true);
  assert.equal(captured.state.saved.state, "unasked");
  assert.equal(captured.state.context.items[0].tokens, 1_500);
  assert.equal(captured.state.scoreInput.items[0].tokens, 1_500);
  assert.equal(file.writes, 0);
});

test("skip and cancel remain independent and isolated across callback retry", async () => {
  const skipFile = memoryFile();
  const skipStore = trackedStore(skipFile);
  const skipCoordinator = createContextPromptReturnToPreview(skipStore);
  let skipAttempts = 0;
  let skipResult;
  await skipCoordinator.suspend(
    midSessionRequest(),
    selectedItemIds,
    (preview) => {
      skipAttempts += 1;
      if (skipAttempts === 1) {
        mutatePreview(preview);
        throw new Error("skip preview failed");
      }
      skipResult = preview;
    },
  );
  await assert.rejects(
    skipCoordinator.handle(skipValues()),
    /skip preview failed/,
  );
  assert.equal(await skipCoordinator.resume(), true);
  assert.equal(skipAttempts, 2);
  assert.deepEqual(skipResult.selectedItemIds, selectedItemIds);
  assert.deepEqual(skipResult.state.saved, { state: "skipped" });
  assert.deepEqual(skipResult.state.key, key);
  assert.equal(skipResult.state.estimate, true);
  assert.equal(skipFile.writes, 1);
  assert.equal(skipStore.calls.skipIfUnasked, 1);
  assert.equal(skipStore.calls.setIfUnasked, 0);
  assert.equal(await skipCoordinator.resume(), false);

  const cancelFile = memoryFile();
  const cancelStore = trackedStore(cancelFile);
  const cancelCoordinator = createContextPromptReturnToPreview(cancelStore);
  let cancelAttempts = 0;
  let cancelResult;
  await cancelCoordinator.suspend(
    midSessionRequest(),
    selectedItemIds,
    (preview) => {
      cancelAttempts += 1;
      if (cancelAttempts === 1) {
        mutatePreview(preview);
        throw new Error("cancel preview failed");
      }
      cancelResult = preview;
    },
  );
  await assert.rejects(cancelCoordinator.cancel(), /cancel preview failed/);
  assert.equal(await cancelCoordinator.resume(), true);
  assert.equal(cancelAttempts, 2);
  assert.deepEqual(cancelResult.selectedItemIds, selectedItemIds);
  assert.deepEqual(cancelResult.state.saved, { state: "unasked" });
  assert.deepEqual(cancelResult.state.key, key);
  assert.equal(cancelResult.state.estimate, true);
  assert.equal(cancelFile.writes, 0);
  assert.equal(cancelStore.calls.setIfUnasked, 0);
  assert.equal(cancelStore.calls.skipIfUnasked, 0);
  assert.equal(await cancelCoordinator.resume(), false);
});

test("replacement suspension during a callback is preserved without duplicate resumption", async () => {
  const file = memoryFile();
  const store = trackedStore(file);
  const coordinator = createContextPromptReturnToPreview(store);
  const replacementKey = { agent: "codex", model: "model-beta" };
  const replacementIds = ["skill:replacement"];
  const replacementEvents = [];
  let firstAttempts = 0;

  await coordinator.suspend(
    midSessionRequest(),
    selectedItemIds,
    async (preview) => {
      firstAttempts += 1;
      mutatePreview(preview);
      await coordinator.suspend(
        midSessionRequest({ key: replacementKey }),
        replacementIds,
        (next) => {
          replacementEvents.push(next);
        },
      );
    },
  );

  const firstResult = await coordinator.handle(saveValues(64_000));
  assert.equal(firstResult.resumed, true);
  assert.equal(firstAttempts, 1);
  assert.equal(replacementEvents.length, 0);

  // Resuming now handles the replacement suspension, not the completed first one.
  assert.equal(await coordinator.resume(), true);
  assert.equal(firstAttempts, 1);
  assert.equal(replacementEvents.length, 1);
  assert.deepEqual(replacementEvents[0].selectedItemIds, replacementIds);
  assert.deepEqual(replacementEvents[0].state.key, replacementKey);

  // No duplicate resumption after replacement completes.
  assert.equal(await coordinator.resume(), false);
  assert.equal(firstAttempts, 1);
  assert.equal(replacementEvents.length, 1);
});
