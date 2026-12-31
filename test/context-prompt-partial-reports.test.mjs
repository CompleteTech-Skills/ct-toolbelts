import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function memoryFile(initial) {
  let content = initial;
  const writes = [];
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
      writes.push(next);
    },
  };
}

function answerValues(key, tokens) {
  return {
    action: ["save-context-size"],
    agent: [key.agent],
    model: [key.model],
    tokens: [String(tokens)],
  };
}

test("partial capacity reports preserve estimates, zero, and editable answers across reopen", async () => {
  const key = { agent: "codex", model: "model-a" };
  const otherModel = { agent: "codex", model: "model-b" };
  const file = memoryFile(undefined);
  let flow = createContextPromptFlow(openContextSizes(file));

  // Neither value is reported at the start, so ask once and record an estimate.
  const unanswered = await flow.open({
    key,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
  });
  assert.equal(unanswered.shouldPrompt, true);
  assert.equal(unanswered.freeSpaceLabel, "Free space not known");
  const answered = await flow.handle(answerValues(key, 64_000));
  assert.deepEqual(answered.saved, { state: "set", tokens: 64_000 });
  assert.equal(answered.freeSpaceLabel, "Free space: 64000 tokens (estimate)");

  // Reopen the in-memory store and start with only a reported total window.
  flow = createContextPromptFlow(openContextSizes(file));
  const totalOnly = await flow.open({
    key,
    report: { totalWindow: 128_000, freeSpace: null },
    personPresent: true,
  });
  assert.equal(totalOnly.shouldPrompt, false);
  assert.equal(
    totalOnly.freeSpaceLabel,
    "Free space: 128000 tokens (estimate)",
  );
  assert.equal(totalOnly.estimate, true);

  const resident = { id: "skill:resident", kind: "skill", tokens: 12_000 };
  const midTotalOnly = await flow.open({
    key,
    report: { totalWindow: 128_000, freeSpace: null },
    personPresent: true,
    phase: "mid-session",
    previousContext: totalOnly.context,
    change: { type: "load", items: [resident] },
  });
  assert.equal(midTotalOnly.context.available.basis, "total-window");
  assert.equal(midTotalOnly.context.available.tokens, 128_000);
  assert.equal(
    midTotalOnly.freeSpaceLabel,
    "Free space: 116000 tokens (estimate)",
  );
  assert.equal(midTotalOnly.estimate, true);

  const bothWithZero = await flow.open({
    key,
    report: { totalWindow: 128_000, freeSpace: 0 },
    personPresent: true,
    phase: "mid-session",
    previousContext: midTotalOnly.context,
    change: { type: "load", items: [resident] },
  });
  assert.equal(bothWithZero.context.available.basis, "free-space");
  assert.equal(bothWithZero.context.available.tokens, 12_000);
  assert.equal(bothWithZero.freeSpaceLabel, "Free space: 0 tokens");
  assert.equal(bothWithZero.estimate, false);

  // Free-only data remains exact while retaining the resident item.
  const freeOnly = await flow.open({
    key,
    report: { totalWindow: null, freeSpace: 30_000 },
    personPresent: true,
    phase: "mid-session",
    previousContext: bothWithZero.context,
    change: { type: "load", items: [resident] },
  });
  assert.equal(freeOnly.context.available.basis, "free-space");
  assert.equal(freeOnly.context.available.tokens, 42_000);
  assert.equal(freeOnly.freeSpaceLabel, "Free space: 30000 tokens");
  assert.equal(freeOnly.estimate, false);

  // With neither measurement, the saved answer is still available as an estimate.
  const neither = await flow.open({
    key,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
    phase: "mid-session",
    previousContext: freeOnly.context,
    change: { type: "load", items: [resident] },
  });
  assert.equal(neither.context.available.basis, "user-setting");
  assert.equal(neither.context.available.tokens, 64_000);
  assert.equal(neither.freeSpaceLabel, "Free space: 52000 tokens (estimate)");
  assert.equal(neither.estimate, true);

  // Reopen at the other model on the same agent; it has no remembered answer.
  flow = createContextPromptFlow(openContextSizes(file));
  const otherModelUnreported = await flow.open({
    key: otherModel,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
  });
  assert.equal(otherModelUnreported.shouldPrompt, true);
  assert.equal(otherModelUnreported.freeSpaceLabel, "Free space not known");
  assert.equal(otherModelUnreported.estimate, true);

  const otherModelAnswered = await flow.handle(
    answerValues(otherModel, 48_000),
  );
  assert.deepEqual(otherModelAnswered.saved, { state: "set", tokens: 48_000 });
  assert.equal(
    otherModelAnswered.freeSpaceLabel,
    "Free space: 48000 tokens (estimate)",
  );

  const otherModelFreeOnly = await flow.open({
    key: otherModel,
    report: { totalWindow: null, freeSpace: 18_000 },
    personPresent: true,
    phase: "mid-session",
    previousContext: otherModelUnreported.context,
    change: { type: "load", items: [resident] },
  });
  assert.equal(otherModelFreeOnly.shouldPrompt, false);
  assert.equal(otherModelFreeOnly.freeSpaceLabel, "Free space: 18000 tokens");
  assert.equal(otherModelFreeOnly.estimate, false);

  const otherModelTotalOnly = await flow.open({
    key: otherModel,
    report: { totalWindow: 96_000, freeSpace: null },
    personPresent: true,
  });
  assert.equal(
    otherModelTotalOnly.freeSpaceLabel,
    "Free space: 96000 tokens (estimate)",
  );
  const otherModelBoth = await flow.open({
    key: otherModel,
    report: { totalWindow: 96_000, freeSpace: 0 },
    personPresent: true,
    phase: "mid-session",
    previousContext: otherModelTotalOnly.context,
    change: { type: "load", items: [resident] },
  });
  assert.equal(otherModelBoth.freeSpaceLabel, "Free space: 0 tokens");
  const otherModelNeither = await flow.open({
    key: otherModel,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
    phase: "mid-session",
    previousContext: otherModelBoth.context,
    change: { type: "load", items: [resident] },
  });
  assert.equal(
    otherModelNeither.freeSpaceLabel,
    "Free space: 36000 tokens (estimate)",
  );
  assert.equal(otherModelNeither.estimate, true);

  // Reports returning do not erase the saved answer or close its explicit edit path.
  const resumed = await flow.open({
    key,
    report: { totalWindow: 128_000, freeSpace: null },
    personPresent: true,
  });
  assert.deepEqual(resumed.saved, { state: "set", tokens: 64_000 });
  assert.equal(resumed.freeSpaceLabel, "Free space: 128000 tokens (estimate)");
  assert.equal(resumed.estimate, true);
  const editing = await flow.edit();
  assert.ok(editing.view !== null);
  assert.match(renderNodes(editing.view.body), /value="64000"/);
  const updated = await flow.handle(answerValues(key, 72_000));
  assert.deepEqual(updated.saved, { state: "set", tokens: 72_000 });
  assert.equal(updated.freeSpaceLabel, "Free space: 128000 tokens (estimate)");
  assert.equal(updated.estimate, true);

  // Reopen once more to prove both model answers persist independently.
  flow = createContextPromptFlow(openContextSizes(file));
  const finalA = await flow.open({
    key,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
  });
  const finalB = await flow.open({
    key: otherModel,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
  });
  assert.deepEqual(finalA.saved, { state: "set", tokens: 72_000 });
  assert.equal(finalA.freeSpaceLabel, "Free space: 72000 tokens (estimate)");
  assert.deepEqual(finalB.saved, { state: "set", tokens: 48_000 });
  assert.equal(finalB.freeSpaceLabel, "Free space: 48000 tokens (estimate)");
  assert.equal(file.writes.length, 3);
});
