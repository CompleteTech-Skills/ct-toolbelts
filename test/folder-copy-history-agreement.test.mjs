import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";
import { compareCachedSkillFolderRevisionSequence } from "../packages/core/src/folder-offline-intermediate-changes.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/folder-copy-history";
const folder = "skills/history-fixture";
const paths = ["SKILL.md", "reference.md", "empty.bin", "mode-only.sh"];

const gitObjectId = (type, body) =>
  createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");

const compareNames = (left, right) =>
  left < right ? -1 : left > right ? 1 : 0;

function buildSnapshot(files, message) {
  const root = new Map();
  const folderNode = new Map();
  root.set("skills", new Map([["history-fixture", folderNode]]));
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
    const entries = [...directory]
      .sort(([left], [right]) => compareNames(left, right))
      .map(([name, value]) => {
        if (value instanceof Map) return ["40000", name, buildTree(value)];
        const mode = value.executable ? "100755" : "100644";
        return [mode, name, gitObjectId("blob", value.bytes)];
      });
    const body = Buffer.concat(
      entries.flatMap(([mode, name, id]) => [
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
  return {
    repository,
    folder,
    commit,
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: Object.entries(files)
      .sort(([left], [right]) => compareNames(left, right))
      .map(([path, entry]) => ({
        path,
        kind: "file",
        executable: entry.executable,
        bytes: Buffer.from(entry.bytes),
      })),
  };
}

function makeSnapshots() {
  const modeBytes = Buffer.from("#!/bin/sh\nexit 0\n");
  const states = [
    {
      "SKILL.md": {
        bytes: Buffer.from("history fixture\n"),
        executable: false,
      },
      "reference.md": {
        bytes: Buffer.from("original reference\n"),
        executable: false,
      },
      "empty.bin": { bytes: Buffer.alloc(0), executable: false },
      "mode-only.sh": { bytes: modeBytes, executable: false },
    },
    {
      "SKILL.md": {
        bytes: Buffer.from("history fixture\n"),
        executable: false,
      },
      "empty.bin": { bytes: Buffer.alloc(0), executable: false },
      "mode-only.sh": { bytes: modeBytes, executable: true },
    },
    {
      "SKILL.md": {
        bytes: Buffer.from("history fixture\n"),
        executable: false,
      },
      "reference.md": {
        bytes: Buffer.from("revised reference\n"),
        executable: false,
      },
      "empty.bin": { bytes: Buffer.alloc(0), executable: false },
      "mode-only.sh": { bytes: modeBytes, executable: false },
    },
    {
      "SKILL.md": {
        bytes: Buffer.from("history fixture\n"),
        executable: false,
      },
      "reference.md": {
        bytes: Buffer.from("original reference\n"),
        executable: false,
      },
      "empty.bin": { bytes: Buffer.alloc(0), executable: false },
      "mode-only.sh": { bytes: modeBytes, executable: false },
    },
  ];
  const snapshots = states.map((state, index) =>
    buildSnapshot(state, `synthetic history ${index}`),
  );
  const identities = snapshots.map(({ commit }) => ({
    repository,
    folder,
    commit,
  }));
  return { states, snapshots, identities };
}

test("offline copied bytes agree with cached revision history across disappearance and return", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "folder-copy-history-agreement-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = join(temporary, "cache");
  await mkdir(cacheRoot);

  const { states, snapshots, identities } = makeSnapshots();
  const snapshotsByCommit = new Map(
    snapshots.map((snapshot) => [snapshot.commit, snapshot]),
  );
  const seedRequests = [];
  for (const identity of identities) {
    await cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot: async (requested) => {
        seedRequests.push(requested.commit);
        const snapshot = snapshotsByCommit.get(requested.commit);
        assert.ok(snapshot, `unexpected seed request for ${requested.commit}`);
        return snapshot;
      },
    });
  }
  assert.deepEqual(
    seedRequests,
    identities.map(({ commit }) => commit),
  );

  const absentPin = {
    repository,
    folder,
    commit: "a".repeat(40),
  };
  const unexpectedRequests = [];
  const copied = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: async (identity) => {
      unexpectedRequests.push(identity);
      throw new Error(`offline cache miss: ${identity.commit}`);
    },
    requests: [
      ...identities.map((identity) => ({ ...identity, files: paths })),
      { ...absentPin, files: paths },
    ],
  });
  assert.deepEqual(unexpectedRequests, [absentPin]);

  for (const [requestIndex, identity] of identities.entries()) {
    for (const [fileIndex, path] of paths.entries()) {
      const result = copied.results[requestIndex * paths.length + fileIndex];
      const entry = states[requestIndex][path];
      assert.equal(result.requestIndex, requestIndex);
      assert.equal(result.fileIndex, fileIndex);
      assert.deepEqual(result.identity, identity);
      assert.equal(result.path, path);
      if (!entry) {
        assert.equal(result.status, "missing-file");
      } else {
        assert.equal(result.status, "read");
        assert.deepEqual(Buffer.from(result.bytes), entry.bytes);
      }
    }
  }
  for (const [fileIndex, path] of paths.entries()) {
    const result = copied.results[identities.length * paths.length + fileIndex];
    assert.equal(result.requestIndex, identities.length);
    assert.equal(result.fileIndex, fileIndex);
    assert.deepEqual(result.identity, absentPin);
    assert.equal(result.path, path);
    assert.equal(result.status, "missing-pin");
  }

  assert.equal(copied.results[2].status, "read");
  assert.deepEqual(Buffer.from(copied.results[2].bytes), Buffer.alloc(0));
  const sequence = await compareCachedSkillFolderRevisionSequence({
    identities,
    cacheRoot,
  });
  assert.equal(sequence.complete, true);
  assert.deepEqual(sequence.gaps, []);
  assert.deepEqual(
    sequence.steps.map(({ diff }) => diff?.removed),
    [["reference.md"], [], []],
  );
  assert.deepEqual(
    sequence.steps.map(({ diff }) => diff?.added),
    [[], ["reference.md"], []],
  );
  assert.deepEqual(
    sequence.steps.map(({ diff }) => diff?.byteChanged),
    [[], [], ["reference.md"]],
  );
  assert.deepEqual(
    sequence.steps.map(({ diff }) => diff?.executableOnly),
    [["mode-only.sh"], ["mode-only.sh"], []],
  );
  assert.deepEqual(sequence.netChanges?.added, []);
  assert.deepEqual(sequence.netChanges?.removed, []);
  assert.deepEqual(sequence.netChanges?.byteChanged, []);
  assert.deepEqual(sequence.netChanges?.executableOnly, []);

  const resultFor = (requestIndex, path) =>
    copied.results.find(
      (result) => result.requestIndex === requestIndex && result.path === path,
    );
  for (const [step, diff] of sequence.steps.entries()) {
    const beforeIndex = step;
    const afterIndex = step + 1;
    const before = states[beforeIndex];
    const after = states[afterIndex];
    for (const path of paths) {
      const beforeResult = resultFor(beforeIndex, path);
      const afterResult = resultFor(afterIndex, path);
      const beforeEntry = before[path];
      const afterEntry = after[path];
      assert.equal(beforeResult.status, beforeEntry ? "read" : "missing-file");
      assert.equal(afterResult.status, afterEntry ? "read" : "missing-file");
      if (beforeEntry)
        assert.deepEqual(Buffer.from(beforeResult.bytes), beforeEntry.bytes);
      if (afterEntry)
        assert.deepEqual(Buffer.from(afterResult.bytes), afterEntry.bytes);
      if (beforeEntry && afterEntry) {
        assert.equal(
          diff.diff.byteChanged.includes(path),
          !beforeEntry.bytes.equals(afterEntry.bytes),
        );
        assert.equal(
          diff.diff.executableOnly.includes(path),
          beforeEntry.executable !== afterEntry.executable &&
            beforeEntry.bytes.equals(afterEntry.bytes),
        );
      } else {
        assert.equal(
          diff.diff.added.includes(path),
          !beforeEntry && Boolean(afterEntry),
        );
        assert.equal(
          diff.diff.removed.includes(path),
          Boolean(beforeEntry) && !afterEntry,
        );
      }
    }
  }
});
