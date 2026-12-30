import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createServer, fixedTools } from "../packages/server/src/mcp-server.ts";
import { openSession } from "../packages/server/src/session-state.ts";

const alphaTool = {
  kind: "tool",
  server: "alpha",
  name: "format_doc",
  shown: "tool format_doc(text): Formats a document",
};
const betaTool = {
  kind: "tool",
  server: "beta",
  name: "format_doc",
  shown: "tool format_doc(text): Formats a document on beta",
};
const sampleSkill = {
  kind: "skill",
  name: "plain-style",
  shown: "skill plain-style: Plain writing",
};

function makeBackend() {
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
        if (name === "pack") {
          return {
            status: "loaded",
            items: [alphaTool, betaTool, sampleSkill],
          };
        }
        return { status: "loaded", items: [alphaTool] };
      },
      async unload(items) {
        calls.push(["unload", items]);
      },
      async runTool(server, name, args) {
        calls.push(["runTool", server, name, args]);
        return {
          content: [{ type: "text", text: `${server}/${name}` }],
          structuredContent: { server, name, args },
        };
      },
      async readSkill(name, file) {
        calls.push(["readSkill", name, file]);
        return `skill:${name}:${file ?? ""}`;
      },
      async status(state) {
        calls.push(["status", Object.keys(state.loads)]);
        return `Loaded: ${Object.keys(state.loads).join(", ") || "nothing"}`;
      },
      async lookUpTool(args) {
        return args;
      },
      async runScript(args) {
        return args;
      },
    },
  };
}

