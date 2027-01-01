import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";

const first = {
  key: { agent: "sample", model: "first" },
  personPresent: true,
  report: { totalWindow: null, freeSpace: null },
};
const second = { ...first, key: { ...first.key, model: "second" } };

function setup() {
  let content;
  let writes = 0;
  const settings = openContextSizes({
    async read() {
      return content;
    },
    async replace(text) {
      writes++;
      content = text;
    },
  });
  // Only the read result is shared. Each model has its own stored answer.
  const result = {};
  const store = {
    ...settings,
    async get(key) {
      const answer = await settings.get(key);
      delete result.tokens;
      return Object.assign(result, answer);
    },
  };
  return {
    settings,
    flow: createContextPromptFlow(store),
    other: createContextPromptFlow(store),
    get writes() {
      return writes;
    },
  };
}

function form(state, action, tokens) {
  const { editId } = state.view;
  return {
    agent: [state.key.agent],
    model: [state.key.model],
    action: [action],
    ...(editId === undefined ? {} : { editId: [editId] }),
    ...(tokens === undefined ? {} : { tokens: [String(tokens)] }),
  };
}

function assertEstimate(state, key, tokens) {
  assert.deepEqual(state.key, key);
  assert.deepEqual(state.saved, { state: "set", tokens });
  assert.equal(state.userSetting, tokens);
  assert.deepEqual(state.chosen, { tokens, estimate: true });
  assert.equal(state.shouldPrompt, false);
  assert.deepEqual(state.scoreInput, { totalContext: tokens, items: [] });
  assert.equal(state.estimate, true);
  assert.equal(state.freeSpaceLabel, `Free space: ${tokens} tokens (estimate)`);
}

test("Cancel restores the edit's original size until an explicit reopen", async () => {
  const fixture = setup();
  const { flow, other, settings } = fixture;
  await settings.set(first.key, 32_000);
  await settings.set(second.key, 64_000);
  const edit = await flow.edit(first);
  assertEstimate(edit, first.key, 32_000);

  const concurrent = await other.edit(first);
  const saved = await other.handle(
    form(concurrent, "save-context-size", 48_000),
  );
  assertEstimate(saved, first.key, 48_000);
  assert.equal(saved.view, null);
  assertEstimate(await other.open(second), second.key, 64_000);

  const cancelled = await flow.handle(form(edit, "cancel-context-size"));
  assertEstimate(cancelled, first.key, 32_000);
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.problem, null);
  assert.equal(cancelled.view, null);
  assert.equal(fixture.writes, 3);
  assert.deepEqual(await settings.get(first.key), saved.saved);
  const reopened = await flow.open(first);
  assertEstimate(reopened, first.key, 48_000);
  assert.equal(reopened.view, null);
  assertEstimate(other.refresh(second), second.key, 64_000);
});

test("a losing first answer keeps the winner when another model is unasked", async () => {
  const fixture = setup();
  const { flow, other, settings } = fixture;
  const question = await flow.open(first);
  const competing = await other.open(first);
  assert.equal(question.shouldPrompt, true);
  assert.equal(competing.shouldPrompt, true);
  const winner = await other.handle(
    form(competing, "save-context-size", 32_000),
  );
  assertEstimate(winner, first.key, 32_000);
  const conflict = await flow.handle(
    form(question, "save-context-size", 48_000),
  );
  assertEstimate(conflict, first.key, 32_000);
  assert.match(conflict.problem, /48000 tokens was not saved/);
  assert.deepEqual(conflict.view.attempted, {
    value: "48000",
    status: "unsaved",
  });

  const next = await other.open(second);
  assert.equal(next.shouldPrompt, true);
  assert.deepEqual(next.saved, { state: "unasked" });
  assert.deepEqual(flow.refresh(first), conflict);
  const cancelled = await flow.handle(form(conflict, "cancel-context-size"));
  assert.deepEqual(cancelled, { ...winner, cancelled: true });
  assert.equal(fixture.writes, 1);
  assert.deepEqual(await settings.get(first.key), winner.saved);
  assert.deepEqual(await settings.get(second.key), next.saved);
});

test("refresh keeps an invalid draft separate from the saved estimate and fresh measurements", async () => {
  const fixture = setup();
  const { flow, other, settings } = fixture;
  await settings.set(first.key, 32_000);
  await settings.set(second.key, 64_000);
  const edit = await flow.edit(first);
  const invalid = await flow.handle(form(edit, "save-context-size", 999));
  assert.ok(invalid.problem);
  assert.deepEqual(invalid.view.attempted, { value: "999", status: "unsaved" });
  await settings.set(first.key, 48_000);
  assertEstimate(await other.open(second), second.key, 64_000);

  const request = {
    ...first,
    phase: "mid-session",
    change: {
      type: "load",
      items: [{ id: "one", kind: "skill", tokens: 500 }],
    },
  };
  const items = [{ kind: "skill", tokens: 500, loaded: true }];
  const refreshed = flow.refresh(request);
  assert.deepEqual(refreshed.saved, { state: "set", tokens: 32_000 });
  assert.equal(refreshed.shouldPrompt, false);
  assert.deepEqual(refreshed.view, invalid.view);
  assert.deepEqual(refreshed.scoreInput, { totalContext: 32_000, items });
  assert.equal(refreshed.estimate, true);
  assert.equal(refreshed.freeSpaceLabel, "Free space: 31500 tokens (estimate)");

  const measured = flow.refresh({
    ...request,
    report: { totalWindow: 96_000, freeSpace: 7_000 },
  });
  assert.deepEqual(measured.saved, refreshed.saved);
  assert.deepEqual(measured.chosen, { tokens: 96_000, estimate: false });
  assert.deepEqual(measured.scoreInput, { freeContext: 7_000, items });
  assert.equal(measured.estimate, false);
  assert.equal(measured.freeSpaceLabel, "Free space: 7000 tokens");
  assert.deepEqual(measured.view, invalid.view);
  assert.deepEqual(flow.refresh(request), refreshed);
  assert.equal(fixture.writes, 3);
  assertEstimate(await flow.open(first), first.key, 48_000);
});
