import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createServer, serve } from "../packages/server/src/mcp-server.ts";

test("fixed tool results preserve multiline skill text in line framed responses", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "fixed-tools-multiline-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const skillDir = join(root, "synthetic-skill");
  await mkdir(skillDir);
  const instructions =
    'First line\r\nSecond line with \\\\ and "quotes"\nThird line: 𐐷 🌱\rFourth line';
  const instructionsPath = join(skillDir, "SKILL.md");
  await writeFile(instructionsPath, instructions, "utf8");

  const skill = {
    kind: "skill",
    name: "synthetic-skill",
    shown: "skill synthetic-skill: Synthetic fixture",
  };
  const server = await createServer({
    root,
    sessionId: "multiline-session",
    backend: {
      async search() {
        return "unused";
      },
      async load(name) {
        assert.equal(name, "synthetic-skill");
        return { status: "loaded", items: [skill] };
      },
      async runTool() {
        throw new Error("unexpected tool call");
      },
      async readSkill(name) {
        assert.equal(name, "synthetic-skill");
        return readFile(instructionsPath, "utf8");
      },
      async status(state) {
        return `Loaded: ${Object.keys(state.loads).join(", ") || "nothing"}`;
      },
    },
  });

  const requests = [
    { id: 11, method: "tools/list" },
    {
      id: 12,
      method: "tools/call",
      params: { name: "load", arguments: { name: "synthetic-skill" } },
    },
    {
      id: 13,
      method: "tools/call",
      params: { name: "read_skill", arguments: { name: "synthetic-skill" } },
    },
    {
      id: 14,
      method: "tools/call",
      params: { name: "read_skill", arguments: { name: "synthetic-skill" } },
    },
    {
      id: 15,
      method: "tools/call",
      params: { name: "status", arguments: {} },
    },
    { id: 16, method: "tools/list" },
    {
      id: 17,
      method: "tools/call",
      params: { name: "unload", arguments: { name: "synthetic-skill" } },
    },
    { id: 18, method: "tools/list" },
  ];
  const writes = [];
  await serve(
    server,
    {
      async *[Symbol.asyncIterator]() {
        for (const request of requests)
          yield `${JSON.stringify({ jsonrpc: "2.0", ...request })}\n`;
      },
    },
    {
      write(line) {
        writes.push(line);
        return true;
      },
    },
  );

  assert.equal(writes.length, requests.length);
  const responses = writes.map((line) => {
    assert.ok(line.endsWith("\n"));
    return JSON.parse(line);
  });
  assert.deepEqual(
    responses.map((response) => response.id),
    requests.map((request) => request.id),
  );
  assert.equal(responses[2].result.content[0].text, instructions);
  assert.equal(responses[3].result.content[0].text, instructions);
  assert.match(responses[4].result.content[0].text, /Loaded: synthetic-skill/);

  const initialCatalog = responses[0].result.tools;
  assert.deepEqual(
    initialCatalog.map((tool) => tool.name),
    ["search", "load", "unload", "run_tool", "read_skill", "status"],
  );
  assert.deepEqual(responses[5].result.tools, initialCatalog);
  assert.deepEqual(responses[7].result.tools, initialCatalog);
});
