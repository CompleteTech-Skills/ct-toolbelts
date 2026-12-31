import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import {
  createServer,
  fixedTools,
  ownToolTokens,
} from "../packages/server/src/mcp-server.ts";
import {
  createSkillReader,
  describeSkill,
} from "../packages/server/src/skill-delivery.ts";

const REPOSITORY = "example-org/synthetic-skills";
const SKILL_NAME = "empty-ref-skill";
const FOLDER = `skills/${SKILL_NAME}`;
const EMPTY_FILE = "references/empty.txt";
const NONEMPTY_FILE = "references/nonempty.txt";
const MISSING_FILE = "references/missing.txt";
const DESCRIPTION = "Synthetic skill with an empty reference file";
const INSTRUCTION_SENTINEL = "INSTRUCTIONS-BODY-ONLY-SENTINEL";
const NONEMPTY_SENTINEL = "NONEMPTY-REFERENCE-ONLY-SENTINEL";
const INSTRUCTIONS_TEXT = [
  "---",
  `name: ${SKILL_NAME}`,
  `description: ${DESCRIPTION}`,
  "---",
  INSTRUCTION_SENTINEL,
  "Read the reference files only when requested.",
  "",
].join("\n");
const NONEMPTY_TEXT = `${NONEMPTY_SENTINEL}\n`;
const EXPECTED_SHOWN = `skill ${SKILL_NAME}: ${DESCRIPTION}`;
const EXPECTED_TOOL_NAMES = [
  "search",
  "load",
  "unload",
  "run_tool",
  "read_skill",
  "status",
];

