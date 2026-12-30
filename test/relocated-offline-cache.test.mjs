import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import {
  createSkillReader,
  describeSkill,
} from "../packages/server/src/skill-delivery.ts";

const repository = "example-org/synthetic-skills";
const folder = "skills/relocated";

function buildSnapshot({ message, skillText, guideText }) {
  const trees = {};
  const objectId = (type, body) =>
    createHash("sha1")
      .update(Buffer.from(`${type} ${body.length}\0`))
      .update(body)
      .digest("hex");
  const makeTree = (...items) => {
    const body = Buffer.concat(
      items.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const skill = Buffer.from(skillText);
  const guide = Buffer.from(guideText);
  const referencesTree = makeTree([
    "100644",
    "guide.txt",
    objectId("blob", guide),
  ]);
  const folderTree = makeTree(
    ["100644", "SKILL.md", objectId("blob", skill)],
    ["40000", "references", referencesTree],
  );
  const skillsTree = makeTree(["40000", "relocated", folderTree]);
  const rootTree = makeTree(["40000", "skills", skillsTree]);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );

  return {
    repository,
    folder,
    commit: objectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: [
      { path: "SKILL.md", kind: "file", executable: false, bytes: skill },
      {
        path: "references/guide.txt",
        kind: "file",
        executable: false,
        bytes: guide,
      },
    ],
  };
}

function assertInsideRoot(root, candidate, label) {
  const rel = relative(root, candidate);
  assert.ok(
    rel.length > 0 && !rel.startsWith("..") && !isAbsolute(rel),
    `${label} should be inside ${root}, got ${candidate}`,
  );
}

async function assertMissing(path) {
  await assert.rejects(lstat(path), (error) => {
    assert.equal(error?.code, "ENOENT");
    return true;
  });
}

test("relocated offline cache reuses exact commit from new root without recreating old root", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "relocated-offline-cache-"));
  const sandbox = await realpath(temporary);
  t.after(() => rm(sandbox, { recursive: true, force: true }));

  const oldRoot = join(sandbox, "cache-before");
  const newRoot = join(sandbox, "cache-after");

  const skillText =
    "---\nname: relocated\ndescription: A synthetic relocated skill\n---\nInert instructions\n";
  const guideText = "Inert reference guide text.\n";
  const source = buildSnapshot({
    message: "relocated cache fixture",
    skillText,
    guideText,
  });
  const missingSnapshot = buildSnapshot({
    message: "missing commit fixture",
    skillText:
      "---\nname: relocated\ndescription: A synthetic missing skill\n---\nNever cached\n",
    guideText: "Never cached guide text.\n",
  });
  assert.notEqual(source.commit, missingSnapshot.commit);

  let initialReads = 0;
  const cached = await cacheSkillFolder({
    repository,
    folder,
    commit: source.commit,
    cacheRoot: oldRoot,
    readSnapshot: async () => {
      initialReads += 1;
      return source;
    },
  });
  assert.equal(initialReads, 1);
  assert.deepEqual(cached.files, ["SKILL.md", "references/guide.txt"]);
  assertInsideRoot(oldRoot, cached.path, "initial cached path");

  let firstLoaded = true;
  const firstReader = createSkillReader(() => firstLoaded);
  const firstSkill = await describeSkill("relocated-first", cached);
  firstReader.add(firstSkill);
  assert.equal(
    await firstReader.read(firstSkill.name, "references/guide.txt"),
    guideText,
  );
  firstLoaded = false;
  firstReader.remove(firstSkill.name);
  await assert.rejects(firstReader.read(firstSkill.name), /is not loaded/);

  await rename(oldRoot, newRoot);
  await assertMissing(oldRoot);

  const calls = [];
  const offlineReader = async (identity) => {
    calls.push(identity);
    throw new Error(`unexpected readSnapshot for ${identity.commit}`);
  };

  const reused = await cacheSkillFolder({
    repository,
    folder,
    commit: source.commit,
    cacheRoot: newRoot,
    readSnapshot: offlineReader,
  });

  assert.equal(calls.length, 0);
  assert.deepEqual(reused.identity, cached.identity);
  assert.deepEqual(reused.files, cached.files);
  assertInsideRoot(newRoot, reused.path, "relocated cached path");
  assert.notEqual(reused.path, cached.path);

  const oldRel = relative(oldRoot, reused.path);
  assert.ok(
    oldRel.startsWith("..") || isAbsolute(oldRel),
    `relocated path should not point into old root ${oldRoot}, got ${reused.path}`,
  );

  for (const file of reused.files) {
    const filePath = join(reused.path, ...file.split("/"));
    assertInsideRoot(newRoot, filePath, `relocated file path ${file}`);
    const expected = file === "SKILL.md" ? skillText : guideText;
    assert.equal(await readFile(filePath, "utf8"), expected);
  }

  let secondLoaded = true;
  const secondReader = createSkillReader(() => secondLoaded);
  const secondSkill = await describeSkill("relocated-second", reused);
  secondReader.add(secondSkill);
  assert.match(await secondReader.read(secondSkill.name), /Inert instructions/);
  assert.equal(
    await secondReader.read(secondSkill.name, "references/guide.txt"),
    guideText,
  );
  secondLoaded = false;
  secondReader.remove(secondSkill.name);

  await assertMissing(oldRoot);

  await assert.rejects(
    cacheSkillFolder({
      repository,
      folder,
      commit: missingSnapshot.commit,
      cacheRoot: newRoot,
      readSnapshot: offlineReader,
    }),
    new RegExp(`unexpected readSnapshot for ${missingSnapshot.commit}`),
  );
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], {
    repository,
    folder,
    commit: missingSnapshot.commit,
  });

  await assertMissing(oldRoot);
});
