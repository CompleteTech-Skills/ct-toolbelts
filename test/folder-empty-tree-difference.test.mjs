import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  compareCachedSkillFolderRevisions,
  compareCachedSkillFolderRevisionsDetailed,
} from "../packages/core/src/folder-offline-revision-diff.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/empty-tree-difference";
const folder = "skills/empty-tree-diff";

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function buildSnapshot(files, emptyDirs, parent, timestamp) {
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
  const root = new Map();
  const ensureDir = (dirPath) => {
    let entries = root;
    for (const part of dirPath.split("/")) {
      if (!entries.has(part)) entries.set(part, new Map());
      const next = entries.get(part);
      assert.ok(next instanceof Map, `conflict at ${dirPath}`);
      entries = next;
    }
    return entries;
  };
  for (const dir of emptyDirs) ensureDir(dir);
  for (const [path, contents] of Object.entries(files)) {
    const parts = path.split("/");
    const parentDir =
      parts.length > 1 ? ensureDir(parts.slice(0, -1).join("/")) : root;
    parentDir.set(parts.at(-1), Buffer.from(contents));
  }
  const makeTree = (entries) => {
    const children = [...entries].map(([name, value]) => {
      if (value instanceof Map) {
        const id = value.size === 0 ? emptyTree : makeTree(value);
        return ["40000", name, id];
      }
      return ["100644", name, objectId("blob", value)];
    });
    return saveTree(children);
  };
  const skillTree = makeTree(root);
  const skillsTree = saveTree([["40000", "empty-tree-diff", skillTree]]);
  const rootTree = saveTree([["40000", "skills", skillsTree]]);
  const parentLine = parent ? `parent ${parent}\n` : "";
  const commitBytes = Buffer.from(
    `tree ${rootTree}\n${parentLine}author Fixture <fixture@example.invalid> ${timestamp} +0000\ncommitter Fixture <fixture@example.invalid> ${timestamp} +0000\n\nempty tree diff fixture ${timestamp}\n`,
  );
  const commit = objectId("commit", commitBytes);
  return {
    identity: { repository, folder, commit },
    snapshot: {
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
    },
  };
}

async function seedPin(cacheRoot, fixture) {
  await cacheSkillFolder({
    ...fixture.identity,
    cacheRoot,
    readSnapshot: async (identity) => {
      assert.deepEqual(identity, fixture.identity);
      return fixture.snapshot;
    },
  });
}

test("compares empty directory changes offline while keeping existing diff compatible", async (t) => {
  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "folder-empty-tree-diff-")),
  );
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));

  const baseFiles = {
    "SKILL.md": Buffer.from("synthetic skill\n"),
    "keep/note.txt": Buffer.from("unchanged bytes\n"),
  };

  const first = buildSnapshot(
    baseFiles,
    ["kept/empty", "removed/deep", "rename-old/leaf"],
    undefined,
    1700000301,
  );
  const second = buildSnapshot(
    baseFiles,
    ["added/deep", "kept/empty", "rename-new/leaf"],
    first.identity.commit,
    1700000302,
  );
  const populated = buildSnapshot(
    {
      ...baseFiles,
      "added/deep/file.txt": Buffer.from("now populated\n"),
    },
    ["kept/empty", "rename-new/leaf"],
    second.identity.commit,
    1700000303,
  );
  const missingOlder = buildSnapshot(
    baseFiles,
    ["uncached/empty"],
    undefined,
    1700000300,
  );

  await seedPin(cacheRoot, first);
  await seedPin(cacheRoot, second);
  await seedPin(cacheRoot, populated);

  await t.test(
    "unchanged file set with nested empty directories added, removed, and renamed",
    async () => {
      const legacy = await compareCachedSkillFolderRevisions({
        from: first.identity,
        to: second.identity,
        cacheRoot,
      });
      assert.equal(legacy.complete, true);
      assert.deepEqual(legacy, {
        complete: true,
        identities: { from: first.identity, to: second.identity },
        added: [],
        removed: [],
        byteChanged: [],
        executableOnly: [],
        executableChanged: [],
      });
      assert.equal("emptyDirectories" in legacy, false);

      const forward = await compareCachedSkillFolderRevisionsDetailed({
        from: first.identity,
        to: second.identity,
        cacheRoot,
      });
      assert.equal(forward.complete, true);
      assert.deepEqual(forward, {
        complete: true,
        identities: { from: first.identity, to: second.identity },
        added: [],
        removed: [],
        byteChanged: [],
        executableOnly: [],
        executableChanged: [],
        emptyDirectories: {
          added: ["added/deep", "rename-new/leaf"],
          removed: ["removed/deep", "rename-old/leaf"],
        },
      });
    },
  );

  await t.test("reverse comparison swaps added and removed paths", async () => {
    const reverse = await compareCachedSkillFolderRevisionsDetailed({
      from: second.identity,
      to: first.identity,
      cacheRoot,
    });
    assert.equal(reverse.complete, true);
    assert.deepEqual(reverse.emptyDirectories, {
      added: ["removed/deep", "rename-old/leaf"],
      removed: ["added/deep", "rename-new/leaf"],
    });
    assert.deepEqual(reverse.added, []);
    assert.deepEqual(reverse.removed, []);
  });

  await t.test(
    "identical pins report no file or empty directory differences",
    async () => {
      const identical = await compareCachedSkillFolderRevisionsDetailed({
        from: second.identity,
        to: second.identity,
        cacheRoot,
      });
      assert.equal(identical.complete, true);
      assert.deepEqual(identical, {
        complete: true,
        identities: { from: second.identity, to: second.identity },
        added: [],
        removed: [],
        byteChanged: [],
        executableOnly: [],
        executableChanged: [],
        emptyDirectories: {
          added: [],
          removed: [],
        },
      });
    },
  );

  await t.test("empty directory converted to populated directory", async () => {
    const forward = await compareCachedSkillFolderRevisionsDetailed({
      from: second.identity,
      to: populated.identity,
      cacheRoot,
    });
    assert.equal(forward.complete, true);
    assert.deepEqual(forward.added, ["added/deep/file.txt"]);
    assert.deepEqual(forward.removed, []);
    assert.deepEqual(forward.byteChanged, []);
    assert.deepEqual(forward.executableOnly, []);
    assert.deepEqual(forward.executableChanged, []);
    assert.deepEqual(forward.emptyDirectories, {
      added: [],
      removed: ["added/deep"],
    });

    const reverse = await compareCachedSkillFolderRevisionsDetailed({
      from: populated.identity,
      to: second.identity,
      cacheRoot,
    });
    assert.equal(reverse.complete, true);
    assert.deepEqual(reverse.added, []);
    assert.deepEqual(reverse.removed, ["added/deep/file.txt"]);
    assert.deepEqual(reverse.emptyDirectories, {
      added: ["added/deep"],
      removed: [],
    });
  });

  await t.test(
    "unavailable older generation stays distinguishable from an empty tree",
    async () => {
      const incomplete = await compareCachedSkillFolderRevisionsDetailed({
        from: missingOlder.identity,
        to: second.identity,
        cacheRoot,
      });
      assert.deepEqual(incomplete, {
        complete: false,
        identities: { from: missingOlder.identity, to: second.identity },
        missing: [missingOlder.identity],
      });

      const cached = await cacheSkillFolder({
        ...second.identity,
        cacheRoot,
        readSnapshot: async () => {
          throw new Error("offline reader must not be called");
        },
      });
      assert.deepEqual(cached.identity, second.identity);
    },
  );
});