async function setup(t, sessionId = "names", extra = {}) {
  const temp = await realpath(tmpdir());
  const root = await mkdtemp(join(temp, "mcp-command-names-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const backend = makeBackend();
  const server = await createServer({
    backend: backend.value,
    root,
    sessionId,
    ...extra,
  });
  const handle = (message) => server.handle(message);
  const callTool = (name, args = {}) =>
    handle({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    });
  const state = async () => (await openSession(root, sessionId)).state;
  return { root, backend, server, handle, callTool, state };
}

const blankValues = ["", "   ", "\t\n", "\r\n", "\u00a0"];

test("advertised schemas align name constraints and preserve tool count, filters, and hints", async (t) => {
  const { handle } = await setup(t);
  const list = await handle({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/list",
  });
  const tools = list.result.tools;
  assert.deepEqual(
    tools.map((tool) => tool.name),
    ["search", "load", "unload", "run_tool", "read_skill", "status"],
  );
  assert.equal(fixedTools(false).length, 6);
  assert.equal(fixedTools(true).length, 8);

  const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
  for (const name of ["load", "unload", "run_tool", "read_skill"]) {
    const field = byName[name].inputSchema.properties.name;
    assert.equal(field.type, "string");
    assert.equal(field.minLength, 1);
    assert.equal(field.pattern, "\\S");
    const regex = new RegExp(field.pattern);
    for (const blank of blankValues) {
      assert.equal(
        regex.test(blank),
        false,
        `${name} schema rejects ${JSON.stringify(blank)}`,
      );
    }
    assert.equal(regex.test("alpha/format_doc"), true);
  }
  assert.deepEqual(byName.load.inputSchema.required, ["name"]);
  assert.equal(byName.unload.inputSchema.required, undefined);
  assert.deepEqual(byName.run_tool.inputSchema.required, ["name", "arguments"]);
  assert.deepEqual(byName.read_skill.inputSchema.required, ["name"]);

  assert.deepEqual(Object.keys(byName.search.inputSchema.properties).sort(), [
    "category",
    "query",
    "task",
    "type",
    "use_case",
  ]);
  assert.deepEqual(byName.search.inputSchema.properties.type.enum, [
    "skill",
    "tool",
    "belt",
  ]);

  assert.deepEqual(byName.search.annotations, { readOnlyHint: true });
  assert.deepEqual(byName.load.annotations, { destructiveHint: false });
  assert.deepEqual(byName.unload.annotations, { destructiveHint: false });
  assert.equal(byName.run_tool.annotations, undefined);
  assert.deepEqual(byName.read_skill.annotations, { readOnlyHint: true });
  assert.deepEqual(byName.status.annotations, { readOnlyHint: true });
});

test("rejects blank targets for load, read_skill, and run_tool without backend calls or state changes", async (t) => {
  const { backend, callTool, state } = await setup(t);
  await callTool("load", { name: "pack" });
  const before = await state();
  const callsBefore = backend.calls.length;

  await t.test("load rejects blank names", async () => {
    for (const value of blankValues) {
      const response = await callTool("load", { name: value });
      assert.equal(response.result.isError, true);
      assert.equal(
        response.result.content[0].text,
        "name must not be empty or whitespace",
      );
    }
  });

  await t.test("read_skill rejects blank names", async () => {
    for (const value of blankValues) {
      const response = await callTool("read_skill", { name: value });
      assert.equal(response.result.isError, true);
      assert.equal(
        response.result.content[0].text,
        "name must not be empty or whitespace",
      );
    }
  });

  await t.test("run_tool rejects blank names", async () => {
    for (const value of blankValues) {
      const response = await callTool("run_tool", {
        name: value,
        arguments: {},
      });
      assert.equal(response.result.isError, true);
      assert.equal(
        response.result.content[0].text,
        "name must not be empty or whitespace",
      );
    }
  });

  assert.equal(backend.calls.length, callsBefore);
  assert.deepEqual(await state(), before);
});

test("unload distinguishes omitted name from invalid or blank targets", async (t) => {
  const { backend, callTool, state } = await setup(t);
  await callTool("load", { name: "pack" });
  const before = await state();
  const callsBefore = backend.calls.length;

  for (const value of blankValues) {
    const response = await callTool("unload", { name: value });
    assert.equal(response.result.isError, true);
    assert.equal(
      response.result.content[0].text,
      "name must not be empty or whitespace",
    );
  }
  for (const value of [null, 42, false, {}]) {
    const response = await callTool("unload", { name: value });
    assert.equal(response.result.isError, true);
    assert.equal(response.result.content[0].text, "name must be a string");
  }

  assert.equal(backend.calls.length, callsBefore);
  assert.deepEqual(await state(), before);

  const unloadedAll = await callTool("unload", {});
  assert.equal(unloadedAll.result.isError, undefined);
  const payload = JSON.parse(unloadedAll.result.content[0].text);
  assert.equal(payload.unloaded, "all");
  assert.deepEqual(payload.loads, {});
  assert.deepEqual((await state()).loads, {});
  assert.equal(backend.calls.filter(([name]) => name === "unload").length, 1);
});

test("qualified tool names, skill names, search filters, and protocol results survive intact", async (t) => {
  const { backend, callTool } = await setup(t);
  const searchArgs = {
    query: "format",
    category: "docs",
    type: "tool",
    task: "write docs",
    use_case: "release notes",
  };
  const searchRes = await callTool("search", searchArgs);
  assert.equal(searchRes.result.isError, undefined);
  assert.deepEqual(backend.calls.at(-1), ["search", searchArgs]);

  await callTool("load", { name: "pack" });
  const runAlpha = await callTool("run_tool", {
    name: "alpha/format_doc",
    arguments: { text: "hello" },
  });
  assert.deepEqual(runAlpha.result, {
    content: [{ type: "text", text: "alpha/format_doc" }],
    structuredContent: {
      server: "alpha",
      name: "format_doc",
      args: { text: "hello" },
    },
  });

  const runBeta = await callTool("run_tool", {
    name: "beta/format_doc",
    arguments: { text: "world" },
  });
  assert.deepEqual(runBeta.result.structuredContent, {
    server: "beta",
    name: "format_doc",
    args: { text: "world" },
  });

  const skillRes = await callTool("read_skill", {
    name: "plain-style",
    file: "guide.md",
  });
  assert.equal(skillRes.result.content[0].text, "skill:plain-style:guide.md");
});
