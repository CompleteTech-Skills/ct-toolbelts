import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";
import { contextEditWindowDifference } from "../packages/picker/src/context-edit-window-difference.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function memoryFile(initial) {
  let content = initial;
  let writes = 0;
  return {
    get content() {
      return content;
    },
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

function seeded(key, tokens) {
  return JSON.stringify({
    [JSON.stringify([key.agent, key.model])]: tokens,
  });
}

function values(tokens) {
  return { tokens: [String(tokens)] };
}

async function editingState(key, savedTokens, report) {
  const file = memoryFile(seeded(key, savedTokens));
  const flow = createContextPromptFlow(openContextSizes(file));
  const state = await flow.edit({ key, report, personPresent: true });
  return { file, state };
}

test("reviews a corrected edit against the report and explains the saved fallback", async () => {
  const key = { agent: "codex", model: "model-a" };
  const { file, state } = await editingState(key, 64_000, {
    totalWindow: 128_000,
    freeSpace: 12_000,
  });
  const view = contextEditWindowDifference(state, values(128_000));
  const html = renderNodes(view.body);

  assert.match(html, /Agent reported full context window: 128000 tokens/);
  assert.match(html, /saved answer \(64000 tokens\)/i);
  assert.match(
    html,
    /Pending edit \(128000 tokens\) matches the reported total window/,
  );
  assert.match(html, /128000 tokens will remain as the saved estimate/);
  assert.match(view.announcement, /matches the reported total window/);
  assert.doesNotMatch(html, /<form|<input|<button/);
  assert.equal(file.writes, 0);
});

test("shows the pending token distance and keeps a skipped answer until saved", async () => {
  const key = { agent: "claude", model: "model-skip" };
  const file = memoryFile(undefined);
  const flow = createContextPromptFlow(openContextSizes(file));
  await flow.open({
    key,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
  });
  const skipped = await flow.handle({
    action: ["skip-context-size"],
    agent: [key.agent],
    model: [key.model],
  });
  const editing = await flow.edit({
    key,
    report: { totalWindow: 96_000, freeSpace: null },
    personPresent: true,
  });
  assert.deepEqual(editing.saved, skipped.saved);

  const html = renderNodes(
    contextEditWindowDifference(editing, values(80_000)).body,
  );
  assert.match(html, /16000 tokens smaller than the reported total window/);
  assert.match(html, /saved answer skipped/i);
  assert.match(
    html,
    /Your skipped choice is kept.*will not be asked automatically again/i,
  );
  assert.equal(file.writes, 1);
});

test("does not compare a full window edit with a free-space-only report", async () => {
  const key = { agent: "codex", model: "free-only" };
  const { state } = await editingState(key, 64_000, {
    totalWindow: null,
    freeSpace: 20_000,
  });
  const html = renderNodes(
    contextEditWindowDifference(state, values(72_000)).body,
  );
  assert.match(html, /Pending edit \(72000 tokens\) is a full context window/);
  assert.match(
    html,
    /free space \(20000 tokens\) is not a total window and is not compared/i,
  );
  assert.doesNotMatch(html, /52000 tokens (?:smaller|larger)/);
});

test("shows validation errors without treating invalid input as a pending edit", async () => {
  const key = { agent: "codex", model: "invalid" };
  const { state } = await editingState(key, 64_000, {
    totalWindow: 96_000,
    freeSpace: null,
  });
  const html = renderNodes(
    contextEditWindowDifference(state, values("1,000")).body,
  );
  assert.match(html, /Enter a whole number using digits only/);
  assert.match(html, /existing saved estimate \(64000 tokens\) remains/);
  assert.doesNotMatch(html, /Pending edit \(1000 tokens\)/);
});

test("uses the newly selected model's saved answer and report", async () => {
  const key = { agent: "codex", model: "model-b" };
  const { state } = await editingState(key, 120_000, {
    totalWindow: 200_000,
    freeSpace: null,
  });
  const html = renderNodes(
    contextEditWindowDifference(state, values(180_000)).body,
  );
  assert.match(html, /Preview for codex and model-b/);
  assert.match(html, /saved answer \(120000 tokens\)/i);
  assert.match(html, /20000 tokens smaller than the reported total window/);
  assert.match(html, /for codex \/ model-b/);
});
