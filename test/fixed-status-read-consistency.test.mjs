import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createServer, fixedTools } from "../packages/server/src/mcp-server.ts";
import { openSession } from "../packages/server/src/session-state.ts";

const sessionId = "fixed-status-consistency";
const beltName = "synthetic-mixed-belt";
const alpha = {
  kind: "skill",
  name: "alpha-notes",
  shown: "skill alpha-notes: Synthetic alpha instructions",
};
const beta = {
  kind: "skill",
  name: "beta-guide",
  shown: "skill beta-guide: Synthetic beta instructions",
};
const tool = {
  kind: "tool",
  server: "synthetic",
  name: "lookup",
  shown: "synthetic/lookup: Synthetic lookup tool",
};
const items = [alpha, tool, beta];

function makeBackend() {
  const calls = [];
  return {
    calls,
    value: {
      async search() {
        throw new Error("search was not expected");
      },
      async load(name) {
        calls.push(["load", name]);
        if (name === beltName) return { status: "loaded", items };
        return { status: "refused", message: `${name} is unavailable` };
      },
      async unload(removed) {
        calls.push(["unload", removed.map((item) => item.name)]);
      },
      async runTool(server, name) {
        calls.push(["runTool", server, name]);
        return { content: [{ type: "text", text: "synthetic result" }] };
      },
      async readSkill(name) {
        calls.push(["readSkill", name]);
        return `Synthetic ${name} instructions.`;
      },
      async status(state) {
        calls.push(["status"]);
        return JSON.stringify({ loads: state.loads });
      },
    },
  };
}

async function makeRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "fixed-status-consistency-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function call(server, name, args = {}) {
  const response = await server.handle({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: args },
  });
  return response.result;
}

async function callText(server, name, args = {}) {
  const result = await call(server, name, args);
  assert.equal(result.isError, undefined, result.content?.[0]?.text);
  return result.content[0].text;
}

async function callJson(server, name, args = {}) {
  return JSON.parse(await callText(server, name, args));
}

async function assertFixedDefinitions(server) {
  const response = await server.handle({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/list",
  });
  assert.deepEqual(response.result.tools, fixedTools(false));
  assert.deepEqual(
    response.result.tools.map(({ name }) => name),
    ["search", "load", "unload", "run_tool", "read_skill", "status"],
  );
}

async function assertStatus(server, backend, expectedLoads) {
  const before = backend.calls.filter(([name]) => name !== "status");
  const status = await callText(server, "status");
  const after = backend.calls.filter(([name]) => name !== "status");
  assert.deepEqual(after, before, "status must not perform an item operation");
  assert.deepEqual(JSON.parse(status.split("\nOwn tools:")[0]), {
    loads: expectedLoads,
  });
}

test("status keeps the fixed inventory consistent across reads, unload and reopen", async (t) => {
  const root = await makeRoot(t);
  const firstBackend = makeBackend();
  const firstServer = await createServer({
    backend: firstBackend.value,
    root,
    sessionId,
  });
  const initialLoads = {};

  await assertFixedDefinitions(firstServer);
  await assertStatus(firstServer, firstBackend, initialLoads);
  assert.deepEqual(firstBackend.calls, [["status"]]);

  const loaded = await callJson(firstServer, "load", { name: beltName });
  assert.equal(loaded.status, "loaded");
  assert.deepEqual(loaded.items, [
    alpha,
    { ...tool, name: `${tool.server}/${tool.name}` },
    beta,
  ]);
  const loadedState = { [beltName]: items };
  assert.deepEqual(
    (await openSession(root, sessionId)).state.loads,
    loadedState,
  );
  await assertFixedDefinitions(firstServer);
  await assertStatus(firstServer, firstBackend, loadedState);

  assert.equal(
    await callText(firstServer, "read_skill", { name: beta.name }),
    `Synthetic ${beta.name} instructions.`,
  );
  const afterRead = await openSession(root, sessionId);
  assert.deepEqual(afterRead.state.loads, loadedState);
  assert.ok(afterRead.state.inContext[`skill:${beta.name}`]);
  await assertStatus(firstServer, firstBackend, loadedState);
  await assertStatus(firstServer, firstBackend, loadedState);

  const unloaded = await callJson(firstServer, "unload", {
    name: `skill:${alpha.name}`,
  });
  assert.deepEqual(unloaded.stillLoaded, [
    beta.name,
    `${tool.server}/${tool.name}`,
  ]);
  assert.deepEqual(unloaded.sharedKept, []);
  const remainingLoads = {
    [beltName]: [tool, beta],
  };
  assert.deepEqual(unloaded.loads, remainingLoads);
  assert.deepEqual(
    (await openSession(root, sessionId)).state.loads,
    remainingLoads,
  );
  await assertFixedDefinitions(firstServer);
  await assertStatus(firstServer, firstBackend, remainingLoads);

  const reopenedBackend = makeBackend();
  const reopenedServer = await createServer({
    backend: reopenedBackend.value,
    root,
    sessionId,
  });
  await assertFixedDefinitions(reopenedServer);
  await assertStatus(reopenedServer, reopenedBackend, remainingLoads);
  assert.deepEqual(reopenedBackend.calls, [["status"]]);
  assert.deepEqual(
    Object.values((await openSession(root, sessionId)).state.loads).flat(),
    [tool, beta],
  );
  assert.deepEqual(
    firstBackend.calls.filter(([name]) => name !== "status"),
    [
      ["load", beltName],
      ["readSkill", beta.name],
      ["unload", [alpha.name]],
    ],
  );
});
