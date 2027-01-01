import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/case-clash";
const folder = "skills/nested-case-clash";

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function snapshot({ files, parent, timestamp, message }) {
  const trees = {};
  const root = new Map();
  for (const { path, bytes } of files) {
    let node = root;
    const parts = path.split("/");
    for (const part of parts.slice(0, -1)) {
      if (!node.has(part)) node.set(part, new Map());
      node = node.get(part);
    }
    node.set(parts.at(-1), Buffer.from(bytes));
  }

  const saveTree = (items) => {
    const sorted = [...items].sort(([modeA, nameA], [modeB, nameB]) => {
      const keyA = modeA === "40000" ? `${nameA}/` : nameA;
      const keyB = modeB === "40000" ? `${nameB}/` : nameB;
      return Buffer.compare(Buffer.from(keyA), Buffer.from(keyB));
    });
    const body = Buffer.concat(
      sorted.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };
  const writeTree = (node) =>
    saveTree(
      [...node].map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, writeTree(value)]
          : ["100644", name, objectId("blob", value)],
      ),
    );

  let tree = writeTree(root);
  for (const part of folder.split("/").reverse()) {
    tree = saveTree([["40000", part, tree]]);
  }
  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const commitBody = Buffer.from(
    `tree ${tree}\n${parent ? `parent ${parent}\n` : ""}author ${author}\ncommitter ${author}\n\n${message}\n`,
  );
  return {
    repository,
    folder,
    commit: objectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: files.map(({ path, bytes }) => ({
      path,
      kind: "file",
      executable: false,
      bytes: Buffer.from(bytes),
    })),
  };
}

async function makeCacheRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "case-clash-file-to-directory-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function assertFiles(cached, expected) {
  const names = Object.keys(expected).sort();
  assert.deepEqual(cached.files, names);
  for (const name of names) {
    assert.deepEqual(
      await readFile(join(cached.path, ...name.split("/"))),
      Buffer.from(expected[name]),
    );
  }
}

test("case-only file and directory clashes reject regardless of Git sort order", async (t) => {
  for (const variant of [
    { file: "Entry", directory: "entry" },
    { file: "entry", directory: "Entry" },
  ]) {
    await t.test(
      `${variant.file} file sorts against ${variant.directory}/`,
      async (t) => {
        const cacheRoot = await makeCacheRoot(t);
        const initialFiles = [
          {
            path: "SKILL.md",
            bytes: "---\nname: nested-case-clash\n---\nSynthetic skill.\n",
          },
          { path: "nested/Entry", bytes: "v1: file before promotion\n" },
          { path: "nested/stable.txt", bytes: "stable v1\n" },
        ];
        const initial = snapshot({
          files: initialFiles,
          timestamp: 1700000201,
          message: "file before directory promotion",
        });
        const promotedFiles = [
          {
            path: "SKILL.md",
            bytes: "---\nname: nested-case-clash\n---\nSynthetic skill.\n",
          },
          { path: "nested/Entry/child.txt", bytes: "v2 promoted child\n" },
          {
            path: "nested/Entry/deep/grandchild.txt",
            bytes: "v2 descendant\n",
          },
          { path: "nested/stable.txt", bytes: "stable v2\n" },
        ];
        const promoted = snapshot({
          files: promotedFiles,
          parent: initial.commit,
          timestamp: 1700000202,
          message: "file becomes directory",
        });
        const collisionFiles = [
          {
            path: "SKILL.md",
            bytes: "---\nname: nested-case-clash\n---\nSynthetic skill.\n",
          },
          { path: `nested/${variant.file}`, bytes: "case-colliding file\n" },
          {
            path: `nested/${variant.directory}/child.txt`,
            bytes: "case-colliding directory child\n",
          },
          {
            path: `nested/${variant.directory}/deep/grandchild.txt`,
            bytes: "case-colliding directory descendant\n",
          },
          { path: "nested/stable.txt", bytes: "stable collision revision\n" },
        ];
        const collision = snapshot({
          files: collisionFiles,
          parent: promoted.commit,
          timestamp: 1700000203,
          message: "nested case-only file directory clash",
        });

        const cachedInitial = await cacheSkillFolder({
          repository,
          folder,
          commit: initial.commit,
          cacheRoot,
          readSnapshot: async () => initial,
        });
        await assertFiles(
          cachedInitial,
          Object.fromEntries(initialFiles.map((f) => [f.path, f.bytes])),
        );

        const cachedPromoted = await cacheSkillFolder({
          repository,
          folder,
          commit: promoted.commit,
          cacheRoot,
          readSnapshot: async () => promoted,
        });
        await assertFiles(
          cachedPromoted,
          Object.fromEntries(promotedFiles.map((f) => [f.path, f.bytes])),
        );

        const beforeRejected = (await readdir(cacheRoot)).sort();
        await assert.rejects(
          cacheSkillFolder({
            repository,
            folder,
            commit: collision.commit,
            cacheRoot,
            readSnapshot: async () => collision,
          }),
          /Duplicate portable snapshot path/,
        );
        assert.deepEqual((await readdir(cacheRoot)).sort(), beforeRejected);

        const reopened = await cacheSkillFolder({
          repository,
          folder,
          commit: promoted.commit,
          cacheRoot,
          readSnapshot: async () => {
            throw new Error(
              "offline reader must not be called for cached revision",
            );
          },
        });
        assert.deepEqual(reopened, cachedPromoted);
        await assertFiles(
          reopened,
          Object.fromEntries(promotedFiles.map((f) => [f.path, f.bytes])),
        );
      },
    );
  }
});
