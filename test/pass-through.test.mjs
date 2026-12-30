import test from "node:test";
import assert from "node:assert/strict";
import { connectMcp, McpError } from "../packages/server/src/mcp-client.ts";
import {
  createPassThrough,
  serverFromAddress,
  serversFromConfig,
} from "../packages/server/src/pass-through.ts";
import { toolFingerprint } from "../packages/core/src/tool-fingerprint.ts";

function fakeTransport(handler) {
  const listeners = [];
  const sent = [];
  return {
    sent,
    emit(message) {
      for (const listener of listeners) listener(message);
    },
    onMessage(listener) {
      listeners.push(listener);
    },
    async send(message) {
      sent.push(message);
      await handler(message, this);
    },
    async close() {},
  };
}

function rpcTransport(handler) {
  return fakeTransport(async (message, transport) => {
    if (message.id === undefined) return;
    const result = await handler(message, transport);
    if (result !== "timeout") {
      transport.emit(
        result?.error
          ? { jsonrpc: "2.0", id: message.id, error: result.error }
          : { jsonrpc: "2.0", id: message.id, result: result ?? {} },
      );
    }
  });
}

const tool = (
  name,
  description = "Do work",
  inputSchema = {
    type: "object",
    properties: { value: { type: "string" } },
    required: ["value"],
  },
) => ({ name, description, inputSchema });

test("MCP connection initializes, pages tools, responds to ping and rejects JSON-RPC errors unchanged", async () => {
  const transport = rpcTransport(async (message, t) => {
    if (message.method === "initialize")
      return {
        protocolVersion: "2025-11-25",
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: "fake", version: "1" },
      };
    if (message.method === "tools/list" && !message.params?.cursor)
      return { tools: [tool("one")], nextCursor: "next" };
    if (message.method === "tools/list") return { tools: [tool("two")] };
    if (message.method === "tools/call" && message.params?.name === "broken")
      return { error: { code: -32001, message: "no", data: { why: "test" } } };
    if (message.method === "tools/call")
      return { content: [{ type: "text", text: "done" }] };
  });
  const connection = await connectMcp(transport, { timeoutMs: 100 });
  assert.deepEqual(
    (await connection.listTools()).map((item) => item.name),
    ["one", "two"],
  );
  assert.deepEqual(await connection.callTool("one", { value: "x" }), {
    content: [{ type: "text", text: "done" }],
  });
  const changed = new Promise((resolve) => connection.onToolsChanged(resolve));
  transport.emit({
    jsonrpc: "2.0",
    method: "notifications/tools/list_changed",
  });
  await changed;
  transport.emit({ jsonrpc: "2.0", id: "ping-1", method: "ping" });
  assert.ok(
    transport.sent.some((message) => message.id === "ping-1" && message.result),
  );
  await assert.rejects(
    connection.callTool("broken", {}),
    (error) =>
      error instanceof McpError &&
      error.code === -32001 &&
      error.message === "no" &&
      error.data.why === "test",
  );
});

test("MCP connection refuses a repeated pagination cursor and times out", async () => {
  const repeated = await connectMcp(
    rpcTransport(async (message) => {
      if (message.method === "initialize")
        return {
          protocolVersion: "2025-11-25",
          capabilities: {},
          serverInfo: { name: "fake", version: "1" },
        };
      return { tools: [], nextCursor: "same" };
    }),
    { timeoutMs: 100 },
  );
  await assert.rejects(repeated.listTools(), /cursor/i);
  const stalled = await connectMcp(
    rpcTransport(async (message) =>
      message.method === "initialize"
        ? {
            protocolVersion: "2025-11-25",
            capabilities: {},
            serverInfo: { name: "fake", version: "1" },
          }
        : "timeout",
    ),
    { timeoutMs: 10 },
  );
  await assert.rejects(stalled.listTools(), /timed out/i);
});