function snapshot(files) {
  const trees = {};
  const objectId = (type, bytes) =>
    createHash("sha1")
      .update(Buffer.from(`${type} ${bytes.length}\0`))
      .update(bytes)
      .digest("hex");
  const tree = (...entries) => {
    const bytes = Buffer.concat(
      entries.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", bytes);
    trees[id] = bytes.toString("base64");
    return id;
  };
  const directories = new Map();
  for (const [path, contents] of Object.entries(files)) {
    const parts = path.split("/");
    let children = directories;
    for (const part of parts.slice(0, -1)) {
      if (!children.has(part)) children.set(part, new Map());
      children = children.get(part);
    }
    children.set(parts.at(-1), Buffer.from(contents));
  }
  const makeTree = (entries) =>
    tree(
      ...[...entries]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([name, value]) =>
          value instanceof Map
            ? ["40000", name, makeTree(value)]
            : ["100644", name, objectId("blob", value)],
        ),
    );
  const skillTree = makeTree(directories);
  const root = tree([
    "40000",
    "skills",
    tree(["40000", SKILL_NAME, skillTree]),
  ]);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${root}\nauthor ${author}\ncommitter ${author}\n\nsynthetic empty reference fixture\n`,
  );
  return {
    repository: REPOSITORY,
    folder: FOLDER,
    commit: objectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: Object.entries(files).map(([path, contents]) => ({
      path,
      kind: "file",
      executable: false,
      bytes: Buffer.from(contents),
    })),
  };
}

function charCount(text) {
  return [...text].length;
}

function expectedTokens(parts) {
  return Math.ceil(Object.values(parts).reduce((a, b) => a + b, 0) / 4);
}

function parseStatus(statusText) {
  const suffix = `\nOwn tools: ${ownToolTokens(false)} tokens`;
  assert.equal(statusText.endsWith(suffix), true);
  return JSON.parse(statusText.slice(0, -suffix.length));
}

function createRealSkillBackend(cachedFolder) {
  const loaded = new Set();
  const reader = createSkillReader((name) => loaded.has(name));
  const readCalls = [];

  const backend = {
    async search() {
      return "none";
    },
    async load(name) {
      if (name !== SKILL_NAME) {
        return { status: "refused", message: `${name} not found` };
      }
      const skill = await describeSkill(SKILL_NAME, cachedFolder);
      reader.add(skill);
      loaded.add(SKILL_NAME);
      return {
        status: "loaded",
        items: [{ kind: "skill", name: skill.name, shown: skill.shown }],
      };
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
      throw new Error("no tools in fixture");
    },
    async readSkill(name, file) {
      readCalls.push([name, file]);
      return reader.read(name, file);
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

  return { backend, reader, readCalls };
}

async function openClient(backend, root, sessionId) {
  const server = await createServer({ backend, root, sessionId });
  let nextId = 1;
  const send = (method, params) =>
    server.handle({
      jsonrpc: "2.0",
      id: nextId++,
      method,
      ...(params === undefined ? {} : { params }),
    });
  const listTools = async () => (await send("tools/list")).result.tools;
  const callTool = async (name, args = {}) =>
    (await send("tools/call", { name, arguments: args })).result;
  const status = async () => {
    const result = await callTool("status");
    assert.equal(result.isError, undefined);
    return parseStatus(result.content[0].text);
  };
  return { listTools, callTool, status };
}

test("empty shipped reference succeeds with zero characters while missing file errors across reopen and unload", async (t) => {
  const base = await realpath(
    await mkdtemp(join(tmpdir(), "skill-file-empty-read-reopen-")),
  );
  t.after(() => rm(base, { recursive: true, force: true }));

  const cacheRoot = join(base, "cache");
  const sessionRoot = join(base, "session");
  const sessionId = "empty-reference-session";

  const fixtureSnapshot = snapshot({
    "SKILL.md": INSTRUCTIONS_TEXT,
    [EMPTY_FILE]: "",
    [NONEMPTY_FILE]: NONEMPTY_TEXT,
  });
  const cachedFolder = await cacheSkillFolder({
    ...fixtureSnapshot,
    cacheRoot,
    readSnapshot: async () => fixtureSnapshot,
  });

  const { backend, reader, readCalls } = createRealSkillBackend(cachedFolder);
  const expectedTools = fixedTools(false);
  assert.deepEqual(
    expectedTools.map((tool) => tool.name),
    EXPECTED_TOOL_NAMES,
  );

  const skillKey = `skill:${SKILL_NAME}`;
  const shownChars = charCount(EXPECTED_SHOWN);
  const nonemptyChars = charCount(NONEMPTY_TEXT);
  const expectedInstructionsDelivery = `${INSTRUCTIONS_TEXT}\n\nFolder: ${cachedFolder.path}\nOther shipped files: ${EMPTY_FILE}, ${NONEMPTY_FILE}. Pass the file path as file to read one.`;
  const instructionsChars = charCount(expectedInstructionsDelivery);

  let client = await openClient(backend, sessionRoot, sessionId);
  assert.deepEqual(await client.listTools(), expectedTools);

  // Stage 1: load summary only
  const loadResult = await client.callTool("load", { name: SKILL_NAME });
  assert.equal(loadResult.isError, undefined);
  assert.deepEqual(JSON.parse(loadResult.content[0].text), {
    status: "loaded",
    items: [{ kind: "skill", name: SKILL_NAME, shown: EXPECTED_SHOWN }],
  });
  assert.doesNotMatch(
    loadResult.content[0].text,
    new RegExp(INSTRUCTION_SENTINEL),
  );
  assert.doesNotMatch(
    loadResult.content[0].text,
    new RegExp(NONEMPTY_SENTINEL),
  );

  const afterLoadParts = { shown: shownChars };
  const afterLoad = await client.status();
  assert.deepEqual(afterLoad, {
    loads: {
      [SKILL_NAME]: [
        { kind: "skill", name: SKILL_NAME, shown: EXPECTED_SHOWN },
      ],
    },
    inContext: {
      [skillKey]: {
        kind: "skill",
        name: SKILL_NAME,
        tokens: expectedTokens(afterLoadParts),
      },
    },
    contextParts: { [skillKey]: afterLoadParts },
    contextPartsUnit: "characters",
  });

  // Stage 2: requesting a missing file fails without changing persisted accounting
  const missingResult = await client.callTool("read_skill", {
    name: SKILL_NAME,
    file: MISSING_FILE,
  });
  assert.equal(missingResult.isError, true);
  assert.equal(
    missingResult.content[0].text,
    `File is not shipped with this skill: ${MISSING_FILE}`,
  );
  assert.deepEqual(await client.status(), afterLoad);
  assert.deepEqual(readCalls, [[SKILL_NAME, MISSING_FILE]]);

  // Stage 3: requesting the zero-byte shipped file succeeds and adds zero characters
  const emptyResult = await client.callTool("read_skill", {
    name: SKILL_NAME,
    file: EMPTY_FILE,
  });
  assert.equal(emptyResult.isError, undefined);
  assert.equal(emptyResult.content[0].text, "");
  assert.doesNotMatch(
    emptyResult.content[0].text,
    new RegExp(INSTRUCTION_SENTINEL),
  );
  assert.doesNotMatch(
    emptyResult.content[0].text,
    new RegExp(NONEMPTY_SENTINEL),
  );

  const afterEmptyParts = {
    shown: shownChars,
    [`file:${EMPTY_FILE}`]: 0,
  };
  const afterEmpty = await client.status();
  assert.deepEqual(afterEmpty, {
    loads: afterLoad.loads,
    inContext: {
      [skillKey]: {
        kind: "skill",
        name: SKILL_NAME,
        tokens: expectedTokens(afterEmptyParts),
      },
    },
    contextParts: { [skillKey]: afterEmptyParts },
    contextPartsUnit: "characters",
  });
  assert.equal(
    afterEmpty.inContext[skillKey].tokens,
    afterLoad.inContext[skillKey].tokens,
  );

  // Stage 4: requesting the nonempty sibling delivers only that file
  const nonemptyResult = await client.callTool("read_skill", {
    name: SKILL_NAME,
    file: NONEMPTY_FILE,
  });
  assert.equal(nonemptyResult.isError, undefined);
  assert.equal(nonemptyResult.content[0].text, NONEMPTY_TEXT);
  assert.doesNotMatch(
    nonemptyResult.content[0].text,
    new RegExp(INSTRUCTION_SENTINEL),
  );

  const afterNonemptyParts = {
    shown: shownChars,
    [`file:${EMPTY_FILE}`]: 0,
    [`file:${NONEMPTY_FILE}`]: nonemptyChars,
  };
  const afterNonempty = await client.status();
  assert.deepEqual(afterNonempty, {
    loads: afterLoad.loads,
    inContext: {
      [skillKey]: {
        kind: "skill",
        name: SKILL_NAME,
        tokens: expectedTokens(afterNonemptyParts),
      },
    },
    contextParts: { [skillKey]: afterNonemptyParts },
    contextPartsUnit: "characters",
  });
  assert.equal(afterNonempty.contextParts[skillKey][`file:${EMPTY_FILE}`], 0);
  assert.equal(
    afterNonempty.contextParts[skillKey][`file:${NONEMPTY_FILE}`],
    nonemptyChars,
  );
  assert.equal(
    Object.hasOwn(afterNonempty.contextParts[skillKey], "instructions"),
    false,
  );

  // Stage 5: reopen session and verify persistence before reading instructions
  client = await openClient(backend, sessionRoot, sessionId);
  assert.deepEqual(await client.listTools(), expectedTools);
  assert.deepEqual(await client.status(), afterNonempty);

  const instructionsResult = await client.callTool("read_skill", {
    name: SKILL_NAME,
  });
  assert.equal(instructionsResult.isError, undefined);
  assert.equal(
    instructionsResult.content[0].text,
    expectedInstructionsDelivery,
  );
  assert.doesNotMatch(
    instructionsResult.content[0].text,
    new RegExp(NONEMPTY_SENTINEL),
  );

  const afterInstructionsParts = {
    shown: shownChars,
    [`file:${EMPTY_FILE}`]: 0,
    [`file:${NONEMPTY_FILE}`]: nonemptyChars,
    instructions: instructionsChars,
  };
  const afterInstructions = await client.status();
  assert.deepEqual(afterInstructions, {
    loads: afterLoad.loads,
    inContext: {
      [skillKey]: {
        kind: "skill",
        name: SKILL_NAME,
        tokens: expectedTokens(afterInstructionsParts),
      },
    },
    contextParts: { [skillKey]: afterInstructionsParts },
    contextPartsUnit: "characters",
  });

  // Confirm reopened session retains instruction accounting as well
  client = await openClient(backend, sessionRoot, sessionId);
  assert.deepEqual(await client.status(), afterInstructions);

  // Stage 6: unload removes the skill from loaded state and from the reader
  const unloadResult = await client.callTool("unload", { name: SKILL_NAME });
  assert.equal(unloadResult.isError, undefined);
  assert.equal(reader.get(SKILL_NAME), undefined);

  const afterUnload = await client.status();
  assert.deepEqual(afterUnload, {
    loads: {},
    inContext: afterInstructions.inContext,
    contextParts: afterInstructions.contextParts,
    contextPartsUnit: "characters",
  });

  // Stage 7: repeat all reads after unload via server and verify reader is unavailable
  const callsBeforeUnloadReads = readCalls.length;
  for (const args of [
    { name: SKILL_NAME, file: EMPTY_FILE },
    { name: SKILL_NAME, file: NONEMPTY_FILE },
    { name: SKILL_NAME, file: MISSING_FILE },
    { name: SKILL_NAME },
  ]) {
    const refused = await client.callTool("read_skill", args);
    assert.equal(refused.isError, true);
    assert.equal(refused.content[0].text, `${SKILL_NAME} is not loaded`);
  }
  assert.equal(readCalls.length, callsBeforeUnloadReads);
  assert.deepEqual(await client.status(), afterUnload);

  // Directly verify the real skill reader itself rejects every target after unload
  for (const file of [EMPTY_FILE, NONEMPTY_FILE, MISSING_FILE, undefined]) {
    await assert.rejects(
      reader.read(SKILL_NAME, file),
      new RegExp(`${SKILL_NAME} is not loaded`),
    );
  }

  // Reopen once more after unload to verify persistence of unloaded state
  client = await openClient(backend, sessionRoot, sessionId);
  assert.deepEqual(await client.status(), afterUnload);
  const reopenedRefused = await client.callTool("read_skill", {
    name: SKILL_NAME,
    file: EMPTY_FILE,
  });
  assert.equal(reopenedRefused.isError, true);
  assert.equal(reopenedRefused.content[0].text, `${SKILL_NAME} is not loaded`);
  assert.equal(readCalls.length, callsBeforeUnloadReads);
});
