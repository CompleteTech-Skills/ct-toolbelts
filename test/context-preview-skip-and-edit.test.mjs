import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { createContextPreviewSkipAndEdit } from "../packages/picker/src/context-preview-skip-and-edit.ts";

function memoryFile() {
  let content;
  let writes = 0;
  let failReplace = false;
  let failRead = false;
  let failNextReadAfterReplace = false;
  let failReadAfterReplace = false;
  let readGate;
  const queuedReadGates = [];
  let writeGate;
  return {
    get writes() {
      return writes;
    },
    set failReplace(value) {
      failReplace = value;
    },
    set failRead(value) {
      failRead = value;
    },
    set failReadAfterReplace(value) {
      failNextReadAfterReplace = value;
    },
    set readGate(value) {
      readGate = value;
    },
    queueReadGate(value) {
      queuedReadGates.push(value);
    },
    set writeGate(value) {
      writeGate = value;
    },
    async read() {
      const gate = queuedReadGates.shift() ?? readGate;
      if (gate) await gate;
      if (failReadAfterReplace) {
        failReadAfterReplace = false;
        throw new Error("synthetic read failure after replace");
      }
      if (failRead) throw new Error("synthetic read failure");
      return content;
    },
    async replace(next) {
      if (failReplace) throw new Error("synthetic write failure");
      if (writeGate) await writeGate;
      content = next;
      writes += 1;
      if (failNextReadAfterReplace) {
        failNextReadAfterReplace = false;
        failReadAfterReplace = true;
      }
    },
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => (resolve = done));
  return { promise, resolve };
}

const key = { agent: "codex", model: "shared-name" };
const request = (overrides = {}) => ({
  key,
  report: { totalWindow: null, freeSpace: null },
  personPresent: true,
  ...overrides,
});
const ids = ["skill:one", "tool:two"];
const skip = (agent = key.agent) => ({
  action: ["skip-context-size"],
  agent: [agent],
  model: [key.model],
});
const save = (tokens, agent = key.agent) => ({
  action: ["save-context-size"],
  agent: [agent],
  model: [key.model],
  tokens: [String(tokens)],
});

test("skip resumes the selected preview; a later explicit edit reuses it without another prompt", async () => {
  const file = memoryFile();
  const controller = createContextPreviewSkipAndEdit(openContextSizes(file));
  const resumed = [];
  const first = await controller.suspend(request(), ids, (preview) =>
    resumed.push(preview),
  );
  assert.equal(first.shouldPrompt, true);

  const skipped = await controller.handle(skip());
  assert.equal(skipped.resumed, true);
  assert.deepEqual(resumed[0].selectedItemIds, ids);
  assert.deepEqual(resumed[0].state.saved, { state: "skipped" });

  const edit = await controller.edit();
  assert.equal(edit.shouldPrompt, false);
  assert.ok(edit.view);
  const skippedAgain = await controller.handle({
    ...skip(),
    editId: [edit.view.editId],
  });
  assert.equal(skippedAgain.resumed, true);
  assert.equal(skippedAgain.state.shouldPrompt, false);
  assert.equal(skippedAgain.state.view, null);
  assert.equal(resumed.length, 2);
  assert.deepEqual(resumed[1].selectedItemIds, ids);
  assert.equal(file.writes, 2);
});

test("reusing the caller's request after a skip cannot redirect the edit or save", async () => {
  const store = openContextSizes(memoryFile());
  const controller = createContextPreviewSkipAndEdit(store);
  const original = request({ key: { ...key } });
  const resumed = [];
  await controller.suspend(original, ids, (preview) => resumed.push(preview));
  await controller.handle(skip());
  original.key.model = "another-model";

  const edit = await controller.edit();
  assert.deepEqual(edit.key, key);
  assert.deepEqual(edit.saved, { state: "skipped" });
  const result = await controller.handle({
    ...save(64_000),
    editId: [edit.view.editId],
  });
  assert.equal(result.resumed, true);
  assert.deepEqual(resumed[1].selectedItemIds, ids);
  assert.deepEqual(resumed[1].state.key, key);
  assert.deepEqual(await store.get(key), { state: "set", tokens: 64_000 });
  assert.deepEqual(await store.get(original.key), { state: "unasked" });
});

