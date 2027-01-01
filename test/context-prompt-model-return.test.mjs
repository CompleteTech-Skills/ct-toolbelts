import assert from "node:assert/strict";
import test from "node:test";
import { createContextPromptModelReturn } from "../packages/picker/src/context-prompt-model-return.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function memoryStore() {
  const values = new Map();
  const id = (key) => JSON.stringify([key.agent, key.model]);
  return {
    values,
    store: {
      async get(key) {
        const value = values.get(id(key));
        if (value === undefined) return { state: "unasked" };
        return value === "skipped"
          ? { state: "skipped" }
          : { state: "set", tokens: value };
      },
      async set(key, tokens) {
        values.set(id(key), tokens);
      },
      async skip(key) {
        values.set(id(key), "skipped");
      },
      async setIfUnasked(key, tokens) {
        if (values.has(id(key))) return false;
        values.set(id(key), tokens);
        return true;
      },
      async skipIfUnasked(key) {
        if (values.has(id(key))) return false;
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

test("returns to interrupted pair questions with drafts and rechecks current answers and reports", async () => {
  const { store, values } = memoryStore();
  const flow = createContextPromptModelReturn(store);
  const codex = request("codex", "shared-model");
  const claude = request("claude-code", "shared-model");

  const first = await flow.open(codex);
  assert.equal(first.shouldPrompt, true);
  assert.deepEqual(first.currentPair, codex.key);
  assert.equal(first.freeSpaceLabel, "Free space not known");
  flow.setDraft("48000");

  // Repeating the request updates its inputs without adding another waiting row.
  const repeated = await flow.open(request("codex", "shared-model"));
  assert.equal(repeated.draft, "48000");
  assert.equal(repeated.interrupted.length, 0);
  assert.match(renderNodes(repeated.view.body), /value="48000"/);

  const otherAgent = await flow.open(claude);
  assert.deepEqual(otherAgent.interrupted, [
    { key: codex.key, draft: "48000" },
  ]);
  assert.match(
    renderNodes(otherAgent.view.body),
    /Current: claude-code \/ shared-model/,
  );
  assert.match(
    renderNodes(otherAgent.view.body),
    /Return to codex \/ shared-model/,
  );
  flow.setDraft("64000");

  // Two local handles share the injected store. An answer entered while away
  // makes the old question unnecessary when it is selected again.
  const otherHandle = createContextPromptModelReturn(store);
  await otherHandle.open(codex);
  const answered = await otherHandle.handle({
    action: ["save-context-size"],
    agent: ["codex"],
    model: ["shared-model"],
    tokens: ["32000"],
  });
  assert.deepEqual(answered.saved, { state: "set", tokens: 32_000 });

  const returnedAnswered = await flow.returnTo(codex.key);
  assert.equal(returnedAnswered.shouldPrompt, false);
  assert.notEqual(returnedAnswered.view, null);
  assert.match(
    renderNodes(returnedAnswered.view.body),
    /Current: codex \/ shared-model/,
  );
  assert.match(
    renderNodes(returnedAnswered.view.body),
    /Return to claude-code \/ shared-model/,
  );
  assert.deepEqual(returnedAnswered.saved, { state: "set", tokens: 32_000 });
  assert.equal(
    returnedAnswered.freeSpaceLabel,
    "Free space: 32000 tokens (estimate)",
  );
  assert.deepEqual(returnedAnswered.interrupted, [
    { key: claude.key, draft: "64000" },
  ]);

  // Interrupt another open pair, then return with an updated report. The
  // report is re-evaluated and suppresses its now-unneeded question.
  const refreshed = await flow.open(request("pi", "another-model"));
  assert.equal(refreshed.shouldPrompt, true);
  const reportArrives = await flow.returnTo(
    { agent: "claude-code", model: "shared-model" },
    request("claude-code", "shared-model", {
      totalWindow: 200_000,
      freeSpace: 150_000,
    }),
  );
  assert.equal(reportArrives.shouldPrompt, false);
  assert.notEqual(reportArrives.view, null);
  assert.match(
    renderNodes(reportArrives.view.body),
    /Current: claude-code \/ shared-model/,
  );
  assert.match(
    renderNodes(reportArrives.view.body),
    /Return to pi \/ another-model/,
  );
  assert.equal(reportArrives.freeSpaceLabel, "Free space: 200000 tokens");
  assert.equal(reportArrives.interrupted.length, 1);
  assert.deepEqual(reportArrives.interrupted[0].key, refreshed.currentPair);

  // The remaining pair is still returnable, and draft values never cross keys.
  const returnedPi = await flow.returnTo(refreshed.currentPair);
  assert.equal(returnedPi.shouldPrompt, true);
  assert.equal(returnedPi.draft, "");
  assert.deepEqual(returnedPi.currentPair, refreshed.currentPair);
  assert.equal(values.size, 1);
});

for (const action of ["save-context-size", "skip-context-size"]) {
  test(`retrying a refused ${action} preserves the other picker's answer`, async () => {
    const { store, values } = memoryStore();
    const stale = createContextPromptModelReturn(store);
    const winner = createContextPromptModelReturn(store);
    const prompt = request("codex", "shared-model");
    const { key } = prompt;
    const pair = { agent: [key.agent], model: [key.model] };
    const saved = { state: "set", tokens: 48_000 };
    const saving = action === "save-context-size";
    const submission = {
      ...pair,
      action: [action],
      ...(saving ? { tokens: ["32000"] } : {}),
    };
    const refusal = saving
      ? "Already saved as 48000 tokens; 32000 tokens was not saved."
      : "Already saved as 48000 tokens; your skip was not applied.";

    await stale.open(prompt);
    await winner.open(prompt);
    const accepted = await winner.handle({
      ...pair,
      action: ["save-context-size"],
      tokens: ["48000"],
    });
    assert.equal(accepted.problem, null);
    assert.deepEqual(accepted.saved, saved);

    const refused = await stale.handle(submission);
    assert.equal(refused.problem, refusal);
    assert.equal(refused.view.announcement, refusal);
    assert.deepEqual(refused.saved, saved);
    assert.equal(refused.freeSpaceLabel, "Free space: 48000 tokens (estimate)");
    if (saving) assert.match(renderNodes(refused.view.body), /value="32000"/);
    assert.match(renderNodes(refused.view.body), /cancel-context-size/);
    assert.deepEqual(await store.get(key), saved);
    assert.equal(values.size, 1);

    const cancelled = await stale.handle({
      ...pair,
      action: ["cancel-context-size"],
      editId: [refused.view.editId],
    });
    assert.equal(cancelled.problem, null);
    assert.equal(cancelled.shouldPrompt, false);
    assert.equal(cancelled.view, null);
    assert.deepEqual(cancelled.saved, saved);

    const reopened = await stale.open(prompt);
    assert.equal(reopened.problem, null);
    assert.equal(reopened.view, null);
    assert.equal(reopened.draft, "");
    assert.deepEqual(reopened.saved, saved);
  });
}
