import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareCachedSkillFolderRevisions } from "../packages/core/src/folder-offline-revision-diff.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/synthetic-recovery";
const targetFolder = "skills/target";
const adjacentFolder = "skills/adjacent";

function hashObject(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function encodeTree(entries) {
  const sorted = [...entries].sort((left, right) => {
    const leftKey = left[0] === "40000" ? `${left[1]}/` : left[1];
    const rightKey = right[0] === "40000" ? `${right[1]}/` : right[1];
    return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
  });
  return Buffer.concat(
    sorted.flatMap(([mode, name, id]) => [
      Buffer.from(`${mode} ${name}\0`),
      Buffer.from(id, "hex"),
    ]),
  );
}

function buildFolderTree(specs) {
  const root = { files: new Map(), dirs: new Map() };
  for (const spec of specs) {
    const parts = spec.path.split("/");
    let node = root;
    for (const part of parts.slice(0, -1)) {
      if (!node.dirs.has(part)) {
        node.dirs.set(part, { files: new Map(), dirs: new Map() });
      }
      node = node.dirs.get(part);
    }
    const name = parts[parts.length - 1];
    const bytes = Buffer.from(spec.bytes);
    node.files.set(name, {
      bytes,
      executable: Boolean(spec.executable),
    });
  }

  const trees = {};
  const saveTree = (node) => {
    const entries = [];
    for (const [name, file] of node.files.entries()) {
      entries.push([
        file.executable ? "100755" : "100644",
        name,
        hashObject("blob", file.bytes),
      ]);
    }
    for (const [name, child] of node.dirs.entries()) {
      entries.push(["40000", name, saveTree(child)]);
    }
    const body = encodeTree(entries);
    const id = hashObject("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const treeId = saveTree(root);
  const entries = specs.map((spec) => ({
    path: spec.path,
    kind: "file",
    executable: Boolean(spec.executable),
    bytes: Buffer.from(spec.bytes),
  }));
  return { treeId, trees, entries };
}

function buildCommit({
  parent,
  targetSpecs,
  adjacentSpecs,
  timestamp,
  message,
}) {
  const target = buildFolderTree(targetSpecs);
  const adjacent = buildFolderTree(adjacentSpecs);

  const ancestorTrees = {};
  const saveAncestor = (entries) => {
    const body = encodeTree(entries);
    const id = hashObject("tree", body);
    ancestorTrees[id] = body.toString("base64");
    return id;
  };

  const skillsTreeId = saveAncestor([
    ["40000", "adjacent", adjacent.treeId],
    ["40000", "target", target.treeId],
  ]);
  const rootTreeId = saveAncestor([["40000", "skills", skillsTreeId]]);

  const headerLines = [`tree ${rootTreeId}`];
  if (parent) headerLines.push(`parent ${parent}`);
  headerLines.push(
    `author Fixture <fixture@example.invalid> ${timestamp} +0000`,
    `committer Fixture <fixture@example.invalid> ${timestamp} +0000`,
    "",
    `${message}\n`,
  );
  const commitBody = Buffer.from(headerLines.join("\n"));
  const commitId = hashObject("commit", commitBody);
  const commitBase64 = commitBody.toString("base64");

  const snapshotFor = (folder) => {
    if (folder === targetFolder) {
      return {
        repository,
        folder,
        commit: commitId,
        complete: true,
        git: {
          commit: commitBase64,
          trees: { ...ancestorTrees, ...target.trees },
        },
        entries: target.entries,
      };
    }
    if (folder === adjacentFolder) {
      return {
        repository,
        folder,
        commit: commitId,
        complete: true,
        git: {
          commit: commitBase64,
          trees: { ...ancestorTrees, ...adjacent.trees },
        },
        entries: adjacent.entries,
      };
    }
    throw new Error(`Unexpected folder: ${folder}`);
  };

  return {
    commit: commitId,
    targetTreeId: target.treeId,
    adjacentTreeId: adjacent.treeId,
    snapshotFor,
  };
}

function pinKey(identity) {
  return `${identity.repository}:${identity.folder}:${identity.commit}`;
}

function createFixtureStore(commits) {
  const byCommit = new Map(commits.map((entry) => [entry.commit, entry]));
  const counts = new Map();
  let totalReads = 0;

  const readSnapshot = async (identity) => {
    const key = pinKey(identity);
    counts.set(key, (counts.get(key) ?? 0) + 1);
    totalReads += 1;
    const commit = byCommit.get(identity.commit);
    if (!commit) {
      throw new Error(`Unknown synthetic commit: ${identity.commit}`);
    }
    return commit.snapshotFor(identity.folder);
  };

  return {
    readSnapshot,
    countFor: (identity) => counts.get(pinKey(identity)) ?? 0,
    get totalReads() {
      return totalReads;
    },
  };
}

const offlineReader = async () => {
  throw new Error("offline sentinel");
};

test("recovers partial cache pair with exact missing identities, forward and reverse diffs, and reuse counts", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "folder-offline-diff-recovery-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = join(temporary, "cache");

  const commitA = buildCommit({
    targetSpecs: [
      { path: "SKILL.md", bytes: "target v1\n", executable: false },
      { path: "same-mode.md", bytes: "same\n", executable: false },
      { path: "mode-only", bytes: "script\n", executable: false },
      { path: "both", bytes: "old\n", executable: false },
      { path: "binary.bin", bytes: [0x00, 0x01, 0xfe], executable: false },
      { path: "nested/keep.txt", bytes: "keep\n", executable: false },
      { path: "removed.txt", bytes: "gone in v2\n", executable: false },
    ],
    adjacentSpecs: [
      { path: "SKILL.md", bytes: "adjacent v1\n", executable: false },
      { path: "same-mode.md", bytes: "adjacent same\n", executable: false },
      { path: "mode-only", bytes: "adjacent script\n", executable: true },
      { path: "both", bytes: "adjacent old\n", executable: false },
      { path: "binary.bin", bytes: [0x00, 0xaa, 0xfe], executable: false },
      { path: "adjacent-only.txt", bytes: "sibling\n", executable: false },
    ],
    timestamp: 1700000100,
    message: "first revision",
  });

  const commitB = buildCommit({
    parent: commitA.commit,
    targetSpecs: [
      { path: "SKILL.md", bytes: "target v1\n", executable: false },
      { path: "same-mode.md", bytes: "changed\n", executable: false },
      { path: "mode-only", bytes: "script\n", executable: true },
      { path: "both", bytes: "new\n", executable: true },
      { path: "binary.bin", bytes: [0x00, 0x02, 0xfe], executable: false },
      { path: "nested/keep.txt", bytes: "keep\n", executable: false },
      { path: "added.txt", bytes: "arrived in v2\n", executable: false },
    ],
    adjacentSpecs: [
      { path: "SKILL.md", bytes: "adjacent v2\n", executable: false },
      { path: "same-mode.md", bytes: "adjacent same\n", executable: false },
      { path: "mode-only", bytes: "adjacent script\n", executable: false },
      { path: "both", bytes: "adjacent new\n", executable: false },
      { path: "binary.bin", bytes: [0x00, 0xbb, 0xfe], executable: false },
      { path: "adjacent-only.txt", bytes: "sibling v2\n", executable: false },
    ],
    timestamp: 1700000200,
    message: "second revision",
  });

  const commitC = buildCommit({
    parent: commitB.commit,
    targetSpecs: [
      { path: "SKILL.md", bytes: "target decoy\n", executable: false },
      { path: "same-mode.md", bytes: "changed\n", executable: false },
      { path: "mode-only", bytes: "script\n", executable: false },
      { path: "both", bytes: "decoy\n", executable: false },
      { path: "binary.bin", bytes: [0x00, 0x03, 0xfe], executable: false },
      { path: "decoy.txt", bytes: "wrong commit\n", executable: false },
    ],
    adjacentSpecs: [
      { path: "SKILL.md", bytes: "adjacent v3\n", executable: false },
    ],
    timestamp: 1700000300,
    message: "third decoy revision",
  });

  const pinA = { repository, folder: targetFolder, commit: commitA.commit };
  const pinB = { repository, folder: targetFolder, commit: commitB.commit };
  const decoyC = { repository, folder: targetFolder, commit: commitC.commit };
  const adjacentA = {
    repository,
    folder: adjacentFolder,
    commit: commitA.commit,
  };
  const adjacentB = {
    repository,
    folder: adjacentFolder,
    commit: commitB.commit,
  };

  const store = createFixtureStore([commitA, commitB, commitC]);

  // Seed one target pin, both adjacent folder pins, and the third decoy commit.
  for (const identity of [pinA, adjacentA, adjacentB, decoyC]) {
    const cached = await cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot: store.readSnapshot,
    });
    assert.deepEqual(cached.identity, identity);
  }
  assert.equal(store.totalReads, 4);
  assert.equal(store.countFor(pinB), 0);

  // Missing pin must be reported precisely in both directions without substituting warm pins.
  const missingForward = await compareCachedSkillFolderRevisions({
    from: pinA,
    to: pinB,
    cacheRoot,
  });
  assert.deepEqual(missingForward, {
    complete: false,
    identities: { from: pinA, to: pinB },
    missing: [pinB],
  });

  const missingReverse = await compareCachedSkillFolderRevisions({
    from: pinB,
    to: pinA,
    cacheRoot,
  });
  assert.deepEqual(missingReverse, {
    complete: false,
    identities: { from: pinB, to: pinA },
    missing: [pinB],
  });
  assert.equal(store.totalReads, 4);
  assert.equal(store.countFor(pinB), 0);

  // Fill only the absent pin.
  const seededB = await cacheSkillFolder({
    ...pinB,
    cacheRoot,
    readSnapshot: store.readSnapshot,
  });
  assert.deepEqual(seededB.identity, pinB);
  assert.equal(store.totalReads, 5);
  for (const identity of [pinA, pinB, adjacentA, adjacentB, decoyC]) {
    assert.equal(store.countFor(identity), 1);
  }

  // Reopen every warm pin strictly offline.
  for (const identity of [pinA, pinB, adjacentA, adjacentB, decoyC]) {
    const reopened = await cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot: offlineReader,
    });
    assert.deepEqual(reopened.identity, identity);
  }

  const forward = await compareCachedSkillFolderRevisions({
    from: pinA,
    to: pinB,
    cacheRoot,
  });
  assert.deepEqual(forward, {
    complete: true,
    identities: { from: pinA, to: pinB },
    added: ["added.txt"],
    removed: ["removed.txt"],
    byteChanged: ["binary.bin", "both", "same-mode.md"],
    executableOnly: ["mode-only"],
    executableChanged: ["both"],
  });

  const reverse = await compareCachedSkillFolderRevisions({
    from: pinB,
    to: pinA,
    cacheRoot,
  });
  assert.deepEqual(reverse, {
    complete: true,
    identities: { from: pinB, to: pinA },
    added: ["removed.txt"],
    removed: ["added.txt"],
    byteChanged: ["binary.bin", "both", "same-mode.md"],
    executableOnly: ["mode-only"],
    executableChanged: ["both"],
  });

  // Verify counting reader is never called again for already-cached pins.
  for (const identity of [pinA, pinB, adjacentA, adjacentB, decoyC]) {
    const reused = await cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot: store.readSnapshot,
    });
    assert.deepEqual(reused.identity, identity);
    assert.equal(store.countFor(identity), 1);
  }
  assert.equal(store.totalReads, 5);
});

