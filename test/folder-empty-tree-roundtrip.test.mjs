import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/empty-tree-roundtrip";
const folder = "skills/empty-tree-skill";

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function buildRevision(files, parent, timestamp) {
  const trees = {};
  const saveTree = (entries) => {
    const sorted = [...entries].sort(
      ([leftMode, leftName], [rightMode, rightName]) => {
        const left = Buffer.from(leftName + (leftMode === "40000" ? "/" : ""));
        const right = Buffer.from(
          rightName + (rightMode === "40000" ? "/" : ""),
        );
        return Buffer.compare(left, right);
      },
    );
    const bytes = Buffer.concat(
      sorted.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", bytes);
    trees[id] = bytes.toString("base64");
    return id;
  };
  const emptyTree = saveTree([]);
  const nested = new Map([["branch-c", new Map()]]);
  const dirs = new Map([
    ["branch-a", new Map()],
    ["branch-b", new Map()],
    ["nested", nested],
  ]);
  for (const [path, contents] of Object.entries(files)) {
    const parts = path.split("/");
    let entries = dirs;
    for (const part of parts.slice(0, -1)) {
      if (!entries.has(part)) entries.set(part, new Map());
      entries = entries.get(part);
    }
    entries.set(parts.at(-1), Buffer.from(contents));
  }
  const makeTree = (entries) => {
    const children = [...entries].map(([name, value]) => {
      if (value instanceof Map) {
        // Keep the explicitly represented empty branches in the Git tree.
        const id = value.size === 0 ? emptyTree : makeTree(value);
        return ["40000", name, id];
      }
      return ["100644", name, objectId("blob", value)];
    });
    return saveTree(children);
  };
  const skillTree = makeTree(dirs);
  const skillsTree = saveTree([["40000", "empty-tree-skill", skillTree]]);
  const rootTree = saveTree([["40000", "skills", skillsTree]]);
  const parentLine = parent ? `parent ${parent}\n` : "";
  const commitBytes = Buffer.from(
    `tree ${rootTree}\n${parentLine}author Fixture <fixture@example.invalid> ${timestamp} +0000\ncommitter Fixture <fixture@example.invalid> ${timestamp} +0000\n\nempty tree revision ${timestamp}\n`,
  );
  const commit = objectId("commit", commitBytes);
  const snapshot = {
    repository,
    folder,
    commit,
    complete: true,
    git: { commit: commitBytes.toString("base64"), trees },
    entries: Object.entries(files).map(([path, contents]) => ({
      path,
      kind: "file",
      executable: false,
      bytes: Buffer.from(contents),
    })),
  };
  return { commit, files, snapshot };
}

async function assertLayout(cached, expectedFiles, expectedDirectories) {
  assert.deepEqual(cached.files, Object.keys(expectedFiles).sort());
  const files = [];
  const directories = [];
  async function walk(directory, prefix = "") {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        directories.push(path);
        await walk(join(directory, entry.name), path);
      } else {
        assert.equal(entry.isFile(), true, `unexpected non-file entry ${path}`);
        files.push(path);
      }
    }
  }
  await walk(cached.path);
  assert.deepEqual(files.sort(), Object.keys(expectedFiles).sort());
  assert.deepEqual(directories.sort(), [...expectedDirectories].sort());
  for (const [path, contents] of Object.entries(expectedFiles)) {
    assert.deepEqual(
      await readFile(join(cached.path, ...path.split("/"))),
      contents,
    );
  }
}

test("empty Git trees survive folder cache round trips across revisions", async (t) => {
  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "folder-empty-tree-roundtrip-")),
  );
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));

  const first = buildRevision(
    {
      "SKILL.md": Buffer.from("synthetic skill instructions\n"),
      "populated/keep.txt": Buffer.from("kept subtree bytes\n"),
      "branch-a/moved.txt": Buffer.from("move these exact bytes\n"),
    },
    undefined,
    1700000201,
  );
  const second = buildRevision(
    {
      "SKILL.md": Buffer.from("synthetic skill instructions\n"),
      "populated/keep.txt": Buffer.from("kept subtree bytes\n"),
      "branch-b/moved.txt": Buffer.from("move these exact bytes\n"),
    },
    first.commit,
    1700000202,
  );
  assert.notEqual(first.commit, second.commit);

  const revisions = [first, second];
  for (const revision of revisions) {
    const cached = await cacheSkillFolder({
      repository,
      folder,
      commit: revision.commit,
      cacheRoot,
      readSnapshot: async (identity) => {
        assert.deepEqual(identity, {
          repository,
          folder,
          commit: revision.commit,
        });
        return revision.snapshot;
      },
    });
    await assertLayout(cached, revision.files, [
      "branch-a",
      "branch-b",
      "nested",
      "nested/branch-c",
      "populated",
    ]);
  }

  const offlineCalls = [];
  for (const revision of revisions) {
    const cached = await cacheSkillFolder({
      repository,
      folder,
      commit: revision.commit,
      cacheRoot,
      readSnapshot: async (identity) => {
        offlineCalls.push(identity.commit);
        throw new Error("offline reader must not be called for a cached pin");
      },
    });
    await assertLayout(cached, revision.files, [
      "branch-a",
      "branch-b",
      "nested",
      "nested/branch-c",
      "populated",
    ]);
  }
  assert.deepEqual(offlineCalls, []);
});
