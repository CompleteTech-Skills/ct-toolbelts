import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";
import { createContextPromptModelReturn } from "../packages/picker/src/context-prompt-model-return.ts";
import { createContextPromptReturnToPreview } from "../packages/picker/src/context-prompt-return-to-preview.ts";
import {
  PICKER_SCRIPT,
  renderNodes,
} from "../packages/picker/src/picker-view.ts";

const key = { agent: "sample", model: "first" };
const request = {
  key,
  report: { totalWindow: null, freeSpace: null },
  personPresent: true,
};

function setup() {
  let content;
  const writes = [];
  const file = {
    async read() {
      return content;
    },
    async replace(text) {
      writes.push(text);
      content = text;
    },
  };
  const store = openContextSizes(file);
  return { store, flow: createContextPromptFlow(store), file, writes };
}

function failAfterReplacement(file) {
  const replace = file.replace;
  file.replace = async (text) => {
    await replace(text);
    throw new Error("confirmation failed");
  };
}

function save(digits, target = key) {
  return {
    action: ["save-context-size"],
    agent: [target.agent],
    model: [target.model],
    tokens: [digits],
  };
}

function field(state) {
  const inputs = state.view.body
    .filter((node) => node.tag === "form")
    .flatMap((form) => form.children)
    .filter((node) => node.tag === "input" && node.attrs.name === "tokens");
  assert.equal(inputs.length, 1);
  return inputs[0].attrs;
}

function assertCorrection(before, failed, digits) {
  const input = field(failed);
  assert.equal(input.value, digits);
  assert.equal(input["aria-invalid"], "true");
  const alert = failed.view.body.find((node) => node.attrs.role === "alert");
  assert.ok(alert.attrs.id);
  assert.equal(input["aria-describedby"], alert.attrs.id);
  assert.deepEqual(alert.children, [failed.problem]);
  assert.equal(failed.view.announcement, failed.problem);
  assert.deepEqual(failed, {
    ...before,
    view: failed.view,
    problem: failed.problem,
  });
}

test("an oversized edit stays in the field while the saved window still drives the estimate", async () => {
  const { flow, store, writes } = setup();
  await store.set(key, 32_000);
  const before = await flow.edit({
    ...request,
    phase: "mid-session",
    change: {
      type: "load",
      items: [{ id: "one", kind: "skill", tokens: 500 }],
    },
  });
  assert.equal(before.freeSpaceLabel, "Free space: 31500 tokens (estimate)");
  const failed = await flow.handle(save("100000001"));
  assertCorrection(before, failed, "100000001");
  assert.match(failed.problem, /100,000,000/);
  assert.match(
    renderNodes(failed.view.body),
    /<label for="context-size">Context size in tokens \(100000001 is unsaved\)<\/label>/,
  );
  assert.match(renderNodes(failed.view.body), /32,000 tokens/);
  assert.equal(writes.length, 1);
  assert.deepEqual(await store.get(key), before.saved);
});

for (const [source, freeSpace, loaded, label] of [
  ["measured", 12_000, 0, "Free space: 12000 tokens"],
  ["unknown", null, 32_001, "Free space not known"],
]) {
  test(`a correction does not call ${source} free space an estimate`, async () => {
    const { flow, store } = setup();
    await store.set(key, 32_000);
    const before = await flow.edit({
      ...request,
      phase: "mid-session",
      report: { totalWindow: null, freeSpace },
      change: {
        type: "load",
        items: loaded ? [{ id: "one", kind: "skill", tokens: loaded }] : [],
      },
    });
    const failed = await flow.handle(save("999"));
    assertCorrection(before, failed, "999");
    assert.equal(failed.freeSpaceLabel, label);
    if (freeSpace !== null) assert.equal(failed.estimate, false);
    const html = renderNodes(failed.view.body);
    assert.doesNotMatch(html, /estimate/i);
    assert.match(html, /The picker last read a saved size of 32,000 tokens\./);
    assert.match(
      html,
      /The picker excludes this edit from free-space calculations\./,
    );
  });
}

