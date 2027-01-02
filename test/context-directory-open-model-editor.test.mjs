import assert from "node:assert/strict";
import test from "node:test";
import { createContextDirectoryEditor } from "../packages/picker/src/context-directory-editor.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

function createMemoryStore(initial = {}) {
  const entries = new Map(
    Object.entries(initial).map(([key, value]) => [key, { ...value }]),
  );
  const calls = {
    get: 0,
    set: 0,
    skip: 0,
    setIfSkipped: 0,
    skipIfSkipped: 0,
  };
  const keyOf = (key) => JSON.stringify([key.agent, key.model]);

  return {
    calls,
    writes: () =>
      calls.set + calls.skip + calls.setIfSkipped + calls.skipIfSkipped,
    snapshot: () =>
      Object.fromEntries(
        [...entries.entries()].map(([key, value]) => [key, { ...value }]),
      ),
    async get(key) {
      calls.get += 1;
      const value = entries.get(keyOf(key));
      return value ? { ...value } : { state: "unasked" };
    },
    async set(key, tokens) {
      calls.set += 1;
      entries.set(keyOf(key), { state: "set", tokens });
    },
    async skip(key) {
      calls.skip += 1;
      entries.set(keyOf(key), { state: "skipped" });
    },
    async setIfSkipped(key, tokens) {
      calls.setIfSkipped += 1;
      const id = keyOf(key);
      if (entries.get(id)?.state !== "skipped") return false;
      entries.set(id, { state: "set", tokens });
      return true;
    },
    async skipIfSkipped(key) {
      calls.skipIfSkipped += 1;
      return entries.get(keyOf(key))?.state === "skipped";
    },
  };
}

const observation = (agent, model, totalWindow = null, freeSpace = null) => ({
  key: { agent, model },
  report: { totalWindow, freeSpace },
});

function formAction(action, key, extra = {}) {
  return {
    action: [action],
    agent: [key.agent],
    model: [key.model],
    ...extra,
  };
}

function rowFor(state, agent, model) {
  return state.rows.find(
    (row) => row.key.agent === agent && row.key.model === model,
  );
}

test("renders all statuses and browsing never writes or triggers prompts", async () => {
  const store = createMemoryStore({
    '["agent-saved","m"]': { state: "set", tokens: 64_000 },
    '["agent-masked","m"]': { state: "set", tokens: 32_000 },
    '["agent-skipped","m"]': { state: "skipped" },
  });
  const observations = [
    observation("agent-reported", "m", 200_000),
    observation("agent-saved", "m"),
    observation("agent-masked", "m", 128_000),
    observation("agent-skipped", "m"),
    observation("agent-unanswered", "m"),
  ];
  const editor = createContextDirectoryEditor({ store, observations });

  const first = await editor.open();
  const second = await editor.refresh();

  assert.equal(first.mode, "directory");
  assert.equal(first.editing, null);
  assert.equal(first.prompt, null);
  assert.equal(second.mode, "directory");
  assert.equal(store.writes(), 0);

  assert.deepEqual(
    first.rows.map((row) => [row.key.agent, row.key.model, row.status]),
    [
      ["agent-reported", "m", "reported"],
      ["agent-saved", "m", "saved"],
      ["agent-masked", "m", "saved-masked"],
      ["agent-skipped", "m", "skipped"],
      ["agent-unanswered", "m", "unanswered"],
    ],
  );

  const html = renderPage(first.view);
  assert.match(html, /Reported/);
  assert.match(html, /Saved \(estimate\)/);
  assert.match(html, /Saved \(masked by report\)/);
  assert.match(html, /Skipped/);
  assert.match(html, /Unanswered/);
  assert.match(html, /64000 tokens \(estimate\)/);
  assert.match(html, /32000 tokens \(estimate\)/);
  assert.match(html, /128000 tokens/);
  assert.match(html, /200000 tokens/);

  // Only saved and saved-masked rows receive edit forms.
  const editForms =
    html.match(/name="action" value="open-context-model-editor"/g) ?? [];
  assert.equal(editForms.length, 2);
  assert.equal(rowFor(first, "agent-reported", "m").editRequest, null);
  assert.equal(rowFor(first, "agent-skipped", "m").editRequest, null);
  assert.equal(rowFor(first, "agent-unanswered", "m").editRequest, null);
  assert.ok(rowFor(first, "agent-saved", "m").editRequest);
  assert.ok(rowFor(first, "agent-masked", "m").editRequest);
  // No prompt form is rendered while browsing.
  assert.doesNotMatch(html, /name="action" value="save-context-size"/);
  assert.doesNotMatch(html, /name="action" value="skip-context-size"/);
});

