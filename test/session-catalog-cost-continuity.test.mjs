import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createServer,
  fixedTools,
  ownToolTokens,
} from "../packages/server/src/mcp-server.ts";
import { serverInstructions } from "../packages/server/src/search-guidance.ts";

const items = {
  "mixed-load": [
    {
      kind: "skill",
      name: "synthetic-guide",
      shown: `skill synthetic-guide: ${"s".repeat(481)}`,
    },
    {
      kind: "tool",
      server: "synthetic",
      name: "inspect",
      shown: `tool synthetic/inspect: ${"t".repeat(317)}`,
    },
  ],
  "extra-load": [
    {
      kind: "skill",
      name: "extra-guide",
      shown: `skill extra-guide: ${"e".repeat(223)}`,
    },
  ],
};

function backend() {
  return {
    async search() {
      return "synthetic results";
    },
    async load(name) {
      return { status: "loaded", items: items[name] ?? [] };
    },
    async unload() {},
    async runTool(server, name) {
      return { content: [{ type: "text", text: `${server}/${name}` }] };
    },
    async readSkill(name) {
      return `${name}: ${"r".repeat(509)}`;
    },
    async status(state) {
      const loaded = Object.keys(state.loads).join(", ") || "nothing";
      const context = Object.values(state.inContext)
        .map(({ name, tokens }) => `${name} (${tokens} tokens)`)
        .join(", ");
      return `Loaded: ${loaded}\nIn context: ${context || "nothing"}`;
    },
  };
}

async function request(server, method, params = {}) {
  const response = await server.handle({
    jsonrpc: "2.0",
    id: 1,
    method,
    params,
  });
  assert.ok(response?.result, `missing result for ${method}`);
  return response.result;
}

async function call(server, name, args = {}) {
  const result = await request(server, "tools/call", {
    name,
    arguments: args,
  });
  assert.equal(result.isError, undefined, result.content?.[0]?.text);
  return result.content[0].text;
}

test("inventory changes do not change the server's own context cost", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "catalog-cost-")));
  t.after(() => rm(root, { recursive: true, force: true }));

  const defaultTools = fixedTools(false);
  const initial = await createServer({
    backend: backend(),
    root,
    sessionId: "changing-session",
  });
  const empty = await createServer({
    backend: backend(),
    root,
    sessionId: "empty-session",
  });

  const serializedFixedContext = JSON.stringify({
    tools: defaultTools,
    instructions: serverInstructions,
  });
  const characters = [...serializedFixedContext].length;
  const independentlyEstimatedCost = Math.ceil(characters / 4);
  assert.equal(independentlyEstimatedCost, ownToolTokens(false));

  async function snapshot(server) {
    const initialized = await request(server, "initialize", {});
    const definitions = await request(server, "tools/list");
    const status = await call(server, "status");
    assert.equal(initialized.instructions, serverInstructions);
    assert.deepEqual(definitions.tools, defaultTools);
    assert.match(
      status,
      new RegExp(`Own tools: ${independentlyEstimatedCost} tokens$`),
    );
    return {
      instructions: initialized.instructions,
      definitions: definitions.tools,
      statusCost: status.match(/Own tools: (\d+) tokens$/)?.[1],
    };
  }

  const baseline = await snapshot(initial);
  const emptyBaseline = await snapshot(empty);
  assert.deepEqual(emptyBaseline, baseline);

  await call(initial, "load", { name: "mixed-load" });
  const mixed = await snapshot(initial);
  assert.deepEqual(mixed, baseline);
  assert.match(await call(initial, "status"), /synthetic-guide/);
  assert.match(await call(initial, "status"), /synthetic\/inspect/);
  assert.deepEqual(await snapshot(empty), emptyBaseline);

  await call(initial, "load", { name: "extra-load" });
  const partialUnload = JSON.parse(
    await call(initial, "unload", { name: "mixed-load" }),
  );
  assert.deepEqual(partialUnload.loads, {
    "extra-load": items["extra-load"],
  });
  assert.deepEqual(await snapshot(initial), baseline);
  assert.deepEqual(await snapshot(empty), emptyBaseline);

  const restarted = await createServer({
    backend: backend(),
    root,
    sessionId: "changing-session",
  });
  assert.deepEqual(await snapshot(restarted), baseline);
  assert.match(await call(restarted, "status"), /extra-guide/);
  assert.deepEqual(await snapshot(empty), emptyBaseline);

  const finalUnload = JSON.parse(await call(restarted, "unload"));
  assert.equal(finalUnload.unloaded, "all");
  assert.deepEqual(finalUnload.loads, {});
  assert.deepEqual(await snapshot(restarted), baseline);
  assert.deepEqual(await snapshot(empty), emptyBaseline);
});
