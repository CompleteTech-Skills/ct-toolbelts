import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import test from "node:test";
import {
  createServer,
  fixedTools,
  serve,
} from "../packages/server/src/mcp-server.ts";

const owners = [
  {
    belt: "owner-alpha",
    server: "alpha",
    tool: {
      kind: "tool",
      server: "alpha",
      name: "inspect",
      shown: "tool inspect: Alpha inspection tool",
    },
  },
  {
    belt: "owner-beta",
    server: "beta",
    tool: {
      kind: "tool",
      server: "beta",
      name: "inspect",
      shown: "tool inspect: Beta inspection tool",
    },
  },
];

const inputs = {
  alpha: {
    nested: { list: [], enabled: false, count: 0, missing: null },
    lines: "alpha first line\n第二行 🧰",
  },
  beta: {
    nested: { list: [null, 0, false, []], enabled: false, count: 0 },
    lines: "beta résumé\n日本語 and 🪴",
  },
};

function makeBackend(records) {
  return {
    async search() {
      return "";
    },
    async load(name) {
      const owner = owners.find((candidate) => candidate.belt === name);
      return owner
        ? { status: "loaded", items: [structuredClone(owner.tool)] }
        : { status: "refused", message: `Unknown belt: ${name}` };
    },
    async unload() {},
    async runTool(server, name, args) {
      records.push({ server, name, args: structuredClone(args) });
      return { content: [{ type: "text", text: `${server}/${name}` }] };
    },
    async readSkill() {
      return "";
    },
    async status() {
      return "";
    },
  };
}

async function replay(server, requests) {
  let raw = "";
  const output = new Writable({
    decodeStrings: false,
    write(chunk, _encoding, callback) {
      raw += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      callback();
    },
  });
  const input = (async function* () {
    for (const request of requests) yield `${JSON.stringify(request)}\n`;
  })();
  await serve(server, input, output);
  output.end();
  return raw
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line));
}

function request(id, name, args) {
  return {
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name, arguments: args },
  };
}

test("qualified duplicate tool routes preserve structured arguments across reopen and unload", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "fixed-tool-argument-fidelity-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const calls = [];
  const open = () =>
    createServer({
      backend: makeBackend(calls),
      root,
      sessionId: "argument-fidelity",
      codeMode: false,
    });
  let server = await open();

  for (const owner of owners) {
    const [response] = await replay(server, [
      request(`load-${owner.server}`, "load", { name: owner.belt }),
    ]);
    assert.equal(response.result.isError, undefined);
  }

  const catalog = await replay(server, [
    { jsonrpc: "2.0", id: "catalog-before", method: "tools/list" },
  ]);
  assert.equal(catalog[0].result.tools.length, 6);
  assert.deepEqual(catalog[0].result.tools, fixedTools(false));

  const firstRoutes = await replay(server, [
    request("first-alpha", "run_tool", {
      name: "alpha/inspect",
      arguments: inputs.alpha,
    }),
    request("first-beta", "run_tool", {
      name: "beta/inspect",
      arguments: inputs.beta,
    }),
  ]);
  assert.deepEqual(
    firstRoutes.map((response) => response.result.isError),
    [undefined, undefined],
  );
  assert.deepEqual(calls, [
    { server: "alpha", name: "inspect", args: inputs.alpha },
    { server: "beta", name: "inspect", args: inputs.beta },
  ]);

  server = await open();
  const reopenedRoutes = await replay(server, [
    request("reopened-alpha", "run_tool", {
      name: "alpha/inspect",
      arguments: inputs.alpha,
    }),
    request("reopened-beta", "run_tool", {
      name: "beta/inspect",
      arguments: inputs.beta,
    }),
  ]);
  assert.deepEqual(
    reopenedRoutes.map((response) => response.result.isError),
    [undefined, undefined],
  );
  assert.deepEqual(calls.slice(2), [
    { server: "alpha", name: "inspect", args: inputs.alpha },
    { server: "beta", name: "inspect", args: inputs.beta },
  ]);

  await replay(server, [
    request("unload-alpha", "unload", { name: owners[0].belt }),
  ]);
  const afterUnload = await replay(server, [
    request("remaining-beta", "run_tool", {
      name: "beta/inspect",
      arguments: inputs.beta,
    }),
    request("removed-alpha", "run_tool", {
      name: "alpha/inspect",
      arguments: inputs.alpha,
    }),
    { jsonrpc: "2.0", id: "catalog-after", method: "tools/list" },
  ]);
  assert.equal(afterUnload[0].result.isError, undefined);
  assert.equal(afterUnload[1].result.isError, true);
  assert.equal(
    afterUnload[1].result.content[0].text,
    "alpha/inspect is not loaded",
  );
  assert.equal(afterUnload[2].result.tools.length, 6);
  assert.deepEqual(afterUnload[2].result.tools, fixedTools(false));
  assert.deepEqual(calls.slice(4), [
    { server: "beta", name: "inspect", args: inputs.beta },
  ]);
});
