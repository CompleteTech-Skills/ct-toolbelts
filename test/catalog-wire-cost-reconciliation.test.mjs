import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fixedCatalogCostAttribution } from "../packages/core/src/fixed-catalog-cost-attribution.ts";
import { createServer } from "../packages/server/src/mcp-server.ts";

const names = ["search", "load", "unload", "run_tool", "read_skill", "status"];
const unicodeCharacters = (value) => Array.from(value).length;

function emptyBackend() {
  return {
    async search() {
      return "";
    },
    async load() {
      return { status: "refused", message: "unused" };
    },
    async unload() {},
    async runTool() {
      return { content: [{ type: "text", text: "" }] };
    },
    async readSkill() {
      return "";
    },
    async status() {
      return "";
    },
  };
}

async function discovery(server, id) {
  const initializeReply = await server.handle({
    jsonrpc: "2.0",
    id,
    method: "initialize",
    params: { protocolVersion: "2025-11-25" },
  });
  const listReply = await server.handle({
    jsonrpc: "2.0",
    id: `${id}:list`,
    method: "tools/list",
  });
  assert.ok(initializeReply?.result);
  assert.ok(listReply?.result);
  return {
    envelope: {
      tools: listReply.result.tools,
      instructions: initializeReply.result.instructions,
    },
    wireReplies: [initializeReply, listReply],
  };
}

test("wire discovery replies reconcile to the fixed catalog envelope", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "catalog-wire-cost-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const server = await createServer({
    backend: emptyBackend(),
    root,
    sessionId: "first-session",
  });
  const short = await discovery(server, 1);
  const escapedLongId = 'initialize "quoted" \\ slash\nline 🧰';
  const repeated = await discovery(server, escapedLongId);
  const freshServer = await createServer({
    backend: emptyBackend(),
    root,
    sessionId: "fresh-session",
  });
  const fresh = await discovery(freshServer, "fresh-session-with-a-long-id");

  for (const captured of [short, repeated, fresh]) {
    assert.deepEqual(
      captured.envelope.tools.map((tool) => tool.name),
      names,
    );
    assert.equal(captured.envelope.tools.length, 6);
    assert.ok(!captured.envelope.instructions.includes("\n"));
    assert.ok(unicodeCharacters(captured.envelope.instructions) <= 250);
  }

  const attribution = (captured) =>
    fixedCatalogCostAttribution(
      captured.envelope.tools,
      captured.envelope.instructions,
    );
  const firstAttribution = attribution(short);
  const serializedEnvelope = JSON.stringify(short.envelope);
  const independentCharacters = unicodeCharacters(serializedEnvelope);
  assert.equal(firstAttribution.totalCharacters, independentCharacters);
  assert.equal(
    firstAttribution.estimatedTokens,
    Math.ceil(independentCharacters / 4),
  );

  const breakdown = firstAttribution.tools;
  assert.deepEqual(attribution(repeated).tools, breakdown);
  assert.deepEqual(attribution(fresh).tools, breakdown);
  assert.equal(attribution(repeated).totalCharacters, independentCharacters);
  assert.equal(attribution(fresh).totalCharacters, independentCharacters);

  const individualRoundedDefinitions = breakdown.reduce(
    (sum, tool) => sum + Math.ceil(tool.characters / 4),
    0,
  );
  assert.notEqual(
    individualRoundedDefinitions,
    firstAttribution.estimatedTokens,
  );

  const wireCharacterCounts = [short, repeated, fresh].map(({ wireReplies }) =>
    wireReplies.map((reply) => unicodeCharacters(JSON.stringify(reply))),
  );
  assert.notDeepEqual(wireCharacterCounts[0], wireCharacterCounts[1]);
  assert.notDeepEqual(wireCharacterCounts[1], wireCharacterCounts[2]);
  assert.equal(short.wireReplies[1].id, "1:list");
  assert.equal(repeated.wireReplies[0].id, escapedLongId);
  assert.equal(fresh.wireReplies[0].id, "fresh-session-with-a-long-id");
});
