import assert from "node:assert/strict";
import test from "node:test";
import { createAntigravityAdapter } from "../packages/adapters/antigravity/src/adapter.ts";
import { readContext } from "../packages/adapters/src/adapter-contract.ts";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";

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

function makeAdapter(surface, conversationId, openedPages) {
  return createAntigravityAdapter({
    surface,
    conversationId,
    openPage: async (url) => {
      openedPages.push({ surface, url });
      return "opened";
    },
    savePin: async () => {},
  });
}

test("Antigravity app manual context estimate survives terminal handoff", async () => {
  const conversationId = "conversation-main";
  const key = { agent: "antigravity", model: "shared-model" };
  const flow = createContextPromptFlow(openContextSizes(memoryFile()));
  const openedPages = [];
  const app = makeAdapter("app", conversationId, openedPages);

  const appReport = await readContext(app.adapter);
  assert.deepEqual(appReport, { totalWindow: null, freeSpace: null });
  const prompt = await flow.open({
    key,
    report: appReport,
    personPresent: true,
  });
  assert.equal(prompt.shouldPrompt, true);
  assert.ok(prompt.view);

  const answered = await flow.handle({
    action: ["save-context-size"],
    agent: [key.agent],
    model: [key.model],
    tokens: ["64000"],
  });
  assert.deepEqual(answered.saved, { state: "set", tokens: 64_000 });
  assert.deepEqual(answered.chosen, { tokens: 64_000, estimate: true });
  assert.equal(answered.userSetting, 64_000);
  assert.equal(answered.freeSpaceLabel, "Free space: 64000 tokens (estimate)");

  const terminal = makeAdapter("terminal", conversationId, openedPages);
  assert.equal(
    await terminal.adapter.openPicker.use("memory://picker"),
    "opened",
  );
  const terminalBeforeStatus = await flow.open({
    key,
    report: await readContext(terminal.adapter),
    personPresent: true,
  });
  assert.equal(terminalBeforeStatus.shouldPrompt, false);
  assert.equal(terminalBeforeStatus.view, null);
  assert.deepEqual(terminalBeforeStatus.chosen, {
    tokens: 64_000,
    estimate: true,
  });
  assert.equal(
    terminalBeforeStatus.freeSpaceLabel,
    "Free space: 64000 tokens (estimate)",
  );

  terminal.receiveStatusLine(
    { context_window: { context_window_size: 900_000 } },
    "another-conversation",
  );
  assert.deepEqual(await readContext(terminal.adapter), {
    totalWindow: null,
    freeSpace: null,
  });

  terminal.receiveStatusLine(
    { context_window: { context_window_size: 128_000 } },
    conversationId,
  );
  const reported = await flow.open({
    key,
    report: await readContext(terminal.adapter),
    personPresent: true,
  });
  assert.deepEqual(reported.chosen, { tokens: 128_000, estimate: false });
  assert.equal(reported.shouldPrompt, false);
  assert.equal(reported.userSetting, 64_000);
  assert.equal(reported.context.available.tokens, 128_000);
  assert.equal(reported.context.available.basis, "total-window");
  assert.equal(reported.context.available.estimate, false);

  const returnedToApp = await flow.open({
    key,
    report: await readContext(app.adapter),
    personPresent: true,
  });
  assert.equal(returnedToApp.shouldPrompt, false);
  assert.deepEqual(returnedToApp.chosen, { tokens: 64_000, estimate: true });
  assert.equal(returnedToApp.userSetting, 64_000);
  assert.equal(
    returnedToApp.freeSpaceLabel,
    "Free space: 64000 tokens (estimate)",
  );
  assert.deepEqual(openedPages, [
    { surface: "terminal", url: "memory://picker" },
  ]);
});
