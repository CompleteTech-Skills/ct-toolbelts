import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/unicode-skills";
const folders = ["skills/café", "skills/cafe\u0301"];
const contents = new Map([
  [folders[0], Buffer.from("# Composed folder\nUnique bytes: composed\n")],
  [folders[1], Buffer.from("# Decomposed folder\nUnique bytes: decomposed\n")],
]);

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function tree(entries, trees) {
  const body = Buffer.concat(
    entries.flatMap(([mode, name, id]) => [
      Buffer.from(`${mode} ${name}\0`, "utf8"),
      Buffer.from(id, "hex"),
    ]),
  );
  const id = objectId("tree", body);
  trees[id] = body.toString("base64");
  return id;
}

function makeRevision() {
  const trees = {};
  const folderTrees = new Map();
  for (const folder of folders) {
    const bytes = contents.get(folder);
    const blob = objectId("blob", bytes);
    folderTrees.set(folder, tree([["100644", "SKILL.md", blob]], trees));
  }

  // Git orders these sibling names by their UTF-8 bytes: the decomposed name
  // starts with ASCII "e", before the composed name's UTF-8 "é" bytes.
  const skillsTree = tree(
    [
      ["40000", "cafe\u0301", folderTrees.get(folders[1])],
      ["40000", "café", folderTrees.get(folders[0])],
    ],
    trees,
  );
  const rootTree = tree([["40000", "skills", skillsTree]], trees);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\nunicode sibling fixture\n`,
  );
  const commit = objectId("commit", commitBody);

  return {
    commit,
    snapshot(folder) {
      assert.ok(contents.has(folder), `unexpected folder ${folder}`);
      return {
        repository,
        folder,
        commit,
        complete: true,
        git: { commit: commitBody.toString("base64"), trees },
        entries: [
          {
            path: "SKILL.md",
            kind: "file",
            executable: false,
            bytes: contents.get(folder),
          },
        ],
      };
    },
  };
}

async function cacheRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "folder-unicode-pin-identity-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function assertCached(result, folder) {
  assert.deepEqual(result.identity, {
    repository,
    folder,
    commit: revision.commit,
  });
  assert.deepEqual(result.files, ["SKILL.md"]);
  assert.deepEqual(
    await readFile(join(result.path, "SKILL.md")),
    contents.get(folder),
  );
}

const revision = makeRevision();

test("offline cache pins distinguish composed and decomposed Git folder names", async (t) => {
  assert.notEqual(folders[0], folders[1]);
  assert.equal(folders[0].normalize("NFC"), folders[1].normalize("NFC"));

  for (const order of [folders, [...folders].reverse()]) {
    await t.test(
      `fill order: ${order.map((folder) => JSON.stringify(folder)).join(", ")}`,
      async (st) => {
        const root = await cacheRoot(st);
        const calls = [];
        for (const folder of order) {
          const cached = await cacheSkillFolder({
            repository,
            folder,
            commit: revision.commit,
            cacheRoot: root,
            readSnapshot: async (identity) => {
              calls.push({ ...identity });
              return revision.snapshot(identity.folder);
            },
          });
          await assertCached(cached, folder);
        }
        assert.deepEqual(
          calls,
          order.map((folder) => ({
            repository,
            folder,
            commit: revision.commit,
          })),
        );

        let offlineCalls = 0;
        for (const folder of folders) {
          const cached = await cacheSkillFolder({
            repository,
            folder,
            commit: revision.commit,
            cacheRoot: root,
            readSnapshot: async () => {
              offlineCalls += 1;
              throw new Error("offline cache reuse must not read a snapshot");
            },
          });
          await assertCached(cached, folder);
        }
        assert.equal(offlineCalls, 0);
      },
    );
  }
});
