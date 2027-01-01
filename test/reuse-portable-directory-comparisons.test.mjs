import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repo = "example-org/skills";

async function sandbox(t) {
  const root = await mkdtemp(join(tmpdir(), "portable-path-reuse-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function syntheticSnapshot(paths, emptyDirectories = []) {
  const algorithm = "sha1";
  const trees = {};
  const object = (type, body) =>
    createHash(algorithm)
      .update(Buffer.from(`${type} ${body.length}\0`))
      .update(body)
      .digest("hex");
  const root = { directories: new Map(), files: new Map() };
  const entries = [];
  const addDirectory = (path) => {
    let current = root;
    for (const segment of path.split("/")) {
      if (!current.directories.has(segment))
        current.directories.set(segment, {
          directories: new Map(),
          files: new Map(),
        });
      current = current.directories.get(segment);
    }
  };
  const addFile = (path) => {
    const parts = path.split("/");
    const name = parts.pop();
    let parent = root;
    for (const segment of parts) {
      if (!parent.directories.has(segment))
        parent.directories.set(segment, {
          directories: new Map(),
          files: new Map(),
        });
      parent = parent.directories.get(segment);
    }
    const bytes = Buffer.from(`contents:${path}`);
    parent.files.set(name, bytes);
    entries.push({ path, kind: "file", executable: false, bytes });
  };
  for (const path of emptyDirectories) addDirectory(path);
  for (const path of ["SKILL.md", ...paths]) addFile(path);
  const writeTree = (node) => {
    const records = [];
    for (const [name, child] of node.directories)
      records.push(["40000", name, writeTree(child)]);
    for (const [name, bytes] of node.files)
      records.push(["100644", name, object("blob", bytes)]);
    const body = Buffer.concat(
      records.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = object("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };
  const treeId = writeTree(root);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const body = Buffer.from(
    `tree ${treeId}\nauthor ${author}\ncommitter ${author}\n\nsynthetic\n`,
  );
  return {
    repository: repo,
    folder: ".",
    commit: object("commit", body),
    complete: true,
    git: { commit: body.toString("base64"), trees },
    entries,
  };
}

const requestSynthetic = (cacheRoot, data, readSnapshot) =>
  cacheSkillFolder({
    repository: repo,
    folder: ".",
    commit: data.commit,
    cacheRoot,
    readSnapshot,
  });

test("reuses shared directory comparisons for wide cold and offline snapshots", async (t) => {
  const root = await sandbox(t);
  const cousins = Array.from(
    { length: 120 },
    (_, index) => `common/deep/branch/cousin-${index}.md`,
  );
  const data = syntheticSnapshot(cousins, ["common/deep/branch/empty"]);
  let normalizeCalls = 0;
  const normalize = String.prototype.normalize;
  String.prototype.normalize = function (...args) {
    normalizeCalls++;
    return normalize.apply(this, args);
  };
  let first;
  try {
    first = await requestSynthetic(root, data, async () => data);
  } finally {
    String.prototype.normalize = normalize;
  }
  assert.equal(first.files.length, cousins.length + 1);
  assert.deepEqual(
    await readdir(join(first.path, "common/deep/branch/empty")),
    [],
  );
  assert.ok(
    normalizeCalls < cousins.length * 10,
    `normalization calls: ${normalizeCalls}`,
  );

  normalizeCalls = 0;
  String.prototype.normalize = function (...args) {
    normalizeCalls++;
    return normalize.apply(this, args);
  };
  try {
    const reopened = await requestSynthetic(root, data, async () => {
      assert.fail("offline cache should reopen without a snapshot reader");
    });
    assert.deepEqual(reopened, first);
  } finally {
    String.prototype.normalize = normalize;
  }
  assert.ok(
    normalizeCalls < cousins.length * 4,
    `offline normalization calls: ${normalizeCalls}`,
  );
});

test("rejects a late ancestor spelling conflict before publication", async (t) => {
  const root = await sandbox(t);
  const data = syntheticSnapshot(
    [],
    ["shared/deep/ancestor/first", "shared/DEEP/ancestor/second"],
  );
  await assert.rejects(
    requestSynthetic(root, data, async () => data),
    /duplicate portable snapshot path: shared\/DEEP/i,
  );
  assert.deepEqual(await readdir(root), []);
});

test("keeps matching directory names independent under different parents", async (t) => {
  const root = await sandbox(t);
  const data = syntheticSnapshot(
    ["left/shared/item.md", "right/shared/item.md"],
    ["left/shared/empty", "right/shared/empty"],
  );
  const first = await requestSynthetic(root, data, async () => data);
  assert.deepEqual(
    await requestSynthetic(root, data, async () => assert.fail("offline miss")),
    first,
  );
  assert.deepEqual(await readdir(join(first.path, "left/shared/empty")), []);
  assert.deepEqual(await readdir(join(first.path, "right/shared/empty")), []);
});
