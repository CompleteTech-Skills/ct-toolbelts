import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const key = { agent: "test-agent", model: "first" };
const missing = { totalWindow: null, freeSpace: null };
const start = { key, report: missing, personPresent: true };
const mid = { ...start, phase: "mid-session" };

function save(flow, tokens) {
  return flow.handle({
    action: ["save-context-size"],
    agent: [key.agent],
    model: [key.model],
    tokens: [String(tokens)],
  });
}

function checkQuestion(state, expectedKey, items = []) {
  assert.deepEqual(state.key, expectedKey);
  assert.equal(state.problem, null);
  assert.equal(state.shouldPrompt, true);
  assert.ok(state.view);
  assert.deepEqual(state.saved, { state: "unasked" });
  assert.equal(state.chosen, null);
  assert.equal(state.userSetting, null);
  assert.equal(state.freeSpaceLabel, "Free space not known");
  assert.deepEqual(state.scoreInput, { items });
}

function checkSaved(state, tokens, editing = false) {
  assert.deepEqual(state.key, key);
  assert.equal(state.problem, null);
  assert.equal(state.shouldPrompt, false);
  if (editing) {
    assert.ok(state.view);
    assert.match(
      renderNodes(state.view.body),
      new RegExp(`name="tokens"[^>]*value="${tokens}"`),
    );
  } else {
    assert.equal(state.view, null);
  }
  assert.deepEqual(state.saved, { state: "set", tokens });
  assert.equal(state.userSetting, tokens);
}

function checkEstimate(state, tokens, remaining, items, editing = false) {
  checkSaved(state, tokens, editing);
  assert.deepEqual(state.chosen, { tokens, estimate: true });
  assert.deepEqual(state.context.available, {
    tokens,
    basis: "user-setting",
    estimate: true,
  });
  assert.equal(state.context.measurement, undefined);
  assert.equal(state.estimate, true);
  assert.equal(
    state.freeSpaceLabel,
    `Free space: ${remaining} tokens (estimate)`,
  );
  assert.deepEqual(state.scoreInput, { totalContext: tokens, items });
}

test("an edited window still counts unloaded text when measurements disappear", async () => {
  let content;
  let writes = 0;
  const file = {
    async read() {
      return content;
    },
    async replace(next) {
      content = next;
      writes++;
    },
  };
  const newFlow = () => createContextPromptFlow(openContextSizes(file));
  const first = newFlow();
  checkQuestion(await first.open(start), key);
  const saved = await save(first, 64_000);
  checkEstimate(saved, 64_000, 64_000, []);
  assert.equal(writes, 1);

  const retained = [
    { id: "guide", kind: "skill", tokens: 6_000 },
    { id: "lookup", kind: "tool", tokens: 2_000 },
  ];
  const counted = [
    { kind: "skill", tokens: 6_000, loaded: true },
    { kind: "tool", tokens: 2_000, loaded: true },
  ];
  const loaded = await first.open({
    ...mid,
    previousContext: saved.context,
    change: {
      type: "load",
      items: [...retained, { id: "extra", kind: "tool", tokens: 1_000 }],
    },
  });
  checkEstimate(loaded, 64_000, 55_000, [
    ...counted,
    { kind: "tool", tokens: 1_000, loaded: true },
  ]);

  // Unload everything. Only the extra tool's text actually leaves context.
  const unloaded = await first.open({
    ...mid,
    previousContext: loaded.context,
    change: {
      type: "unload",
      ids: ["guide", "lookup", "extra"],
      removedIds: ["extra"],
    },
  });
  assert.deepEqual(unloaded.context.items, retained);
  checkEstimate(unloaded, 64_000, 56_000, counted);

  const flow = newFlow();
  const returned = await flow.open({
    ...mid,
    previousContext: unloaded.context,
  });
  checkEstimate(returned, 64_000, 56_000, counted);
  checkEstimate(await flow.edit(), 64_000, 56_000, counted, true);
  assert.equal(writes, 1);
  const edited = await save(flow, 80_000);
  checkEstimate(edited, 80_000, 72_000, counted);
  assert.equal(writes, 2);

  // A reported window alone still leaves mid-session free space estimated.
  const windowOnly = await flow.open({
    ...mid,
    previousContext: edited.context,
    report: { totalWindow: 96_000, freeSpace: null },
  });
  checkSaved(windowOnly, 80_000);
  assert.deepEqual(windowOnly.chosen, { tokens: 96_000, estimate: false });
  assert.equal(windowOnly.context.available.basis, "total-window");
  assert.equal(windowOnly.estimate, true);
  assert.equal(
    windowOnly.freeSpaceLabel,
    "Free space: 88000 tokens (estimate)",
  );
  assert.deepEqual(windowOnly.scoreInput, {
    totalContext: 96_000,
    items: counted,
  });

  const measured = await flow.open({
    ...mid,
    previousContext: windowOnly.context,
    report: { totalWindow: 96_000, freeSpace: 42_000 },
  });
  checkSaved(measured, 80_000);
  assert.deepEqual(measured.chosen, { tokens: 96_000, estimate: false });
  assert.equal(measured.estimate, false);
  assert.equal(measured.freeSpaceLabel, "Free space: 42000 tokens");
  assert.deepEqual(measured.context.available, {
    basis: "free-space",
    tokens: 50_000,
    estimate: false,
  });
  assert.deepEqual(measured.scoreInput, {
    freeContext: 42_000,
    items: counted.map((item) => ({
      ...item,
      resident: true,
      residentTokens: item.tokens,
    })),
  });
  const score = calculateLoadScore(measured.scoreInput);
  assert.equal(score.itemCount, 2);
  assert.equal(score.tokensUsed, 8_000);
  assert.equal(score.contextCapacity, 50_000);

  // With the same retained text, a different model still needs its own answer.
  const other = { ...key, model: "second" };
  const control = await newFlow().open({
    ...mid,
    key: other,
    previousContext: measured.context,
  });
  checkQuestion(control, other, counted);
  assert.equal(writes, 2);

  const fallback = await flow.open({
    ...mid,
    previousContext: measured.context,
  });
  assert.deepEqual(fallback.context.items, retained);
  checkEstimate(fallback, 80_000, 72_000, counted);

  const cleared = await flow.open({
    ...mid,
    previousContext: fallback.context,
    change: {
      type: "unload",
      ids: ["guide", "lookup"],
      removedIds: ["guide", "lookup"],
    },
  });
  assert.deepEqual(cleared.context.items, []);
  checkEstimate(cleared, 80_000, 80_000, []);

  const reopened = newFlow();
  checkEstimate(await reopened.open(start), 80_000, 80_000, []);
  assert.deepEqual(await openContextSizes(file).get(other), {
    state: "unasked",
  });
  assert.equal(writes, 2);
});