test("a correction describes the last size read even if another editor has since saved", async () => {
  const { flow, store } = setup();
  const other = createContextPromptFlow(store);
  await store.set(key, 32_000);
  const before = await flow.edit(request);
  await other.edit(request);
  await other.handle(save("64000"));

  const failed = await flow.handle(save("999"));
  assertCorrection(before, failed, "999");
  assert.equal(failed.freeSpaceLabel, "Free space: 32000 tokens (estimate)");
  assert.deepEqual(await store.get(key), { state: "set", tokens: 64_000 });
  assert.match(
    renderNodes(failed.view.body),
    /The picker last read a saved size of 32,000 tokens\./,
  );
});

test("a suspended preview describes the size reread on submission after another editor saves", async () => {
  const { flow, store } = setup();
  const preview = createContextPromptReturnToPreview(store);
  await store.set(key, 32_000);
  await preview.suspend(request, ["one"], () =>
    assert.fail("unexpected resume"),
  );
  const edit = await preview.edit();
  assert.equal(field(edit).value, "32000");

  await flow.edit(request);
  await flow.handle(save("64000"));
  const { state, resumed } = await preview.handle({
    ...save("999"),
    editId: [edit.view.editId],
  });
  assert.equal(resumed, false);
  assert.equal(field(state).value, "999");
  assert.equal(state.freeSpaceLabel, "Free space: 64000 tokens (estimate)");
  const html = renderNodes(state.view.body);
  assert.match(html, /The picker last read a saved size of 64,000 tokens\./);
  assert.doesNotMatch(html, /opened with/i);
});

for (const [action, values, stored] of [
  ["Save", save("48000"), { state: "set", tokens: 48_000 }],
  [
    "Not sure",
    { action: ["skip-context-size"], agent: [key.agent], model: [key.model] },
    { state: "skipped" },
  ],
]) {
  test(`${action} does not promise the old value survived a write error`, async () => {
    const { flow, store, file } = setup();
    await store.set(key, 32_000);
    const before = await flow.edit(request);
    failAfterReplacement(file);

    const failed = await flow.handle(values);
    assert.deepEqual(await store.get(key), stored);
    assert.equal(failed.freeSpaceLabel, before.freeSpaceLabel);
    assert.doesNotMatch(failed.view.announcement, /previous value was kept/i);
    assert.match(failed.view.announcement, /reopen the editor to check/i);
    const html = renderNodes(failed.view.body);
    assert.doesNotMatch(html, /unsaved/i);
    if (action === "Save") {
      assertCorrection(before, failed, "48000");
      assert.match(
        html,
        /<label for="context-size">Context size in tokens \(save unconfirmed for 48000\)<\/label>/,
      );
      assert.match(
        html,
        /The picker last read a saved size of 32,000 tokens\./,
      );
      assert.match(
        html,
        /The picker excludes this edit from free-space calculations\./,
      );
    }
    const reopened = await flow.edit();
    assert.deepEqual(reopened.saved, stored);
    assert.doesNotMatch(renderNodes(reopened.view.body), /save unconfirmed/i);
  });
}

for (const [submitted, status] of [
  ["48000", "save unconfirmed for 48000"],
  ["999", "999 is unsaved"],
]) {
  test(`typing in the returned form keeps the status tied to ${submitted}`, async () => {
    const { flow, file, writes } = setup();
    await flow.open(request);
    failAfterReplacement(file);
    const failed = await flow.handle(save(submitted));
    const html = renderNodes(failed.view.body);
    const label = {
      textContent: html.match(/<label for="context-size">([^<]+)<\/label>/)[1],
    };
    class HTMLInputElement extends EventTarget {}
    const input = Object.assign(new HTMLInputElement(), field(failed), {
      labels: [label],
    });
    assert.equal(input.value, submitted);
    // Delegate document events to the single control under test.
    runInNewContext(PICKER_SCRIPT, {
      HTMLInputElement,
      document: {
        addEventListener: (type, listener) =>
          input.addEventListener(type, listener),
        getElementById: (id) => (id === input.id ? input : null),
      },
    });
    for (const value of ["64000", submitted]) {
      input.value = value;
      for (const type of ["input", "change"]) {
        input.dispatchEvent(new Event(type, { bubbles: true }));
        assert.equal(input.value, value);
        assert.equal(label.textContent, `Context size in tokens (${status})`);
      }
    }
    assert.equal(writes.length, submitted === "48000" ? 1 : 0);
  });
}

