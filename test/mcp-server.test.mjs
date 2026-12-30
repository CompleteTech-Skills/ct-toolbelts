import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createServer,
  fixedTools,
  ownToolTokens,
  serve,
} from "../packages/server/src/mcp-server.ts";

const itemTool = {
  kind: "tool",
  name: "format_doc",
  shown: "tool format_doc(text): Formats a document",
};
const itemSkill = {
  kind: "skill",
  name: "plain-style",
  shown: "skill plain-style: Plain writing",
};
function backend(overrides = {}) {
  const calls = [];
  return {
    calls,
    value: {
      async search(a) {
        calls.push(["search", a]);
        return "found";
      },
      async load(name) {
        calls.push(["load", name]);
        return {
          status: "loaded",
          items:
            name === "pack"
              ? [itemTool, itemSkill]
              : name === "other"
                ? [
                    {
                      kind: "tool",
                      name: "other_tool",
                      shown: "tool other_tool()",
                    },
                  ]
                : [itemTool],
        };
      },
      async runTool(name, args) {
        calls.push(["runTool", name, args]);
        return { output: "unchanged", count: 2 };
      },
      async readSkill(name, file) {
        calls.push(["readSkill", name, file]);
        return "Full skill instructions.";
      },
      async status(state) {
        return `Loaded: ${Object.keys(state.loads).join(", ") || "nothing"}`;
      },
      async lookUpTool(a) {
        return a;
      },
      async runScript(a) {
        return a;
      },
      ...overrides,
    },
  };
}
async function setup(t, sessionId = "one", extra = {}) {
  const root = await mkdtemp(join(tmpdir(), "mcp-session-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const b = backend();
  const server = await createServer({
    backend: b.value,
    root,
    sessionId,
    ...extra,
  });
  const request = (name, args = {}) =>
    server.handle({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    });
  const result = async (name, args) => (await request(name, args)).result;
  const text = async (name, args) => (await result(name, args)).content[0].text;
  return { root, b, server, request, result, text };
}

test("tool list stays fixed, code mode adds only its two tools, and instructions fit", async (t) => {
  const { server, text } = await setup(t);
  const before = (
    await server.handle({ jsonrpc: "2.0", id: 1, method: "tools/list" })
  ).result.tools;
  await text("load", { name: "pack" });
  const after = (
    await server.handle({ jsonrpc: "2.0", id: 2, method: "tools/list" })
  ).result.tools;
  assert.deepEqual(after, before);
  assert.deepEqual(
    before.map((tool) => tool.name),
    ["search", "load", "unload", "run_tool", "read_skill", "status"],
  );
  assert.deepEqual(
    fixedTools(true)
      .map((tool) => tool.name)
      .slice(-2),
    ["look_up_tool", "run_script"],
  );
  const init = await server.handle({
    jsonrpc: "2.0",
    id: 3,
    method: "initialize",
    params: {},
  });
  assert.equal(init.result.capabilities.tools.listChanged, false);
  assert.ok(init.result.instructions.length <= 250);
  assert.ok(ownToolTokens(true) > ownToolTokens(false));
});

test("refuses un-loaded calls and unknown or incorrectly typed arguments before backend calls", async (t) => {
  const { text, b } = await setup(t);
  assert.match(
    await text("run_tool", { name: "format_doc", arguments: {} }),
    /not loaded/,
  );
  assert.match(await text("read_skill", { name: "plain-style" }), /not loaded/);
  assert.match(
    await text("load", { name: "pack", approved: true }),
    /Unknown argument: approved/,
  );
  assert.match(await text("search", { query: 8 }), /query must be a string/);
  assert.match(await text("approve", {}), /Unknown tool/);
  await text("load", { name: "pack" });
  assert.match(
    await text("run_tool", {
      name: "format_doc",
      arguments: {},
      approved: true,
    }),
    /Unknown argument: approved/,
  );
  assert.deepEqual(
    b.calls.filter(([name]) => name === "runTool"),
    [],
  );
  assert.equal(
    (await (await setup(t, "unrelated")).text("status")).startsWith(
      "Loaded: nothing",
    ),
    true,
  );
});

test("only loaded results update session state; shared items remain loaded", async (t) => {
  const b = backend({
    async load(name) {
      return name === "wait"
        ? { status: "waiting", message: "pending" }
        : { status: "loaded", items: [itemTool] };
    },
  });
  const root = await mkdtemp(join(tmpdir(), "mcp-session-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const server = await createServer({
    backend: b.value,
    root,
    sessionId: "shared",
  });
  const call = (name, args = {}) =>
    server.handle({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    });
  await call("load", { name: "wait" });
  assert.match(
    (await call("run_tool", { name: "format_doc", arguments: {} })).result
      .content[0].text,
    /not loaded/,
  );
  await call("load", { name: "first" });
  await call("load", { name: "second" });
  await call("unload", { name: "first" });
  assert.deepEqual(
    (
      await server.handle({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "run_tool",
          arguments: { name: "format_doc", arguments: {} },
        },
      })
    ).result.structuredContent,
    { output: "unchanged", count: 2 },
  );
  const again = await createServer({
    backend: b.value,
    root,
    sessionId: "shared",
  });
  assert.match(
    (
      await again.handle({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "status", arguments: {} },
      })
    ).result.content[0].text,
    /second/,
  );
  assert.match(
    (
      await again.handle({
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: { name: "status", arguments: {} },
      })
    ).result.content[0].text,
    new RegExp(`Own tools: ${ownToolTokens(false)} tokens`),
  );
  const isolated = await createServer({
    backend: b.value,
    root,
    sessionId: "other",
  });
  assert.match(
    (
      await isolated.handle({
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "status", arguments: {} },
      })
    ).result.content[0].text,
    /Loaded: nothing/,
  );
});

