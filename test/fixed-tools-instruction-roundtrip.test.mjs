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
import { serverInstructions } from "../packages/server/src/search-guidance.ts";

const expectedTools = fixedTools(false);
const expectedNames = [
  "search",
  "load",
  "unload",
  "run_tool",
  "read_skill",
  "status",
];

function inertBackend() {
  return {
    async search() {
      return "no results";
    },
    async load(name) {
      const itemsByBelt = {
        "first-belt": [
          {
            kind: "skill",
            name: "search",
            shown: "skill search: First pinned skill",
          },
          {
            kind: "tool",
            server: "first",
            name: "load",
            shown: "tool load(value): First pinned tool",
          },
        ],
        "second-belt": [
          {
            kind: "skill",
            name: "status",
            shown: "skill status: Second pinned skill",
          },
          {
            kind: "tool",
            server: "second",
            name: "unload",
            shown: "tool unload(value): Second pinned tool",
          },
        ],
      };
      const items = itemsByBelt[name];
      return items
        ? { status: "loaded", items }
        : { status: "refused", message: "Unknown synthetic belt" };
    },
    async runTool() {
      return "unused";
    },
    async readSkill() {
      return "unused";
    },
    async status(state) {
      return `Loaded: ${Object.keys(state.loads).sort().join(", ") || "nothing"}`;
    },
  };
}

let nextId = 0;

async function request(server, method, params) {
  const id = `roundtrip-${++nextId}`;
  const response = await server.handle({
    jsonrpc: "2.0",
    id,
    method,
    ...(params === undefined ? {} : { params }),
  });
  assert.ok(response);
  assert.equal(response.id, id);
  assert.equal(response.error, undefined);
  return response.result;
}

async function assertInitializationAndCatalogue(
  server,
  expectedInstructionText,
) {
  const initialized = await request(server, "initialize", {});
  assert.equal(initialized.instructions, expectedInstructionText);
  assert.equal(initialized.capabilities.tools.listChanged, false);

  const listed = await request(server, "tools/list");
  assert.equal(listed.tools.length, 6);
  assert.deepEqual(
    listed.tools.map((tool) => tool.name),
    expectedNames,
  );
  assert.deepEqual(listed.tools, expectedTools);
}

async function assertStatus(server, expectedBelts) {
  const result = await request(server, "tools/call", {
    name: "status",
    arguments: {},
  });
  assert.equal(result.isError, undefined);
  assert.equal(
    result.content[0].text,
    `Loaded: ${expectedBelts.join(", ") || "nothing"}\nOwn tools: ${ownToolTokens(false)} tokens`,
  );
}

test("pinned instructions round-trip without changing the fixed tool catalogue", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "fixed-tools-instruction-roundtrip-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const backend = inertBackend();
  const first = await createServer({
    backend,
    root,
    sessionId: "instruction-roundtrip-session",
    codeMode: false,
    pinned: { belts: ["first-belt"] },
  });
  const firstInstructions = `${serverInstructions} Already loaded: search. Pinned tools; definitions unavailable in normal mode: first/load.`;

  await assertInitializationAndCatalogue(first, firstInstructions);
  await assertStatus(first, ["first-belt"]);

  const reopened = await createServer({
    backend,
    root,
    sessionId: "instruction-roundtrip-session",
    codeMode: false,
    pinned: { belts: ["second-belt"] },
  });
  const reopenedInstructions = `${serverInstructions} Already loaded: status. Pinned tools; definitions unavailable in normal mode: second/unload.`;

  await assertInitializationAndCatalogue(reopened, reopenedInstructions);
  await assertStatus(reopened, ["first-belt", "second-belt"]);
});
