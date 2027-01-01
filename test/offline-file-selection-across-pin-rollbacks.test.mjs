import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";
import { inventoryOfflineFolderPins } from "../packages/core/src/folder-pin-offline-inventory.ts";

const repository = "example-org/offline-selection-rollback";
const folder = "skills/demo";

function git(directory, ...args) {
  return execFileSync("git", ["-C", directory, ...args], {
    encoding: "utf8",
  }).trim();
}

function parseTree(raw) {
  const entries = [];
  for (let offset = 0; offset < raw.length;) {
    const end = raw.indexOf(0, offset);
    const header = raw.toString("utf8", offset, end);
    const split = header.indexOf(" ");
    entries.push({
      mode: header.slice(0, split),
      name: header.slice(split + 1),
      id: raw.subarray(end + 1, end + 21).toString("hex"),
    });
    offset = end + 21;
  }
  return entries;
}

function snapshotFromGit(directory, identity) {
  const commit = execFileSync("git", [
    "-C",
    directory,
    "cat-file",
    "commit",
    identity.commit,
  ]);
  const trees = {};
  const entries = [];
  const walk = (treeId, prefix = "") => {
    const raw = execFileSync("git", [
      "-C",
      directory,
      "cat-file",
      "tree",
      treeId,
    ]);
    trees[treeId] = raw.toString("base64");
    for (const item of parseTree(raw)) {
      const path = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.mode === "40000") {
        walk(item.id, path);
      } else {
        entries.push({
          path,
          kind: "file",
          executable: item.mode === "100755",
          bytes: execFileSync("git", [
            "-C",
            directory,
            "cat-file",
            "blob",
            item.id,
          ]),
        });
      }
    }
  };
  const root = /^tree ([0-9a-f]+)$/m.exec(commit.toString())?.[1];
  assert.ok(root);
  let folderTree = root;
  for (const segment of folder.split("/")) {
    const raw = execFileSync("git", [
      "-C",
      directory,
      "cat-file",
      "tree",
      folderTree,
    ]);
    trees[folderTree] = raw.toString("base64");
    folderTree = parseTree(raw).find((entry) => entry.name === segment)?.id;
    assert.ok(folderTree);
  }
  walk(folderTree);
  return {
    ...identity,
    complete: true,
    git: { commit: commit.toString("base64"), trees },
    entries,
  };
}

