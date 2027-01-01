import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";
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

const key = { agent: "codex", model: "model-a" };
const missing = { totalWindow: null, freeSpace: null };
const selectedItemIds = ["skill:one", "tool:two"];

function request(overrides = {}) {
  return {
    key,
    report: missing,
    personPresent: true,
    ...overrides,
  };
}

function saveValues(tokens) {
  return {
    action: ["save-context-size"],
    agent: [key.agent],
    model: [key.model],
    tokens: [String(tokens)],
  };
}

function skipValues() {
  return {
    action: ["skip-context-size"],
    agent: [key.agent],
    model: [key.model],
  };
}

test("initial question saves an answer and resumes the preview with its selection", async () => {
  const file = memoryFile();
  const coordinator = createContextPromptReturnToPreview(
    openContextSizes(file),
  );
  const resumed = [];
  const prompt = await coordinator.suspend(
    request(),
    selectedItemIds,
    (value) => {
      resumed.push(value);
    },
  );
  assert.equal(prompt.shouldPrompt, true);
  assert.deepEqual(resumed, []);

  const result = await coordinator.handle(saveValues(64_000));
  assert.equal(result.resumed, true);
  assert.deepEqual(result.state.saved, { state: "set", tokens: 64_000 });
  assert.equal(result.state.estimate, true);
  assert.equal(
    result.state.freeSpaceLabel,
    "Free space: 64000 tokens (estimate)",
  );
  assert.deepEqual(resumed, [{ selectedItemIds, state: result.state }]);
  assert.equal(file.writes, 1);
});

test("later edits keep the selected IDs and use the updated answer", async () => {
  const coordinator = createContextPromptReturnToPreview(
    openContextSizes(memoryFile()),
  );
  const resumed = [];
  await coordinator.suspend(request(), selectedItemIds, (value) =>
    resumed.push(value),
  );
  await coordinator.handle(saveValues(64_000));

  const secondSelection = ["tool:three"];
  const edited = await coordinator.suspend(
    request(),
    secondSelection,
    (value) => resumed.push(value),
  );
  assert.equal(edited.shouldPrompt, false);
  const form = await coordinator.edit();
  assert.equal(form.saved.tokens, 64_000);
  const result = await coordinator.handle({
    ...saveValues(80_000),
    editId: [form.view.editId],
  });
  assert.deepEqual(result.state.saved, { state: "set", tokens: 80_000 });
  assert.deepEqual(resumed.at(-1).selectedItemIds, secondSelection);
  assert.equal(resumed.at(-1).state.estimate, true);
});

test("invalid input keeps the preview suspended; cancellation resumes without writing", async () => {
  const file = memoryFile();
  const coordinator = createContextPromptReturnToPreview(
    openContextSizes(file),
  );
  const resumed = [];
  await coordinator.suspend(request(), selectedItemIds, (value) =>
    resumed.push(value),
  );
  const invalid = await coordinator.handle(saveValues(999));
  assert.equal(invalid.resumed, false);
  assert.match(invalid.state.problem, /context size/i);
  assert.deepEqual(resumed, []);

  assert.equal(await coordinator.cancel(), true);
  assert.deepEqual(resumed[0].selectedItemIds, selectedItemIds);
  assert.deepEqual(resumed[0].state.saved, { state: "unasked" });
  assert.equal(file.writes, 0);
});

test("skipping resumes with the skipped status and preserves selection", async () => {
  const coordinator = createContextPromptReturnToPreview(
    openContextSizes(memoryFile()),
  );
  let resumed;
  await coordinator.suspend(request(), selectedItemIds, (value) => {
    resumed = value;
  });
  const result = await coordinator.handle(skipValues());
  assert.equal(result.resumed, true);
  assert.deepEqual(resumed.selectedItemIds, selectedItemIds);
  assert.deepEqual(resumed.state.saved, { state: "skipped" });
  assert.equal(resumed.state.chosen, null);
});

for (const action of ["save-context-size", "skip-context-size"]) {
  test(`a stale identical ${action} succeeds and resumes the preview`, async () => {
    const file = memoryFile();
    const store = openContextSizes(file);
    const coordinator = createContextPromptReturnToPreview(store);
    const other = createContextPromptFlow(store);
    const resumed = [];
    await coordinator.suspend(request(), selectedItemIds, (value) =>
      resumed.push(value),
    );
    await other.open(request());
    const values =
      action === "save-context-size" ? saveValues(64_000) : skipValues();
    await other.handle(values);

    const result = await coordinator.handle(values);
    assert.equal(result.resumed, true);
    assert.equal(result.state.problem, null);
    assert.deepEqual(
      result.state.saved,
      action === "save-context-size"
        ? { state: "set", tokens: 64_000 }
        : { state: "skipped" },
    );
    assert.equal(resumed.length, 1);
    assert.equal(file.writes, 1);
  });
}

test("retry after a write lands but throws succeeds when the stored answer matches", async () => {
  const file = memoryFile();
  const replace = file.replace;
  let throwAfterWrite = true;
  file.replace = async (next) => {
    await replace(next);
    if (throwAfterWrite) {
      throwAfterWrite = false;
      throw new Error("synthetic post-write failure");
    }
  };
  const coordinator = createContextPromptReturnToPreview(
    openContextSizes(file),
  );
  const resumed = [];
  await coordinator.suspend(request(), selectedItemIds, (value) =>
    resumed.push(value),
  );

  const failed = await coordinator.handle(saveValues(64_000));
  assert.equal(failed.resumed, false);
  assert.match(failed.state.problem ?? "", /could not save/i);
  assert.deepEqual(resumed, []);
  const retried = await coordinator.handle(saveValues(64_000));
  assert.equal(retried.resumed, true);
  assert.equal(retried.state.problem, null);
  assert.deepEqual(retried.state.saved, { state: "set", tokens: 64_000 });
  assert.equal(resumed.length, 1);
  assert.equal(file.writes, 1);
});

test("latest report is used while editing; changed model abandons the old preview", async () => {
  const coordinator = createContextPromptReturnToPreview(
    openContextSizes(memoryFile()),
  );
  const resumed = [];
  await coordinator.suspend(request(), selectedItemIds, (value) =>
    resumed.push(value),
  );
  const edit = await coordinator.edit(
    request({ report: { totalWindow: 180_000, freeSpace: 8_000 } }),
  );
  const result = await coordinator.handle({
    ...saveValues(64_000),
    editId: [edit.view.editId],
  });
  assert.equal(result.state.estimate, false);
  assert.deepEqual(result.state.chosen, { tokens: 180_000, estimate: false });
  assert.deepEqual(resumed[0].selectedItemIds, selectedItemIds);

  const abandoned = [];
  await coordinator.suspend(request(), selectedItemIds, (value) =>
    abandoned.push(value),
  );
  const stale = await coordinator.handle(
    saveValues(32_000),
    request({
      key: { agent: "codex", model: "model-b" },
    }),
  );
  assert.equal(stale, null);
  assert.deepEqual(abandoned, []);
  assert.equal(await coordinator.resume(), false);
});

test("failed preview refresh remains suspended and can be retried", async () => {
  const coordinator = createContextPromptReturnToPreview(
    openContextSizes(memoryFile()),
  );
  let calls = 0;
  await coordinator.suspend(request(), selectedItemIds, () => {
    calls += 1;
    if (calls === 1) throw new Error("preview unavailable");
  });
  await assert.rejects(
    coordinator.handle(saveValues(48_000)),
    /preview unavailable/,
  );
  assert.equal(calls, 1);
  assert.equal(await coordinator.resume(), true);
  assert.equal(calls, 2);
});
