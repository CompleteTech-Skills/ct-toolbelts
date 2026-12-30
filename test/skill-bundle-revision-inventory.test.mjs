import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import {
  createSkillReader,
  describeSkill,
} from "../packages/server/src/skill-delivery.ts";

const repository = "example-org/revision-inventory-skills";
const folder = "skills/guide";
const name = "revision-guide";
const instructions = [
  "---",
  `name: ${name}`,
  "description: Stable revision inventory fixture",
  "---",
  "Stable instructions for both cached revisions.",
  "",
].join("\n");

function makeSnapshot(files, parentCommit, timestamp) {
  const trees = {};
  const objectId = (type, bytes) =>
    createHash("sha1")
      .update(Buffer.from(`${type} ${bytes.length}\0`))
      .update(bytes)
      .digest("hex");
  const writeTree = (entries) => {
    const bytes = Buffer.concat(
      [...entries]
        .sort((a, b) => {
          const aName = a[0] === "40000" ? `${a[1]}/` : a[1];
          const bName = b[0] === "40000" ? `${b[1]}/` : b[1];
          return aName < bName ? -1 : aName > bName ? 1 : 0;
        })
        .flatMap(([mode, fileName, id]) => [
          Buffer.from(`${mode} ${fileName}\0`),
          Buffer.from(id, "hex"),
        ]),
    );
    const id = objectId("tree", bytes);
    trees[id] = bytes.toString("base64");
    return id;
  };
  const blob = (bytes) => objectId("blob", bytes);
  const rootEntries = new Map();
  for (const { path, bytes } of files) {
    const segments = path.split("/");
    let current = rootEntries;
    for (const segment of segments.slice(0, -1)) {
      if (!current.has(segment)) current.set(segment, new Map());
      current = current.get(segment);
    }
    current.set(segments.at(-1), blob(bytes));
  }
  const buildTree = (entries) =>
    writeTree(
      [...entries].map(([fileName, value]) =>
        value instanceof Map
          ? ["40000", fileName, buildTree(value)]
          : ["100644", fileName, value],
      ),
    );
  const root = writeTree([
    [
      "40000",
      "skills",
      writeTree([["40000", "guide", buildTree(rootEntries)]]),
    ],
  ]);
  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const parent = parentCommit ? `parent ${parentCommit}\n` : "";
  const commitBody = Buffer.from(
    `tree ${root}\n${parent}author ${author}\ncommitter ${author}\n\nrevision ${timestamp}\n`,
  );
  const commit = objectId("commit", commitBody);
  return {
    repository,
    folder,
    commit,
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: files.map(({ path, bytes }) => ({
      path,
      kind: "file",
      executable: false,
      bytes,
    })),
  };
}

function file(path, text) {
  return { path, bytes: Buffer.from(text) };
}

async function cacheRevision(cacheRoot, snapshot, readSnapshot) {
  return cacheSkillFolder({
    repository,
    folder,
    commit: snapshot.commit,
    cacheRoot,
    readSnapshot,
  });
}

function advertisedPaths(response) {
  const lines = response
    .split("\n")
    .filter((line) => line.startsWith("- "))
    .map((line) => line.slice(2));
  if (lines.length) return lines;
  const inventory = response.match(/Other shipped files: (.*)\. Pass/u);
  return inventory?.[1] === "none" || !inventory
    ? []
    : inventory[1].split(", ");
}

