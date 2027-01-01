import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/branch-rejoin";
const folder = "skills/rejoin";

async function sandbox(t) {
  const dir = await mkdtemp(join(tmpdir(), "folder-offline-branch-rejoin-"));
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function listFiles(root) {
  const found = [];
  async function walk(dir) {
    for (const item of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, item.name);
      if (item.isDirectory()) await walk(path);
      else found.push(relative(root, path).split(sep).join("/"));
    }
  }
  await walk(root);
  return found.sort();
}

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function buildTree(entries, trees) {
  const sorted = [...entries].sort((a, b) => {
    const keyA = a.mode === "40000" ? `${a.name}/` : a.name;
    const keyB = b.mode === "40000" ? `${b.name}/` : b.name;
    return keyA < keyB ? -1 : keyA > keyB ? 1 : 0;
  });
  const body = Buffer.concat(
    sorted.flatMap((entry) => [
      Buffer.from(`${entry.mode} ${entry.name}\0`),
      Buffer.from(entry.id, "hex"),
    ]),
  );
  const id = objectId("tree", body);
  trees[id] = body.toString("base64");
  return id;
}

function buildFixture() {
  function revision(label, fileContents, parents = []) {
    const trees = {};
    const files = new Map(
      Object.entries(fileContents).map(([path, text]) => [
        path,
        Buffer.from(text),
      ]),
    );
    const referenceEntries = [];
    for (const [path, bytes] of files) {
      if (path.startsWith("references/")) {
        referenceEntries.push({
          mode: "100644",
          name: path.slice("references/".length),
          id: objectId("blob", bytes),
        });
      }
    }
    const referencesTree = buildTree(referenceEntries, trees);
    const folderTree = buildTree(
      [
        {
          mode: "100644",
          name: "SKILL.md",
          id: objectId("blob", files.get("SKILL.md")),
        },
        { mode: "40000", name: "references", id: referencesTree },
      ],
      trees,
    );
    const skillsTree = buildTree(
      [{ mode: "40000", name: "rejoin", id: folderTree }],
      trees,
    );
    const rootTree = buildTree(
      [{ mode: "40000", name: "skills", id: skillsTree }],
      trees,
    );
    const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
    const parentLines = parents.map((parent) => `parent ${parent}\n`).join("");
    const commitBody = Buffer.from(
      `tree ${rootTree}\n${parentLines}author ${author}\ncommitter ${author}\n\n${label}\n`,
    );
    const commit = objectId("commit", commitBody);
    return {
      commit,
      parents,
      commitBody,
      trees,
      expected: files,
      snapshot: {
        repository,
        folder,
        commit,
        complete: true,
        git: { commit: commitBody.toString("base64"), trees },
        entries: [...files].map(([path, bytes]) => ({
          path,
          kind: "file",
          executable: false,
          bytes: new Uint8Array(bytes),
        })),
      },
    };
  }

  const baseFiles = {
    "SKILL.md": "# Synthetic branch rejoin skill\n",
    "references/left.md": "base left\n",
    "references/right.md": "base right\n",
    "references/resolved.md": "base resolved\n",
  };
  const base = revision("common ancestor", baseFiles);
  const left = revision(
    "left side changes left.md",
    { ...baseFiles, "references/left.md": "left branch change\n" },
    [base.commit],
  );
  const right = revision(
    "right side changes right.md",
    { ...baseFiles, "references/right.md": "right branch change\n" },
    [base.commit],
  );
  const merge = revision(
    "rejoin branches with distinct resolved.md",
    {
      ...baseFiles,
      "references/left.md": "left branch change\n",
      "references/right.md": "right branch change\n",
      "references/resolved.md": "merge resolution distinct from both parents\n",
    },
    [left.commit, right.commit],
  );

  // Confirm the DAG shape and that each side changed a distinct file while
  // the merge resolved one file differently from either parent.
  assert.deepEqual(merge.parents, [left.commit, right.commit]);
  assert.equal(
    new Set([base.commit, left.commit, right.commit, merge.commit]).size,
    4,
  );
  assert.notDeepEqual(
    left.expected.get("references/left.md"),
    base.expected.get("references/left.md"),
  );
  assert.deepEqual(
    left.expected.get("references/right.md"),
    base.expected.get("references/right.md"),
  );
  assert.notDeepEqual(
    right.expected.get("references/right.md"),
    base.expected.get("references/right.md"),
  );
  assert.deepEqual(
    right.expected.get("references/left.md"),
    base.expected.get("references/left.md"),
  );
  assert.notDeepEqual(
    merge.expected.get("references/resolved.md"),
    left.expected.get("references/resolved.md"),
  );
  assert.notDeepEqual(
    merge.expected.get("references/resolved.md"),
    right.expected.get("references/resolved.md"),
  );

  return { base, left, right, merge };
}

async function assertCachedFolder(result, fixture) {
  const expectedPaths = [...fixture.expected.keys()].sort();
  assert.deepEqual(result.identity, {
    repository,
    folder,
    commit: fixture.commit,
  });
  assert.deepEqual(result.files, expectedPaths);
  assert.deepEqual(await listFiles(result.path), expectedPaths);
  for (const [path, bytes] of fixture.expected) {
    assert.deepEqual(
      await readFile(join(result.path, ...path.split("/"))),
      bytes,
    );
  }
}

