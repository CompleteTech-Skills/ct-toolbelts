import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { startUsageContext } from "../packages/core/src/usage-context-bridge.ts";
import { handleContextPromptEdit } from "../packages/picker/src/context-edit-propagation.ts";
import { createContextPromptReturnToPreview } from "../packages/picker/src/context-prompt-return-to-preview.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";

const key = { agent: "sample", model: "first" };
const request = {
  key,
  personPresent: true,
  report: { totalWindow: null, freeSpace: null },
};

function setup() {
  let content;
  const file = {
    writes: 0,
    fail: false,
    async read() {
      return content;
    },
    async replace(text) {
      this.writes++;
      if (this.fail) throw new Error("write failed");
      content = text;
    },
  };
  const store = openContextSizes(file);
  return { file, store, flow: createContextPromptFlow(store) };
}

function save(tokens) {
  return {
    action: ["save-context-size"],
    agent: [key.agent],
    model: [key.model],
    tokens: [tokens],
  };
}

// Submit the displayed button's own form, independent of the number field.
function buttonValues(state, label) {
  const form = state.view.body.find(
    (node) =>
      node.tag === "form" &&
      node.children.some(
        (child) => child.tag === "button" && child.children[0] === label,
      ),
  );
  assert.ok(form, `missing ${label} form`);
  const values = {};
  for (const child of form.children) {
    if (child.tag !== "input") continue;
    const { type, name, value } = child.attrs;
    assert.equal(type, "hidden");
    (values[name] ??= []).push(value);
  }
  assert.deepEqual(values, {
    action: [label === "Cancel" ? "cancel-context-size" : "skip-context-size"],
    agent: [state.key.agent],
    model: [state.key.model],
  });
  return values;
}

test("cancel discards an invalid edit and restores the mid-session estimate", async () => {
  const { file, store, flow } = setup();
  await store.set(key, 32_000);
  const active = {
    ...request,
    phase: "mid-session",
    change: {
      type: "load",
      items: [{ id: "one", kind: "skill", tokens: 500 }],
    },
  };
  const before = await flow.open(active);
  assert.equal(before.freeSpaceLabel, "Free space: 31500 tokens (estimate)");
  const edit = await flow.edit();
  const cancel = buttonValues(edit, "Cancel");
  const invalid = await flow.handle(save("999"));
  assert.deepEqual(invalid.view.attempted, { value: "999", status: "unsaved" });
  assert.deepEqual(await flow.handle(buttonValues(invalid, "Cancel")), {
    ...before,
    cancelled: true,
  });
  const replay = await flow.handle(cancel);
  assert.ok(replay.problem);
  assert.equal(replay.view, null);
  assert.deepEqual(await flow.open(active), before);
  assert.equal(file.writes, 1);

  await flow.edit();
  const retry = await flow.handle(save("999"));
  assert.ok(retry.problem);
  const corrected = await flow.handle(save("64000"));
  assert.equal(corrected.problem, null);
  assert.equal(corrected.view, null);
  assert.equal(corrected.freeSpaceLabel, "Free space: 63500 tokens (estimate)");
  assert.deepEqual(await store.get(key), { state: "set", tokens: 64_000 });
  assert.equal(file.writes, 2);
});

test("cancel after a failed save keeps the last answer and current measured free space", async () => {
  const { file, store, flow } = setup();
  await store.set(key, 32_000);
  await flow.open(request);
  const edit = await flow.edit({
    ...request,
    phase: "mid-session",
    report: { totalWindow: 96_000, freeSpace: 0 },
  });
  file.fail = true;
  const failed = await flow.handle(save("48000"));
  assert.equal(failed.view.attempted.status, "save unconfirmed");
  const cancelled = await flow.handle(buttonValues(failed, "Cancel"));
  assert.deepEqual(cancelled, { ...edit, view: null, cancelled: true });
  assert.equal(cancelled.userSetting, 32_000);
  assert.deepEqual(cancelled.chosen, { tokens: 96_000, estimate: false });
  assert.equal(cancelled.estimate, false);
  assert.equal(cancelled.freeSpaceLabel, "Free space: 0 tokens");
  assert.equal(file.writes, 2);
  assert.deepEqual(await store.get(key), cancelled.saved);
});

