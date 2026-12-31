import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createServer } from "../packages/server/src/mcp-server.ts";
import { openSession } from "../packages/server/src/session-state.ts";
import {
  createSkillReader,
  describeSkill,
} from "../packages/server/src/skill-delivery.ts";

const name = "reference-guide";
const unchangedPath = "references/unchanged.md";
const changedPath = "references/changed.md";
const removedPath = "references/removed.md";

async function makeCachedFolder(parent, folderName, revision, files) {
  const path = join(parent, folderName);
  await mkdir(path, { recursive: true });
  const instructions = `---\nname: ${name}\ndescription: ${revision} summary\n---\n${revision} FULL_INSTRUCTIONS_SENTINEL\n`;
  await writeFile(join(path, "SKILL.md"), instructions);
  for (const [file, contents] of Object.entries(files)) {
    const target = join(path, ...file.split("/"));
    await mkdir(join(target, ".."), { recursive: true });
    await writeFile(target, contents);
  }
  return {
    path,
    files: ["SKILL.md", ...Object.keys(files)],
    identity: {
      repository: "example/synthetic-skills",
      folder: "skills/reference-guide",
      commit: revision,
    },
  };
}

test("reading references after same-path skill replacement uses current bytes and accounting", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "skill-reference-refresh-accounting-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));

  const oldFolder = await makeCachedFolder(temporary, "cached-old", "old", {
    [unchangedPath]: "UNCHANGED_REFERENCE_BYTES\n",
    [changedPath]: "OLD_REFERENCE_BYTES\n",
    [removedPath]: "REMOVED_REFERENCE_BYTES\n",
  });
  const newFolder = await makeCachedFolder(temporary, "cached-new", "new", {
    [unchangedPath]: "UNCHANGED_REFERENCE_BYTES\n",
    [changedPath]: "NEW_REFERENCE_BYTES\n",
  });
  const oldSkill = await describeSkill(name, oldFolder);
  const newSkill = await describeSkill(name, newFolder);

  let activeSkill;
  let loaded = false;
  const reader = createSkillReader(
    (requestedName) => requestedName === name && loaded,
  );
  const backend = {
    async search() {
      return activeSkill.shown;
    },
    async load(requestedName) {
      if (requestedName !== name)
        return { status: "refused", message: "Skill is unavailable." };
      loaded = true;
      reader.add(activeSkill);
      return {
        status: "loaded",
        items: [{ kind: "skill", name, shown: activeSkill.shown }],
      };
    },
    async unload(items) {
      if (items.some((item) => item.kind === "skill" && item.name === name)) {
        loaded = false;
        reader.remove(name);
      }
    },
    async runTool() {
      throw new Error("No tools in this fixture");
    },
    readSkill: (requestedName, file) => reader.read(requestedName, file),
    async status() {
      return loaded ? `Loaded skills: ${name}` : "Loaded skills: none";
    },
  };
  const sessionRoot = join(temporary, "sessions");
  const server = await createServer({
    backend,
    root: sessionRoot,
    sessionId: "reference-refresh-fake-session",
  });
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
  const state = async () =>
    (await openSession(sessionRoot, "reference-refresh-fake-session")).state;

  assert.equal(oldSkill.shown, `skill ${name}: old summary`);
  assert.doesNotMatch(oldSkill.shown, /FULL_INSTRUCTIONS|references\//);
  assert.equal(newSkill.shown, `skill ${name}: new summary`);
  assert.doesNotMatch(newSkill.shown, /FULL_INSTRUCTIONS|references\//);

  activeSkill = oldSkill;
  const firstLoad = JSON.parse(await callText("load", { name }));
  assert.deepEqual(firstLoad.items, [
    { kind: "skill", name, shown: "skill reference-guide: old summary" },
  ]);
  assert.doesNotMatch(
    JSON.stringify(firstLoad),
    /FULL_INSTRUCTIONS|references\//,
  );
  assert.equal(
    await callText("read_skill", { name, file: changedPath }),
    "OLD_REFERENCE_BYTES\n",
  );
  assert.doesNotMatch(
    await callText("read_skill", { name, file: unchangedPath }),
    /FULL_INSTRUCTIONS/,
  );
  assert.equal(
    (await state()).contextParts[`skill:${name}`].instructions,
    undefined,
  );

  await callText("unload", { name });
  activeSkill = newSkill;
  const secondLoad = JSON.parse(await callText("load", { name }));
  assert.deepEqual(secondLoad.items, [
    { kind: "skill", name, shown: "skill reference-guide: new summary" },
  ]);
  assert.doesNotMatch(
    JSON.stringify(secondLoad),
    /FULL_INSTRUCTIONS|references\//,
  );
  assert.equal(
    await callText("read_skill", { name, file: unchangedPath }),
    "UNCHANGED_REFERENCE_BYTES\n",
  );
  assert.equal(
    await callText("read_skill", { name, file: changedPath }),
    "NEW_REFERENCE_BYTES\n",
  );
  assert.doesNotMatch(
    await callText("read_skill", { name, file: changedPath }),
    /FULL_INSTRUCTIONS|OLD_REFERENCE_BYTES/,
  );
  const currentListing = await callText("read_skill", { name });
  assert.match(currentListing, /new FULL_INSTRUCTIONS_SENTINEL/);
  assert.match(currentListing, /references\/unchanged\.md/);
  assert.match(currentListing, /references\/changed\.md/);
  assert.doesNotMatch(currentListing, /references\/removed\.md/);
  await assert.rejects(
    callText("read_skill", { name, file: removedPath }),
    /File is not shipped with this skill/,
  );

  await callText("unload", { name });
  const refused = await call("read_skill", { name, file: unchangedPath });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /reference-guide is not loaded/);
});
