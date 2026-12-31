import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function memoryFile() {
  let content;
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

const missing = { totalWindow: null, freeSpace: null };
const request = (agent, model, report = missing, personPresent = true) => ({
  key: { agent, model },
  report,
  personPresent,
});

function saveValues(agent, model, tokens) {
  return {
    action: ["save-context-size"],
    agent: [agent],
    model: [model],
    tokens: [String(tokens)],
  };
}

function skipValues(agent, model) {
  return {
    action: ["skip-context-size"],
    agent: [agent],
    model: [model],
  };
}

test("defers context questions across unattended loads by agent and model", async () => {
  const file = memoryFile();
  const store = openContextSizes(file);
  const alpha = { agent: "codex", model: "model-alpha" };
  const beta = { agent: "codex", model: "model-beta" };
  const sameModelOtherAgent = { agent: "claude-code", model: "model-alpha" };

  // Multiple unattended opens and loads share the same backing store. They
  // leave all three pairs unasked and produce no settings writes.
  let context;
  for (let load = 0; load < 4; load += 1) {
    for (const key of [alpha, beta, sameModelOtherAgent]) {
      const flow = createContextPromptFlow(store);
      const state = await flow.open({
        key,
        report: missing,
        personPresent: false,
        ...(context === undefined
          ? {}
          : {
              phase: "mid-session",
              previousContext: context,
              change: {
                type: "load",
                items: [
                  {
                    id: `load-${load}-${key.agent}-${key.model}`,
                    kind: "skill",
                    tokens: 1_000,
                  },
                ],
              },
            }),
      });
      assert.equal(state.shouldPrompt, false);
      assert.equal(state.view, null);
      assert.equal(state.saved.state, "unasked");
      assert.equal(state.freeSpaceLabel, "Free space not known");
      context = state.context;
    }
  }
  assert.equal(file.writes.length, 0);
  assert.equal(file.content, undefined);

  // On return, a reported window for alpha suppresses that pair's question;
  // beta has no report and is the only pair that prompts.
  const alphaFlow = createContextPromptFlow(store);
  const reported = await alphaFlow.open(
    request("codex", "model-alpha", {
      totalWindow: 200_000,
      freeSpace: null,
    }),
  );
  assert.equal(reported.shouldPrompt, false);
  assert.equal(reported.view, null);
  assert.deepEqual(reported.chosen, { tokens: 200_000, estimate: false });
  assert.equal(reported.freeSpaceLabel, "Free space: 200000 tokens");

  const betaFlow = createContextPromptFlow(store);
  const betaPrompt = await betaFlow.open(request("codex", "model-beta"));
  assert.equal(betaPrompt.shouldPrompt, true);
  assert.ok(betaPrompt.view !== null);
  assert.match(
    renderNodes(betaPrompt.view.body),
    /name="model" value="model-beta"/,
  );
  const betaSkipped = await betaFlow.handle(skipValues("codex", "model-beta"));
  assert.deepEqual(betaSkipped.saved, { state: "skipped" });
  assert.equal(betaSkipped.shouldPrompt, false);

  const betaAgain = await createContextPromptFlow(store).open(
    request("codex", "model-beta"),
  );
  assert.equal(betaAgain.shouldPrompt, false);
  assert.equal(betaAgain.view, null);
  assert.deepEqual(betaAgain.saved, { state: "skipped" });

  // Another agent using alpha remains a distinct pair and can answer its own
  // prompt. Reopening it does not ask again.
  const otherAgentFlow = createContextPromptFlow(store);
  const otherAgentPrompt = await otherAgentFlow.open(
    request("claude-code", "model-alpha"),
  );
  assert.equal(otherAgentPrompt.shouldPrompt, true);
  const otherAgentSaved = await otherAgentFlow.handle(
    saveValues("claude-code", "model-alpha", 64_000),
  );
  assert.deepEqual(otherAgentSaved.saved, { state: "set", tokens: 64_000 });
  const otherAgentAgain = await createContextPromptFlow(store).open(
    request("claude-code", "model-alpha"),
  );
  assert.equal(otherAgentAgain.shouldPrompt, false);
  assert.equal(
    otherAgentAgain.freeSpaceLabel,
    "Free space: 64000 tokens (estimate)",
  );

  // The first pair becomes promptable once its report disappears. Answering
  // suppresses later prompts, while explicit editing remains available.
  const alphaMissing = await alphaFlow.open(request("codex", "model-alpha"));
  assert.equal(alphaMissing.shouldPrompt, true);
  const alphaSaved = await alphaFlow.handle(
    saveValues("codex", "model-alpha", 128_000),
  );
  assert.deepEqual(alphaSaved.saved, { state: "set", tokens: 128_000 });
  assert.equal(
    alphaSaved.freeSpaceLabel,
    "Free space: 128000 tokens (estimate)",
  );

  const alphaAgain = await createContextPromptFlow(store).open(
    request("codex", "model-alpha"),
  );
  assert.equal(alphaAgain.shouldPrompt, false);
  assert.equal(alphaAgain.view, null);
  assert.equal(
    alphaAgain.freeSpaceLabel,
    "Free space: 128000 tokens (estimate)",
  );

  const editing = await alphaFlow.edit();
  assert.ok(editing.view !== null);
  assert.match(renderNodes(editing.view.body), /value="128000"/);
  const edited = await alphaFlow.handle(
    saveValues("codex", "model-alpha", 256_000),
  );
  assert.deepEqual(edited.saved, { state: "set", tokens: 256_000 });
  assert.equal(edited.freeSpaceLabel, "Free space: 256000 tokens (estimate)");

  // When reported sizes disappear after reopening, saved values are estimates
  // and a skipped pair still has no known free-space value.
  const reopenedAlpha = await createContextPromptFlow(store).open(
    request("codex", "model-alpha"),
  );
  assert.equal(reopenedAlpha.estimate, true);
  assert.equal(
    reopenedAlpha.freeSpaceLabel,
    "Free space: 256000 tokens (estimate)",
  );
  const reopenedBeta = await createContextPromptFlow(store).open(
    request("codex", "model-beta"),
  );
  assert.equal(reopenedBeta.estimate, true);
  assert.equal(reopenedBeta.freeSpaceLabel, "Free space not known");
});
