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
import {
  loadDescription,
  searchDescription,
  serverInstructions,
} from "../packages/server/src/search-guidance.ts";
import { openSession } from "../packages/server/src/session-state.ts";

const toolA = {
  kind: "tool",
  server: "alpha",
  name: "format_doc",
  shown: "tool format_doc(text): Formats a document",
};
const toolB = {
  kind: "tool",
  server: "alpha",
  name: "check_links",
  shown: "tool check_links(text): Checks links",
};
const skillA = {
  kind: "skill",
  name: "plain-style",
  shown: "skill plain-style: Plain writing",
};

function makeBackend(overrides = {}) {
  const calls = [];
  const unloaded = [];
  return {
    calls,
    unloaded,
    value: {
      async search(a) {
        calls.push(["search", a]);
        return "found";
      },
      async load(name, options) {
        calls.push(["load", name, options]);
        if (name === "pack") {
          return { status: "loaded", items: [toolA, toolB, skillA] };
        }
        if (name === "other") {
          return { status: "loaded", items: [toolA] };
        }
        if (name === "single") {
          return { status: "loaded", items: [toolB] };
        }
        if (name === "broken") {
          throw new Error("boom");
        }
        return { status: "loaded", items: [toolA] };
      },
      async unload(items) {
        unloaded.push(items);
      },
      async runTool(server, name, args) {
        calls.push(["runTool", server, name, args]);
        return {
          content: [{ type: "text", text: `${server}/${name}` }],
        };
      },
      async readSkill(name, file) {
        calls.push(["readSkill", name, file]);
        return "Full skill instructions.";
      },
      async status(state) {
        return `Loaded: ${Object.keys(state.loads).join(", ") || "nothing"}`;
      },
      ...overrides,
    },
  };
}

async function setup(t, sessionId = "s1", options = {}) {
  const rawRoot = await mkdtemp(join(tmpdir(), "mcp-loads-"));
  const root = await realpath(rawRoot);
  t.after(() => rm(root, { recursive: true, force: true }));
  const b = makeBackend(options.backend);
  const server = await createServer({
    backend: b.value,
    root,
    sessionId,
    pinned: options.pinned,
    codeMode: options.codeMode,
  });
  const handle = (message) => server.handle(message);
  const callTool = async (name, args = {}) =>
    (
      await handle({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      })
    ).result;
  const callText = async (name, args = {}) =>
    (await callTool(name, args)).content[0].text;
  const callJson = async (name, args = {}) =>
    JSON.parse(await callText(name, args));
  return { root, b, server, handle, callTool, callText, callJson };
}

test("one item leaves a loaded belt while the rest run and unloaded item is refused", async (t) => {
  const { b, callJson, callTool, callText } = await setup(t);
  await callText("load", { name: "pack" });

  const unloaded = await callJson("unload", { name: "alpha/format_doc" });
  assert.equal(unloaded.unloaded, "alpha/format_doc");
  assert.deepEqual(unloaded.stillLoaded, ["alpha/check_links", "plain-style"]);
  assert.deepEqual(unloaded.sharedKept, []);
  assert.deepEqual(b.unloaded, [[toolA]]);

  const refused = await callTool("run_tool", {
    name: "alpha/format_doc",
    arguments: {},
  });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /not loaded/);

  const stillWorks = await callTool("run_tool", {
    name: "alpha/check_links",
    arguments: {},
  });
  assert.equal(stillWorks.isError, undefined);
  assert.equal(stillWorks.content[0].text, "alpha/check_links");

  const skillText = await callText("read_skill", { name: "plain-style" });
  assert.equal(skillText, "Full skill instructions.");
});

test("load one item by name and user load passes no automatic cause", async (t) => {
  const { b, callJson } = await setup(t);
  const loaded = await callJson("load", { name: "single" });
  assert.equal(loaded.status, "loaded");
  assert.deepEqual(
    loaded.items.map((item) => item.name),
    ["alpha/check_links"],
  );
  assert.equal(b.calls.length, 1);
  assert.deepEqual(b.calls[0], ["load", "single", undefined]);
});

