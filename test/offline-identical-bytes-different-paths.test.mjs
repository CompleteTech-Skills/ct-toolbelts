import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inventoryOfflineFolderPins } from "../packages/core/src/folder-pin-offline-inventory.ts";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";
import { summarizeOfflineFolderStorage } from "../packages/core/src/offline-folder-storage-sharing.ts";
import { checkOfflineRequiredFileCoverage } from "../packages/core/src/offline-required-file-coverage.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/identical-path-fixture";
const folder = "skills/alpha";
const otherFolder = "skills/beta";
const missingCommit = "f".repeat(40);

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");
}

function snapshot(snapshotFolder, files, message) {
  const tree = new Map();
  for (const [path, value] of Object.entries(files)) {
    let parent = tree;
    const parts = path.split("/");
    for (const part of parts.slice(0, -1)) {
      if (!parent.has(part)) parent.set(part, new Map());
      parent = parent.get(part);
    }
    parent.set(parts.at(-1), Buffer.from(value));
  }

  const trees = {};
  const buildTree = (directory) => {
    const entries = [...directory]
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, buildTree(value)]
          : ["100644", name, objectId("blob", value)],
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

  const rootTree = buildTree(tree);
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor Fixture <fixture@example.invalid> 1700000000 +0000\ncommitter Fixture <fixture@example.invalid> 1700000000 +0000\n\n${message}\n`,
  );
  const prefix = `${snapshotFolder}/`;
  return {
    repository,
    folder: snapshotFolder,
    commit: objectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: Object.entries(files).map(([path, bytes]) => ({
      path: path.slice(prefix.length),
      kind: "file",
      executable: false,
      bytes: Buffer.from(bytes),
    })),
  };
}

test("offline sharing never follows identical bytes to another relative path", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "offline-path-sharing-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot);

  const first = snapshot(
    folder,
    {
      [`${folder}/SKILL.md`]: "alpha v1",
      [`${folder}/moved-from.md`]: "identical payload",
      [`${folder}/stable.md`]: "stable bytes",
      [`${folder}/empties-in-next-revision.bin`]: "will become empty",
    },
    "alpha first",
  );
  const second = snapshot(
    folder,
    {
      [`${folder}/SKILL.md`]: "alpha v2",
      [`${folder}/moved-to.md`]: "identical payload",
      [`${folder}/stable.md`]: "stable bytes",
      [`${folder}/empties-in-next-revision.bin`]: Buffer.alloc(0),
    },
    "alpha second",
  );
  const sibling = snapshot(
    otherFolder,
    {
      [`${otherFolder}/SKILL.md`]: "beta",
      [`${otherFolder}/moved-from.md`]: "identical payload",
    },
    "beta first",
  );
  const snapshots = [first, second, sibling];

  for (const saved of snapshots) {
    await cacheSkillFolder({
      repository,
      folder: saved.folder,
      commit: saved.commit,
      cacheRoot,
      readSnapshot: async () => saved,
    });
  }

  const pins = [
    { repository, folder, commit: first.commit },
    { repository, folder, commit: missingCommit },
    { repository, folder, commit: second.commit },
    { repository, folder: otherFolder, commit: sibling.commit },
  ];
  for (const pin of pins) {
    const reopen = cacheSkillFolder({
      ...pin,
      cacheRoot,
      readSnapshot: async () => {
        throw new Error("fixture reader unavailable");
      },
    });
    if (pin.commit === missingCommit) await assert.rejects(reopen);
    else await assert.doesNotReject(reopen);
  }

  const inventory = await inventoryOfflineFolderPins({ cacheRoot, pins });
  const summary = await summarizeOfflineFolderStorage({
    requests: pins.map((identity, index) => ({
      identity,
      result: inventory[index],
    })),
    readFile: (folderPath, relativePath) =>
      readFile(join(folderPath, relativePath)),
  });
  assert.deepEqual(
    summary.groups.map(
      ({ folder: groupFolder, commonPaths, missingCommits }) => ({
        folder: groupFolder,
        commonPaths,
        missingCommits,
      }),
    ),
    [
      { folder, commonPaths: ["stable.md"], missingCommits: [missingCommit] },
      {
        folder: otherFolder,
        commonPaths: ["SKILL.md", "moved-from.md"],
        missingCommits: [],
      },
    ],
  );

  const requests = [
    {
      repository,
      folder,
      commit: first.commit,
      supportingFiles: ["moved-from.md"],
    },
    {
      repository,
      folder,
      commit: first.commit,
      supportingFiles: [
        "moved-to.md",
        "stable.md",
        "empties-in-next-revision.bin",
      ],
    },
    {
      repository,
      folder,
      commit: missingCommit,
      supportingFiles: ["moved-from.md", "stable.md"],
    },
    {
      repository,
      folder,
      commit: second.commit,
      supportingFiles: ["moved-to.md", "moved-from.md", "stable.md"],
    },
    {
      repository,
      folder: otherFolder,
      commit: sibling.commit,
      supportingFiles: ["moved-from.md"],
    },
  ];
  const coverage = await checkOfflineRequiredFileCoverage({
    cacheRoot,
    requests,
  });
  assert.deepEqual(
    coverage.map(({ requestIndex, status, supportingFiles }) => ({
      requestIndex,
      status,
      files: supportingFiles.map(({ fileIndex, path, status: fileStatus }) => ({
        fileIndex,
        path,
        status: fileStatus,
      })),
    })),
    [
      {
        requestIndex: 0,
        status: "complete",
        files: [{ fileIndex: 0, path: "moved-from.md", status: "present" }],
      },
      {
        requestIndex: 1,
        status: "missing-companions",
        files: [
          { fileIndex: 0, path: "moved-to.md", status: "missing" },
          { fileIndex: 1, path: "stable.md", status: "present" },
          {
            fileIndex: 2,
            path: "empties-in-next-revision.bin",
            status: "present",
          },
        ],
      },
      {
        requestIndex: 2,
        status: "missing-pin",
        files: [
          { fileIndex: 0, path: "moved-from.md", status: "unavailable" },
          { fileIndex: 1, path: "stable.md", status: "unavailable" },
        ],
      },
      {
        requestIndex: 3,
        status: "missing-companions",
        files: [
          { fileIndex: 0, path: "moved-to.md", status: "present" },
          { fileIndex: 1, path: "moved-from.md", status: "missing" },
          { fileIndex: 2, path: "stable.md", status: "present" },
        ],
      },
      {
        requestIndex: 4,
        status: "complete",
        files: [{ fileIndex: 0, path: "moved-from.md", status: "present" }],
      },
    ],
  );

  const copied = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: async () => {
      throw new Error("fixture reader unavailable");
    },
    requests: [
      {
        repository,
        folder,
        commit: first.commit,
        files: ["moved-from.md", "stable.md", "empties-in-next-revision.bin"],
      },
      {
        repository,
        folder,
        commit: second.commit,
        files: ["moved-to.md", "stable.md", "empties-in-next-revision.bin"],
      },
    ],
  });
  assert.deepEqual(
    copied.results.map(({ requestIndex, fileIndex, path, status, bytes }) => ({
      requestIndex,
      fileIndex,
      path,
      status,
      bytes: bytes && Buffer.from(bytes).toString("utf8"),
    })),
    [
      {
        requestIndex: 0,
        fileIndex: 0,
        path: "moved-from.md",
        status: "read",
        bytes: "identical payload",
      },
      {
        requestIndex: 0,
        fileIndex: 1,
        path: "stable.md",
        status: "read",
        bytes: "stable bytes",
      },
      {
        requestIndex: 0,
        fileIndex: 2,
        path: "empties-in-next-revision.bin",
        status: "read",
        bytes: "will become empty",
      },
      {
        requestIndex: 1,
        fileIndex: 0,
        path: "moved-to.md",
        status: "read",
        bytes: "identical payload",
      },
      {
        requestIndex: 1,
        fileIndex: 1,
        path: "stable.md",
        status: "read",
        bytes: "stable bytes",
      },
      {
        requestIndex: 1,
        fileIndex: 2,
        path: "empties-in-next-revision.bin",
        status: "read",
        bytes: "",
      },
    ],
  );
});