test("a draft may match a saved size after two failed save attempts", async () => {
  const { store, file, writes } = setup();
  const prompt = createContextPromptModelReturn(store);
  await prompt.open(request);
  failAfterReplacement(file);
  const first = await prompt.handle(save("48000"));
  assert.match(first.problem, /48000 tokens/);

  file.replace = async () => {
    throw new Error("write failed");
  };
  const retry = await prompt.handle(save("64000"));
  assert.match(retry.problem, /64000 tokens/);
  const edited = prompt.setDraft("48000");
  assert.equal(field(edited).value, "48000");
  assert.equal(writes.length, 1);
  assert.deepEqual(await store.get(key), { state: "set", tokens: 48_000 });
  const html = renderNodes(edited.view.body);
  assert.doesNotMatch(html, /unsaved/i);
  assert.match(
    html,
    /<label for="context-size">Context size in tokens \(draft\)<\/label>/,
  );
  assert.equal(edited.view.announcement, retry.problem);
});

for (const timing of ["during", "after"]) {
  test(`editing ${timing} a failed save keeps the warning with the submitted digits`, async () => {
    const { store, file, writes } = setup();
    const prompt = createContextPromptModelReturn(store);
    await prompt.open(request);
    const replaced = Promise.withResolvers();
    const confirmation = Promise.withResolvers();
    const replace = file.replace;
    file.replace = async (text) => {
      await replace(text);
      replaced.resolve();
      await confirmation.promise;
    };

    const saving = prompt.handle(save("0048000"));
    await replaced.promise;
    if (timing === "during") prompt.setDraft("64000");
    confirmation.reject(new Error("confirmation failed"));
    const failed = await saving;
    const edited = timing === "after" ? prompt.setDraft("64000") : failed;
    assert.equal(field(edited).value, "64000");
    assert.match(
      renderNodes(edited.view.body),
      /<label for="context-size">Context size in tokens \(draft\)<\/label>/,
    );
    const alert = edited.view.body.find((node) => node.attrs.role === "alert");
    assert.equal(field(edited)["aria-describedby"], alert.attrs.id);
    assert.deepEqual(alert.children, [edited.view.announcement]);
    assert.match(edited.view.announcement, /0048000 tokens/);
    assert.doesNotMatch(edited.view.announcement, /64000/);
    assert.match(
      renderNodes(prompt.setDraft("0048000").view.body),
      /<label for="context-size">Context size in tokens \(save unconfirmed for 0048000\)<\/label>/,
    );
    assert.equal(writes.length, 1);
    assert.deepEqual(await store.get(key), { state: "set", tokens: 48_000 });
  });
}

for (const outcome of ["failure", "success"]) {
  test(`a late save ${outcome} stays with the submitted model when another draft is open`, async () => {
    const { store, file } = setup();
    const prompt = createContextPromptModelReturn(store);
    await prompt.open(request);
    const pending = Promise.withResolvers();
    const replace = file.replace;
    file.replace = async (text) => {
      await pending.promise;
      await replace(text);
    };
    const saving = prompt.handle(save("48000"));
    const other = { ...key, model: "second" };
    await prompt.open({ ...request, key: other });
    prompt.setDraft("64000");
    if (outcome === "failure") pending.reject(new Error("confirmation failed"));
    else pending.resolve();

    const result = await saving;
    assert.deepEqual(result.currentPair, key);
    assert.deepEqual(result.interrupted, []);
    if (outcome === "failure") {
      assert.equal(field(result).value, "48000");
      assert.match(result.view.announcement, /48000 tokens/);
    } else {
      assert.equal(result.view, null);
    }
    const active = prompt.setDraft("65000");
    assert.deepEqual(active.currentPair, other);
    assert.deepEqual(
      active.interrupted,
      outcome === "failure" ? [{ key, draft: "48000" }] : [],
    );
    assert.equal(field(active).value, "65000");
    assert.equal(active.view.announcement, null);
    assert.doesNotMatch(
      renderNodes(active.view.body),
      /48000|save unconfirmed/,
    );
  });
}

