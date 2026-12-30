import assert from "node:assert/strict";
import test from "node:test";
import { createCodexAdapter } from "../packages/adapters/codex/src/adapter.ts";
import { checkAdapter } from "../packages/adapters/src/adapter-test-kit.ts";

function makeDeps(overrides = {}) {
  const pins = [];
  const writes = [];
  return {
    deps: {
      threadId: "thread-main",
      openPage: async () => "opened",
      savePin: async (pin) => {
        pins.push({ ...pin });
        writes.push({ by: "server" });
      },
      manualWindow: async () => 100,
      ...overrides,
    },
    pins,
    writes,
  };
}

async function context(adapter) {
  return adapter.contextSize.use();
}

test("Codex adapter passes the shared adapter checks", async () => {
  const { deps, pins, writes } = makeDeps();
  const { adapter } = createCodexAdapter(deps);
  assert.deepEqual(
    await checkAdapter(adapter, {
      inspectServerPins: async () => pins,
      inspectPinWrites: async () => writes,
    }),
    [],
  );
  assert.equal(pins.length, 1);
});

test("manual size is used until Codex reports one", async () => {
  const { deps } = makeDeps({ manualWindow: async () => 100 });
  const { adapter, receiveStatusLine } = createCodexAdapter(deps);
  assert.deepEqual(await context(adapter), {
    totalWindow: 100,
    freeSpace: null,
  });
  receiveStatusLine({
    "com.openai/codex-statusline-state": {
      thread: { usage: { context: { context_window_size: 80 } } },
    },
  });
  assert.deepEqual(await context(adapter), {
    totalWindow: 80,
    freeSpace: null,
  });
});

test("subagent and compaction usage is ignored", async () => {
  const { deps } = makeDeps();
  const { adapter, receiveUsage } = createCodexAdapter(deps);
  receiveUsage({
    kind: "sampling",
    session: "thread-main",
    thread: "subagent",
    usage: { total_tokens: 20 },
  });
  receiveUsage({
    kind: "foreground_compaction",
    session: "thread-main",
    thread: "thread-main",
    usage: { total_tokens: 30 },
  });
  assert.deepEqual(await context(adapter), {
    totalWindow: 100,
    freeSpace: null,
  });
});

test("null usage keeps the last count", async () => {
  const { deps } = makeDeps();
  const { adapter, receiveUsage } = createCodexAdapter(deps);
  receiveUsage({
    kind: "sampling",
    session: "thread-main",
    thread: "thread-main",
    usage: { total_tokens: 35 },
  });
  receiveUsage({
    kind: "sampling",
    session: "thread-main",
    thread: "thread-main",
    usage: null,
  });
  assert.deepEqual(await context(adapter), { totalWindow: 100, freeSpace: 65 });
});

test("unknown context values are null, not zero", async () => {
  const { deps } = makeDeps({ manualWindow: async () => 0 });
  const { adapter } = createCodexAdapter(deps);
  assert.deepEqual(await context(adapter), {
    totalWindow: null,
    freeSpace: null,
  });
});

test("reload asks for a new session", async () => {
  const { deps } = makeDeps();
  const { adapter } = createCodexAdapter(deps);
  assert.equal(await adapter.reload.use(), "new-session-needed");
});

test("latest valid token count wins across hook and status line", async () => {
  const { deps } = makeDeps();
  const { adapter, receiveUsage, receiveStatusLine } = createCodexAdapter(deps);
  receiveUsage({
    kind: "sampling",
    session: "thread-main",
    thread: "thread-main",
    usage: { total_tokens: 25 },
  });
  receiveStatusLine({
    "com.openai/codex-statusline-state": {
      thread: {
        usage: {
          context: {
            context_window_size: 90,
            used_tokens: 40,
            used_percentage: 3,
          },
        },
      },
    },
  });
  assert.deepEqual(await context(adapter), { totalWindow: 90, freeSpace: 50 });
  receiveUsage({
    kind: "sampling",
    session: "thread-main",
    thread: "thread-main",
    usage: { total_tokens: 30 },
  });
  assert.deepEqual(await context(adapter), { totalWindow: 90, freeSpace: 60 });
});

test("malformed input is ignored and non-server pin destinations are refused", async () => {
  const { deps, pins } = makeDeps();
  const { adapter, receiveUsage, receiveStatusLine } = createCodexAdapter(deps);
  assert.doesNotThrow(() => {
    receiveUsage(null);
    receiveUsage({
      kind: "sampling",
      session: "thread-main",
      thread: "thread-main",
      usage: { total_tokens: NaN },
    });
    receiveStatusLine(undefined);
    receiveStatusLine({
      "com.openai/codex-statusline-state": {
        thread: {
          usage: { context: { context_window_size: 0, used_tokens: -1 } },
        },
      },
    });
  });
  await assert.rejects(
    adapter.pinning.use.deliver(
      { belt: "b", agent: "codex", project: null },
      { by: "agent-folder", folder: "other-folder" },
    ),
    /only be delivered to the server/,
  );
  assert.equal(pins.length, 0);
});
