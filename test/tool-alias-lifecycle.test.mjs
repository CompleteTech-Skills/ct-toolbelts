import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createServer } from "../packages/server/src/mcp-server.ts";

const tools = {
  alpha: { kind: "tool", server: "alpha", name: "inspect", shown: "alpha" },
  beta: { kind: "tool", server: "beta", name: "inspect", shown: "beta" },
};

async function setup(t) {
  const raw = await mkdtemp(join(tmpdir(), "tool-alias-lifecycle-"));
  const root = await realpath(raw);
  t.after(() => rm(root, { recursive: true, force: true }));
  const calls = [];
  const backend = {
    async search() {
      return "found";
    },
    async load(name) {
      return { status: "loaded", items: [tools[name]] };
    },
    async unload() {},
    async runTool(server, name, args) {
      const call = { server, name, args };
      calls.push(call);
      return { content: [{ type: "text", text: `${server}/${name}` }] };
    },
    async readSkill() {
      return "skill";
    },
    async status() {
      return "ready";
    },
  };
  const server = await createServer({ backend, root, sessionId: "alias-test" });
  const handle = (method, params = {}) =>
    server.handle({ jsonrpc: "2.0", id: 1, method, params });
  const call = (name, args = {}) =>
    handle("tools/call", { name, arguments: args });
  const list = async () => (await handle("tools/list")).result.tools;
  const run = async (name, expected, value) => {
    const response = await call("run_tool", { name, arguments: { value } });
    assert.equal(response.result.isError, undefined);
    assert.equal(response.result.content[0].text, `${expected}/inspect`);
  };
  return { call, calls, list, run };
}

test("short tool aliases follow both server arrival and removal orders", async (t) => {
  const { call, calls, list, run } = await setup(t);
  const advertised = await list();
  assert.deepEqual(
    advertised.map((tool) => tool.name),
    ["search", "load", "unload", "run_tool", "read_skill", "status"],
  );
  const assertFixedList = async () =>
    assert.deepEqual(await list(), advertised);
  const load = async (belt) => {
    const response = await call("load", { name: belt });
    assert.equal(response.result.isError, undefined);
    await assertFixedList();
  };
  const unload = async (belt) => {
    const response = await call("unload", { name: belt });
    assert.equal(response.result.isError, undefined);
    await assertFixedList();
  };
  const ambiguous = async () => {
    const before = calls.length;
    const response = await call("run_tool", {
      name: "inspect",
      arguments: { value: "ambiguous" },
    });
    assert.equal(response.result.isError, true);
    assert.match(response.result.content[0].text, /ambiguous/);
    assert.equal(calls.length, before);
  };

  await load("alpha");
  await run("inspect", "alpha", "alpha-only");
  await run("alpha/inspect", "alpha", "alpha-qualified");
  await load("beta");
  await ambiguous();
  await run("alpha/inspect", "alpha", "alpha-present");
  await run("beta/inspect", "beta", "beta-present");
  await unload("alpha");
  await run("inspect", "beta", "beta-survivor");
  await run("beta/inspect", "beta", "beta-qualified");
  await unload("beta");
  const removed = await call("run_tool", {
    name: "inspect",
    arguments: {},
  });
  assert.equal(removed.result.isError, true);
  await assertFixedList();

  await load("beta");
  await run("inspect", "beta", "beta-only");
  await run("beta/inspect", "beta", "beta-qualified-first");
  await load("alpha");
  await ambiguous();
  await run("beta/inspect", "beta", "beta-present-second");
  await run("alpha/inspect", "alpha", "alpha-present-second");
  await unload("beta");
  await run("inspect", "alpha", "alpha-survivor");
  await run("alpha/inspect", "alpha", "alpha-qualified-last");
  await unload("alpha");
  await assertFixedList();

  assert.deepEqual(
    calls.map(({ server }) => server),
    [
      "alpha",
      "alpha",
      "alpha",
      "beta",
      "beta",
      "beta",
      "beta",
      "beta",
      "beta",
      "alpha",
      "alpha",
      "alpha",
    ],
  );
});
