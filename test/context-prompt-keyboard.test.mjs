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

test("a measured window closes the keyboard and supplies an exact estimate label", async () => {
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
  assert.equal(measured.prompt.estimate, false);
  assert.equal(measured.prompt.freeSpaceLabel, "Free space: 128000 tokens");
  assert.deepEqual(measured.prompt.chosen, {
    tokens: 128_000,
    estimate: false,
  });
  assert.equal(file.writes, 0);
});