test("suspend snapshots the report and load before the first settings read", async (t) => {
  const file = memoryFile();
  const read = t.mock.method(file, "read");
  const controller = createContextPreviewSkipAndEdit(openContextSizes(file));
  const original = request({
    phase: "mid-session",
    change: {
      type: "load",
      items: [{ id: "skill:one", kind: "skill", tokens: 10 }],
    },
  });
  const opening = controller.suspend(original, ["skill:one"], () => {});
  original.report.totalWindow = 180_000;
  original.change.items[0].id = "skill:other";

  const state = await opening;
  assert.equal(read.mock.callCount(), 1);
  assert.equal(state.shouldPrompt, true);
  assert.equal(state.report.totalWindow, null);
  assert.equal(state.context.items[0].id, "skill:one");
});

test("matching updates retain the suspended key and snapshot each new report", async () => {
  const controller = createContextPreviewSkipAndEdit(
    openContextSizes(memoryFile()),
  );
  const original = request({ key: { ...key } });
  await controller.suspend(original, ids, () => {});
  const update = request({ key: { ...key } });
  update.report.freeSpace = 8_000;
  controller.refresh(update);
  original.key.agent = "claude";
  update.report.freeSpace = 7_000;
  const edit = await controller.edit();
  assert.deepEqual(edit.key, key);
  assert.equal(edit.report.freeSpace, 8_000);

  const reopening = controller.edit(update);
  update.report.freeSpace = 6_000;
  const reopened = await reopening;
  assert.equal(reopened.report.freeSpace, 7_000);
  const saving = controller.handle(
    { ...save(64_000), editId: [reopened.view.editId] },
    update,
  );
  update.report.freeSpace = 5_000;
  const result = await saving;
  assert.equal(result.resumed, true);
  assert.equal(result.state.report.freeSpace, 6_000);
});

test("same display name on another agent cannot take over the suspended selection", async () => {
  const controller = createContextPreviewSkipAndEdit(
    openContextSizes(memoryFile()),
  );
  const resumed = [];
  await controller.suspend(request(), ids, (preview) => resumed.push(preview));
  const edit = await controller.edit(
    request({ key: { agent: "claude", model: key.model } }),
  );
  assert.match(
    edit.problem ?? "",
    /does not match the displayed agent and model/i,
  );
  const rejected = await controller.handle(skip("claude"));
  assert.equal(rejected.resumed, false);
  assert.match(rejected.state.problem ?? "", /does not match/i);
  assert.deepEqual(resumed, []);
});

test("an incoming report during edit is used when the selection resumes", async () => {
  const controller = createContextPreviewSkipAndEdit(
    openContextSizes(memoryFile()),
  );
  const resumed = [];
  await controller.suspend(request(), ids, (preview) => resumed.push(preview));
  const edit = await controller.edit();
  const result = await controller.handle(
    { ...save(64_000), editId: [edit.view.editId] },
    request({
      report: { totalWindow: 180_000, freeSpace: 8_000 },
      phase: "mid-session",
    }),
  );
  assert.equal(result.resumed, true);
  assert.equal(result.state.estimate, false);
  assert.deepEqual(result.state.chosen, { tokens: 180_000, estimate: false });
  assert.equal(result.state.freeSpaceLabel, "Free space: 8000 tokens");
  assert.deepEqual(resumed[0].selectedItemIds, ids);
});

test("a report passed to edit is retained through its settings read", async () => {
  const controller = createContextPreviewSkipAndEdit(
    openContextSizes(memoryFile()),
  );
  const resumed = [];
  await controller.suspend(request(), ids, (preview) => resumed.push(preview));
  await controller.handle(skip());

  const edited = await controller.edit(
    request({
      report: { totalWindow: 180_000, freeSpace: 8_000 },
      phase: "mid-session",
    }),
  );
  assert.deepEqual(edited.chosen, { tokens: 180_000, estimate: false });
  assert.equal(edited.freeSpaceLabel, "Free space: 8000 tokens");

  const result = await controller.handle({
    ...save(64_000),
    editId: [edited.view.editId],
  });
  assert.deepEqual(result.state.chosen, { tokens: 180_000, estimate: false });
  assert.deepEqual(resumed.at(-1).state.chosen, {
    tokens: 180_000,
    estimate: false,
  });
});

