import assert from "node:assert/strict";
import test from "node:test";
import { createCodexAdapter } from "../packages/adapters/codex/src/adapter.ts";
import { readContext } from "../packages/adapters/src/adapter-contract.ts";
import {
  codexThread,
  createSessionRouter,
} from "../packages/adapters/src/session-router.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function toolCall(id, name, args = {}, meta = undefined) {
  const params = { name, arguments: args };
  if (meta !== undefined) params._meta = meta;
  return {
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params,
  };
}

function samplingUsage(threadId, totalTokens) {
  return {
    kind: "sampling",
    session: threadId,
    thread: threadId,
    usage: { total_tokens: totalTokens },
  };
}

function statusLine(context) {
  return {
    "com.openai/codex-statusline-state": {
      thread: { usage: { context } },
    },
  };
}

function threadIdFromKey(sessionKey) {
  const [agent, threadId] = JSON.parse(sessionKey);
  assert.equal(agent, "codex");
  return threadId;
}

function makeThreadHandler({
  threadId,
  manualWindow,
  onHandle,
  onManualWindow,
}) {
  const codex = createCodexAdapter({
    threadId,
    openPage: async () => "opened",
    savePin: async () => {},
    manualWindow: async () => {
      onManualWindow?.(threadId);
      return manualWindow;
    },
  });

  const handler = {
    async handle(message) {
      onHandle?.(threadId, message);
      if (message.params.name === "status") {
        const context = await readContext(codex.adapter);
        const reload = await codex.adapter.reload.use();
        return {
          jsonrpc: "2.0",
          id: message.id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify({ threadId, context, reload }),
              },
            ],
          },
        };
      }
      if (message.params.name === "reload") {
        const reload = await codex.adapter.reload.use();
        return {
          jsonrpc: "2.0",
          id: message.id,
          result: {
            content: [
              { type: "text", text: JSON.stringify({ threadId, reload }) },
            ],
          },
        };
      }
      return {
        jsonrpc: "2.0",
        id: message.id,
        result: {
          content: [{ type: "text", text: "Unknown tool." }],
          isError: true,
        },
      };
    },
  };

  return { codex, handler };
}

function parseResultPayload(response) {
  assert.equal(response.jsonrpc, "2.0");
  assert.equal(response.result.isError, undefined);
  return JSON.parse(response.result.content[0].text);
}