test("config extraction returns only names and address validation requires credential-free HTTPS", () => {
  const secretConfig = {
    mcp_servers: {
      alpha: {
        url: "https://private.invalid",
        env: { TOKEN: "secret" },
        headers: { Authorization: "secret" },
        args: ["secret"],
      },
    },
  };
  assert.deepEqual(serversFromConfig("codex", secretConfig), [
    { name: "alpha", origin: "agent" },
  ]);
  for (const agent of ["claude-code", "antigravity", "pi"]) {
    assert.deepEqual(
      serversFromConfig(agent, {
        mcpServers: { alpha: { command: "secret" } },
      }),
      [{ name: "alpha", origin: "agent" }],
    );
  }
  assert.deepEqual(
    JSON.stringify(serversFromConfig("codex", secretConfig)).includes("secret"),
    false,
  );
  assert.deepEqual(serverFromAddress("remote", "https://example.test/mcp"), {
    name: "remote",
    origin: "address",
    url: "https://example.test/mcp",
  });
  assert.throws(
    () => serverFromAddress("remote", "http://example.test"),
    /HTTPS/i,
  );
  assert.throws(
    () => serverFromAddress("remote", "https://user:pass@example.test"),
    /credential/i,
  );
});

test("pass-through exposes only named, reviewed tools and separates same names by server", async () => {
  const definitions = {
    alpha: [tool("shared"), tool("hidden")],
    beta: [tool("shared")],
  };
  const calls = [];
  const connections = Object.fromEntries(
    Object.keys(definitions).map((server) => [
      server,
      {
        async listTools() {
          return definitions[server];
        },
        async callTool(name, args) {
          calls.push([server, name, args]);
          return { server, name, args };
        },
        onToolsChanged(callback) {
          this.changed = callback;
        },
        async close() {},
      },
    ]),
  );
  const pass = createPassThrough({
    connect: async (server) => connections[server],
    review: async () => "load",
    approve: async () => true,
  });
  const alphaFingerprint = await toolFingerprint(definitions.alpha[0]);
  const betaFingerprint = await toolFingerprint(definitions.beta[0]);
  const loaded = await pass.load("alpha", [
    { name: "shared", fingerprint: alphaFingerprint },
    { name: "absent", fingerprint: "sha256:no" },
  ]);
  await pass.load("beta", [{ name: "shared", fingerprint: betaFingerprint }]);
  assert.deepEqual(loaded.missing, ["absent"]);
  assert.deepEqual(
    loaded.items.map((item) => item.name),
    ["alpha/shared"],
  );
  assert.match(
    loaded.items[0].shown,
    /shared.*value.*string.*required.*Do work/s,
  );
  assert.deepEqual(await pass.run("beta/shared", { value: "b" }), {
    server: "beta",
    name: "shared",
    args: { value: "b" },
  });
  await assert.rejects(pass.run("alpha/hidden", {}), /not loaded/i);
  await assert.rejects(pass.run("alpha/absent", {}), /not loaded/i);
  assert.deepEqual(
    calls.map(([server]) => server),
    ["beta"],
  );
  pass.unload("beta/shared");
  await assert.rejects(pass.run("beta/shared", {}), /not loaded/i);
});

test("changed tools require review again and held or unapproved calls have no side effects", async () => {
  let definition = tool("write");
  let changed;
  let reviews = 0;
  let approvals = 0;
  let calls = 0;
  const connection = {
    async listTools() {
      return [definition];
    },
    async callTool() {
      calls += 1;
      return { ok: true };
    },
    onToolsChanged(callback) {
      changed = callback;
    },
    async close() {},
  };
  const pass = createPassThrough({
    connect: async () => connection,
    review: async () => (++reviews === 1 ? "load" : "hold"),
    approve: async () => (++approvals, false),
  });
  await pass.load("srv", [
    { name: "write", fingerprint: await toolFingerprint(definition) },
  ]);
  await assert.rejects(pass.run("srv/write", {}), /approval/i);
  assert.equal(calls, 0);
  definition = tool("write", "Changed description");
  changed();
  await assert.rejects(pass.run("srv/write", {}), /held|not loaded/i);
  assert.equal(calls, 0);
  const result = {
    isError: true,
    content: [{ type: "text", text: "server error" }],
  };
  connection.callTool = async () => result;
  const pass2 = createPassThrough({
    connect: async () => connection,
    review: async () => "load",
    approve: async () => true,
  });
  await pass2.load("srv", [
    { name: "write", fingerprint: await toolFingerprint(definition) },
  ]);
  assert.equal(await pass2.run("srv/write", {}), result);
});
