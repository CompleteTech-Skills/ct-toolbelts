import assert from "node:assert/strict";
import test from "node:test";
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

function toolCall(id, name, args = {}, threadId = undefined) {
  const params = { name, arguments: args };
  if (threadId !== undefined) params._meta = { threadId };
  const message = { jsonrpc: "2.0", method: "tools/call", params };
  if (id !== undefined) message.id = id;
  return message;
}

function makeSyntheticHandler(sessionKey, instance) {
  const calls = [];
  const state = { items: [] };
  return {
    sessionKey,
    instance,
    calls,
    state,
    handler: {
      async handle(message) {
        calls.push(message);
        const hasId = Object.hasOwn(message, "id") && message.id !== undefined;
        const toolName = message.params?.name;
        if (toolName === "record") {
          state.items.push(message.params.arguments?.value);
        }
        if (!hasId) return null;
        return {
          jsonrpc: "2.0",
          id: message.id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  sessionKey,
                  instance,
                  items: [...state.items],
                  tool: toolName,
                }),
              },
            ],
          },
        };
      },
    },
  };
}

function parseResultText(response) {
  assert.equal(response.result.isError, undefined);
  return JSON.parse(response.result.content[0].text);
}

test("delayed failed open preserves request IDs, isolates healthy thread, and reopens only the failed thread with fresh state", async () => {
  const agent = "codex";
  const flakyThread = "thread-flaky";
  const healthyThread = "thread-healthy";
  const flakyKey = JSON.stringify([agent, flakyThread]);
  const healthyKey = JSON.stringify([agent, healthyThread]);
  const secretReason = "SYNTHETIC_INTERNAL_FAILURE_DETAIL";

  const baseCalls = [];
  const openAttempts = [];
  const handlersByKey = new Map();
  let instanceCounter = 0;

  const flakyStarted = deferred();
  const flakyGate = deferred();
  const healthyInFlight = deferred();
  const healthyProceed = deferred();

  const router = createSessionRouter({
    agent,
    sessionOf: codexThread,
    base: {
      async handle(message) {
        baseCalls.push(message);
        return { jsonrpc: "2.0", id: message.id ?? null, result: {} };
      },
    },
    async open(sessionKey) {
      const attempt = openAttempts.filter((k) => k === sessionKey).length + 1;
      openAttempts.push(sessionKey);

      if (sessionKey === flakyKey && attempt === 1) {
        flakyStarted.resolve();
        await flakyGate.promise;
        throw new Error(secretReason);
      }

      instanceCounter += 1;
      const entry = makeSyntheticHandler(sessionKey, instanceCounter);
      if (sessionKey === healthyKey) {
        const inner = entry.handler.handle.bind(entry.handler);
        entry.handler = {
          async handle(message) {
            if (message.id === "healthy-during-fail") {
              healthyInFlight.resolve();
              await healthyProceed.promise;
            }
            return inner(message);
          },
        };
      }
      handlersByKey.set(sessionKey, entry);
      return entry.handler;
    },
  });

  // Establish the healthy thread first and give it state.
  const healthySeed = await router.handle(
    toolCall("healthy-seed", "record", { value: "kept" }, healthyThread),
  );
  assert.equal(healthySeed.id, "healthy-seed");
  assert.deepEqual(parseResultText(healthySeed), {
    sessionKey: healthyKey,
    instance: 1,
    items: ["kept"],
    tool: "record",
  });
  const healthyEntry = handlersByKey.get(healthyKey);
  assert.ok(healthyEntry);

  // Start an ordinary request on the healthy thread that stays in flight
  // while the flaky thread fails to open.
  const healthyDuringFailPromise = router.handle(
    toolCall("healthy-during-fail", "status", {}, healthyThread),
  );
  await healthyInFlight.promise;

  // Send two concurrent calls for the flaky thread while its open is delayed.
  const flakyCall1 = router.handle(
    toolCall("flaky-1", "record", { value: "dropped" }, flakyThread),
  );
  const flakyCall2 = router.handle(toolCall(202, "status", {}, flakyThread));
  await flakyStarted.promise;

  // Only one open attempt per thread should exist while both calls wait.
  assert.deepEqual(openAttempts, [healthyKey, flakyKey]);

  // Reject the delayed open promise while the healthy thread is processing.
  flakyGate.reject(new Error(secretReason));
  const [flakyRes1, flakyRes2] = await Promise.all([flakyCall1, flakyCall2]);

  // Complete the healthy thread's in-flight request.
  healthyProceed.resolve();
  const healthyDuringFailRes = await healthyDuringFailPromise;

  // Both failed calls keep their original request IDs and hide internal detail.
  assert.equal(flakyRes1.jsonrpc, "2.0");
  assert.equal(flakyRes1.id, "flaky-1");
  assert.equal(flakyRes1.result.isError, true);
  assert.equal(flakyRes1.result.content[0].text.includes(secretReason), false);
  assert.match(flakyRes1.result.content[0].text, /Could not open the session/i);

  assert.equal(flakyRes2.jsonrpc, "2.0");
  assert.equal(flakyRes2.id, 202);
  assert.equal(flakyRes2.result.isError, true);
  assert.equal(flakyRes2.result.content[0].text.includes(secretReason), false);
  assert.match(flakyRes2.result.content[0].text, /Could not open the session/i);

  // Healthy handler succeeded and received only its own calls.
  assert.equal(healthyDuringFailRes.id, "healthy-during-fail");
  assert.deepEqual(parseResultText(healthyDuringFailRes), {
    sessionKey: healthyKey,
    instance: 1,
    items: ["kept"],
    tool: "status",
  });
  assert.deepEqual(
    healthyEntry.calls.map((c) => c.id),
    ["healthy-seed", "healthy-during-fail"],
  );
  assert.equal(baseCalls.length, 0);

  // Retry both threads: only the failed thread should reopen.
  const [healthyRetry, flakyRetry] = await Promise.all([
    router.handle(toolCall("healthy-retry", "status", {}, healthyThread)),
    router.handle(toolCall("flaky-retry", "status", {}, flakyThread)),
  ]);

  assert.deepEqual(openAttempts, [healthyKey, flakyKey, flakyKey]);
  assert.equal(healthyRetry.id, "healthy-retry");
  assert.deepEqual(parseResultText(healthyRetry), {
    sessionKey: healthyKey,
    instance: 1,
    items: ["kept"],
    tool: "status",
  });

  // Reopened flaky thread uses the same agent/thread key and has fresh state.
  assert.equal(flakyRetry.id, "flaky-retry");
  assert.deepEqual(parseResultText(flakyRetry), {
    sessionKey: flakyKey,
    instance: 2,
    items: [],
    tool: "status",
  });
  assert.equal(handlersByKey.get(flakyKey).calls.length, 1);
  assert.deepEqual(
    healthyEntry.calls.map((c) => c.id),
    ["healthy-seed", "healthy-during-fail", "healthy-retry"],
  );
  assert.equal(baseCalls.length, 0);
});

