import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { createContextPreviewSkipAndEdit } from "../packages/picker/src/context-preview-skip-and-edit.ts";

function memoryFile() {
  let content;
  let writes = 0;
  let failReplace = false;
  return {
    get writes() {
      return writes;
    },
    set failReplace(value) {
      failReplace = value;
    },
    async read() {
      return content;
    },
    async replace(next) {
      if (failReplace) throw new Error("synthetic write failure");
      content = next;
      writes += 1;
    },
  };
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
