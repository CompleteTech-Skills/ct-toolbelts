import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";
import { compareCachedSkillFolderRevisions } from "../packages/core/src/folder-offline-revision-diff.ts";

const repository = "example-org/offline-agreement";
const folder = "skills/agreement-fixture";

const gitObjectId = (type, body) =>
  createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");

const compareNames = (left, right) =>
  left < right ? -1 : left > right ? 1 : 0;

function buildSnapshot(files, message) {
  const root = new Map();
  const folderSegments = folder.split("/");
  let folderNode = root;
  for (const segment of folderSegments) {
    const next = new Map();
    folderNode.set(segment, next);
    folderNode = next;
  }
  for (const [path, entry] of Object.entries(files)) {
    const parts = path.split("/");
    let parent = folderNode;
    for (const segment of parts.slice(0, -1)) {
      if (!parent.has(segment)) parent.set(segment, new Map());
      parent = parent.get(segment);
    }
    parent.set(parts.at(-1), {
      executable: entry.executable,
      bytes: Buffer.from(entry.bytes),
    });
  }

  const trees = {};
  const buildTree = (directory) => {
    const treeEntries = [...directory]
      .sort(([left], [right]) => compareNames(left, right))
      .map(([name, value]) => {
        if (value instanceof Map) return ["40000", name, buildTree(value)];
        const mode = value.executable ? "100755" : "100644";
        return [mode, name, gitObjectId("blob", value.bytes)];
      });
    const body = Buffer.concat(
      treeEntries.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = gitObjectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const rootTree = buildTree(root);
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor Fixture <fixture@example.invalid> 1700000000 +0000\ncommitter Fixture <fixture@example.invalid> 1700000000 +0000\n\n${message}\n`,
  );
  const commit = gitObjectId("commit", commitBody);
  const entries = Object.entries(files)
    .sort(([left], [right]) => compareNames(left, right))
    .map(([path, entry]) => ({
      path,
      kind: "file",
      executable: entry.executable,
      bytes: Buffer.from(entry.bytes),
    }));

  return {
    repository,
    folder,
    commit,
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries,
  };
}

function makeFixturePair() {
  const movedBytes = Buffer.from([0x10, 0x00, 0xff, 0x7a, 0x20]);
  const firstFiles = {
    "SKILL.md": { bytes: Buffer.from("skill v1\n"), executable: false },
    "data/payload.bin": {
      bytes: Buffer.from([0x00, 0xff, 0x01, 0x80, 0x7f, 0x2a]),
      executable: false,
    },
    "empty.bin": { bytes: Buffer.alloc(0), executable: false },
    "empty-removed.bin": { bytes: Buffer.alloc(0), executable: false },
    "nested/old/dir/moved.bin": {
      bytes: Buffer.from(movedBytes),
      executable: false,
    },
    "scripts/combined.sh": {
      bytes: Buffer.from("#!/bin/sh\necho old\n"),
      executable: false,
    },
    "scripts/mode-only.sh": {
      bytes: Buffer.from("#!/bin/sh\necho same\n"),
      executable: false,
    },
  };
  const secondFiles = {
    "SKILL.md": { bytes: Buffer.from("skill v1\n"), executable: false },
    "data/payload.bin": {
      bytes: Buffer.from([0x00, 0xfe, 0x01, 0x80, 0x7f, 0x2a]),
      executable: false,
    },
    "empty.bin": { bytes: Buffer.alloc(0), executable: false },
    "empty-added.bin": { bytes: Buffer.alloc(0), executable: false },
    "nested/new/path/moved.bin": {
      bytes: Buffer.from(movedBytes),
      executable: false,
    },
    "scripts/combined.sh": {
      bytes: Buffer.from("#!/bin/sh\necho new\n"),
      executable: true,
    },
    "scripts/mode-only.sh": {
      bytes: Buffer.from("#!/bin/sh\necho same\n"),
      executable: true,
    },
  };
  const firstSnapshot = buildSnapshot(firstFiles, "first synthetic revision");
  const secondSnapshot = buildSnapshot(
    secondFiles,
    "second synthetic revision",
  );
  assert.notEqual(firstSnapshot.commit, secondSnapshot.commit);
  const firstIdentity = { repository, folder, commit: firstSnapshot.commit };
  const secondIdentity = { repository, folder, commit: secondSnapshot.commit };
  const unionPaths = [
    ...new Set([...Object.keys(firstFiles), ...Object.keys(secondFiles)]),
  ].sort(compareNames);
  const snapshots = new Map([
    [firstSnapshot.commit, firstSnapshot],
    [secondSnapshot.commit, secondSnapshot],
  ]);

  return {
    firstFiles,
    secondFiles,
    firstIdentity,
    secondIdentity,
    unionPaths,
    snapshots,
  };
}

function assertAgreement(copySet, diff, fixture) {
  const { firstFiles, secondFiles, firstIdentity, secondIdentity, unionPaths } =
    fixture;
  assert.equal(diff.complete, true);
  assert.deepEqual(diff.identities, {
    from: firstIdentity,
    to: secondIdentity,
  });
  assert.deepEqual(diff.added, [
    "empty-added.bin",
    "nested/new/path/moved.bin",
  ]);
  assert.deepEqual(diff.removed, [
    "empty-removed.bin",
    "nested/old/dir/moved.bin",
  ]);
  assert.deepEqual(diff.byteChanged, [
    "data/payload.bin",
    "scripts/combined.sh",
  ]);
  assert.deepEqual(diff.executableOnly, ["scripts/mode-only.sh"]);
  assert.deepEqual(diff.executableChanged, ["scripts/combined.sh"]);

  const byCommitAndPath = new Map();
  for (const result of copySet.results) {
    byCommitAndPath.set(`${result.identity.commit}:${result.path}`, result);
  }

  for (const path of unionPaths) {
    const before = firstFiles[path];
    const after = secondFiles[path];
    const firstResult = byCommitAndPath.get(`${firstIdentity.commit}:${path}`);
    const secondResult = byCommitAndPath.get(
      `${secondIdentity.commit}:${path}`,
    );
    assert.ok(firstResult, `missing copy-set result for first:${path}`);
    assert.ok(secondResult, `missing copy-set result for second:${path}`);

    if (!before && after) {
      assert.equal(firstResult.status, "missing-file");
      assert.equal(secondResult.status, "read");
      assert.deepEqual(Buffer.from(secondResult.bytes), after.bytes);
      assert.equal(diff.added.includes(path), true);
      assert.equal(diff.removed.includes(path), false);
      assert.equal(diff.byteChanged.includes(path), false);
      assert.equal(diff.executableOnly.includes(path), false);
      assert.equal(diff.executableChanged.includes(path), false);
    } else if (before && !after) {
      assert.equal(firstResult.status, "read");
      assert.deepEqual(Buffer.from(firstResult.bytes), before.bytes);
      assert.equal(secondResult.status, "missing-file");
      assert.equal(diff.added.includes(path), false);
      assert.equal(diff.removed.includes(path), true);
      assert.equal(diff.byteChanged.includes(path), false);
      assert.equal(diff.executableOnly.includes(path), false);
      assert.equal(diff.executableChanged.includes(path), false);
    } else {
      assert.ok(before && after);
      assert.equal(firstResult.status, "read");
      assert.equal(secondResult.status, "read");
      assert.deepEqual(Buffer.from(firstResult.bytes), before.bytes);
      assert.deepEqual(Buffer.from(secondResult.bytes), after.bytes);
      const bytesDiffer = !Buffer.from(firstResult.bytes).equals(
        Buffer.from(secondResult.bytes),
      );
      const modeDiffers = before.executable !== after.executable;
      assert.equal(diff.added.includes(path), false);
      assert.equal(diff.removed.includes(path), false);
      assert.equal(diff.byteChanged.includes(path), bytesDiffer);
      assert.equal(
        diff.executableOnly.includes(path),
        modeDiffers && !bytesDiffer,
      );
      assert.equal(
        diff.executableChanged.includes(path),
        modeDiffers && bytesDiffer,
      );
    }
  }

  const oldMoved = byCommitAndPath.get(
    `${firstIdentity.commit}:nested/old/dir/moved.bin`,
  );
  const newMoved = byCommitAndPath.get(
    `${secondIdentity.commit}:nested/new/path/moved.bin`,
  );
  assert.equal(oldMoved.status, "read");
  assert.equal(newMoved.status, "read");
  assert.deepEqual(Buffer.from(oldMoved.bytes), Buffer.from(newMoved.bytes));
}

test("reconciles offline copy-set reads with revision diff and keeps warm reads independent", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "offline-copy-diff-"));
  const root = await realpath(temporary);
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot);

  const fixture = makeFixturePair();
  const coldMisses = [];
  const coldCopy = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: async (identity) => {
      coldMisses.push(identity.commit);
      const snapshot = fixture.snapshots.get(identity.commit);
      if (!snapshot) throw new Error(`unexpected commit ${identity.commit}`);
      return snapshot;
    },
    requests: [
      { ...fixture.firstIdentity, files: fixture.unionPaths },
      { ...fixture.secondIdentity, files: fixture.unionPaths },
    ],
  });
  assert.deepEqual(coldMisses, [
    fixture.firstIdentity.commit,
    fixture.secondIdentity.commit,
  ]);

  const diff = await compareCachedSkillFolderRevisions({
    from: fixture.firstIdentity,
    to: fixture.secondIdentity,
    cacheRoot,
  });
  assertAgreement(coldCopy, diff, fixture);

  let warmCalls = 0;
  const warmReadSnapshot = async () => {
    warmCalls += 1;
    throw new Error("warm read must not refetch");
  };
  const originalPayload = Buffer.from(
    fixture.firstFiles["data/payload.bin"].bytes,
  );
  const repeated = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: warmReadSnapshot,
    requests: [
      {
        ...fixture.firstIdentity,
        files: ["data/payload.bin", "data/payload.bin"],
      },
    ],
  });
  assert.equal(warmCalls, 0);
  const [firstBuffer, secondBuffer] = repeated.results;
  assert.equal(firstBuffer.status, "read");
  assert.equal(secondBuffer.status, "read");
  assert.notStrictEqual(firstBuffer.bytes, secondBuffer.bytes);
  firstBuffer.bytes[0] = 0x55;
  assert.deepEqual(Buffer.from(secondBuffer.bytes), originalPayload);
  assert.deepEqual(
    fixture.firstFiles["data/payload.bin"].bytes,
    originalPayload,
  );

  const afterEdit = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: warmReadSnapshot,
    requests: [{ ...fixture.firstIdentity, files: fixture.unionPaths }],
  });
  assert.equal(warmCalls, 0);
  const rereadPayload = afterEdit.results.find(
    (entry) => entry.path === "data/payload.bin",
  );
  assert.equal(rereadPayload.status, "read");
  assert.deepEqual(Buffer.from(rereadPayload.bytes), originalPayload);
});

test("reports a missing pin before population, then agrees offline after retry", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "offline-copy-diff-missing-"));
  const root = await realpath(temporary);
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot);

  const fixture = makeFixturePair();
  const initialMisses = [];
  const partialCopy = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: async (identity) => {
      initialMisses.push(identity.commit);
      if (identity.commit === fixture.firstIdentity.commit) {
        return fixture.snapshots.get(identity.commit);
      }
      throw new Error("pin not yet available");
    },
    requests: [
      { ...fixture.firstIdentity, files: fixture.unionPaths },
      { ...fixture.secondIdentity, files: fixture.unionPaths },
    ],
  });
  assert.deepEqual(initialMisses, [
    fixture.firstIdentity.commit,
    fixture.secondIdentity.commit,
  ]);

  const firstResults = partialCopy.results.filter(
    (entry) => entry.requestIndex === 0,
  );
  const secondResults = partialCopy.results.filter(
    (entry) => entry.requestIndex === 1,
  );
  assert.equal(firstResults.length, fixture.unionPaths.length);
  assert.equal(secondResults.length, fixture.unionPaths.length);
  for (const entry of firstResults) {
    const expected = fixture.firstFiles[entry.path];
    if (expected) {
      assert.equal(entry.status, "read");
      assert.deepEqual(Buffer.from(entry.bytes), expected.bytes);
    } else {
      assert.equal(entry.status, "missing-file");
    }
  }
  for (const entry of secondResults) {
    assert.equal(entry.status, "missing-pin");
  }

  const incomplete = await compareCachedSkillFolderRevisions({
    from: fixture.firstIdentity,
    to: fixture.secondIdentity,
    cacheRoot,
  });
  assert.equal(incomplete.complete, false);
  assert.deepEqual(incomplete.identities, {
    from: fixture.firstIdentity,
    to: fixture.secondIdentity,
  });
  assert.deepEqual(incomplete.missing, [fixture.secondIdentity]);

  const populateMisses = [];
  await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: async (identity) => {
      populateMisses.push(identity.commit);
      const snapshot = fixture.snapshots.get(identity.commit);
      if (!snapshot) throw new Error(`unexpected commit ${identity.commit}`);
      return snapshot;
    },
    requests: [
      { ...fixture.firstIdentity, files: fixture.unionPaths },
      { ...fixture.secondIdentity, files: fixture.unionPaths },
    ],
  });
  assert.deepEqual(populateMisses, [fixture.secondIdentity.commit]);

  const retriedDiff = await compareCachedSkillFolderRevisions({
    from: fixture.firstIdentity,
    to: fixture.secondIdentity,
    cacheRoot,
  });
  let warmCalls = 0;
  const retriedCopy = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: async () => {
      warmCalls += 1;
      throw new Error("warm retry must not refetch");
    },
    requests: [
      { ...fixture.firstIdentity, files: fixture.unionPaths },
      { ...fixture.secondIdentity, files: fixture.unionPaths },
    ],
  });
  assert.equal(warmCalls, 0);
  assertAgreement(retriedCopy, retriedDiff, fixture);
});
