import assert from "node:assert/strict";
import test from "node:test";
import { createContextAnswerDirectory } from "../packages/picker/src/context-answer-directory.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function memoryStore(initial = new Map()) {
  const answers = new Map(initial);
  return {
    answers,
    async get(key) {
      return (
        answers.get(JSON.stringify([key.agent, key.model])) ?? {
          state: "unasked",
        }
      );
    },
  };
}

const pair = (agent, model) => ({ agent, model });
const pairId = (key) => JSON.stringify([key.agent, key.model]);
const choose = (agent, model) => ({
  action: ["edit-context-answer"],
  agent: [agent],
  model: [model],
});

test("directory distinguishes answers for identical model names and labels saved windows in tokens", async () => {
  const alpha = pair("agent-a", "shared-model");
  const beta = pair("agent-b", "shared-model");
  const gamma = pair("agent-c", "new-model");
  const store = memoryStore([
    [pairId(alpha), { state: "set", tokens: 64_000 }],
    [pairId(beta), { state: "skipped" }],
  ]);
  const directory = createContextAnswerDirectory(
    () => [alpha, beta, gamma],
    store,
  );
  const html = renderNodes((await directory.open()).body);

  assert.ok(html.indexOf("agent-a") < html.indexOf("agent-b"));
  assert.match(html, /64,000 tokens/);
  assert.match(html, /Skipped/);
  assert.match(html, /Not answered/);
  assert.equal(
    (html.match(/name="model" value="shared-model"/g) ?? []).length,
    2,
  );

  const selected = await directory.select(choose("agent-a", "shared-model"));
  assert.deepEqual(selected.selected?.key, alpha);
  assert.deepEqual(selected.selected?.answer, { state: "set", tokens: 64_000 });
  assert.match(renderNodes(selected.selected.view.body), /value="agent-a"/);
  assert.match(
    renderNodes(selected.selected.view.body),
    /value="shared-model"/,
  );
  assert.match(renderNodes(selected.selected.view.body), /value="64000"/);
});

test("selection is refused when its pair was removed by refresh", async () => {
  const removed = pair("agent-a", "model-a");
  let keys = [removed, pair("agent-b", "model-b")];
  const directory = createContextAnswerDirectory(() => keys, memoryStore());
  await directory.open();
  keys = [pair("agent-b", "model-b")];

  const result = await directory.select(choose("agent-a", "model-a"));
  assert.equal(result.selected, null);
  assert.match(result.problem, /no longer available/i);
  const html = renderNodes(result.view.body);
  assert.doesNotMatch(html, /agent-a/);
  assert.match(html, /agent-b/);
});

test("selection survives a reorder because identity is the agent and model pair", async () => {
  const first = pair("agent-a", "same");
  const second = pair("agent-b", "same");
  let keys = [first, second];
  const directory = createContextAnswerDirectory(() => keys, memoryStore());
  await directory.open();
  keys = [second, first];

  const result = await directory.select(choose("agent-a", "same"));
  assert.equal(result.problem, null);
  assert.deepEqual(result.selected?.key, first);
});

test("selection uses the refreshed answer when a skipped answer becomes set", async () => {
  const key = pair("agent-a", "model-a");
  const store = memoryStore([[pairId(key), { state: "skipped" }]]);
  const directory = createContextAnswerDirectory(() => [key], store);
  const before = renderNodes((await directory.open()).body);
  assert.match(before, /Skipped/);

  store.answers.set(pairId(key), { state: "set", tokens: 128_000 });
  const result = await directory.select(choose("agent-a", "model-a"));
  assert.equal(result.problem, null);
  assert.deepEqual(result.selected?.answer, { state: "set", tokens: 128_000 });
  const html = renderNodes(result.selected.view.body);
  assert.match(html, /value="128000"/);
  assert.doesNotMatch(html, /chose not to set/i);
});

test("invalid and mismatched selections do not return an edit view", async () => {
  const key = pair("agent-a", "model-a");
  const directory = createContextAnswerDirectory(() => [key], memoryStore());
  await directory.open();

  const wrongAction = await directory.select({
    ...choose(key.agent, key.model),
    action: ["save-context-size"],
  });
  assert.equal(wrongAction.selected, null);
  assert.match(wrongAction.problem, /invalid selection/i);

  const mismatch = await directory.select(choose(key.agent, "other-model"));
  assert.equal(mismatch.selected, null);
  assert.match(mismatch.problem, /no longer available/i);
});
