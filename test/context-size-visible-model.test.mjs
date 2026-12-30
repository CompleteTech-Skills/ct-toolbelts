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
    async replace(text) {
      writes.push(text);
      content = text;
    },
  };
}

function assertIdentity(html, agent, model) {
  assert.ok(html.includes(`Agent: ${agent}. Model: ${model}.`));
  assert.ok(html.includes(`name="agent" value="${agent}"`));
  assert.ok(html.includes(`name="model" value="${model}"`));
}

function submittedIdentity(html, action) {
  const forms = html.match(/<form[^>]*>[\s\S]*?<\/form>/g) ?? [];
  const form = forms.find((candidate) =>
    candidate.includes(`name="action" value="${action}"`),
  );
  assert.ok(form, `missing ${action} form`);
  return {
    agent: form.match(/name="agent" value="([^"]*)"/)?.[1],
    model: form.match(/name="model" value="([^"]*)"/)?.[1],
  };
}

test("shows the submitted agent and model through skip, edit, errors, and switches", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);
  const flow = createContextPromptFlow(store);
  const report = { totalWindow: null, freeSpace: null };

  const skippedAnswer = await flow.open({
    key: { agent: "agent-one", model: "shared-model" },
    report,
    personPresent: true,
  });
  assert.ok(skippedAnswer.view);
  const firstHtml = renderNodes(skippedAnswer.view.body);
  assertIdentity(firstHtml, "agent-one", "shared-model");
  assert.deepEqual(submittedIdentity(firstHtml, "skip-context-size"), {
    agent: "agent-one",
    model: "shared-model",
  });
  assert.match(firstHtml, /from 1,000 to 100,000,000 tokens/);
  assert.match(firstHtml, /used as an estimate of the context window/);
  const skipped = await flow.handle({
    action: ["skip-context-size"],
    agent: ["agent-one"],
    model: ["shared-model"],
  });
  assert.deepEqual(skipped.saved, { state: "skipped" });

  const reopened = await flow.open({
    key: { agent: "agent-one", model: "shared-model" },
    report,
    personPresent: true,
  });
  assert.equal(reopened.view, null);
  const editingSkipped = await flow.edit();
  assert.ok(editingSkipped.view);
  const editHtml = renderNodes(editingSkipped.view.body);
  assert.match(editHtml, /chose not to set a context size/);
  assertIdentity(editHtml, "agent-one", "shared-model");

  const bad = await flow.handle({
    action: ["save-context-size"],
    agent: ["agent-one"],
    model: ["shared-model"],
    tokens: ["999"],
  });
  assert.deepEqual(bad.saved, { state: "skipped" });
  assert.equal(file.writes.length, 1);
  assert.ok(bad.view);
  const badHtml = renderNodes(bad.view.body);
  assert.match(badHtml, /id="context-size-error"/);
  assert.match(
    badHtml,
    /aria-describedby="context-size-identity context-size-help context-size-error"/,
  );
  assert.match(badHtml, /aria-invalid="true"/);
  assertIdentity(badHtml, "agent-one", "shared-model");

  const saved = await flow.handle({
    action: ["save-context-size"],
    agent: ["agent-one"],
    model: ["shared-model"],
    tokens: ["32000"],
  });
  assert.deepEqual(saved.saved, { state: "set", tokens: 32_000 });
  const editingSaved = await flow.edit();
  assert.ok(editingSaved.view);
  assert.match(renderNodes(editingSaved.view.body), /value="32000"/);

  const otherAgent = await flow.open({
    key: { agent: "agent-two", model: "shared-model" },
    report,
    personPresent: true,
  });
  assert.ok(otherAgent.view);
  const otherAgentHtml = renderNodes(otherAgent.view.body);
  assertIdentity(otherAgentHtml, "agent-two", "shared-model");
  assert.deepEqual(submittedIdentity(otherAgentHtml, "save-context-size"), {
    agent: "agent-two",
    model: "shared-model",
  });

  const otherModel = await flow.open({
    key: { agent: "agent-one", model: "different-model" },
    report,
    personPresent: true,
  });
  assert.ok(otherModel.view);
  const otherModelHtml = renderNodes(otherModel.view.body);
  assertIdentity(otherModelHtml, "agent-one", "different-model");
  assert.deepEqual(submittedIdentity(otherModelHtml, "save-context-size"), {
    agent: "agent-one",
    model: "different-model",
  });
});
