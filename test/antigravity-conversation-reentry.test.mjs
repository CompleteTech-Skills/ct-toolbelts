import assert from "node:assert/strict";
import test from "node:test";
import { createAntigravityAdapter } from "../packages/adapters/antigravity/src/adapter.ts";
import {
  pinBelt,
  readContext,
} from "../packages/adapters/src/adapter-contract.ts";
import {
  createSessionRouter,
  sessionFromMeta,
} from "../packages/adapters/src/session-router.ts";

const CONVERSATION_META_KEY = "antigravity.google/conversation_id";

function toolCall(id, conversationId, action, value = undefined) {
  return {
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: {
      name: "synthetic",
      arguments: { action, value },
      _meta: { [CONVERSATION_META_KEY]: conversationId },
    },
  };
}

function keyFor(conversationId) {
  return JSON.stringify(["antigravity", conversationId]);
}

function createHarness() {
  const sessionOf = sessionFromMeta(CONVERSATION_META_KEY);
  const sessions = new Map();
  const openCalls = [];
  const serverPins = [];
  const pickerCalls = { app: [], terminal: [] };
  const pickerFailures = new Map();
  const baseCalls = [];

  const makeSession = (sessionKey, conversationId, initialSurface) => {
    const session = {
      sessionKey,
      conversationId,
      surface: initialSurface,
      selectedBelt: null,
      adapter: null,
      receiveStatusLine: null,
    };

    const installSurface = (nextSurface) => {
      session.surface = nextSurface;
      const created = createAntigravityAdapter({
        surface: nextSurface,
        conversationId,
        openPage: async (url) => {
          pickerCalls[nextSurface].push({ conversationId, url });
          const failureKey = `${nextSurface}:${conversationId}`;
          const message = pickerFailures.get(failureKey);
          if (message) {
            pickerFailures.delete(failureKey);
            throw new Error(message);
          }
          return "opened";
        },
        savePin: async (pin) => {
          serverPins.push({ sessionKey, conversationId, pin: { ...pin } });
          session.selectedBelt = pin.belt;
        },
      });
      session.adapter = created.adapter;
      session.receiveStatusLine = created.receiveStatusLine;
    };

    installSurface(initialSurface);

    session.handle = async (message) => {
      const { action, value } = message.params.arguments;
      if (action === "switch") {
        installSurface(value);
        return {
          jsonrpc: "2.0",
          id: message.id,
          result: {
            sessionKey: session.sessionKey,
            surface: session.surface,
            selectedBelt: session.selectedBelt,
            contextSupported: session.adapter.contextSize.supported,
            contextReason: session.adapter.contextSize.supported
              ? null
              : session.adapter.contextSize.reason,
          },
        };
      }
      if (action === "pin") {
        const delivery = await pinBelt(session.adapter, {
          belt: value.belt,
          agent: "antigravity",
          project: value.project ?? null,
        });
        return {
          jsonrpc: "2.0",
          id: message.id,
          result: { delivery, selectedBelt: session.selectedBelt },
        };
      }
      if (action === "state") {
        return {
          jsonrpc: "2.0",
          id: message.id,
          result: {
            sessionKey: session.sessionKey,
            surface: session.surface,
            selectedBelt: session.selectedBelt,
            contextSupported: session.adapter.contextSize.supported,
            contextReason: session.adapter.contextSize.supported
              ? null
              : session.adapter.contextSize.reason,
            context: await readContext(session.adapter),
          },
        };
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
        try {
          const outcome = await session.adapter.openPicker.use(value);
          return {
            jsonrpc: "2.0",
            id: message.id,
            result: { ok: true, outcome },
          };
        } catch (error) {
          return {
            jsonrpc: "2.0",
            id: message.id,
            result: {
              ok: false,
              isError: true,
              message: error instanceof Error ? error.message : String(error),
            },
          };
        }
      }
      throw new Error(`Unexpected action: ${String(action)}`);
    };

    return session;
  };

  const router = createSessionRouter({
    agent: "antigravity",
    sessionOf,
    base: {
      async handle(message) {
        baseCalls.push(message);
        return { jsonrpc: "2.0", id: message?.id ?? null, result: "base" };
      },
    },
    async open(sessionKey) {
      const [, conversationId] = JSON.parse(sessionKey);
      openCalls.push(sessionKey);
      const initialSurface =
        conversationId === "conv-reentry" ? "app" : "terminal";
      const session = makeSession(sessionKey, conversationId, initialSurface);
      sessions.set(sessionKey, session);
      return session;
    },
  });

  return {
    router,
    sessions,
    openCalls,
    serverPins,
    pickerCalls,
    pickerFailures,
    baseCalls,
  };
}

