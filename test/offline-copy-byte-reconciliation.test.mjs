import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";
import { inventoryOfflineFolderPins } from "../packages/core/src/folder-pin-offline-inventory.ts";
import { summarizeOfflineFolderStorage } from "../packages/core/src/offline-folder-storage-sharing.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/reconcile-bytes";

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");
}

function encodeTree(entries) {
  const sorted = [...entries].sort((left, right) => {
    const leftKey = left.isDir ? `${left.name}/` : left.name;
    const rightKey = right.isDir ? `${right.name}/` : right.name;
    return Buffer.compare(Buffer.from(leftKey), Buffer.from(rightKey));
  });
  return Buffer.concat(
    sorted.map((entry) =>
      Buffer.concat([
        Buffer.from(`${entry.mode} ${entry.name}\0`),
        Buffer.from(entry.id, "hex"),
      ]),
    ),
  );
}

/**
 * Build a synthetic Git commit whose tree contains one or more folder trees.
 * Each folder maps relative POSIX paths to UTF-8 strings or Uint8Arrays.
 */
function makeCommitFixture(message, folderFiles) {
  const trees = {};
  const blobMaps = {};

  function buildSubtree(files) {
    const rootNode = { files: new Map(), dirs: new Map() };
    for (const [relativePath, raw] of Object.entries(files)) {
      const bytes =
        typeof raw === "string" ? Buffer.from(raw, "utf8") : Buffer.from(raw);
      const parts = relativePath.split("/");
      let node = rootNode;
      for (let index = 0; index < parts.length - 1; index += 1) {
        const segment = parts[index];
        let child = node.dirs.get(segment);
        if (!child) {
          child = { files: new Map(), dirs: new Map() };
          node.dirs.set(segment, child);
        }
        node = child;
      }
      node.files.set(parts.at(-1), bytes);
    }

    function finalizeNode(node) {
      const entries = [];
      for (const [name, bytes] of node.files.entries()) {
        const id = objectId("blob", bytes);
        entries.push({ mode: "100644", name, id, isDir: false });
      }
      for (const [name, child] of node.dirs.entries()) {
        const childId = finalizeNode(child);
        entries.push({ mode: "40000", name, id: childId, isDir: true });
      }
      const treeBody = encodeTree(entries);
      const treeId = objectId("tree", treeBody);
      trees[treeId] = treeBody.toString("base64");
      return treeId;
    }

    return finalizeNode(rootNode);
  }

  const rootNode = { files: new Map(), dirs: new Map() };
  for (const [folder, files] of Object.entries(folderFiles)) {
    const normalized = new Map();
    for (const [relativePath, raw] of Object.entries(files)) {
      const bytes =
        typeof raw === "string" ? Buffer.from(raw, "utf8") : Buffer.from(raw);
      normalized.set(relativePath, bytes);
    }
    blobMaps[folder] = normalized;
    const folderTreeId = buildSubtree(files);
    const segments = folder.split("/");
    let node = rootNode;
    for (let index = 0; index < segments.length - 1; index += 1) {
      const segment = segments[index];
      let child = node.dirs.get(segment);
      if (!child) {
        child = { files: new Map(), dirs: new Map() };
        node.dirs.set(segment, child);
      }
      node = child;
    }
    node.dirs.set(segments.at(-1), { prebuiltId: folderTreeId });
  }

  function finalizeTop(node) {
    if (node.prebuiltId) return node.prebuiltId;
    const entries = [];
    for (const [name, child] of node.dirs.entries()) {
      const childId = finalizeTop(child);
      entries.push({ mode: "40000", name, id: childId, isDir: true });
    }
    const treeBody = encodeTree(entries);
    const treeId = objectId("tree", treeBody);
    trees[treeId] = treeBody.toString("base64");
    return treeId;
  }

  const rootTreeId = finalizeTop(rootNode);
  const commitBody = Buffer.from(
    `tree ${rootTreeId}\nauthor Fixture <fixture@example.invalid> 1700000000 +0000\ncommitter Fixture <fixture@example.invalid> 1700000000 +0000\n\n${message}\n`,
  );
  const commit = objectId("commit", commitBody);
  const git = { commit: commitBody.toString("base64"), trees };

  function snapshotFor(folder) {
    const files = blobMaps[folder];
    assert.ok(files, `unknown folder in fixture: ${folder}`);
    const entries = [...files.entries()]
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([path, bytes]) => ({
        path,
        kind: "file",
        executable: false,
        bytes: new Uint8Array(bytes),
      }));
    return {
      repository,
      folder,
      commit,
      complete: true,
      git,
      entries,
    };
  }

  return { commit, snapshotFor, blobMaps };
}

