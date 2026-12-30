import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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

  const root = new Map();
  for (const { path, bytes } of files) {
    const segments = path.split("/");
    let children = root;
    for (const segment of segments.slice(0, -1)) {
      if (!children.has(segment)) children.set(segment, new Map());
      children = children.get(segment);
    }
    children.set(segments.at(-1), object("blob", bytes));
  }
  const buildTree = (children) =>
    tree(
      [...children.entries()].map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, buildTree(value)]
          : ["100644", name, value],
      ),
    );
  let rootTree = buildTree(root);
  for (const segment of folder.split("/").reverse())
    rootTree = tree([["40000", segment, rootTree]]);

  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBytes = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\nfixture\n`,
  );
  return {
    repository,
    folder,
    commit: object("commit", commitBytes),
    complete: true,
    git: { commit: commitBytes.toString("base64"), trees },
    entries: files.map(({ path, bytes }) => ({
      path,
      kind: "file",
      executable: false,
      bytes,
    })),
  };
}

test("keeps ordinary skill file bytes intact across offline cache reopen", async (t) => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "skill-cache-bytes-"));
  const cacheRoot = join(temporaryRoot, "cache");
  t.after(() => rm(temporaryRoot, { recursive: true, force: true }));

  const repository = "example-org/skills";
  const folder = "skills/byte-fidelity";
  const duplicate = Buffer.from("shared content\0with bytes", "utf8");
  const expected = [
    {
      path: "SKILL.md",
      bytes: Buffer.from("# Caf\u00e9 skill\r\nSecond line\n"),
    },
    { path: "empty.txt", bytes: Buffer.alloc(0) },
    { path: "assets/opaque.bin", bytes: Buffer.from([0, 255, 0, 17, 128, 0]) },
    { path: "assets/first.dat", bytes: duplicate },
    { path: "assets/second.dat", bytes: Buffer.from(duplicate) },
  ];
  const data = snapshot(repository, folder, expected);
  const open = (readSnapshot) =>
    cacheSkillFolder({
      repository,
      folder,
      commit: data.commit,
      cacheRoot,
      readSnapshot,
    });
  const assertFiles = async (cached) => {
    assert.deepEqual(cached.files, expected.map(({ path }) => path).sort());
    for (const { path, bytes } of expected)
      assert.deepEqual(await readFile(join(cached.path, path)), bytes, path);
  };

  const filled = await open(async () => data);
  await assertFiles(filled);

  const manifest = JSON.parse(
    await readFile(join(dirname(filled.path), "manifest.json"), "utf8"),
  );
  assert.deepEqual(
    manifest.files.map(({ path }) => path).sort(),
    expected.map(({ path }) => path).sort(),
  );
  assert.equal(
    manifest.files.find(({ path }) => path === "assets/first.dat").sha256,
    manifest.files.find(({ path }) => path === "assets/second.dat").sha256,
  );
  assert.deepEqual(
    await readFile(join(filled.path, "SKILL.md")),
    Buffer.from("# Caf\u00e9 skill\r\nSecond line\n"),
  );

  const reopened = await open(async () => {
    throw new Error("reader must not be called after cache reopen");
  });
  assert.deepEqual(reopened, filled);
  await assertFiles(reopened);
});
