import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createServer,
  fixedTools,
  ownToolTokens,
} from "../packages/server/src/mcp-server.ts";

const SESSION_ID = "legacy-parts-session";
const SKILL = "legacy-guide";
const SUMMARY = "skill legacy-guide: initial summary";
const FIRST_FILE = "references/first.md";
const NEW_FILE = "references/new.md";
const TOOL = {
  kind: "tool",
  server: "synthetic",
  name: "inspect",
  shown: "tool synthetic/inspect: inert tool",
};

function createBackend() {
  const contents = new Map([
    [FIRST_FILE, "First reference content."],
    [NEW_FILE, "New reference content, added after restart."],
  ]);
  return {
    async search() {
      return "";
    },
    async load() {
      return { status: "refused", message: "unused" };
    },
    async unload() {},
    async runTool() {
      return { content: [{ type: "text", text: "unused" }] };
    },
    async readSkill(name, file) {
      assert.equal(name, SKILL);
      assert.ok(contents.has(file), `unexpected file ${String(file)}`);
      return contents.get(file);
    },
    async status(state) {
      return JSON.stringify({
        loads: state.loads,
        inContext: state.inContext,
        contextParts: state.contextParts,
        contextPartsUnit: state.contextPartsUnit,
      });
    },
  };
}

async function openClient(root) {
  const server = await createServer({
    backend: createBackend(),
    root,
    sessionId: SESSION_ID,
  });
  let id = 0;
  async function send(method, params) {
    return server.handle({
      jsonrpc: "2.0",
      id: ++id,
      method,
      ...(params === undefined ? {} : { params }),
    });
  }
  async function status() {
    const response = await send("tools/call", {
      name: "status",
      arguments: {},
    });
    assert.equal(response.result.isError, undefined);
    const text = response.result.content[0].text;
    const suffix = `\nOwn tools: ${ownToolTokens(false)} tokens`;
    assert.ok(text.endsWith(suffix));
    return JSON.parse(text.slice(0, -suffix.length));
  }
  async function read(file) {
    const response = await send("tools/call", {
      name: "read_skill",
      arguments: { name: SKILL, file },
    });
    assert.equal(
      response.result.isError,
      undefined,
      response.result.content[0].text,
    );
    return response.result.content[0].text;
  }
  return { send, status, read };
}

test("legacy context parts survive reads and a server restart", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "session-parts-format-continuity-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const sessionPath = join(
    root,
    `${createHash("sha256").update(SESSION_ID).digest("hex")}.json`,
  );
  const legacyParts = {
    shown: 9,
    instructions: 13,
    [`file:${FIRST_FILE}`]: 17,
    "file:references/older.md": 21,
  };
  const legacySkillTokens = Math.ceil(
    Object.values(legacyParts).reduce((total, value) => total + value, 0),
  );
  const legacyState = {
    loads: {
      "legacy-belt": [{ kind: "skill", name: SKILL, shown: SUMMARY }, TOOL],
    },
    inContext: {
      [`skill:${SKILL}`]: {
        kind: "skill",
        name: SKILL,
        tokens: legacySkillTokens,
      },
      "tool:synthetic/inspect": {
        kind: "tool",
        name: "synthetic/inspect",
        tokens: 19,
      },
    },
    contextParts: { [`skill:${SKILL}`]: legacyParts },
  };
  await writeFile(sessionPath, JSON.stringify(legacyState));

  const expectedTools = fixedTools(false);
  assert.deepEqual(
    expectedTools.map(({ name }) => name),
    ["search", "load", "unload", "run_tool", "read_skill", "status"],
  );

  let client = await openClient(root);
  assert.deepEqual(
    (await client.send("tools/list")).result.tools,
    expectedTools,
  );
  const before = await client.status();
  assert.deepEqual(before.loads, legacyState.loads);
  assert.deepEqual(before.inContext, legacyState.inContext);
  const normalizedLegacyParts = Object.fromEntries(
    Object.entries(legacyParts).map(([part, tokens]) => [part, tokens * 4]),
  );
  assert.deepEqual(
    before.contextParts[`skill:${SKILL}`],
    normalizedLegacyParts,
  );
  assert.equal(before.contextPartsUnit, "characters");

  assert.equal(await client.read(FIRST_FILE), "First reference content.");
  const afterReread = await client.status();
  assert.deepEqual(afterReread.contextParts[`skill:${SKILL}`], {
    ...normalizedLegacyParts,
    [`file:${FIRST_FILE}`]: Math.max(legacyParts[`file:${FIRST_FILE}`] * 4, 24),
  });
  assert.equal(afterReread.contextPartsUnit, "characters");
  assert.equal(afterReread.inContext["tool:synthetic/inspect"].tokens, 19);
  assert.deepEqual(afterReread.loads, legacyState.loads);

  assert.equal(
    await client.read(NEW_FILE),
    "New reference content, added after restart.",
  );
  const afterNewReference = await client.status();
  assert.deepEqual(afterNewReference.contextParts[`skill:${SKILL}`], {
    ...afterReread.contextParts[`skill:${SKILL}`],
    [`file:${NEW_FILE}`]: 43,
  });
  assert.equal(afterNewReference.inContext[`skill:${SKILL}`].tokens, 71);
  assert.equal(
    afterNewReference.inContext["tool:synthetic/inspect"].tokens,
    19,
  );

  client = await openClient(root);
  assert.deepEqual(
    (await client.send("tools/list")).result.tools,
    expectedTools,
  );
  const afterRestart = await client.status();
  assert.deepEqual(afterRestart, afterNewReference);
  assert.deepEqual(afterRestart.loads, legacyState.loads);
  assert.equal(afterRestart.inContext["tool:synthetic/inspect"].tokens, 19);
  assert.deepEqual(afterRestart.contextParts[`skill:${SKILL}`], {
    ...normalizedLegacyParts,
    [`file:${FIRST_FILE}`]: 68,
    [`file:${NEW_FILE}`]: 43,
  });
});
