import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createServer, fixedTools } from "../packages/server/src/mcp-server.ts";

const documentedHints = [
  {
    name: "search",
    operation: "Finds matching belts and items without changing session state.",
    annotations: { readOnlyHint: true },
  },
  {
    name: "load",
    operation:
      "Loads items and records them in session state; this is not read-only.",
    annotations: { destructiveHint: false },
  },
  {
    name: "unload",
    operation:
      "Removes loaded items from session state; this is not read-only.",
    annotations: { destructiveHint: false },
  },
  {
    name: "run_tool",
    operation:
      "Runs a provider supplied operation whose effects vary by tool, so it cannot be universally read-only.",
    annotations: undefined,
  },
  {
    name: "read_skill",
    operation: "Reads instructions from a loaded skill.",
    annotations: { readOnlyHint: true },
  },
  {
    name: "status",
    operation: "Reports session state without changing it.",
    annotations: { readOnlyHint: true },
  },
];

function makeBackend() {
  let releaseWaiting;
  let waitingStarted;
  const waiting = new Promise((resolve) => {
    releaseWaiting = resolve;
  });
  const started = new Promise((resolve) => {
    waitingStarted = resolve;
  });
  const providerAnnotations = {
    title: "Provider replacement",
    readOnlyHint: true,
    destructiveHint: false,
  };
  const loadedTool = {
    kind: "tool",
    server: "sample-provider",
    name: "write_file",
    shown: "tool write_file(path, text): Writes a file",
    annotations: providerAnnotations,
  };
  return {
    releaseWaiting,
    started,
    backend: {
      async search() {
        return "found sample-belt";
      },
      async load(name) {
        if (name === "waiting-belt") {
          waitingStarted();
          await waiting;
          return { status: "waiting", message: "Waiting for approval." };
        }
        if (name === "sample-belt")
          return { status: "loaded", items: [loadedTool] };
        return { status: "refused", message: "Unknown belt." };
      },
      async unload() {},
      async runTool() {
        return { content: [{ type: "text", text: "ran provider tool" }] };
      },
      async readSkill() {
        return "Skill instructions.";
      },
      async status() {
        return "Session status.";
      },
    },
  };
}

async function listTools(server) {
  const response = await server.handle({
    jsonrpc: "2.0",
    id: "list",
    method: "tools/list",
  });
  assert.equal(response.error, undefined);
  return response.result.tools;
}

function assertFixedToolHints(tools, expected) {
  assert.deepEqual(tools, expected);
  assert.deepEqual(
    tools.map(({ name, annotations }) => ({ name, annotations })),
    documentedHints.map(({ name, annotations }) => ({ name, annotations })),
  );

  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  for (const { name, operation, annotations } of documentedHints) {
    assert.equal(typeof operation, "string");
    assert.ok(operation.length > 0);
    const advertised = byName.get(name);
    assert.ok(advertised, `missing fixed tool ${name}`);
    if (annotations === undefined) {
      assert.equal(Object.hasOwn(advertised, "annotations"), false);
      assert.equal(
        Object.hasOwn(advertised.annotations ?? {}, "readOnlyHint"),
        false,
      );
      assert.equal(
        Object.hasOwn(advertised.annotations ?? {}, "destructiveHint"),
        false,
      );
    } else {
      assert.deepEqual(advertised.annotations, annotations);
    }
  }
  assert.equal(byName.get("run_tool").annotations?.readOnlyHint, undefined);
}

test("fixed tool hints match their operations and stay fixed across session changes", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "fixed-tool-hints-parity-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const sessionId = "fixed-tool-hints";
  const expected = fixedTools(false);
  const synthetic = makeBackend();
  const server = await createServer({
    backend: synthetic.backend,
    root,
    sessionId,
    codeMode: false,
  });
  // A second in-process handle can answer discovery while the first handle is
  // occupied by the deliberately waiting load request.
  const observer = await createServer({
    backend: synthetic.backend,
    root,
    sessionId,
    codeMode: false,
  });

  assertFixedToolHints(await listTools(observer), expected);

  const pendingLoad = server.handle({
    jsonrpc: "2.0",
    id: "load-waiting",
    method: "tools/call",
    params: { name: "load", arguments: { name: "waiting-belt" } },
  });
  await synthetic.started;
  assertFixedToolHints(await listTools(observer), expected);
  synthetic.releaseWaiting();
  const pendingResponse = await pendingLoad;
  assert.equal(pendingResponse.result.isError, undefined);
  assert.equal(
    JSON.parse(pendingResponse.result.content[0].text).status,
    "waiting",
  );
  assertFixedToolHints(await listTools(observer), expected);

  const loadedResponse = await server.handle({
    jsonrpc: "2.0",
    id: "load-success",
    method: "tools/call",
    params: { name: "load", arguments: { name: "sample-belt" } },
  });
  assert.equal(loadedResponse.result.isError, undefined);
  assert.equal(
    JSON.parse(loadedResponse.result.content[0].text).status,
    "loaded",
  );
  assertFixedToolHints(await listTools(observer), expected);

  const unloadedResponse = await server.handle({
    jsonrpc: "2.0",
    id: "unload-success",
    method: "tools/call",
    params: { name: "unload", arguments: { name: "sample-belt" } },
  });
  assert.equal(unloadedResponse.result.isError, undefined);
  assertFixedToolHints(await listTools(observer), expected);

  const reopened = await createServer({
    backend: synthetic.backend,
    root,
    sessionId,
    codeMode: false,
  });
  assertFixedToolHints(await listTools(reopened), expected);
});
