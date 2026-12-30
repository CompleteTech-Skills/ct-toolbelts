import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createServer } from "../packages/server/src/mcp-server.ts";

const itemTool = {
  kind: "tool",
  server: "synthetic",
  name: "echo",
  shown: "tool echo(value): Returns the supplied value",
};
const itemSkill = {
  kind: "skill",
  name: "synthetic-skill",
  shown: "skill synthetic-skill: Synthetic instructions",
};

async function harness(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "fixed-contract-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const calls = [];
  const server = await createServer({
    root,
    sessionId: "contract",
    backend: {
      async search(args) {
        calls.push(["search", args]);
        return "synthetic results";
      },
      async load(name) {
        calls.push(["load", name]);
        return { status: "loaded", items: [itemTool, itemSkill] };
      },
      async runTool(serverName, name, args) {
        calls.push(["runTool", serverName, name, args]);
        return { content: [{ type: "text", text: "synthetic response" }] };
      },
      async readSkill(name, file) {
        calls.push(["readSkill", name, file]);
        return "Synthetic instructions.";
      },
      async status() {
        calls.push(["status"]);
        return "Synthetic status.";
      },
    },
  });
  const listed = await server.handle({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/list",
  });
  return { server, calls, tools: listed.result.tools };
}

const exampleValue = (schema) => {
  if (schema.type === "string") return schema.enum?.[0] ?? "sample";
  if (schema.type === "object") return {};
  throw new Error(`No contract example for schema type ${schema.type}`);
};

const call = (server, name, args) =>
  server.handle({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name, arguments: args },
  });

const textOf = (response) => response.result.content[0].text;

test("ordinary tool schemas match accepted arguments and reject invalid calls without backend effects", async (t) => {
  const listed = await harness(t);
  assert.deepEqual(
    listed.tools.map(({ name }) => name),
    ["search", "load", "unload", "run_tool", "read_skill", "status"],
  );

  for (const tool of listed.tools) {
    await t.test(
      `${tool.name}: schema-required inputs are diagnosed`,
      async (t) => {
        for (const field of tool.inputSchema.required ?? []) {
          await t.test(`omitting ${field}`, async (t) => {
            const { server, calls } = await harness(t);
            const args = Object.fromEntries(
              Object.entries(tool.inputSchema.properties)
                .filter(([key]) => key !== field)
                .map(([key, schema]) => [key, exampleValue(schema)]),
            );
            const response = await call(server, tool.name, args);
            assert.equal(response.result.isError, true);
            assert.match(
              textOf(response),
              new RegExp(`Missing required argument: ${field}`),
            );
            assert.deepEqual(calls, []);
          });
        }
      },
    );

    await t.test(`${tool.name}: optional inputs can be omitted`, async (t) => {
      const { server, calls } = await harness(t);
      const args = Object.fromEntries(
        (tool.inputSchema.required ?? []).map((key) => [
          key,
          exampleValue(tool.inputSchema.properties[key]),
        ]),
      );
      if (tool.name === "run_tool") args.name = "synthetic/echo";
      if (tool.name === "read_skill") args.name = "synthetic-skill";
      if (tool.name === "load") args.name = "synthetic-skill";
      if (tool.name === "run_tool" || tool.name === "read_skill") {
        const loaded = await call(server, "load", { name: "synthetic-skill" });
        assert.equal(loaded.result.isError, undefined);
        calls.length = 0;
      }
      const response = await call(server, tool.name, args);
      assert.notEqual(response.result.isError, true, textOf(response));
      assert.ok(calls.length > 0 || tool.name === "unload");
    });

    await t.test(
      `${tool.name}: unexpected top-level tool arguments are refused`,
      async (t) => {
        const { server, calls } = await harness(t);
        const args = Object.fromEntries(
          (tool.inputSchema.required ?? []).map((key) => [
            key,
            exampleValue(tool.inputSchema.properties[key]),
          ]),
        );
        args.unexpected = "nope";
        const response = await call(server, tool.name, args);
        assert.equal(response.result.isError, true);
        assert.match(textOf(response), /Unknown argument: unexpected/);
        assert.deepEqual(calls, []);
      },
    );
  }

  const search = listed.tools.find(({ name }) => name === "search");
  const searchArgs = {
    query: "offline contract",
    category: "testing-and-quality",
    type: "skill",
    task: "validate inputs",
    use_case: "local server contract",
  };
  assert.deepEqual(
    Object.keys(searchArgs).sort(),
    Object.keys(search.inputSchema.properties).sort(),
  );
  const { server, calls } = await harness(t);
  const response = await call(server, "search", searchArgs);
  assert.equal(response.result.isError, undefined);
  assert.deepEqual(calls, [["search", searchArgs]]);

  const protocolField = await server.handle({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "search", query: "this is a protocol field" },
  });
  assert.equal(protocolField.error.code, -32602);
  assert.match(protocolField.error.message, /Unknown argument: query/);
  assert.deepEqual(calls, [["search", searchArgs]]);

  const second = await harness(t);
  await call(second.server, "load", { name: "synthetic-skill" });
  const delegated = await call(second.server, "run_tool", {
    name: "synthetic/echo",
    arguments: { customNestedInput: "accepted by the delegated tool" },
  });
  assert.equal(delegated.result.isError, undefined);
  assert.deepEqual(second.calls.at(-1), [
    "runTool",
    "synthetic",
    "echo",
    { customNestedInput: "accepted by the delegated tool" },
  ]);
});