function summarizeCopyResults(results) {
  const byPin = new Map();
  for (const entry of results) {
    const key = `${entry.identity.repository}|${entry.identity.folder}|${entry.identity.commit}`;
    let bucket = byPin.get(key);
    if (!bucket) {
      bucket = {
        identity: entry.identity,
        readFiles: new Map(),
        missingPinPaths: [],
        missingFilePaths: [],
        readableBytes: 0,
      };
      byPin.set(key, bucket);
    }
    if (entry.status === "read") {
      assert.ok(entry.bytes instanceof Uint8Array);
      bucket.readFiles.set(entry.path, new Uint8Array(entry.bytes));
      bucket.readableBytes += entry.bytes.byteLength;
    } else if (entry.status === "missing-pin") {
      assert.equal("bytes" in entry, false);
      bucket.missingPinPaths.push(entry.path);
    } else {
      bucket.missingFilePaths.push(entry.path);
    }
  }
  return byPin;
}

async function createSandbox(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "offline-copy-byte-reconciliation-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot);
  return cacheRoot;
}

test("reconciles copied bytes against storage sharing across revisions, reordered requests, and a missing commit with a matching sibling", async (t) => {
  const cacheRoot = await createSandbox(t);
  const sharedBody = "shared-skill-body\n";
  const movedBytes = "identical-moved-bytes";
  const equalLengthV1 = Buffer.from([0x10, 0x20, 0x30, 0x40]);
  const equalLengthV2 = Buffer.from([0x10, 0x99, 0x30, 0x40]);

  const alphaV1Fixture = makeCommitFixture("alpha v1", {
    "skills/alpha": {
      "SKILL.md": sharedBody,
      "docs/a.txt": movedBytes,
      "empty.txt": "",
      "fixed.bin": equalLengthV1,
    },
  });
  const alphaV2Fixture = makeCommitFixture("alpha v2", {
    "skills/alpha": {
      "SKILL.md": sharedBody,
      "notes/b.txt": movedBytes,
      "empty.txt": "",
      "fixed.bin": equalLengthV2,
    },
  });
  const siblingCommitFixture = makeCommitFixture("sibling only cached", {
    "skills/alpha": {
      "SKILL.md": sharedBody,
      "docs/a.txt": movedBytes,
      "empty.txt": "",
      "fixed.bin": equalLengthV1,
    },
    "skills/beta": {
      "SKILL.md": sharedBody,
      "docs/a.txt": movedBytes,
      "empty.txt": "",
      "fixed.bin": equalLengthV1,
    },
  });

  const alphaId1 = {
    repository,
    folder: "skills/alpha",
    commit: alphaV1Fixture.commit,
  };
  const alphaId2 = {
    repository,
    folder: "skills/alpha",
    commit: alphaV2Fixture.commit,
  };
  const alphaMissingId = {
    repository,
    folder: "skills/alpha",
    commit: siblingCommitFixture.commit,
  };
  const betaSiblingId = {
    repository,
    folder: "skills/beta",
    commit: siblingCommitFixture.commit,
  };

  // Seed alpha v1, alpha v2, and sibling beta at the missing commit.
  // alpha@siblingCommitFixture.commit is intentionally left uncached.
  await cacheSkillFolder({
    ...alphaId1,
    cacheRoot,
    readSnapshot: async () => alphaV1Fixture.snapshotFor("skills/alpha"),
  });
  await cacheSkillFolder({
    ...alphaId2,
    cacheRoot,
    readSnapshot: async () => alphaV2Fixture.snapshotFor("skills/alpha"),
  });
  await cacheSkillFolder({
    ...betaSiblingId,
    cacheRoot,
    readSnapshot: async () => siblingCommitFixture.snapshotFor("skills/beta"),
  });

  const pins = [alphaId1, alphaId2, alphaMissingId, betaSiblingId];
  const inventoryResults = await inventoryOfflineFolderPins({
    cacheRoot,
    pins,
  });

  assert.deepEqual(
    inventoryResults.map((result) => result.status),
    ["available", "available", "missing", "available"],
  );

  const storageReads = [];
  const storageSummary = await summarizeOfflineFolderStorage({
    requests: pins.map((identity, index) => ({
      identity,
      result: inventoryResults[index],
    })),
    readFile: async (folderPath, relativePath) => {
      storageReads.push({ folderPath, relativePath });
      return new Uint8Array(
        await readFile(join(folderPath, ...relativePath.split("/"))),
      );
    },
  });

  assert.equal(storageSummary.groups.length, 2);
  const alphaGroup = storageSummary.groups.find(
    (group) => group.folder === "skills/alpha",
  );
  const betaGroup = storageSummary.groups.find(
    (group) => group.folder === "skills/beta",
  );
  assert.ok(alphaGroup);
  assert.ok(betaGroup);

  const expectedAlphaV1Bytes =
    sharedBody.length + movedBytes.length + 0 + equalLengthV1.byteLength;
  const expectedAlphaV2Bytes =
    sharedBody.length + movedBytes.length + 0 + equalLengthV2.byteLength;

  assert.equal(alphaGroup.incompleteComparison, true);
  assert.deepEqual(alphaGroup.missingCommits, [alphaMissingId.commit]);
  assert.deepEqual(alphaGroup.unreadableCommits, []);
  assert.deepEqual(alphaGroup.commonPaths, ["SKILL.md", "empty.txt"]);
  assert.equal(alphaGroup.commonFileCount, 2);
  assert.equal(alphaGroup.commonBytes, sharedBody.length);
  assert.equal(
    alphaGroup.totalLogicalBytesAcrossAvailable,
    expectedAlphaV1Bytes + expectedAlphaV2Bytes,
  );
  assert.equal(betaGroup.incompleteComparison, false);
  assert.equal(
    betaGroup.totalLogicalBytesAcrossAvailable,
    expectedAlphaV1Bytes,
  );

  const alphaV1Files = ["SKILL.md", "docs/a.txt", "empty.txt", "fixed.bin"];
  const alphaV2Files = ["SKILL.md", "notes/b.txt", "empty.txt", "fixed.bin"];
  const missingFiles = ["SKILL.md", "docs/a.txt", "empty.txt", "fixed.bin"];
  const betaFiles = ["SKILL.md", "docs/a.txt", "empty.txt", "fixed.bin"];

  const missCallsFirst = [];
  const firstCopy = await copyOfflineSkillFolderFiles({
    cacheRoot,
    requests: [
      { ...alphaId1, files: alphaV1Files },
      { ...alphaId2, files: alphaV2Files },
      { ...alphaMissingId, files: missingFiles },
      { ...betaSiblingId, files: betaFiles },
    ],
    readSnapshotOnMiss: async (identity) => {
      missCallsFirst.push({ ...identity });
      throw new Error("offline cache miss");
    },
  });

  const missCallsSecond = [];
  const secondCopy = await copyOfflineSkillFolderFiles({
    cacheRoot,
    requests: [
      { ...betaSiblingId, files: [...betaFiles].reverse() },
      { ...alphaMissingId, files: [...missingFiles].reverse() },
      { ...alphaId2, files: [...alphaV2Files].reverse() },
      { ...alphaId1, files: [...alphaV1Files].reverse() },
    ],
    readSnapshotOnMiss: async (identity) => {
      missCallsSecond.push({ ...identity });
      throw new Error("offline cache miss");
    },
  });

  // Only the uncached alpha@siblingCommit should trigger a miss callback.
  assert.deepEqual(missCallsFirst, [alphaMissingId]);
  assert.deepEqual(missCallsSecond, [alphaMissingId]);

  for (const copyRun of [firstCopy, secondCopy]) {
    const byPin = summarizeCopyResults(copyRun.results);
    let alphaAvailableSum = 0;

    for (const group of storageSummary.groups) {
      for (const revision of group.revisions) {
        const key = `${group.repository}|${group.folder}|${revision.commit}`;
        const copied = byPin.get(key);
        assert.ok(copied, `missing copy summary for ${key}`);

        if (revision.status === "available") {
          assert.equal(copied.missingPinPaths.length, 0);
          assert.equal(copied.missingFilePaths.length, 0);
          assert.equal(copied.readFiles.size, revision.fileCount);
          assert.equal(copied.readableBytes, revision.logicalBytes);
          assert.equal(copied.readFiles.get("empty.txt").byteLength, 0);
          if (group.folder === "skills/alpha") {
            alphaAvailableSum += copied.readableBytes;
          }
        } else {
          assert.equal(revision.status, "missing");
          assert.equal(revision.fileCount, null);
          assert.equal(revision.logicalBytes, null);
          assert.equal(copied.readFiles.size, 0);
          assert.equal(copied.readableBytes, 0);
          assert.equal(copied.missingPinPaths.length, missingFiles.length);
        }
      }
    }

    assert.equal(
      alphaAvailableSum,
      alphaGroup.totalLogicalBytesAcrossAvailable,
    );

    const v1Copied = byPin.get(`${repository}|skills/alpha|${alphaId1.commit}`);
    const v2Copied = byPin.get(`${repository}|skills/alpha|${alphaId2.commit}`);
    assert.deepEqual(
      Buffer.from(v1Copied.readFiles.get("docs/a.txt")),
      Buffer.from(v2Copied.readFiles.get("notes/b.txt")),
    );
    assert.equal(
      v1Copied.readFiles.get("fixed.bin").byteLength,
      v2Copied.readFiles.get("fixed.bin").byteLength,
    );
    assert.notDeepEqual(
      Buffer.from(v1Copied.readFiles.get("fixed.bin")),
      Buffer.from(v2Copied.readFiles.get("fixed.bin")),
    );
  }
});

