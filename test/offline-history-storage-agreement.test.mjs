import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareOfflineSkillFileHistory } from "../packages/core/src/folder-offline-file-history.ts";
import { inventoryOfflineFolderPins } from "../packages/core/src/folder-pin-offline-inventory.ts";
import { summarizeOfflineFolderStorage } from "../packages/core/src/offline-folder-storage-sharing.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/offline-agreement";
const folder = "skills/fixture";
const filePaths = ["SKILL.md", "mutable.bin", "empty.bin"];
const manifest = [
  {
    "SKILL.md": Buffer.from("Synthetic fixture\n"),
    "mutable.bin": Buffer.from("AAAA"),
    "empty.bin": Buffer.alloc(0),
  },
  {
    "SKILL.md": Buffer.from("Synthetic fixture\n"),
    "mutable.bin": Buffer.from("BBBB"),
    "empty.bin": Buffer.alloc(0),
  },
  {
    "SKILL.md": Buffer.from("Synthetic fixture\n"),
    "mutable.bin": Buffer.from("AAAA"),
    "empty.bin": Buffer.alloc(0),
  },
];

const objectId = (type, bytes) =>
  createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${bytes.length}\0`), bytes]))
    .digest("hex");

function makeSnapshot(files, index) {
  const treeEntries = Object.entries(files)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([path, bytes]) => ({ path, bytes, id: objectId("blob", bytes) }));
  const folderBody = Buffer.concat(
    treeEntries.flatMap(({ path, id }) => [
      Buffer.from(`100644 ${path}\0`),
      Buffer.from(id, "hex"),
    ]),
  );
  const folderTree = objectId("tree", folderBody);
  const skillsBody = Buffer.concat([
    Buffer.from("40000 fixture\0"),
    Buffer.from(folderTree, "hex"),
  ]);
  const skillsTree = objectId("tree", skillsBody);
  const rootBody = Buffer.concat([
    Buffer.from("40000 skills\0"),
    Buffer.from(skillsTree, "hex"),
  ]);
  const rootTree = objectId("tree", rootBody);
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor Fixture <fixture@example.invalid> 170000000${index} +0000\ncommitter Fixture <fixture@example.invalid> 170000000${index} +0000\n\nsynthetic revision ${index}\n`,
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
    entries: treeEntries.map(({ path, bytes }) => ({
      path,
      kind: "file",
      executable: false,
      bytes,
    })),
  };
}

