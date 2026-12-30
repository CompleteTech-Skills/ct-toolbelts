import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import test from "node:test";
import {
  createServer,
  fixedTools,
  ownToolTokens,
  serve,
} from "../packages/server/src/mcp-server.ts";
import { serverInstructions } from "../packages/server/src/search-guidance.ts";

const mixedTool = {
  kind: "tool",
  server: "alpha",
  name: "format_doc",
  shown: "tool format_doc(text): Formats a document",
};

const mixedSkill = {
  kind: "skill",
  name: "plain-style",
  shown: "skill plain-style: Plain writing",
};

function makeSyntheticBackend() {
  const calls = [];
  const unloaded = [];
  const statusSnapshots = [];
  return {
    calls,
    unloaded,
    statusSnapshots,
    backend: {
      async search(args) {
        calls.push(["search", args]);
        return "found mixed-belt";
      },
      async load(name) {
        calls.push(["load", name]);
        if (name === "pending-belt") {
          return {
            status: "waiting",
            message: "Waiting for user approval.",
          };
        }
        if (name === "mixed-belt") {
          return {
            status: "loaded",
            items: [mixedTool, mixedSkill],
          };
        }
        return {
          status: "refused",
          message: `Unexpected belt: ${name}`,
        };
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
        return "Plain writing instructions.";
      },
      async status(state) {
        const names = Object.keys(state.loads).sort();
        statusSnapshots.push(names);
        return `Loaded: ${names.join(", ") || "nothing"}`;
      },
      async lookUpTool(args) {
        calls.push(["lookUpTool", args]);
        return args;
      },
      async runScript(args) {
        calls.push(["runScript", args]);
        return args;
      },
    },
  };
}

function createMemoryOutput() {
  let buffer = "";
  const stream = new Writable({
    decodeStrings: false,
    write(chunk, _encoding, callback) {
      buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      callback();
    },
  });
  return {
    stream,
    raw: () => buffer,
    messages: () =>
      buffer
        .split(/\r?\n/)
        .filter((line) => line.trim().length > 0)
        .map((line) => JSON.parse(line)),
  };
}