test("leftovers are named and still counted without touching inContext or contextParts", async (t) => {
  const { root, callText, callJson } = await setup(t);
  await callText("load", { name: "pack" });
  await callText("read_skill", { name: "plain-style" });

  const before = (await openSession(root, "s1")).state;
  const beforeContext = structuredClone(before.inContext);
  const beforeParts = structuredClone(before.contextParts);

  const unloaded = await callJson("unload", { name: "plain-style" });
  assert.deepEqual(
    unloaded.staysInContext.map((entry) => entry.name),
    ["plain-style"],
  );
  assert.equal(
    unloaded.staysInContext[0].tokens,
    beforeContext["skill:plain-style"].tokens,
  );
  assert.match(unloaded.message, /plain-style/);

  const after = (await openSession(root, "s1")).state;
  assert.deepEqual(after.inContext, beforeContext);
  assert.deepEqual(after.contextParts, beforeParts);
});

test("shared item is kept and not passed to backend.unload", async (t) => {
  const { b, callJson, callTool, callText } = await setup(t);
  await callText("load", { name: "pack" });
  await callText("load", { name: "other" });

  const unloaded = await callJson("unload", { name: "pack" });
  assert.deepEqual(unloaded.sharedKept, ["alpha/format_doc"]);
  assert.deepEqual(unloaded.stillLoaded, ["alpha/format_doc"]);
  assert.deepEqual(b.unloaded, [[toolB, skillA]]);

  const ok = await callTool("run_tool", {
    name: "alpha/format_doc",
    arguments: {},
  });
  assert.equal(ok.isError, undefined);
});

test("items stay unloaded and message notes cleanup failure when backend.unload throws", async (t) => {
  const { callJson, callTool, callText } = await setup(t, "cleanup", {
    backend: {
      async unload() {
        throw new Error("disconnect failed");
      },
    },
  });
  await callText("load", { name: "single" });

  const unloaded = await callJson("unload", { name: "single" });
  assert.match(unloaded.message, /cleanup failed/i);
  assert.match(unloaded.message, /disconnect failed/);

  const refused = await callTool("run_tool", {
    name: "alpha/check_links",
    arguments: {},
  });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /not loaded/);
});

test("unload does not call backend.unload when nothing is removed", async (t) => {
  const { b, callJson } = await setup(t);
  const unloaded = await callJson("unload", {});
  assert.equal(unloaded.unloaded, "all");
  assert.deepEqual(b.unloaded, []);
});

test("pinned belt is ready before the first request and uses automatic cause", async (t) => {
  const { b, handle, callTool, root } = await setup(t, "pinned-ok", {
    pinned: { belts: ["pack"] },
  });
  assert.equal(b.calls[0][0], "load");
  assert.equal(b.calls[0][1], "pack");
  assert.equal(b.calls[0][2]?.cause, "automatic");
  assert.ok(b.calls[0][2]?.signal instanceof AbortSignal);

  const run = await callTool("run_tool", {
    name: "alpha/format_doc",
    arguments: {},
  });
  assert.equal(run.isError, undefined);
  assert.equal(run.content[0].text, "alpha/format_doc");

  const init = await handle({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {},
  });
  assert.ok(init.result.instructions.length <= 250);
  assert.match(init.result.instructions, /alpha\/format_doc/);

  const state = (await openSession(root, "pinned-ok")).state;
  assert.equal(state.inContext["tool:alpha/format_doc"], undefined);
  assert.ok(state.inContext["skill:plain-style"]);
});

test("unloading a pinned tool belt does not claim its definition stayed in context", async (t) => {
  const { callJson, root } = await setup(t, "pinned-tool-unload", {
    pinned: { belts: ["pack"] },
  });
  const state = (await openSession(root, "pinned-tool-unload")).state;
  assert.ok(state.loads.pack.some((item) => item.kind === "tool"));
  assert.equal(state.inContext["tool:alpha/format_doc"], undefined);

  const unloaded = await callJson("unload", { name: "pack" });
  assert.doesNotMatch(unloaded.message, /alpha\/format_doc/);
  assert.deepEqual(
    unloaded.staysInContext.map((item) => item.name),
    ["plain-style"],
  );
});

