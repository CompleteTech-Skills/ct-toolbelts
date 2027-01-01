import assert from "node:assert/strict";
import test from "node:test";
import { createContextPromptModelReturn } from "../packages/picker/src/context-prompt-model-return.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function memoryStore() {
  const values = new Map();
  let reads = 0;
  let writes = 0;
  const id = (key) => JSON.stringify([key.agent, key.model]);
  return {
    values,
    get reads() {
      return reads;
    },
    get writes() {
      return writes;
    },
    store: {
      async get(key) {
        reads += 1;
        const value = values.get(id(key));
        if (value === undefined) return { state: "unasked" };
        return value === "skipped"
          ? { state: "skipped" }
          : { state: "set", tokens: value };
      },
      async set(key, tokens) {
        writes += 1;
        values.set(id(key), tokens);
      },
      async skip(key) {
        writes += 1;
        values.set(id(key), "skipped");
      },
      async setIfUnasked(key, tokens) {
        if (values.has(id(key))) return false;
        writes += 1;
        values.set(id(key), tokens);
        return true;
      },
      async skipIfUnasked(key) {
        if (values.has(id(key))) return false;
        writes += 1;
        values.set(id(key), "skipped");
        return true;
      },
    },
  };
}

const noReport = { totalWindow: null, freeSpace: null };
const request = (agent, model, report = noReport) => ({
  key: { agent, model },
  report,
  personPresent: true,
});

test("rejects mismatched latestRequest on returnTo without mutating state or touching the store", async () => {
  const mem = memoryStore();
  const flow = createContextPromptModelReturn(mem.store);
  const first = request("codex", "model-a");
  const second = request("claude-code", "model-b");
  const active = request("pi", "model-c");

  await flow.open(first);
  flow.setDraft("32000");

  await flow.open(second);
  flow.setDraft("64000");

  const openedActive = await flow.open(active);
  flow.setDraft("96000");
  assert.deepEqual(openedActive.currentPair, active.key);
  assert.deepEqual(openedActive.interrupted, [
    { key: first.key, draft: "32000" },
    { key: second.key, draft: "64000" },
  ]);

  const readsBefore = mem.reads;
  const writesBefore = mem.writes;

  // Different model on the same agent.
  await assert.rejects(
    () => flow.returnTo(first.key, request("codex", "other-model")),
    /does not match/i,
  );
  // Same model on a different agent.
  await assert.rejects(
    () => flow.returnTo(second.key, request("other-agent", "model-b")),
    /does not match/i,
  );
  // Missing interrupted question remains rejected consistently.
  await assert.rejects(
    () => flow.returnTo({ agent: "codex", model: "missing-model" }),
    /No interrupted context question/i,
  );

  assert.equal(mem.reads, readsBefore);
  assert.equal(mem.writes, writesBefore);

  // Inspect live state without changing the draft value: active form,
  // interrupted order, and all drafts must survive both rejected returns.
  const live = flow.setDraft("96000");
  assert.deepEqual(live.currentPair, active.key);
  assert.equal(live.shouldPrompt, true);
  assert.equal(live.draft, "96000");
  assert.deepEqual(live.interrupted, [
    { key: first.key, draft: "32000" },
    { key: second.key, draft: "64000" },
  ]);
  const liveHtml = renderNodes(live.view.body);
  assert.match(liveHtml, /Current: pi \/ model-c/);
  assert.match(liveHtml, /value="96000"/);
  const firstBtn = liveHtml.indexOf("Return to codex / model-a");
  const secondBtn = liveHtml.indexOf("Return to claude-code / model-b");
  assert.ok(firstBtn !== -1 && secondBtn !== -1 && firstBtn < secondBtn);

  // Retry first with a matching report carrying a newly known window.
  const returnedFirst = await flow.returnTo(
    first.key,
    request("codex", "model-a", { totalWindow: 200_000, freeSpace: 150_000 }),
  );
  assert.equal(returnedFirst.shouldPrompt, false);
  assert.equal(returnedFirst.draft, "");
  assert.equal(returnedFirst.estimate, false);
  assert.equal(returnedFirst.freeSpaceLabel, "Free space: 200000 tokens");
  assert.deepEqual(returnedFirst.currentPair, first.key);
  assert.deepEqual(returnedFirst.interrupted, [
    { key: second.key, draft: "64000" },
    { key: active.key, draft: "96000" },
  ]);
  const firstHtml = renderNodes(returnedFirst.view.body);
  assert.match(firstHtml, /Current: codex \/ model-a/);
  assert.match(firstHtml, /Return to claude-code \/ model-b/);
  assert.match(firstHtml, /Return to pi \/ model-c/);
  assert.doesNotMatch(firstHtml, /save-context-size/);

  // Answer the second pair through another handle sharing the store.
  const otherHandle = createContextPromptModelReturn(mem.store);
  await otherHandle.open(second);
  const answered = await otherHandle.handle({
    action: ["save-context-size"],
    agent: [second.key.agent],
    model: [second.key.model],
    tokens: ["48000"],
  });
  assert.deepEqual(answered.saved, { state: "set", tokens: 48_000 });
  assert.equal(answered.freeSpaceLabel, "Free space: 48000 tokens (estimate)");

  // Retry second with a matching report; the saved answer suppresses the
  // question and labels free space as an estimate.
  const returnedSecond = await flow.returnTo(
    second.key,
    request("claude-code", "model-b", noReport),
  );
  assert.equal(returnedSecond.shouldPrompt, false);
  assert.equal(returnedSecond.draft, "");
  assert.equal(returnedSecond.estimate, true);
  assert.deepEqual(returnedSecond.saved, { state: "set", tokens: 48_000 });
  assert.equal(
    returnedSecond.freeSpaceLabel,
    "Free space: 48000 tokens (estimate)",
  );
  assert.deepEqual(returnedSecond.currentPair, second.key);
  assert.deepEqual(returnedSecond.interrupted, [
    { key: active.key, draft: "96000" },
  ]);
  const secondHtml = renderNodes(returnedSecond.view.body);
  assert.match(secondHtml, /Current: claude-code \/ model-b/);
  assert.match(secondHtml, /Return to pi \/ model-c/);
  assert.doesNotMatch(secondHtml, /save-context-size/);

  // Return to the previously active pair and confirm its draft stayed intact.
  const returnedActive = await flow.returnTo(active.key);
  assert.equal(returnedActive.shouldPrompt, true);
  assert.equal(returnedActive.draft, "96000");
  assert.equal(returnedActive.freeSpaceLabel, "Free space not known");
  assert.deepEqual(returnedActive.currentPair, active.key);
  assert.deepEqual(returnedActive.interrupted, []);
  assert.match(renderNodes(returnedActive.view.body), /value="96000"/);
  assert.equal(mem.values.size, 1);
});