test("failed saves keep the preview suspended and preserve the edit for retry", async () => {
  const file = memoryFile();
  const controller = createContextPreviewSkipAndEdit(openContextSizes(file));
  const resumed = [];
  await controller.suspend(request(), ids, (preview) => resumed.push(preview));
  const edit = await controller.edit();
  file.failReplace = true;
  const failed = await controller.handle({
    ...save(64_000),
    editId: [edit.view.editId],
  });
  assert.equal(failed.resumed, false);
  assert.match(failed.state.problem ?? "", /could not save/i);
  assert.equal(resumed.length, 0);

  file.failReplace = false;
  const retried = await controller.handle({
    ...save(64_000),
    editId: [edit.view.editId],
  });
  assert.equal(retried.resumed, true);
  assert.deepEqual(retried.state.saved, { state: "set", tokens: 64_000 });
  assert.deepEqual(resumed[0].selectedItemIds, ids);
});

test("refresh during the edit settings read is reconciled before the save", async () => {
  const file = memoryFile();
  const controller = createContextPreviewSkipAndEdit(openContextSizes(file));
  const resumed = [];
  await controller.suspend(request(), ids, (preview) => resumed.push(preview));
  const gate = deferred();
  file.readGate = gate.promise;
  const editing = controller.edit();
  await Promise.resolve();
  controller.refresh(
    request({
      report: { totalWindow: 180_000, freeSpace: 8_000 },
      phase: "mid-session",
    }),
  );
  gate.resolve();
  const edit = await editing;
  file.readGate = undefined;
  const result = await controller.handle({
    ...save(64_000),
    editId: [edit.view.editId],
  });
  assert.equal(result.state.estimate, false);
  assert.deepEqual(result.state.chosen, { tokens: 180_000, estimate: false });
  assert.equal(resumed.length, 1);
});

test("a pending suspend read cannot close a newer explicit edit", async () => {
  const file = memoryFile();
  const controller = createContextPreviewSkipAndEdit(openContextSizes(file));
  const resumed = [];
  const initialRead = deferred();
  const editRead = deferred();
  const suspendRefreshRead = deferred();
  file.queueReadGate(initialRead.promise);
  file.queueReadGate(editRead.promise);
  file.queueReadGate(suspendRefreshRead.promise);

  const suspending = controller.suspend(request(), ids, (preview) =>
    resumed.push(preview),
  );
  await Promise.resolve();
  const report = request({
    report: { totalWindow: 180_000, freeSpace: 8_000 },
    phase: "mid-session",
  });
  controller.refresh(report);
  const editing = controller.edit(report);
  editRead.resolve();
  const edit = await editing;
  assert.deepEqual(edit.chosen, { tokens: 180_000, estimate: false });

  initialRead.resolve();
  await Promise.resolve();
  suspendRefreshRead.resolve();
  await suspending;
  const result = await controller.handle({
    ...save(64_000),
    editId: [edit.view.editId],
  });
  assert.equal(result.resumed, true);
  assert.equal(file.writes, 1);
  assert.equal(resumed.length, 1);
});

test("a report during the initial settings read waits for the flow and suppresses the question", async () => {
  const file = memoryFile();
  const controller = createContextPreviewSkipAndEdit(openContextSizes(file));
  const gate = deferred();
  file.readGate = gate.promise;
  const suspending = controller.suspend(request(), ids, () => {});
  await Promise.resolve();
  assert.equal(
    controller.refresh(request({ key: { agent: "claude", model: key.model } })),
    undefined,
  );
  const updated = controller.refresh(
    request({ report: { totalWindow: 180_000, freeSpace: 8_000 } }),
  );
  assert.equal(updated, undefined);
  assert.equal(await controller.handle(skip()), null);

  file.readGate = undefined;
  gate.resolve();
  const state = await suspending;
  assert.equal(state.shouldPrompt, false);
  assert.deepEqual(state.chosen, { tokens: 180_000, estimate: false });
});

