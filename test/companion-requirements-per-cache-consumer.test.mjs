import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";
import { inventoryOfflineFolderPins } from "../packages/core/src/folder-pin-offline-inventory.ts";
import { summarizeOfflineFolderStorage } from "../packages/core/src/offline-folder-storage-sharing.ts";
import { checkOfflineRequiredFileCoverage } from "../packages/core/src/offline-required-file-coverage.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/consumer-companions-fixture";
const folder = "skills/shared";
const absentCommit = "f".repeat(40);

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");
}

function makeSnapshot(files, message) {
  const root = new Map();
  let folderTree = root;
  for (const segment of folder.split("/")) {
    const nested = new Map();
    folderTree.set(segment, nested);
    folderTree = nested;
  }
  for (const [path, value] of Object.entries(files)) {
    let directory = folderTree;
    const segments = path.split("/");
    for (const segment of segments.slice(0, -1)) {
      if (!directory.has(segment)) directory.set(segment, new Map());
      directory = directory.get(segment);
    }
    directory.set(segments.at(-1), Buffer.from(value));
  }

  const trees = {};
  const buildTree = (directory) => {
    const body = Buffer.concat(
      [...directory]
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .flatMap(([name, value]) => {
          const nested = value instanceof Map;
          const id = nested ? buildTree(value) : objectId("blob", value);
          return [
            Buffer.from(`${nested ? "40000" : "100644"} ${name}\0`),
            Buffer.from(id, "hex"),
          ];
        }),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const rootTree = buildTree(root);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );
  return {
    repository,
    folder,
    commit: objectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: Object.entries(files).map(([path, bytes]) => ({
      path,
      kind: "file",
      executable: false,
      bytes: Buffer.from(bytes),
    })),
  };
}

test("companion coverage follows each consumer while storage counts each cached revision once", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "companion-requirements-per-consumer-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = join(temporary, "cache");

  const firstFiles = {
    "SKILL.md": Buffer.from("Synthetic shared skill bytes\n"),
    "alpha.dat": Buffer.from("same-size alpha payload"),
  };
  const secondFiles = {
    "SKILL.md": Buffer.from("Synthetic shared skill bytes\n"),
    "beta.dat": Buffer.from("same-size bravo payload"),
  };
  assert.equal(
    Object.values(firstFiles).reduce((total, bytes) => total + bytes.length, 0),
    Object.values(secondFiles).reduce(
      (total, bytes) => total + bytes.length,
      0,
    ),
  );
  const first = makeSnapshot(firstFiles, "first companion revision");
  const second = makeSnapshot(secondFiles, "second companion revision");
  assert.notEqual(first.commit, second.commit);

  const snapshots = new Map([
    [first.commit, first],
    [second.commit, second],
  ]);
  let snapshotReads = 0;
  const fill = (snapshot) =>
    cacheSkillFolder({
      repository,
      folder,
      commit: snapshot.commit,
      cacheRoot,
      readSnapshot: async (identity) => {
        snapshotReads += 1;
        assert.equal(identity.commit, snapshot.commit);
        return snapshots.get(identity.commit);
      },
    });
  const firstCached = await fill(first);
  const secondCached = await fill(second);
  assert.equal(snapshotReads, 2);

  const firstPin = { repository, folder, commit: first.commit };
  const secondPin = { repository, folder, commit: second.commit };
  const absentPin = { repository, folder, commit: absentCommit };
  const consumers = [
    { ...firstPin, supportingFiles: ["alpha.dat"] },
    { ...firstPin, supportingFiles: ["beta.dat"] },
    { ...firstPin, supportingFiles: ["alpha.dat"] },
    { ...firstPin, supportingFiles: ["beta.dat"] },
    { ...secondPin, supportingFiles: ["alpha.dat"] },
    { ...secondPin, supportingFiles: ["beta.dat"] },
    { ...secondPin, supportingFiles: ["alpha.dat"] },
    { ...secondPin, supportingFiles: ["beta.dat"] },
    { ...absentPin, supportingFiles: ["alpha.dat"] },
  ];

  const coverage = await checkOfflineRequiredFileCoverage({
    cacheRoot,
    requests: consumers,
  });
  assert.deepEqual(
    coverage.map(({ requestIndex, status, entry, supportingFiles }) => ({
      requestIndex,
      status,
      entry,
      supportingFiles,
    })),
    [
      {
        requestIndex: 0,
        status: "complete",
        entry: "present",
        supportingFiles: [
          { fileIndex: 0, path: "alpha.dat", status: "present" },
        ],
      },
      {
        requestIndex: 1,
        status: "missing-companions",
        entry: "present",
        supportingFiles: [
          { fileIndex: 0, path: "beta.dat", status: "missing" },
        ],
      },
      {
        requestIndex: 2,
        status: "complete",
        entry: "present",
        supportingFiles: [
          { fileIndex: 0, path: "alpha.dat", status: "present" },
        ],
      },
      {
        requestIndex: 3,
        status: "missing-companions",
        entry: "present",
        supportingFiles: [
          { fileIndex: 0, path: "beta.dat", status: "missing" },
        ],
      },
      {
        requestIndex: 4,
        status: "missing-companions",
        entry: "present",
        supportingFiles: [
          { fileIndex: 0, path: "alpha.dat", status: "missing" },
        ],
      },
      {
        requestIndex: 5,
        status: "complete",
        entry: "present",
        supportingFiles: [
          { fileIndex: 0, path: "beta.dat", status: "present" },
        ],
      },
      {
        requestIndex: 6,
        status: "missing-companions",
        entry: "present",
        supportingFiles: [
          { fileIndex: 0, path: "alpha.dat", status: "missing" },
        ],
      },
      {
        requestIndex: 7,
        status: "complete",
        entry: "present",
        supportingFiles: [
          { fileIndex: 0, path: "beta.dat", status: "present" },
        ],
      },
      {
        requestIndex: 8,
        status: "missing-pin",
        entry: "unavailable",
        supportingFiles: [
          { fileIndex: 0, path: "alpha.dat", status: "unavailable" },
        ],
      },
    ],
  );

  const copied = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: async () => {
      throw new Error("cached coverage must not fetch a snapshot");
    },
    requests: consumers.map((request) => ({
      repository: request.repository,
      folder: request.folder,
      commit: request.commit,
      files: ["SKILL.md", ...request.supportingFiles],
    })),
  });
  for (const requestIndex of [0, 2]) {
    const result = copied.results.find(
      (item) => item.requestIndex === requestIndex && item.fileIndex === 1,
    );
    assert.equal(result.status, "read");
    assert.deepEqual(Buffer.from(result.bytes), firstFiles["alpha.dat"]);
  }
  for (const requestIndex of [5, 7]) {
    const result = copied.results.find(
      (item) => item.requestIndex === requestIndex && item.fileIndex === 1,
    );
    assert.equal(result.status, "read");
    assert.deepEqual(Buffer.from(result.bytes), secondFiles["beta.dat"]);
  }

  const inventoryPins = [firstPin, secondPin, firstPin, secondPin, absentPin];
  const inventory = await inventoryOfflineFolderPins({
    cacheRoot,
    pins: inventoryPins,
  });
  assert.deepEqual(
    inventory.map(({ status }) => status),
    ["available", "available", "available", "available", "missing"],
  );
  const storage = await summarizeOfflineFolderStorage({
    requests: inventoryPins.map((identity, index) => ({
      identity,
      result: inventory[index],
    })),
    readFile: (folderPath, relativePath) =>
      readFile(join(folderPath, relativePath)),
  });
  assert.deepEqual(storage.totals, {
    groupCount: 1,
    requestedPinCount: 5,
    uniqueRevisionCount: 3,
    availableRevisionCount: 2,
    emptyRevisionCount: 0,
    missingRevisionCount: 1,
    unreadableRevisionCount: 0,
    incompleteGroupCount: 1,
  });
  const revisions = storage.groups[0].revisions;
  assert.deepEqual(
    revisions.map(({ commit, requestCount, status, logicalBytes }) => ({
      commit,
      requestCount,
      status,
      logicalBytes,
    })),
    [
      {
        commit: first.commit,
        requestCount: 2,
        status: "available",
        logicalBytes: Object.values(firstFiles).reduce(
          (sum, bytes) => sum + bytes.length,
          0,
        ),
      },
      {
        commit: second.commit,
        requestCount: 2,
        status: "available",
        logicalBytes: Object.values(secondFiles).reduce(
          (sum, bytes) => sum + bytes.length,
          0,
        ),
      },
      {
        commit: absentCommit,
        requestCount: 1,
        status: "missing",
        logicalBytes: null,
      },
    ],
  );

  let offlineReads = 0;
  const reopenedFirst = await cacheSkillFolder({
    ...firstPin,
    cacheRoot,
    readSnapshot: async () => {
      offlineReads += 1;
      throw new Error("reader must stay unused when reopening the cache");
    },
  });
  const reopenedSecond = await cacheSkillFolder({
    ...secondPin,
    cacheRoot,
    readSnapshot: async () => {
      offlineReads += 1;
      throw new Error("reader must stay unused when reopening the cache");
    },
  });
  assert.deepEqual(reopenedFirst, firstCached);
  assert.deepEqual(reopenedSecond, secondCached);
  assert.equal(offlineReads, 0);
  assert.equal(snapshotReads, 2);
});