test("skill reader inventory follows each cached bundle revision and offline rollback", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "skill-bundle-revision-inventory-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = join(temporary, "cache");
  const first = makeSnapshot(
    [
      file("SKILL.md", instructions),
      file("references/removed.md", "First revision removed text.\n"),
      file("references/renamed-old.md", "First revision renamed text.\n"),
      file("references/unchanged.md", "Shared unchanged text.\n"),
    ],
    undefined,
    1700000101,
  );
  const second = makeSnapshot(
    [
      file("SKILL.md", instructions),
      file("references/renamed-new.md", "Second revision renamed text.\n"),
      file("references/unchanged.md", "Shared unchanged text.\n"),
    ],
    first.commit,
    1700000102,
  );

  const firstFolder = await cacheRevision(cacheRoot, first, async () => first);
  const firstSkill = await describeSkill(name, firstFolder);
  assert.equal(
    firstSkill.shown,
    `skill ${name}: Stable revision inventory fixture`,
  );
  assert.doesNotMatch(firstSkill.shown, /Stable instructions|revision .* text/);

  let loaded = true;
  const reader = createSkillReader((skillName) => loaded && skillName === name);
  reader.add(firstSkill);
  const firstRead = await reader.read(name);
  assert.match(firstRead, /Stable instructions for both cached revisions/);
  assert.deepEqual(advertisedPaths(firstRead), [
    "references/removed.md",
    "references/renamed-old.md",
    "references/unchanged.md",
  ]);
  assert.equal(
    await reader.read(name, "references/removed.md"),
    "First revision removed text.\n",
  );
  assert.equal(
    await reader.read(name, "references/renamed-old.md"),
    "First revision renamed text.\n",
  );
  assert.equal(
    await reader.read(name, "references/unchanged.md"),
    "Shared unchanged text.\n",
  );

  loaded = false;
  reader.remove(name);
  await assert.rejects(reader.read(name), /revision-guide is not loaded/);
  await assert.rejects(
    reader.read(name, "references/removed.md"),
    /revision-guide is not loaded/,
  );

  const secondFolder = await cacheRevision(
    cacheRoot,
    second,
    async () => second,
  );
  assert.notEqual(secondFolder.path, firstFolder.path);
  const secondSkill = await describeSkill(name, secondFolder);
  assert.equal(secondSkill.shown, firstSkill.shown);
  loaded = true;
  reader.add(secondSkill);
  const secondRead = await reader.read(name);
  assert.match(secondRead, /Stable instructions for both cached revisions/);
  assert.deepEqual(advertisedPaths(secondRead), [
    "references/renamed-new.md",
    "references/unchanged.md",
  ]);
  assert.doesNotMatch(secondRead, /removed\.md|renamed-old\.md/);
  await assert.rejects(
    reader.read(name, "references/removed.md"),
    /File is not shipped with this skill/,
  );
  await assert.rejects(
    reader.read(name, "references/renamed-old.md"),
    /File is not shipped with this skill/,
  );
  assert.equal(
    await reader.read(name, "references/renamed-new.md"),
    "Second revision renamed text.\n",
  );
  assert.equal(
    await reader.read(name, "references/unchanged.md"),
    "Shared unchanged text.\n",
  );

  loaded = false;
  reader.remove(name);
  await assert.rejects(reader.read(name), /revision-guide is not loaded/);
  const offlineFirst = await cacheRevision(cacheRoot, first, async () => {
    throw new Error("snapshot source unavailable offline");
  });
  assert.deepEqual(offlineFirst, firstFolder);
  const offlineSkill = await describeSkill(name, offlineFirst);
  assert.equal(offlineSkill.shown, firstSkill.shown);
  reader.add(offlineSkill);
  loaded = true;
  const offlineRead = await reader.read(name);
  assert.deepEqual(advertisedPaths(offlineRead), [
    "references/removed.md",
    "references/renamed-old.md",
    "references/unchanged.md",
  ]);
  assert.doesNotMatch(offlineRead, /renamed-new\.md/);
  assert.equal(
    await reader.read(name, "references/removed.md"),
    "First revision removed text.\n",
  );
  assert.equal(
    await reader.read(name, "references/renamed-old.md"),
    "First revision renamed text.\n",
  );
  assert.equal(
    await reader.read(name, "references/unchanged.md"),
    "Shared unchanged text.\n",
  );
  await assert.rejects(
    reader.read(name, "references/renamed-new.md"),
    /File is not shipped with this skill/,
  );
});
