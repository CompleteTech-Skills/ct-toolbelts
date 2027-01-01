import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareCachedSkillFolderRevisionsDetailed } from "../packages/core/src/folder-offline-revision-diff.ts";
import { inventoryOfflineFolderPins } from "../packages/core/src/folder-pin-offline-inventory.ts";
import { summarizeOfflineFolderStorage } from "../packages/core/src/offline-folder-storage-sharing.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const REPO_PRIMARY = "example-org/split-primary";
const REPO_SECONDARY = "example-org/split-secondary";
const FOLDER_SHARED = "skills/shared-guide";
const FOLDER_STABLE = "skills/stable-copy";

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function makeRevision({
  repository,
  folders,
  emptyDirectories = [],
  parent,
  timestamp,
}) {
  const trees = {};
  const saveTree = (entries) => {
    const sorted = [...entries].sort(([modeA, nameA], [modeB, nameB]) => {
      const left = Buffer.from(nameA + (modeA === "40000" ? "/" : ""));
      const right = Buffer.from(nameB + (modeB === "40000" ? "/" : ""));
      return Buffer.compare(left, right);
    });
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

  const root = new Map();
  const ensureDirectory = (relativeDir) => {
    let cursor = root;
    for (const part of relativeDir.split("/")) {
      if (!cursor.has(part)) cursor.set(part, new Map());
      cursor = cursor.get(part);
      assert.ok(cursor instanceof Map, `fixture path conflict: ${relativeDir}`);
    }
    return cursor;
  };

  for (const dir of emptyDirectories) ensureDirectory(dir);
  for (const [folderPath, files] of Object.entries(folders)) {
    for (const [relPath, bytes] of Object.entries(files)) {
      const parts = `${folderPath}/${relPath}`.split("/");
      const parentDir =
        parts.length > 1 ? ensureDirectory(parts.slice(0, -1).join("/")) : root;
      parentDir.set(parts.at(-1), bytes);
    }
  }

  const buildTree = (entries) =>
    saveTree(
      [...entries].map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, value.size ? buildTree(value) : saveTree([])]
          : ["100644", name, objectId("blob", value)],
      ),
    );

  const rootTree = buildTree(root);
  const parentLine = parent ? `parent ${parent}\n` : "";
  const commitBytes = Buffer.from(
    `tree ${rootTree}\n${parentLine}author Fixture <fixture@example.invalid> ${timestamp} +0000\ncommitter Fixture <fixture@example.invalid> ${timestamp} +0000\n\nsynthetic revision ${timestamp}\n`,
  );
  const commit = objectId("commit", commitBytes);

  const snapshots = new Map(
    Object.entries(folders).map(([folder, files]) => [
      folder,
      {
        repository,
        folder,
        commit,
        complete: true,
        git: { commit: commitBytes.toString("base64"), trees },
        entries: Object.entries(files).map(([path, bytes]) => ({
          path,
          kind: "file",
          executable: false,
          bytes: new Uint8Array(bytes),
        })),
      },
    ]),
  );

  return { commit, snapshots };
}

function handCountBytes(files) {
  return Object.values(files).reduce((sum, bytes) => sum + bytes.byteLength, 0);
}

