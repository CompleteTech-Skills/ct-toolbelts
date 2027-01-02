import assert from "node:assert/strict";
import test from "node:test";
import { createPiContextPromptKeyboard } from "../packages/adapters/pi/src/context-prompt-keyboard.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { startUsageContext } from "../packages/core/src/usage-context-bridge.ts";
import {
  applyContextPromptEdit,
  handleContextPromptEdit,
} from "../packages/picker/src/context-edit-propagation.ts";
import { createContextPromptReturnToPreview } from "../packages/picker/src/context-prompt-return-to-preview.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";

const key = { agent: "sample", model: "first" };
const request = {
  key,
  personPresent: true,
  report: { totalWindow: null, freeSpace: null },
};

function measuredRequest() {
  return {
    ...request,
    phase: "mid-session",
    report: { totalWindow: null, freeSpace: 7_000 },
  };
}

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

// Submit only the inputs belonging to the displayed button's form.
function buttonValues(state, label, tokens) {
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
    assert.equal(type, name === "tokens" ? "number" : "hidden");
    (values[name] ??= []).push(name === "tokens" ? tokens : value);
  }
  if (label === "Cancel") {
    assert.equal(values.editId.length, 1);
    assert.ok(values.editId[0].length > 0);
  }
  assert.deepEqual(values, {
    action: [
      label === "Cancel"
        ? "cancel-context-size"
        : label === "Save"
          ? "save-context-size"
          : "skip-context-size",
    ],
    agent: [state.key.agent],
    model: [state.key.model],
    ...(label === "Save" ? { tokens: [tokens] } : {}),
    ...(values.editId ? { editId: values.editId } : {}),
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

for (const path of ["without editing", "after a failed callback"]) {
  test(`direct cancellation ${path} preserves a newer live score`, async () => {
    const { file, store, flow } = setup();
    await store.set(key, 32_000);
    const preview = createContextPromptReturnToPreview(store);
    const retry = path === "after a failed callback";
    const attempts = [];
    await preview.suspend(request, ["one"], ({ state }) => {
      attempts.push(state);
      if (retry && attempts.length === 1)
        throw new Error("preview unavailable");
    });
    if (retry) await preview.edit();

    await flow.edit(request);
    const live = await handleContextPromptEdit({
      flow,
      key,
      state: startUsageContext({ report: request.report, userSetting: 32_000 }),
      values: save("64000"),
    });
    assert.equal(live.applied, true);
    if (retry) await assert.rejects(preview.cancel(), /preview unavailable/);
    assert.equal(await preview.cancel(), true);
    assert.equal(attempts.length, retry ? 2 : 1);
    const prompt = attempts.at(-1);
    const result = applyContextPromptEdit({ key, prompt, state: live.state });
    assert.equal(result.applied, false);
    assert.equal(result.state, live.state);
    assert.equal(result.scoreInput.totalContext, 64_000);
    assert.equal(prompt.cancelled, true);
    assert.equal(prompt.saved.tokens, 32_000);
    assert.equal((await store.get(key)).tokens, 64_000);
    assert.equal(file.writes, 2);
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

test("replaying Cancel cannot open an editor on a new selection for the same pair", async () => {
  const { store } = setup();
  await store.set(key, 32_000);
  const preview = createContextPromptReturnToPreview(store);
  await preview.suspend(request, ["one"], () => {});
  const cancel = buttonValues(await preview.edit(), "Cancel");
  assert.equal((await preview.handle(cancel)).resumed, true);

  const resumed = [];
  const closed = await preview.suspend(request, ["two"], (value) =>
    resumed.push(value),
  );
  assert.equal(closed.view, null);
  const refused = await preview.handle(cancel);
  assert.equal(refused.resumed, false);
  assert.ok(refused.state.problem);
  assert.equal(refused.state.view, null);
  assert.deepEqual(resumed, []);
  assert.equal(await preview.resume(), true);
  assert.deepEqual(resumed, [{ selectedItemIds: ["two"], state: closed }]);
});

test("an answer cannot reopen a closed preview editor for the same pair", async () => {
  const { store, file } = setup();
  await store.set(key, 32_000);
  const preview = createContextPromptReturnToPreview(store);
  const resumed = [];
  const closed = await preview.suspend(request, ["two"], (value) =>
    resumed.push(value),
  );
  assert.equal(closed.view, null);
  for (const values of [
    save("64000"),
    { action: ["skip-context-size"], agent: [key.agent], model: [key.model] },
  ]) {
    const refused = await preview.handle(values);
    assert.equal(refused.resumed, false);
    assert.ok(refused.state.problem);
    assert.equal(refused.state.view, null);
  }
  assert.equal(file.writes, 1);
  assert.deepEqual(resumed, []);
  assert.equal(await preview.resume(), true);
  assert.deepEqual(resumed, [{ selectedItemIds: ["two"], state: closed }]);
});

test("an old Cancel cannot discard a newer selection's correction for the same pair", async () => {
  const { store, file } = setup();
  await store.set(key, 32_000);
  const preview = createContextPromptReturnToPreview(store);
  await preview.suspend(request, ["one"], () => {});
  const old = buttonValues(await preview.edit(), "Cancel");
  assert.equal((await preview.handle(old)).resumed, true);

  const resumed = [];
  await preview.suspend(request, ["two"], (value) => resumed.push(value));
  const edit = await preview.edit();
  const current = buttonValues(edit, "Cancel");
  const draft = await preview.handle(buttonValues(edit, "Save", "999"));
  assert.deepEqual(buttonValues(draft.state, "Cancel"), current);
  await store.set(key, 48_000);
  const latest = measuredRequest();
  const refused = await preview.handle(old, latest);
  assert.equal(refused.state.freeSpaceLabel, "Free space: 7000 tokens");
  latest.report.freeSpace = 0;
  assert.equal(refused.resumed, false);
  assert.ok(refused.state.problem);
  assert.deepEqual(refused.state.saved, draft.state.saved);
  assert.deepEqual(refused.state.view.attempted, draft.state.view.attempted);
  assert.deepEqual(buttonValues(refused.state, "Cancel"), current);
  assert.deepEqual(resumed, []);

  const result = await preview.handle(current);
  assert.equal(result.state.cancelled, true);
  assert.deepEqual(result.state.saved, draft.state.saved);
  assert.equal(result.state.freeSpaceLabel, "Free space: 7000 tokens");
  assert.deepEqual(resumed, [
    { selectedItemIds: ["two"], state: result.state },
  ]);
  assert.equal((await store.get(key)).tokens, 48_000);
  assert.equal(file.writes, 2);
});

test("only the current edit can cancel a failed correction of a skip", async () => {
  const { store, flow, file } = setup();
  await store.skip(key);
  const old = buttonValues(await flow.edit(request), "Cancel");
  const current = buttonValues(await flow.edit(), "Cancel");
  file.fail = true;
  const failed = await flow.handle(save("0048000"));
  assert.equal(failed.view.attempted.status, "save unconfirmed");
  assert.deepEqual(buttonValues(failed, "Cancel"), current);
  const { editId, ...missingId } = current;
  for (const values of [
    old,
    missingId,
    { ...current, editId: [] },
    { ...current, editId: [...editId, ...editId] },
  ]) {
    const refused = await flow.handle(values);
    assert.ok(refused.problem);
    assert.equal(refused.cancelled, undefined);
    assert.deepEqual(refused.view.attempted, failed.view.attempted);
    assert.deepEqual(buttonValues(refused, "Cancel"), current);
  }
  assert.equal((await flow.handle(current)).cancelled, true);
  assert.deepEqual(await store.get(key), { state: "skipped" });
  assert.equal(file.writes, 2);
});

for (const unavailable of ["missing", "unreadable"]) {
  test(`Cancel uses the last answer and latest matching report with ${unavailable} settings`, async () => {
    const { store, file } = setup();
    if (unavailable === "missing") await store.set(key, 32_000);
    else await store.skip(key);
    const preview = createContextPromptReturnToPreview(store);
    const resumed = [];
    await preview.suspend(request, ["one"], (value) => resumed.push(value));
    const edit = await preview.edit();
    const draft = await preview.handle(buttonValues(edit, "Save", "999"));
    const cancel = buttonValues(draft.state, "Cancel");
    let reads = 0;
    file.read = async () => {
      reads++;
      if (unavailable === "unreadable") throw new Error("read failed");
      return undefined;
    };
    const latest = {
      ...request,
      phase: "mid-session",
      report: { totalWindow: 96_000, freeSpace: 7_000 },
    };
    const result = await preview.handle(cancel, latest);
    assert.equal(result.resumed, true);
    assert.equal(result.state.cancelled, true);
    assert.equal(result.state.view, null);
    assert.deepEqual(result.state.saved, draft.state.saved);
    assert.equal(result.state.freeSpaceLabel, "Free space: 7000 tokens");
    assert.deepEqual(resumed, [
      { selectedItemIds: ["one"], state: result.state },
    ]);
    assert.equal(reads, 0);
    assert.equal(file.writes, 1);
  });
}

test("a mismatched Cancel cannot refresh the answer behind an open editor", async () => {
  const { store, file } = setup();
  await store.set(key, 32_000);
  const preview = createContextPromptReturnToPreview(store);
  await preview.suspend(request, ["one"], () => {});
  const edit = await preview.edit();
  const cancel = buttonValues(edit, "Cancel");
  await store.set(key, 64_000);
  for (const values of [
    { ...cancel, agent: ["other"] },
    { ...cancel, model: ["other"] },
    { ...cancel, action: [...cancel.action, "skip-context-size"] },
  ]) {
    const refused = await preview.handle(values);
    assert.equal(refused.resumed, false);
    assert.ok(refused.state.problem);
    assert.deepEqual(refused.state.saved, edit.saved);
  }
  const result = await preview.handle(cancel);
  assert.equal(
    result.state.freeSpaceLabel,
    "Free space: 32000 tokens (estimate)",
  );
  assert.equal((await store.get(key)).tokens, 64_000);
  assert.equal(file.writes, 2);
});

const secondRequest = { ...request, key: { ...key, model: "second" } };

for (const action of ["Save", "Not sure"]) {
  const expected =
    action === "Save" ? { state: "set", tokens: 64_000 } : { state: "skipped" };

  test(`standalone ${action} checks the latest agent and model without a settings refresh`, async () => {
    const { store, file, flow } = setup();
    await store.set(key, 32_000);
    const edit = await flow.edit(request);
    const values = buttonValues(edit, action, "64000");
    for (const other of [
      secondRequest,
      { ...request, key: { ...key, agent: "other" } },
    ]) {
      const rejected = await flow.handle(values, other);
      assert.match(rejected.problem, /does not match/i);
      assert.deepEqual(rejected.saved, edit.saved);
      assert.deepEqual(
        buttonValues(rejected, "Cancel"),
        buttonValues(edit, "Cancel"),
      );
    }
    assert.deepEqual(await store.get(key), edit.saved);
    assert.equal(file.writes, 1);
  });

  test(`standalone ${action} copies the latest report without a settings refresh`, async () => {
    const { store, file, flow } = setup();
    await store.set(key, 32_000);
    const edit = await flow.edit(request);
    const latest = measuredRequest();
    const pending = flow.handle(buttonValues(edit, action, "64000"), latest);
    latest.report.freeSpace = 0;
    const result = await pending;
    assert.equal(result.problem, null);
    assert.equal(result.freeSpaceLabel, "Free space: 7000 tokens");
    assert.equal(result.estimate, false);
    assert.deepEqual(result.saved, expected);
    assert.deepEqual(await store.get(key), expected);
    assert.equal(file.writes, 2);
  });

  test(`invalid token fields cannot displace a pending ${action}`, async () => {
    const { store, file } = setup();
    await store.set(key, 32_000);
    const preview = createContextPromptReturnToPreview(store);
    const resumed = [];
    await preview.suspend(request, ["one"], (value) => resumed.push(value));
    const edit = await preview.edit();
    const draft = await preview.handle(buttonValues(edit, "Save", "999"));
    const get = store.get;
    const read = Promise.withResolvers();
    let reads = 0;
    store.get = (key) => (++reads === 1 ? read.promise : get(key));
    const pending = preview.handle(buttonValues(edit, action, "64000"));
    const { tokens, ...missing } = buttonValues(edit, "Save", "32000");
    for (const values of [
      { ...missing, tokens: [...tokens, "48000"] },
      missing,
      { ...missing, tokens: [] },
      { ...missing, tokens: [48000] },
      buttonValues(edit, "Save", "32K"),
      buttonValues(edit, "Save", "998"),
      buttonValues(edit, "Save", "100000001"),
    ]) {
      const rejected = await preview.handle(values);
      assert.equal(rejected.resumed, false);
      assert.ok(rejected.state.problem);
      assert.deepEqual(
        rejected.state.view.attempted,
        draft.state.view.attempted,
      );
    }
    store.get = get;
    read.resolve(edit.saved);
    const result = await pending;
    assert.equal(result?.resumed, true);
    assert.equal(reads, 1);
    assert.deepEqual(result.state.saved, expected);
    assert.deepEqual(resumed, [
      { selectedItemIds: ["one"], state: result.state },
    ]);
    assert.deepEqual(await store.get(key), expected);
    assert.equal(file.writes, 2);
  });

  test(`a rejected ${action} cannot interrupt the displayed model's pending Save`, async () => {
    const { store, file } = setup();
    await store.set(key, 32_000);
    const preview = createContextPromptReturnToPreview(store);
    const resumed = [];
    await preview.suspend(request, ["one"], (value) => resumed.push(value));
    const edit = await preview.edit();
    const other = buttonValues(edit, action, "48000");
    const get = store.get;
    const read = Promise.withResolvers();
    let reads = 0;
    store.get = (key) => (++reads === 1 ? read.promise : get(key));

    const pending = preview.handle(buttonValues(edit, "Save", "64000"));
    for (const values of [
      { ...other, model: ["second"] },
      { ...other, agent: ["other"] },
      { ...other, model: [key.model, key.model] },
      { ...other, agent: [] },
      { ...other, action: [...other.action, "skip-context-size"] },
    ]) {
      const rejected = await preview.handle(values, measuredRequest());
      assert.equal(rejected.resumed, false);
      assert.ok(rejected.state.problem);
    }
    store.get = get;
    read.resolve(edit.saved);
    const result = await pending;
    assert.equal(result?.resumed, true);
    assert.equal(result.state.freeSpaceLabel, "Free space: 7000 tokens");
    assert.equal(reads, 1);
    assert.deepEqual(resumed, [
      { selectedItemIds: ["one"], state: result.state },
    ]);
    assert.deepEqual(await store.get(key), { state: "set", tokens: 64_000 });
    assert.equal(file.writes, 2);
  });
}

test("a standalone correction can refresh the answer without replacing the request", async () => {
  const { store, flow } = setup();
  await store.set(key, 32_000);
  const edit = await flow.edit(measuredRequest());
  await store.set(key, 48_000);
  const refreshed = await store.get(key);
  const failed = await flow.handle(save("999"), undefined, refreshed);
  assert.ok(failed.problem);
  assert.deepEqual(failed.saved, refreshed);
  refreshed.tokens = 64_000;
  const cancelled = await flow.handle(buttonValues(edit, "Cancel"));
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.saved.tokens, 48_000);
  assert.equal(cancelled.freeSpaceLabel, "Free space: 7000 tokens");
});

test("a rejected standalone Cancel keeps a matching report for the current edit", async () => {
  const { store, flow, file } = setup();
  await store.set(key, 32_000);
  const old = buttonValues(await flow.edit(request), "Cancel");
  const current = buttonValues(await flow.edit(), "Cancel");
  const draft = await flow.handle(save("999"));
  const refused = await flow.handle(old, measuredRequest());
  assert.ok(refused.problem);
  assert.deepEqual(refused.view.attempted, draft.view.attempted);
  const cancelled = await flow.handle(current);
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.freeSpaceLabel, "Free space: 7000 tokens");
  assert.deepEqual(cancelled.saved, draft.saved);
  assert.equal(file.writes, 1);
});

test("a failed settings read leaves the next correction free to refresh", async () => {
  const { store } = setup();
  await store.set(key, 32_000);
  const preview = createContextPromptReturnToPreview(store);
  await preview.suspend(request, ["one"], () =>
    assert.fail("unexpected resume"),
  );
  const edit = await preview.edit();
  const get = store.get;
  store.get = async () => {
    throw new Error("read failed");
  };
  await assert.rejects(
    preview.handle(buttonValues(edit, "Save", "64000")),
    /read failed/,
  );
  store.get = get;
  await store.set(key, 48_000);
  const correction = await preview.handle(buttonValues(edit, "Save", "999"));
  assert.equal(correction.resumed, false);
  assert.equal(correction.state.view.attempted.value, "999");
  assert.equal(correction.state.saved.tokens, 48_000);
});

test("a preview submits the values it checked before the settings read", async () => {
  const { store } = setup();
  await store.set(key, 32_000);
  const preview = createContextPromptReturnToPreview(store);
  await preview.suspend(request, ["one"], () => {});
  const edit = await preview.edit();
  const read = Promise.withResolvers();
  const get = store.get;
  store.get = () => read.promise;
  const values = buttonValues(edit, "Save", "64000");
  const active = {
    ...request,
    phase: "mid-session",
    change: {
      type: "load",
      items: [{ id: "one", kind: "skill", tokens: 500 }],
    },
  };
  const saving = preview.handle(values, active);
  values.tokens[0] = "48000";
  values.action[0] = "skip-context-size";
  active.change.items[0].tokens = 1000;
  store.get = get;
  read.resolve(edit.saved);
  const result = await saving;
  assert.equal(result.resumed, true);
  assert.deepEqual(await store.get(key), { state: "set", tokens: 64_000 });
  assert.equal(
    result.state.freeSpaceLabel,
    "Free space: 63500 tokens (estimate)",
  );
});

for (const action of ["Cancel", "Save"]) {
  test(`a pending ${action} cannot resume another model while its settings load`, async () => {
    const { store, file } = setup();
    await store.set(key, 32_000);
    const preview = createContextPromptReturnToPreview(store);
    const resumed = [];
    await preview.suspend(request, ["one"], () =>
      assert.fail("stale callback"),
    );
    const edit = await preview.edit();
    const first = Promise.withResolvers();
    const second = Promise.withResolvers();
    store.get = ({ model }) =>
      model === key.model ? first.promise : second.promise;

    const submitting = preview.handle(buttonValues(edit, action, "64000"));
    const opening = preview.suspend(secondRequest, ["two"], (value) =>
      resumed.push(value),
    );
    first.resolve(edit.saved);
    const stale = await submitting;
    second.resolve({ state: "unasked" });
    const state = await opening;
    assert.deepEqual(resumed, []);
    assert.equal(stale, null);
    assert.equal(file.writes, 1);
    assert.equal(await preview.resume(), true);
    assert.deepEqual(resumed, [{ selectedItemIds: ["two"], state }]);
    assert.deepEqual(state.key, secondRequest.key);
    assert.deepEqual(state.saved, { state: "unasked" });
  });
}

for (const action of ["Save", "Not sure"]) {
  test(`a pending ${action} cannot write or resume during the Cancel callback`, async () => {
    const { store, file } = setup();
    await store.set(key, 32_000);
    const preview = createContextPromptReturnToPreview(store);
    const started = Promise.withResolvers();
    const finish = Promise.withResolvers();
    const resumed = [];
    await preview.suspend(request, ["one"], async (value) => {
      resumed.push(value);
      if (resumed.length === 1) {
        started.resolve();
        await finish.promise;
      }
    });
    const edit = await preview.edit();
    const read = Promise.withResolvers();
    const get = store.get;
    store.get = () => read.promise;
    const pending = preview.handle(buttonValues(edit, action, "64000"));
    const cancelling = preview.handle(buttonValues(edit, "Cancel"));
    await started.promise;
    store.get = get;
    read.resolve(edit.saved);
    const stale = await pending;
    finish.resolve();
    const result = await cancelling;
    assert.equal(file.writes, 1);
    assert.deepEqual(await store.get(key), edit.saved);
    assert.equal(stale, null);
    assert.equal(result.resumed, true);
    assert.equal(result.state.cancelled, true);
    assert.deepEqual(resumed, [
      { selectedItemIds: ["one"], state: result.state },
    ]);
    assert.equal(await preview.resume(), false);
  });
}

test("a failed Cancel callback allows retry without reviving a pending Save", async () => {
  const { store, file } = setup();
  await store.set(key, 32_000);
  const preview = createContextPromptReturnToPreview(store);
  const attempts = [];
  await preview.suspend(request, ["one"], async (value) => {
    attempts.push(value);
    if (attempts.length === 1) throw new Error("preview unavailable");
  });
  const edit = await preview.edit();
  const read = Promise.withResolvers();
  store.get = () => read.promise;
  const pending = preview.handle(buttonValues(edit, "Save", "64000"));
  await assert.rejects(preview.cancel(), /preview unavailable/);
  read.resolve({ state: "set", tokens: 48_000 });
  assert.equal(await pending, null);
  assert.equal(await preview.cancel(), true);
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[1], attempts[0]);
  assert.deepEqual(attempts[1].state.saved, edit.saved);
  assert.equal(attempts[1].state.cancelled, true);
  assert.equal(file.writes, 1);
});

test("only one callback can run for a selection, even on a retry", async () => {
  const { store, file } = setup();
  await store.set(key, 32_000);
  const preview = createContextPromptReturnToPreview(store);
  const attempts = [];
  await preview.suspend(request, ["one"], async (value) => {
    attempts.push(value);
    if (attempts.length === 1) {
      assert.equal(await preview.resume(), false);
      assert.equal(await preview.cancel(), false);
      assert.equal(await preview.handle(save("64000")), null);
      throw new Error("preview unavailable");
    }
  });
  const cancel = buttonValues(await preview.edit(), "Cancel");
  await assert.rejects(preview.handle(cancel), /preview unavailable/);
  assert.equal(await preview.resume(), true);
  assert.equal(attempts.length, 2);
  assert.notEqual(attempts[1].state, attempts[0].state);
  assert.deepEqual(attempts[1].state, attempts[0].state);
  assert.equal(attempts[1].state.cancelled, true);
  assert.equal(file.writes, 1);
});

for (const action of ["Save", "Not sure"]) {
  test(`a standalone ${action} declines both forms of cancellation while writing`, async () => {
    const { store, file, flow } = setup();
    await store.set(key, 32_000);
    const edit = await flow.edit(request);
    const cancel = buttonValues(edit, "Cancel");
    const writing = Promise.withResolvers();
    const finish = Promise.withResolvers();
    const replace = file.replace;
    file.replace = async (text) => {
      writing.resolve();
      await finish.promise;
      return replace.call(file, text);
    };
    const state = startUsageContext({
      report: request.report,
      userSetting: 32_000,
    });
    const pending = handleContextPromptEdit({
      flow,
      key,
      state,
      values: buttonValues(edit, action, "64000"),
    });
    await writing.promise;
    const cancelled = await handleContextPromptEdit({
      flow,
      key,
      state,
      values: cancel,
    });
    const dismissed = flow.dismiss(loadRequest(null, "other", 10));
    finish.resolve();
    const result = await pending;
    for (const refused of [cancelled.prompt, dismissed]) {
      assert.ok(refused.problem);
      assert.equal(refused.cancelled, undefined);
      assert.deepEqual(buttonValues(refused, "Cancel"), cancel);
    }
    assert.deepEqual(dismissed.context.items, edit.context.items);
    assert.deepEqual(result.prompt.context.items, edit.context.items);
    assert.equal(cancelled.applied, false);
    assert.equal(cancelled.state, state);
    assert.equal(result.applied, true);
    assert.equal(
      result.scoreInput.totalContext,
      action === "Save" ? 64_000 : undefined,
    );
    assert.deepEqual(await store.get(key), result.prompt.saved);
    assert.equal(file.writes, 2);
    assert.equal(flow.dismiss().cancelled, true);
  });
}

test("a pending write cannot block cancellation in a reopened edit", async () => {
  const { store, flow } = setup();
  await store.set(key, 32_000);
  await flow.edit(request);
  const write = Promise.withResolvers();
  store.set = () => write.promise;
  const pending = flow.handle(save("64000"));
  const reopened = await flow.edit();
  const result = await flow.handle(buttonValues(reopened, "Cancel"));
  assert.equal(result.cancelled, true);
  write.reject(new Error("write failed"));
  assert.ok((await pending).problem);
  assert.equal(flow.dismiss().problem, null);
});

test("Cancel cannot resume a preview once its Save has started writing", async () => {
  const { store, file } = setup();
  await store.set(key, 32_000);
  const preview = createContextPromptReturnToPreview(store);
  const resumed = [];
  await preview.suspend(request, ["one"], (value) => resumed.push(value));
  const edit = await preview.edit();
  const cancel = buttonValues(edit, "Cancel");
  const writing = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const set = store.set;
  store.set = async (...args) => {
    writing.resolve();
    await finish.promise;
    return set(...args);
  };
  const saving = preview.handle(buttonValues(edit, "Save", "64000"));
  await writing.promise;
  const lateCancel = await preview.handle(cancel);
  finish.resolve();
  const result = await saving;
  assert.equal(lateCancel, null);
  assert.equal(result.resumed, true);
  assert.equal(result.state.saved.tokens, 64_000);
  assert.deepEqual(resumed, [
    { selectedItemIds: ["one"], state: result.state },
  ]);
  assert.equal(file.writes, 2);
});

test("finishing a Cancel callback leaves a newer selection for the same pair suspended", async () => {
  const { store } = setup();
  await store.set(key, 32_000);
  const preview = createContextPromptReturnToPreview(store);
  const resumed = [];
  await preview.suspend(request, ["one"], async () => {
    await preview.suspend(request, ["two"], (value) => resumed.push(value));
  });
  const result = await preview.handle(
    buttonValues(await preview.edit(), "Cancel"),
  );
  assert.equal(result.resumed, true);
  assert.equal(await preview.resume(), true);
  assert.deepEqual(resumed[0].selectedItemIds, ["two"]);
  assert.equal(resumed[0].state.cancelled, undefined);
});

test("cancelling a preview edit directly discards its draft without reading settings", async () => {
  const { store, file } = setup();
  await store.set(key, 32_000);
  const preview = createContextPromptReturnToPreview(store);
  let resumed;
  await preview.suspend(request, ["one"], ({ state }) => {
    resumed = state;
  });
  const edit = await preview.edit();
  await preview.handle(buttonValues(edit, "Save", "999"));
  file.read = async () => {
    throw new Error("read failed");
  };
  assert.equal(await preview.cancel(), true);
  assert.deepEqual(resumed, { ...edit, view: null, cancelled: true });
  assert.equal(file.writes, 1);
});

for (const operation of ["open", "edit", "refresh after save"]) {
  test(`a late ${operation} cannot replace a newer preview's state`, async () => {
    const { store } = setup();
    const preview = createContextPromptReturnToPreview(store);
    const staleCallback = () => assert.fail("stale callback");
    if (operation !== "open")
      await preview.suspend(request, ["one"], staleCallback);
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    const get = store.get;
    let reads = 0;
    store.get = async (pair) => {
      if (
        pair.model === key.model &&
        ++reads === (operation === "refresh after save" ? 2 : 1)
      ) {
        started.resolve();
        await release.promise;
      }
      return get(pair);
    };
    let pending;
    if (operation === "open")
      pending = preview.suspend(request, ["one"], staleCallback);
    else if (operation === "edit") pending = preview.edit();
    else pending = preview.handle(save("64000"));
    await started.promise;
    const resumed = [];
    const state = await preview.suspend(secondRequest, ["two"], (value) =>
      resumed.push(value),
    );
    release.resolve();
    await pending;
    assert.deepEqual(resumed, []);
    assert.equal(await preview.resume(), true);
    assert.deepEqual(resumed, [{ selectedItemIds: ["two"], state }]);
  });
}

function loadRequest(freeSpace = null, id = "one", tokens = 2_400) {
  return {
    ...request,
    phase: "mid-session",
    report: { totalWindow: null, freeSpace },
    change: {
      type: "load",
      items: [{ id, kind: "skill", tokens }],
    },
  };
}

function assertMeasured(state) {
  assert.equal(state.freeSpaceLabel, "Free space: 7000 tokens");
  assert.equal(state.estimate, false);
  assert.equal(state.scoreInput.freeContext, 7_000);
  const score = calculateLoadScore(state.scoreInput);
  assert.equal(score.display, "86.2");
  assert.equal(score.level, "strong-warning");
}

test("a standalone edit and Cancel keep the last measurement received during the read", async () => {
  const { store, file, flow } = setup();
  await store.set(key, 32_000);
  const initial = await flow.open(loadRequest());
  assert.equal(initial.freeSpaceLabel, "Free space: 29600 tokens (estimate)");
  const pending = flow.edit();
  flow.refresh(loadRequest(8_000));
  const latest = loadRequest(7_000);
  assertMeasured(flow.refresh(latest));
  latest.report.freeSpace = 0;
  const edit = await pending;
  const cancelled = await flow.handle(buttonValues(edit, "Cancel"));
  assert.equal(cancelled.cancelled, true);
  assert.deepEqual(cancelled.saved, initial.saved);
  assertMeasured(cancelled);
  assertMeasured(edit);
  assert.equal(file.writes, 1);
});

test("reopening the same load combines a new answer with a report received during the read", async () => {
  const { store, flow } = setup();
  await flow.open(loadRequest());
  await store.skip(key);
  const pending = flow.open(loadRequest());
  assertMeasured(flow.refresh(loadRequest(7_000)));
  const reopened = await pending;
  assert.deepEqual(reopened.saved, { state: "skipped" });
  assert.equal(reopened.view, null);
  assertMeasured(reopened);
});

test("a refresh of the displayed load cannot replace a different load opening for the same pair", async () => {
  const { store, flow } = setup();
  await store.set(key, 32_000);
  await flow.open(loadRequest());
  const next = loadRequest(7_000, "two");
  const pending = flow.edit(next);
  flow.refresh(loadRequest(40_000));
  const edit = await pending;
  const cancelled = await flow.handle(buttonValues(edit, "Cancel"));
  assert.deepEqual(cancelled.context.items, next.change.items);
  assertMeasured(cancelled);
});

test("an unrelated refresh cannot displace the last report for a pending edit", async () => {
  const { store, flow } = setup();
  await store.skip(key);
  await flow.open(loadRequest());
  const pending = flow.edit(loadRequest());
  flow.refresh(loadRequest(7_000));
  flow.refresh(loadRequest(40_000, "other", 10));
  const edit = await pending;
  const cancelled = await flow.handle(buttonValues(edit, "Cancel"));
  assert.deepEqual(cancelled.context.items, loadRequest().change.items);
  assertMeasured(cancelled);
});

test("a mid-session measurement during a standalone edit read supersedes the start estimate", async () => {
  const { store, flow } = setup();
  await store.set(key, 32_000);
  await flow.open({ ...request, phase: "start" });
  const pending = flow.edit();
  flow.refresh(measuredRequest());
  const edit = await pending;
  const cancelled = await flow.handle(buttonValues(edit, "Cancel"));
  assert.equal(cancelled.freeSpaceLabel, "Free space: 7000 tokens");
  assert.equal(cancelled.scoreInput.freeContext, 7_000);
});

for (const action of ["Cancel", "Save", "Not sure"]) {
  test(`a stale ${action} cannot change the items scored by a pending preview Save`, async () => {
    const { store, file } = setup();
    await store.set(key, 32_000);
    const preview = createContextPromptReturnToPreview(store);
    const first = loadRequest(7_000, "one", 10);
    await preview.suspend(first, ["one"], () => {});
    const old = await preview.edit();
    const stale = buttonValues(old, action, "48000");
    await preview.handle(buttonValues(old, "Cancel"));

    const resumed = [];
    const second = loadRequest(action === "Cancel" ? 7_000 : null, "two");
    await preview.suspend(second, ["two"], (value) => resumed.push(value));
    const edit = await preview.edit();
    const read = Promise.withResolvers();
    const get = store.get;
    store.get = () => read.promise;
    const pending = preview.handle(buttonValues(edit, "Save", "64000"));
    store.get = get;
    const refused = await preview.handle(stale, first);
    assert.equal(refused.resumed, false);
    assert.match(refused.state.problem, /edit/i);
    assert.deepEqual(resumed, []);
    read.resolve(edit.saved);
    const result = await pending;
    assert.equal(result.resumed, true);
    assert.equal(result.state.saved.tokens, 64_000);
    assert.equal(resumed.length, 1);
    assert.deepEqual(resumed[0].selectedItemIds, ["two"]);
    for (const state of [resumed[0].state, result.state, refused.state]) {
      assert.deepEqual(state.context.items, second.change.items);
      assertMeasured(state);
    }
    assert.equal(file.writes, 2);
  });
}

test("a rejected standalone form can refresh capacity without replacing the current load or its residents", async () => {
  const { store, flow } = setup();
  await store.set(key, 32_000);
  const first = loadRequest(7_000, "one", 10);
  const stale = buttonValues(await flow.edit(first), "Cancel");
  const second = loadRequest(null, "two");
  second.previousContext = (
    await flow.open(loadRequest(null, "resident", 100))
  ).context;
  const edit = await flow.edit(second);
  const rejected = await flow.handle(stale, first);
  assert.match(rejected.problem, /edit/i);
  const cancelled = await flow.handle(buttonValues(edit, "Cancel"));
  for (const state of [rejected, cancelled]) {
    assert.deepEqual(state.context.items, edit.context.items);
    assert.deepEqual(
      state.context.measurement.residentItems,
      second.previousContext.items,
    );
    assert.equal(state.scoreInput.freeContext, 7_000);
  }
});

for (const label of ["Save", "Not sure"]) {
  test(`a cancelled selection's ${label} cannot replace the next draft or its pending Save`, async () => {
    const { store, file } = setup();
    await store.set(key, 32_000);
    const preview = createContextPromptReturnToPreview(store);
    await preview.suspend(request, ["one"], () => {});
    const first = await preview.edit();
    const delayed = buttonValues(first, label, "48000");
    const cancel = buttonValues(first, "Cancel");
    assert.equal((await preview.handle(cancel)).resumed, true);

    const resumed = [];
    await preview.suspend(request, ["two"], (value) => resumed.push(value));
    const edit = await preview.edit();
    const draft = await preview.handle(buttonValues(edit, "Save", "999"));
    const current = buttonValues(edit, "Cancel");
    const get = store.get;
    let reads = 0;
    store.get = (pair) => {
      reads++;
      return get(pair);
    };
    for (const values of [
      delayed,
      { ...delayed, editId: undefined },
      { ...delayed, editId: [] },
      { ...delayed, editId: [...current.editId, ...current.editId] },
    ]) {
      const result = await preview.handle(values);
      assert.equal(result.resumed, false);
      assert.match(result.state.problem, /edit/i);
      assert.deepEqual(result.state.view.attempted, draft.state.view.attempted);
      assert.deepEqual(buttonValues(result.state, "Cancel"), current);
    }
    assert.deepEqual(delayed.editId, cancel.editId);
    assert.notDeepEqual(current.editId, cancel.editId);
    assert.equal(reads, 0);
    assert.equal(file.writes, 1);
    assert.deepEqual(resumed, []);

    const read = Promise.withResolvers();
    store.get = (pair) => (++reads === 1 ? read.promise : get(pair));
    const saving = preview.handle(buttonValues(edit, "Save", "64000"));
    const rejected = await preview.handle(delayed);
    store.get = get;
    read.resolve(edit.saved);
    const result = await saving;
    assert.equal(rejected.resumed, false);
    assert.equal(reads, 1);
    assert.equal(result.resumed, true);
    assert.equal((await store.get(key)).tokens, 64_000);
    assert.equal(file.writes, 2);
    assert.deepEqual(resumed, [
      { selectedItemIds: ["two"], state: result.state },
    ]);
  });

  test(`keyboard ${label} carries the displayed edit ID across a same-pair reopen`, async () => {
    const { store, flow, file } = setup();
    await store.skip(key);
    const keyboard = createPiContextPromptKeyboard(flow);
    const first = await keyboard.edit(request);
    const delayed = buttonValues(first.prompt, label, "48000");
    flow.dismiss();
    const active = await flow.edit();
    const result =
      label === "Save"
        ? await keyboard.save("48000")
        : await keyboard.notSure();
    assert.match(result.prompt.problem, /edit/i);
    assert.deepEqual(
      buttonValues(result.prompt, "Cancel"),
      buttonValues(active, "Cancel"),
    );
    assert.ok((await flow.handle(delayed)).problem);
    assert.equal(file.writes, 1);
    assert.deepEqual(await store.get(key), { state: "skipped" });
  });
}

for (const form of ["another model", "an old edit"]) {
  test(`rejecting a form for ${form} refreshes both the error and direct resume`, async () => {
    const { store, file } = setup();
    await store.set(key, 32_000);
    const preview = createContextPromptReturnToPreview(store);
    const resumed = [];
    await preview.suspend(loadRequest(), ["one"], (value) =>
      resumed.push(value),
    );
    const old = buttonValues(await preview.edit(), "Cancel");
    const edit = await preview.edit();
    const draft = await preview.handle(buttonValues(edit, "Save", "999"));
    const wrong = { ...buttonValues(edit, "Save", "48000"), model: ["second"] };
    await store.set(key, 48_000);
    const latest = loadRequest(7_000);
    const rejected = await preview.handle(
      form === "another model" ? wrong : old,
      latest,
    );
    latest.report.freeSpace = 0;
    latest.change.items[0].tokens = 1;
    assert.equal(rejected.resumed, false);
    assert.ok(rejected.state.problem);
    assert.deepEqual(resumed, []);
    assert.equal(await preview.resume(), true);
    assert.equal(resumed.length, 1);
    for (const state of [rejected.state, resumed[0].state]) {
      assertMeasured(state);
      assert.deepEqual(state.saved, edit.saved);
      assert.deepEqual(state.view.attempted, draft.state.view.attempted);
      assert.deepEqual(
        buttonValues(state, "Cancel"),
        buttonValues(edit, "Cancel"),
      );
    }
    assert.equal(file.writes, 2);
  });
}

for (const target of ["standalone", "preview"]) {
  for (const outcome of ["fails", "succeeds"]) {
    test(`a refused Cancel keeps its report when a ${target} Save ${outcome}`, async () => {
      const { store, flow, file } = setup();
      await store.set(key, 32_000);
      const resumed = [];
      const preview =
        target === "preview" ? createContextPromptReturnToPreview(store) : null;
      const editor = preview ?? flow;
      if (preview)
        await preview.suspend(loadRequest(), ["one"], (value) =>
          resumed.push(value),
        );
      const edit = await editor.edit(loadRequest());
      assert.equal(edit.freeSpaceLabel, "Free space: 29600 tokens (estimate)");
      const writing = Promise.withResolvers();
      const finish = Promise.withResolvers();
      const replace = file.replace;
      file.replace = async (text) => {
        writing.resolve();
        await finish.promise;
        return replace.call(file, text);
      };
      file.fail = outcome === "fails";
      const saving = editor.handle(buttonValues(edit, "Save", "64000"));
      await writing.promise;
      const cancel = buttonValues(edit, "Cancel");
      const latest = loadRequest(7_000, "other", 10);
      const refused = await editor.handle(cancel, latest);
      latest.report.freeSpace = 0;
      latest.change.items[0].tokens = 1;
      if (preview) assert.equal(refused, null);
      else assert.match(refused.problem, /already being saved/);
      assert.deepEqual(resumed, []);
      finish.resolve();
      const result = await saving;
      const state = preview ? result.state : result;
      assertMeasured(state);
      if (file.fail) {
        assert.ok(state.problem);
        assert.equal(state.view.attempted.status, "save unconfirmed");
        assert.deepEqual(resumed, []);
        const retry = await editor.handle(cancel);
        const cancelled = preview ? retry.state : retry;
        assertMeasured(cancelled);
        assert.equal(cancelled.cancelled, true);
        assert.deepEqual(cancelled.saved, edit.saved);
      } else {
        assert.equal(state.problem, null);
        assert.equal(state.saved.tokens, 64_000);
      }
      if (preview) {
        assert.equal(resumed.length, 1);
        assertMeasured(resumed[0].state);
      }
      assert.equal(file.writes, 2);
    });
  }
}

test("a direct cancellation during the refresh after Not sure keeps the newest report", async () => {
  const { store, file } = setup();
  await store.set(key, 32_000);
  const preview = createContextPromptReturnToPreview(store);
  const resumed = [];
  await preview.suspend(loadRequest(), ["one"], (value) => resumed.push(value));
  const edit = await preview.edit();
  const refreshing = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const get = store.get;
  let reads = 0;
  store.get = async (pair) => {
    if (++reads === 2) {
      refreshing.resolve();
      await finish.promise;
    }
    return get(pair);
  };
  const saving = preview.handle(buttonValues(edit, "Not sure"));
  await refreshing.promise;
  assert.equal(await preview.cancel(loadRequest(8_000)), false);
  assert.equal(await preview.cancel(loadRequest(7_000, "other", 10)), false);
  assert.equal(await preview.resume(), false);
  finish.resolve();
  const result = await saving;
  assert.equal(result.resumed, true);
  assert.deepEqual(result.state.saved, { state: "skipped" });
  assertMeasured(result.state);
  assert.deepEqual(resumed, [
    { selectedItemIds: ["one"], state: result.state },
  ]);
  assert.equal(file.writes, 2);
  assert.equal(reads, 2);
});

test("dismissing the first question closes it until open or edit", async () => {
  const { store, flow, file } = setup();
  const initial = await flow.open(request);
  const saveForm = buttonValues(initial, "Save", "64000");
  const skipForm = buttonValues(initial, "Not sure");
  assert.equal(saveForm.editId, undefined);
  assert.equal(skipForm.editId, undefined);
  const dismissed = flow.dismiss();
  assert.equal(dismissed.cancelled, true);
  assert.equal(dismissed.view, null);
  assert.equal(dismissed.shouldPrompt, false);
  for (const values of [saveForm, skipForm]) {
    const rejected = await flow.handle(values);
    assert.match(rejected.problem, /no context size prompt/i);
    assert.equal(rejected.view, null);
  }
  assert.equal(file.writes, 0);
  assert.deepEqual(await store.get(key), { state: "unasked" });
  assert.deepEqual(await flow.open(request), initial);
  flow.dismiss();
  const edit = await flow.edit();
  const saved = await flow.handle(buttonValues(edit, "Save", "64000"));
  assert.equal(saved.saved.tokens, 64_000);
  assert.equal(file.writes, 1);
});

test("a failed first dismissal callback can retry without accepting a late answer", async () => {
  const { store, file } = setup();
  const preview = createContextPromptReturnToPreview(store);
  const attempts = [];
  const initial = await preview.suspend(loadRequest(), ["one"], (value) => {
    attempts.push(value);
    if (attempts.length === 1) throw new Error("preview unavailable");
  });
  await assert.rejects(preview.cancel(), /preview unavailable/);
  const late = await preview.handle(
    buttonValues(initial, "Save", "64000"),
    loadRequest(7_000),
  );
  assert.equal(late.resumed, false);
  assert.ok(late.state.problem);
  assert.equal(late.state.view, null);
  assert.equal(attempts.length, 1);
  assert.equal(await preview.resume(), true);
  assert.equal(attempts.length, 2);
  for (const { state } of attempts) {
    assert.equal(state.cancelled, true);
    assert.equal(state.view, null);
    assert.equal(state.problem, null);
    assert.deepEqual(state.saved, { state: "unasked" });
  }
  assertMeasured(attempts[1].state);
  assert.equal(file.writes, 0);
  assert.deepEqual(await store.get(key), { state: "unasked" });
});

test("a new total window on a rejected form cannot interrupt the first answer", async () => {
  const { store, file } = setup();
  const preview = createContextPromptReturnToPreview(store);
  const resumed = [];
  const initial = await preview.suspend(loadRequest(), ["one"], (value) =>
    resumed.push(value),
  );
  const read = Promise.withResolvers();
  const get = store.get;
  store.get = () => read.promise;
  const firstSave = buttonValues(initial, "Save", "64000");
  const pending = preview.handle(firstSave);
  store.get = get;
  const latest = loadRequest(7_000);
  latest.report.totalWindow = 96_000;
  const refused = await preview.handle(
    { ...firstSave, model: ["other"] },
    latest,
  );
  read.resolve(initial.saved);
  const result = await pending;
  assert.equal(refused.resumed, false);
  assertMeasured(refused.state);
  assert.equal(result.resumed, true);
  assertMeasured(result.state);
  assert.deepEqual(result.state.saved, { state: "set", tokens: 64_000 });
  assert.deepEqual(resumed, [
    { selectedItemIds: ["one"], state: result.state },
  ]);
  assert.equal(file.writes, 1);
});

test("a rejected form during an edit read keeps the latest report when editing starts", async () => {
  const { store, file } = setup();
  await store.set(key, 32_000);
  const preview = createContextPromptReturnToPreview(store);
  const resumed = [];
  const initial = await preview.suspend(loadRequest(), ["one"], (value) =>
    resumed.push(value),
  );
  const read = Promise.withResolvers();
  store.get = () => read.promise;
  const pending = preview.edit();
  const refused = await preview.handle(save("48000"), loadRequest(7_000));
  read.resolve(initial.saved);
  const edit = await pending;
  assert.equal(refused.resumed, false);
  assertMeasured(refused.state);
  assertMeasured(edit);
  assert.equal(await preview.cancel(), true);
  assertMeasured(resumed[0].state);
  assert.equal(file.writes, 1);
});

for (const action of ["save", "notSure"]) {
  test(`a queued keyboard ${action} cannot answer an edit that is still opening`, async () => {
    const { store, flow, file } = setup();
    await store.set(key, 32_000);
    const keyboard = createPiContextPromptKeyboard(flow);
    await keyboard.edit(request);
    keyboard.close();
    const opening = keyboard.edit();
    const delayed = keyboard[action]("48000");
    const edit = await opening;
    const after = await delayed;
    assert.deepEqual(after, edit);
    assert.equal(file.writes, 1);
  });
}

test("a keyboard first answer cannot overwrite the draft of a newly opened edit", async () => {
  const { store, flow, file } = setup();
  const keyboard = createPiContextPromptKeyboard(flow);
  await keyboard.open(request);
  await store.set(key, 32_000);
  const edit = await flow.edit();
  await flow.handle(buttonValues(edit, "Save", "999"));
  const result = await keyboard.save("48000");
  assert.match(result.prompt.problem, /edit/i);
  assert.equal(result.view.tokens, "999");
  assert.equal(file.writes, 1);
  assert.deepEqual(await store.get(key), edit.saved);
});

test("a queued keyboard correction can still save the same edit", async () => {
  const { store, flow, file } = setup();
  await store.set(key, 32_000);
  const keyboard = createPiContextPromptKeyboard(flow);
  await keyboard.edit(request);
  const invalid = keyboard.save("999");
  const corrected = keyboard.save("48000");
  assert.ok((await invalid).prompt.problem);
  assert.equal((await corrected).prompt.problem, null);
  assert.equal((await store.get(key)).tokens, 48_000);
  assert.equal(file.writes, 2);
});

test("a first question stays answerable without an edit ID after a correction", async () => {
  const { store, file } = setup();
  const preview = createContextPromptReturnToPreview(store);
  const resumed = [];
  const first = await preview.suspend(request, ["one"], (value) =>
    resumed.push(value),
  );
  const correction = await preview.handle(buttonValues(first, "Save", "999"));
  assert.ok(correction.state.problem);
  assert.equal(correction.state.shouldPrompt, true);
  const skip = buttonValues(correction.state, "Not sure");
  assert.equal(skip.editId, undefined);
  const result = await preview.handle(skip);
  assert.equal(result.resumed, true);
  assert.deepEqual(result.state.saved, { state: "skipped" });
  assert.equal(file.writes, 1);
  assert.equal(resumed.length, 1);
});

for (const method of ["Cancel", "direct dismissal", "Save", "Not sure"]) {
  test(`preview ${method} keeps the selected load when only capacity changes`, async () => {
    const { store } = setup();
    await store.set(key, 32_000);
    const preview = createContextPromptReturnToPreview(store);
    const resumed = [];
    await preview.suspend(loadRequest(), ["one"], (value) =>
      resumed.push(value),
    );
    const edit = await preview.edit();
    if (method === "direct dismissal") {
      assert.equal(await preview.cancel(measuredRequest()), true);
    } else {
      const result = await preview.handle(
        buttonValues(edit, method, "64000"),
        measuredRequest(),
      );
      assert.equal(result.resumed, true);
      assert.deepEqual(result.state, resumed[0].state);
    }
    assert.deepEqual(resumed[0].selectedItemIds, ["one"]);
    assert.deepEqual(resumed[0].state.context.items, edit.context.items);
    assertMeasured(resumed[0].state);
  });
}

for (const method of ["Cancel", "direct dismissal"]) {
  test(`${method} keeps resident and selected items in both editors`, async () => {
    const { store, flow, file } = setup();
    await store.set(key, 32_000);
    const previousContext = (
      await flow.open(loadRequest(null, "resident", 100))
    ).context;
    const active = { ...loadRequest(), previousContext };
    const preview = createContextPromptReturnToPreview(store);
    const resumed = [];
    await preview.suspend(active, ["one"], (value) => resumed.push(value));
    const edit = await preview.edit();
    const standalone = await flow.edit(active);
    const other = loadRequest(7_000, "other", 10);
    let dismissed;
    if (method === "Cancel") {
      await preview.handle(buttonValues(edit, "Cancel"), other);
      dismissed = await flow.handle(buttonValues(standalone, "Cancel"), other);
    } else {
      await preview.cancel(other);
      dismissed = flow.dismiss(other);
    }
    for (const state of [dismissed, resumed[0].state]) {
      assert.equal(state.cancelled, true);
      assert.deepEqual(state.context.items, edit.context.items);
      assert.deepEqual(
        state.context.measurement.residentItems,
        previousContext.items,
      );
      const score = calculateLoadScore(state.scoreInput);
      assert.equal(score.itemCount, 2);
      assert.equal(score.tokensUsed, 2_500);
      assert.equal(score.contextCapacity, 7_100);
    }
    assert.equal(file.writes, 1);
  });
}

for (const target of ["preview", "standalone"]) {
  test(`an invalid ${target} Save refreshes the answer and draft without changing the load`, async () => {
    const { store, flow, file } = setup();
    await store.set(key, 32_000);
    const resumed = [];
    const preview =
      target === "preview" ? createContextPromptReturnToPreview(store) : null;
    if (preview)
      await preview.suspend(loadRequest(), ["one"], (value) =>
        resumed.push(value),
      );
    const editor = preview ?? flow;
    const edit = await editor.edit(loadRequest());
    await store.set(key, 48_000);
    const updated = await store.get(key);
    const invalid = buttonValues(edit, "Save", "999");
    const stale = loadRequest(7_000, "other", 10);
    const correction = preview
      ? (await preview.handle(invalid, stale)).state
      : await flow.handle(invalid, stale, updated);
    assert.ok(correction.problem);
    assert.deepEqual(correction.saved, updated);
    assert.deepEqual(correction.view.attempted, {
      value: "999",
      status: "unsaved",
    });
    assert.deepEqual(resumed, []);
    const result = await editor.handle(buttonValues(correction, "Cancel"));
    const cancelled = preview ? result.state : result;
    if (preview)
      assert.deepEqual(resumed, [
        { selectedItemIds: ["one"], state: cancelled },
      ]);
    for (const state of [correction, cancelled]) {
      assert.deepEqual(state.context.items, edit.context.items);
      assertMeasured(state);
    }
    assert.equal(file.writes, 2);
  });
}

test("resuming during an invalid Save reread scores the suspended selection", async () => {
  const { store } = setup();
  await store.set(key, 32_000);
  const preview = createContextPromptReturnToPreview(store);
  const resumed = [];
  await preview.suspend(loadRequest(), ["one"], (value) => resumed.push(value));
  const edit = await preview.edit();
  const read = Promise.withResolvers();
  store.get = () => read.promise;
  const pending = preview.handle(
    buttonValues(edit, "Save", "999"),
    loadRequest(7_000, "other", 10),
  );
  assert.equal(await preview.resume(), true);
  read.resolve(edit.saved);
  assert.equal(await pending, null);
  assertMeasured(resumed[0].state);
});

for (const empty of [false, true]) {
  test(`a pending edit snapshots measured residents with ${empty ? "an explicit empty load" : "no change"}`, async () => {
    const { store, flow } = setup();
    await store.set(key, 32_000);
    const previousContext = (
      await flow.open(loadRequest(null, "resident", 3_500))
    ).context;
    await flow.open({ ...request, phase: "start" });
    const pending = flow.edit();
    const latest = { ...measuredRequest(), previousContext };
    if (empty) latest.change = { type: "load", items: [] };
    const refreshed = flow.refresh(latest);
    previousContext.items[0].tokens = 1;
    assert.equal(calculateLoadScore(refreshed.scoreInput).display, "83.8");
    const edit = await pending;
    const cancelled = await flow.handle(buttonValues(edit, "Cancel"));
    for (const state of [edit, cancelled]) {
      assert.deepEqual(state.context, refreshed.context);
      assert.deepEqual(state.scoreInput, refreshed.scoreInput);
    }
  });
}

test("a pending edit recognizes default tool presence but distinguishes a deferred definition", async () => {
  const { store, flow } = setup();
  await store.set(key, 32_000);
  const initial = loadRequest();
  initial.change.items[0].kind = "tool";
  await flow.open(initial);
  const pending = flow.edit();
  const latest = loadRequest(7_000);
  Object.assign(latest.change.items[0], {
    kind: "tool",
    definitionInContext: true,
  });
  assertMeasured(flow.refresh(latest));
  latest.change.items[0].definitionInContext = false;
  latest.report.freeSpace = 40_000;
  flow.refresh(latest);
  const edit = await pending;
  assertMeasured(edit);
  assertMeasured(await flow.handle(buttonValues(edit, "Cancel")));
});

test("refresh during a model switch updates the pending editor and leaves the displayed model alone", async () => {
  const { store, flow } = setup();
  await store.set(secondRequest.key, 32_000);
  const displayed = await flow.open(request);
  const next = { ...loadRequest(), key: secondRequest.key };
  const pending = flow.edit(next);
  const unchanged = flow.refresh({ ...next, report: measuredRequest().report });
  const edit = await pending;
  assert.deepEqual(edit.key, next.key);
  assertMeasured(edit);
  assertMeasured(await flow.handle(buttonValues(edit, "Cancel")));
  assert.deepEqual(unchanged, displayed);
});

for (const method of ["edit", "Save", "Not sure"]) {
  test(`preview ${method} cannot switch the suspended selection for the same model`, async () => {
    const { store } = setup();
    await store.set(key, 32_000);
    const preview = createContextPromptReturnToPreview(store);
    const resumed = [];
    await preview.suspend(loadRequest(), ["one"], (value) =>
      resumed.push(value),
    );
    const other = loadRequest(7_000, "other", 10);
    if (method === "edit") {
      await preview.edit(other);
      await preview.cancel();
    } else {
      const edit = await preview.edit();
      await preview.handle(buttonValues(edit, method, "64000"), other);
    }
    assert.deepEqual(resumed[0].selectedItemIds, ["one"]);
    assert.deepEqual(
      resumed[0].state.context.items,
      loadRequest().change.items,
    );
    assertMeasured(resumed[0].state);
  });
}

test("a capacity update when opening a suspended edit keeps its items", async () => {
  const { store } = setup();
  await store.set(key, 32_000);
  const preview = createContextPromptReturnToPreview(store);
  await preview.suspend(loadRequest(), ["one"], ({ state }) =>
    assertMeasured(state),
  );
  assertMeasured(await preview.edit(measuredRequest()));
  assert.equal(await preview.cancel(), true);
});

test("an invalid Save cannot revise costs or residents even for the same selected ID", async () => {
  const { flow, store } = setup();
  await store.set(key, 32_000);
  const preview = createContextPromptReturnToPreview(store);
  const resumed = [];
  await preview.suspend(loadRequest(), ["one"], (value) => resumed.push(value));
  const edit = await preview.edit();
  const latest = loadRequest(7_000, "one", 10);
  latest.previousContext = (
    await flow.open(loadRequest(null, "other", 50))
  ).context;
  for (const tokens of [["999"], ["32K"], [], ["32000", "64000"]]) {
    const result = await preview.handle(
      { ...buttonValues(edit, "Save", "64000"), tokens },
      latest,
    );
    assert.ok(result.state.problem);
    assertMeasured(result.state);
  }
  assert.equal(await preview.cancel(), true);
  assertMeasured(resumed[0].state);
});
