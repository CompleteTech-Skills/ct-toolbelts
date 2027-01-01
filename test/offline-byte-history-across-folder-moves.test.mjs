import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";
import { compareOfflineSkillFileHistory } from "../packages/core/src/folder-offline-file-history.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/folder-move-history";
const originalFolder = "skills/alpha";
const replacementFolder = "skills/beta";
const selectedFiles = [
  "SKILL.md",
  "keep.txt",
  "edited.bin",
  "empty.bin",
  "helper.sh",
  "missing.txt",
];

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${bytes.length}\0`), bytes]))
    .digest("hex");
}

function buildTree(entries) {
  const sorted = [...entries].sort((left, right) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
  );
  const body = Buffer.concat(
    sorted.flatMap(({ mode, name, id }) => [
      Buffer.from(`${mode} ${name}\0`),
      Buffer.from(id, "hex"),
    ]),
  );
  return { id: objectId("tree", body), body };
}

function makeFolderSnapshot({ folder, files, revision }) {
  const treeEntries = Object.entries(files)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([path, entry]) => {
      const bytes = entry.bytes;
      const id = objectId("blob", bytes);
      return {
        path,
        bytes,
        executable: Boolean(entry.executable),
        id,
      };
    });

  const folderTree = buildTree(
    treeEntries.map(({ path, executable, id }) => ({
      mode: executable ? "100755" : "100644",
      name: path,
      id,
    })),
  );

  const segments = folder.split("/");
  const trees = {
    [folderTree.id]: folderTree.body.toString("base64"),
  };
  let currentTreeId = folderTree.id;
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const parentTree = buildTree([
      { mode: "40000", name: segments[index], id: currentTreeId },
    ]);
    trees[parentTree.id] = parentTree.body.toString("base64");
    currentTreeId = parentTree.id;
  }

  const timestamp = 1700000000 + revision;
  const commitBody = Buffer.from(
    `tree ${currentTreeId}\n` +
      `author Fixture <fixture@example.invalid> ${timestamp} +0000\n` +
      `committer Fixture <fixture@example.invalid> ${timestamp} +0000\n\n` +
      `synthetic snapshot ${folder} r${revision}\n`,
  );
  const commit = objectId("commit", commitBody);
  return {
    repository,
    folder,
    commit,
    complete: true,
    git: {
      commit: commitBody.toString("base64"),
      trees,
    },
    entries: treeEntries.map(({ path, bytes, executable }) => ({
      path,
      kind: "file",
      executable,
      bytes,
    })),
  };
}

function bytesOf(files, name) {
  return files[name] ? new Uint8Array(files[name].bytes) : undefined;
}

test("retrieves exact bytes and history across folder moves with an uncached pin", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "offline-byte-history-folder-moves-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot);

  const initialFiles = {
    "SKILL.md": { bytes: Buffer.from("Skill fixture\n") },
    "keep.txt": { bytes: Buffer.from("unchanged-content\n") },
    "edited.bin": { bytes: Buffer.from([0x01, 0x02, 0x03, 0x04]) },
    "empty.bin": { bytes: Buffer.alloc(0) },
    "helper.sh": {
      bytes: Buffer.from("#!/bin/sh\nexit 99\n"),
      executable: true,
    },
  };
  const replacementEditedFiles = {
    "SKILL.md": { bytes: Buffer.from("Skill fixture\n") },
    "keep.txt": { bytes: Buffer.from("unchanged-content\n") },
    "edited.bin": { bytes: Buffer.from([0x05, 0x06, 0x07, 0x08]) },
    "empty.bin": { bytes: Buffer.alloc(0) },
    "helper.sh": {
      bytes: Buffer.from("#!/bin/sh\nexit 99\n"),
      executable: true,
    },
  };
  const returnFiles = {
    "SKILL.md": { bytes: Buffer.from("Skill fixture\n") },
    "keep.txt": { bytes: Buffer.from("unchanged-content\n") },
    "edited.bin": { bytes: Buffer.from([0x09, 0x0a, 0x0b, 0x0c]) },
    "empty.bin": { bytes: Buffer.alloc(0) },
    "helper.sh": {
      bytes: Buffer.from("#!/bin/sh\nexit 99\n"),
      executable: true,
    },
  };

  const alphaInitialSnapshot = makeFolderSnapshot({
    folder: originalFolder,
    files: initialFiles,
    revision: 1,
  });
  const betaInitialSnapshot = makeFolderSnapshot({
    folder: replacementFolder,
    files: initialFiles,
    revision: 2,
  });
  const betaEditedSnapshot = makeFolderSnapshot({
    folder: replacementFolder,
    files: replacementEditedFiles,
    revision: 3,
  });
  const alphaReturnSnapshot = makeFolderSnapshot({
    folder: originalFolder,
    files: returnFiles,
    revision: 4,
  });

  // Intentionally uncached intermediate pin for the original folder, sharing
  // the same commit ID as betaInitialSnapshot whose folder contents match
  // initialFiles byte-for-byte.
  const alphaUncachedPin = {
    repository,
    folder: originalFolder,
    commit: betaInitialSnapshot.commit,
  };

  const seededSnapshots = [
    alphaInitialSnapshot,
    betaInitialSnapshot,
    betaEditedSnapshot,
    alphaReturnSnapshot,
  ];
  const seedMisses = [];
  for (const snapshot of seededSnapshots) {
    await cacheSkillFolder({
      ...snapshot,
      cacheRoot,
      readSnapshot: async (identity) => {
        seedMisses.push(`${identity.folder}@${identity.commit}`);
        return snapshot;
      },
    });
  }
  assert.deepEqual(
    seedMisses,
    seededSnapshots.map((snapshot) => `${snapshot.folder}@${snapshot.commit}`),
  );

  const alphaInitial = {
    repository,
    folder: originalFolder,
    commit: alphaInitialSnapshot.commit,
  };
  const betaInitial = {
    repository,
    folder: replacementFolder,
    commit: betaInitialSnapshot.commit,
  };
  const betaEdited = {
    repository,
    folder: replacementFolder,
    commit: betaEditedSnapshot.commit,
  };
  const alphaReturn = {
    repository,
    folder: originalFolder,
    commit: alphaReturnSnapshot.commit,
  };

  const copyRequests = [
    { identity: alphaReturn, files: returnFiles },
    { identity: betaEdited, files: replacementEditedFiles },
    { identity: alphaUncachedPin, files: null },
    { identity: betaInitial, files: initialFiles },
    { identity: alphaInitial, files: initialFiles },
  ];

  const copyMisses = [];
  const copied = await copyOfflineSkillFolderFiles({
    requests: copyRequests.map(({ identity }) => ({
      ...identity,
      files: selectedFiles,
    })),
    cacheRoot,
    readSnapshotOnMiss: async (identity) => {
      copyMisses.push({ ...identity });
      throw new Error("offline cache miss");
    },
  });

  // Only the uncached intermediate pin may miss, even though betaInitial is
  // cached at the exact same commit with identical file contents.
  assert.deepEqual(copyMisses, [alphaUncachedPin]);
  assert.equal(
    copied.results.length,
    copyRequests.length * selectedFiles.length,
  );

  for (const [requestIndex, entry] of copyRequests.entries()) {
    for (const [fileIndex, path] of selectedFiles.entries()) {
      const result =
        copied.results[requestIndex * selectedFiles.length + fileIndex];
      assert.equal(result.requestIndex, requestIndex);
      assert.equal(result.fileIndex, fileIndex);
      assert.deepEqual(result.identity, entry.identity);
      assert.equal(result.path, path);

      if (entry.files === null) {
        assert.equal(result.status, "missing-pin");
        assert.equal("bytes" in result, false);
        continue;
      }

      const expected = bytesOf(entry.files, path);
      if (expected === undefined) {
        assert.equal(result.status, "missing-file");
        assert.equal("bytes" in result, false);
      } else {
        assert.equal(result.status, "read");
        assert.deepEqual(result.bytes, expected);
      }
    }
  }

  // Compare with chronological history for the original folder (including the
  // uncached intermediate pin).
  const alphaIdentities = [alphaInitial, alphaUncachedPin, alphaReturn];
  const alphaHistoryMisses = [];
  const alphaHistory = await compareOfflineSkillFileHistory({
    identities: alphaIdentities,
    paths: selectedFiles,
    cacheRoot,
    readSnapshotOnMiss: async (identity) => {
      alphaHistoryMisses.push({ ...identity });
      throw new Error("offline cache miss");
    },
  });
  assert.deepEqual(alphaHistoryMisses, [alphaUncachedPin]);

  const alphaCopyByRequest = [
    copied.results.slice(4 * selectedFiles.length, 5 * selectedFiles.length),
    copied.results.slice(2 * selectedFiles.length, 3 * selectedFiles.length),
    copied.results.slice(0, selectedFiles.length),
  ];

  for (const [fileIndex, historyEntry] of alphaHistory.entries()) {
    assert.equal(historyEntry.path, selectedFiles[fileIndex]);
    assert.equal(historyEntry.observations.length, alphaIdentities.length);
    for (const [posIndex, obs] of historyEntry.observations.entries()) {
      const copyResult = alphaCopyByRequest[posIndex][fileIndex];
      assert.equal(obs.position, posIndex + 1);
      assert.deepEqual(obs.identity, alphaIdentities[posIndex]);
      assert.equal(obs.status, copyResult.status);
      if (copyResult.status === "read") {
        assert.deepEqual(obs.bytes, copyResult.bytes);
      } else {
        assert.equal("bytes" in obs, false);
      }
    }
  }

  const alphaByPath = Object.fromEntries(
    alphaHistory.map((entry) => [entry.path, entry]),
  );
  assert.deepEqual(
    alphaByPath["keep.txt"].identicalByteRuns.map((run) => [
      run.firstPosition,
      run.lastPosition,
    ]),
    [
      [1, 1],
      [3, 3],
    ],
  );
  assert.deepEqual(alphaByPath["keep.txt"].changes, []);
  assert.deepEqual(alphaByPath["empty.bin"].changes, []);
  assert.deepEqual(
    alphaByPath["empty.bin"].identicalByteRuns.map((run) => [
      run.firstPosition,
      run.lastPosition,
      run.bytes.byteLength,
    ]),
    [
      [1, 1, 0],
      [3, 3, 0],
    ],
  );
  assert.deepEqual(alphaByPath["edited.bin"].changes, [
    {
      fromPosition: 1,
      toPosition: 3,
      byteChanged: true,
      executable: null,
    },
  ]);
  assert.deepEqual(alphaByPath["missing.txt"].identicalByteRuns, []);
  assert.deepEqual(alphaByPath["missing.txt"].changes, []);

  // Compare with chronological history for the replacement folder.
  const betaIdentities = [betaInitial, betaEdited];
  const betaHistoryMisses = [];
  const betaHistory = await compareOfflineSkillFileHistory({
    identities: betaIdentities,
    paths: selectedFiles,
    cacheRoot,
    readSnapshotOnMiss: async (identity) => {
      betaHistoryMisses.push({ ...identity });
      throw new Error("unexpected miss for cached replacement pin");
    },
  });
  assert.deepEqual(betaHistoryMisses, []);

  const betaCopyByRequest = [
    copied.results.slice(3 * selectedFiles.length, 4 * selectedFiles.length),
    copied.results.slice(1 * selectedFiles.length, 2 * selectedFiles.length),
  ];

  for (const [fileIndex, historyEntry] of betaHistory.entries()) {
    assert.equal(historyEntry.path, selectedFiles[fileIndex]);
    assert.equal(historyEntry.observations.length, betaIdentities.length);
    for (const [posIndex, obs] of historyEntry.observations.entries()) {
      const copyResult = betaCopyByRequest[posIndex][fileIndex];
      assert.equal(obs.position, posIndex + 1);
      assert.deepEqual(obs.identity, betaIdentities[posIndex]);
      assert.equal(obs.status, copyResult.status);
      if (copyResult.status === "read") {
        assert.deepEqual(obs.bytes, copyResult.bytes);
      } else {
        assert.equal("bytes" in obs, false);
      }
    }
  }

  const betaByPath = Object.fromEntries(
    betaHistory.map((entry) => [entry.path, entry]),
  );
  assert.deepEqual(
    betaByPath["keep.txt"].identicalByteRuns.map((run) => [
      run.firstPosition,
      run.lastPosition,
    ]),
    [[1, 2]],
  );
  assert.deepEqual(betaByPath["keep.txt"].changes, []);
  assert.deepEqual(
    betaByPath["empty.bin"].identicalByteRuns.map((run) => [
      run.firstPosition,
      run.lastPosition,
      run.bytes.byteLength,
    ]),
    [[1, 2, 0]],
  );
  assert.deepEqual(betaByPath["edited.bin"].changes, [
    {
      fromPosition: 1,
      toPosition: 2,
      byteChanged: true,
      executable: null,
    },
  ]);
  assert.deepEqual(betaByPath["missing.txt"].identicalByteRuns, []);
  assert.deepEqual(betaByPath["missing.txt"].changes, []);

  // Warm reads for all cached pins must stay completely offline.
  const warmMisses = [];
  const warmCopy = await copyOfflineSkillFolderFiles({
    requests: [alphaReturn, betaEdited, betaInitial, alphaInitial].map(
      (identity) => ({
        ...identity,
        files: selectedFiles,
      }),
    ),
    cacheRoot,
    readSnapshotOnMiss: async (identity) => {
      warmMisses.push({ ...identity });
      throw new Error("unexpected miss during warm offline read");
    },
  });
  assert.deepEqual(warmMisses, []);
  assert.equal(warmCopy.results.length, 4 * selectedFiles.length);
  for (const result of warmCopy.results) {
    if (result.path === "missing.txt") {
      assert.equal(result.status, "missing-file");
    } else {
      assert.equal(result.status, "read");
    }
  }
});