test("a different incoming load cannot replace the retained preview selection", async () => {
  const controller = createContextPreviewSkipAndEdit(
    openContextSizes(memoryFile()),
  );
  const resumed = [];
  const original = request({
    phase: "mid-session",
    change: {
      type: "load",
      items: [{ id: "skill:one", kind: "skill", tokens: 10 }],
    },
  });
  await controller.suspend(original, ["skill:one"], (preview) =>
    resumed.push(preview),
  );
  const other = request({
    phase: "mid-session",
    change: {
      type: "load",
      items: [{ id: "skill:other", kind: "skill", tokens: 90 }],
    },
  });
  const result = await controller.handle(skip(), other);
  assert.deepEqual(
    result.state.context.items.map((item) => item.id),
    ["skill:one"],
  );
  assert.deepEqual(resumed[0].selectedItemIds, ["skill:one"]);
  assert.deepEqual(
    resumed[0].state.context.items.map((item) => item.id),
    ["skill:one"],
  );
});

test("a superseded submission does not resume its old selection", async () => {
  const file = memoryFile();
  const controller = createContextPreviewSkipAndEdit(openContextSizes(file));
  const resumed = [];
  await controller.suspend(request(), ["skill:one"], (preview) =>
    resumed.push(preview),
  );
  const gate = deferred();
  file.writeGate = gate.promise;
  const oldSubmission = controller.handle(skip());
  await Promise.resolve();
  const nextRequest = request({
    phase: "mid-session",
    change: {
      type: "load",
      items: [{ id: "skill:two", kind: "skill", tokens: 2 }],
    },
  });
  await controller.suspend(nextRequest, ["skill:two"], (preview) =>
    resumed.push(preview),
  );
  gate.resolve();
  assert.equal(await oldSubmission, null);
  assert.deepEqual(resumed, []);
});

test("failed resume callbacks can be retried without another settings write", async () => {
  const file = memoryFile();
  const controller = createContextPreviewSkipAndEdit(openContextSizes(file));
  let calls = 0;
  await controller.suspend(request(), ids, () => {
    calls += 1;
    if (calls === 1) throw new Error("synthetic callback failure");
  });
  await assert.rejects(controller.handle(skip()), /synthetic callback failure/);
  const writes = file.writes;
  const retried = await controller.handle(skip());
  assert.equal(retried.resumed, true);
  assert.equal(calls, 2);
  assert.equal(file.writes, writes);
});

test("a changed answer after a failed callback is rejected until edited", async () => {
  const file = memoryFile();
  const store = openContextSizes(file);
  const controller = createContextPreviewSkipAndEdit(store);
  let calls = 0;
  await controller.suspend(request(), ids, () => {
    if (++calls === 1) throw new Error("synthetic callback failure");
  });
  await assert.rejects(controller.handle(skip()), /synthetic callback failure/);
  for (const form of [
    save(64_000),
    save("abc"),
    {
      ...skip(),
      action: ["cancel-context-size"],
    },
  ]) {
    const result = await controller.handle(form);
    assert.equal(result.resumed, false);
    assert.match(result.state.problem, /answer changed/i);
    assert.deepEqual(await store.get(key), { state: "skipped" });
    assert.equal(calls, 1);
  }
  const edit = await controller.edit();
  const result = await controller.handle({
    ...save(64_000),
    editId: [edit.view.editId],
  });
  assert.equal(result.resumed, true);
  assert.deepEqual(await store.get(key), { state: "set", tokens: 64_000 });
});

test("a failed save callback retries only the same token answer", async () => {
  const file = memoryFile();
  const controller = createContextPreviewSkipAndEdit(openContextSizes(file));
  let calls = 0;
  await controller.suspend(request(), ids, () => {
    if (++calls === 1) throw new Error("synthetic callback failure");
  });
  await assert.rejects(
    controller.handle(save(64_000)),
    /synthetic callback failure/,
  );
  const changed = await controller.handle(save(128_000));
  assert.equal(changed.resumed, false);
  assert.match(changed.state.problem, /answer changed/i);
  assert.equal(calls, 1);
  assert.equal(file.writes, 1);
  assert.equal((await controller.handle(save(64_000))).resumed, true);
  assert.equal(calls, 2);
  assert.equal(file.writes, 1);
});

