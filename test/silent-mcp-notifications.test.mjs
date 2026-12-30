import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createServer,
  fixedTools,
  ownToolTokens,
  serve,
} from "../packages/server/src/mcp-server.ts";
import { openSession } from "../packages/server/src/session-state.ts";

const sampleTool = {
  kind: "tool",
  server: "alpha",
  name: "format_doc",
  shown: "tool format_doc(text): Formats a document",
};
const sampleSkill = {
  kind: "skill",
  name: "plain-style",
  shown: "skill plain-style: Plain writing",
};

function createSyntheticBackend() {
  const calls = [];
  return {
    calls,
    value: {
      async search(args) {
        calls.push(["search", args]);
        return "found";
      },
      async load(name) {
        calls.push(["load", name]);
        return {
          status: "loaded",
          items: [sampleTool, sampleSkill],
        };
      },
      async unload(items) {
        calls.push([
          "unload",
          items.map((item) =>
            item.kind === "tool" ? `${item.server}/${item.name}` : item.name,
          ),
        ]);
      },
      async runTool(server, name, args) {
        calls.push(["runTool", `${server}/${name}`, args]);
        return { content: [{ type: "text", text: "ok" }] };
      },
      async readSkill(name, file) {
        calls.push(["readSkill", name, file]);
        return "Synthetic skill instructions.";
      },
      async status(state) {
        const names = Object.keys(state.loads).sort();
        calls.push(["status", names]);
        return `Loaded: ${names.join(", ") || "nothing"}`;
      },
    },
  };
}

async function runServe(server, chunks) {
  const replies = [];
  const input = (async function* () {
    for (const chunk of chunks) yield chunk;
  })();
  await serve(server, input, {
    write(line) {
      replies.push(JSON.parse(line));
    },
  });
  return replies;
}

const line = (message) => `${JSON.stringify(message)}\n`;

test("routine MCP notifications stay silent with no spurious state changes across a six-tool conversation", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "silent-mcp-notifications-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const backend = createSyntheticBackend();
  const server = await createServer({
    backend: backend.value,
    root,
    sessionId: "silent-notifications",
    codeMode: false,
  });

  const messages = [
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "synthetic-client", version: "0.0.0" },
      },
    },
    // Consecutive routine notifications after initialize.
    { jsonrpc: "2.0", method: "notifications/initialized" },
    {
      jsonrpc: "2.0",
      method: "notifications/cancelled",
      params: { requestId: 99, reason: "no longer needed" },
    },
    { jsonrpc: "2.0", id: 2, method: "ping" },
    { jsonrpc: "2.0", id: 3, method: "tools/list" },
    // Consecutive routine notifications before load.
    {
      jsonrpc: "2.0",
      method: "notifications/progress",
      params: { progressToken: "tok-1", progress: 1, total: 2 },
    },
    { jsonrpc: "2.0", method: "notifications/roots/list_changed" },
    {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "load", arguments: { name: "sample-belt" } },
    },
    // Consecutive routine notifications while loaded.
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", method: "notifications/tools/list_changed" },
    { jsonrpc: "2.0", id: 5, method: "tools/list" },
    {
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: { name: "status", arguments: {} },
    },
    { jsonrpc: "2.0", id: 7, method: "ping" },
    {
      jsonrpc: "2.0",
      id: 8,
      method: "tools/call",
      params: { name: "unload", arguments: { name: "sample-belt" } },
    },
    { jsonrpc: "2.0", id: 9, method: "tools/list" },
    {
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: { name: "status", arguments: {} },
    },
  ];
  const trailingNotification = {
    jsonrpc: "2.0",
    method: "notifications/cancelled",
    params: { requestId: 100, reason: "end of stream" },
  };

  // End input with a notification that has no trailing newline.
  const chunks = [...messages.map(line), JSON.stringify(trailingNotification)];

  const replies = await runServe(server, chunks);

  assert.equal(replies.length, 10);
  assert.deepEqual(
    replies.map((reply) => reply.id),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
  );

  const byId = new Map(replies.map((reply) => [reply.id, reply]));

  const init = byId.get(1);
  assert.equal(init.result.capabilities.tools.listChanged, false);
  assert.ok(init.result.instructions.length <= 250);

  assert.deepEqual(byId.get(2).result, {});
  assert.deepEqual(byId.get(7).result, {});

  const expectedTools = fixedTools(false);
  const beforeTools = byId.get(3).result.tools;
  const duringTools = byId.get(5).result.tools;
  const afterTools = byId.get(9).result.tools;
  assert.deepEqual(beforeTools, expectedTools);
  assert.deepEqual(duringTools, expectedTools);
  assert.deepEqual(afterTools, expectedTools);
  assert.deepEqual(
    beforeTools.map((tool) => tool.name),
    ["search", "load", "unload", "run_tool", "read_skill", "status"],
  );

  const loadPayload = JSON.parse(byId.get(4).result.content[0].text);
  assert.equal(loadPayload.status, "loaded");
  assert.deepEqual(
    loadPayload.items.map((item) => item.name),
    ["alpha/format_doc", "plain-style"],
  );

  const duringStatus = byId.get(6).result.content[0].text;
  assert.match(duringStatus, /Loaded: sample-belt/);
  assert.match(
    duringStatus,
    new RegExp(`Own tools: ${ownToolTokens(false)} tokens`),
  );

  const unloadPayload = JSON.parse(byId.get(8).result.content[0].text);
  assert.equal(unloadPayload.unloaded, "sample-belt");
  assert.deepEqual(unloadPayload.loads, {});
  assert.deepEqual(unloadPayload.stillLoaded, []);

  const afterStatus = byId.get(10).result.content[0].text;
  assert.match(afterStatus, /Loaded: nothing/);

  assert.deepEqual(backend.calls, [
    ["load", "sample-belt"],
    ["status", ["sample-belt"]],
    ["unload", ["alpha/format_doc", "plain-style"]],
    ["status", []],
  ]);

  const session = await openSession(root, "silent-notifications");
  assert.deepEqual(session.state.loads, {});
});

test("notification-only CRLF stream produces zero replies, calls, or loads", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "silent-mcp-notifications-only-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const backend = createSyntheticBackend();
  const server = await createServer({
    backend: backend.value,
    root,
    sessionId: "notifications-only",
    codeMode: false,
  });

  const chunks = [
    `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\r\n`,
    "\r\n",
    `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/roots/list_changed" })}\r\n`,
    JSON.stringify({
      jsonrpc: "2.0",
      method: "notifications/cancelled",
      params: { requestId: 1 },
    }),
  ];

  const replies = await runServe(server, chunks);

  assert.deepEqual(replies, []);
  assert.deepEqual(backend.calls, []);
  const session = await openSession(root, "notifications-only");
  assert.deepEqual(session.state.loads, {});
  assert.deepEqual(session.state.inContext, {});
});
