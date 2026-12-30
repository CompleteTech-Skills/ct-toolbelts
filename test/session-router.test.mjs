import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  codexThread,
  createSessionRouter,
  sessionFromMeta,
} from "../packages/adapters/src/session-router.ts";
import { createServer } from "../packages/server/src/mcp-server.ts";

function fakeBackend() {
  return {
    async search() {
      return "found";
    },
    async load(name) {
      return {
        status: "loaded",
        items: [
          {
            kind: "skill",
            name,
            shown: `skill ${name}: Synthetic test skill`,
          },
        ],
      };
    },
    async runTool() {
      return { content: [{ type: "text", text: "ok" }] };
    },
    async readSkill(name) {
      return `Instructions for ${name}`;
    },
    async status(state) {
      return `Loaded: ${Object.keys(state.loads).join(", ") || "nothing"}`;
    },
  };
}

async function makeTempRoot(t) {
  const raw = await mkdtemp(join(tmpdir(), "session-router-"));
  const root = await realpath(raw);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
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

test("two threads never share a loaded belt", async (t) => {
  const root = await makeTempRoot(t);
  const backend = fakeBackend();
  const base = await createServer({
    backend,
    root,
    sessionId: "base",
  });
  const router = createSessionRouter({
    agent: "codex",
    sessionOf: codexThread,
    base,
    open: (sessionKey) =>
      createServer({
        backend,
        root,
        sessionId: sessionKey,
      }),
  });

  const loadA = await router.handle(
    toolCall(1, "load", { name: "belt-alpha" }, { threadId: "thread-a" }),
  );
  assert.equal(loadA.result.isError, undefined);

  const statusA = await router.handle(
    toolCall(2, "status", {}, { threadId: "thread-a" }),
  );
  const statusB = await router.handle(
    toolCall(3, "status", {}, { threadId: "thread-b" }),
  );
  const statusBase = await base.handle(toolCall(4, "status", {}));

  assert.match(statusA.result.content[0].text, /Loaded: belt-alpha/);
  assert.match(statusB.result.content[0].text, /Loaded: nothing/);
  assert.match(statusBase.result.content[0].text, /Loaded: nothing/);
});

test("a new router finds the session again", async (t) => {
  const root = await makeTempRoot(t);
  const backend = fakeBackend();
  const makeRouter = async () => {
    const base = await createServer({ backend, root, sessionId: "base" });
    return createSessionRouter({
      agent: "codex",
      sessionOf: codexThread,
      base,
      open: (sessionKey) =>
        createServer({
          backend,
          root,
          sessionId: sessionKey,
        }),
    });
  };

  const first = await makeRouter();
  await first.handle(
    toolCall(1, "load", { name: "belt-persist" }, { threadId: "thread-1" }),
  );

  const second = await makeRouter();
  const status = await second.handle(
    toolCall(2, "status", {}, { threadId: "thread-1" }),
  );
  assert.match(status.result.content[0].text, /Loaded: belt-persist/);
});

test("no id is refused", async () => {
  const baseCalls = [];
  const openCalls = [];
  const router = createSessionRouter({
    agent: "codex",
    sessionOf: codexThread,
    base: {
      async handle(message) {
        baseCalls.push(message);
        return { jsonrpc: "2.0", id: message.id, result: { from: "base" } };
      },
    },
    async open(sessionKey) {
      openCalls.push(sessionKey);
      return {
        async handle(message) {
          return {
            jsonrpc: "2.0",
            id: message.id,
            result: { from: sessionKey },
          };
        },
      };
    },
  });

  // Establish a session first to prove missing id never falls back to last session.
  const ok = await router.handle(
    toolCall(1, "status", {}, { threadId: "thread-last" }),
  );
  assert.equal(ok.result.from, JSON.stringify(["codex", "thread-last"]));

  const missing = await router.handle(toolCall(2, "status", {}));
  assert.equal(missing.jsonrpc, "2.0");
  assert.equal(missing.id, 2);
  assert.equal(missing.result.isError, true);
  assert.match(missing.result.content[0].text, /session/i);

  const blank = await router.handle(
    toolCall(3, "status", {}, { threadId: "   " }),
  );
  assert.equal(blank.result.isError, true);

  const tooLong = await router.handle(
    toolCall(4, "status", {}, { threadId: "x".repeat(301) }),
  );
  assert.equal(tooLong.result.isError, true);

  const control = await router.handle(
    toolCall(5, "status", {}, { threadId: "bad\nid" }),
  );
  assert.equal(control.result.isError, true);

  const noRequestId = await router.handle({
    jsonrpc: "2.0",
    method: "tools/call",
    params: { name: "status", arguments: {} },
  });
  assert.equal(noRequestId, null);

  assert.equal(baseCalls.length, 0);
  assert.deepEqual(openCalls, [JSON.stringify(["codex", "thread-last"])]);
});

test("an id in arguments is ignored", async () => {
  const baseCalls = [];
  const openCalls = [];
  const router = createSessionRouter({
    agent: "codex",
    sessionOf: codexThread,
    base: {
      async handle(message) {
        baseCalls.push(message);
        return { jsonrpc: "2.0", id: message.id, result: {} };
      },
    },
    async open(sessionKey) {
      openCalls.push(sessionKey);
      return {
        async handle(message) {
          return { jsonrpc: "2.0", id: message.id, result: {} };
        },
      };
    },
  });

  const response = await router.handle(
    toolCall(1, "status", { threadId: "from-args" }),
  );
  assert.equal(response.result.isError, true);
  assert.equal(baseCalls.length, 0);
  assert.equal(openCalls.length, 0);
});

test("concurrent calls open once", async () => {
  let openCount = 0;
  let releaseOpen;
  const openGate = new Promise((resolve) => {
    releaseOpen = resolve;
  });

  const router = createSessionRouter({
    agent: "codex",
    sessionOf: codexThread,
    base: {
      async handle() {
        return null;
      },
    },
    async open(sessionKey) {
      openCount += 1;
      await openGate;
      return {
        async handle(message) {
          return {
            jsonrpc: "2.0",
            id: message.id,
            result: { sessionKey, id: message.id },
          };
        },
      };
    },
  });

  const first = router.handle(
    toolCall(1, "status", {}, { threadId: "shared" }),
  );
  const second = router.handle(
    toolCall(2, "status", {}, { threadId: "shared" }),
  );
  releaseOpen();

  const [r1, r2] = await Promise.all([first, second]);
  assert.equal(openCount, 1);
  assert.equal(r1.result.id, 1);
  assert.equal(r2.result.id, 2);
});

test("a failed open can be retried", async () => {
  let attempts = 0;
  const secretDetail = "SENSITIVE_INTERNAL_PATH_123";
  const router = createSessionRouter({
    agent: "codex",
    sessionOf: codexThread,
    base: {
      async handle() {
        return null;
      },
    },
    async open() {
      attempts += 1;
      if (attempts === 1) {
        throw new Error(secretDetail);
      }
      return {
        async handle(message) {
          return { jsonrpc: "2.0", id: message.id, result: { ok: true } };
        },
      };
    },
  });

  const failed = await router.handle(
    toolCall(1, "status", {}, { threadId: "flaky" }),
  );
  assert.equal(failed.jsonrpc, "2.0");
  assert.equal(failed.id, 1);
  assert.equal(failed.result.isError, true);
  assert.equal(failed.result.content[0].text.includes(secretDetail), false);

  const succeeded = await router.handle(
    toolCall(2, "status", {}, { threadId: "flaky" }),
  );
  assert.deepEqual(succeeded.result, { ok: true });
  assert.equal(attempts, 2);
});

test("the same id in two agents stays apart", async () => {
  const keys = [];
  const makeRouter = (agent) =>
    createSessionRouter({
      agent,
      sessionOf: codexThread,
      base: {
        async handle() {
          return null;
        },
      },
      async open(sessionKey) {
        keys.push(sessionKey);
        return {
          async handle(message) {
            return { jsonrpc: "2.0", id: message.id, result: { sessionKey } };
          },
        };
      },
    });

  const codex = makeRouter("codex");
  const antigravity = makeRouter("antigravity");

  const r1 = await codex.handle(
    toolCall(1, "status", {}, { threadId: "same-id" }),
  );
  const r2 = await antigravity.handle(
    toolCall(2, "status", {}, { threadId: "same-id" }),
  );

  assert.equal(r1.result.sessionKey, JSON.stringify(["codex", "same-id"]));
  assert.equal(
    r2.result.sessionKey,
    JSON.stringify(["antigravity", "same-id"]),
  );
  assert.notEqual(r1.result.sessionKey, r2.result.sessionKey);
  assert.deepEqual(keys, [
    JSON.stringify(["codex", "same-id"]),
    JSON.stringify(["antigravity", "same-id"]),
  ]);
});

test("non-call messages go to base unchanged and slow session does not block another", async () => {
  const baseSeen = [];
  const routerSeen = [];
  let releaseSlow;
  const slowGate = new Promise((resolve) => {
    releaseSlow = resolve;
  });

  const router = createSessionRouter({
    agent: "codex",
    sessionOf: codexThread,
    base: {
      async handle(message) {
        baseSeen.push(message);
        return { jsonrpc: "2.0", id: message.id ?? null, result: {} };
      },
    },
    async open(sessionKey) {
      return {
        async handle(message) {
          routerSeen.push(message);
          if (sessionKey === JSON.stringify(["codex", "slow"])) {
            await slowGate;
          }
          return {
            jsonrpc: "2.0",
            id: message.id,
            result: { sessionKey },
          };
        },
      };
    },
  });

  const nonCalls = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
    { jsonrpc: "2.0", id: 2, method: "ping" },
    { jsonrpc: "2.0", id: 3, method: "tools/list" },
    { jsonrpc: "2.0", method: "notifications/initialized" },
  ];
  for (const msg of nonCalls) {
    await router.handle(msg);
  }
  assert.equal(baseSeen.length, nonCalls.length);
  for (let i = 0; i < nonCalls.length; i += 1) {
    assert.equal(baseSeen[i], nonCalls[i]);
  }

  const slowMsg = toolCall(10, "status", {}, { threadId: "slow" });
  const fastMsg = toolCall(11, "status", {}, { threadId: "fast" });
  const slowPromise = router.handle(slowMsg);
  const fastResult = await router.handle(fastMsg);
  assert.equal(fastResult.result.sessionKey, JSON.stringify(["codex", "fast"]));
  releaseSlow();
  const slowResult = await slowPromise;
  assert.equal(slowResult.result.sessionKey, JSON.stringify(["codex", "slow"]));
  assert.equal(routerSeen.includes(slowMsg), true);
  assert.equal(routerSeen.includes(fastMsg), true);
});

test("sessionFromMeta checks only own string properties and rejects invalid ids", () => {
  const fromKey = sessionFromMeta("threadId");
  const protoMeta = Object.create({ threadId: "inherited" });
  assert.equal(fromKey(toolCall(1, "status", {}, protoMeta)), null);
  assert.equal(fromKey(toolCall(1, "status", {}, { threadId: 123 })), null);
  assert.equal(fromKey(toolCall(1, "status", {}, { threadId: "" })), null);
  assert.equal(fromKey(toolCall(1, "status", {}, { threadId: " \t " })), null);
  assert.equal(
    fromKey(toolCall(1, "status", {}, { threadId: "a".repeat(300) })),
    "a".repeat(300),
  );
  assert.equal(
    fromKey(toolCall(1, "status", {}, { threadId: "a".repeat(301) })),
    null,
  );
  assert.equal(
    fromKey(toolCall(1, "status", {}, { threadId: "bad\u0000id" })),
    null,
  );
  assert.equal(
    fromKey(toolCall(1, "status", {}, { threadId: "bad\u007fid" })),
    null,
  );
  assert.equal(
    fromKey(toolCall(1, "status", {}, { threadId: "valid-thread" })),
    "valid-thread",
  );
});