test("callback retries reject invalid actions and mismatched keys", async () => {
  const file = memoryFile();
  const controller = createContextPreviewSkipAndEdit(openContextSizes(file));
  let calls = 0;
  await controller.suspend(request(), ids, () => {
    if (++calls === 1) throw new Error("synthetic callback failure");
  });
  await assert.rejects(controller.handle(skip()), /synthetic callback failure/);
  for (const form of [
    { ...skip(), action: ["bogus"] },
    skip("claude"),
    { ...skip(), model: ["another-model"] },
    { ...skip(), action: ["skip-context-size", "skip-context-size"] },
    { ...skip(), agent: [] },
  ]) {
    const result = await controller.handle(form);
    assert.equal(result.resumed, false);
    assert.ok(result.state.problem);
    assert.equal(calls, 1);
    assert.equal(file.writes, 1);
  }
  assert.equal((await controller.handle(skip())).resumed, true);
  assert.equal(calls, 2);
  assert.equal(file.writes, 1);
});

test("retrying a failed callback applies its latest report", async () => {
  const controller = createContextPreviewSkipAndEdit(
    openContextSizes(memoryFile()),
  );
  let calls = 0;
  const states = [];
  await controller.suspend(request(), ids, ({ state }) => {
    states.push(state);
    calls += 1;
    if (calls === 1) throw new Error("synthetic callback failure");
  });
  await assert.rejects(controller.handle(skip()), /synthetic callback failure/);
  const retried = await controller.handle(
    skip(),
    request({ report: { totalWindow: 180_000, freeSpace: 8_000 } }),
  );
  assert.equal(retried.resumed, true);
  assert.deepEqual(retried.state.chosen, { tokens: 180_000, estimate: false });
  assert.deepEqual(states.at(-1).chosen, { tokens: 180_000, estimate: false });
});

test("a report received during a settings write is retained for the callback", async () => {
  const file = memoryFile();
  const controller = createContextPreviewSkipAndEdit(openContextSizes(file));
  const resumed = [];
  await controller.suspend(request(), ids, (preview) => resumed.push(preview));
  const gate = deferred();
  file.writeGate = gate.promise;
  const submitting = controller.handle(skip());
  await Promise.resolve();
  const duringWrite = await controller.handle(
    skip(),
    request({
      report: { totalWindow: 180_000, freeSpace: 8_000 },
      phase: "mid-session",
    }),
  );
  assert.equal(duringWrite.resumed, false);
  file.writeGate = undefined;
  gate.resolve();

  const result = await submitting;
  assert.equal(result.resumed, true);
  assert.deepEqual(result.state.chosen, { tokens: 180_000, estimate: false });
  assert.deepEqual(resumed[0].state.chosen, {
    tokens: 180_000,
    estimate: false,
  });
});

test("a report arriving during a failed post-save reread is retained", async () => {
  const file = memoryFile();
  const controller = createContextPreviewSkipAndEdit(openContextSizes(file));
  const resumed = [];
  await controller.suspend(request(), ids, (preview) => resumed.push(preview));
  const gate = deferred();
  file.readGate = gate.promise;
  file.failReadAfterReplace = true;
  const submitting = controller.handle(skip());
  await Promise.resolve();
  controller.refresh(
    request({ report: { totalWindow: 180_000, freeSpace: 8_000 } }),
  );
  file.readGate = undefined;
  gate.resolve();

  const result = await submitting;
  assert.equal(result.resumed, true);
  assert.deepEqual(result.state.chosen, { tokens: 180_000, estimate: false });
  assert.deepEqual(resumed[0].state.chosen, {
    tokens: 180_000,
    estimate: false,
  });
});

test("a failed post-save reread resumes with the written state and remains editable", async () => {
  const file = memoryFile();
  const controller = createContextPreviewSkipAndEdit(openContextSizes(file));
  const resumed = [];
  await controller.suspend(request(), ids, (preview) => resumed.push(preview));
  file.failReadAfterReplace = true;

  const skipped = await controller.handle(skip());
  assert.equal(skipped.resumed, true);
  assert.deepEqual(skipped.state.saved, { state: "skipped" });
  assert.deepEqual(resumed[0].state.saved, { state: "skipped" });
  assert.equal(file.writes, 1);

  const edit = await controller.edit();
  const saved = await controller.handle({
    ...save(64_000),
    editId: [edit.view.editId],
  });
  assert.equal(saved.resumed, true);
  assert.deepEqual(saved.state.saved, { state: "set", tokens: 64_000 });
  assert.equal(file.writes, 2);
});