test("keeps two agents sharing a model label isolated when opening and saving", async () => {
  const store = createMemoryStore({
    '["codex","shared"]': { state: "set", tokens: 64_000 },
    '["claude","shared"]': { state: "set", tokens: 128_000 },
  });
  const observations = [
    observation("codex", "shared"),
    observation("claude", "shared"),
  ];
  const editor = createContextDirectoryEditor({ store, observations });
  await editor.open();

  const editing = await editor.handle(
    formAction("open-context-model-editor", {
      agent: "codex",
      model: "shared",
    }),
  );
  assert.equal(editing.mode, "editing");
  assert.deepEqual(editing.editing, { agent: "codex", model: "shared" });
  assert.equal(editing.prompt.shouldPrompt, false);
  assert.ok(editing.prompt.view?.editId);

  // Reject a submission targeting the other agent with the same model label.
  const wrongAgent = await editor.handle(
    formAction(
      "save-context-size",
      { agent: "claude", model: "shared" },
      {
        tokens: ["96000"],
        editId: [editing.prompt.view.editId],
      },
    ),
  );
  assert.equal(wrongAgent.mode, "editing");
  assert.ok(wrongAgent.problem);
  assert.equal(store.writes(), 0);
  assert.deepEqual(store.snapshot(), {
    '["codex","shared"]': { state: "set", tokens: 64_000 },
    '["claude","shared"]': { state: "set", tokens: 128_000 },
  });

  // Save for the exact opened pair.
  const returned = await editor.handle(
    formAction(
      "save-context-size",
      { agent: "codex", model: "shared" },
      {
        tokens: ["96000"],
        editId: [editing.prompt.view.editId],
      },
    ),
  );
  assert.equal(returned.mode, "directory");
  assert.equal(returned.editing, null);
  assert.equal(rowFor(returned, "codex", "shared").saved.tokens, 96_000);
  assert.equal(rowFor(returned, "claude", "shared").saved.tokens, 128_000);
  assert.equal(store.writes(), 1);
});

test("rereads the directory on return so a changed report supersedes an estimate without erasing the saved answer", async () => {
  const store = createMemoryStore({
    '["codex","m"]': { state: "set", tokens: 64_000 },
  });
  const editor = createContextDirectoryEditor({
    store,
    observations: [observation("codex", "m")],
  });
  const opened = await editor.open();
  assert.equal(rowFor(opened, "codex", "m").status, "saved");
  assert.equal(rowFor(opened, "codex", "m").effectiveEstimate, true);

  const editing = await editor.handle(
    formAction("open-context-model-editor", { agent: "codex", model: "m" }),
  );
  assert.equal(editing.mode, "editing");
  const editId = editing.prompt.view.editId;

  // Report changes while editing.
  const updatedObservations = [observation("codex", "m", 200_000, 150_000)];
  const refreshedEditing = await editor.refresh(updatedObservations);
  assert.equal(refreshedEditing.mode, "editing");
  assert.equal(refreshedEditing.prompt.report.totalWindow, 200_000);
  assert.equal(refreshedEditing.prompt.estimate, false);
  assert.equal(store.writes(), 0);

  // Saving updates the stored answer and returns to the reread directory where the report masks it.
  const returned = await editor.handle(
    formAction(
      "save-context-size",
      { agent: "codex", model: "m" },
      { tokens: ["80000"], editId: [editId] },
    ),
    updatedObservations,
  );
  assert.equal(returned.mode, "directory");
  const row = rowFor(returned, "codex", "m");
  assert.equal(row.status, "saved-masked");
  assert.equal(row.reportedSize, 200_000);
  assert.equal(row.effectiveSize, 200_000);
  assert.equal(row.effectiveEstimate, false);
  assert.deepEqual(row.saved, { state: "set", tokens: 80_000 });
  assert.match(renderPage(returned.view), /80000 tokens \(estimate\)/);
  assert.match(renderPage(returned.view), /200000 tokens/);
});

