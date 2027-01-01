import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";

function memoryFile() {
  let content;
  let writes = 0;
  let lock = Promise.resolve();

  return {
    get writes() {
      return writes;
    },
    openHandle() {
      return {
        async read() {
          return content;
        },
        async replace(next) {
          content = next;
          writes += 1;
        },
        async withLock(operation) {
          let release;
          const previous = lock;
          lock = new Promise((resolve) => {
            release = resolve;
          });
          await previous;
          try {
            return await operation();
          } finally {
            release();
          }
        },
      };
    },
  };
}

const unreported = { totalWindow: null, freeSpace: null };
const temporaryWindow = { totalWindow: 120_000, freeSpace: null };

function answer(key, tokens) {
  return {
    action: ["save-context-size"],
    agent: [key.agent],
    model: [key.model],
    tokens: [String(tokens)],
  };
}

function skip(key) {
  return {
    action: ["skip-context-size"],
    agent: [key.agent],
    model: [key.model],
  };
}

test("independent sessions retain interleaved context answers across reopen and edit", async () => {
  const file = memoryFile();
  const firstKey = { agent: "agent-a", model: "model-alpha" };
  const secondKey = { agent: "agent-a", model: "model-beta" };
  const sameModelOtherAgent = { agent: "agent-b", model: "model-alpha" };

  // Both handles are open before either session writes to the shared file.
  const firstFlow = createContextPromptFlow(
    openContextSizes(file.openHandle()),
  );
  const secondFlow = createContextPromptFlow(
    openContextSizes(file.openHandle()),
  );
  const firstPrompt = await firstFlow.open({
    key: firstKey,
    report: unreported,
    personPresent: true,
  });
  const secondPrompt = await secondFlow.open({
    key: secondKey,
    report: unreported,
    personPresent: true,
  });
  assert.equal(firstPrompt.shouldPrompt, true);
  assert.equal(firstPrompt.chosen, null);
  assert.equal(firstPrompt.freeSpaceLabel, "Free space not known");
  assert.equal(secondPrompt.shouldPrompt, true);
  assert.equal(secondPrompt.chosen, null);
  assert.equal(secondPrompt.freeSpaceLabel, "Free space not known");

  const firstSaved = await firstFlow.handle(answer(firstKey, 64_000));
  assert.equal(firstSaved.shouldPrompt, false);
  assert.deepEqual(firstSaved.saved, { state: "set", tokens: 64_000 });
  assert.deepEqual(firstSaved.chosen, { tokens: 64_000, estimate: true });
  assert.equal(
    firstSaved.freeSpaceLabel,
    "Free space: 64000 tokens (estimate)",
  );

  const secondSkipped = await secondFlow.handle(skip(secondKey));
  assert.equal(secondSkipped.shouldPrompt, false);
  assert.deepEqual(secondSkipped.saved, { state: "skipped" });
  assert.equal(secondSkipped.chosen, null);
  assert.equal(secondSkipped.freeSpaceLabel, "Free space not known");
  assert.equal(file.writes, 2);

  // Reopen both stores after the serialized writes and verify neither answer was lost.
  const reopenedFirst = createContextPromptFlow(
    openContextSizes(file.openHandle()),
  );
  const reopenedSecond = createContextPromptFlow(
    openContextSizes(file.openHandle()),
  );
  const firstReopened = await reopenedFirst.open({
    key: firstKey,
    report: unreported,
    personPresent: true,
  });
  const secondReopened = await reopenedSecond.open({
    key: secondKey,
    report: unreported,
    personPresent: true,
  });
  assert.equal(firstReopened.shouldPrompt, false);
  assert.deepEqual(firstReopened.chosen, { tokens: 64_000, estimate: true });
  assert.equal(
    firstReopened.freeSpaceLabel,
    "Free space: 64000 tokens (estimate)",
  );
  assert.equal(secondReopened.shouldPrompt, false);
  assert.deepEqual(secondReopened.saved, { state: "skipped" });
  assert.equal(secondReopened.chosen, null);
  assert.equal(secondReopened.freeSpaceLabel, "Free space not known");

  const otherAgentPrompt = await reopenedFirst.open({
    key: sameModelOtherAgent,
    report: unreported,
    personPresent: true,
  });
  assert.equal(otherAgentPrompt.shouldPrompt, true);
  assert.deepEqual(otherAgentPrompt.saved, { state: "unasked" });
  assert.equal(otherAgentPrompt.chosen, null);
  assert.equal(otherAgentPrompt.freeSpaceLabel, "Free space not known");

  // Change only the first session's saved size while the second reports a window.
  const firstEdit = await reopenedFirst.edit({
    key: firstKey,
    report: unreported,
    personPresent: true,
  });
  assert.equal(firstEdit.shouldPrompt, false);
  assert.ok(firstEdit.view !== null);
  assert.deepEqual(firstEdit.chosen, { tokens: 64_000, estimate: true });
  assert.equal(firstEdit.freeSpaceLabel, "Free space: 64000 tokens (estimate)");

  const secondWithWindow = await reopenedSecond.open({
    key: secondKey,
    report: temporaryWindow,
    personPresent: true,
  });
  assert.equal(secondWithWindow.shouldPrompt, false);
  assert.deepEqual(secondWithWindow.saved, { state: "skipped" });
  assert.deepEqual(secondWithWindow.chosen, {
    tokens: 120_000,
    estimate: false,
  });
  assert.equal(secondWithWindow.freeSpaceLabel, "Free space: 120000 tokens");

  const firstEdited = await reopenedFirst.handle(answer(firstKey, 72_000));
  assert.equal(firstEdited.shouldPrompt, false);
  assert.deepEqual(firstEdited.saved, { state: "set", tokens: 72_000 });
  assert.deepEqual(firstEdited.chosen, { tokens: 72_000, estimate: true });
  assert.equal(
    firstEdited.freeSpaceLabel,
    "Free space: 72000 tokens (estimate)",
  );
  assert.equal(file.writes, 3);

  const verifyFlow = createContextPromptFlow(
    openContextSizes(file.openHandle()),
  );
  const firstAfterEdit = await verifyFlow.open({
    key: firstKey,
    report: unreported,
    personPresent: true,
  });
  const secondAfterWindow = await verifyFlow.open({
    key: secondKey,
    report: temporaryWindow,
    personPresent: true,
  });
  const otherAgentAfterEdit = await verifyFlow.open({
    key: sameModelOtherAgent,
    report: unreported,
    personPresent: true,
  });
  assert.equal(firstAfterEdit.shouldPrompt, false);
  assert.deepEqual(firstAfterEdit.chosen, { tokens: 72_000, estimate: true });
  assert.equal(
    firstAfterEdit.freeSpaceLabel,
    "Free space: 72000 tokens (estimate)",
  );
  assert.equal(secondAfterWindow.shouldPrompt, false);
  assert.deepEqual(secondAfterWindow.saved, { state: "skipped" });
  assert.deepEqual(secondAfterWindow.chosen, {
    tokens: 120_000,
    estimate: false,
  });
  assert.equal(secondAfterWindow.freeSpaceLabel, "Free space: 120000 tokens");
  assert.equal(otherAgentAfterEdit.shouldPrompt, true);
  assert.deepEqual(otherAgentAfterEdit.saved, { state: "unasked" });
  assert.equal(otherAgentAfterEdit.freeSpaceLabel, "Free space not known");
});
