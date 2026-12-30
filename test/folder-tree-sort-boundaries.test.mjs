import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/tree-order-fixture";
const folder = "skills/guide";
const nestedFolder = `${folder}/guide`;

function buildRevision(neighborBytes) {
  const trees = {};
  const objectId = (type, bytes) =>
    createHash("sha1")
      .update(Buffer.from(`${type} ${bytes.length}\0`))
      .update(bytes)
      .digest("hex");
  const blob = (text) => {
    const bytes = Buffer.from(text);
    return objectId("blob", bytes);
  };
  const tree = (entries) => {
    // Git compares a directory as if its name ended in '/'.
    const ordered = [...entries].sort(
      ([leftMode, leftName], [rightMode, rightName]) => {
        const left = leftName + (leftMode === "40000" ? "/" : "");
        const right = rightName + (rightMode === "40000" ? "/" : "");
        return left < right ? -1 : left > right ? 1 : 0;
      },
    );
    const body = Buffer.concat(
      ordered.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const nestedLeaves = [
    ["SKILL.md", "nested skill bytes\n"],
    ["guide.txt", "nested guide bytes\n"],
    ["guide0", "nested neighbor bytes\n"],
  ];
  const nestedFiles = nestedLeaves.map(([name, text]) => [
    "100644",
    name,
    blob(text),
  ]);
  // The directory called guide has a child named notes; it is deliberately
  // interleaved with guide.txt and guide0 according to Git's tree ordering.
  const nestedGuideTree = tree([
    ["100644", "notes", blob("deeper notes bytes\n")],
  ]);
  const nestedTree = tree([
    ...nestedFiles,
    ["40000", "guide", nestedGuideTree],
  ]);
  const outerTree = tree([
    ["100644", "SKILL.md", blob("outer skill bytes\n")],
    ["100644", "guide.txt", blob("outer guide bytes\n")],
    ["100644", "guide0", blob(neighborBytes)],
    ["40000", "guide", nestedTree],
  ]);
  const skillsTree = tree([
    [
      "100644",
      "guide.txt",
      objectId("blob", Buffer.from("ancestor neighbor\n")),
    ],
    [
      "100644",
      "guide0",
      objectId("blob", Buffer.from("ancestor later neighbor\n")),
    ],
    ["40000", "guide", outerTree],
  ]);
  const rootTree = tree([["40000", "skills", skillsTree]]);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\nsynthetic tree order\n`,
  );
  const commit = objectId("commit", commitBody);

  return {
    commit,
    git: { commit: commitBody.toString("base64"), trees },
    snapshot(target) {
      const selected =
        target === folder
          ? [
              "SKILL.md",
              "guide.txt",
              "guide0",
              "guide/SKILL.md",
              "guide/guide.txt",
              "guide/guide0",
              "guide/guide/notes",
            ]
          : ["SKILL.md", "guide.txt", "guide0", "guide/notes"];
      const values =
        target === folder
          ? new Map([
              ["SKILL.md", Buffer.from("outer skill bytes\n")],
              ["guide.txt", Buffer.from("outer guide bytes\n")],
              ["guide0", Buffer.from(neighborBytes)],
              ["guide/SKILL.md", Buffer.from("nested skill bytes\n")],
              ["guide/guide.txt", Buffer.from("nested guide bytes\n")],
              ["guide/guide0", Buffer.from("nested neighbor bytes\n")],
              ["guide/guide/notes", Buffer.from("deeper notes bytes\n")],
            ])
          : new Map([
              ["SKILL.md", Buffer.from("nested skill bytes\n")],
              ["guide.txt", Buffer.from("nested guide bytes\n")],
              ["guide0", Buffer.from("nested neighbor bytes\n")],
              ["guide/notes", Buffer.from("deeper notes bytes\n")],
            ]);
      assert.equal(selected.length, values.size);
      return {
        repository,
        folder: target,
        commit,
        complete: true,
        git: this.git,
        entries: [...values].map(([path, bytes]) => ({
          path,
          kind: "file",
          executable: false,
          bytes,
        })),
      };
    },
    expected(target) {
      return target === folder
        ? new Map([
            ["SKILL.md", Buffer.from("outer skill bytes\n")],
            ["guide.txt", Buffer.from("outer guide bytes\n")],
            ["guide0", Buffer.from(neighborBytes)],
            ["guide/SKILL.md", Buffer.from("nested skill bytes\n")],
            ["guide/guide.txt", Buffer.from("nested guide bytes\n")],
            ["guide/guide0", Buffer.from("nested neighbor bytes\n")],
            ["guide/guide/notes", Buffer.from("deeper notes bytes\n")],
          ])
        : new Map([
            ["SKILL.md", Buffer.from("nested skill bytes\n")],
            ["guide.txt", Buffer.from("nested guide bytes\n")],
            ["guide0", Buffer.from("nested neighbor bytes\n")],
            ["guide/notes", Buffer.from("deeper notes bytes\n")],
          ]);
    },
  };
}

async function sandbox(t) {
  const path = await mkdtemp(join(tmpdir(), "folder-tree-sort-boundaries-"));
  const root = await realpath(path);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function inventory(root) {
  const files = [];
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await walk(path);
      else files.push(relative(root, path).split(sep).join("/"));
    }
  }
  await walk(root);
  return files.sort();
}

async function assertFolder(result, target, revision) {
  const expected = revision.expected(target);
  assert.deepEqual(result.files, [...expected.keys()].sort());
  assert.deepEqual(await inventory(result.path), [...expected.keys()].sort());
  for (const [path, bytes] of expected)
    assert.deepEqual(
      await readFile(join(result.path, ...path.split("/"))),
      bytes,
    );
}

test("folder retrieval respects Git tree sort boundaries for each pinned revision", async (t) => {
  const cacheRoot = await sandbox(t);
  const first = buildRevision("outer guide0 revision one\n");
  const second = buildRevision("outer guide0 revision two\n");
  assert.notEqual(first.commit, second.commit);

  for (const revision of [first, second]) {
    const initial = await cacheSkillFolder({
      repository,
      folder,
      commit: revision.commit,
      cacheRoot,
      readSnapshot: async (identity) => revision.snapshot(identity.folder),
    });
    await assertFolder(initial, folder, revision);

    const reused = await cacheSkillFolder({
      repository,
      folder,
      commit: revision.commit,
      cacheRoot,
      readSnapshot: async () => {
        throw new Error("offline reuse must not read a snapshot");
      },
    });
    await assertFolder(reused, folder, revision);
  }

  const nested = await cacheSkillFolder({
    repository,
    folder: nestedFolder,
    commit: second.commit,
    cacheRoot,
    readSnapshot: async (identity) => second.snapshot(identity.folder),
  });
  await assertFolder(nested, nestedFolder, second);
  const nestedOffline = await cacheSkillFolder({
    repository,
    folder: nestedFolder,
    commit: second.commit,
    cacheRoot,
    readSnapshot: async () => {
      throw new Error("offline nested reuse must not read a snapshot");
    },
  });
  await assertFolder(nestedOffline, nestedFolder, second);
});
