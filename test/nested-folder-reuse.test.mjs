import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/overlapping-skills";
const parentFolder = "skills/parent";
const childFolder = `${parentFolder}/child`;

const sourceFiles = [
  { path: `${parentFolder}/SKILL.md`, bytes: Buffer.from("parent skill\n") },
  { path: `${parentFolder}/parent.txt`, bytes: Buffer.from("parent bytes\n") },
  { path: `${childFolder}/SKILL.md`, bytes: Buffer.from("child skill\n") },
  {
    path: `${childFolder}/references/child.md`,
    bytes: Buffer.from("child support\n"),
  },
];

function fixture() {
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
  const blobs = Object.fromEntries(
    sourceFiles.map((file) => [file.path, object("blob", file.bytes)]),
  );
  const references = tree([
    ["100644", "child.md", blobs[`${childFolder}/references/child.md`]],
  ]);
  const child = tree([
    ["100644", "SKILL.md", blobs[`${childFolder}/SKILL.md`]],
    ["40000", "references", references],
  ]);
  const parent = tree([
    ["100644", "SKILL.md", blobs[`${parentFolder}/SKILL.md`]],
    ["100644", "parent.txt", blobs[`${parentFolder}/parent.txt`]],
    ["40000", "child", child],
  ]);
  const skills = tree([["40000", "parent", parent]]);
  const root = tree([["40000", "skills", skills]]);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${root}\nauthor ${author}\ncommitter ${author}\n\nsynthetic overlap\n`,
  );
  return {
    commit: object("commit", commitBody),
    git: { commit: commitBody.toString("base64"), trees },
  };
}

const source = fixture();

function snapshot(folder) {
  const prefix = `${folder}/`;
  return {
    repository,
    folder,
    commit: source.commit,
    complete: true,
    git: source.git,
    entries: sourceFiles
      .filter((file) => file.path.startsWith(prefix))
      .map((file) => ({
        path: file.path.slice(prefix.length),
        kind: "file",
        executable: false,
        bytes: file.bytes,
      })),
  };
}

async function sandbox(t) {
  const root = await mkdtemp(join(tmpdir(), "nested-skill-cache-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function request(cacheRoot, folder, readSnapshot) {
  return cacheSkillFolder({
    repository,
    folder,
    commit: source.commit,
    cacheRoot,
    readSnapshot,
  });
}

async function assertTree(result, expected) {
  assert.deepEqual(result.files, Object.keys(expected).sort());
  for (const [path, bytes] of Object.entries(expected))
    assert.deepEqual(
      await readFile(join(result.path, path)),
      Buffer.from(bytes),
    );
}

const expectedParent = {
  "SKILL.md": "parent skill\n",
  "parent.txt": "parent bytes\n",
  "child/SKILL.md": "child skill\n",
  "child/references/child.md": "child support\n",
};
const expectedChild = {
  "SKILL.md": "child skill\n",
  "references/child.md": "child support\n",
};

for (const order of ["parent then child", "child then parent"]) {
  test(`reuses overlapping folders offline: ${order}`, async (t) => {
    const cacheRoot = await sandbox(t);
    const folders =
      order === "parent then child"
        ? [parentFolder, childFolder]
        : [childFolder, parentFolder];
    const results = new Map();
    for (const folder of folders) {
      results.set(
        folder,
        await request(cacheRoot, folder, async (identity) =>
          snapshot(identity.folder),
        ),
      );
    }
    await assertTree(results.get(parentFolder), expectedParent);
    await assertTree(results.get(childFolder), expectedChild);

    const offline = async () => {
      throw new Error("reader unavailable");
    };
    await assertTree(
      await request(cacheRoot, parentFolder, offline),
      expectedParent,
    );
    await assertTree(
      await request(cacheRoot, childFolder, offline),
      expectedChild,
    );
  });
}

test("a child-only fill never publishes a parent cache hit", async (t) => {
  const cacheRoot = await sandbox(t);
  await assertTree(
    await request(cacheRoot, childFolder, async (identity) =>
      snapshot(identity.folder),
    ),
    expectedChild,
  );
  await assertTree(
    await request(cacheRoot, childFolder, async () => {
      throw new Error("reader unavailable");
    }),
    expectedChild,
  );
  await assertTree(
    await request(cacheRoot, parentFolder, async (identity) =>
      snapshot(identity.folder),
    ),
    expectedParent,
  );
  await assertTree(
    await request(cacheRoot, parentFolder, async () => {
      throw new Error("reader unavailable");
    }),
    expectedParent,
  );
  assert.deepEqual(
    (await readdir(cacheRoot)).filter((name) => !name.startsWith(".entry-"))
      .length,
    2,
  );
});
