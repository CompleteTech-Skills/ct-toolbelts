import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createServer, fixedTools } from "../packages/server/src/mcp-server.ts";

const beltName = "synthetic-namesakes";
const expectedToolNames = [
  "search",
  "load",
  "unload",
  "run_tool",
  "read_skill",
  "status",
];

const mixedItems = [
  {
    kind: "skill",
    name: "shared",
    shown: "skill shared: Synthetic instructions",
  },
  {
    kind: "tool",
    server: "srv-a",
    name: "shared",
    shown: "tool srv-a/shared: Synthetic tool from server A",
  },
  {
    kind: "tool",
    server: "srv-b",
    name: "shared",
    shown: "tool srv-b/shared: Synthetic tool from server B",
  },
];

function makeBackend(label) {
  const calls = [];
  const unloaded = [];
  return {
    calls,
    unloaded,
    backend: {
      async search(args) {
        calls.push(["search", args]);
        return "synthetic results";
      },
      async load(name) {
        calls.push(["load", name]);
        return name === beltName
          ? { status: "loaded", items: structuredClone(mixedItems) }
          : { status: "refused", message: `${name} is unavailable` };
      },
      async unload(items) {
        unloaded.push(
          items.map((item) =>
            item.kind === "tool"
              ? `tool:${item.server}/${item.name}`
              : `skill:${item.name}`,
          ),
        );
      },
      async runTool(server, name, args) {
        calls.push(["runTool", server, name, args]);
        return {
          content: [{ type: "text", text: `${label}:${server}/${name}` }],
        };
      },
      async readSkill(name, file) {
        calls.push(["readSkill", name, file]);
        return `synthetic instructions for ${name}`;
      },
      async status() {
        calls.push(["status"]);
        return "synthetic status";
      },
    },
  };
}

let nextId = 0;

async function send(server, method, params) {
  const id = `namesakes-${++nextId}`;
  const response = await server.handle({
    jsonrpc: "2.0",
    id,
    method,
    ...(params === undefined ? {} : { params }),
  });
  assert.equal(response.id, id);
  assert.equal(response.error, undefined);
  return response.result;
}

async function callTool(server, name, args = {}) {
  return send(server, "tools/call", { name, arguments: args });
}

function textOf(result) {
  return result.content[0].text;
}

async function assertFixedToolList(server, expected) {
  const listed = await send(server, "tools/list");
  assert.deepEqual(
    listed.tools.map((tool) => tool.name),
    expectedToolNames,
  );
  assert.deepEqual(listed.tools, expected);
}

test("fixed tools distinguish a skill and tools that share one short name", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "fixed-tools-kind-namesakes-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const expectedTools = structuredClone(fixedTools(false));
  const firstBackend = makeBackend("session-one");
  const first = await createServer({
    backend: firstBackend.backend,
    root,
    sessionId: "namesakes-session-one",
  });

  await assertFixedToolList(first, expectedTools);
  const loaded = await callTool(first, "load", { name: beltName });
  assert.equal(loaded.isError, undefined);
  assert.equal(JSON.parse(textOf(loaded)).status, "loaded");
  await assertFixedToolList(first, expectedTools);

  const skill = await callTool(first, "read_skill", { name: "shared" });
  assert.equal(skill.isError, undefined);
  assert.equal(textOf(skill), "synthetic instructions for shared");
  assert.deepEqual(
    firstBackend.calls.filter(([kind]) => kind === "readSkill"),
    [["readSkill", "shared", undefined]],
  );
  await assertFixedToolList(first, expectedTools);

  const ambiguous = await callTool(first, "run_tool", {
    name: "shared",
    arguments: { value: "ambiguous" },
  });
  assert.equal(ambiguous.isError, true);
  assert.match(
    textOf(ambiguous),
    /shared is ambiguous; loaded tool candidates: srv-a\/shared, srv-b\/shared/,
  );
  assert.deepEqual(
    firstBackend.calls.filter(([kind]) => kind === "runTool"),
    [],
  );
  await assertFixedToolList(first, expectedTools);

  const qualified = await callTool(first, "run_tool", {
    name: "srv-b/shared",
    arguments: { value: "selected" },
  });
  assert.equal(qualified.isError, undefined);
  assert.equal(textOf(qualified), "session-one:srv-b/shared");
  assert.deepEqual(
    firstBackend.calls.filter(([kind]) => kind === "runTool"),
    [["runTool", "srv-b", "shared", { value: "selected" }]],
  );
  await assertFixedToolList(first, expectedTools);

  // Reopen from disk before removing one of the colliding servers' tools.
  const reopenedBackend = makeBackend("session-one-reopened");
  const reopened = await createServer({
    backend: reopenedBackend.backend,
    root,
    sessionId: "namesakes-session-one",
  });
  await assertFixedToolList(reopened, expectedTools);
  const removed = await callTool(reopened, "unload", {
    name: "srv-a/shared",
  });
  assert.equal(removed.isError, undefined);
  assert.deepEqual(reopenedBackend.unloaded, [["tool:srv-a/shared"]]);
  await assertFixedToolList(reopened, expectedTools);

  const nowUnique = await callTool(reopened, "run_tool", {
    name: "shared",
    arguments: { value: "remaining" },
  });
  assert.equal(nowUnique.isError, undefined);
  assert.equal(textOf(nowUnique), "session-one-reopened:srv-b/shared");
  assert.deepEqual(
    reopenedBackend.calls.filter(([kind]) => kind === "runTool"),
    [["runTool", "srv-b", "shared", { value: "remaining" }]],
  );
  await assertFixedToolList(reopened, expectedTools);

  // The text already returned for the skill cannot authorize another call after unload.
  const unloaded = await callTool(reopened, "unload", { name: beltName });
  assert.equal(unloaded.isError, undefined);
  assert.deepEqual(reopenedBackend.unloaded.at(-1), [
    "skill:shared",
    "tool:srv-b/shared",
  ]);
  await assertFixedToolList(reopened, expectedTools);

  const refusedSkill = await callTool(reopened, "read_skill", {
    name: "shared",
  });
  assert.equal(refusedSkill.isError, true);
  assert.match(textOf(refusedSkill), /shared is not loaded/);
  const refusedTool = await callTool(reopened, "run_tool", {
    name: "srv-b/shared",
    arguments: {},
  });
  assert.equal(refusedTool.isError, true);
  assert.match(textOf(refusedTool), /srv-b\/shared is not loaded/);
  assert.deepEqual(reopenedBackend.calls, [
    ["runTool", "srv-b", "shared", { value: "remaining" }],
  ]);
  await assertFixedToolList(reopened, expectedTools);

  // A separate session on the same storage root has no access to the loaded belt.
  const emptyBackend = makeBackend("session-two");
  const empty = await createServer({
    backend: emptyBackend.backend,
    root,
    sessionId: "namesakes-session-two",
  });
  await assertFixedToolList(empty, expectedTools);
  const isolatedSkill = await callTool(empty, "read_skill", { name: "shared" });
  assert.equal(isolatedSkill.isError, true);
  assert.match(textOf(isolatedSkill), /shared is not loaded/);
  const isolatedTool = await callTool(empty, "run_tool", {
    name: "shared",
    arguments: {},
  });
  assert.equal(isolatedTool.isError, true);
  assert.match(textOf(isolatedTool), /shared is not loaded/);
  assert.deepEqual(emptyBackend.calls, []);
  await assertFixedToolList(empty, expectedTools);
});
