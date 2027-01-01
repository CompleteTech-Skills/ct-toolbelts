import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createServer } from "../packages/server/src/mcp-server.ts";
import { openSession } from "../packages/server/src/session-state.ts";
import {
  createSkillReader,
  describeSkill,
} from "../packages/server/src/skill-delivery.ts";

const SKILL_NAME = "size-boundary-skill";
const ALLOWED_FILE = "references/allowed.txt";
const OVERSIZED_FILE = "references/oversized.txt";
const MAX_FILE_BYTES = 256 * 1024;
const INSTRUCTIONS = [
  "---",
  `name: ${SKILL_NAME}`,
  "description: Synthetic size boundary fixture",
  "---",
  "SMALL_INSTRUCTIONS_SENTINEL",
  "Use either reference when needed.",
  "",
].join("\n");
const OVERSIZED_BODY_SENTINEL = "OVERSIZED_BODY_MUST_NOT_BE_RETURNED";
const ALLOWED_TEXT_AT_LIMIT = `${"界".repeat(Math.floor(MAX_FILE_BYTES / 3))}x`;
const OVERSIZED_TEXT = `${ALLOWED_TEXT_AT_LIMIT}é${OVERSIZED_BODY_SENTINEL}`;

function charCount(text) {
  return [...text].length;
}

test("oversized shipped file omission recovers across fixed reads and unload", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "skill-shipped-file-size-recovery-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const folderPath = join(root, "skill");
  await mkdir(join(folderPath, "references"), { recursive: true });
  await writeFile(join(folderPath, "SKILL.md"), INSTRUCTIONS);
  await writeFile(join(folderPath, ALLOWED_FILE), ALLOWED_TEXT_AT_LIMIT);
  await writeFile(join(folderPath, OVERSIZED_FILE), OVERSIZED_TEXT);
  assert.equal(Buffer.byteLength(ALLOWED_TEXT_AT_LIMIT), MAX_FILE_BYTES);
  assert.ok(Buffer.byteLength(OVERSIZED_TEXT) > MAX_FILE_BYTES);

  const folder = {
    path: folderPath,
    files: ["SKILL.md", ALLOWED_FILE, OVERSIZED_FILE],
    identity: {
      repository: "example/synthetic-skills",
      folder: `skills/${SKILL_NAME}`,
      commit: "1111111111111111111111111111111111111111",
    },
  };
  const skill = await describeSkill(SKILL_NAME, folder);
  const loaded = new Set();
  const reader = createSkillReader((name) => loaded.has(name));
  const backend = {
    async search() {
      return skill.shown;
    },
    async load(name) {
      if (name !== SKILL_NAME)
        return { status: "refused", message: `${name} is unavailable` };
      loaded.add(name);
      reader.add(skill);
      return { status: "loaded", items: [skill] };
    },
    async unload(items) {
      for (const item of items) {
        if (item.kind === "skill") {
          loaded.delete(item.name);
          reader.remove(item.name);
        }
      }
    },
    async runTool() {
      throw new Error("No tools in this synthetic skill");
    },
    readSkill: (name, file) => reader.read(name, file),
    async status() {
      return loaded.size ? `Loaded: ${[...loaded].join(", ")}` : "Loaded: none";
    },
  };
  const sessionRoot = join(root, "sessions");
  const sessionId = "size-boundary-session";
  let server = await createServer({ backend, root: sessionRoot, sessionId });
  let nextId = 1;
  async function call(tool, args = {}) {
    const response = await server.handle({
      jsonrpc: "2.0",
      id: nextId++,
      method: "tools/call",
      params: { name: tool, arguments: args },
    });
    assert.ok(response && "result" in response);
    return response.result;
  }
  async function callText(tool, args = {}) {
    const result = await call(tool, args);
    assert.equal(result.isError, undefined, result.content?.[0]?.text);
    return result.content[0].text;
  }
  async function readState() {
    return (await openSession(sessionRoot, sessionId)).state;
  }

  const loadedResult = JSON.parse(await callText("load", { name: SKILL_NAME }));
  assert.equal(loadedResult.status, "loaded");

  assert.equal(
    await callText("read_skill", { name: SKILL_NAME, file: ALLOWED_FILE }),
    ALLOWED_TEXT_AT_LIMIT,
  );
  const oversizedResult = await callText("read_skill", {
    name: SKILL_NAME,
    file: OVERSIZED_FILE,
  });
  assert.match(oversizedResult, /\(262\d+ bytes; content omitted\)$/);
  assert.doesNotMatch(oversizedResult, /OVERSIZED_BODY_MUST_NOT_BE_RETURNED/);

  let state = await readState();
  const parts = state.contextParts[`skill:${SKILL_NAME}`];
  assert.equal(state.contextPartsUnit, "characters");
  assert.equal(parts[`file:${ALLOWED_FILE}`], charCount(ALLOWED_TEXT_AT_LIMIT));
  assert.equal(parts[`file:${OVERSIZED_FILE}`], charCount(oversizedResult));
  assert.ok(parts[`file:${OVERSIZED_FILE}`] < charCount(OVERSIZED_TEXT));

  assert.match(
    await callText("read_skill", { name: SKILL_NAME }),
    /SMALL_INSTRUCTIONS_SENTINEL/,
  );
  assert.equal(
    await callText("read_skill", { name: SKILL_NAME, file: ALLOWED_FILE }),
    ALLOWED_TEXT_AT_LIMIT,
  );

  server = await createServer({ backend, root: sessionRoot, sessionId });
  assert.match(
    await callText("read_skill", { name: SKILL_NAME }),
    /SMALL_INSTRUCTIONS_SENTINEL/,
  );
  assert.equal(
    await callText("read_skill", { name: SKILL_NAME, file: ALLOWED_FILE }),
    ALLOWED_TEXT_AT_LIMIT,
  );
  state = await readState();
  assert.equal(state.contextPartsUnit, "characters");
  assert.equal(
    state.contextParts[`skill:${SKILL_NAME}`][`file:${OVERSIZED_FILE}`],
    charCount(oversizedResult),
  );

  await callText("unload", { name: SKILL_NAME });
  const afterUnload = await call("read_skill", {
    name: SKILL_NAME,
    file: ALLOWED_FILE,
  });
  assert.equal(afterUnload.isError, true);
  assert.match(
    afterUnload.content[0].text,
    /size-boundary-skill is not loaded/,
  );
  assert.equal(loaded.has(SKILL_NAME), false);
});