test("cancel resumes from the dismissed edit state without another settings read", async () => {
  const file = memoryFile();
  const controller = createContextPreviewSkipAndEdit(openContextSizes(file));
  const resumed = [];
  await controller.suspend(request(), ids, (preview) => resumed.push(preview));
  await controller.handle(skip());
  const edit = await controller.edit();
  file.failRead = true;
  const result = await controller.handle({
    action: ["cancel-context-size"],
    agent: [key.agent],
    model: [key.model],
    editId: [edit.view.editId],
  });
  assert.equal(result.resumed, true);
  assert.equal(result.state.cancelled, true);
  assert.equal(resumed.length, 2);
});

test("a new edit after a failed callback saves its submitted answer", async () => {
  const file = memoryFile();
  const controller = createContextPreviewSkipAndEdit(openContextSizes(file));
  const resumed = [];
  await controller.suspend(request(), ids, (value) => {
    resumed.push(value);
    if (resumed.length === 1) throw new Error("synthetic callback failure");
  });
  await assert.rejects(controller.handle(skip()), /synthetic callback failure/);
  const edit = await controller.edit();
  const result = await controller.handle({
    ...save(64_000),
    editId: [edit.view.editId],
  });
  assert.equal(result.resumed, true);
  assert.equal(file.writes, 2);
  assert.deepEqual(result.state.saved, { state: "set", tokens: 64_000 });
  assert.deepEqual(resumed[1].state.saved, { state: "set", tokens: 64_000 });
});

test("submissions cannot overlap an initial callback or a retry", async () => {
  const file = memoryFile();
  const controller = createContextPreviewSkipAndEdit(openContextSizes(file));
  const gates = [deferred(), deferred()];
  const started = [deferred(), deferred()];
  let calls = 0;
  await controller.suspend(request(), ids, async () => {
    const index = calls++;
    started[index].resolve();
    await gates[index].promise;
    if (index === 0) throw new Error("synthetic callback failure");
  });
  const first = controller.handle(skip());
  await started[0].promise;
  assert.equal((await controller.handle(skip())).resumed, false);
  assert.equal(calls, 1);
  gates[0].resolve();
  await assert.rejects(first, /synthetic callback failure/);
  const retry = controller.handle(skip());
  await started[1].promise;
  assert.equal((await controller.handle(skip())).resumed, false);
  assert.equal(calls, 2);
  gates[1].resolve();
  assert.equal((await retry).resumed, true);
  assert.equal(file.writes, 1);
});

test("the newest completed edit read owns the editor", async () => {
  const file = memoryFile();
  const controller = createContextPreviewSkipAndEdit(openContextSizes(file));
  await controller.suspend(request(), ids, () => {});
  await controller.handle(skip());

  const olderRead = deferred();
  const newerRead = deferred();
  file.queueReadGate(olderRead.promise);
  file.queueReadGate(newerRead.promise);
  const olderEdit = controller.edit();
  const newerEdit = controller.edit();
  newerRead.resolve();
  const newest = await newerEdit;
  olderRead.resolve();
  await olderEdit;

  const saved = await controller.handle({
    ...save(64_000),
    editId: [newest.view.editId],
  });
  assert.equal(saved.resumed, true);
  assert.deepEqual(saved.state.saved, { state: "set", tokens: 64_000 });
});

test("a late older edit cannot replace an editor after its submission", async () => {
  const file = memoryFile();
  const controller = createContextPreviewSkipAndEdit(openContextSizes(file));
  await controller.suspend(request(), ids, () => {});
  await controller.handle(skip());

  const olderRead = deferred();
  const newerRead = deferred();
  file.queueReadGate(olderRead.promise);
  file.queueReadGate(newerRead.promise);
  const olderEdit = controller.edit();
  const newerEdit = controller.edit();
  newerRead.resolve();
  const newest = await newerEdit;
  const saved = await controller.handle({
    ...save(64_000),
    editId: [newest.view.editId],
  });
  assert.equal(saved.resumed, true);

  olderRead.resolve();
  const late = await olderEdit;
  assert.equal(late.view, null);
  assert.deepEqual(late.saved, { state: "set", tokens: 64_000 });
});
