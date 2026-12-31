import assert from "node:assert/strict";
import test from "node:test";
import { connectMcp, McpError } from "../packages/server/src/mcp-client.ts";
import { createPassThrough } from "../packages/server/src/pass-through.ts";
import { toolFingerprint } from "../packages/core/src/tool-fingerprint.ts";

const definition = (name, label) => ({
  name,
  description: `${label} description`,
  inputSchema: {
    type: "object",
    properties: { [label]: { type: "string", description: `${label} input` } },
    required: [label],
  },
});

function memoryTransport(handler) {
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
      if (message.id === undefined) return;
      const response = await handler(message);
      this.emit(
        response?.error
          ? { jsonrpc: "2.0", id: message.id, error: response.error }
          : { jsonrpc: "2.0", id: message.id, result: response ?? {} },
      );
    },
    async close() {},
  };
}

function page(tools, nextCursor) {
  return { tools, ...(nextCursor === undefined ? {} : { nextCursor }) };
}

test("pass-through tracks paginated tool relocation, retries listing, and preserves MCP errors", async () => {
  const first = definition("first_tool", "first");
  const second = definition("second_tool", "second");
  const movedFirst = definition("first_tool", "movedFirst");
  const movedSecond = definition("second_tool", "movedSecond");
  const spare = definition("spare_tool", "spare");
  let catalog = "initial";
  const calls = [];
  const reviewLog = [];
  const transport = memoryTransport(async (message) => {
    if (message.method === "initialize")
      return {
        protocolVersion: "2025-11-25",
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: "synthetic", version: "1" },
      };
    if (message.method === "tools/list") {
      const cursor = message.params?.cursor;
      if (catalog === "initial") {
        if (cursor === undefined) return page([first], "initial-page-two");
        if (cursor === "initial-page-two") return page([second]);
      }
      if (catalog === "relocated") {
        if (cursor === undefined)
          return page([movedSecond, spare], "relocated-page-two");
        if (cursor === "relocated-page-two") return page([movedFirst]);
      }
      throw new Error(`Unexpected tools/list cursor: ${String(cursor)}`);
    }
    if (message.method === "tools/call") {
      calls.push({ name: message.params.name, args: message.params.arguments });
      if (message.params.name === "second_tool")
        return {
          error: {
            code: -32042,
            message: "synthetic downstream failure",
            data: { reason: "fixture", retryable: true },
          },
        };
      return { content: [{ type: "text", text: "first result" }] };
    }
    throw new Error(`Unexpected MCP method: ${message.method}`);
  });
  const connection = await connectMcp(transport, { timeoutMs: 100 });
  const pass = createPassThrough({
    connect: async () => connection,
    review: async (server, tool, fingerprint) => {
      reviewLog.push({ server, name: tool.name, fingerprint });
      return "load";
    },
    approve: async () => true,
  });
  const selected = [
    { name: first.name, fingerprint: await toolFingerprint(first) },
    { name: second.name, fingerprint: await toolFingerprint(second) },
  ];

  const initial = await pass.load("catalog", selected);
  assert.deepEqual(
    initial.items.map(({ name }) => name),
    ["catalog/first_tool", "catalog/second_tool"],
  );
  assert.match(initial.items[0].shown, /first input/);
  assert.match(initial.items[1].shown, /second input/);
  assert.deepEqual(
    transport.sent
      .filter((message) => message.method === "tools/list")
      .slice(0, 2)
      .map((message) => message.params),
    [{}, { cursor: "initial-page-two" }],
  );

  catalog = "relocated";
  transport.emit({
    jsonrpc: "2.0",
    method: "notifications/tools/list_changed",
  });
  const refreshed = await pass.load("catalog", selected);
  assert.deepEqual(
    refreshed.items.map(({ name }) => name),
    ["catalog/first_tool", "catalog/second_tool"],
  );
  assert.match(refreshed.items[0].shown, /movedFirst input/);
  assert.match(refreshed.items[1].shown, /movedSecond input/);
  assert.deepEqual(
    await pass.run("catalog/first_tool", { movedFirst: "one" }),
    {
      content: [{ type: "text", text: "first result" }],
    },
  );
  await assert.rejects(
    pass.run("catalog/second_tool", { movedSecond: "two" }),
    (error) =>
      error instanceof McpError &&
      error.code === -32042 &&
      error.message === "synthetic downstream failure" &&
      error.data.reason === "fixture" &&
      error.data.retryable === true,
  );
  assert.deepEqual(calls, [
    { name: "first_tool", args: { movedFirst: "one" } },
    { name: "second_tool", args: { movedSecond: "two" } },
  ]);
  const listRequests = transport.sent.filter(
    (message) => message.method === "tools/list",
  );
  assert.ok(
    listRequests.some(
      (message) => message.params?.cursor === "relocated-page-two",
    ),
  );
  assert.ok(reviewLog.some((entry) => entry.name === "first_tool"));
  assert.ok(reviewLog.some((entry) => entry.name === "second_tool"));

  let failLaterPage = true;
  const retryTransport = memoryTransport(async (message) => {
    if (message.method === "initialize")
      return {
        protocolVersion: "2025-11-25",
        capabilities: {},
        serverInfo: { name: "retry-fixture", version: "1" },
      };
    if (message.method !== "tools/list") throw new Error("Unexpected method");
    const cursor = message.params?.cursor;
    if (cursor === undefined) return page([first], "retry-page-two");
    if (cursor === "retry-page-two" && failLaterPage) {
      failLaterPage = false;
      return {
        error: {
          code: -32050,
          message: "later page unavailable",
          data: { page: 2 },
        },
      };
    }
    if (cursor === "retry-page-two") return page([second]);
    throw new Error(`Retry did not restart at page one: ${String(cursor)}`);
  });
  const retryConnection = await connectMcp(retryTransport, { timeoutMs: 100 });
  await assert.rejects(
    retryConnection.listTools(),
    (error) =>
      error instanceof McpError &&
      error.code === -32050 &&
      error.message === "later page unavailable" &&
      error.data.page === 2,
  );
  assert.deepEqual(
    (await retryConnection.listTools()).map((tool) => tool.name),
    ["first_tool", "second_tool"],
  );
  assert.deepEqual(
    retryTransport.sent
      .filter((message) => message.method === "tools/list")
      .map((message) => message.params),
    [{}, { cursor: "retry-page-two" }, {}, { cursor: "retry-page-two" }],
  );
});