test("notification alongside ordinary request yields only one response during failed open and after reopen", async () => {
  const agent = "codex";
  const flakyThread = "thread-notify-flaky";
  const flakyKey = JSON.stringify([agent, flakyThread]);

  const baseCalls = [];
  const openAttempts = [];
  const failGate = deferred();
  const failStarted = deferred();
  let handlerEntry = null;

  const router = createSessionRouter({
    agent,
    sessionOf: codexThread,
    base: {
      async handle(message) {
        baseCalls.push(message);
        return { jsonrpc: "2.0", id: message.id ?? null, result: {} };
      },
    },
    async open(sessionKey) {
      openAttempts.push(sessionKey);
      if (openAttempts.length === 1) {
        failStarted.resolve();
        await failGate.promise;
        throw new Error("synthetic open error");
      }
      handlerEntry = makeSyntheticHandler(sessionKey, 1);
      return handlerEntry.handler;
    },
  });

  // Failed attempt: notification + ordinary request share the same pending open.
  const failNotifPromise = router.handle(
    toolCall(undefined, "record", { value: "lost-notif" }, flakyThread),
  );
  const failReqPromise = router.handle(
    toolCall("req-fail-1", "status", {}, flakyThread),
  );
  await failStarted.promise;
  failGate.reject(new Error("synthetic open error"));

  const failBatch = await Promise.all([failNotifPromise, failReqPromise]);
  const failResponses = failBatch.filter((msg) => msg !== null);
  assert.equal(failBatch[0], null);
  assert.equal(failResponses.length, 1);
  assert.equal(failResponses[0].id, "req-fail-1");
  assert.equal(failResponses[0].result.isError, true);
  assert.deepEqual(openAttempts, [flakyKey]);

  // Reopened attempt: notification + ordinary request both reach the fresh handler,
  // and only the ordinary request produces a response.
  const okBatch = await Promise.all([
    router.handle(
      toolCall(undefined, "record", { value: "from-notif" }, flakyThread),
    ),
    router.handle(toolCall("req-ok-1", "status", {}, flakyThread)),
  ]);
  const okResponses = okBatch.filter((msg) => msg !== null);
  assert.equal(okBatch[0], null);
  assert.equal(okResponses.length, 1);
  assert.equal(okResponses[0].id, "req-ok-1");
  assert.deepEqual(parseResultText(okResponses[0]).sessionKey, flakyKey);
  assert.deepEqual(parseResultText(okResponses[0]).items, ["from-notif"]);
  assert.equal(handlerEntry.calls.length, 2);
  assert.deepEqual(openAttempts, [flakyKey, flakyKey]);
  assert.equal(baseCalls.length, 0);
});