test("routes two Codex threads with delayed first open, distinct contexts, and handler reuse", async () => {
  const openGateA = deferred();
  const openedOrder = [];
  const finishedOrder = [];
  const openCounts = new Map();
  const handleCounts = new Map();
  const manualCalls = new Map();
  const sessions = new Map();
  const baseCalls = [];

  const manualByThread = new Map([
    ["thread-a", 120],
    ["thread-b", 260],
  ]);

  const router = createSessionRouter({
    agent: "codex",
    sessionOf: codexThread,
    base: {
      async handle(message) {
        baseCalls.push(message);
        return {
          jsonrpc: "2.0",
          id: message.id ?? null,
          result: { base: true },
        };
      },
    },
    async open(sessionKey) {
      const threadId = threadIdFromKey(sessionKey);
      openCounts.set(threadId, (openCounts.get(threadId) ?? 0) + 1);
      if (threadId === "thread-a") {
        await openGateA.promise;
      }
      const entry = makeThreadHandler({
        threadId,
        manualWindow: manualByThread.get(threadId),
        onHandle(id) {
          handleCounts.set(id, (handleCounts.get(id) ?? 0) + 1);
        },
        onManualWindow(id) {
          manualCalls.set(id, (manualCalls.get(id) ?? 0) + 1);
        },
      });
      if (threadId === "thread-a") {
        entry.codex.receiveUsage(samplingUsage("thread-a", 30));
        entry.codex.receiveUsage(samplingUsage("thread-b", 999));
      } else if (threadId === "thread-b") {
        entry.codex.receiveUsage(samplingUsage("thread-b", 60));
        entry.codex.receiveUsage(samplingUsage("thread-a", 888));
      }
      sessions.set(threadId, entry);
      openedOrder.push(threadId);
      return entry.handler;
    },
  });

  // Start thread-a first while its opener is delayed, then send a second
  // concurrent call for thread-a and a call for thread-b.
  const firstA = router
    .handle(toolCall(1, "status", {}, { threadId: "thread-a" }))
    .then((res) => {
      finishedOrder.push("thread-a:1");
      return res;
    });
  const concurrentA = router
    .handle(toolCall(2, "reload", {}, { threadId: "thread-a" }))
    .then((res) => {
      finishedOrder.push("thread-a:2");
      return res;
    });
  const firstB = router
    .handle(toolCall(3, "status", {}, { threadId: "thread-b" }))
    .then((res) => {
      finishedOrder.push("thread-b:3");
      return res;
    });

  const resB1 = await firstB;
  assert.deepEqual(openedOrder, ["thread-b"]);
  assert.deepEqual(finishedOrder, ["thread-b:3"]);
  assert.deepEqual(parseResultPayload(resB1), {
    threadId: "thread-b",
    context: { totalWindow: 260, freeSpace: 200 },
    reload: "new-session-needed",
  });

  openGateA.resolve();
  const [resA1, resA2] = await Promise.all([firstA, concurrentA]);

  assert.deepEqual(openedOrder, ["thread-b", "thread-a"]);
  assert.equal(finishedOrder[0], "thread-b:3");
  assert.deepEqual(parseResultPayload(resA1), {
    threadId: "thread-a",
    context: { totalWindow: 120, freeSpace: 90 },
    reload: "new-session-needed",
  });
  assert.deepEqual(parseResultPayload(resA2), {
    threadId: "thread-a",
    reload: "new-session-needed",
  });

  // Concurrent calls for thread-a reused the single opener.
  assert.equal(openCounts.get("thread-a"), 1);
  assert.equal(openCounts.get("thread-b"), 1);
  assert.equal(handleCounts.get("thread-a"), 2);
  assert.equal(handleCounts.get("thread-b"), 1);

  // Introduce a reported window for thread-a only.
  sessions
    .get("thread-a")
    .codex.receiveStatusLine(
      statusLine({ context_window_size: 400, used_tokens: 150 }),
    );

  // Subsequent calls reuse existing handlers and keep thread state isolated.
  const resA3 = await router.handle(
    toolCall(4, "status", {}, { threadId: "thread-a" }),
  );
  const resB2 = await router.handle(
    toolCall(5, "status", {}, { threadId: "thread-b" }),
  );

  assert.deepEqual(parseResultPayload(resA3), {
    threadId: "thread-a",
    context: { totalWindow: 400, freeSpace: 250 },
    reload: "new-session-needed",
  });
  assert.deepEqual(parseResultPayload(resB2), {
    threadId: "thread-b",
    context: { totalWindow: 260, freeSpace: 200 },
    reload: "new-session-needed",
  });

  assert.equal(openCounts.get("thread-a"), 1);
  assert.equal(openCounts.get("thread-b"), 1);
  assert.equal(handleCounts.get("thread-a"), 3);
  assert.equal(handleCounts.get("thread-b"), 2);
  // Thread A stops calling manualWindow once a reported window arrives; thread B still uses it.
  assert.equal(manualCalls.get("thread-a"), 1);
  assert.equal(manualCalls.get("thread-b"), 2);
  assert.equal(baseCalls.length, 0);
});