test("revisiting an earlier cached pin keeps file selections tied to that commit", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "offline-selection-rollback-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));

  const repositoryPath = join(temporary, "synthetic-repository");
  await mkdir(join(repositoryPath, folder), { recursive: true });
  git(repositoryPath, "init", "--quiet");
  git(repositoryPath, "config", "user.name", "Fixture");
  git(repositoryPath, "config", "user.email", "fixture@example.invalid");

  const fixtureBytes = new Map([
    [
      "first",
      new Map([
        ["SKILL.md", Buffer.from("first synthetic skill\n")],
        ["companion-old.txt", Buffer.from([0, 17, 128, 255])],
        ["empty.dat", Buffer.alloc(0)],
      ]),
    ],
    [
      "second",
      new Map([
        ["SKILL.md", Buffer.from("changed synthetic skill\n")],
        ["companion-new.txt", Buffer.from([255, 128, 17, 0])],
        ["empty.dat", Buffer.alloc(0)],
      ]),
    ],
  ]);
  const writeSnapshotFiles = async (files) => {
    const directory = join(repositoryPath, folder);
    for (const name of [
      "SKILL.md",
      "companion-old.txt",
      "companion-new.txt",
      "empty.dat",
    ]) {
      await rm(join(directory, name), { force: true });
    }
    for (const [name, bytes] of files)
      await writeFile(join(directory, name), bytes);
  };

  await writeSnapshotFiles(fixtureBytes.get("first"));
  git(repositoryPath, "add", folder);
  git(repositoryPath, "commit", "--quiet", "-m", "first snapshot");
  const firstCommit = git(repositoryPath, "rev-parse", "HEAD");
  await writeSnapshotFiles(fixtureBytes.get("second"));
  git(repositoryPath, "add", "-A", folder);
  git(
    repositoryPath,
    "commit",
    "--quiet",
    "-m",
    "renamed companion and changed skill",
  );
  const secondCommit = git(repositoryPath, "rev-parse", "HEAD");

  const firstPin = { repository, folder, commit: firstCommit };
  const secondPin = { repository, folder, commit: secondCommit };
  const uncachedPin = { repository, folder, commit: "a".repeat(40) };
  const snapshots = new Map(
    [firstPin, secondPin].map((identity) => [
      identity.commit,
      snapshotFromGit(repositoryPath, identity),
    ]),
  );
  const cacheRoot = join(temporary, "cache");
  const callbacks = [];
  const readSnapshotOnMiss = async (identity) => {
    callbacks.push({ ...identity });
    const snapshot = snapshots.get(identity.commit);
    if (!snapshot) throw new Error("synthetic pin is unavailable");
    return snapshot;
  };

  const selections = [
    { ...firstPin, files: ["SKILL.md", "companion-old.txt", "empty.dat"] },
    { ...secondPin, files: ["SKILL.md", "companion-new.txt", "empty.dat"] },
    { ...firstPin, files: ["empty.dat", "companion-old.txt", "SKILL.md"] },
    { ...uncachedPin, files: ["SKILL.md"] },
    { ...secondPin, files: ["companion-new.txt", "SKILL.md", "empty.dat"] },
  ];
  const copied = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss,
    requests: selections,
  });

  assert.deepEqual(callbacks, [firstPin, secondPin, uncachedPin]);
  assert.deepEqual(
    copied.results.map(({ requestIndex, fileIndex, path, status }) => [
      requestIndex,
      fileIndex,
      path,
      status,
    ]),
    selections.flatMap(({ files }, requestIndex) =>
      files.map((path, fileIndex) => [
        requestIndex,
        fileIndex,
        path,
        requestIndex === 3
          ? "missing-pin"
          : snapshots
                .get(selections[requestIndex].commit)
                .entries.some((entry) => entry.path === path)
            ? "read"
            : "missing-file",
      ]),
    ),
  );
  for (const result of copied.results) {
    const request = selections[result.requestIndex];
    assert.deepEqual(result.identity, {
      repository: request.repository,
      folder: request.folder,
      commit: request.commit,
    });
    assert.equal(result.path, request.files[result.fileIndex]);
    if (result.status !== "read") continue;
    const expectedFiles = fixtureBytes.get(
      request.commit === firstCommit ? "first" : "second",
    );
    assert.ok(expectedFiles.has(result.path));
    const expected = snapshots
      .get(request.commit)
      .entries.find((entry) => entry.path === result.path);
    assert.ok(
      expected,
      `fixture includes ${result.path} for ${result.identity.commit}`,
    );
    assert.deepEqual(Buffer.from(result.bytes), Buffer.from(expected.bytes));
    assert.deepEqual(Buffer.from(result.bytes), expectedFiles.get(result.path));
  }

  const inventory = await inventoryOfflineFolderPins({
    cacheRoot,
    pins: [firstPin, secondPin, uncachedPin],
  });
  assert.deepEqual(
    inventory.map(({ status }) => status),
    ["available", "available", "missing"],
  );
  assert.deepEqual(inventory[0].folder.identity, firstPin);
  assert.deepEqual(inventory[1].folder.identity, secondPin);
  for (const [index, key] of [
    [0, "first"],
    [1, "second"],
  ]) {
    assert.deepEqual(
      inventory[index].folder.files,
      [...fixtureBytes.get(key).keys()].sort(),
    );
  }

  const callsBeforeReplay = callbacks.length;
  const missingCases = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: async (identity) => {
      callbacks.push({ ...identity });
      throw new Error("cached pins must not be retrieved");
    },
    requests: [
      { ...firstPin, files: ["never-present.txt", "empty.dat"] },
      { ...uncachedPin, files: ["never-present.txt"] },
    ],
  });
  assert.deepEqual(
    missingCases.results.map(({ status }) => status),
    ["missing-file", "read", "missing-pin"],
  );
  assert.deepEqual(
    missingCases.results.map(({ identity }) => identity),
    [firstPin, firstPin, uncachedPin],
  );
  assert.equal(callbacks.length, callsBeforeReplay + 1);
  assert.deepEqual(callbacks.at(-1), uncachedPin);
  assert.equal(missingCases.results[1].bytes.length, 0);
});