test("exact cached history and storage agree for equal-sized edits and restoration", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "offline-history-storage-agreement-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = join(temporary, "cache");
  await mkdir(cacheRoot);

  const snapshots = manifest.map(makeSnapshot);
  const identities = snapshots.map(({ commit }) => ({
    repository,
    folder,
    commit,
  }));
  const seedCalls = [];
  for (const snapshot of snapshots) {
    await cacheSkillFolder({
      ...snapshot,
      cacheRoot,
      readSnapshot: async (identity) => {
        seedCalls.push(identity.commit);
        assert.equal(identity.commit, snapshot.commit);
        return snapshot;
      },
    });
  }
  assert.deepEqual(
    seedCalls,
    identities.map(({ commit }) => commit),
  );

  const missing = { repository, folder, commit: "f".repeat(40) };
  const requests = [
    identities[0],
    identities[1],
    identities[1],
    identities[2],
    missing,
  ];
  const cacheOpens = [];
  const inventory = await inventoryOfflineFolderPins({
    cacheRoot,
    pins: requests,
    onCacheOpen: (identity) => cacheOpens.push(identity.commit),
  });
  assert.deepEqual(cacheOpens, [
    ...identities.map(({ commit }) => commit),
    missing.commit,
  ]);
  assert.deepEqual(
    inventory.map((result) => result.status),
    ["available", "available", "available", "available", "missing"],
  );

  const reopened = [];
  for (let index = 0; index < inventory.length - 1; index += 1) {
    const result = inventory[index];
    assert.equal(result.status, "available");
    const expected = manifest[[0, 1, 1, 2][index]];
    for (const path of filePaths) {
      const bytes = await readFile(
        join(result.folder.path, ...path.split("/")),
      );
      assert.deepEqual(bytes, expected[path]);
      reopened.push({ commit: result.folder.identity.commit, path, bytes });
    }
  }
  assert.equal(reopened[1].bytes.length, reopened[4].bytes.length);
  assert.notDeepEqual(reopened[1].bytes, reopened[4].bytes);
  assert.deepEqual(reopened[1].bytes, reopened[10].bytes);
  assert.equal(reopened[1].bytes.length, 4);
  assert.equal(reopened[2].bytes.length, 0);

  const missCalls = [];
  const history = await compareOfflineSkillFileHistory({
    identities: requests,
    paths: filePaths,
    cacheRoot,
    readSnapshotOnMiss: async (identity) => {
      missCalls.push(identity.commit);
      throw new Error(`offline cache miss: ${identity.commit}`);
    },
  });
  assert.deepEqual(missCalls, [missing.commit]);
  for (const [fileIndex, path] of filePaths.entries()) {
    assert.equal(history[fileIndex].path, path);
    assert.deepEqual(
      history[fileIndex].observations.map(({ status }) => status),
      ["read", "read", "read", "read", "missing-pin"],
    );
    for (const [position, revisionIndex] of [0, 1, 1, 2].entries()) {
      assert.deepEqual(
        Buffer.from(history[fileIndex].observations[position].bytes),
        manifest[revisionIndex][path],
      );
    }
  }
  assert.deepEqual(
    history[1].identicalByteRuns.map((run) => ({
      ...run,
      bytes: Buffer.from(run.bytes),
    })),
    [
      { firstPosition: 1, lastPosition: 1, bytes: manifest[0]["mutable.bin"] },
      { firstPosition: 2, lastPosition: 3, bytes: manifest[1]["mutable.bin"] },
      { firstPosition: 4, lastPosition: 4, bytes: manifest[2]["mutable.bin"] },
    ],
  );
  assert.deepEqual(history[1].changes, [
    { fromPosition: 1, toPosition: 2, byteChanged: true, executable: null },
    { fromPosition: 3, toPosition: 4, byteChanged: true, executable: null },
  ]);
  assert.deepEqual(
    history[2].identicalByteRuns.map((run) => ({
      ...run,
      bytes: Buffer.from(run.bytes),
    })),
    [{ firstPosition: 1, lastPosition: 4, bytes: Buffer.alloc(0) }],
  );
  assert.deepEqual(history[2].changes, []);

  const storageRequests = requests.map((identity, index) => ({
    identity,
    result: inventory[index],
  }));
  const storage = await summarizeOfflineFolderStorage({
    requests: storageRequests,
    readFile: (folderPath, path) => {
      const identityIndex = inventory.findIndex(
        (result) =>
          result.status === "available" && result.folder.path === folderPath,
      );
      assert.notEqual(
        identityIndex,
        -1,
        "storage must read an exact cached pin",
      );
      return manifest[[0, 1, 1, 2][identityIndex]][path];
    },
  });
  assert.deepEqual(storage, {
    groups: [
      {
        repository,
        folder,
        requestedRevisionCount: 4,
        availableRevisionCount: 3,
        emptyRevisionCount: 0,
        missingCommits: [missing.commit],
        unreadableCommits: [],
        incompleteComparison: true,
        totalLogicalBytesAcrossAvailable: 66,
        commonPaths: ["SKILL.md", "empty.bin"],
        commonFileCount: 2,
        commonBytes: 18,
        revisions: [
          {
            commit: identities[0].commit,
            requestCount: 1,
            status: "available",
            fileCount: 3,
            logicalBytes: 22,
            empty: false,
          },
          {
            commit: identities[1].commit,
            requestCount: 2,
            status: "available",
            fileCount: 3,
            logicalBytes: 22,
            empty: false,
          },
          {
            commit: identities[2].commit,
            requestCount: 1,
            status: "available",
            fileCount: 3,
            logicalBytes: 22,
            empty: false,
          },
          {
            commit: missing.commit,
            requestCount: 1,
            status: "missing",
            fileCount: null,
            logicalBytes: null,
            empty: null,
          },
        ],
      },
    ],
    totals: {
      groupCount: 1,
      requestedPinCount: 5,
      uniqueRevisionCount: 4,
      availableRevisionCount: 3,
      emptyRevisionCount: 0,
      missingRevisionCount: 1,
      unreadableRevisionCount: 0,
      incompleteGroupCount: 1,
    },
  });
});
