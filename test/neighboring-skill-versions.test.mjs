import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

function snapshot(repository, folder, files) {
  const trees = {};
  const object = (type, body) =>
    createHash("sha1")
      .update(Buffer.from(`${type} ${body.length}\0`))
      .update(body)
      .digest("hex");
  const tree = (items) => {
    const body = Buffer.concat(
      items.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = object("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const nested = new Map();
  const leafItems = files.map(({ path, bytes }) => {
    const segments = path.split("/");
    let children = nested;
    for (const segment of segments.slice(0, -1)) {
      if (!children.has(segment)) children.set(segment, new Map());
      children = children.get(segment);
    }
    const id = object("blob", bytes);
    children.set(segments.at(-1), { mode: "100644", id });
    return path;
  });
  const makeTree = (children) =>
    tree(
      [...children.entries()].map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, makeTree(value)]
          : [value.mode, name, value.id],
      ),
    );
  const skillTree = makeTree(nested);
  let rootTree = skillTree;
  for (const segment of folder.split("/").reverse())
    rootTree = tree([["40000", segment, rootTree]]);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\nfixture\n`,
  );
  return {
    repository,
    folder,
    commit: object("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: files.map(({ path, bytes }) => ({
      path,
      kind: "file",
      executable: false,
      bytes,
    })),
    filePaths: leafItems,
  };
}

const files = (skill, guide, includeRemoved = true) => [
  { path: "SKILL.md", bytes: Buffer.from(`${skill}\n`) },
  { path: "references/guide.md", bytes: Buffer.from(`${guide}\n`) },
  ...(includeRemoved
    ? [{ path: "references/retired.md", bytes: Buffer.from("retired bytes\n") }]
    : []),
];

test("neighboring folders, repositories, and versions keep isolated cache snapshots", async (t) => {
  const cacheRoot = await mkdtemp(
    join(tmpdir(), "neighboring-skill-versions-"),
  );
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));

  const repoA = "example-org/skills";
  const repoB = "another-org/skills";
  const folderA = "skills/one";
  const folderB = "skills/two";
  const versions = [
    snapshot(repoA, folderA, files("shared skill", "first guide")),
    snapshot(repoA, folderA, files("shared skill", "second guide", false)),
    snapshot(repoA, folderB, files("neighbor skill", "neighbor guide")),
    snapshot(repoB, folderA, files("other skill", "other guide")),
  ];
  const readRequests = [];
  const readSnapshot = async (identity) => {
    readRequests.push(identity);
    const match = versions.find(
      (entry) =>
        entry.repository === identity.repository &&
        entry.folder === identity.folder &&
        entry.commit === identity.commit,
    );
    if (!match) throw new Error("unexpected snapshot request");
    return match;
  };
  const open = (entry, reader = readSnapshot) =>
    cacheSkillFolder({
      repository: entry.repository,
      folder: entry.folder,
      commit: entry.commit,
      cacheRoot,
      readSnapshot: reader,
    });
  const expected = (entry) =>
    Object.fromEntries(entry.entries.map(({ path, bytes }) => [path, bytes]));
  const assertContents = async (cached, entry) => {
    assert.deepEqual(
      cached.files,
      entry.entries.map(({ path }) => path).sort(),
    );
    const actualNames = [];
    const walk = async (directory, prefix = "") => {
      for (const item of await readdir(join(cached.path, prefix), {
        withFileTypes: true,
      })) {
        const path = prefix ? `${prefix}/${item.name}` : item.name;
        if (item.isDirectory()) await walk(cached.path, path);
        else actualNames.push(path);
      }
    };
    await walk(cached.path);
    actualNames.sort();
    assert.deepEqual(actualNames, Object.keys(expected(entry)).sort());
    for (const [path, bytes] of Object.entries(expected(entry)))
      assert.deepEqual(await readFile(join(cached.path, path)), bytes);
  };

  const filled = new Map();
  for (const entry of versions) {
    const cached = await open(entry);
    filled.set(entry, cached);
    await assertContents(cached, entry);
  }
  assert.equal(new Set([...filled.values()].map(({ path }) => path)).size, 4);
  assert.equal(
    versions[0].entries.some(({ path }) => path.endsWith("retired.md")),
    true,
  );
  assert.equal(
    versions[1].entries.some(({ path }) => path.endsWith("retired.md")),
    false,
  );

  const failReader = async (identity) => {
    readRequests.push(identity);
    throw new Error("reader must not be called for a cache hit");
  };
  for (const entry of [...versions].reverse()) {
    const cached = await open(entry, failReader);
    assert.deepEqual(cached, filled.get(entry));
    await assertContents(cached, entry);
  }

  const missing = {
    ...versions[0],
    commit: "f".repeat(40),
  };
  await assert.rejects(open(missing, failReader), /reader must not be called/);
  for (const entry of [...versions].reverse()) {
    const cached = await open(entry, failReader);
    assert.deepEqual(cached, filled.get(entry));
    await assertContents(cached, entry);
  }
  assert.equal(readRequests.length, versions.length + 1);
});
