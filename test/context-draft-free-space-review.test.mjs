import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { contextDraftFreeSpaceReview } from "../packages/picker/src/context-draft-free-space-review.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function memoryFile(initial) {
  let content = initial;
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

function seeded(key, tokens) {
  return JSON.stringify({ [JSON.stringify([key.agent, key.model])]: tokens });
}

test("a free-only report becoming full shows both values and compares same-model free space", async () => {
  const key = { agent: "codex", model: "model-a" };
  const file = memoryFile(seeded(key, 64_000));
  const flow = createContextPromptFlow(openContextSizes(file));
  const state = await flow.edit({
    key,
    report: { totalWindow: 128_000, freeSpace: 80_000 },
    personPresent: true,
  });
  const view = contextDraftFreeSpaceReview({
    state,
    draft: "96000",
    previousReport: { totalWindow: null, freeSpace: 80_000 },
    reportKey: key,
  });
  const html = renderNodes(view.body);

  assert.match(html, /data-report-transition="arrived"/);
  assert.match(html, /Reported total window<\/dt><dd>128000 tokens<\/dd>/);
  assert.match(html, /Reported free space<\/dt><dd>Free space: 80000 tokens/);
  assert.match(html, /Draft full context window: 96000 tokens/);
  assert.match(html, /Current free space: 80000 tokens/);
  assert.equal(state.shouldPrompt, false);
  assert.equal(file.writes, 0);
});

test("equal total-window and free-space values are labelled as different measures at session start", async () => {
  const key = { agent: "codex", model: "model-equal" };
  const file = memoryFile(undefined);
  const flow = createContextPromptFlow(openContextSizes(file));
  const state = await flow.edit({
    key,
    report: { totalWindow: 128_000, freeSpace: 128_000 },
    personPresent: true,
  });
  const html = renderNodes(
    contextDraftFreeSpaceReview({
      state,
      draft: "128000",
      reportKey: key,
    }).body,
  );

  assert.match(html, /Reported total window<\/dt><dd>128000 tokens<\/dd>/);
  assert.match(html, /Reported free space<\/dt><dd>Free space: 128000 tokens/);
  assert.match(
    html,
    /numbers happen to be equal, but they describe different things/,
  );
  assert.equal(state.shouldPrompt, false);
  assert.equal(file.writes, 0);
});

test("keeps an incomplete draft visible without treating it as a measurement", async () => {
  const key = { agent: "claude", model: "model-incomplete" };
  const file = memoryFile(undefined);
  const state = await createContextPromptFlow(openContextSizes(file)).edit({
    key,
    report: { totalWindow: 200_000, freeSpace: 100_000 },
    personPresent: true,
  });
  const html = renderNodes(
    contextDraftFreeSpaceReview({
      state,
      draft: "150,",
      reportKey: key,
    }).body,
  );

  assert.match(html, /<code>150,<\/code>/);
  assert.match(html, /preserved as text and is not treated as a measurement/i);
  assert.doesNotMatch(html, /Draft full context window: 150000 tokens/);
  assert.equal(file.writes, 0);
});

test("does not apply a previous model's free-space reading after switching models", async () => {
  const key = { agent: "codex", model: "model-current" };
  const previousKey = { agent: "codex", model: "model-previous" };
  const file = memoryFile(undefined);
  const state = await createContextPromptFlow(openContextSizes(file)).edit({
    key,
    report: { totalWindow: 128_000, freeSpace: 32_000 },
    personPresent: true,
  });
  const html = renderNodes(
    contextDraftFreeSpaceReview({
      state,
      draft: "96000",
      reportKey: previousKey,
    }).body,
  );

  assert.match(html, /Reported total window<\/dt><dd>128000 tokens<\/dd>/);
  assert.doesNotMatch(html, /Compare context sizes|Current free space: 32000/);
  assert.equal(state.key.model, "model-current");
  assert.equal(file.writes, 0);
});