test("fixed tool contract holds across a complete normal-mode serve stream exchange", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "fixed-tools-stream-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const expectedTools = structuredClone(fixedTools(false));
  const synthetic = makeSyntheticBackend();
  const server = await createServer({
    backend: synthetic.backend,
    root,
    sessionId: "fixed-tools-journey",
    codeMode: false,
  });

  const requests = [
    {
      jsonrpc: "2.0",
      id: "init-1",
      method: "initialize",
      params: {},
    },
    {
      jsonrpc: "2.0",
      id: "list-before",
      method: "tools/list",
    },
    {
      jsonrpc: "2.0",
      id: "status-initial",
      method: "tools/call",
      params: { name: "status", arguments: {} },
    },
    {
      jsonrpc: "2.0",
      id: "load-waiting",
      method: "tools/call",
      params: { name: "load", arguments: { name: "pending-belt" } },
    },
    {
      jsonrpc: "2.0",
      id: "status-after-waiting",
      method: "tools/call",
      params: { name: "status", arguments: {} },
    },
    {
      jsonrpc: "2.0",
      id: "load-mixed",
      method: "tools/call",
      params: { name: "load", arguments: { name: "mixed-belt" } },
    },
    {
      jsonrpc: "2.0",
      id: "status-after-mixed",
      method: "tools/call",
      params: { name: "status", arguments: {} },
    },
    {
      jsonrpc: "2.0",
      id: "list-after-load",
      method: "tools/list",
    },
    {
      jsonrpc: "2.0",
      id: "unload-mixed",
      method: "tools/call",
      params: { name: "unload", arguments: { name: "mixed-belt" } },
    },
    {
      jsonrpc: "2.0",
      id: "status-after-unload",
      method: "tools/call",
      params: { name: "status", arguments: {} },
    },
    {
      jsonrpc: "2.0",
      id: "list-after-unload",
      method: "tools/list",
    },
  ];

  const payload = requests.map((msg) => `${JSON.stringify(msg)}\n`).join("");
  const mid = Math.floor(payload.length / 2);
  const input = Readable.from([payload.slice(0, mid), payload.slice(mid)]);
  const output = createMemoryOutput();

  await serve(server, input, output.stream);
  output.stream.end();

  const rawOutput = output.raw();
  assert.doesNotMatch(rawOutput, /notifications\/tools\/list_changed/);
  assert.doesNotMatch(rawOutput, /"method"\s*:/);

  const responses = output.messages();
  assert.equal(responses.length, requests.length);
  assert.deepEqual(
    responses.map((response) => response.id),
    requests.map((request) => request.id),
  );
  for (const response of responses) {
    assert.equal(response.jsonrpc, "2.0");
    assert.equal(response.error, undefined);
    assert.equal(response.result?.isError, undefined);
  }

  const byId = new Map(responses.map((response) => [response.id, response]));
  const textOf = (id) => byId.get(id).result.content[0].text;

  // Initialize: one-line instruction limit and listChanged disabled.
  const initResult = byId.get("init-1").result;
  assert.equal(initResult.capabilities.tools.listChanged, false);
  assert.equal(initResult.instructions, serverInstructions);
  assert.equal(typeof initResult.instructions, "string");
  assert.ok(initResult.instructions.length > 0);
  assert.ok(initResult.instructions.length <= 250);
  assert.ok([...initResult.instructions].length <= 250);
  assert.doesNotMatch(initResult.instructions, /[\r\n]/);

  // Tool discovery: exact same six definitions including annotations throughout.
  const expectedNames = [
    "search",
    "load",
    "unload",
    "run_tool",
    "read_skill",
    "status",
  ];
  for (const listId of [
    "list-before",
    "list-after-load",
    "list-after-unload",
  ]) {
    const tools = byId.get(listId).result.tools;
    assert.equal(tools.length, 6);
    assert.deepEqual(
      tools.map((tool) => tool.name),
      expectedNames,
    );
    assert.deepEqual(tools, expectedTools);
    assert.deepEqual(
      tools.map((tool) => [tool.name, tool.annotations]),
      [
        ["search", { readOnlyHint: true }],
        ["load", { destructiveHint: false }],
        ["unload", { destructiveHint: false }],
        ["run_tool", undefined],
        ["read_skill", { readOnlyHint: true }],
        ["status", { readOnlyHint: true }],
      ],
    );
  }

  // Waiting load returns waiting without changing status.
  const waitingLoad = JSON.parse(textOf("load-waiting"));
  assert.equal(waitingLoad.status, "waiting");

  const ownLine = `Own tools: ${ownToolTokens(false)} tokens`;
  const baselineStatus = `Loaded: nothing\n${ownLine}`;
  assert.equal(textOf("status-initial"), baselineStatus);
  assert.equal(textOf("status-after-waiting"), baselineStatus);

  // Successful mixed load adds both tool and skill and is the only load that changes status.
  const mixedLoad = JSON.parse(textOf("load-mixed"));
  assert.equal(mixedLoad.status, "loaded");
  assert.deepEqual(
    mixedLoad.items.map((item) => [item.kind, item.name]),
    [
      ["tool", "alpha/format_doc"],
      ["skill", "plain-style"],
    ],
  );
  assert.equal(textOf("status-after-mixed"), `Loaded: mixed-belt\n${ownLine}`);
  assert.notEqual(textOf("status-after-mixed"), textOf("status-initial"));

  // Unload clears the mixed load and restores baseline status.
  const unloaded = JSON.parse(textOf("unload-mixed"));
  assert.equal(unloaded.unloaded, "mixed-belt");
  assert.deepEqual(unloaded.stillLoaded, []);
  assert.deepEqual(unloaded.loads, {});
  assert.deepEqual(synthetic.unloaded, [[mixedTool, mixedSkill]]);
  assert.equal(textOf("status-after-unload"), baselineStatus);

  // Only the successful load produced a non-empty status snapshot.
  assert.deepEqual(synthetic.statusSnapshots, [[], [], ["mixed-belt"], []]);
  assert.deepEqual(synthetic.calls, [
    ["load", "pending-belt"],
    ["load", "mixed-belt"],
  ]);
});
