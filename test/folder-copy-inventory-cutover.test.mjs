import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";
import { inventoryOfflineFolderPins } from "../packages/core/src/folder-pin-offline-inventory.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/inventory-cutover";
const alpha = "skills/alpha";
const beta = "skills/beta";

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function makeRevision(filesByFolder, message) {
  const trees = {};
  const saveTree = (entries) => {
    const body = Buffer.concat(
      [...entries]
        .sort((left, right) => {
          const a = Buffer.from(left[0] === "40000" ? `${left[1]}/` : left[1]);
          const b = Buffer.from(
            right[0] === "40000" ? `${right[1]}/` : right[1],
          );
          return Buffer.compare(a, b);
        })
        .flatMap(([mode, name, id]) => [
          Buffer.from(`${mode} ${name}\0`),
          Buffer.from(id, "hex"),
        ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };
  const folderTrees = Object.entries(filesByFolder).map(([folder, files]) => [
    folder,
    saveTree(
      Object.entries(files).map(([name, bytes]) => [
        "100644",
        name,
        objectId("blob", bytes),
      ]),
    ),
  ]);
  const skills = saveTree(
    folderTrees.map(([folder, id]) => ["40000", folder.split("/").at(-1), id]),
  );
  const root = saveTree([["40000", "skills", skills]]);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBytes = Buffer.from(
    `tree ${root}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );
  const commit = objectId("commit", commitBytes);
  const snapshots = new Map(
    Object.entries(filesByFolder).map(([folder, files]) => [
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
          bytes,
        })),
      },
    ]),
  );
  return { commit, snapshots, filesByFolder };
}

async function cacheRoot(t) {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "folder-copy-inventory-cutover-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  return join(temporary, "cache");
}

test("copy fills a missing exact pin between offline inventory snapshots", async (t) => {
  const root = await cacheRoot(t);
  const first = makeRevision(
    {
      [alpha]: {
        "SKILL.md": Buffer.from("alpha revision one\n"),
        "guide.txt": Buffer.from([0, 1, 127, 255]),
      },
      [beta]: { "SKILL.md": Buffer.from("neighbor at first commit\n") },
    },
    "first revision",
  );
  const second = makeRevision(
    {
      [alpha]: {
        "SKILL.md": Buffer.from("alpha revision two\n"),
        "guide.txt": Buffer.from([255, 127, 1, 0]),
      },
    },
    "second revision",
  );
  assert.notEqual(first.commit, second.commit);

  const oldAlpha = { repository, folder: alpha, commit: first.commit };
  const neighbor = { repository, folder: beta, commit: first.commit };
  const newAlpha = { repository, folder: alpha, commit: second.commit };
  const pins = [oldAlpha, neighbor, newAlpha];
  const fillFirst = async (fixture, folder) =>
    cacheSkillFolder({
      ...fixture.snapshots.get(folder),
      cacheRoot: root,
      readSnapshot: async () => fixture.snapshots.get(folder),
    });
  await fillFirst(first, alpha);
  await fillFirst(first, beta);

  const before = await inventoryOfflineFolderPins({ cacheRoot: root, pins });
  assert.deepEqual(
    before.map(({ status }) => status),
    ["available", "available", "missing"],
  );
  assert.deepEqual(before[0].folder.identity, oldAlpha);
  assert.deepEqual(before[1].folder.identity, neighbor);

  const readerCalls = [];
  const copied = await copyOfflineSkillFolderFiles({
    cacheRoot: root,
    readSnapshotOnMiss: async (identity) => {
      readerCalls.push({ ...identity });
      assert.deepEqual(identity, newAlpha);
      return second.snapshots.get(alpha);
    },
    requests: [
      { ...oldAlpha, files: ["SKILL.md", "absent.txt"] },
      { ...neighbor, files: ["SKILL.md"] },
      { ...newAlpha, files: ["SKILL.md", "guide.txt", "absent.txt"] },
    ],
  });
  assert.deepEqual(readerCalls, [newAlpha]);
  assert.deepEqual(
    copied.results.map(({ requestIndex, fileIndex, path, status }) => ({
      requestIndex,
      fileIndex,
      path,
      status,
    })),
    [
      { requestIndex: 0, fileIndex: 0, path: "SKILL.md", status: "read" },
      {
        requestIndex: 0,
        fileIndex: 1,
        path: "absent.txt",
        status: "missing-file",
      },
      { requestIndex: 1, fileIndex: 0, path: "SKILL.md", status: "read" },
      { requestIndex: 2, fileIndex: 0, path: "SKILL.md", status: "read" },
      { requestIndex: 2, fileIndex: 1, path: "guide.txt", status: "read" },
      {
        requestIndex: 2,
        fileIndex: 2,
        path: "absent.txt",
        status: "missing-file",
      },
    ],
  );
  assert.deepEqual(
    Buffer.from(copied.results[0].bytes),
    first.filesByFolder[alpha]["SKILL.md"],
  );
  assert.deepEqual(
    Buffer.from(copied.results[2].bytes),
    first.filesByFolder[beta]["SKILL.md"],
  );
  assert.deepEqual(
    Buffer.from(copied.results[3].bytes),
    second.filesByFolder[alpha]["SKILL.md"],
  );
  assert.deepEqual(
    Buffer.from(copied.results[4].bytes),
    second.filesByFolder[alpha]["guide.txt"],
  );

  const after = await inventoryOfflineFolderPins({ cacheRoot: root, pins });
  assert.deepEqual(
    after.map(({ status }) => status),
    ["available", "available", "available"],
  );
  assert.deepEqual(after[0].folder.identity, oldAlpha);
  assert.deepEqual(after[1].folder.identity, neighbor);
  assert.deepEqual(after[2].folder.identity, newAlpha);
  for (const [index, fixture, folder] of [
    [0, first, alpha],
    [1, first, beta],
    [2, second, alpha],
  ]) {
    for (const [path, bytes] of Object.entries(fixture.filesByFolder[folder])) {
      assert.deepEqual(
        await readFile(join(after[index].folder.path, path)),
        bytes,
      );
    }
  }

  let offlineReaderCalls = 0;
  const replayed = await copyOfflineSkillFolderFiles({
    cacheRoot: root,
    readSnapshotOnMiss: async () => {
      offlineReaderCalls += 1;
      throw new Error("reader must stay offline for cached pins");
    },
    requests: [
      { ...newAlpha, files: ["SKILL.md", "absent.txt"] },
      { ...neighbor, files: ["SKILL.md"] },
    ],
  });
  assert.equal(offlineReaderCalls, 0);
  assert.deepEqual(
    replayed.results.map(({ requestIndex, fileIndex, status }) => ({
      requestIndex,
      fileIndex,
      status,
    })),
    [
      { requestIndex: 0, fileIndex: 0, status: "read" },
      { requestIndex: 0, fileIndex: 1, status: "missing-file" },
      { requestIndex: 1, fileIndex: 0, status: "read" },
    ],
  );
  assert.deepEqual(
    Buffer.from(replayed.results[0].bytes),
    second.filesByFolder[alpha]["SKILL.md"],
  );
  assert.deepEqual(
    Buffer.from(replayed.results[2].bytes),
    first.filesByFolder[beta]["SKILL.md"],
  );

  const reopened = await inventoryOfflineFolderPins({ cacheRoot: root, pins });
  assert.deepEqual(
    reopened.map(({ status }) => status),
    ["available", "available", "available"],
  );
});
