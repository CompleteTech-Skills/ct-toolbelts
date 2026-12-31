import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { connectMcp } from "../packages/server/src/mcp-client.ts";
import { createServer, fixedTools } from "../packages/server/src/mcp-server.ts";
import { createPassThrough } from "../packages/server/src/pass-through.ts";

const toolDefinition = {
  name: "inspect",
  description: "Inspect a synthetic fixture",
  inputSchema: {
    type: "object",
    properties: { mode: { type: "string" }, nested: { type: "object" } },
    required: ["mode", "nested"],
    additionalProperties: false,
  },
};

const richResult = {
  content: [
    { type: "text", text: "first — café" },
    { type: "image", data: "YWxwaGE=", mimeType: "image/png" },
    { type: "text", text: "last\nblock" },
  ],
  structuredContent: { source: "alpha", order: [3, 1, 2] },
};

const reportedError = {
  isError: true,
  content: [
    { type: "text", text: "synthetic failure" },
    { type: "text", text: "details stay ordered" },
  ],
  structuredContent: { code: "FIXTURE_REJECTED", retryable: true },
};

const retryResult = {
  content: [{ type: "text", text: "retry succeeded" }],
  structuredContent: { source: "alpha", recovered: true },
};

const siblingResult = {
  content: [{ type: "text", text: "beta fixture" }],
  structuredContent: { source: "beta" },
};

function memoryConnection(server, calls) {
  const listeners = [];
  const transport = {
    async send(message) {
      if (message.id === undefined) return;
      let result;
      if (message.method === "initialize") {
        result = {
          protocolVersion: "2025-11-25",
          capabilities: {},
          serverInfo: { name: server, version: "1" },
        };
      } else if (message.method === "tools/list") {
        result = { tools: [toolDefinition] };
      } else if (message.method === "tools/call") {
        calls.push({
          server,
          name: message.params.name,
          arguments: structuredClone(message.params.arguments),
        });
        const mode = message.params.arguments.mode;
        const payload =
          server === "beta"
            ? siblingResult
            : mode === "rich"
              ? richResult
              : mode === "error"
                ? reportedError
                : retryResult;
        result = structuredClone(payload);
      } else {
        throw new Error(`Unexpected MCP method: ${message.method}`);
      }
      for (const listener of listeners)
        listener({ jsonrpc: "2.0", id: message.id, result });
    },
    onMessage(listener) {
      listeners.push(listener);
    },
    async close() {},
  };
  return connectMcp(transport, { timeoutMs: 100 });
}

test("named MCP tool results preserve payload through pass-through and fixed run_tool", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "pass-through-result-fidelity-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const calls = [];
  const reviews = [];
  const pass = createPassThrough({
    connect: (server) => memoryConnection(server, calls),
    review: async (server, tool, fingerprint) => {
      reviews.push({ server, name: tool.name, fingerprint });
      return "load";
    },
    approve: async () => true,
  });
  const args = {
    mode: "rich",
    nested: {
      text: 'quotes: "x"; slash: \\; newline:\n✓',
      values: [1, null, false],
    },
  };
  const toolItems = [];
  for (const server of ["alpha", "beta"]) {
    const loaded = await pass.load(server, [
      { name: "inspect", fingerprint: `fp-${server}` },
    ]);
    assert.equal(loaded.items.length, 1);
    toolItems.push({
      kind: "tool",
      server,
      name: "inspect",
      shown: loaded.items[0].shown,
    });
  }

  const backendCalls = [];
  const backend = {
    async search() {
      return "unused";
    },
    async load() {
      return { status: "loaded", items: toolItems };
    },
    async runTool(server, name, input) {
      backendCalls.push({ server, name, arguments: structuredClone(input) });
      return pass.run(`${server}/${name}`, input);
    },
    async readSkill() {
      return "unused";
    },
    async status() {
      return "loaded";
    },
  };
  const server = await createServer({
    backend,
    root,
    sessionId: "result-fidelity",
  });
  const initialize = await server.handle({
    jsonrpc: "2.0",
    id: "init",
    method: "initialize",
    params: {},
  });
  assert.equal(initialize.id, "init");
  const catalog = await server.handle({
    jsonrpc: "2.0",
    id: "catalog",
    method: "tools/list",
  });
  assert.deepEqual(catalog.result.tools, fixedTools(false));
  assert.equal(
    catalog.result.tools.some((entry) =>
      ["inspect", "alpha/inspect", "beta/inspect"].includes(entry.name),
    ),
    false,
  );

  const loaded = await server.handle({
    jsonrpc: "2.0",
    id: "load",
    method: "tools/call",
    params: { name: "load", arguments: { name: "synthetic-belt" } },
  });
  assert.equal(JSON.parse(loaded.result.content[0].text).items.length, 2);

  async function run(id, mode) {
    const payload = { ...args, mode };
    const outer = await server.handle({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: {
        name: "run_tool",
        arguments: { name: "alpha/inspect", arguments: payload },
      },
    });
    assert.equal(outer.id, id);
    assert.equal(outer.jsonrpc, "2.0");
    assert.deepEqual(
      outer.result,
      mode === "rich"
        ? richResult
        : mode === "error"
          ? reportedError
          : retryResult,
    );
    return outer.result;
  }

  assert.deepEqual(await pass.run("alpha/inspect", args), richResult);
  await run("run-rich", "rich");
  await run("run-error", "error");
  await run("run-retry", "retry");

  assert.deepEqual(backendCalls, [
    { server: "alpha", name: "inspect", arguments: { ...args, mode: "rich" } },
    { server: "alpha", name: "inspect", arguments: { ...args, mode: "error" } },
    { server: "alpha", name: "inspect", arguments: { ...args, mode: "retry" } },
  ]);
  assert.deepEqual(calls, [
    { server: "alpha", name: "inspect", arguments: args },
    { server: "alpha", name: "inspect", arguments: { ...args, mode: "rich" } },
    { server: "alpha", name: "inspect", arguments: { ...args, mode: "error" } },
    { server: "alpha", name: "inspect", arguments: { ...args, mode: "retry" } },
  ]);
  assert.equal(
    calls.some((call) => call.server === "beta"),
    false,
  );
  assert.ok(
    reviews.some(
      (entry) => entry.server === "alpha" && entry.name === "inspect",
    ),
  );
  assert.ok(
    reviews.some(
      (entry) => entry.server === "beta" && entry.name === "inspect",
    ),
  );
});