test("failed initial open can be retried without losing the other thread's measurements", async () => {
  const openAttempts = new Map();
  const sessions = new Map();
  const secretDetail = "PRIVATE_SESSION_OPEN_ERROR_MARKER";

  const router = createSessionRouter({
    agent: "codex",
    sessionOf: codexThread,
    base: {
      async handle() {
        return null;
      },
    },
    async open(sessionKey) {
      const threadId = threadIdFromKey(sessionKey);
      const attempt = (openAttempts.get(threadId) ?? 0) + 1;
      openAttempts.set(threadId, attempt);

      if (threadId === "thread-b" && attempt === 1) {
        throw new Error(secretDetail);
      }

      const entry = makeThreadHandler({
        threadId,
        manualWindow: threadId === "thread-a" ? 150 : 300,
      });
      if (threadId === "thread-a") {
        entry.codex.receiveStatusLine(
          statusLine({ context_window_size: 220, used_tokens: 70 }),
        );
      } else {
        entry.codex.receiveUsage(samplingUsage("thread-b", 45));
      }
      sessions.set(threadId, entry);
      return entry.handler;
    },
  });

  // Establish thread-a with a reported window and usage count.
  const resA1 = await router.handle(
    toolCall(1, "status", {}, { threadId: "thread-a" }),
  );
  assert.deepEqual(parseResultPayload(resA1), {
    threadId: "thread-a",
    context: { totalWindow: 220, freeSpace: 150 },
    reload: "new-session-needed",
  });

  // First open of thread-b fails without leaking error details.
  const failedB = await router.handle(
    toolCall(2, "status", {}, { threadId: "thread-b" }),
  );
  assert.equal(failedB.jsonrpc, "2.0");
  assert.equal(failedB.id, 2);
  assert.equal(failedB.result.isError, true);
  assert.equal(failedB.result.content[0].text.includes(secretDetail), false);
  assert.equal(openAttempts.get("thread-b"), 1);

  // Thread-a measurements remain intact after thread-b's failure.
  const resA2 = await router.handle(
    toolCall(3, "status", {}, { threadId: "thread-a" }),
  );
  assert.deepEqual(parseResultPayload(resA2), {
    threadId: "thread-a",
    context: { totalWindow: 220, freeSpace: 150 },
    reload: "new-session-needed",
  });

  // Retrying thread-b succeeds and initializes its own adapter.
  const resB = await router.handle(
    toolCall(4, "status", {}, { threadId: "thread-b" }),
  );
  assert.deepEqual(parseResultPayload(resB), {
    threadId: "thread-b",
    context: { totalWindow: 300, freeSpace: 255 },
    reload: "new-session-needed",
  });
  assert.equal(openAttempts.get("thread-b"), 2);
  assert.equal(openAttempts.get("thread-a"), 1);

  // Confirm thread-a still reports its own unchanged window and free space.
  const resA3 = await router.handle(
    toolCall(5, "status", {}, { threadId: "thread-a" }),
  );
  assert.deepEqual(parseResultPayload(resA3), {
    threadId: "thread-a",
    context: { totalWindow: 220, freeSpace: 150 },
    reload: "new-session-needed",
  });
  assert.notEqual(sessions.get("thread-a"), sessions.get("thread-b"));
});

test("missing or misplaced threadId is refused without opening or touching base or active threads", async () => {
  const baseCalls = [];
  const opened = [];

  const router = createSessionRouter({
    agent: "codex",
    sessionOf: codexThread,
    base: {
      async handle(message) {
        baseCalls.push(message);
        return {
          jsonrpc: "2.0",
          id: message.id ?? null,
          result: { base: true },
        };
      },
    },
    async open(sessionKey) {
      const threadId = threadIdFromKey(sessionKey);
      opened.push(threadId);
      const entry = makeThreadHandler({
        threadId,
        manualWindow: 180,
      });
      entry.codex.receiveUsage(samplingUsage(threadId, 30));
      return entry.handler;
    },
  });

  const active = await router.handle(
    toolCall(1, "status", {}, { threadId: "thread-active" }),
  );
  assert.deepEqual(parseResultPayload(active), {
    threadId: "thread-active",
    context: { totalWindow: 180, freeSpace: 150 },
    reload: "new-session-needed",
  });

  const missingMeta = await router.handle(toolCall(2, "status", {}));
  assert.equal(missingMeta.result.isError, true);

  const argOnly = await router.handle(
    toolCall(3, "status", { threadId: "thread-from-args" }),
  );
  assert.equal(argOnly.result.isError, true);

  assert.equal(baseCalls.length, 0);
  assert.deepEqual(opened, ["thread-active"]);

  // Non-tools/call messages still route to base unchanged.
  const initMessage = {
    jsonrpc: "2.0",
    id: 4,
    method: "initialize",
    params: {},
  };
  await router.handle(initMessage);
  assert.equal(baseCalls.length, 1);
  assert.equal(baseCalls[0], initMessage);
});
