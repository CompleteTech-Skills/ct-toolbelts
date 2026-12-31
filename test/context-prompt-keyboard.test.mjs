import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";
import { createPiContextPromptKeyboard } from "../packages/adapters/pi/src/context-prompt-keyboard.ts";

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
    async replace(value) {
      writes += 1;
      content = value;
    },
  };
}

function delayedMemoryFile() {
  const file = memoryFile();
  let markReplaceStarted;
  const replaceStarted = new Promise((resolve) => {
    markReplaceStarted = resolve;
  });
  return {
    get writes() {
      return file.writes;
    },
    read: () => file.read(),
    replaceStarted,
    async replace(value) {
      markReplaceStarted();
      await new Promise((resolve) => setTimeout(resolve, 20));
      return file.replace(value);
    },
  };
}

function gatedReadFile() {
  const file = memoryFile();
  let nextRead;
  return {
    read() {
      if (nextRead === undefined) return file.read();
      const gate = nextRead;
      nextRead = undefined;
      gate.markStarted();
      return gate.released.then(() => file.read());
    },
    replace: (value) => file.replace(value),
    pauseNextRead() {
      let markStarted;
      let release;
      const started = new Promise((resolve) => {
        markStarted = resolve;
      });
      const released = new Promise((resolve) => {
        release = resolve;
      });
      nextRead = { markStarted, released };
      return { started, release };
    },
  };
}

const unreported = { totalWindow: null, freeSpace: null };
const keyA = { agent: "pi", model: "model-a" };
const keyB = { agent: "pi", model: "model-b" };
const keyC = { agent: "pi", model: "model-c" };

test("keyboard corrects invalid input, skips once, supports edit and reopen, and drops draft on model change", async () => {
  const file = memoryFile();
  const store = openContextSizes(file);
  const keyboard = createPiContextPromptKeyboard(
    createContextPromptFlow(store),
  );

  const first = await keyboard.open({
    key: keyA,
    report: unreported,
    personPresent: true,
  });
  assert.equal(first.visible, true);
  assert.deepEqual(first.view, {
    agent: "pi",
    model: "model-a",
    tokens: "",
    estimateLabel: "Free space not known",
    problem: null,
    actions: ["save", "not-sure", "close"],
  });

  const invalid = await keyboard.save("500");
  assert.equal(invalid.visible, true);
  assert.equal(invalid.view.tokens, "500");
  assert.match(invalid.view.problem, /from 1,000 to 100,000,000/);
  assert.equal(invalid.view.agent, "pi");
  assert.equal(invalid.view.model, "model-a");
  assert.equal(file.writes, 0);

  const corrected = await keyboard.save("32000");
  assert.equal(corrected.visible, false);
  assert.deepEqual(corrected.prompt.saved, { state: "set", tokens: 32_000 });
  assert.equal(corrected.prompt.estimate, true);
  assert.equal(
    corrected.prompt.freeSpaceLabel,
    "Free space: 32000 tokens (estimate)",
  );
  assert.equal(file.writes, 1);

  const reopened = await keyboard.open({
    key: keyA,
    report: unreported,
    personPresent: true,
  });
  assert.equal(reopened.visible, false);
  assert.deepEqual(reopened.prompt.saved, { state: "set", tokens: 32_000 });
  const editing = await keyboard.edit();
  assert.equal(editing.visible, true);
  assert.equal(editing.view.tokens, "32000");

  const skipped = await keyboard.notSure();
  assert.equal(skipped.visible, false);
  assert.deepEqual(skipped.prompt.saved, { state: "skipped" });
  assert.equal(file.writes, 2);
  assert.equal(
    (
      await keyboard.open({
        key: keyA,
        report: unreported,
        personPresent: true,
      })
    ).visible,
    false,
  );

  const editSkipped = await keyboard.edit();
  assert.equal(editSkipped.visible, true);
  assert.equal(editSkipped.view.tokens, "");
  const edited = await keyboard.save("48000");
  assert.equal(edited.visible, false);
  assert.deepEqual(edited.prompt.saved, { state: "set", tokens: 48_000 });
  assert.equal(file.writes, 3);
  assert.equal(
    (
      await keyboard.open({
        key: keyA,
        report: unreported,
        personPresent: true,
      })
    ).visible,
    false,
  );

  const modelB = await keyboard.open({
    key: keyB,
    report: unreported,
    personPresent: true,
  });
  assert.equal(modelB.visible, true);
  assert.equal(modelB.view.agent, "pi");
  assert.equal(modelB.view.model, "model-b");
  assert.equal(modelB.view.tokens, "");
  const invalidB = await keyboard.save("777");
  assert.equal(invalidB.view.tokens, "777");
  const modelC = await keyboard.open({
    key: keyC,
    report: unreported,
    personPresent: true,
  });
  assert.equal(modelC.view.model, "model-c");
  assert.equal(modelC.view.tokens, "");
  const savedC = await keyboard.save("64000");
  assert.deepEqual(savedC.prompt.saved, { state: "set", tokens: 64_000 });
  assert.deepEqual(await store.get(keyA), { state: "set", tokens: 48_000 });
  assert.deepEqual(await store.get(keyB), { state: "unasked" });
  assert.deepEqual(await store.get(keyC), { state: "set", tokens: 64_000 });
});