test("conversation keeps its selected belt and isolates state across app and terminal reentry", async () => {
  const env = createHarness();
  const reentryKey = keyFor("conv-reentry");
  const parallelKey = keyFor("conv-parallel");

  // Non-tool call routes to base without opening a conversation session.
  const listResult = await env.router.handle({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/list",
  });
  assert.equal(listResult.result, "base");
  assert.equal(env.baseCalls.length, 1);
  assert.equal(env.openCalls.length, 0);

  // Wrong metadata key is rejected with no side effects.
  const wrongMeta = await env.router.handle({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: {
      name: "synthetic",
      arguments: { action: "state" },
      _meta: { conversationId: "conv-reentry" },
    },
  });
  assert.equal(wrongMeta.result.isError, true);
  assert.match(wrongMeta.result.content[0].text, /could not be identified/i);
  assert.equal(env.openCalls.length, 0);
  assert.equal(env.serverPins.length, 0);

  // Open conv-reentry on app and conv-parallel on terminal in parallel.
  const [reentryInitial, parallelInitial] = await Promise.all([
    env.router.handle(toolCall(3, "conv-reentry", "state")),
    env.router.handle(toolCall(4, "conv-parallel", "state")),
  ]);
  assert.equal(reentryInitial.result.sessionKey, reentryKey);
  assert.equal(reentryInitial.result.surface, "app");
  assert.equal(reentryInitial.result.contextSupported, false);
  assert.match(reentryInitial.result.contextReason, /enter.*size/i);
  assert.deepEqual(reentryInitial.result.context, {
    totalWindow: null,
    freeSpace: null,
  });

  assert.equal(parallelInitial.result.sessionKey, parallelKey);
  assert.equal(parallelInitial.result.surface, "terminal");
  assert.equal(parallelInitial.result.contextSupported, true);
  assert.equal(parallelInitial.result.contextReason, null);
  assert.deepEqual(parallelInitial.result.context, {
    totalWindow: null,
    freeSpace: null,
  });

  // Select distinct belts for each conversation; delivery goes only to the server.
  const reentryPin = await env.router.handle(
    toolCall(5, "conv-reentry", "pin", {
      belt: "belt-reentry",
      project: "/work/alpha",
    }),
  );
  const parallelPin = await env.router.handle(
    toolCall(6, "conv-parallel", "pin", {
      belt: "belt-parallel",
      project: "/work/beta",
    }),
  );
  assert.deepEqual(reentryPin.result, {
    delivery: { by: "server" },
    selectedBelt: "belt-reentry",
  });
  assert.deepEqual(parallelPin.result, {
    delivery: { by: "server" },
    selectedBelt: "belt-parallel",
  });

  // Refused folder delivery does not mutate saved pins.
  await assert.rejects(
    env.sessions.get(reentryKey).adapter.pinning.use.deliver(
      {
        belt: "belt-wrong",
        agent: "antigravity",
        project: "/work/alpha",
      },
      { by: "agent-folder", folder: "/work/.agents/skills" },
    ),
  );
  assert.equal(env.serverPins.length, 2);

  // Switch conv-reentry from app to terminal.
  const toTerminal = await env.router.handle(
    toolCall(7, "conv-reentry", "switch", "terminal"),
  );
  assert.deepEqual(toTerminal.result, {
    sessionKey: reentryKey,
    surface: "terminal",
    selectedBelt: "belt-reentry",
    contextSupported: true,
    contextReason: null,
  });
  assert.equal(
    env.openCalls.filter((key) => key === reentryKey).length,
    1,
    "switching surfaces must reuse the same session entry",
  );

  // Interleave terminal status updates for both conversations, including
  // mismatched conversation IDs that must be ignored.
  const reentryStatus1 = await env.router.handle(
    toolCall(8, "conv-reentry", "status", {
      raw: {
        context_window: {
          context_window_size: 128_000,
          current_usage: { input_tokens: 12_000, output_tokens: 2_000 },
          used_percentage: 20,
          remaining_percentage: 80,
        },
      },
    }),
  );
  const parallelStatus1 = await env.router.handle(
    toolCall(9, "conv-parallel", "status", {
      raw: { context_window: { context_window_size: 96_000 } },
    }),
  );
  const reentryForeignStatus = await env.router.handle(
    toolCall(10, "conv-reentry", "status", {
      conversationId: "conv-parallel",
      raw: { context_window: { context_window_size: 777_000 } },
    }),
  );
  const parallelStatus2 = await env.router.handle(
    toolCall(11, "conv-parallel", "status", {
      raw: { context_window: { context_window_size: 160_000 } },
    }),
  );
  const parallelForeignStatus = await env.router.handle(
    toolCall(12, "conv-parallel", "status", {
      conversationId: "conv-reentry",
      raw: { context_window: { context_window_size: 555_000 } },
    }),
  );

  assert.deepEqual(reentryStatus1.result, {
    totalWindow: 128_000,
    freeSpace: null,
  });
  assert.deepEqual(parallelStatus1.result, {
    totalWindow: 96_000,
    freeSpace: null,
  });
  assert.deepEqual(reentryForeignStatus.result, {
    totalWindow: 128_000,
    freeSpace: null,
  });
  assert.deepEqual(parallelStatus2.result, {
    totalWindow: 160_000,
    freeSpace: null,
  });
  assert.deepEqual(parallelForeignStatus.result, {
    totalWindow: 160_000,
    freeSpace: null,
  });

  // Fail the terminal picker for conv-reentry; conv-parallel stays unaffected.
  env.pickerFailures.set(
    "terminal:conv-reentry",
    "synthetic terminal picker error",
  );
  const terminalPickerErr = await env.router.handle(
    toolCall(13, "conv-reentry", "picker", "terminal://reentry"),
  );
  assert.deepEqual(terminalPickerErr.result, {
    ok: false,
    isError: true,
    message: "synthetic terminal picker error",
  });
  const parallelPickerOk = await env.router.handle(
    toolCall(14, "conv-parallel", "picker", "terminal://parallel"),
  );
  assert.deepEqual(parallelPickerOk.result, {
    ok: true,
    outcome: "opened",
  });

  // Return conv-reentry to the app surface after the terminal picker error.
  const backToApp = await env.router.handle(
    toolCall(15, "conv-reentry", "switch", "app"),
  );
  assert.equal(backToApp.result.sessionKey, reentryKey);
  assert.equal(backToApp.result.surface, "app");
  assert.equal(backToApp.result.selectedBelt, "belt-reentry");
  assert.equal(backToApp.result.contextSupported, false);
  assert.match(backToApp.result.contextReason, /enter.*size/i);

  // Status updates sent while back on app must not produce a context report.
  const reentryAppStatus = await env.router.handle(
    toolCall(16, "conv-reentry", "status", {
      raw: { context_window: { context_window_size: 200_000 } },
    }),
  );
  assert.deepEqual(reentryAppStatus.result, {
    totalWindow: null,
    freeSpace: null,
  });

  // App picker works for conv-reentry after returning from the terminal error.
  const appPickerOk = await env.router.handle(
    toolCall(17, "conv-reentry", "picker", "app://reentry"),
  );
  assert.deepEqual(appPickerOk.result, { ok: true, outcome: "opened" });

  // Final state check: no session data crossed conversations.
  const [reentryFinal, parallelFinal] = await Promise.all([
    env.router.handle(toolCall(18, "conv-reentry", "state")),
    env.router.handle(toolCall(19, "conv-parallel", "state")),
  ]);
  assert.equal(reentryFinal.result.sessionKey, reentryKey);
  assert.equal(reentryFinal.result.surface, "app");
  assert.equal(reentryFinal.result.selectedBelt, "belt-reentry");
  assert.equal(reentryFinal.result.contextSupported, false);
  assert.match(reentryFinal.result.contextReason, /enter.*size/i);
  assert.deepEqual(reentryFinal.result.context, {
    totalWindow: null,
    freeSpace: null,
  });

  assert.equal(parallelFinal.result.sessionKey, parallelKey);
  assert.equal(parallelFinal.result.surface, "terminal");
  assert.equal(parallelFinal.result.selectedBelt, "belt-parallel");
  assert.equal(parallelFinal.result.contextSupported, true);
  assert.equal(parallelFinal.result.contextReason, null);
  assert.deepEqual(parallelFinal.result.context, {
    totalWindow: 160_000,
    freeSpace: null,
  });

  // Each conversation opened exactly once, with isolated pins and picker logs.
  assert.equal(env.openCalls.filter((key) => key === reentryKey).length, 1);
  assert.equal(env.openCalls.filter((key) => key === parallelKey).length, 1);
  assert.deepEqual(
    env.serverPins.map((entry) => ({
      sessionKey: entry.sessionKey,
      conversationId: entry.conversationId,
      belt: entry.pin.belt,
      agent: entry.pin.agent,
      project: entry.pin.project,
    })),
    [
      {
        sessionKey: reentryKey,
        conversationId: "conv-reentry",
        belt: "belt-reentry",
        agent: "antigravity",
        project: "/work/alpha",
      },
      {
        sessionKey: parallelKey,
        conversationId: "conv-parallel",
        belt: "belt-parallel",
        agent: "antigravity",
        project: "/work/beta",
      },
    ],
  );
  assert.deepEqual(env.pickerCalls, {
    app: [{ conversationId: "conv-reentry", url: "app://reentry" }],
    terminal: [
      { conversationId: "conv-reentry", url: "terminal://reentry" },
      { conversationId: "conv-parallel", url: "terminal://parallel" },
    ],
  });
});