test("counts identical bytes at different paths within the same commit independently", async (t) => {
  const cacheRoot = await createSandbox(t);
  const skillBody = Buffer.from("gamma skill\n", "utf8");
  const duplicateBytes = Buffer.from("same-content-twice\n", "utf8");

  const fixture = makeCommitFixture("duplicate paths within commit", {
    "skills/gamma": {
      "SKILL.md": skillBody,
      "copy-one.txt": duplicateBytes,
      "nested/copy-two.txt": duplicateBytes,
      "empty.txt": "",
    },
  });
  const identity = {
    repository,
    folder: "skills/gamma",
    commit: fixture.commit,
  };

  await cacheSkillFolder({
    ...identity,
    cacheRoot,
    readSnapshot: async () => fixture.snapshotFor("skills/gamma"),
  });

  const inventoryResults = await inventoryOfflineFolderPins({
    cacheRoot,
    pins: [identity],
  });
  assert.equal(inventoryResults[0].status, "available");

  const storageSummary = await summarizeOfflineFolderStorage({
    requests: [{ identity, result: inventoryResults[0] }],
    readFile: async (folderPath, relativePath) =>
      new Uint8Array(
        await readFile(join(folderPath, ...relativePath.split("/"))),
      ),
  });

  const expectedLogicalBytes =
    skillBody.byteLength + duplicateBytes.byteLength * 2;
  const [group] = storageSummary.groups;
  const [revision] = group.revisions;
  assert.equal(revision.status, "available");
  assert.equal(revision.fileCount, 4);
  assert.equal(revision.logicalBytes, expectedLogicalBytes);
  assert.equal(group.commonBytes, expectedLogicalBytes);

  const forward = await copyOfflineSkillFolderFiles({
    cacheRoot,
    requests: [
      {
        ...identity,
        files: ["SKILL.md", "copy-one.txt", "nested/copy-two.txt", "empty.txt"],
      },
    ],
    readSnapshotOnMiss: async () => {
      throw new Error("unexpected cache miss");
    },
  });
  const reversed = await copyOfflineSkillFolderFiles({
    cacheRoot,
    requests: [
      {
        ...identity,
        files: ["empty.txt", "nested/copy-two.txt", "copy-one.txt", "SKILL.md"],
      },
    ],
    readSnapshotOnMiss: async () => {
      throw new Error("unexpected cache miss");
    },
  });

  for (const run of [forward, reversed]) {
    const bucket = summarizeCopyResults(run.results).get(
      `${repository}|skills/gamma|${fixture.commit}`,
    );
    assert.equal(bucket.readFiles.size, revision.fileCount);
    assert.equal(bucket.readableBytes, revision.logicalBytes);
    assert.equal(bucket.readFiles.get("empty.txt").byteLength, 0);
    assert.deepEqual(
      Buffer.from(bucket.readFiles.get("copy-one.txt")),
      Buffer.from(bucket.readFiles.get("nested/copy-two.txt")),
    );
  }
});