test("cancellation during editing writes nothing and rereads any changed report", async () => {
  const store = createMemoryStore({
    '["codex","m"]': { state: "set", tokens: 64_000 },
  });
  const editor = createContextDirectoryEditor({
    store,
    observations: [observation("codex", "m")],
  });
  await editor.open();

  const editing = await editor.handle(
    formAction("open-context-model-editor", { agent: "codex", model: "m" }),
  );
  const editId = editing.prompt.view.editId;

  const returned = await editor.handle(
    formAction(
      "cancel-context-size",
      { agent: "codex", model: "m" },
      { editId: [editId] },
    ),
    [observation("codex", "m", 160_000)],
  );

  assert.equal(returned.mode, "directory");
  assert.equal(returned.editing, null);
  assert.equal(store.writes(), 0);
  const row = rowFor(returned, "codex", "m");
  assert.equal(row.status, "saved-masked");
  assert.equal(row.reportedSize, 160_000);
  assert.deepEqual(row.saved, { state: "set", tokens: 64_000 });
});

test("preserves helper restrictions by refusing direct edit routes for skipped, reported, unanswered, and unknown pairs", async () => {
  const store = createMemoryStore({
    '["pi","m"]': { state: "skipped" },
  });
  const editor = createContextDirectoryEditor({
    store,
    observations: [
      observation("pi", "m"),
      observation("reported", "m", 128_000),
      observation("unanswered", "m"),
    ],
  });
  await editor.open();

  for (const key of [
    { agent: "pi", model: "m" },
    { agent: "reported", model: "m" },
    { agent: "unanswered", model: "m" },
    { agent: "unknown", model: "m" },
  ]) {
    const result = await editor.handle(
      formAction("open-context-model-editor", key),
    );
    assert.equal(result.mode, "directory");
    assert.equal(result.editing, null);
    assert.ok(result.problem);
    assert.equal(store.writes(), 0);
  }
});

test("refuses direct edit if a row becomes skipped in the store before opening", async () => {
  const store = createMemoryStore({
    '["codex","m"]': { state: "set", tokens: 64_000 },
  });
  const editor = createContextDirectoryEditor({
    store,
    observations: [observation("codex", "m")],
  });
  const initial = await editor.open();
  assert.equal(rowFor(initial, "codex", "m").status, "saved");

  await store.skip({ agent: "codex", model: "m" });
  const writesBefore = store.writes();

  const refused = await editor.handle(
    formAction("open-context-model-editor", { agent: "codex", model: "m" }),
  );
  assert.equal(refused.mode, "directory");
  assert.equal(refused.editing, null);
  assert.ok(refused.problem);
  assert.equal(rowFor(refused, "codex", "m").status, "skipped");
  assert.equal(store.writes(), writesBefore);
});

test("refuses invalid directory actions and keeps editing on validation error", async () => {
  const store = createMemoryStore({
    '["codex","m"]': { state: "set", tokens: 64_000 },
  });
  const editor = createContextDirectoryEditor({
    store,
    observations: [observation("codex", "m")],
  });
  await editor.open();

  const badAction = await editor.handle(
    formAction("save-context-size", { agent: "codex", model: "m" }),
  );
  assert.equal(badAction.mode, "directory");
  assert.ok(badAction.problem);
  assert.equal(store.writes(), 0);

  const editing = await editor.handle(
    formAction("open-context-model-editor", { agent: "codex", model: "m" }),
  );
  const invalidSave = await editor.handle(
    formAction(
      "save-context-size",
      { agent: "codex", model: "m" },
      { tokens: ["abc"], editId: [editing.prompt.view.editId] },
    ),
  );
  assert.equal(invalidSave.mode, "editing");
  assert.ok(invalidSave.problem);
  assert.equal(store.writes(), 0);
});

test("skipping during editing writes skipped and removes the edit route on return", async () => {
  const store = createMemoryStore({
    '["codex","m"]': { state: "set", tokens: 64_000 },
  });
  const editor = createContextDirectoryEditor({
    store,
    observations: [observation("codex", "m")],
  });
  await editor.open();

  const editing = await editor.handle(
    formAction("open-context-model-editor", { agent: "codex", model: "m" }),
  );
  const returned = await editor.handle(
    formAction(
      "skip-context-size",
      { agent: "codex", model: "m" },
      { editId: [editing.prompt.view.editId] },
    ),
  );

  assert.equal(returned.mode, "directory");
  const row = rowFor(returned, "codex", "m");
  assert.equal(row.status, "skipped");
  assert.equal(row.editRequest, null);
  assert.equal(store.writes(), 1);
  assert.doesNotMatch(
    renderPage(returned.view),
    /name="action" value="open-context-model-editor"/,
  );
});