test("run_tool alias needs one loaded candidate and returns backend result unchanged", async (t) => {
  const { text, result } = await setup(t);
  await text("load", { name: "pack" });
  assert.deepEqual(
    (await result("run_tool", { name: "tool", arguments: { x: 1 } }))
      .structuredContent,
    { output: "unchanged", count: 2 },
  );
  await text("load", { name: "other" });
  assert.match(
    await text("run_tool", { name: "tool", arguments: {} }),
    /candidates: format_doc/,
  );
});

test("read_skill updates context size only when no file is requested", async (t) => {
  const { text, root } = await setup(t);
  await text("load", { name: "pack" });
  await text("read_skill", { name: "plain-style", file: "extra.md" });
  await text("read_skill", { name: "plain-style" });
  const { openSession } =
    await import("../packages/server/src/session-state.ts");
  const state = (await openSession(root, "one")).state;
  assert.ok(state.inContext["skill:plain-style"].tokens > 1);
});

test("damaged state throws and JSON lines report parse errors", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "mcp-session-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { createHash } = await import("node:crypto");
  const path = join(
    root,
    `${createHash("sha256").update("broken").digest("hex")}.json`,
  );
  await writeFile(path, "not json");
  await assert.rejects(() =>
    createServer({ backend: backend().value, root, sessionId: "broken" }),
  );
  const outputs = [];
  await serve(
    {
      async handle(message) {
        return { message };
      },
    },
    ["{bad", JSON.stringify({ id: 9 })],
    {
      write(line) {
        outputs.push(JSON.parse(line));
      },
    },
  );
  assert.equal(outputs[0].error.code, -32700);
  assert.equal(outputs[1].message.id, 9);
});

test("concurrent messages are handled one at a time", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "mcp-session-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let active = 0;
  let maximum = 0;
  const b = backend({
    async search() {
      active += 1;
      maximum = Math.max(maximum, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
      return "done";
    },
  });
  const server = await createServer({
    backend: b.value,
    root,
    sessionId: "queue",
  });
  const message = (id) => ({
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name: "search", arguments: { query: "test" } },
  });
  const responses = await Promise.all([
    server.handle(message(1)),
    server.handle(message(2)),
  ]);
  assert.deepEqual(
    responses.map((response) => response.id),
    [1, 2],
  );
  assert.equal(maximum, 1);
});
