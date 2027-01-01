import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";

const repository = "example-org/pin-buffer-reuse";

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${bytes.length}\0`), bytes]))
    .digest("hex");
}

function makeSnapshot(folder, files, label) {
  const root = new Map();
  let folderNode = root;
  for (const segment of folder === "." ? [] : folder.split("/")) {
    const next = new Map();
    folderNode.set(segment, next);
    folderNode = next;
  }
  for (const [path, bytes] of Object.entries(files)) {
    folderNode.set(path, { bytes });
  }
  const trees = {};
  const makeTree = (node) => {
    const entries = [...node]
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, makeTree(value)]
          : ["100644", name, objectId("blob", value.bytes)],
      );
    const body = Buffer.concat(
      entries.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };
  const rootTree = makeTree(root);
  const commitBytes = Buffer.from(
    `tree ${rootTree}\nauthor Fixture <fixture@example.invalid> 1700000000 +0000\ncommitter Fixture <fixture@example.invalid> 1700000000 +0000\n\nsynthetic ${label}\n`,
  );
  const commit = objectId("commit", commitBytes);
  return {
    repository,
    folder,
    commit,
    complete: true,
    git: { commit: commitBytes.toString("base64"), trees },
    entries: Object.entries(files).map(([path, bytes]) => ({
      path,
      kind: "file",
      executable: false,
      bytes,
    })),
  };
}

function createFreshReader() {
  const reads = [];
  return {
    reads,
    async readCachedFile(path) {
      reads.push(path);
      const data = await readFile(path);
      return new Uint8Array(data);
    },
  };
}

function createOverlappingBufferReader() {
  const reads = [];
  const backing = new Uint8Array(128);
  let callIndex = 0;
  return {
    reads,
    backing,
    async readCachedFile(path) {
      reads.push(path);
      const data = await readFile(path);
      backing.fill(0xdd);
      const offset = 3 + (callIndex++ % 3);
      assert.ok(offset + data.length <= backing.length);
      backing.set(data, offset);
      return backing.subarray(offset, offset + data.length);
    },
  };
}

test("pins copied bytes before reused reader buffer is overwritten", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "pin-offline-copies-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));

  const firstBytes = Buffer.from("ALPHA-v1-payload");
  const secondBytes = Buffer.from("beta");
  const sameCommit1 = Buffer.from("same-name-at-commit-one");
  const sameCommit2 = Buffer.from("same-name-at-commit-two-longer");
  const emptyBytes = Buffer.alloc(0);

  const commit1 = makeSnapshot(
    "skills/one",
    {
      "SKILL.md": Buffer.from("synthetic skill v1\n"),
      "a.bin": firstBytes,
      "b.bin": secondBytes,
      "same.txt": sameCommit1,
      "empty.bin": emptyBytes,
    },
    "commit one",
  );
  const commit2 = makeSnapshot(
    "skills/one",
    {
      "SKILL.md": Buffer.from("synthetic skill v2\n"),
      "same.txt": sameCommit2,
      "empty.bin": emptyBytes,
    },
    "commit two",
  );

  const snapshots = new Map([
    [commit1.commit, commit1],
    [commit2.commit, commit2],
  ]);

  const readSnapshotOnMiss = async (identity) => {
    const snapshot = snapshots.get(identity.commit);
    assert.ok(snapshot, `unexpected snapshot miss for ${identity.commit}`);
    return snapshot;
  };

  const requests = [
    {
      repository,
      folder: commit1.folder,
      commit: commit1.commit,
      files: [
        "a.bin",
        "b.bin",
        "a.bin",
        "missing.txt",
        "empty.bin",
        "same.txt",
      ],
    },
    {
      repository,
      folder: commit1.folder,
      commit: commit1.commit,
      files: ["a.bin", "empty.bin", "b.bin"],
    },
    {
      repository,
      folder: commit2.folder,
      commit: commit2.commit,
      files: ["same.txt", "missing.txt", "empty.bin", "same.txt"],
    },
    {
      repository,
      folder: commit1.folder,
      commit: commit1.commit,
      files: ["same.txt", "a.bin"],
    },
  ];

  const freshCache = join(temporary, "fresh-cache");
  const reusedCache = join(temporary, "reused-cache");
  const freshReader = createFreshReader();
  const reusedReader = createOverlappingBufferReader();

  const expected = await copyOfflineSkillFolderFiles({
    cacheRoot: freshCache,
    readSnapshotOnMiss,
    readCachedFile: freshReader.readCachedFile,
    requests,
  });
  const actual = await copyOfflineSkillFolderFiles({
    cacheRoot: reusedCache,
    readSnapshotOnMiss,
    readCachedFile: reusedReader.readCachedFile,
    requests,
  });

  assert.deepEqual(actual, expected);
  assert.deepEqual(
    actual.results.map(({ requestIndex, fileIndex, path, status }) => [
      requestIndex,
      fileIndex,
      path,
      status,
    ]),
    [
      [0, 0, "a.bin", "read"],
      [0, 1, "b.bin", "read"],
      [0, 2, "a.bin", "read"],
      [0, 3, "missing.txt", "missing-file"],
      [0, 4, "empty.bin", "read"],
      [0, 5, "same.txt", "read"],
      [1, 0, "a.bin", "read"],
      [1, 1, "empty.bin", "read"],
      [1, 2, "b.bin", "read"],
      [2, 0, "same.txt", "read"],
      [2, 1, "missing.txt", "missing-file"],
      [2, 2, "empty.bin", "read"],
      [2, 3, "same.txt", "read"],
      [3, 0, "same.txt", "read"],
      [3, 1, "a.bin", "read"],
    ],
  );

  const fileName = (path) => path.split(/[\\/]/).at(-1);
  assert.deepEqual(freshReader.reads.map(fileName), [
    "a.bin",
    "b.bin",
    "empty.bin",
    "same.txt",
    "same.txt",
    "empty.bin",
  ]);
  assert.deepEqual(reusedReader.reads.map(fileName), [
    "a.bin",
    "b.bin",
    "empty.bin",
    "same.txt",
    "same.txt",
    "empty.bin",
  ]);
  assert.equal(reusedReader.reads.length, 6);

  for (const entry of actual.results) {
    if (entry.status === "read") {
      assert.notEqual(entry.bytes.buffer, reusedReader.backing.buffer);
    }
  }

  // Verify mutation isolation across repeated outputs and commits.
  const firstA = actual.results[0];
  const repeatedAInRequest = actual.results[2];
  const repeatedACrossRequest = actual.results[6];
  const finalA = actual.results[14];
  assert.equal(firstA.status, "read");
  assert.equal(repeatedAInRequest.status, "read");
  assert.equal(repeatedACrossRequest.status, "read");
  assert.equal(finalA.status, "read");

  firstA.bytes[0] ^= 0xff;
  assert.deepEqual(Buffer.from(repeatedAInRequest.bytes), firstBytes);
  assert.deepEqual(Buffer.from(repeatedACrossRequest.bytes), firstBytes);
  assert.deepEqual(Buffer.from(finalA.bytes), firstBytes);

  const sameFrom1 = actual.results[5];
  const sameFrom2 = actual.results[9];
  const sameFrom2Again = actual.results[12];
  const sameFrom1Again = actual.results[13];
  assert.equal(sameFrom1.status, "read");
  assert.equal(sameFrom2.status, "read");
  assert.equal(sameFrom2Again.status, "read");
  assert.equal(sameFrom1Again.status, "read");

  sameFrom1.bytes[0] = 0;
  assert.deepEqual(Buffer.from(sameFrom1Again.bytes), sameCommit1);
  assert.deepEqual(Buffer.from(sameFrom2.bytes), sameCommit2);
  assert.deepEqual(Buffer.from(sameFrom2Again.bytes), sameCommit2);

  // Later offline reopen must not call readSnapshotOnMiss and must still match.
  const offlineMiss = async () => {
    throw new Error("unexpected snapshot miss during offline reopen");
  };
  const freshReopenReader = createFreshReader();
  const reusedReopenReader = createOverlappingBufferReader();

  const expectedReopen = await copyOfflineSkillFolderFiles({
    cacheRoot: freshCache,
    readSnapshotOnMiss: offlineMiss,
    readCachedFile: freshReopenReader.readCachedFile,
    requests,
  });
  const actualReopen = await copyOfflineSkillFolderFiles({
    cacheRoot: reusedCache,
    readSnapshotOnMiss: offlineMiss,
    readCachedFile: reusedReopenReader.readCachedFile,
    requests,
  });

  assert.deepEqual(actualReopen, expectedReopen);
  assert.deepEqual(reusedReopenReader.reads.map(fileName), [
    "a.bin",
    "b.bin",
    "empty.bin",
    "same.txt",
    "same.txt",
    "empty.bin",
  ]);
  assert.equal(reusedReopenReader.reads.length, 6);
  assert.deepEqual(actualReopen, expected);
});
