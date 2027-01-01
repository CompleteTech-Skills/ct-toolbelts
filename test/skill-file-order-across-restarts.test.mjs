import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { mock } from "node:test";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import { createServer } from "../packages/server/src/mcp-server.ts";
import { openSession } from "../packages/server/src/session-state.ts";
import { createSkillBackend } from "../packages/server/src/skill-backend.ts";

const repository = "example-org/field-guides";
const folder = "bird-count";
const name = `${repository}/${folder}`;
const description = "Summarize a bird survey.";
const shown = `skill ${name}: ${description}`;
const markdown = [
  "---",
  `name: ${folder}`,
  `description: ${description}`,
  "---",
  "Group observations by habitat and total each species.",
  "",
].join("\n");
const file = "references/pond.md";
// The summary and notes total 108 characters. Counting UTF-16 units or
// rounding each part separately would add an extra token.
const notes = "At the pond 🦆\nThree mallards and a heron.";

// Seed the real cache once. Both sessions must use the same folder because
// its absolute path is part of the instruction text counted in context.
async function seedCache(cacheRoot) {
  const trees = {};
  const objectId = (type, bytes) =>
    createHash("sha1")
      .update(`${type} ${bytes.length}\0`)
      .update(bytes)
      .digest("hex");
  function tree(...entries) {
    const bytes = Buffer.concat(
      entries.flatMap(([mode, entry, id]) => [
        Buffer.from(`${mode} ${entry}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", bytes);
    trees[id] = bytes.toString("base64");
    return id;
  }
  const entries = [
    ["SKILL.md", markdown],
    [file, notes],
  ].map(([path, text]) => ({
    path,
    kind: "file",
    executable: false,
    bytes: Buffer.from(text),
  }));
  const references = tree([
    "100644",
    "pond.md",
    objectId("blob", entries[1].bytes),
  ]);
  const skill = tree(
    ["100644", "SKILL.md", objectId("blob", entries[0].bytes)],
    ["40000", "references", references],
  );
  const root = tree(["40000", folder, skill]);
  const commit = Buffer.from(`tree ${root}\n\nBird survey fixture\n`);
  return cacheSkillFolder({
    cacheRoot,
    repository,
    folder,
    commit: objectId("commit", commit),
    readSnapshot: async (identity) => ({
      ...identity,
      complete: true,
      entries,
      git: { commit: commit.toString("base64"), trees },
    }),
  });
}

async function openClient(root, sessionId, origins, identity) {
  const backend = createSkillBackend({
    origins,
    siteNames: ["fixture"],
    search: async () => ({
      found: [
        {
          source: "fixture",
          name: folder,
          repo: repository,
          path: folder,
          description,
        },
      ],
      skipped: [],
    }),
    locate: async () => identity,
    download: async (pin) =>
      cacheSkillFolder({
        ...pin,
        cacheRoot: join(root, "cache"),
        readSnapshot: async () => assert.fail("Expected the cached skill"),
      }),
    overrides: { list: async () => [], add: async () => {} },
    grants: { find: async () => undefined, save: async () => {} },
    ask: async () => "this-version",
    scanners: { names: ["fixture"], sendDataOut: false },
    scan: async () => ({ evidence: "passed", findings: [], failures: [] }),
    contextWindow: async () => 32000,
  });
  backend.readSkill = mock.fn(backend.readSkill);
  const server = await createServer({ root, sessionId, backend });
  let id = 0;
  async function call(tool, args, expectError = false) {
    const response = await server.handle({
      jsonrpc: "2.0",
      id: ++id,
      method: "tools/call",
      params: { name: tool, arguments: args },
    });
    assert.equal(response.error, undefined);
    const { content, isError } = response.result;
    assert.equal(isError, expectError ? true : undefined, content[0].text);
    assert.equal(content.length, 1);
    assert.equal(content[0].type, "text");
    assert.equal(typeof content[0].text, "string");
    return content[0].text;
  }
  return { call, readCount: () => backend.readSkill.mock.callCount() };
}

function expectedState(texts) {
  const key = `skill:${name}`;
  const parts = Object.fromEntries(
    Object.entries(texts).map(([part, text]) => [part, [...text].length]),
  );
  const tokens = Math.ceil([...Object.values(texts).join("")].length / 4);
  return {
    loads: { [name]: [{ kind: "skill", name, shown }] },
    inContext: { [key]: { kind: "skill", name, tokens } },
    contextParts: { [key]: parts },
    contextPartsUnit: "characters",
  };
}

async function exercise(root, cached, restart) {
  const sessionId = restart ? "restarted" : "control";
  const origins = new Map();
  const open = () => openClient(root, sessionId, origins, cached.identity);
  const state = async () => (await openSession(root, sessionId)).state;
  let client = await open();
  await client.call("search", { query: "bird survey" });
  assert.deepEqual(JSON.parse(await client.call("load", { name })), {
    status: "loaded",
    items: [{ kind: "skill", name, shown }],
  });
  const summary = expectedState({ shown });
  assert.deepEqual(await state(), summary);

  if (restart) client = await open();
  assert.deepEqual(await state(), summary);
  const withFile = { shown, [`file:${file}`]: notes };
  const fileState = expectedState(withFile);
  async function readNotes(expected) {
    assert.equal(await client.call("read_skill", { name, file }), notes);
    assert.deepEqual(await state(), expected);
  }
  await readNotes(fileState);
  await readNotes(fileState);

  if (restart) client = await open();
  assert.deepEqual(await state(), fileState);
  await readNotes(fileState);
  const instructions = `${markdown}\n\nFolder: ${cached.path}\nOther shipped files: ${file}. Pass the file path as file to read one.`;
  assert.equal(await client.call("read_skill", { name }), instructions);
  const complete = await state();
  assert.deepEqual(complete, expectedState({ ...withFile, instructions }));
  await readNotes(complete);
  const status = await client.call("status", {});
  const { tokens } = complete.inContext[`skill:${name}`];
  assert.ok(
    status
      .split(/\r?\n/)
      .includes(`Items in context: 1, about ${tokens} tokens`),
  );

  const unloaded = JSON.parse(await client.call("unload", { name }));
  assert.equal(unloaded.unloaded, name);
  assert.deepEqual(unloaded.staysInContext, Object.values(complete.inContext));
  const retained = { ...complete, loads: {} };
  assert.deepEqual(await state(), retained);
  const reads = client.readCount();
  for (const args of [{ name, file }, { name }]) {
    assert.equal(
      await client.call("read_skill", args, true),
      `${name} is not loaded`,
    );
    assert.equal(client.readCount(), reads);
    assert.deepEqual(await state(), retained);
  }
  return { complete, status };
}

test("reading a shipped file before instructions across two restarts matches uninterrupted context", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "skill-order-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cached = await seedCache(join(root, "cache"));
  const control = await exercise(root, cached, false);
  const restarted = await exercise(root, cached, true);
  assert.deepEqual(restarted, control);
});
