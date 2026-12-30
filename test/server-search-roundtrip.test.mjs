import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createServer,
  ownToolTokens,
  serve,
} from "../packages/server/src/mcp-server.ts";

const expectedToolNames = [
  "search",
  "load",
  "unload",
  "run_tool",
  "read_skill",
  "status",
];

async function makeTempDir(t, prefix) {
  const raw = await mkdtemp(join(tmpdir(), prefix));
  const resolved = await realpath(raw);
  t.after(() => rm(resolved, { recursive: true, force: true }));
  return resolved;
}

function createMemoryBackend(searchHandler) {
  const searchCalls = [];
  const loadCalls = [];
  const unloadCalls = [];
  const runToolCalls = [];
  const readSkillCalls = [];
  const statusSnapshots = [];

  return {
    searchCalls,
    loadCalls,
    unloadCalls,
    runToolCalls,
    readSkillCalls,
    statusSnapshots,
    value: {
      async search(args) {
        const snapshot = structuredClone(args);
        searchCalls.push(snapshot);
        return searchHandler(snapshot, searchCalls.length - 1);
      },
      async load(name, options) {
        loadCalls.push({ name, options });
        throw new Error("load callback must not fire during search roundtrip");
      },
      async unload(items) {
        unloadCalls.push(items);
        throw new Error(
          "unload callback must not fire during search roundtrip",
        );
      },
      async runTool(server, name, args) {
        runToolCalls.push({ server, name, args });
        throw new Error(
          "runTool callback must not fire during search roundtrip",
        );
      },
      async readSkill(name, file) {
        readSkillCalls.push({ name, file });
        throw new Error(
          "readSkill callback must not fire during search roundtrip",
        );
      },
      async status(state) {
        statusSnapshots.push({
          loads: structuredClone(state.loads),
          inContext: structuredClone(state.inContext),
        });
        const loadedNames = Object.keys(state.loads);
        return `Loaded: ${loadedNames.join(", ") || "nothing"}`;
      },
    },
  };
}

function rpcCall(id, name, args) {
  return {
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name, arguments: args },
  };
}

async function sendJsonLines(server, messages, lineEnding = "\n") {
  const outputs = [];
  const chunks = messages.map((msg) => `${JSON.stringify(msg)}${lineEnding}`);
  await serve(server, chunks, {
    write(line) {
      outputs.push(JSON.parse(line));
    },
  });
  return outputs;
}

test("serve roundtrips multilingual filtered, unfiltered, empty, failing, and recovered searches without stale state", async (t) => {
  const root = await makeTempDir(t, "server-search-rt-");
  const scripted = [
    () => "Hit 1: résumé helper (日本語 / поиск)",
    () => "Hit 2: überprüfung 한국어",
    () => "Hit 3: データベース tool",
    () => "",
    () => {
      throw new Error("backend search unavailable");
    },
    () => "Hit 6: récupération العربية",
  ];

  const backend = createMemoryBackend((_args, index) => scripted[index]());
  const server = await createServer({
    backend: backend.value,
    root,
    sessionId: "search-roundtrip-session",
  });

  const requests = [
    { jsonrpc: "2.0", id: "init-1", method: "initialize", params: {} },
    { jsonrpc: "2.0", id: "list-1", method: "tools/list" },
    rpcCall("search-1", "search", {
      query: "résumé 日本語 поиск",
      task: "summarize notes",
      use_case: "daily review",
      category: "productivity",
      type: "skill",
    }),
    rpcCall("search-2", "search", {
      query: "überprüfung 한국어",
    }),
    rpcCall("search-3", "search", {
      query: "データベース 検索",
      category: "data",
      type: "tool",
    }),
    rpcCall("search-4", "search", {
      query: "无结果查询",
      type: "belt",
    }),
    rpcCall("search-5", "search", {
      query: "tâche en échec",
      task: "trigger error",
    }),
    rpcCall("search-6", "search", {
      query: "récupération العربية",
    }),
    rpcCall("status-1", "status", {}),
    { jsonrpc: "2.0", id: "list-2", method: "tools/list" },
  ];

  const responses = await sendJsonLines(server, requests);
  assert.equal(responses.length, requests.length);
  assert.deepEqual(
    responses.map((r) => r.id),
    requests.map((r) => r.id),
  );

  const byId = new Map(responses.map((r) => [r.id, r]));

  const init = byId.get("init-1");
  assert.equal(init.result.capabilities.tools.listChanged, false);
  assert.ok(init.result.instructions.length <= 250);

  const listBefore = byId.get("list-1").result.tools;
  const listAfter = byId.get("list-2").result.tools;
  assert.deepEqual(
    listBefore.map((tool) => tool.name),
    expectedToolNames,
  );
  assert.deepEqual(listAfter, listBefore);
  assert.equal(listBefore[0].annotations.readOnlyHint, true);

  const r1 = byId.get("search-1").result;
  assert.equal(r1.isError, undefined);
  assert.equal(r1.content[0].text, "Hit 1: résumé helper (日本語 / поиск)");

  const r2 = byId.get("search-2").result;
  assert.equal(r2.isError, undefined);
  assert.equal(r2.content[0].text, "Hit 2: überprüfung 한국어");

  const r3 = byId.get("search-3").result;
  assert.equal(r3.isError, undefined);
  assert.equal(r3.content[0].text, "Hit 3: データベース tool");

  const r4 = byId.get("search-4").result;
  assert.equal(r4.isError, undefined);
  assert.equal(r4.content[0].text, "");

  const r5 = byId.get("search-5").result;
  assert.equal(r5.isError, true);
  assert.equal(r5.content[0].text, "backend search unavailable");

  const r6 = byId.get("search-6").result;
  assert.equal(r6.isError, undefined);
  assert.equal(r6.content[0].text, "Hit 6: récupération العربية");

  assert.deepEqual(backend.searchCalls, [
    {
      query: "résumé 日本語 поиск",
      task: "summarize notes",
      use_case: "daily review",
      category: "productivity",
      type: "skill",
    },
    {
      query: "überprüfung 한국어",
    },
    {
      query: "データベース 検索",
      category: "data",
      type: "tool",
    },
    {
      query: "无结果查询",
      type: "belt",
    },
    {
      query: "tâche en échec",
      task: "trigger error",
    },
    {
      query: "récupération العربية",
    },
  ]);

  const statusResult = byId.get("status-1").result;
  assert.equal(statusResult.isError, undefined);
  assert.equal(
    statusResult.content[0].text,
    `Loaded: nothing\nOwn tools: ${ownToolTokens(false)} tokens`,
  );

  assert.deepEqual(backend.statusSnapshots, [{ loads: {}, inContext: {} }]);
  assert.deepEqual(backend.loadCalls, []);
  assert.deepEqual(backend.unloadCalls, []);
  assert.deepEqual(backend.runToolCalls, []);
  assert.deepEqual(backend.readSkillCalls, []);
});

