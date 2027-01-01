import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";
import { compareOfflineSkillFileHistory } from "../packages/core/src/folder-offline-file-history.ts";
import { compareCachedSkillFolderRevisions } from "../packages/core/src/folder-offline-revision-diff.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/empty-companion-history";
const folder = "skills/companion-gaps";
const primaryPath = "empty.bin";
const secondaryPath = "steady-empty.bin";
const trackedPaths = [primaryPath, secondaryPath];

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${bytes.length}\0`), bytes]))
    .digest("hex");
}

function makeSnapshot(files, index) {
  const treeEntries = [...files]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([path, entry]) => ({
      path,
      bytes: entry.bytes,
      executable: entry.executable,
      id: objectId("blob", entry.bytes),
    }));
  const folderBody = Buffer.concat(
    treeEntries.flatMap(({ path, executable, id }) => [
      Buffer.from(`${executable ? "100755" : "100644"} ${path}\0`),
      Buffer.from(id, "hex"),
    ]),
  );
  const folderTree = objectId("tree", folderBody);
  const skillsBody = Buffer.concat([
    Buffer.from("40000 companion-gaps\0"),
    Buffer.from(folderTree, "hex"),
  ]);
  const skillsTree = objectId("tree", skillsBody);
  const rootBody = Buffer.concat([
    Buffer.from("40000 skills\0"),
    Buffer.from(skillsTree, "hex"),
  ]);
  const rootTree = objectId("tree", rootBody);
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor Fixture <fixture@example.invalid> 170000010${index} +0000\ncommitter Fixture <fixture@example.invalid> 170000010${index} +0000\n\nsynthetic companion revision ${index}\n`,
  );
  const commit = objectId("commit", commitBody);
  return {
    repository,
    folder,
    commit,
    complete: true,
    git: {
      commit: commitBody.toString("base64"),
      trees: {
        [rootTree]: rootBody.toString("base64"),
        [skillsTree]: skillsBody.toString("base64"),
        [folderTree]: folderBody.toString("base64"),
      },
    },
    entries: treeEntries.map(({ path, bytes, executable }) => ({
      path,
      kind: "file",
      executable,
      bytes,
    })),
  };
}

function normalizeRuns(runs) {
  return runs.map(({ firstPosition, lastPosition, bytes }) => ({
    firstPosition,
    lastPosition,
    bytes: [...bytes],
  }));
}

function failingReader(missCalls) {
  return async (identity) => {
    missCalls.push(identity.commit);
    throw new Error(`offline cache miss: ${identity.commit}`);
  };
}

async function crossCheckWithCopiesAndAdjacentDiffs({
  identities,
  paths,
  histories,
  cacheRoot,
  missingCommit,
}) {
  const copyMisses = [];
  const copied = await copyOfflineSkillFolderFiles({
    requests: identities.map((identity) => ({
      ...identity,
      files: paths,
    })),
    cacheRoot,
    readSnapshotOnMiss: failingReader(copyMisses),
  });
  const expectedCopyMisses = identities
    .filter((identity) => identity.commit === missingCommit)
    .map((identity) => identity.commit);
  assert.deepEqual(copyMisses, expectedCopyMisses);

  for (const [fileIndex, path] of paths.entries()) {
    const history = histories[fileIndex];
    assert.equal(history.path, path);
    assert.equal(history.observations.length, identities.length);
    for (const [position, identity] of identities.entries()) {
      const obs = history.observations[position];
      const direct = copied.results[position * paths.length + fileIndex];
      assert.equal(obs.position, position + 1);
      assert.deepEqual(obs.identity, identity);
      assert.equal(obs.status, direct.status);
      if (direct.status === "read") {
        assert.deepEqual(obs.bytes, direct.bytes);
      } else {
        assert.equal(obs.bytes, undefined);
      }
    }
  }

  const incompletePairs = [];
  for (let index = 0; index + 1 < identities.length; index += 1) {
    const from = identities[index];
    const to = identities[index + 1];
    const diff = await compareCachedSkillFolderRevisions({
      from,
      to,
      cacheRoot,
    });
    const fromMissing = from.commit === missingCommit;
    const toMissing = to.commit === missingCommit;
    if (fromMissing || toMissing) {
      assert.equal(diff.complete, false);
      const expectedMissing = [
        ...(fromMissing ? [from] : []),
        ...(toMissing ? [to] : []),
      ];
      assert.deepEqual(diff.missing, expectedMissing);
      incompletePairs.push([index + 1, index + 2]);
      continue;
    }

    assert.equal(diff.complete, true);
    for (const history of histories) {
      const before = history.observations[index];
      const after = history.observations[index + 1];
      const change = history.changes.find(
        (item) =>
          item.fromPosition === index + 1 && item.toPosition === index + 2,
      );
      if (before.status === "missing-file" && after.status === "read") {
        assert.equal(diff.added.includes(history.path), true);
        assert.equal(change, undefined);
      } else if (before.status === "read" && after.status === "missing-file") {
        assert.equal(diff.removed.includes(history.path), true);
        assert.equal(change, undefined);
      } else if (before.status === "read" && after.status === "read") {
        const expectedByteChanged = diff.byteChanged.includes(history.path);
        const expectedExecutable = diff.executableOnly.includes(history.path)
          ? "only"
          : diff.executableChanged.includes(history.path)
            ? "with-byte-change"
            : null;
        if (expectedByteChanged || expectedExecutable !== null) {
          assert.deepEqual(change, {
            fromPosition: index + 1,
            toPosition: index + 2,
            byteChanged: expectedByteChanged,
            executable: expectedExecutable,
          });
        } else {
          assert.equal(change, undefined);
        }
      }
    }
  }
  return incompletePairs;
}

