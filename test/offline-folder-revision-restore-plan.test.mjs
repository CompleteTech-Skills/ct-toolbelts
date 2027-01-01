import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { planOfflineFolderRevisionRestore } from "../packages/core/src/offline-folder-revision-restore-plan.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repositoryA = "example-org/shared";
const repositoryB = "other-org/shared";

function makeSnapshot(repository, folder, files, label) {
  const trees = {};
  const hash = (type, bytes) =>
    createHash("sha1")
      .update(Buffer.from(`${type} ${bytes.length}\0`))
      .update(bytes)
      .digest("hex");
  const entries = Object.entries({ "SKILL.md": "fixture", ...files }).map(
    ([path, value]) => {
      const bytes = Buffer.from(value);
      return { path, kind: "file", executable: false, bytes };
    },
  );
  const treeBytes = Buffer.concat(
    entries
      .slice()
      .sort((left, right) => left.path.localeCompare(right.path))
      .flatMap((entry) => [
        Buffer.from(`100644 ${entry.path}\0`),
        Buffer.from(hash("blob", entry.bytes), "hex"),
      ]),
  );
  const folderTreeId = hash("tree", treeBytes);
  trees[folderTreeId] = treeBytes.toString("base64");
  const rootBytes = Buffer.concat([
    Buffer.from("40000 shared\0"),
    Buffer.from(folderTreeId, "hex"),
  ]);
  const treeId = hash("tree", rootBytes);
  trees[treeId] = rootBytes.toString("base64");
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBytes = Buffer.from(
    `tree ${treeId}\nauthor ${author}\ncommitter ${author}\n\n${label}\n`,
  );
  const commit = hash("commit", commitBytes);
  return {
    repository,
    folder,
    commit,
    complete: true,
    git: { commit: commitBytes.toString("base64"), trees },
    entries,
  };
}

async function sandbox(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "offline-revision-plan-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("plans whole exact revisions from real cache writes, then works offline", async (t) => {
  const root = await sandbox(t);
  const cacheRoot = join(root, "cache");
  const first = makeSnapshot(
    repositoryA,
    "shared",
    {
      "a.txt": "alpha",
      empty: "",
      "renamed.txt": "same bytes",
    },
    "first",
  );
  const second = makeSnapshot(
    repositoryA,
    "shared",
    {
      "b.txt": "bravo",
      "renamed-again.txt": "same bytes",
    },
    "second",
  );
  const otherRepo = makeSnapshot(
    repositoryB,
    "shared",
    {
      "b.txt": "other repository",
    },
    "other repo",
  );
  const snapshots = new Map(
    [first, second, otherRepo].map((snapshot) => [snapshot.commit, snapshot]),
  );
  const pins = [first, second, otherRepo, first].map(
    ({ repository, folder, commit }) => ({ repository, folder, commit }),
  );
  const files = [
    "a.txt",
    "b.txt",
    "empty",
    "renamed.txt",
    "renamed-again.txt",
    "a.txt",
  ];
  let sourceAvailable = true;
  let reads = 0;
  const readSnapshotOnMiss = async (identity) => {
    reads++;
    if (!sourceAvailable) throw new Error("source unavailable");
    const snapshot = snapshots.get(identity.commit);
    if (!snapshot) throw new Error("snapshot absent");
    return snapshot;
  };

  const filled = await planOfflineFolderRevisionRestore({
    pins,
    files,
    cacheRoot,
    readSnapshotOnMiss,
  });
  assert.deepEqual(
    filled.pins.map((pin) => pin.status),
    ["incomplete", "incomplete", "incomplete", "incomplete"],
  );
  assert.deepEqual(filled.candidates, []);
  assert.deepEqual(filled.pins[1].missingFiles, [
    "a.txt",
    "empty",
    "renamed.txt",
    "a.txt",
  ]);
  assert.deepEqual(filled.pins[2].missingFiles, [
    "a.txt",
    "empty",
    "renamed.txt",
    "renamed-again.txt",
    "a.txt",
  ]);
  assert.equal(filled.pins[0].files[1].bytes.byteLength, 0);
  assert.deepEqual(
    filled.pins[0].files[0].bytes,
    filled.pins[0].files[3].bytes,
  );
  assert.deepEqual(
    filled.pins[0].files[2].bytes,
    filled.pins[1].files[1].bytes,
  );
  assert.equal(filled.pins[0].files[0].path, "a.txt");
  assert.equal(filled.pins[0].files.at(-1).path, "a.txt");
  assert.equal(reads, 3);
  const singleSet = await planOfflineFolderRevisionRestore({
    pins,
    files: ["a.txt", "empty", "renamed.txt", "a.txt"],
    cacheRoot,
    readSnapshotOnMiss,
  });
  assert.deepEqual(
    singleSet.candidates.map((candidate) => candidate.pinIndex),
    [0, 3],
  );

  sourceAvailable = false;
  const offline = await planOfflineFolderRevisionRestore({
    pins,
    files,
    cacheRoot,
    readSnapshotOnMiss,
  });
  assert.deepEqual(
    offline.pins.map((pin) => pin.status),
    ["incomplete", "incomplete", "incomplete", "incomplete"],
  );
  assert.equal(reads, 3);
  assert.deepEqual(
    offline.pins.map((pin) => pin.identity.repository),
    [repositoryA, repositoryA, repositoryB, repositoryA],
  );

  const unknown = {
    repository: repositoryA,
    folder: "shared",
    commit: "f".repeat(40),
  };
  const unavailable = await planOfflineFolderRevisionRestore({
    pins: [unknown],
    files: ["a.txt"],
    cacheRoot,
    readSnapshotOnMiss: async () => {
      throw new Error("source unavailable");
    },
  });
  assert.equal(unavailable.pins[0].status, "missing-pin");
});

test("preserves cache read failures as errors", async (t) => {
  const root = await sandbox(t);
  const cacheRoot = join(root, "blocked");
  const pin = {
    repository: repositoryA,
    folder: "skill",
    commit: "a".repeat(40),
  };
  const failure = new Error("synthetic cache read failure");
  const result = await planOfflineFolderRevisionRestore({
    pins: [pin],
    files: ["file"],
    cacheRoot,
    readSnapshotOnMiss: async () => {
      throw new Error("should not fill");
    },
    readCachedFolder: async () => ({ status: "error", error: failure }),
  });
  assert.equal(result.pins[0].status, "error");
  assert.equal(result.pins[0].error, failure);
});