test("serve refuses invalid search arguments before calling the backend and recovers cleanly", async (t) => {
  const root = await makeTempDir(t, "server-search-invalid-");
  const backend = createMemoryBackend((args) => `ok: ${args.query}`);
  const server = await createServer({
    backend: backend.value,
    root,
    sessionId: "search-invalid-session",
  });

  const requests = [
    rpcCall("bad-missing", "search", {}),
    rpcCall("bad-query", "search", { query: 42 }),
    rpcCall("bad-type", "search", { query: "lint", type: "plugin" }),
    rpcCall("bad-extra", "search", { query: "lint", approved: true }),
    rpcCall("good-after", "search", { query: "lint", use_case: "ci check" }),
    rpcCall("status-after", "status", {}),
  ];

  const responses = await sendJsonLines(server, requests, "\r\n");
  assert.deepEqual(
    responses.map((r) => r.id),
    requests.map((r) => r.id),
  );

  const byId = new Map(responses.map((r) => [r.id, r]));

  assert.equal(byId.get("bad-missing").result.isError, true);
  assert.match(
    byId.get("bad-missing").result.content[0].text,
    /Missing required argument: query/,
  );

  assert.equal(byId.get("bad-query").result.isError, true);
  assert.match(
    byId.get("bad-query").result.content[0].text,
    /query must be a string/,
  );

  assert.equal(byId.get("bad-type").result.isError, true);
  assert.match(
    byId.get("bad-type").result.content[0].text,
    /type must be skill, tool or belt/,
  );

  assert.equal(byId.get("bad-extra").result.isError, true);
  assert.match(
    byId.get("bad-extra").result.content[0].text,
    /Unknown argument: approved/,
  );

  assert.equal(byId.get("good-after").result.isError, undefined);
  assert.equal(byId.get("good-after").result.content[0].text, "ok: lint");

  assert.deepEqual(backend.searchCalls, [
    { query: "lint", use_case: "ci check" },
  ]);
  assert.equal(
    byId.get("status-after").result.content[0].text,
    `Loaded: nothing\nOwn tools: ${ownToolTokens(false)} tokens`,
  );
  assert.deepEqual(backend.loadCalls, []);
});

test("serve decodes chunked CRLF JSON lines for multilingual search requests", async (t) => {
  const root = await makeTempDir(t, "server-search-chunked-");
  const backend = createMemoryBackend((args) => `found:${args.query}`);
  const server = await createServer({
    backend: backend.value,
    root,
    sessionId: "search-chunked-session",
  });

  const line = `${JSON.stringify(
    rpcCall("chunk-1", "search", {
      query: "búsqueda 日本語",
      category: "writing",
    }),
  )}\r\n`;
  const mid = Math.floor(line.length / 2);
  const chunks = [line.slice(0, mid), line.slice(mid)];

  const outputs = [];
  await serve(server, chunks, {
    write(out) {
      outputs.push(JSON.parse(out));
    },
  });

  assert.equal(outputs.length, 1);
  assert.equal(outputs[0].id, "chunk-1");
  assert.equal(outputs[0].result.isError, undefined);
  assert.equal(outputs[0].result.content[0].text, "found:búsqueda 日本語");
  assert.deepEqual(backend.searchCalls, [
    { query: "búsqueda 日本語", category: "writing" },
  ]);
  assert.deepEqual(backend.loadCalls, []);
});
