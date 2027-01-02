import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inventoryOfflineFolderPins } from "../packages/core/src/folder-pin-offline-inventory.ts";
import { streamOfflineSkillFolderFiles } from "../packages/core/src/offline-folder-copy-stream.ts";
import { summarizeOfflineFolderStorage } from "../packages/core/src/offline-folder-storage-sharing.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/offline-pin-copy-byte-rotation";
const folder = "skills/rotation";
const filePaths = [
  "SKILL.md",
  "companion-a.bin",
  "companion-b.bin",
  "companion-c.bin",
  "empty.bin",
];

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function gitObjectId(type, body) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");
}

function buildSnapshot(files, { parent, timestamp, message }) {
  const trees = {};
  const writeTree = (items) => {
    const body = Buffer.concat(
      [...items]
        .sort((left, right) => compareText(left.name, right.name))
        .flatMap((item) => [
          Buffer.from(`${item.mode} ${item.name}\0`, "utf8"),
          Buffer.from(item.id, "hex"),
        ]),
    );
    const id = gitObjectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const entries = Object.entries(files)
    .sort(([left], [right]) => compareText(left, right))
    .map(([path, bytes]) => ({
      path,
      kind: "file",
      executable: false,
      bytes: Buffer.from(bytes),
    }));

  let treeId = writeTree(
    entries.map((entry) => ({
      mode: "100644",
      name: entry.path,
      id: gitObjectId("blob", entry.bytes),
    })),
  );
  for (const segment of folder.split("/").reverse()) {
    treeId = writeTree([{ mode: "40000", name: segment, id: treeId }]);
  }

  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const commitBody = Buffer.from(
    `tree ${treeId}\n${parent ? `parent ${parent}\n` : ""}author ${author}\ncommitter ${author}\n\n${message}\n`,
    "utf8",
  );
  const commit = gitObjectId("commit", commitBody);

  return {
    repository,
    folder,
    commit,
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries,
  };
}

function identityOf(snapshot) {
  return {
    repository: snapshot.repository,
    folder: snapshot.folder,
    commit: snapshot.commit,
  };
}

function sortedSizes(files) {
  return Object.values(files)
    .map((bytes) => bytes.byteLength)
    .sort((left, right) => left - right);
}

function logicalBytesOf(files) {
  return Object.values(files).reduce((sum, bytes) => sum + bytes.byteLength, 0);
}

function createFixtures() {
  const skill = Buffer.from("Synthetic byte-rotation skill fixture.\n");
  const empty = Buffer.alloc(0);
  const pieceA = Buffer.from("aaaa");
  const pieceB = Buffer.from("bbbbb");
  const pieceC = Buffer.from("cccccc");

  const fixtures = [
    {
      "SKILL.md": skill,
      "companion-a.bin": pieceA,
      "companion-b.bin": pieceB,
      "companion-c.bin": pieceC,
      "empty.bin": empty,
    },
    {
      "SKILL.md": skill,
      "companion-a.bin": pieceB,
      "companion-b.bin": pieceC,
      "companion-c.bin": pieceA,
      "empty.bin": empty,
    },
    {
      "SKILL.md": skill,
      "companion-a.bin": pieceC,
      "companion-b.bin": pieceA,
      "companion-c.bin": pieceB,
      "empty.bin": empty,
    },
  ];

  const first = buildSnapshot(fixtures[0], {
    timestamp: 1700020000,
    message: "rotation revision 0",
  });
  const middle = buildSnapshot(fixtures[1], {
    parent: first.commit,
    timestamp: 1700021000,
    message: "rotation revision 1",
  });
  const last = buildSnapshot(fixtures[2], {
    parent: middle.commit,
    timestamp: 1700022000,
    message: "rotation revision 2",
  });

  return {
    skill,
    fixtures,
    snapshots: [first, middle, last],
    identities: [first, middle, last].map(identityOf),
  };
}

test("streams rotated companion bytes offline in reverse order and keeps a missing middle pin missing", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "offline-pin-copy-byte-rotation-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const { skill, fixtures, snapshots, identities } = createFixtures();
  const [firstId, middleId, lastId] = identities;
  const expectedSizes = sortedSizes(fixtures[0]);
  const revisionLogicalBytes = logicalBytesOf(fixtures[0]);

  assert.equal(new Set(identities.map((id) => id.commit)).size, 3);
  assert.deepEqual(expectedSizes, [0, 4, 5, 6, skill.byteLength]);
  assert.deepEqual(sortedSizes(fixtures[1]), expectedSizes);
  assert.deepEqual(sortedSizes(fixtures[2]), expectedSizes);
  assert.equal(logicalBytesOf(fixtures[1]), revisionLogicalBytes);
  assert.equal(logicalBytesOf(fixtures[2]), revisionLogicalBytes);

  // Reverse order with a repeated request for the middle revision.
  const requestOrder = [2, 1, 1, 0];
  const requestedIdentities = requestOrder.map((index) => identities[index]);
  const streamRequests = requestedIdentities.map((identity) => ({
    ...identity,
    files: [...filePaths],
  }));

  await t.test(
    "all three commits populated and streamed offline in reverse order",
    async () => {
      const cacheRoot = join(root, "full-cache");
      await mkdir(cacheRoot);

      const seededCommits = [];
      for (const [index, snapshot] of snapshots.entries()) {
        await cacheSkillFolder({
          ...identities[index],
          cacheRoot,
          readSnapshot: async (requested) => {
            seededCommits.push(requested.commit);
            assert.equal(requested.commit, snapshot.commit);
            return snapshot;
          },
        });
      }
      assert.deepEqual(
        seededCommits,
        identities.map((id) => id.commit),
      );

      const unexpectedMisses = [];
      const streamed = [];
      for await (const result of streamOfflineSkillFolderFiles(
        {
          cacheRoot,
          requests: streamRequests,
          readSnapshotOnMiss: async (identity) => {
            unexpectedMisses.push(identity.commit);
            throw new Error(`Unexpected offline miss for ${identity.commit}`);
          },
        },
        2,
      )) {
        streamed.push(result);
      }

      assert.deepEqual(unexpectedMisses, []);
      assert.equal(streamed.length, requestOrder.length * filePaths.length);

      for (const [requestIndex, revisionIndex] of requestOrder.entries()) {
        const expectedFiles = fixtures[revisionIndex];
        for (const [fileIndex, path] of filePaths.entries()) {
          const entry = streamed[requestIndex * filePaths.length + fileIndex];
          assert.equal(entry.requestIndex, requestIndex);
          assert.equal(entry.fileIndex, fileIndex);
          assert.deepEqual(entry.identity, identities[revisionIndex]);
          assert.equal(entry.path, path);
          assert.equal(entry.status, "read");
          assert.deepEqual(Buffer.from(entry.bytes), expectedFiles[path]);
        }
      }

      // Verify rotated companion bytes differ between commits at the same path.
      const byteAt = (requestIndex, path) => {
        const fileIndex = filePaths.indexOf(path);
        return Buffer.from(
          streamed[requestIndex * filePaths.length + fileIndex].bytes,
        );
      };
      for (const companion of [
        "companion-a.bin",
        "companion-b.bin",
        "companion-c.bin",
      ]) {
        assert.notDeepEqual(byteAt(0, companion), byteAt(1, companion));
        assert.notDeepEqual(byteAt(1, companion), byteAt(3, companion));
        assert.notDeepEqual(byteAt(0, companion), byteAt(3, companion));
      }
      // Repeated middle revision matches itself exactly.
      for (const path of filePaths) {
        assert.deepEqual(byteAt(1, path), byteAt(2, path));
      }

      const openedCommits = [];
      const inventory = await inventoryOfflineFolderPins({
        cacheRoot,
        pins: requestedIdentities,
        onCacheOpen: (identity) => openedCommits.push(identity.commit),
      });
      assert.deepEqual(
        inventory.map((result) => result.status),
        ["available", "available", "available", "available"],
      );
      assert.deepEqual(openedCommits, [
        lastId.commit,
        middleId.commit,
        firstId.commit,
      ]);

      const storage = await summarizeOfflineFolderStorage({
        requests: requestedIdentities.map((identity, index) => ({
          identity,
          result: inventory[index],
        })),
        readFile: async (folderPath, relativePath) =>
          new Uint8Array(
            await readFile(join(folderPath, ...relativePath.split("/"))),
          ),
      });

      assert.deepEqual(storage, {
        groups: [
          {
            repository,
            folder,
            requestedRevisionCount: 3,
            availableRevisionCount: 3,
            emptyRevisionCount: 0,
            missingCommits: [],
            unreadableCommits: [],
            incompleteComparison: false,
            totalLogicalBytesAcrossAvailable: revisionLogicalBytes * 3,
            commonPaths: ["SKILL.md", "empty.bin"],
            commonFileCount: 2,
            commonBytes: skill.byteLength,
            revisions: [
              {
                commit: lastId.commit,
                requestCount: 1,
                status: "available",
                fileCount: filePaths.length,
                logicalBytes: revisionLogicalBytes,
                empty: false,
              },
              {
                commit: middleId.commit,
                requestCount: 2,
                status: "available",
                fileCount: filePaths.length,
                logicalBytes: revisionLogicalBytes,
                empty: false,
              },
              {
                commit: firstId.commit,
                requestCount: 1,
                status: "available",
                fileCount: filePaths.length,
                logicalBytes: revisionLogicalBytes,
                empty: false,
              },
            ],
          },
        ],
        totals: {
          groupCount: 1,
          requestedPinCount: 4,
          uniqueRevisionCount: 3,
          availableRevisionCount: 3,
          emptyRevisionCount: 0,
          missingRevisionCount: 0,
          unreadableRevisionCount: 0,
          incompleteGroupCount: 0,
        },
      });
    },
  );

  await t.test(
    "missing middle pin stays missing even when neighbors contain every byte",
    async () => {
      const cacheRoot = join(root, "partial-cache");
      await mkdir(cacheRoot);

      // Confirm neighbors collectively hold every unique byte sequence in the middle pin.
      const neighborBytes = new Set(
        [...Object.values(fixtures[0]), ...Object.values(fixtures[2])].map(
          (bytes) => bytes.toString("hex"),
        ),
      );
      for (const bytes of Object.values(fixtures[1])) {
        assert.ok(
          neighborBytes.has(bytes.toString("hex")),
          "neighbor commits must collectively contain every middle-pin byte",
        );
      }

      // Populate only the first and last commits; omit the middle commit.
      for (const index of [0, 2]) {
        await cacheSkillFolder({
          ...identities[index],
          cacheRoot,
          readSnapshot: async (requested) => {
            assert.equal(requested.commit, snapshots[index].commit);
            return snapshots[index];
          },
        });
      }

      const missCommits = [];
      const streamed = [];
      for await (const result of streamOfflineSkillFolderFiles(
        {
          cacheRoot,
          requests: streamRequests,
          readSnapshotOnMiss: async (identity) => {
            missCommits.push(identity.commit);
            throw new Error(`Offline cache miss for ${identity.commit}`);
          },
        },
        2,
      )) {
        streamed.push(result);
      }

      assert.deepEqual(missCommits, [middleId.commit, middleId.commit]);
      assert.equal(streamed.length, requestOrder.length * filePaths.length);

      for (const [requestIndex, revisionIndex] of requestOrder.entries()) {
        for (const [fileIndex, path] of filePaths.entries()) {
          const entry = streamed[requestIndex * filePaths.length + fileIndex];
          assert.equal(entry.requestIndex, requestIndex);
          assert.equal(entry.fileIndex, fileIndex);
          assert.deepEqual(entry.identity, identities[revisionIndex]);
          assert.equal(entry.path, path);
          if (revisionIndex === 1) {
            assert.equal(entry.status, "missing-pin");
            assert.equal("bytes" in entry, false);
          } else {
            assert.equal(entry.status, "read");
            assert.deepEqual(
              Buffer.from(entry.bytes),
              fixtures[revisionIndex][path],
            );
          }
        }
      }

      const inventory = await inventoryOfflineFolderPins({
        cacheRoot,
        pins: requestedIdentities,
      });
      assert.deepEqual(
        inventory.map((result) => result.status),
        ["available", "missing", "missing", "available"],
      );

      const storage = await summarizeOfflineFolderStorage({
        requests: requestedIdentities.map((identity, index) => ({
          identity,
          result: inventory[index],
        })),
        readFile: async (folderPath, relativePath) =>
          new Uint8Array(
            await readFile(join(folderPath, ...relativePath.split("/"))),
          ),
      });

      assert.deepEqual(storage, {
        groups: [
          {
            repository,
            folder,
            requestedRevisionCount: 3,
            availableRevisionCount: 2,
            emptyRevisionCount: 0,
            missingCommits: [middleId.commit],
            unreadableCommits: [],
            incompleteComparison: true,
            totalLogicalBytesAcrossAvailable: revisionLogicalBytes * 2,
            commonPaths: ["SKILL.md", "empty.bin"],
            commonFileCount: 2,
            commonBytes: skill.byteLength,
            revisions: [
              {
                commit: lastId.commit,
                requestCount: 1,
                status: "available",
                fileCount: filePaths.length,
                logicalBytes: revisionLogicalBytes,
                empty: false,
              },
              {
                commit: middleId.commit,
                requestCount: 2,
                status: "missing",
                fileCount: null,
                logicalBytes: null,
                empty: null,
              },
              {
                commit: firstId.commit,
                requestCount: 1,
                status: "available",
                fileCount: filePaths.length,
                logicalBytes: revisionLogicalBytes,
                empty: false,
              },
            ],
          },
        ],
        totals: {
          groupCount: 1,
          requestedPinCount: 4,
          uniqueRevisionCount: 3,
          availableRevisionCount: 2,
          emptyRevisionCount: 0,
          missingRevisionCount: 1,
          unreadableRevisionCount: 0,
          incompleteGroupCount: 1,
        },
      });
    },
  );
});