function createDiskReader(options = {}) {
  const reads = [];
  return {
    reads,
    async readFile(folderPath, relativePath) {
      reads.push({ folderPath, relativePath });
      if (options.failPath && relativePath === options.failPath) {
        throw new Error(`Synthetic read failure for ${relativePath}`);
      }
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

function assertNoPhysicalSavingsClaims(summary) {
  const serialized = JSON.stringify(summary).toLowerCase();
  for (const forbidden of [
    "physical",
    "saved",
    "savings",
    "dedup",
    "diskusage",
    "hardlink",
    "reflink",
  ]) {
    assert.equal(
      serialized.includes(forbidden),
      false,
      `storage summary must not include physical-savings claim: ${forbidden}`,
    );
  }
}

test("revision split after shared pins agrees between storage summary and detailed diff", async (t) => {
  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "folder-storage-after-revision-split-")),
  );
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));

  // Shared content across pins.
  const skillBytes = Buffer.from("# shared guide\n", "utf8"); // 15 bytes
  const duplicateBytes = Buffer.from("identical-payload\n", "utf8"); // 18 bytes
  const movedBytes = Buffer.from("moved-without-edit\n", "utf8"); // 19 bytes
  const emptyBytes = Buffer.alloc(0); // 0 bytes
  const removedBytes = Buffer.from("dropped-in-split\n", "utf8"); // 17 bytes
  const addedBytes = Buffer.from("added-in-split\n", "utf8"); // 15 bytes
  const stableBytes = Buffer.from("stable-folder-note\n", "utf8"); // 19 bytes

  const baseFiles = {
    "SKILL.md": skillBytes,
    "dup/a.txt": duplicateBytes,
    "dup/b.txt": duplicateBytes,
    "empty.txt": emptyBytes,
    "docs/before.txt": movedBytes,
    "obsolete.txt": removedBytes,
  };
  const splitFiles = {
    "SKILL.md": skillBytes,
    "dup/a.txt": duplicateBytes,
    "dup/b.txt": duplicateBytes,
    "empty.txt": emptyBytes,
    "docs/after.txt": movedBytes,
    "extra.txt": addedBytes,
  };
  const stableFiles = {
    "SKILL.md": skillBytes,
    "note.txt": stableBytes,
    "empty.txt": emptyBytes,
  };

  // Hand-counted byte totals.
  const expectedBaseBytes = 15 + 18 + 18 + 0 + 19 + 17; // 87
  const expectedSplitBytes = 15 + 18 + 18 + 0 + 19 + 15; // 85
  const expectedCommonBytes = 15 + 18 + 18 + 0; // 51 (moved, removed, added excluded)
  const expectedStableBytes = 15 + 19 + 0; // 34

  assert.equal(handCountBytes(baseFiles), expectedBaseBytes);
  assert.equal(handCountBytes(splitFiles), expectedSplitBytes);
  assert.equal(handCountBytes(stableFiles), expectedStableBytes);

  const primaryBase = makeRevision({
    repository: REPO_PRIMARY,
    folders: {
      [FOLDER_SHARED]: baseFiles,
      [FOLDER_STABLE]: stableFiles,
    },
    emptyDirectories: [`${FOLDER_SHARED}/empty/kept`],
    timestamp: 1700002001,
  });

  const primarySplit = makeRevision({
    repository: REPO_PRIMARY,
    folders: {
      [FOLDER_SHARED]: splitFiles,
      [FOLDER_STABLE]: stableFiles,
    },
    emptyDirectories: [
      `${FOLDER_SHARED}/empty/kept`,
      `${FOLDER_SHARED}/empty/added`,
    ],
    parent: primaryBase.commit,
    timestamp: 1700002002,
  });

  const secondaryShared = makeRevision({
    repository: REPO_SECONDARY,
    folders: {
      [FOLDER_SHARED]: baseFiles,
    },
    timestamp: 1700002003,
  });

  const pinPrimaryBase = {
    repository: REPO_PRIMARY,
    folder: FOLDER_SHARED,
    commit: primaryBase.commit,
  };
  const pinPrimarySplit = {
    repository: REPO_PRIMARY,
    folder: FOLDER_SHARED,
    commit: primarySplit.commit,
  };
  const pinPrimaryStable = {
    repository: REPO_PRIMARY,
    folder: FOLDER_STABLE,
    commit: primaryBase.commit,
  };
  const pinSecondaryBase = {
    repository: REPO_SECONDARY,
    folder: FOLDER_SHARED,
    commit: secondaryShared.commit,
  };

  // Seed cache for the base revision, stable sibling, and secondary repository.
  // Intentionally leave pinPrimarySplit uncached on the first pass.
  for (const [pin, snapshot] of [
    [pinPrimaryBase, primaryBase.snapshots.get(FOLDER_SHARED)],
    [pinPrimaryStable, primaryBase.snapshots.get(FOLDER_STABLE)],
    [pinSecondaryBase, secondaryShared.snapshots.get(FOLDER_SHARED)],
  ]) {
    await cacheSkillFolder({
      ...pin,
      cacheRoot,
      readSnapshot: async () => snapshot,
    });
  }

  // Two pins share the same base revision; one of them splits to pinPrimarySplit.
  const splitBatchPins = [
    pinPrimaryBase,
    pinPrimarySplit,
    pinPrimaryStable,
    pinPrimaryStable,
    pinSecondaryBase,
  ];

  await t.test(
    "missing split revision is unavailable evidence, never a deleted file",
    async () => {
      const results = await inventoryOfflineFolderPins({
        cacheRoot,
        pins: splitBatchPins,
      });
      assert.deepEqual(
        results.map((entry) => entry.status),
        ["available", "missing", "available", "available", "available"],
      );

      const reader = createDiskReader();
      const summary = await summarizeOfflineFolderStorage({
        requests: toStorageRequests(splitBatchPins, results),
        readFile: reader.readFile,
      });
      assertNoPhysicalSavingsClaims(summary);

      assert.deepEqual(summary.totals, {
        groupCount: 3,
        requestedPinCount: 5,
        uniqueRevisionCount: 4,
        availableRevisionCount: 3,
        emptyRevisionCount: 0,
        missingRevisionCount: 1,
        unreadableRevisionCount: 0,
        incompleteGroupCount: 1,
      });

      const primarySharedGroup = summary.groups.find(
        (group) =>
          group.repository === REPO_PRIMARY && group.folder === FOLDER_SHARED,
      );
      assert.ok(primarySharedGroup);
      assert.equal(primarySharedGroup.incompleteComparison, true);
      assert.deepEqual(primarySharedGroup.missingCommits, [
        primarySplit.commit,
      ]);
      assert.deepEqual(primarySharedGroup.unreadableCommits, []);
      assert.equal(primarySharedGroup.requestedRevisionCount, 2);
      assert.equal(primarySharedGroup.availableRevisionCount, 1);
      assert.equal(
        primarySharedGroup.totalLogicalBytesAcrossAvailable,
        expectedBaseBytes,
      );
      // Common files are computed across available revisions only; the missing
      // revision must not wipe them out as if its files were deleted.
      assert.deepEqual(primarySharedGroup.commonPaths, [
        "SKILL.md",
        "docs/before.txt",
        "dup/a.txt",
        "dup/b.txt",
        "empty.txt",
        "obsolete.txt",
      ]);
      assert.equal(primarySharedGroup.commonFileCount, 6);
      assert.equal(primarySharedGroup.commonBytes, expectedBaseBytes);

      const missingRevision = primarySharedGroup.revisions.find(
        (rev) => rev.commit === primarySplit.commit,
      );
      assert.deepEqual(missingRevision, {
        commit: primarySplit.commit,
        requestCount: 1,
        status: "missing",
        fileCount: null,
        logicalBytes: null,
        empty: null,
      });

      const diff = await compareCachedSkillFolderRevisionsDetailed({
        from: pinPrimaryBase,
        to: pinPrimarySplit,
        cacheRoot,
      });
      assert.deepEqual(diff, {
        complete: false,
        identities: { from: pinPrimaryBase, to: pinPrimarySplit },
        missing: [pinPrimarySplit],
      });
    },
  );

  await t.test(
    "restoring the split revision yields matching logical totals and detailed diff",
    async () => {
      // Restore the missing copy into the local cache from synthetic fixture.
      await cacheSkillFolder({
        ...pinPrimarySplit,
        cacheRoot,
        readSnapshot: async () => primarySplit.snapshots.get(FOLDER_SHARED),
      });

      const results = await inventoryOfflineFolderPins({
        cacheRoot,
        pins: splitBatchPins,
      });
      assert.deepEqual(
        results.map((entry) => entry.status),
        ["available", "available", "available", "available", "available"],
      );

      const reader = createDiskReader();
      const summary = await summarizeOfflineFolderStorage({
        requests: toStorageRequests(splitBatchPins, results),
        readFile: reader.readFile,
      });
      assertNoPhysicalSavingsClaims(summary);

      assert.deepEqual(summary.totals, {
        groupCount: 3,
        requestedPinCount: 5,
        uniqueRevisionCount: 4,
        availableRevisionCount: 4,
        emptyRevisionCount: 0,
        missingRevisionCount: 0,
        unreadableRevisionCount: 0,
        incompleteGroupCount: 0,
      });

      const primarySharedGroup = summary.groups.find(
        (group) =>
          group.repository === REPO_PRIMARY && group.folder === FOLDER_SHARED,
      );
      assert.ok(primarySharedGroup);
      assert.equal(primarySharedGroup.incompleteComparison, false);
      assert.deepEqual(primarySharedGroup.missingCommits, []);
      assert.deepEqual(primarySharedGroup.unreadableCommits, []);
      assert.equal(primarySharedGroup.requestedRevisionCount, 2);
      assert.equal(primarySharedGroup.availableRevisionCount, 2);
      assert.equal(primarySharedGroup.emptyRevisionCount, 0);
      assert.equal(
        primarySharedGroup.totalLogicalBytesAcrossAvailable,
        expectedBaseBytes + expectedSplitBytes,
      );
      // Both equal files at dup/a.txt and dup/b.txt are counted separately.
      // The moved file (docs/before.txt -> docs/after.txt) is excluded from
      // commonPaths because its path changed. The empty file is included in
      // commonPaths and adds 0 bytes.
      assert.deepEqual(primarySharedGroup.commonPaths, [
        "SKILL.md",
        "dup/a.txt",
        "dup/b.txt",
        "empty.txt",
      ]);
      assert.equal(primarySharedGroup.commonFileCount, 4);
      assert.equal(primarySharedGroup.commonBytes, expectedCommonBytes);

      assert.deepEqual(
        primarySharedGroup.revisions.map((rev) => ({
          commit: rev.commit,
          requestCount: rev.requestCount,
          status: rev.status,
          fileCount: rev.fileCount,
          logicalBytes: rev.logicalBytes,
          empty: rev.empty,
        })),
        [
          {
            commit: primaryBase.commit,
            requestCount: 1,
            status: "available",
            fileCount: 6,
            logicalBytes: expectedBaseBytes,
            empty: false,
          },
          {
            commit: primarySplit.commit,
            requestCount: 1,
            status: "available",
            fileCount: 6,
            logicalBytes: expectedSplitBytes,
            empty: false,
          },
        ],
      );

      const primaryStableGroup = summary.groups.find(
        (group) =>
          group.repository === REPO_PRIMARY && group.folder === FOLDER_STABLE,
      );
      assert.ok(primaryStableGroup);
      assert.equal(primaryStableGroup.incompleteComparison, false);
      assert.equal(
        primaryStableGroup.totalLogicalBytesAcrossAvailable,
        expectedStableBytes,
      );
      assert.equal(primaryStableGroup.commonBytes, expectedStableBytes);
      assert.equal(primaryStableGroup.commonFileCount, 3);
      assert.equal(primaryStableGroup.revisions[0].requestCount, 2);

      const secondarySharedGroup = summary.groups.find(
        (group) =>
          group.repository === REPO_SECONDARY && group.folder === FOLDER_SHARED,
      );
      assert.ok(secondarySharedGroup);
      assert.equal(secondarySharedGroup.incompleteComparison, false);
      assert.equal(
        secondarySharedGroup.totalLogicalBytesAcrossAvailable,
        expectedBaseBytes,
      );
      assert.equal(secondarySharedGroup.commonBytes, expectedBaseBytes);
      assert.equal(secondarySharedGroup.commonFileCount, 6);

      // Compare the same cached bytes with compareCachedSkillFolderRevisionsDetailed.
      const diff = await compareCachedSkillFolderRevisionsDetailed({
        from: pinPrimaryBase,
        to: pinPrimarySplit,
        cacheRoot,
      });
      assert.equal(diff.complete, true);
      assert.deepEqual(diff.identities, {
        from: pinPrimaryBase,
        to: pinPrimarySplit,
      });
      // Moved file shows up as removed + added; unchanged duplicates and empty
      // file are absent from every change list.
      assert.deepEqual(diff.added, ["docs/after.txt", "extra.txt"]);
      assert.deepEqual(diff.removed, ["docs/before.txt", "obsolete.txt"]);
      assert.deepEqual(diff.byteChanged, []);
      assert.deepEqual(diff.executableOnly, []);
      assert.deepEqual(diff.executableChanged, []);
      assert.deepEqual(diff.emptyDirectories, {
        added: ["empty/added"],
        removed: [],
      });

      // Cross-check: files in base that are neither removed nor byte-changed
      // match commonPaths in the storage summary exactly.
      const basePaths = Object.keys(baseFiles).sort();
      const unchangedPaths = basePaths.filter(
        (path) =>
          !diff.removed.includes(path) &&
          !diff.byteChanged.includes(path) &&
          !diff.executableChanged.includes(path),
      );
      assert.deepEqual(unchangedPaths, primarySharedGroup.commonPaths);
    },
  );

  await t.test(
    "unreadable file evidence marks the revision unreadable without treating it as empty or deleted",
    async () => {
      const results = await inventoryOfflineFolderPins({
        cacheRoot,
        pins: [pinPrimaryBase, pinPrimarySplit],
      });
      assert.deepEqual(
        results.map((entry) => entry.status),
        ["available", "available"],
      );

      const reader = createDiskReader({ failPath: "extra.txt" });
      const summary = await summarizeOfflineFolderStorage({
        requests: toStorageRequests([pinPrimaryBase, pinPrimarySplit], results),
        readFile: reader.readFile,
      });
      assertNoPhysicalSavingsClaims(summary);

      assert.deepEqual(summary.totals, {
        groupCount: 1,
        requestedPinCount: 2,
        uniqueRevisionCount: 2,
        availableRevisionCount: 1,
        emptyRevisionCount: 0,
        missingRevisionCount: 0,
        unreadableRevisionCount: 1,
        incompleteGroupCount: 1,
      });

      const group = summary.groups[0];
      assert.equal(group.incompleteComparison, true);
      assert.deepEqual(group.missingCommits, []);
      assert.deepEqual(group.unreadableCommits, [primarySplit.commit]);
      assert.equal(group.totalLogicalBytesAcrossAvailable, expectedBaseBytes);

      const unreadable = group.revisions.find(
        (rev) => rev.commit === primarySplit.commit,
      );
      assert.equal(unreadable.status, "unreadable");
      assert.equal(unreadable.fileCount, null);
      assert.equal(unreadable.logicalBytes, null);
      assert.equal(unreadable.empty, null);
      assert.match(String(unreadable.error), /Synthetic read failure/);
    },
  );
});
