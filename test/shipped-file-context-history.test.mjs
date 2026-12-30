import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createSkillReader,
  describeSkill,
} from "../packages/server/src/skill-delivery.ts";
import { createServer } from "../packages/server/src/mcp-server.ts";
import { scoreSession } from "../packages/server/src/session-score-input.ts";
import { openSession } from "../packages/server/src/session-state.ts";

const NAME = "synthetic-history";
const FIRST_FILE = "references/first.md";
const SAME_TEXT_FILE = "references/same-text.md";
const BINARY_FILE = "attachments/example.png";
const DESCRIPTION = "A synthetic context accounting fixture";
const INSTRUCTIONS = `---\nname: ${NAME}\ndescription: ${DESCRIPTION}\n---\nSynthetic main instructions remain hidden until read.\n`;
const SHIPPED_TEXT = "Repeated reference content 🧭\n";
const characters = (text) => [...text].length;

async function call(server, id, name, args = {}) {
  const response = await server.handle({
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name, arguments: args },
  });
  assert.equal(response.error, undefined, JSON.stringify(response));
  return response.result;
}

test("shipped skill file reads persist delivered context and score after reopen", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "shipped-file-context-history-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const folderPath = join(root, "fixture-skill");
  await mkdir(join(folderPath, "references"), { recursive: true });
  await mkdir(join(folderPath, "attachments"), { recursive: true });
  await writeFile(join(folderPath, "SKILL.md"), INSTRUCTIONS);
  await writeFile(join(folderPath, FIRST_FILE), SHIPPED_TEXT);
  await writeFile(join(folderPath, SAME_TEXT_FILE), SHIPPED_TEXT);
  const binary = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x01]);
  await writeFile(join(folderPath, BINARY_FILE), binary);

  const folder = {
    path: await realpath(folderPath),
    files: ["SKILL.md", FIRST_FILE, SAME_TEXT_FILE, BINARY_FILE],
    identity: {
      repository: "example/synthetic-skills",
      folder: NAME,
      commit: "synthetic-fixture",
    },
  };
  const skill = await describeSkill(NAME, folder);
  let loaded = false;
  const reader = createSkillReader((name) => name === NAME && loaded);
  reader.add(skill);
  const backend = {
    async search() {
      return "none";
    },
    async load(name) {
      if (name !== NAME) return { status: "refused", message: "not found" };
      loaded = true;
      return {
        status: "loaded",
        items: [{ kind: "skill", name: skill.name, shown: skill.shown }],
      };
    },
    async unload() {
      loaded = false;
    },
    async runTool() {
      throw new Error("not used");
    },
    readSkill: (name, file) => reader.read(name, file),
    async status() {
      return "synthetic fixture";
    },
  };
  const sessionId = "synthetic-shipped-file-history";
  let server = await createServer({ backend, root, sessionId });

  const load = await call(server, 1, "load", { name: NAME });
  assert.equal(load.isError, undefined);
  assert.match(load.content[0].text, new RegExp(DESCRIPTION));
  assert.doesNotMatch(
    load.content[0].text,
    /Synthetic main instructions|references\/|example\.png/,
  );

  const first = await call(server, 2, "read_skill", {
    name: NAME,
    file: FIRST_FILE,
  });
  assert.equal(first.content[0].text, SHIPPED_TEXT);
  const instructions = await call(server, 3, "read_skill", { name: NAME });
  assert.match(
    instructions.content[0].text,
    /Synthetic main instructions remain hidden until read/,
  );
  const repeated = await call(server, 4, "read_skill", {
    name: NAME,
    file: FIRST_FILE,
  });
  assert.equal(repeated.content[0].text, SHIPPED_TEXT);
  const sameText = await call(server, 5, "read_skill", {
    name: NAME,
    file: SAME_TEXT_FILE,
  });
  assert.equal(sameText.content[0].text, SHIPPED_TEXT);
  assert.notEqual(FIRST_FILE, SAME_TEXT_FILE);

  const binaryResult = await call(server, 6, "read_skill", {
    name: NAME,
    file: BINARY_FILE,
  });
  const binaryDescription = `${join(folder.path, BINARY_FILE)} (${binary.length} bytes; content omitted)`;
  assert.equal(binaryResult.content.length, 1);
  assert.equal(binaryResult.content[0].text, binaryDescription);
  assert.doesNotMatch(binaryResult.content[0].text, /\u0000|PNG/);

  const reopenedState = (await openSession(root, sessionId)).state;
  const parts = reopenedState.contextParts[`skill:${NAME}`];
  assert.deepEqual(parts, {
    shown: characters(skill.shown),
    [`file:${FIRST_FILE}`]: characters(first.content[0].text),
    instructions: characters(instructions.content[0].text),
    [`file:${SAME_TEXT_FILE}`]: characters(sameText.content[0].text),
    [`file:${BINARY_FILE}`]: characters(binaryResult.content[0].text),
  });
  const expectedTokens = Math.ceil(
    Object.values(parts).reduce((total, count) => total + count, 0) / 4,
  );
  assert.equal(reopenedState.inContext[`skill:${NAME}`].tokens, expectedTokens);
  const reopenedScore = scoreSession(reopenedState, { totalContext: 20_000 });
  assert.equal(reopenedScore.itemCount, 1);
  assert.equal(reopenedScore.tokensUsed, expectedTokens);

  server = await createServer({ backend, root, sessionId });
  const afterReopenRead = await call(server, 7, "read_skill", {
    name: NAME,
    file: SAME_TEXT_FILE,
  });
  assert.equal(afterReopenRead.content[0].text, SHIPPED_TEXT);
  const afterReopenState = (await openSession(root, sessionId)).state;
  assert.deepEqual(
    scoreSession(afterReopenState, { totalContext: 20_000 }),
    reopenedScore,
  );

  const unload = await call(server, 8, "unload", { name: NAME });
  assert.equal(unload.isError, undefined);
  const refused = await call(server, 9, "read_skill", {
    name: NAME,
    file: FIRST_FILE,
  });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /synthetic-history is not loaded/);
});
