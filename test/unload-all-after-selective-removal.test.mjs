import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createServer } from "../packages/server/src/mcp-server.ts";

const usedSkill = {
  kind: "skill",
  name: "session-guide",
  shown: "skill session-guide: Synthetic session guidance",
};
const firstTool = {
  kind: "tool",
  server: "alpha",
  name: "lookup",
  shown: "tool alpha/lookup: Synthetic alpha lookup",
};
const secondTool = {
  kind: "tool",
  server: "beta",
  name: "lookup",
  shown: "tool beta/lookup: Synthetic beta lookup",
};
const fixture = [usedSkill, firstTool, secondTool];

function makeBackend() {
  return {
    async search() {
      return "synthetic search result";
    },
    async load() {
      return { status: "loaded", items: fixture };
    },
    async unload() {},
    async runTool(server, name) {
      return { content: [{ type: "text", text: `${server}/${name}` }] };
    },
    async readSkill(name) {
      return `${name}: synthetic instructions`;
    },
    async status() {
      return "Synthetic session";
    },
  };
}

async function makeRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "unload-all-after-selective-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function makeServer(root, sessionId) {
  return await createServer({ backend: makeBackend(), root, sessionId });
}

async function call(server, name, args = {}) {
  const response = await server.handle({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: args },
  });
  assert.equal(
    response.result.isError,
    undefined,
    response.result.content?.[0]?.text,
  );
  return response.result.content[0].text;
}

const identity = (item) =>
  item.kind === "tool"
    ? `tool:${item.name.includes("/") ? item.name : `alpha/${item.name}`}`
    : `skill:${item.name}`;

test("unnamed unload after selective removal reports all retained context once", async (t) => {
  const root = await makeRoot(t);
  const server = await makeServer(root, "selective-then-all");
  await call(server, "load", { name: "mixed-fixture" });
  assert.equal(
    await call(server, "read_skill", { name: usedSkill.name }),
    `${usedSkill.name}: synthetic instructions`,
  );

  const selected = JSON.parse(
    await call(server, "unload", { name: "alpha/lookup" }),
  );
  assert.deepEqual(selected.stillLoaded, ["beta/lookup", "session-guide"]);
  assert.deepEqual(selected.staysInContext.map(identity), [
    "tool:alpha/lookup",
  ]);

  const final = JSON.parse(await call(server, "unload"));
  assert.equal(final.unloaded, "all");
  assert.deepEqual(final.loads, {});
  assert.deepEqual(final.stillLoaded, []);
  assert.deepEqual(final.sharedKept, []);
  assert.deepEqual(final.staysInContext.map(identity), [
    "skill:session-guide",
    "tool:beta/lookup",
  ]);
  assert.ok(
    !final.staysInContext.some(
      (item) => identity(item) === "tool:alpha/lookup",
    ),
  );
  assert.match(
    final.message,
    /Earlier items still in the conversation: alpha\/lookup/,
  );
  assert.match(
    final.message,
    /Stays in the conversation.*session-guide.*beta\/lookup/,
  );
  assert.match(final.message, /alpha\/lookup/);
  assert.match(final.message, /beta\/lookup/);
  assert.match(final.message, /new session to clear/i);

  const directServer = await makeServer(root, "direct-all");
  await call(directServer, "load", { name: "mixed-fixture" });
  await call(directServer, "read_skill", { name: usedSkill.name });
  const direct = JSON.parse(await call(directServer, "unload"));
  assert.deepEqual(
    [firstTool, ...final.staysInContext].map(identity).sort(),
    direct.staysInContext.map(identity).sort(),
  );
});