test("a measured window closes the keyboard and labels total-window capacity as estimated", async () => {
  const file = memoryFile();
  const keyboard = createPiContextPromptKeyboard(
    createContextPromptFlow(openContextSizes(file)),
  );

  const unmeasured = await keyboard.open({
    key: keyA,
    report: unreported,
    personPresent: true,
  });
  assert.equal(unmeasured.visible, true);

  const measured = await keyboard.open({
    key: keyB,
    report: { totalWindow: 128_000, freeSpace: 91_000 },
    personPresent: true,
  });
  assert.equal(measured.visible, false);
  assert.equal(measured.prompt.estimate, true);
  assert.equal(
    measured.prompt.freeSpaceLabel,
    "Free space: 128000 tokens (estimate)",
  );
  assert.deepEqual(measured.prompt.chosen, {
    tokens: 128_000,
    estimate: false,
  });
  assert.equal(file.writes, 0);
});

test("superseded first opens resolve with their own dismissed state", async () => {
  const keyboard = createPiContextPromptKeyboard(
    createContextPromptFlow(openContextSizes(memoryFile())),
  );
  const openingA = keyboard.open({
    key: keyA,
    report: unreported,
    personPresent: true,
  });
  const openingB = keyboard.open({
    key: keyB,
    report: unreported,
    personPresent: true,
  });

  const [modelA, modelB] = await Promise.all([openingA, openingB]);
  assert.equal(modelA.prompt.key.model, "model-a");
  assert.equal(modelA.visible, false);
  assert.equal(modelA.view, null);
  assert.equal(modelB.prompt.key.model, "model-b");
  assert.equal(modelB.visible, true);
  assert.equal(modelB.view.model, "model-b");
});

test("an edit supersedes a first open without rejecting", async () => {
  const keyboard = createPiContextPromptKeyboard(
    createContextPromptFlow(openContextSizes(memoryFile())),
  );
  const opening = keyboard.open({
    key: keyA,
    report: unreported,
    personPresent: true,
  });
  const editing = keyboard.edit({
    key: keyB,
    report: unreported,
    personPresent: true,
  });

  const [opened, edited] = await Promise.all([opening, editing]);
  assert.equal(opened.prompt.key.model, "model-a");
  assert.equal(opened.visible, false);
  assert.equal(opened.view, null);
  assert.equal(edited.prompt.key.model, "model-b");
  assert.equal(edited.visible, true);
  assert.equal(edited.view.model, "model-b");
});

test("close stays effective when a save is pending", async () => {
  const file = delayedMemoryFile();
  const keyboard = createPiContextPromptKeyboard(
    createContextPromptFlow(openContextSizes(file)),
  );
  await keyboard.open({ key: keyA, report: unreported, personPresent: true });

  const pendingSave = keyboard.save("32000");
  await file.replaceStarted;
  const closed = keyboard.close();
  assert.equal(closed.visible, false);
  const saved = await pendingSave;

  assert.equal(saved.visible, false);
  assert.equal(saved.view, null);
  assert.equal(file.writes, 1);
  assert.deepEqual(await openContextSizes(file).get(keyA), {
    state: "set",
    tokens: 32_000,
  });
});

test("opening another model during a pending save preserves its keyboard", async () => {
  const file = delayedMemoryFile();
  const keyboard = createPiContextPromptKeyboard(
    createContextPromptFlow(openContextSizes(file)),
  );
  await keyboard.open({ key: keyA, report: unreported, personPresent: true });

  const pendingSave = keyboard.save("32000");
  const openingModelB = keyboard.open({
    key: keyB,
    report: unreported,
    personPresent: true,
  });
  await pendingSave;
  const modelB = await openingModelB;
  assert.equal(modelB.visible, true);
  assert.equal(modelB.view.model, "model-b");
  assert.equal(modelB.view.tokens, "");

  const savedB = await keyboard.save("64000");
  assert.equal(savedB.visible, false);
  assert.deepEqual(await openContextSizes(file).get(keyA), {
    state: "set",
    tokens: 32_000,
  });
  assert.deepEqual(await openContextSizes(file).get(keyB), {
    state: "set",
    tokens: 64_000,
  });
});

test("close stays effective while open or edit is waiting for settings", async () => {
  const file = gatedReadFile();
  const keyboard = createPiContextPromptKeyboard(
    createContextPromptFlow(openContextSizes(file)),
  );
  await keyboard.open({ key: keyA, report: unreported, personPresent: true });

  const openGate = file.pauseNextRead();
  const pendingOpen = keyboard.open({
    key: keyB,
    report: unreported,
    personPresent: true,
  });
  await openGate.started;
  assert.equal(keyboard.close().visible, false);
  openGate.release();
  const opened = await pendingOpen;
  assert.equal(opened.visible, false);
  assert.equal(opened.view, null);

  const editGate = file.pauseNextRead();
  const pendingEdit = keyboard.edit();
  await editGate.started;
  assert.equal(keyboard.close().visible, false);
  editGate.release();
  const edited = await pendingEdit;
  assert.equal(edited.visible, false);
  assert.equal(edited.view, null);
});

test("close dismisses a first open or edit while settings are loading", async () => {
  for (const action of ["open", "edit"]) {
    const file = gatedReadFile();
    const keyboard = createPiContextPromptKeyboard(
      createContextPromptFlow(openContextSizes(file)),
    );
    const gate = file.pauseNextRead();
    const pending = keyboard[action]({
      key: keyA,
      report: unreported,
      personPresent: true,
    });
    await gate.started;

    assert.equal(keyboard.close(), null);
    gate.release();
    const dismissed = await pending;
    assert.equal(dismissed.prompt.key.model, "model-a");
    assert.equal(dismissed.visible, false);
    assert.equal(dismissed.view, null);
  }
});