test("empty companion history tracks mode changes, gaps, zero-byte return, duplicates, and reversal", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "empty-companion-history-gaps-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot);

  const skillMd = {
    bytes: Buffer.from("Synthetic skill\n"),
    executable: false,
  };
  const emptyNonExec = { bytes: Buffer.alloc(0), executable: false };
  const emptyExec = { bytes: Buffer.alloc(0), executable: true };
  const singleZeroByte = { bytes: Buffer.from([0]), executable: false };

  const snapshots = [
    makeSnapshot(
      [
        ["SKILL.md", skillMd],
        [primaryPath, emptyNonExec],
        [secondaryPath, emptyNonExec],
      ],
      1,
    ),
    makeSnapshot(
      [
        ["SKILL.md", skillMd],
        [primaryPath, emptyExec],
        [secondaryPath, emptyNonExec],
      ],
      2,
    ),
    makeSnapshot(
      [
        ["SKILL.md", skillMd],
        [secondaryPath, emptyNonExec],
      ],
      3,
    ),
    makeSnapshot(
      [
        ["SKILL.md", skillMd],
        [primaryPath, singleZeroByte],
        [secondaryPath, emptyNonExec],
      ],
      4,
    ),
    makeSnapshot(
      [
        ["SKILL.md", skillMd],
        [primaryPath, emptyNonExec],
        [secondaryPath, emptyNonExec],
      ],
      5,
    ),
  ];

  const seedCalls = [];
  for (const snapshot of snapshots) {
    await cacheSkillFolder({
      ...snapshot,
      cacheRoot,
      readSnapshot: async (identity) => {
        seedCalls.push(identity.commit);
        return snapshot;
      },
    });
  }
  const known = snapshots.map(({ commit }) => ({
    repository,
    folder,
    commit,
  }));
  assert.deepEqual(
    seedCalls,
    known.map(({ commit }) => commit),
  );

  const missingPin = { repository, folder, commit: "e".repeat(40) };
  const forward = [
    known[0],
    known[1],
    known[2],
    missingPin,
    known[3],
    known[4],
  ];

  // Forward pass with missing pin.
  const forwardMisses = [];
  const forwardHistory = await compareOfflineSkillFileHistory({
    identities: forward,
    paths: trackedPaths,
    cacheRoot,
    readSnapshotOnMiss: failingReader(forwardMisses),
  });
  assert.deepEqual(forwardMisses, [missingPin.commit]);
  assert.deepEqual(
    forwardHistory[0].observations.map(({ status }) => status),
    ["read", "read", "missing-file", "missing-pin", "read", "read"],
  );
  assert.deepEqual(normalizeRuns(forwardHistory[0].identicalByteRuns), [
    { firstPosition: 1, lastPosition: 2, bytes: [] },
    { firstPosition: 5, lastPosition: 5, bytes: [0] },
    { firstPosition: 6, lastPosition: 6, bytes: [] },
  ]);
  assert.deepEqual(forwardHistory[0].changes, [
    { fromPosition: 1, toPosition: 2, byteChanged: false, executable: "only" },
    {
      fromPosition: 2,
      toPosition: 5,
      byteChanged: true,
      executable: "with-byte-change",
    },
    { fromPosition: 5, toPosition: 6, byteChanged: true, executable: null },
  ]);

  assert.deepEqual(
    forwardHistory[1].observations.map(({ status }) => status),
    ["read", "read", "read", "missing-pin", "read", "read"],
  );
  assert.deepEqual(normalizeRuns(forwardHistory[1].identicalByteRuns), [
    { firstPosition: 1, lastPosition: 3, bytes: [] },
    { firstPosition: 5, lastPosition: 6, bytes: [] },
  ]);
  assert.deepEqual(forwardHistory[1].changes, []);

  const forwardIncomplete = await crossCheckWithCopiesAndAdjacentDiffs({
    identities: forward,
    paths: trackedPaths,
    histories: forwardHistory,
    cacheRoot,
    missingCommit: missingPin.commit,
  });
  assert.deepEqual(forwardIncomplete, [
    [3, 4],
    [4, 5],
  ]);

  // Warm reads over known cached pins must never invoke the reader.
  const warmMisses = [];
  const warmHistory = await compareOfflineSkillFileHistory({
    identities: known,
    paths: trackedPaths,
    cacheRoot,
    readSnapshotOnMiss: failingReader(warmMisses),
  });
  assert.deepEqual(warmMisses, []);
  assert.deepEqual(normalizeRuns(warmHistory[0].identicalByteRuns), [
    { firstPosition: 1, lastPosition: 2, bytes: [] },
    { firstPosition: 4, lastPosition: 4, bytes: [0] },
    { firstPosition: 5, lastPosition: 5, bytes: [] },
  ]);
  assert.deepEqual(normalizeRuns(warmHistory[1].identicalByteRuns), [
    { firstPosition: 1, lastPosition: 5, bytes: [] },
  ]);
  assert.deepEqual(warmHistory[1].changes, []);
  const warmIncomplete = await crossCheckWithCopiesAndAdjacentDiffs({
    identities: known,
    paths: trackedPaths,
    histories: warmHistory,
    cacheRoot,
    missingCommit: missingPin.commit,
  });
  assert.deepEqual(warmIncomplete, []);

  // Reopen with duplicate requests including a repeated missing pin.
  const duplicated = [
    known[0],
    known[0],
    known[1],
    known[2],
    missingPin,
    missingPin,
    known[3],
    known[4],
    known[4],
  ];
  const duplicateMisses = [];
  const duplicateHistory = await compareOfflineSkillFileHistory({
    identities: duplicated,
    paths: trackedPaths,
    cacheRoot,
    readSnapshotOnMiss: failingReader(duplicateMisses),
  });
  assert.deepEqual(duplicateMisses, [missingPin.commit, missingPin.commit]);
  assert.deepEqual(normalizeRuns(duplicateHistory[0].identicalByteRuns), [
    { firstPosition: 1, lastPosition: 3, bytes: [] },
    { firstPosition: 7, lastPosition: 7, bytes: [0] },
    { firstPosition: 8, lastPosition: 9, bytes: [] },
  ]);
  assert.deepEqual(duplicateHistory[0].changes, [
    { fromPosition: 2, toPosition: 3, byteChanged: false, executable: "only" },
    {
      fromPosition: 3,
      toPosition: 7,
      byteChanged: true,
      executable: "with-byte-change",
    },
    { fromPosition: 7, toPosition: 8, byteChanged: true, executable: null },
  ]);
  assert.deepEqual(normalizeRuns(duplicateHistory[1].identicalByteRuns), [
    { firstPosition: 1, lastPosition: 4, bytes: [] },
    { firstPosition: 7, lastPosition: 9, bytes: [] },
  ]);
  assert.deepEqual(duplicateHistory[1].changes, []);

  const duplicateIncomplete = await crossCheckWithCopiesAndAdjacentDiffs({
    identities: duplicated,
    paths: trackedPaths,
    histories: duplicateHistory,
    cacheRoot,
    missingCommit: missingPin.commit,
  });
  assert.deepEqual(duplicateIncomplete, [
    [4, 5],
    [5, 6],
    [6, 7],
  ]);

  // Reopen with reversed request order.
  const reversed = [...forward].reverse();
  const reversedMisses = [];
  const reversedHistory = await compareOfflineSkillFileHistory({
    identities: reversed,
    paths: trackedPaths,
    cacheRoot,
    readSnapshotOnMiss: failingReader(reversedMisses),
  });
  assert.deepEqual(reversedMisses, [missingPin.commit]);
  assert.deepEqual(
    reversedHistory[0].observations.map(({ status }) => status),
    ["read", "read", "missing-pin", "missing-file", "read", "read"],
  );
  assert.deepEqual(normalizeRuns(reversedHistory[0].identicalByteRuns), [
    { firstPosition: 1, lastPosition: 1, bytes: [] },
    { firstPosition: 2, lastPosition: 2, bytes: [0] },
    { firstPosition: 5, lastPosition: 6, bytes: [] },
  ]);
  assert.deepEqual(reversedHistory[0].changes, [
    { fromPosition: 1, toPosition: 2, byteChanged: true, executable: null },
    {
      fromPosition: 2,
      toPosition: 5,
      byteChanged: true,
      executable: "with-byte-change",
    },
    { fromPosition: 5, toPosition: 6, byteChanged: false, executable: "only" },
  ]);
  assert.deepEqual(
    reversedHistory[1].observations.map(({ status }) => status),
    ["read", "read", "missing-pin", "read", "read", "read"],
  );
  assert.deepEqual(normalizeRuns(reversedHistory[1].identicalByteRuns), [
    { firstPosition: 1, lastPosition: 2, bytes: [] },
    { firstPosition: 4, lastPosition: 6, bytes: [] },
  ]);
  assert.deepEqual(reversedHistory[1].changes, []);

  const reversedIncomplete = await crossCheckWithCopiesAndAdjacentDiffs({
    identities: reversed,
    paths: trackedPaths,
    histories: reversedHistory,
    cacheRoot,
    missingCommit: missingPin.commit,
  });
  assert.deepEqual(reversedIncomplete, [
    [2, 3],
    [3, 4],
  ]);
});
