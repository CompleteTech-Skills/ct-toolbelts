import assert from "node:assert/strict";
import test from "node:test";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function deferredStore() {
  const values = new Map();
  const pending = [];
  return {
    values,
    pending,
    async get(key) {
      return values.get(JSON.stringify(key)) ?? { state: "unasked" };
    },
    set(key, tokens) {
      const operation = deferred();
      pending.push({ key: { ...key }, kind: "set", tokens, ...operation });
      return operation.promise.then(() => {
        values.set(JSON.stringify(key), { state: "set", tokens });
      });
    },
    skip(key) {
      const operation = deferred();
      pending.push({ key: { ...key }, kind: "skip", ...operation });
      return operation.promise.then(() => {
        values.set(JSON.stringify(key), { state: "skipped" });
      });
    },
    setIfUnasked(key, tokens) {
      const operation = deferred();
      pending.push({
        key: { ...key },
        kind: "set-if-unasked",
        tokens,
        ...operation,
      });
      return operation.promise.then(() => {
        const id = JSON.stringify(key);
        if (values.has(id)) return false;
        values.set(id, { state: "set", tokens });
        return true;
      });
    },
    skipIfUnasked(key) {
      const operation = deferred();
      pending.push({ key: { ...key }, kind: "skip-if-unasked", ...operation });
      return operation.promise.then(() => {
        const id = JSON.stringify(key);
        if (values.has(id)) return false;
        values.set(id, { state: "skipped" });
        return true;
      });
    },
  };
}

const report = { totalWindow: null, freeSpace: null };
const reportB = { totalWindow: 80_000, freeSpace: 20_000 };
const keyA = { agent: "codex", model: "model-a" };
const keyB = { agent: "codex", model: "model-b" };

function answer(key, action, tokens) {
  return {
    action: [`${action}-context-size`],
    agent: [key.agent],
    model: [key.model],
    ...(tokens === undefined ? {} : { tokens: [String(tokens)] }),
  };
}

for (const firstCompletion of ["old", "new"]) {
  test(`late writes preserve the active editor when ${firstCompletion} write completes first`, async () => {
    const store = deferredStore();
    store.values.set(JSON.stringify(keyB), { state: "set", tokens: 48_000 });
    const flow = createContextPromptFlow(store);
    await flow.open({ key: keyA, report, personPresent: true });
    const oldWrite = flow.handle(answer(keyA, "save", 32_000));

    await flow.open({ key: keyB, report: reportB, personPresent: true });
    await flow.edit();
    const newWrite = flow.handle(answer(keyB, "skip"));
    assert.equal(store.pending.length, 2);

    const oldIndex = 0;
    const newIndex = 1;
    store.pending[firstCompletion === "old" ? oldIndex : newIndex].resolve();
    const firstResult = await (firstCompletion === "old" ? oldWrite : newWrite);
    assert.equal(firstResult.problem, null);

    const activeDuringWrite = await flow.handle({ action: ["unknown"] });
    if (firstCompletion === "old") {
      assert.deepEqual(activeDuringWrite.saved, {
        state: "set",
        tokens: 48_000,
      });
      assert.ok(activeDuringWrite.view !== null);
      assert.equal(
        activeDuringWrite.freeSpaceLabel,
        "Free space: 80000 tokens",
      );
      assert.equal(activeDuringWrite.problem, "Unknown context size action.");
    } else {
      assert.deepEqual(activeDuringWrite.saved, { state: "skipped" });
      assert.equal(activeDuringWrite.view, null);
      assert.match(activeDuringWrite.problem ?? "", /no context size prompt/i);
    }

    store.pending[firstCompletion === "old" ? newIndex : oldIndex].resolve();
    const secondResult = await (firstCompletion === "old"
      ? newWrite
      : oldWrite);
    assert.equal(secondResult.problem, null);
    const final = await flow.handle({ action: ["unknown"] });
    assert.deepEqual(final.saved, { state: "skipped" });
    assert.equal(final.view, null);
  });
}

test("late failure and success preserve a reopened editor for the same key", async () => {
  const store = deferredStore();
  const flow = createContextPromptFlow(store);
  await flow.open({ key: keyA, report, personPresent: true });
  const failedWrite = flow.handle(answer(keyA, "save", 32_000));
  await flow.open({ key: keyB, report, personPresent: true });
  await flow.open({ key: keyA, report, personPresent: true });
  await flow.edit();
  store.pending[0].reject(new Error("write failed"));
  const failure = await failedWrite;
  assert.match(failure.problem ?? "", /could not save/i);
  const afterFailure = await flow.handle({ action: ["unknown"] });
  assert.deepEqual(afterFailure.saved, { state: "unasked" });
  assert.ok(afterFailure.view !== null);

  await flow.open({ key: keyA, report, personPresent: true });
  const pendingSkip = flow.handle(answer(keyA, "skip"));
  await flow.open({ key: keyB, report, personPresent: true });
  await flow.open({ key: keyA, report, personPresent: true });
  await flow.edit();

  store.pending[1].resolve();
  const skipped = await pendingSkip;
  assert.deepEqual(skipped.saved, { state: "skipped" });
  const active = await flow.handle({ action: ["unknown"] });
  assert.deepEqual(active.saved, { state: "unasked" });
  assert.ok(active.view !== null);
  assert.equal(active.freeSpaceLabel, "Free space not known");

  // Store contents reflect the completed write, while the current editor stays open.
  const reopened = createContextPromptFlow(store);
  const persisted = await reopened.open({
    key: keyA,
    report,
    personPresent: true,
  });
  assert.deepEqual(persisted.saved, { state: "skipped" });
  assert.equal(persisted.shouldPrompt, false);
  assert.equal(persisted.freeSpaceLabel, "Free space not known");
});

test("a write finishing after a pending open cannot replace the newly active prompt", async () => {
  const pendingBRead = deferred();
  const pendingWrite = deferred();
  const values = new Map();
  const store = {
    async get(key) {
      return key.model === keyB.model
        ? pendingBRead.promise
        : { state: "unasked" };
    },
    set(key, tokens) {
      return pendingWrite.promise.then(() => {
        values.set(JSON.stringify(key), { state: "set", tokens });
      });
    },
    async setIfUnasked(key, tokens) {
      await pendingWrite.promise;
      const id = JSON.stringify(key);
      if (values.has(id)) return false;
      values.set(id, { state: "set", tokens });
      return true;
    },
    async skipIfUnasked(key) {
      const id = JSON.stringify(key);
      if (values.has(id)) return false;
      values.set(id, { state: "skipped" });
      return true;
    },
    async skip(key) {
      values.set(JSON.stringify(key), { state: "skipped" });
    },
  };
  const flow = createContextPromptFlow(store);
  await flow.open({ key: keyA, report, personPresent: true });
  const openingB = flow.open({ key: keyB, report, personPresent: true });
  const oldWrite = flow.handle(answer(keyA, "save", 32_000));
  pendingBRead.resolve({ state: "unasked" });
  await openingB;
  pendingWrite.resolve();
  await oldWrite;

  const activeB = await flow.handle({ action: ["unknown"] });
  assert.deepEqual(activeB.saved, { state: "unasked" });
  assert.ok(activeB.view !== null);
  assert.equal(activeB.problem, "Unknown context size action.");

  const skippedB = await flow.handle(answer(keyB, "skip"));
  assert.deepEqual(skippedB.saved, { state: "skipped" });
  assert.equal(skippedB.problem, null);
  assert.deepEqual(values.get(JSON.stringify(keyA)), {
    state: "set",
    tokens: 32_000,
  });
});