test("a failed write preserves the original digits until a corrected save succeeds", async () => {
  const { flow, store, file } = setup();
  await store.set(key, 32_000);
  const before = await flow.edit(request);
  const replace = file.replace;
  file.replace = async () => {
    throw new Error("write failed");
  };
  const failed = await flow.handle(save("0064000"));
  assertCorrection(before, failed, "0064000");
  assert.match(renderNodes(failed.view.body), /save unconfirmed/i);
  assert.match(failed.problem, /could not save/i);
  assert.deepEqual(await store.get(key), before.saved);

  file.replace = replace;
  const corrected = await flow.handle(save("48000"));
  assert.equal(corrected.view, null);
  assert.equal(corrected.problem, null);
  assert.equal(corrected.freeSpaceLabel, "Free space: 48000 tokens (estimate)");
  assert.deepEqual(await store.get(key), { state: "set", tokens: 48_000 });
  const reopened = await flow.edit();
  assert.equal(field(reopened).value, "48000");
  assert.equal(field(reopened)["aria-invalid"], undefined);
  assert.equal(reopened.view.announcement, null);
});

test("a reported window keeps priority over both the saved size and the draft", async () => {
  const { flow, store, writes } = setup();
  await store.set(key, 32_000);
  const before = await flow.edit({
    ...request,
    report: { totalWindow: 128_000, freeSpace: null },
  });
  assert.deepEqual(before.chosen, { tokens: 128_000, estimate: false });
  assert.equal(before.freeSpaceLabel, "Free space: 128000 tokens");
  assertCorrection(before, await flow.handle(save("999")), "999");
  assert.equal(writes.length, 1);
});

test("Not sure discards a first attempt without ever estimating from it", async () => {
  const { flow, store, writes } = setup();
  const before = await flow.open(request);
  assert.equal(before.freeSpaceLabel, "Free space not known");
  const failed = await flow.handle(save("00999"));
  assertCorrection(before, failed, "00999");
  assert.equal(writes.length, 0);
  const skipped = await flow.handle({
    action: ["skip-context-size"],
    agent: [key.agent],
    model: [key.model],
  });
  assert.equal(skipped.view, null);
  assert.deepEqual(await store.get(key), { state: "skipped" });
  assert.equal((await flow.open(request)).shouldPrompt, false);
  const reopened = await flow.edit();
  assert.equal(field(reopened).value, "");
  assert.equal(reopened.view.announcement, null);
  assert.equal(reopened.freeSpaceLabel, "Free space not known");
});

for (const part of ["agent", "model"]) {
  test(`switching ${part} discards a draft and rejects the old form`, async () => {
    const { flow, store, writes } = setup();
    const other = { ...key, [part]: "second" };
    await store.set(other, 64_000);
    const before = await flow.open(request);
    assertCorrection(before, await flow.handle(save("100000001")), "100000001");
    const next = await flow.edit({ ...request, key: other });
    assert.equal(field(next).value, "64000");
    assert.equal(next.view.announcement, null);
    const stale = await flow.handle(save("48000"));
    assert.match(stale.problem, /does not match/i);
    assert.equal(field(stale).value, "64000");
    assert.equal(stale.freeSpaceLabel, "Free space: 64000 tokens (estimate)");
    assert.deepEqual(await flow.open(request), before);
    assert.equal(writes.length, 1);
  });
}

test("a delayed write failure belongs only to the original submission", async () => {
  const { flow, file } = setup();
  const before = await flow.open(request);
  const pending = Promise.withResolvers();
  file.replace = () => pending.promise;
  const values = save("0048000");
  const saving = flow.handle(values);
  values.tokens[0] = "60000";
  const other = { ...key, model: "second" };
  await flow.open({ ...request, key: other });
  pending.reject(new Error("write failed"));
  assertCorrection(before, await saving, "0048000");
  const active = await flow.handle(save("32000"));
  assert.deepEqual(active.key, other);
  assert.equal(field(active).value, "");
  assert.equal(active.freeSpaceLabel, "Free space not known");
});

test("only a single digit string from a save action can populate a correction", async () => {
  const { flow, writes } = setup();
  await flow.open(request);
  for (const values of [
    save("32K"),
    { ...save("32000"), tokens: ["32000", "48000"] },
    { ...save("32000"), action: ["other"] },
  ]) {
    const rejected = await flow.handle(values);
    assert.ok(rejected.problem);
    assert.equal(field(rejected).value, "");
  }
  assert.equal(writes.length, 0);
});