for (const userSetting of [32_000, null]) {
  test(`cancelling an edit of ${userSetting ?? "a skip"} keeps a newer save in the live score and store`, async () => {
    const { file, store, flow } = setup();
    if (userSetting === null) await store.skip(key);
    else await store.set(key, userSetting);
    const edit = await flow.edit(request);
    const other = createContextPromptFlow(store);
    await other.edit(request);
    const updated = await handleContextPromptEdit({
      flow: other,
      key,
      state: startUsageContext({ report: request.report, userSetting }),
      values: save("64000"),
    });
    assert.equal(updated.applied, true);
    assert.equal(updated.scoreInput.totalContext, 64_000);

    const cancelled = await handleContextPromptEdit({
      flow,
      key,
      state: updated.state,
      values: buttonValues(edit, "Cancel"),
    });
    assert.equal(cancelled.problem, null);
    assert.equal(
      cancelled.prompt.freeSpaceLabel,
      userSetting === null
        ? "Free space not known"
        : "Free space: 32000 tokens (estimate)",
    );
    assert.deepEqual(await store.get(key), { state: "set", tokens: 64_000 });
    assert.equal(file.writes, 2);
    assert.equal(cancelled.scoreInput.totalContext, 64_000);
    assert.equal(
      cancelled.freeSpaceLabel,
      "Free space: 64000 tokens (estimate)",
    );
    assert.equal(cancelled.applied, false);
    assert.equal(cancelled.state, updated.state);
    assert.equal(cancelled.prompt.cancelled, true);
    assert.equal(
      updated.prompt.freeSpaceLabel,
      "Free space: 64000 tokens (estimate)",
    );
    assert.deepEqual(await flow.open(request), updated.prompt);
  });
}

test("resuming a preview keeps the Cancel outcome on the returned prompt", async () => {
  const { file, store } = setup();
  await store.set(key, 32_000);
  const preview = createContextPromptReturnToPreview(store);
  let resumed;
  await preview.suspend(request, ["skill:one"], ({ state }) => {
    resumed = state;
  });
  const edit = await preview.edit();
  const result = await preview.handle(buttonValues(edit, "Cancel"));
  assert.equal(result.resumed, true);
  assert.equal(resumed.cancelled, true);
  assert.equal(result.state.cancelled, true);
  assert.equal(file.writes, 1);
});

test("Not sure replaces an answer while cancel preserves a previous skip", async () => {
  const { file, store, flow } = setup();
  await store.set(key, 32_000);
  const edit = await flow.edit(request);
  const skipped = await flow.handle(buttonValues(edit, "Not sure"));
  assert.deepEqual(skipped.saved, { state: "skipped" });
  assert.equal(skipped.freeSpaceLabel, "Free space not known");
  assert.equal(file.writes, 2);
  const cancel = buttonValues(await flow.edit(), "Cancel");
  assert.deepEqual(await flow.handle(cancel), { ...skipped, cancelled: true });
  assert.deepEqual(await createContextPromptFlow(store).open(request), skipped);
  assert.equal(file.writes, 2);
});

test("only the displayed agent and model can cancel their edit", async () => {
  const { file, store, flow } = setup();
  const other = { ...key, model: "second" };
  await store.set(key, 32_000);
  await store.set(other, 64_000);
  const original = await flow.open(request);
  const stale = buttonValues(await flow.edit(), "Cancel");
  const edit = await flow.edit({ ...request, key: other });
  const current = buttonValues(edit, "Cancel");
  for (const values of [
    stale,
    { ...current, agent: ["different"] },
    { ...current, model: [] },
    { ...current, agent: [key.agent, key.agent] },
    { ...current, action: [...current.action, "skip-context-size"] },
  ]) {
    const refused = await flow.handle(values);
    assert.ok(refused.problem);
    assert.deepEqual(refused.saved, edit.saved);
    assert.deepEqual(buttonValues(refused, "Cancel"), current);
  }
  assert.deepEqual(await flow.handle(current), {
    ...edit,
    view: null,
    cancelled: true,
  });
  assert.deepEqual(await flow.open(request), original);
  assert.equal(file.writes, 2);
});

test("the first question offers only Save and Not sure, including after errors", async () => {
  const { file, flow } = setup();
  const initial = await flow.open(request);
  const invalid = await flow.handle(save("999"));
  const refused = await flow.handle({
    action: ["cancel-context-size"],
    agent: [key.agent],
    model: [key.model],
  });
  assert.ok(refused.problem);
  file.fail = true;
  const failed = await flow.handle(save("32000"));
  assert.ok(failed.problem);
  for (const state of [initial, invalid, refused, failed]) {
    assert.equal(state.shouldPrompt, true);
    assert.deepEqual(state.saved, { state: "unasked" });
    assert.deepEqual(
      state.view.body
        .filter((node) => node.tag === "form")
        .map(
          (form) =>
            form.children.find((child) => child.tag === "button").children[0],
        ),
      ["Save", "Not sure"],
    );
  }
  assert.equal(file.writes, 1);
  file.fail = false;
  const answered = await flow.handle(save("32000"));
  assert.equal(answered.view, null);
  assert.deepEqual(await flow.open(request), answered);
  assert.equal(file.writes, 2);
});
