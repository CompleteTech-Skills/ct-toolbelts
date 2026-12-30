import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";
import { createContextAnswerLostReport } from "../packages/picker/src/context-answer-lost-report.ts";

function memoryFile() {
  let content;
  return {
    async read() {
      return content;
    },
    async replace(next) {
      content = next;
    },
  };
}

const key = { agent: "codex", model: "shared-model" };

async function save(flow, contextKey, tokens) {
  return flow.handle({
    action: ["save-context-size"],
    agent: [contextKey.agent],
    model: [contextKey.model],
    tokens: [String(tokens)],
  });
}

async function skip(flow, contextKey) {
  return flow.handle({
    action: ["skip-context-size"],
    agent: [contextKey.agent],
    model: [contextKey.model],
  });
}

test("reports a reported to saved estimate transition and clears when reporting returns", async () => {
  const flow = createContextPromptFlow(openContextSizes(memoryFile()));
  const reporter = createContextAnswerLostReport(flow);
  await flow.open({
    key,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
  });
  await save(flow, key, 64_000);

  const reported = await flow.open({
    key,
    report: { totalWindow: 96_000, freeSpace: null },
    personPresent: true,
  });
  assert.equal(reporter.update(reported), null);

  const fallback = await flow.open({
    key,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
  });
  const transition = reporter.update(fallback);
  assert.equal(
    transition.message,
    "The model stopped reporting context size. Using your saved estimate of 64000 tokens.",
  );
  assert.deepEqual(fallback.chosen, { tokens: 64_000, estimate: true });
  assert.equal(fallback.freeSpaceLabel, "Free space: 64000 tokens (estimate)");
  assert.equal(typeof transition.edit, "function");
  const edit = await transition.edit();
  assert.ok(edit.view);
  assert.equal(edit.saved.tokens, 64_000);
  assert.equal(reporter.update(fallback).message, transition.message);

  const changed = await save(flow, key, 128_000);
  const refreshed = reporter.update(changed);
  assert.equal(changed.chosen.tokens, 128_000);
  assert.equal(
    refreshed.message,
    "The model stopped reporting context size. Using your saved estimate of 128000 tokens.",
  );

  const restored = await flow.open({
    key,
    report: { totalWindow: 128_000, freeSpace: null },
    personPresent: true,
  });
  assert.equal(reporter.update(restored), null);
});

test("a skipped answer reports unknown capacity, not a known size", async () => {
  const flow = createContextPromptFlow(openContextSizes(memoryFile()));
  const reporter = createContextAnswerLostReport(flow);
  const keyState = { agent: "codex", model: "skipped-model" };
  await flow.open({
    key: keyState,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
  });
  await skip(flow, keyState);
  const first = await flow.open({
    key: keyState,
    report: { totalWindow: 80_000, freeSpace: null },
    personPresent: true,
  });
  assert.equal(reporter.update(first), null);
  const skipped = await flow.open({
    key: keyState,
    report: { totalWindow: 80_000, freeSpace: null },
    personPresent: true,
  });
  reporter.update(skipped);
  const lost = await flow.open({
    key: keyState,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
  });
  const transition = reporter.update(lost);
  assert.equal(
    transition.message,
    "The model stopped reporting context size. You chose not to save a size, so capacity is unknown.",
  );
  assert.equal(lost.chosen, null);
  assert.equal(lost.freeSpaceLabel, "Free space not known");

  await transitionEditSaveAndRefresh(flow, reporter, lost, keyState, 90_000);
});

async function transitionEditSaveAndRefresh(
  flow,
  reporter,
  lost,
  contextKey,
  tokens,
) {
  const edit = await reporter.update(lost).edit();
  assert.ok(edit.view);
  const changed = await save(flow, contextKey, tokens);
  const refreshed = reporter.update(changed);
  assert.equal(changed.chosen.tokens, tokens);
  assert.equal(
    changed.freeSpaceLabel,
    `Free space: ${tokens} tokens (estimate)`,
  );
  assert.equal(
    refreshed.message,
    `The model stopped reporting context size. Using your saved estimate of ${tokens} tokens.`,
  );
}

test("keeps a total report when free-space is missing and isolates agents with the same model name", async () => {
  const flow = createContextPromptFlow(openContextSizes(memoryFile()));
  const reporter = createContextAnswerLostReport(flow);
  const agentA = { agent: "codex", model: "same-name" };
  const agentB = { agent: "claude", model: "same-name" };
  await flow.open({
    key: agentA,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
  });
  await save(flow, agentA, 48_000);

  const reported = await flow.open({
    key: agentA,
    report: { totalWindow: 96_000, freeSpace: null },
    personPresent: true,
  });
  reporter.update(reported);
  const noFreeSpaceObservation = await flow.open({
    key: agentA,
    report: { totalWindow: 96_000, freeSpace: null },
    personPresent: true,
  });
  assert.equal(reporter.update(noFreeSpaceObservation), null);

  const switchedAgent = await flow.open({
    key: agentB,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
  });
  assert.equal(reporter.update(switchedAgent), null);
  const backToA = await flow.open({
    key: agentA,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
  });
  assert.equal(reporter.update(backToA), null);
});
