import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import test from "node:test";
import {
  createServer,
  fixedTools,
  serve,
} from "../packages/server/src/mcp-server.ts";

const tool = {
  kind: "tool",
  server: "memory",
  name: "format_note",
  shown: "tool format_note(text): Format a note",
};
const skill = {
  kind: "skill",
  name: "café-style",
  shown: "skill café-style: Multiline writing guidance",
};
const skillText =
  "# Café style\n\nUse naïve wording sparingly.\n日本語も読めます。 ✓";
const catalogNames = [
  "search",
  "load",
  "unload",
  "run_tool",
  "read_skill",
  "status",
];

function makeBackend() {
  return {
    async search() {
      return "Nothing found. Try different words.";
    },
    async load(name) {
      assert.equal(name, "sample-pack");
      return { status: "loaded", items: [tool, skill] };
    },
    async runTool() {
      return { content: [{ type: "text", text: "formatted" }] };
    },
    async readSkill(name) {
      assert.equal(name, skill.name);
      return skillText;
    },
    async status(state) {
      const names = Object.keys(state.loads);
      return `Loaded: ${names.join(", ") || "nothing"}`;
    },
  };
}

function memoryOutput() {
  let raw = "";
  const stream = new Writable({
    decodeStrings: false,
    write(chunk, _encoding, callback) {
      raw += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      callback();
    },
  });
  return { stream, raw: () => raw };
}

test("direct handler and line serve return the same fixed-tool conversation", async (t) => {
  const roots = await Promise.all([
    mkdtemp(join(tmpdir(), "response-shape-direct-")),
    mkdtemp(join(tmpdir(), "response-shape-serve-")),
  ]);
  const [directRoot, serveRoot] = await Promise.all(
    roots.map((root) => realpath(root)),
  );
  t.after(async () =>
    Promise.all(
      roots.map((root) => rm(root, { recursive: true, force: true })),
    ),
  );

  const [direct, streamed] = await Promise.all(
    [directRoot, serveRoot].map((root) =>
      createServer({
        backend: makeBackend(),
        root,
        sessionId: "parity-session",
        codeMode: false,
      }),
    ),
  );
  const conversation = [
    { jsonrpc: "2.0", id: "init", method: "initialize", params: {} },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: "list-before", method: "tools/list" },
    {
      jsonrpc: "2.0",
      id: "search-empty",
      method: "tools/call",
      params: { name: "search", arguments: { query: "no matching result" } },
    },
    {
      jsonrpc: "2.0",
      id: "unknown-tool",
      method: "tools/call",
      params: { name: "not-a-tool", arguments: {} },
    },
    {
      jsonrpc: "2.0",
      id: "load",
      method: "tools/call",
      params: { name: "load", arguments: { name: "sample-pack" } },
    },
    {
      jsonrpc: "2.0",
      id: "read-skill",
      method: "tools/call",
      params: { name: "read_skill", arguments: { name: skill.name } },
    },
    {
      jsonrpc: "2.0",
      method: "notifications/progress",
      params: { progress: 1, total: 1 },
    },
    {
      jsonrpc: "2.0",
      id: "status-loaded",
      method: "tools/call",
      params: { name: "status", arguments: {} },
    },
    { jsonrpc: "2.0", id: "list-loaded", method: "tools/list" },
    {
      jsonrpc: "2.0",
      id: "unload",
      method: "tools/call",
      params: { name: "unload", arguments: { name: "sample-pack" } },
    },
    { jsonrpc: "2.0", id: "list-unloaded", method: "tools/list" },
  ];

  const directReplies = [];
  for (const message of conversation)
    directReplies.push(await direct.handle(message));
  const output = memoryOutput();
  const wire = `${conversation.map((message) => JSON.stringify(message)).join("\n")}\n`;
  await serve(streamed, Readable.from([wire]), output.stream);

  const rawLines = output.raw().split("\n").filter(Boolean);
  const servedReplies = rawLines.map((line) => JSON.parse(line));
  const expectedReplies = directReplies.filter(Boolean);
  assert.equal(servedReplies.length, expectedReplies.length);
  assert.equal(directReplies.filter((reply) => reply === null).length, 2);
  assert.deepEqual(
    servedReplies.map((reply) => reply.id),
    expectedReplies.map((reply) => reply.id),
  );
  for (const [index, expected] of expectedReplies.entries()) {
    assert.deepEqual(servedReplies[index], expected);
    assert.equal(
      rawLines[index],
      JSON.stringify(expected),
      "serve preserves JSON text encoding",
    );
    assert.equal(expected.jsonrpc, "2.0");
  }

  const byId = new Map(servedReplies.map((reply) => [reply.id, reply]));
  for (const id of ["list-before", "list-loaded", "list-unloaded"]) {
    assert.deepEqual(byId.get(id).result.tools, fixedTools(false));
    assert.deepEqual(
      byId.get(id).result.tools.map(({ name }) => name),
      catalogNames,
    );
  }
  assert.equal(byId.get("search-empty").result.isError, undefined);
  assert.match(
    byId.get("search-empty").result.content[0].text,
    /Nothing found/,
  );
  assert.equal(byId.get("unknown-tool").result.isError, true);
  assert.equal(byId.get("unknown-tool").error, undefined);
  assert.equal(
    JSON.parse(byId.get("load").result.content[0].text).status,
    "loaded",
  );
  assert.equal(byId.get("read-skill").result.content[0].text, skillText);
  assert.match(
    byId.get("status-loaded").result.content[0].text,
    /Loaded: sample-pack/,
  );
  assert.equal(
    JSON.parse(byId.get("unload").result.content[0].text).unloaded,
    "sample-pack",
  );
});
