import assert from "node:assert/strict";
import test from "node:test";
import { createAntigravityAdapter } from "../packages/adapters/antigravity/src/adapter.ts";
import { readContext } from "../packages/adapters/src/adapter-contract.ts";
import {
  createSessionRouter,
  sessionFromMeta,
} from "../packages/adapters/src/session-router.ts";

function call(id, conversationId, action, value = undefined) {
  return {
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: {
      name: "synthetic",
      arguments: { action, value },
      _meta: { conversationId },
    },
  };
}

test("app and terminal surfaces retain isolated conversation sessions", async () => {
  const sessionOf = sessionFromMeta("conversationId");
  const sessionKeys = new Map();
  const sessions = new Map();
  const pickerCalls = { app: [], terminal: [] };
  const openCalls = [];
  let releaseDelayedOpen;
  const delayedOpen = new Promise((resolve) => {
    releaseDelayedOpen = resolve;
  });
  let failRetryOpen = true;

  const makeSession = (sessionKey, conversationId, surface) => {
    const session = { sessionKey, conversationId, surface, adapter: null };
    const installSurface = (nextSurface) => {
      session.surface = nextSurface;
      const created = createAntigravityAdapter({
        surface: nextSurface,
        conversationId,
        openPage: async (url) => {
          pickerCalls[nextSurface].push({ conversationId, url });
          return "opened";
        },
        savePin: async () => {},
      });
      session.adapter = created.adapter;
      session.receiveStatusLine = created.receiveStatusLine;
    };
    installSurface(surface);
    session.switchSurface = installSurface;
    session.handle = async (message) => {
      const { action, value } = message.params.arguments;
      if (action === "switch") {
        session.switchSurface(value);
        return { jsonrpc: "2.0", id: message.id, result: session.sessionKey };
      }
      if (action === "status") {
        session.receiveStatusLine(
          value.raw,
          value.conversationId ?? conversationId,
        );
        return {
          jsonrpc: "2.0",
          id: message.id,
          result: await readContext(session.adapter),
        };
      }
      if (action === "picker") {
        const result = await session.adapter.openPicker.use(value);
        return { jsonrpc: "2.0", id: message.id, result };
      }
      return {
        jsonrpc: "2.0",
        id: message.id,
        result: await readContext(session.adapter),
      };
    };
    return session;
  };

  const router = createSessionRouter({
    agent: "antigravity",
    sessionOf,
    base: {
      async handle(message) {
        return { jsonrpc: "2.0", id: message?.id ?? null, result: "base" };
      },
    },
    async open(sessionKey) {
      const [, conversationId] = JSON.parse(sessionKey);
      openCalls.push(sessionKey);
      if (
        conversationId === "conversation-a" &&
        openCalls.filter((key) => key === sessionKey).length === 1
      ) {
        await delayedOpen;
      }
      if (conversationId === "conversation-b" && failRetryOpen) {
        failRetryOpen = false;
        throw new Error("synthetic first open failure");
      }
      const surface = conversationId === "conversation-a" ? "app" : "terminal";
      const session = makeSession(sessionKey, conversationId, surface);
      sessions.set(sessionKey, session);
      sessionKeys.set(conversationId, sessionKey);
      return session;
    },
  });

  const keyFor = (conversationId) =>
    JSON.stringify(["antigravity", conversationId]);
  const delayedA = router.handle(call(1, "conversation-a", "context"));
  const firstB = await router.handle(call(2, "conversation-b", "context"));
  assert.equal(firstB.result.isError, true);
  assert.match(firstB.result.content[0].text, /Could not open the session/);

  const retryB = await router.handle(
    call(3, "conversation-b", "status", {
      raw: { context_window: { context_window_size: 90_000 } },
    }),
  );
  assert.deepEqual(retryB.result, { totalWindow: 90_000, freeSpace: null });
  assert.equal(sessionKeys.get("conversation-b"), keyFor("conversation-b"));

  const bWhileAOpens = await router.handle(
    call(4, "conversation-b", "picker", "terminal://b"),
  );
  assert.equal(bWhileAOpens.result, "opened");
  assert.deepEqual(pickerCalls.terminal, [
    { conversationId: "conversation-b", url: "terminal://b" },
  ]);

  releaseDelayedOpen();
  const appContext = await delayedA;
  assert.deepEqual(appContext.result, { totalWindow: null, freeSpace: null });
  const aKey = keyFor("conversation-a");
  assert.equal(sessionKeys.get("conversation-a"), aKey);
  assert.equal(sessions.get(aKey).adapter.contextSize.supported, false);

  const appPicker = await router.handle(
    call(5, "conversation-a", "picker", "app://a"),
  );
  assert.equal(appPicker.result, "opened");
  assert.deepEqual(pickerCalls.app, [
    { conversationId: "conversation-a", url: "app://a" },
  ]);

  const switched = await router.handle(
    call(6, "conversation-a", "switch", "terminal"),
  );
  assert.equal(switched.result, aKey);
  assert.equal(sessionKeys.get("conversation-a"), aKey);
  assert.equal(openCalls.filter((key) => key === aKey).length, 1);
  assert.equal(sessions.get(aKey).adapter.contextSize.supported, true);

  const aMeasurement = await router.handle(
    call(7, "conversation-a", "status", {
      raw: { context_window: { context_window_size: 128_000 } },
    }),
  );
  const bMeasurement = await router.handle(
    call(8, "conversation-b", "status", {
      raw: { context_window: { context_window_size: 96_000 } },
    }),
  );
  const aStillIsolated = await router.handle(
    call(9, "conversation-a", "status", {
      raw: { context_window: { context_window_size: 777_000 } },
      conversationId: "conversation-b",
    }),
  );

  assert.deepEqual(aMeasurement.result, {
    totalWindow: 128_000,
    freeSpace: null,
  });
  assert.deepEqual(bMeasurement.result, {
    totalWindow: 96_000,
    freeSpace: null,
  });
  assert.deepEqual(aStillIsolated.result, {
    totalWindow: 128_000,
    freeSpace: null,
  });
  assert.equal(sessionKeys.get("conversation-b"), keyFor("conversation-b"));
  assert.equal(
    openCalls.filter((key) => key === keyFor("conversation-b")).length,
    2,
  );
});
