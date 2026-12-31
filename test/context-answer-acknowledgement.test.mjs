import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";

function memoryFile(initial) {
  let content = initial;
  let failure = null;
  return {
    get content() {
      return content;
    },
    set failure(value) {
      failure = value;
    },
    async read() {
      return content;
    },
    async replace(next) {
      if (failure === "before")
        throw new Error("simulated failure before replace");
      content = next;
      if (failure === "after")
        throw new Error("simulated failure after replace");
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

test("fresh flows trust durable answers after interrupted acknowledgements", async () => {
  const file = memoryFile(undefined);
  const keyA = { agent: "codex", model: "model-a" };
  const keyB = { agent: "codex", model: "model-b" };
  const report = { totalWindow: null, freeSpace: null };

  const initial = await createContextPromptFlow(openContextSizes(file)).open({
    key: keyA,
    report,
    personPresent: true,
  });
  assert.equal(initial.shouldPrompt, true);
  file.failure = "after";
  const interrupted = await createContextPromptFlow(openContextSizes(file));
  await interrupted.open({ key: keyA, report, personPresent: true });
  const rejectedAfterCommit = await interrupted.handle(
    answerValues(keyA, 48_000),
  );
  assert.match(rejectedAfterCommit.problem ?? "", /could not save/i);
  assert.deepEqual(rejectedAfterCommit.saved, { state: "unasked" });

  file.failure = null;
  const reopenedA = await createContextPromptFlow(openContextSizes(file)).open({
    key: keyA,
    report,
    personPresent: true,
  });
  assert.deepEqual(reopenedA.saved, { state: "set", tokens: 48_000 });
  assert.equal(reopenedA.shouldPrompt, false);
  assert.equal(reopenedA.view, null);
  assert.equal(reopenedA.freeSpaceLabel, "Free space: 48000 tokens (estimate)");

  const firstB = await createContextPromptFlow(openContextSizes(file)).open({
    key: keyB,
    report,
    personPresent: true,
  });
  assert.deepEqual(firstB.saved, { state: "unasked" });
  assert.equal(firstB.shouldPrompt, true);
  file.failure = "before";
  const failedBeforeCommit = await createContextPromptFlow(
    openContextSizes(file),
  );
  await failedBeforeCommit.open({ key: keyB, report, personPresent: true });
  const rejectedBeforeCommit = await failedBeforeCommit.handle(
    answerValues(keyB, 64_000),
  );
  assert.match(rejectedBeforeCommit.problem ?? "", /could not save/i);
  assert.deepEqual(rejectedBeforeCommit.saved, { state: "unasked" });

  file.failure = null;
  const reopenedBFlow = createContextPromptFlow(openContextSizes(file));
  const reopenedB = await reopenedBFlow.open({
    key: keyB,
    report,
    personPresent: true,
  });
  assert.deepEqual(reopenedB.saved, { state: "unasked" });
  assert.equal(reopenedB.shouldPrompt, true);
  assert.equal(reopenedB.freeSpaceLabel, "Free space not known");

  const edit = await reopenedBFlow.edit();
  assert.ok(edit.view !== null);
  const corrected = await reopenedBFlow.handle(answerValues(keyB, 64_000));
  assert.deepEqual(corrected.saved, { state: "set", tokens: 64_000 });
  assert.equal(corrected.shouldPrompt, false);
  assert.equal(corrected.freeSpaceLabel, "Free space: 64000 tokens (estimate)");

  const finalA = await createContextPromptFlow(openContextSizes(file)).open({
    key: keyA,
    report,
    personPresent: true,
  });
  const finalB = await createContextPromptFlow(openContextSizes(file)).open({
    key: keyB,
    report,
    personPresent: true,
  });
  assert.deepEqual(finalA.saved, { state: "set", tokens: 48_000 });
  assert.deepEqual(finalB.saved, { state: "set", tokens: 64_000 });
  assert.equal(finalA.shouldPrompt, false);
  assert.equal(finalB.shouldPrompt, false);
});
