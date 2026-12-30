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

const beltName = "same-name-belt";
const sessionA = "handoff-session-a";
const sessionB = "handoff-session-b";
const items = {
  a: [
    {
      kind: "tool",
      server: "alpha",
      name: "format_text",
      shown: "alpha formatter",
    },
    {
      kind: "skill",
      name: "alpha-style",
      shown: "alpha writing style",
    },
  ],
  b: [
    {
      kind: "tool",
      server: "beta",
      name: "check_links",
      shown: "beta link checker",
    },
    {
      kind: "skill",
      name: "beta-guide",
      shown: "beta link guidance",
    },
  ],
};

let nextId = 0;

async function send(server, method, params) {
  const id = `handoff-${++nextId}`;
  const message =
    params === undefined
      ? { jsonrpc: "2.0", id, method }
      : { jsonrpc: "2.0", id, method, params };
  const response = await server.handle(message);
  assert.ok(response);
  assert.equal(response.id, id);
  assert.equal(response.error, undefined);
  return response;
}

async function call(server, name, args = {}) {
  return send(server, "tools/call", { name, arguments: args });
}

function responseText(response) {
  return response.result.content[0].text;
}

function expectText(response, expected) {
  assert.equal(response.result.isError, undefined);
  assert.equal(responseText(response), expected);
}

function makeBackend(profile, records) {
  const backend = {
    async search(args) {
      records.push(["search", structuredClone(args)]);
      return `${profile}:search`;
    },
    async load(name, options) {
      records.push(["load", name, options]);
      assert.equal(name, beltName);
      return { status: "loaded", items: structuredClone(items[profile]) };
    },
    async unload(removed) {
      records.push(["unload", structuredClone(removed)]);
    },
    async runTool(server, name, args) {
      records.push(["runTool", server, name, structuredClone(args)]);
      return {
        content: [
          {
            type: "text",
            text: `${profile}:ran:${server}/${name}:${JSON.stringify(args)}`,
          },
        ],
      };
    },
    async readSkill(name, file) {
      records.push(["readSkill", name, file]);
      return `${profile}:read:${name}:${file ?? "<default>"}`;
    },
    async status(state) {
      const loadedNames = Object.keys(state.loads).sort();
      records.push(["status", structuredClone(state.loads)]);
      return `${profile}:status:${loadedNames.join(",") || "empty"}`;
    },
  };
  return backend;
}

test("fixed tool calls stay with their session across fresh backend handoffs", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "fixed-tools-backend-handoff-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const records = { a: [], b: [] };
  const open = async (profile, sessionId) => {
    const server = await createServer({
      backend: makeBackend(profile, records[profile]),
      root,
      sessionId,
      codeMode: false,
    });
    const listed = await send(server, "tools/list");
    assert.deepEqual(listed.result.tools, fixedTools(false));
    return server;
  };

  let a = await open("a", sessionA);
  let b = await open("b", sessionB);
  assert.equal(
    JSON.parse(responseText(await call(a, "load", { name: beltName }))).status,
    "loaded",
  );
  assert.equal(
    JSON.parse(responseText(await call(b, "load", { name: beltName }))).status,
    "loaded",
  );
  assert.deepEqual(records.a[0], ["load", beltName, undefined]);
  assert.deepEqual(records.b[0], ["load", beltName, undefined]);

  // New server handles and backend objects must recover each session separately.
  a = await open("a", sessionA);
  b = await open("b", sessionB);
  const statusText = (profile, loads) =>
    `${profile}:status:${loads}\nOwn tools: ${ownToolTokens(false)} tokens`;
  expectText(await call(a, "status"), statusText("a", "same-name-belt"));
  expectText(await call(b, "status"), statusText("b", "same-name-belt"));
  expectText(
    await call(b, "read_skill", { name: "beta-guide", file: "STYLE.md" }),
    "b:read:beta-guide:STYLE.md",
  );
  expectText(
    await call(a, "read_skill", { name: "alpha-style", file: "VOICE.md" }),
    "a:read:alpha-style:VOICE.md",
  );
  expectText(
    await call(b, "run_tool", {
      name: "beta/check_links",
      arguments: { url: "https://beta.invalid/" },
    }),
    'b:ran:beta/check_links:{"url":"https://beta.invalid/"}',
  );
  expectText(
    await call(a, "run_tool", {
      name: "alpha/format_text",
      arguments: { text: "alpha input" },
    }),
    'a:ran:alpha/format_text:{"text":"alpha input"}',
  );
  assert.deepEqual(records.a, [
    ["load", beltName, undefined],
    ["status", { [beltName]: items.a }],
    ["readSkill", "alpha-style", "VOICE.md"],
    ["runTool", "alpha", "format_text", { text: "alpha input" }],
  ]);
  assert.deepEqual(records.b, [
    ["load", beltName, undefined],
    ["status", { [beltName]: items.b }],
    ["readSkill", "beta-guide", "STYLE.md"],
    ["runTool", "beta", "check_links", { url: "https://beta.invalid/" }],
  ]);

  const unloaded = JSON.parse(
    responseText(await call(a, "unload", { name: beltName })),
  );
  assert.equal(unloaded.unloaded, beltName);
  assert.deepEqual(unloaded.loads, {});
  assert.deepEqual(records.a.at(-1), ["unload", items.a]);

  // Reopen both once more: only A is empty, and its refusals never reach backend.
  a = await open("a", sessionA);
  b = await open("b", sessionB);
  expectText(await call(a, "status"), statusText("a", "empty"));
  expectText(await call(b, "status"), statusText("b", "same-name-belt"));

  const runMissing = await call(a, "run_tool", {
    name: "alpha/format_text",
    arguments: { text: "must not run" },
  });
  assert.equal(runMissing.result.isError, true);
  assert.equal(responseText(runMissing), "alpha/format_text is not loaded");
  const readMissing = await call(a, "read_skill", { name: "alpha-style" });
  assert.equal(readMissing.result.isError, true);
  assert.equal(responseText(readMissing), "alpha-style is not loaded");

  expectText(
    await call(b, "read_skill", { name: "beta-guide" }),
    "b:read:beta-guide:<default>",
  );
  expectText(
    await call(b, "run_tool", {
      name: "beta/check_links",
      arguments: { url: "https://still-beta.invalid/" },
    }),
    'b:ran:beta/check_links:{"url":"https://still-beta.invalid/"}',
  );

  assert.deepEqual(records.a, [
    ["load", beltName, undefined],
    ["status", { [beltName]: items.a }],
    ["readSkill", "alpha-style", "VOICE.md"],
    ["runTool", "alpha", "format_text", { text: "alpha input" }],
    ["unload", items.a],
    ["status", {}],
  ]);
  assert.deepEqual(records.b, [
    ["load", beltName, undefined],
    ["status", { [beltName]: items.b }],
    ["readSkill", "beta-guide", "STYLE.md"],
    ["runTool", "beta", "check_links", { url: "https://beta.invalid/" }],
    ["status", { [beltName]: items.b }],
    ["readSkill", "beta-guide", undefined],
    ["runTool", "beta", "check_links", { url: "https://still-beta.invalid/" }],
  ]);
});
