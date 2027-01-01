import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createServer } from "../packages/server/src/mcp-server.ts";
import { openSession } from "../packages/server/src/session-state.ts";
import { serverInstructions } from "../packages/server/src/search-guidance.ts";

const sharedTool = {
  kind: "tool",
  server: "shared",
  name: "inspect",
  shown: "tool shared/inspect: inspect data",
};
const loadedItems = (prefix) => [
  sharedTool,
  {
    kind: "skill",
    name: `${prefix}-skill-with-a-long-name`,
    shown: `skill ${prefix}-skill-with-a-long-name: synthetic fixture`,
  },
];

async function makeServer(t, sessionId, pinned) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pin-status-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const calls = [];
  const backend = {
    async load(belt, options) {
      calls.push({ belt, cause: options?.cause });
      if (belt === "waiting-pin")
        return { status: "waiting", message: "approval is pending" };
      if (belt === "failed-pin") throw new Error("synthetic failure");
      return { status: "loaded", items: loadedItems(belt) };
    },
    async status(state) {
      return `Loaded inventory: ${
        Object.values(state.loads)
          .flat()
          .map((item) =>
            item.kind === "tool" ? `${item.server}/${item.name}` : item.name,
          )
          .join(", ") || "nothing"
      }`;
    },
  };
  const server = await createServer({ backend, root, sessionId, pinned });
  const handle = (method, name, args = {}) =>
    server.handle({
      jsonrpc: "2.0",
      id: 1,
      method,
      ...(name ? { params: { name, arguments: args } } : { params: {} }),
    });
  return { calls, handle, root };
}

test("first status matches oversized pinned initialization and stored inventory", async (t) => {
  const pins = [
    "first-success",
    "second-success",
    "third-success",
    "fourth-success",
    "fifth-success",
    "waiting-pin",
    "failed-pin",
  ];
  const { calls, handle, root } = await makeServer(t, "many-pins", {
    belts: pins,
  });

  const init = await handle("initialize");
  const instructions = init.result.instructions;
  assert.ok(instructions.length <= 250, instructions);
  assert.match(instructions, /and 6 more\./);
  assert.match(instructions, /Not loaded: waiting-pin \(waiting\)/);
  assert.match(instructions, /failed-pin \(failed\)/);
  assert.doesNotMatch(instructions, /approval is pending|synthetic failure/);

  const status = await handle("tools/call", "status");
  const statusText = status.result.content[0].text;
  for (const name of [
    "first-success-skill-with-a-long-name",
    "second-success-skill-with-a-long-name",
    "third-success-skill-with-a-long-name",
    "fourth-success-skill-with-a-long-name",
    "fifth-success-skill-with-a-long-name",
    "shared/inspect",
  ])
    assert.ok(statusText.includes(name), `${name} missing from first status`);
  assert.doesNotMatch(statusText, /waiting-pin|failed-pin/);
  assert.deepEqual(
    calls,
    pins.map((belt) => ({ belt, cause: "automatic" })),
  );

  const state = (await openSession(root, "many-pins")).state;
  assert.deepEqual(Object.keys(state.loads), pins.slice(0, 5));
  assert.equal(
    Object.values(state.loads)
      .flat()
      .filter(
        (item) =>
          item.kind === "tool" &&
          item.server === "shared" &&
          item.name === "inspect",
      ).length,
    5,
    "each successful pin keeps its inventory even when a tool is shared",
  );
  assert.ok(
    Object.values(state.loads)
      .flat()
      .every((item) => !item.name.includes("failed-pin")),
  );
});

test("fresh session without pins keeps base instructions and empty first status", async (t) => {
  const { calls, handle, root } = await makeServer(t, "no-pins");
  const init = await handle("initialize");
  assert.equal(init.result.instructions, serverInstructions);

  const status = await handle("tools/call", "status");
  assert.match(status.result.content[0].text, /Loaded inventory: nothing/);
  assert.deepEqual(calls, []);
  assert.deepEqual((await openSession(root, "no-pins")).state.loads, {});
});