test("pinned tool names never cut the server guidance", async (t) => {
  const longTools = Array.from({ length: 3 }, (_, index) => ({
    kind: "tool",
    server: "docs-kit",
    name: `export_section_${index}_as_markdown`,
    shown: `tool export_section_${index}_as_markdown: exports a section`,
  }));
  const { handle } = await setup(t, "pinned-long-tools", {
    pinned: { belts: ["docs-kit"] },
    backend: {
      async load() {
        return { status: "loaded", items: longTools };
      },
    },
  });

  const init = await handle({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {},
  });
  assert.ok(init.result.instructions.startsWith(serverInstructions));
  assert.ok(init.result.instructions.length <= 250);
});

test("normal mode keeps six fixed tools and does not promise a pinned tool definition route", async (t) => {
  const { handle } = await setup(t, "pinned-definitions", {
    pinned: { belts: ["pack"] },
    backend: {
      async load() {
        return { status: "loaded", items: [toolA] };
      },
    },
  });

  const listed = await handle({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/list",
  });
  assert.deepEqual(
    listed.result.tools.map((tool) => tool.name),
    ["search", "load", "unload", "run_tool", "read_skill", "status"],
  );
  const init = await handle({
    jsonrpc: "2.0",
    id: 2,
    method: "initialize",
    params: {},
  });
  assert.match(
    init.result.instructions,
    /Pinned tools; definitions unavailable in normal mode: alpha\/format_doc/,
  );
  assert.doesNotMatch(
    init.result.instructions,
    /Search and load for tool definitions/,
  );
  assert.ok(init.result.instructions.length <= 250);
});

test("pinned definitions remain reachable when manual loads require a search result", async (t) => {
  const searched = new Set();
  const loadAttempts = [];
  const { callJson, callText } = await setup(t, "pinned-search-gate", {
    pinned: { belts: ["pack"] },
    backend: {
      async search(args) {
        searched.add(args.query);
        return "found alpha/format_doc";
      },
      async load(name, options) {
        loadAttempts.push([name, options]);
        if (options?.cause === "automatic") {
          return { status: "loaded", items: [toolA] };
        }
        if (!searched.has(name)) {
          return { status: "refused", message: "Search before loading." };
        }
        return { status: "loaded", items: [toolA] };
      },
    },
  });

  const guidance = await callText("search", { query: "alpha/format_doc" });
  assert.match(guidance, /alpha\/format_doc/);
  const loaded = await callJson("load", { name: "alpha/format_doc" });
  assert.equal(loaded.status, "loaded");
  assert.equal(loaded.items[0].shown, toolA.shown);
  assert.deepEqual(
    loadAttempts.map(([name]) => name),
    ["pack", "alpha/format_doc"],
  );
});

test("failed pin never breaks createServer and is named in instructions", async (t) => {
  const { handle } = await setup(t, "pinned-fail", {
    pinned: { belts: ["broken", "single"] },
  });
  const init = await handle({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {},
  });
  assert.ok(init.result.instructions.length <= 250);
  assert.match(init.result.instructions, /broken \(failed\)/);
  assert.match(init.result.instructions, /alpha\/check_links/);
});

test("search guidance texts and optional string fields task and use_case are wired", async (t) => {
  const { b, handle, callTool, callText } = await setup(t);
  const init = await handle({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {},
  });
  assert.equal(init.result.instructions, serverInstructions);
  assert.ok(ownToolTokens(false) > 0);

  const tools = fixedTools(false);
  const searchTool = tools.find((tool) => tool.name === "search");
  const loadTool = tools.find((tool) => tool.name === "load");
  assert.equal(searchTool.description, searchDescription);
  assert.equal(loadTool.description, loadDescription);
  assert.equal(searchTool.inputSchema.properties.task.type, "string");
  assert.equal(searchTool.inputSchema.properties.use_case.type, "string");

  assert.equal(
    await callText("search", {
      query: "docs",
      task: "release notes",
      use_case: "team style",
    }),
    "found",
  );
  assert.deepEqual(b.calls[0], [
    "search",
    { query: "docs", task: "release notes", use_case: "team style" },
  ]);

  const badTask = await callTool("search", { query: "docs", task: 42 });
  assert.equal(badTask.isError, true);
  assert.match(badTask.content[0].text, /task must be a string/);

  const badUseCase = await callTool("search", { query: "docs", use_case: [] });
  assert.equal(badUseCase.isError, true);
  assert.match(badUseCase.content[0].text, /use_case must be a string/);
});