function cloneSnapshot(snapshot) {
  return {
    ...snapshot,
    git: {
      commit: snapshot.git.commit,
      trees: { ...snapshot.git.trees },
    },
    entries: snapshot.entries.map((entry) => ({
      ...entry,
      bytes: new Uint8Array(entry.bytes),
    })),
  };
}

test("warm parent commits cannot assemble an uncached merge offline, then all three reopen offline in reverse order", async (t) => {
  const cacheRoot = await sandbox(t);
  const { left, right, merge } = buildFixture();

  const warmCalls = [];
  const warmReader = async (identity) => {
    warmCalls.push({ ...identity });
    if (identity.commit === left.commit) return cloneSnapshot(left.snapshot);
    if (identity.commit === right.commit) return cloneSnapshot(right.snapshot);
    throw new Error(`unexpected warm request for ${identity.commit}`);
  };

  const cachedLeft = await cacheSkillFolder({
    repository,
    folder,
    commit: left.commit,
    cacheRoot,
    readSnapshot: warmReader,
  });
  await assertCachedFolder(cachedLeft, left);

  const cachedRight = await cacheSkillFolder({
    repository,
    folder,
    commit: right.commit,
    cacheRoot,
    readSnapshot: warmReader,
  });
  await assertCachedFolder(cachedRight, right);
  assert.deepEqual(warmCalls, [
    { repository, folder, commit: left.commit },
    { repository, folder, commit: right.commit },
  ]);

  const entriesBeforeOfflineMerge = (await readdir(cacheRoot)).sort();
  const offlineMergeCalls = [];
  await assert.rejects(
    cacheSkillFolder({
      repository,
      folder,
      commit: merge.commit,
      cacheRoot,
      readSnapshot: async (identity) => {
        offlineMergeCalls.push({ ...identity });
        throw new Error("reader offline");
      },
    }),
    /reader offline/,
  );
  assert.deepEqual(offlineMergeCalls, [
    { repository, folder, commit: merge.commit },
  ]);
  assert.deepEqual(
    (await readdir(cacheRoot)).sort(),
    entriesBeforeOfflineMerge,
  );

  const mergeCalls = [];
  const cachedMerge = await cacheSkillFolder({
    repository,
    folder,
    commit: merge.commit,
    cacheRoot,
    readSnapshot: async (identity) => {
      mergeCalls.push({ ...identity });
      assert.deepEqual(identity, { repository, folder, commit: merge.commit });
      return cloneSnapshot(merge.snapshot);
    },
  });
  await assertCachedFolder(cachedMerge, merge);
  assert.deepEqual(mergeCalls, [{ repository, folder, commit: merge.commit }]);
  assert.equal(
    new Set([cachedLeft.path, cachedRight.path, cachedMerge.path]).size,
    3,
  );

  const reopenCalls = [];
  const offlineReader = async (identity) => {
    reopenCalls.push({ ...identity });
    throw new Error("offline reader should not be called");
  };
  for (const target of [merge, right, left]) {
    const reopened = await cacheSkillFolder({
      repository,
      folder,
      commit: target.commit,
      cacheRoot,
      readSnapshot: offlineReader,
    });
    await assertCachedFolder(reopened, target);
  }
  assert.deepEqual(reopenCalls, []);
});

test("merge commit rejects snapshots built from parent trees or parent resolved bytes", async (t) => {
  const cacheRoot = await sandbox(t);
  const { left, right, merge } = buildFixture();

  for (const parent of [left, right]) {
    await cacheSkillFolder({
      repository,
      folder,
      commit: parent.commit,
      cacheRoot,
      readSnapshot: async () => cloneSnapshot(parent.snapshot),
    });
  }
  const entriesBefore = (await readdir(cacheRoot)).sort();

  const parentTreeCalls = [];
  await assert.rejects(
    cacheSkillFolder({
      repository,
      folder,
      commit: merge.commit,
      cacheRoot,
      readSnapshot: async (identity) => {
        parentTreeCalls.push({ ...identity });
        return {
          ...cloneSnapshot(merge.snapshot),
          git: {
            commit: merge.snapshot.git.commit,
            trees: { ...left.trees, ...right.trees },
          },
        };
      },
    }),
  );
  assert.deepEqual(parentTreeCalls, [
    { repository, folder, commit: merge.commit },
  ]);
  assert.deepEqual((await readdir(cacheRoot)).sort(), entriesBefore);

  const staleBytesCalls = [];
  await assert.rejects(
    cacheSkillFolder({
      repository,
      folder,
      commit: merge.commit,
      cacheRoot,
      readSnapshot: async (identity) => {
        staleBytesCalls.push({ ...identity });
        const tampered = cloneSnapshot(merge.snapshot);
        for (const entry of tampered.entries) {
          if (entry.path === "references/resolved.md") {
            entry.bytes = new Uint8Array(
              left.expected.get("references/resolved.md"),
            );
          }
        }
        return tampered;
      },
    }),
  );
  assert.deepEqual(staleBytesCalls, [
    { repository, folder, commit: merge.commit },
  ]);
  assert.deepEqual((await readdir(cacheRoot)).sort(), entriesBefore);
});
