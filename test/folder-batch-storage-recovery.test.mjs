import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolderBatch } from "../packages/core/src/folder-batch-retry-selection.ts";
import { inventoryOfflineFolderPins } from "../packages/core/src/folder-pin-offline-inventory.ts";
import { summarizeOfflineFolderStorage } from "../packages/core/src/offline-folder-storage-sharing.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/folder-batch-storage-recovery";
const folder = "skills/alpha";

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${bytes.length}\0`), bytes]))
    .digest("hex");
}

function encodeTree(entries) {
  const sorted = [...entries].sort((left, right) => {
    const a = Buffer.from(`${left[1]}${left[0] === "40000" ? "/" : ""}`);
    const b = Buffer.from(`${right[1]}${right[0] === "40000" ? "/" : ""}`);
    return Buffer.compare(a, b);
  });
  return Buffer.concat(
    sorted.flatMap(([mode, name, id]) => [
      Buffer.from(`${mode} ${name}\0`),
      Buffer.from(id, "hex"),
    ]),
  );
}

function buildSnapshot(identity, files, marker) {
  const trees = {};
  function addTree(entries) {
    const body = encodeTree(entries);
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  }

  const rootDir = new Map();
  const subDirs = new Map();
  const entryList = [];
  for (const relativePath of Object.keys(files).sort()) {
    const bytes = files[relativePath];
    assert.ok(bytes instanceof Uint8Array);
    const blobId = objectId("blob", bytes);
    const parts = relativePath.split("/");
    if (parts.length === 1) {
      rootDir.set(parts[0], ["100644", parts[0], blobId]);
    } else {
      assert.equal(parts.length, 2, "fixture helper expects max depth 2");
      const [dir, name] = parts;
      if (!subDirs.has(dir)) subDirs.set(dir, []);
      subDirs.get(dir).push(["100644", name, blobId]);
    }
    entryList.push({
      path: relativePath,
      kind: "file",
      bytes: new Uint8Array(bytes),
      executable: false,
    });
  }

  for (const [dir, entries] of subDirs.entries()) {
    rootDir.set(dir, ["40000", dir, addTree(entries)]);
  }

  const leafId = addTree([...rootDir.values()]);
  const skillsId = addTree([
    ["40000", identity.folder.split("/").at(-1), leafId],
  ]);
  const rootId = addTree([["40000", "skills", skillsId]]);
  const commitBody = Buffer.from(
    `tree ${rootId}\nauthor Fixture <fixture@example.test> 0 +0000\ncommitter Fixture <fixture@example.test> 0 +0000\n\nsynthetic revision ${marker}\n`,
  );
  const commit = objectId("commit", commitBody);

  return {
    ...identity,
    commit,
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: entryList,
  };
}

function createDiskReader() {
  const reads = [];
  return {
    reads,
    async readFile(folderPath, relativePath) {
      reads.push({ folderPath, relativePath });
      return new Uint8Array(
        await readFile(join(folderPath, ...relativePath.split("/"))),
      );
    },
  };
}

function toStorageRequests(pins, results) {
  return pins.map((identity, index) => ({
    identity: { ...identity },
    result: results[index],
  }));
}

function totalBytes(files) {
  return Object.values(files).reduce((sum, bytes) => sum + bytes.byteLength, 0);
}

test("retrying a missing middle commit restores exact offline files and updates common storage counts", async (t) => {
  const rawRoot = await mkdtemp(join(tmpdir(), "folder-batch-storage-"));
  const cacheRoot = await realpath(rawRoot);
  t.after(() => rm(rawRoot, { recursive: true, force: true }));

  const commonSkill = Buffer.from("# alpha skill\ncommon header\n", "utf8");
  const notesOriginal = Buffer.from("status=alpha-v1\n", "utf8");
  const notesSameSizeEdit = Buffer.from("status=alpha-v2\n", "utf8");
  const sharedGuide = Buffer.from("shared guide body\n", "utf8");
  const emptyMarker = Buffer.alloc(0);

  assert.equal(notesOriginal.byteLength, notesSameSizeEdit.byteLength);
  assert.equal(emptyMarker.byteLength, 0);

  const fixtures = [
    {
      "SKILL.md": commonSkill,
      "docs/guide.md": sharedGuide,
      "notes.txt": notesOriginal,
    },
    {
      "SKILL.md": commonSkill,
      "markers/empty.txt": emptyMarker,
      "notes.txt": notesSameSizeEdit,
    },
    {
      "SKILL.md": commonSkill,
      "docs/guide.md": sharedGuide,
      "notes.txt": notesOriginal,
    },
  ];

  const snapshots = fixtures.map((files, index) =>
    buildSnapshot(
      { repository, folder, commit: "0".repeat(40) },
      files,
      index + 1,
    ),
  );
  const [c1, c2, c3] = snapshots.map((item) => item.commit);
  assert.notEqual(c1, c2);
  assert.notEqual(c2, c3);
  assert.notEqual(c1, c3);

  const batchRequests = snapshots.map(
    ({ repository: repo, folder: dir, commit }) => ({
      repository: repo,
      folder: dir,
      commit,
    }),
  );
  const inventoryPins = [...batchRequests, { ...batchRequests[0] }];

  const fetchCalls = [];
  let middleAvailable = false;
  const readSnapshot = async (identity) => {
    fetchCalls.push({ ...identity });
    const match = snapshots.find(
      (candidate) =>
        candidate.repository === identity.repository &&
        candidate.folder === identity.folder &&
        candidate.commit === identity.commit,
    );
    assert.ok(match, "fetch must only request pinned snapshot identities");
    if (identity.commit === c2 && !middleAvailable) {
      throw new Error("middle revision temporarily unavailable");
    }
    return match;
  };

  const batch = await cacheSkillFolderBatch(batchRequests, {
    cacheRoot,
    readSnapshot,
  });
  assert.deepEqual(
    batch.outcomes.map((outcome) => outcome.status),
    ["cached", "failed", "cached"],
  );
  assert.equal(fetchCalls.length, 3);

  const beforeInventory = await inventoryOfflineFolderPins({
    cacheRoot,
    pins: inventoryPins,
  });
  assert.deepEqual(
    beforeInventory.map((result) => result.status),
    ["available", "missing", "available", "available"],
  );

  const beforeReader = createDiskReader();
  const beforeSummary = await summarizeOfflineFolderStorage({
    requests: toStorageRequests(inventoryPins, beforeInventory),
    readFile: beforeReader.readFile,
  });
  const beforeSnapshot = structuredClone(beforeSummary);

  assert.equal(beforeSummary.groups.length, 1);
  const beforeGroup = beforeSummary.groups[0];
  assert.equal(beforeGroup.repository, repository);
  assert.equal(beforeGroup.folder, folder);
  assert.equal(beforeGroup.requestedRevisionCount, 3);
  assert.equal(beforeGroup.availableRevisionCount, 2);
  assert.equal(beforeGroup.emptyRevisionCount, 0);
  assert.deepEqual(beforeGroup.missingCommits, [c2]);
  assert.deepEqual(beforeGroup.unreadableCommits, []);
  assert.equal(beforeGroup.incompleteComparison, true);
  assert.equal(
    beforeGroup.totalLogicalBytesAcrossAvailable,
    totalBytes(fixtures[0]) + totalBytes(fixtures[2]),
  );
  assert.deepEqual(beforeGroup.commonPaths, [
    "SKILL.md",
    "docs/guide.md",
    "notes.txt",
  ]);
  assert.equal(beforeGroup.commonFileCount, 3);
  assert.equal(
    beforeGroup.commonBytes,
    commonSkill.byteLength + sharedGuide.byteLength + notesOriginal.byteLength,
  );
  assert.deepEqual(beforeGroup.revisions, [
    {
      commit: c1,
      requestCount: 2,
      status: "available",
      fileCount: 3,
      logicalBytes: totalBytes(fixtures[0]),
      empty: false,
    },
    {
      commit: c2,
      requestCount: 1,
      status: "missing",
      fileCount: null,
      logicalBytes: null,
      empty: null,
    },
    {
      commit: c3,
      requestCount: 1,
      status: "available",
      fileCount: 3,
      logicalBytes: totalBytes(fixtures[2]),
      empty: false,
    },
  ]);
  assert.deepEqual(beforeSummary.totals, {
    groupCount: 1,
    requestedPinCount: 4,
    uniqueRevisionCount: 3,
    availableRevisionCount: 2,
    emptyRevisionCount: 0,
    missingRevisionCount: 1,
    unreadableRevisionCount: 0,
    incompleteGroupCount: 1,
  });
  // Repeated request for c1 must not read c1 files twice.
  assert.equal(beforeReader.reads.length, 6);

  // Retry only the missing middle revision.
  middleAvailable = true;
  await batch.retry([1]);
  assert.deepEqual(
    batch.outcomes.map((outcome) => outcome.status),
    ["cached", "cached", "cached"],
  );
  assert.deepEqual(
    fetchCalls.slice(3).map((call) => call.commit),
    [c2],
  );

  const afterInventory = await inventoryOfflineFolderPins({
    cacheRoot,
    pins: inventoryPins,
  });
  assert.deepEqual(
    afterInventory.map((result) => result.status),
    ["available", "available", "available", "available"],
  );

  const afterReader = createDiskReader();
  const afterSummary = await summarizeOfflineFolderStorage({
    requests: toStorageRequests(inventoryPins, afterInventory),
    readFile: afterReader.readFile,
  });

  assert.equal(afterSummary.groups.length, 1);
  const afterGroup = afterSummary.groups[0];
  assert.equal(afterGroup.requestedRevisionCount, 3);
  assert.equal(afterGroup.availableRevisionCount, 3);
  assert.equal(afterGroup.emptyRevisionCount, 0);
  assert.deepEqual(afterGroup.missingCommits, []);
  assert.deepEqual(afterGroup.unreadableCommits, []);
  assert.equal(afterGroup.incompleteComparison, false);
  assert.equal(
    afterGroup.totalLogicalBytesAcrossAvailable,
    totalBytes(fixtures[0]) + totalBytes(fixtures[1]) + totalBytes(fixtures[2]),
  );
  assert.deepEqual(afterGroup.commonPaths, ["SKILL.md"]);
  assert.equal(afterGroup.commonFileCount, 1);
  assert.equal(afterGroup.commonBytes, commonSkill.byteLength);
  assert.deepEqual(afterGroup.revisions, [
    {
      commit: c1,
      requestCount: 2,
      status: "available",
      fileCount: 3,
      logicalBytes: totalBytes(fixtures[0]),
      empty: false,
    },
    {
      commit: c2,
      requestCount: 1,
      status: "available",
      fileCount: 3,
      logicalBytes: totalBytes(fixtures[1]),
      empty: false,
    },
    {
      commit: c3,
      requestCount: 1,
      status: "available",
      fileCount: 3,
      logicalBytes: totalBytes(fixtures[2]),
      empty: false,
    },
  ]);
  assert.deepEqual(afterSummary.totals, {
    groupCount: 1,
    requestedPinCount: 4,
    uniqueRevisionCount: 3,
    availableRevisionCount: 3,
    emptyRevisionCount: 0,
    missingRevisionCount: 0,
    unreadableRevisionCount: 0,
    incompleteGroupCount: 0,
  });
  // Repeated request for c1 must still only read c1 files once.
  assert.equal(afterReader.reads.length, 9);

  // Reopen every pin with a reader that fails on any fetch.
  let unexpectedFetchCount = 0;
  const failingReader = async () => {
    unexpectedFetchCount += 1;
    throw new Error("unexpected fetch while reopening offline cache");
  };
  for (let index = 0; index < batchRequests.length; index++) {
    const reopened = await cacheSkillFolder({
      ...batchRequests[index],
      cacheRoot,
      readSnapshot: failingReader,
    });
    const expectedFiles = Object.keys(fixtures[index]).sort();
    assert.deepEqual(reopened.files, expectedFiles);
    assert.deepEqual(reopened.identity, batchRequests[index]);
    for (const relativePath of expectedFiles) {
      const actual = await readFile(
        join(reopened.path, ...relativePath.split("/")),
      );
      assert.deepEqual(
        new Uint8Array(actual),
        new Uint8Array(fixtures[index][relativePath]),
      );
    }
  }
  assert.equal(unexpectedFetchCount, 0);

  // Earlier summary must remain unchanged after retry and follow-up reads.
  assert.deepEqual(beforeSummary, beforeSnapshot);
});