test("recovers identical folder contents at different commits without substituting warm pins", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "folder-offline-diff-recovery-same-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = join(temporary, "cache");

  const identicalSpecs = [
    { path: "SKILL.md", bytes: "identical skill\n", executable: false },
    { path: "run.sh", bytes: "#!/bin/sh\necho ok\n", executable: true },
    { path: "data.bin", bytes: [0x01, 0x00, 0x7f], executable: false },
  ];

  const commitOne = buildCommit({
    targetSpecs: identicalSpecs,
    adjacentSpecs: [
      { path: "SKILL.md", bytes: "adjacent one\n", executable: false },
      { path: "run.sh", bytes: "#!/bin/sh\necho adj\n", executable: false },
    ],
    timestamp: 1700001100,
    message: "first identical pin",
  });

  const commitTwo = buildCommit({
    parent: commitOne.commit,
    targetSpecs: identicalSpecs,
    adjacentSpecs: [
      { path: "SKILL.md", bytes: "adjacent two\n", executable: false },
      { path: "run.sh", bytes: "#!/bin/sh\necho adj\n", executable: true },
    ],
    timestamp: 1700001200,
    message: "second commit with identical target folder",
  });

  const commitDecoy = buildCommit({
    parent: commitTwo.commit,
    targetSpecs: [
      { path: "SKILL.md", bytes: "decoy skill\n", executable: false },
      { path: "run.sh", bytes: "#!/bin/sh\necho ok\n", executable: false },
      { path: "data.bin", bytes: [0x01, 0x00, 0x7e], executable: false },
    ],
    adjacentSpecs: [
      { path: "SKILL.md", bytes: "adjacent decoy\n", executable: false },
    ],
    timestamp: 1700001300,
    message: "third decoy commit",
  });

  assert.notEqual(commitOne.commit, commitTwo.commit);
  assert.equal(commitOne.targetTreeId, commitTwo.targetTreeId);

  const pinOne = { repository, folder: targetFolder, commit: commitOne.commit };
  const pinTwo = { repository, folder: targetFolder, commit: commitTwo.commit };
  const decoyPin = {
    repository,
    folder: targetFolder,
    commit: commitDecoy.commit,
  };
  const adjacentOne = {
    repository,
    folder: adjacentFolder,
    commit: commitOne.commit,
  };
  const adjacentTwo = {
    repository,
    folder: adjacentFolder,
    commit: commitTwo.commit,
  };

  const store = createFixtureStore([commitOne, commitTwo, commitDecoy]);

  // Seed the second pin, both adjacent pins, and the decoy commit, leaving pinOne absent.
  for (const identity of [pinTwo, adjacentOne, adjacentTwo, decoyPin]) {
    const cached = await cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot: store.readSnapshot,
    });
    assert.deepEqual(cached.identity, identity);
  }
  assert.equal(store.totalReads, 4);
  assert.equal(store.countFor(pinOne), 0);

  const missingForward = await compareCachedSkillFolderRevisions({
    from: pinOne,
    to: pinTwo,
    cacheRoot,
  });
  assert.deepEqual(missingForward, {
    complete: false,
    identities: { from: pinOne, to: pinTwo },
    missing: [pinOne],
  });

  const missingReverse = await compareCachedSkillFolderRevisions({
    from: pinTwo,
    to: pinOne,
    cacheRoot,
  });
  assert.deepEqual(missingReverse, {
    complete: false,
    identities: { from: pinTwo, to: pinOne },
    missing: [pinOne],
  });
  assert.equal(store.totalReads, 4);
  assert.equal(store.countFor(pinOne), 0);

  // Fill only the absent pinOne.
  const seededOne = await cacheSkillFolder({
    ...pinOne,
    cacheRoot,
    readSnapshot: store.readSnapshot,
  });
  assert.deepEqual(seededOne.identity, pinOne);
  assert.equal(store.totalReads, 5);
  assert.equal(store.countFor(pinOne), 1);

  // Reopen offline and compare in both directions.
  const reopenedOne = await cacheSkillFolder({
    ...pinOne,
    cacheRoot,
    readSnapshot: offlineReader,
  });
  const reopenedTwo = await cacheSkillFolder({
    ...pinTwo,
    cacheRoot,
    readSnapshot: offlineReader,
  });
  assert.deepEqual(
    await readFile(join(reopenedOne.path, "SKILL.md")),
    await readFile(join(reopenedTwo.path, "SKILL.md")),
  );
  assert.deepEqual(
    await readFile(join(reopenedOne.path, "data.bin")),
    await readFile(join(reopenedTwo.path, "data.bin")),
  );

  for (const [from, to] of [
    [pinOne, pinTwo],
    [pinTwo, pinOne],
  ]) {
    const diff = await compareCachedSkillFolderRevisions({
      from,
      to,
      cacheRoot,
    });
    assert.deepEqual(diff, {
      complete: true,
      identities: { from, to },
      added: [],
      removed: [],
      byteChanged: [],
      executableOnly: [],
      executableChanged: [],
    });
  }

  for (const identity of [pinOne, pinTwo, adjacentOne, adjacentTwo, decoyPin]) {
    const reused = await cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot: store.readSnapshot,
    });
    assert.deepEqual(reused.identity, identity);
    assert.equal(store.countFor(identity), 1);
  }
  assert.equal(store.totalReads, 5);
});
