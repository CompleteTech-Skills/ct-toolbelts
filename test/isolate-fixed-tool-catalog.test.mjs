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

function inertBackend() {
  return {
    async search() {
      return "";
    },
    async load() {
      return { status: "refused", message: "" };
    },
    async runTool() {
      return { content: [] };
    },
    async readSkill() {
      return "";
    },
    async status() {
      return "";
    },
  };
}

async function toolsList(server) {
  return (await server.handle({ jsonrpc: "2.0", id: 1, method: "tools/list" }))
    .result.tools;
}

function corrupt(tools) {
  tools.pop();
  const search = tools.find((tool) => tool.name === "search");
  search.description = "changed";
  search.inputSchema.required.push("injected");
  search.inputSchema.properties.type.enum[0] = "changed";
  search.annotations.readOnlyHint = false;
  search.annotations.injected = true;
}

test("fixed tool definitions and each tools/list result are isolated", async (t) => {
  const expected = fixedTools(false);
  const expectedNames = expected.map((tool) => tool.name);
  const expectedDescriptions = expected.map((tool) => tool.description);
  const expectedAnnotations = expected.map((tool) => tool.annotations);
  const expectedTokens = ownToolTokens(false);

  const direct = fixedTools(false);
  corrupt(direct);
  assert.deepEqual(
    fixedTools(false).map((tool) => tool.name),
    expectedNames,
  );
  assert.deepEqual(
    fixedTools(false).map((tool) => tool.description),
    expectedDescriptions,
  );
  assert.deepEqual(
    fixedTools(false).map((tool) => tool.annotations),
    expectedAnnotations,
  );
  assert.deepEqual(fixedTools(false)[0].inputSchema.required, ["query"]);
  assert.deepEqual(fixedTools(false)[0].inputSchema.properties.type.enum, [
    "skill",
    "tool",
    "belt",
  ]);
  assert.equal(ownToolTokens(false), expectedTokens);

  const roots = await Promise.all([
    mkdtemp(join(tmpdir(), "fixed-tools-one-")),
    mkdtemp(join(tmpdir(), "fixed-tools-two-")),
  ]);
  t.after(() =>
    Promise.all(
      roots.map((root) => rm(root, { recursive: true, force: true })),
    ),
  );
  const [rootOne, rootTwo] = await Promise.all(
    roots.map((root) => realpath(root)),
  );
  const [first, second] = await Promise.all([
    createServer({ backend: inertBackend(), root: rootOne, sessionId: "one" }),
    createServer({ backend: inertBackend(), root: rootTwo, sessionId: "two" }),
  ]);

  corrupt(await toolsList(first));
  for (const server of [first, second]) {
    const tools = await toolsList(server);
    assert.deepEqual(
      tools.map((tool) => tool.name),
      expectedNames,
    );
    assert.deepEqual(
      tools.map((tool) => tool.description),
      expectedDescriptions,
    );
    assert.deepEqual(
      tools.map((tool) => tool.annotations),
      expectedAnnotations,
    );
    assert.deepEqual(tools[0].inputSchema.required, ["query"]);
    assert.deepEqual(tools[0].inputSchema.properties.type.enum, [
      "skill",
      "tool",
      "belt",
    ]);
  }
  assert.equal(ownToolTokens(false), expectedTokens);
});
