import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareCachedSkillFolderRevisionSequence } from "../packages/core/src/folder-offline-intermediate-changes.ts";
import { compareOfflineSkillFileHistory } from "../packages/core/src/folder-offline-file-history.ts";
import { compareCachedSkillFolderRevisions } from "../packages/core/src/folder-offline-revision-diff.ts";
import { runRenamedFileRetry } from "../packages/core/src/folder-retry-renamed-files.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/recovered-pin-renames";
const folder = "skills/alpha";

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");
}

function makeCommitSnapshot({ folderPath, message, files }) {
  const root = new Map();
  for (const [path, bytes] of Object.entries(files)) {
    const parts = `${folderPath}/${path}`.split("/");
    let node = root;
    for (const segment of parts.slice(0, -1)) {
      if (!node.has(segment)) node.set(segment, new Map());
      node = node.get(segment);
    }
    node.set(parts.at(-1), Buffer.from(bytes));
  }
  const trees = {};
  const buildTree = (directory) => {
    const entries = [...directory]
      .sort(([left], [right]) => {
        const leftIsDir = directory.get(left) instanceof Map;
        const rightIsDir = directory.get(right) instanceof Map;
        return Buffer.compare(
          Buffer.from(`${left}${leftIsDir ? "/" : ""}`),
          Buffer.from(`${right}${rightIsDir ? "/" : ""}`),
        );
      })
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
  const rootTree = buildTree(root);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );
  const commit = objectId("commit", commitBody);
  return {
    repository,
    folder: folderPath,
    commit,
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: Object.entries(files).map(([path, bytes]) => ({
      path,
      kind: "file",
      executable: false,
      bytes: Buffer.from(bytes),
    })),
  };
}

function summarizeResults(results) {
  return results.map(({ requestIndex, fileIndex, identity, path, status }) => ({
    requestIndex,
    fileIndex,
    folder: identity.folder,
    commit: identity.commit,
    path,
    status,
  }));
}

function summarizeDiff(diff) {
  return {
    added: diff.added,
    removed: diff.removed,
    byteChanged: diff.byteChanged,
    executableOnly: diff.executableOnly,
    executableChanged: diff.executableChanged,
  };
}

function diffFileMaps(from, to) {
  const added = [];
  const removed = [];
  const byteChanged = [];
  const keys = [...new Set([...from.keys(), ...to.keys()])].sort();
  for (const key of keys) {
    const before = from.get(key);
    const after = to.get(key);
    if (!before) added.push(key);
    else if (!after) removed.push(key);
    else if (!Buffer.from(before).equals(Buffer.from(after))) {
      byteChanged.push(key);
    }
  }
  return {
    added,
    removed,
    byteChanged,
    executableOnly: [],
    executableChanged: [],
  };
}

async function readActualFolderFiles(identity, cacheRoot) {
  const cached = await cacheSkillFolder({
    ...identity,
    cacheRoot,
    readSnapshot: async () => {
      throw new Error("reader must not be called while reading cached files");
    },
  });
  const files = new Map();
  for (const relPath of [...cached.files].sort()) {
    files.set(
      relPath,
      await readFile(join(cached.path, ...relPath.split("/"))),
    );
  }
  return files;
}

test("recovers the middle commit between two renames and preserves offline history", async (t) => {
  const rawRoot = await mkdtemp(join(tmpdir(), "recovered-pin-renames-"));
  const root = await realpath(rawRoot);
  t.after(() => rm(rawRoot, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot);

  const skillBytes = Buffer.from("# Alpha fixture\n");
  const originalCompanionBytes = Buffer.from("companion original bytes\n");
  const renamedCompanionBytes = Buffer.from("companion renamed bytes\n");

  const snap1 = makeCommitSnapshot({
    folderPath: folder,
    message: "commit 1: initial companion name",
    files: {
      "SKILL.md": skillBytes,
      "notes.md": originalCompanionBytes,
    },
  });
  const snap2 = makeCommitSnapshot({
    folderPath: folder,
    message: "commit 2: companion renamed to guide.md",
    files: {
      "SKILL.md": skillBytes,
      "guide.md": renamedCompanionBytes,
    },
  });
  const snap3 = makeCommitSnapshot({
    folderPath: folder,
    message: "commit 3: companion renamed back to notes.md with original bytes",
    files: {
      "SKILL.md": skillBytes,
      "notes.md": originalCompanionBytes,
    },
  });

  const identities = [snap1, snap2, snap3].map((snap) => ({
    repository,
    folder,
    commit: snap.commit,
  }));
  assert.equal(new Set(identities.map((id) => id.commit)).size, 3);
  assert.deepEqual(
    snap1.entries.map(({ path, bytes }) => [path, bytes]),
    snap3.entries.map(({ path, bytes }) => [path, bytes]),
  );

  const snapshotsByCommit = new Map(
    [snap1, snap2, snap3].map((snap) => [snap.commit, snap]),
  );

  const requestedFiles = ["SKILL.md", "notes.md", "guide.md"];
  let middleAvailable = false;
  const readCalls = [];
  const readSnapshot = async (identity) => {
    readCalls.push(identity.commit);
    if (identity.commit === snap2.commit && !middleAvailable) {
      throw new Error("middle snapshot temporarily unavailable");
    }
    const found = snapshotsByCommit.get(identity.commit);
    if (!found) throw new Error(`unexpected commit: ${identity.commit}`);
    return found;
  };

  const run = await runRenamedFileRetry({
    requests: identities.map((identity) => ({
      ...identity,
      files: requestedFiles,
    })),
    cacheRoot,
    readSnapshot,
  });

  assert.deepEqual(
    [...readCalls].sort(),
    [snap1.commit, snap2.commit, snap3.commit].sort(),
  );
  assert.deepEqual(summarizeResults(run.results), [
    {
      requestIndex: 0,
      fileIndex: 0,
      folder,
      commit: snap1.commit,
      path: "SKILL.md",
      status: "read",
    },
    {
      requestIndex: 0,
      fileIndex: 1,
      folder,
      commit: snap1.commit,
      path: "notes.md",
      status: "read",
    },
    {
      requestIndex: 0,
      fileIndex: 2,
      folder,
      commit: snap1.commit,
      path: "guide.md",
      status: "missing-file",
    },
    {
      requestIndex: 1,
      fileIndex: 0,
      folder,
      commit: snap2.commit,
      path: "SKILL.md",
      status: "missing-pin",
    },
    {
      requestIndex: 1,
      fileIndex: 1,
      folder,
      commit: snap2.commit,
      path: "notes.md",
      status: "missing-pin",
    },
    {
      requestIndex: 1,
      fileIndex: 2,
      folder,
      commit: snap2.commit,
      path: "guide.md",
      status: "missing-pin",
    },
    {
      requestIndex: 2,
      fileIndex: 0,
      folder,
      commit: snap3.commit,
      path: "SKILL.md",
      status: "read",
    },
    {
      requestIndex: 2,
      fileIndex: 1,
      folder,
      commit: snap3.commit,
      path: "notes.md",
      status: "read",
    },
    {
      requestIndex: 2,
      fileIndex: 2,
      folder,
      commit: snap3.commit,
      path: "guide.md",
      status: "missing-file",
    },
  ]);

  const snap1SkillBytes = run.results[0].bytes;
  const snap1NotesBytes = run.results[1].bytes;
  const snap3SkillBytes = run.results[6].bytes;
  const snap3NotesBytes = run.results[7].bytes;
  assert.deepEqual(Buffer.from(snap1NotesBytes), originalCompanionBytes);
  assert.deepEqual(Buffer.from(snap3NotesBytes), originalCompanionBytes);

  // Before repairing the middle pin, the cached sequence sees empty net changes
  // and gaps on both adjacent steps, with no intermediate-only paths visible.
  const sequenceBefore = await compareCachedSkillFolderRevisionSequence({
    identities,
    cacheRoot,
  });
  assert.equal(sequenceBefore.complete, false);
  assert.equal(sequenceBefore.endpointGap, null);
  assert.ok(sequenceBefore.netChanges);
  assert.deepEqual(summarizeDiff(sequenceBefore.netChanges), {
    added: [],
    removed: [],
    byteChanged: [],
    executableOnly: [],
    executableChanged: [],
  });
  assert.equal(sequenceBefore.steps.length, 2);
  assert.equal(sequenceBefore.steps[0].diff, null);
  assert.deepEqual(
    sequenceBefore.steps[0].missing.map((id) => id.commit),
    [snap2.commit],
  );
  assert.equal(sequenceBefore.steps[1].diff, null);
  assert.deepEqual(
    sequenceBefore.steps[1].missing.map((id) => id.commit),
    [snap2.commit],
  );
  assert.equal(sequenceBefore.gaps.length, 2);
  assert.deepEqual(sequenceBefore.intermediateOnly, []);

  // Offline file history before repair reports missing-pin at position 2, distinct
  // from missing-file at positions 1 and 3 where the folder is present.
  const historyBefore = await compareOfflineSkillFileHistory({
    identities,
    paths: requestedFiles,
    cacheRoot,
    readSnapshotOnMiss: async () => {
      throw new Error("cache miss during offline history check");
    },
  });
  assert.deepEqual(
    historyBefore.map((entry) => ({
      path: entry.path,
      statuses: entry.observations.map((obs) => obs.status),
      runs: entry.identicalByteRuns.map((r) => [
        r.firstPosition,
        r.lastPosition,
      ]),
      changes: entry.changes,
    })),
    [
      {
        path: "SKILL.md",
        statuses: ["read", "missing-pin", "read"],
        runs: [
          [1, 1],
          [3, 3],
        ],
        changes: [],
      },
      {
        path: "notes.md",
        statuses: ["read", "missing-pin", "read"],
        runs: [
          [1, 1],
          [3, 3],
        ],
        changes: [],
      },
      {
        path: "guide.md",
        statuses: ["missing-file", "missing-pin", "missing-file"],
        runs: [],
        changes: [],
      },
    ],
  );

  // Selectively retry only the middle request after it becomes available.
  middleAvailable = true;
  readCalls.length = 0;
  const afterRetry = await run.retryFailedPins([1]);

  assert.deepEqual(readCalls, [snap2.commit]);
  assert.deepEqual(summarizeResults(afterRetry), [
    {
      requestIndex: 0,
      fileIndex: 0,
      folder,
      commit: snap1.commit,
      path: "SKILL.md",
      status: "read",
    },
    {
      requestIndex: 0,
      fileIndex: 1,
      folder,
      commit: snap1.commit,
      path: "notes.md",
      status: "read",
    },
    {
      requestIndex: 0,
      fileIndex: 2,
      folder,
      commit: snap1.commit,
      path: "guide.md",
      status: "missing-file",
    },
    {
      requestIndex: 1,
      fileIndex: 0,
      folder,
      commit: snap2.commit,
      path: "SKILL.md",
      status: "read",
    },
    {
      requestIndex: 1,
      fileIndex: 1,
      folder,
      commit: snap2.commit,
      path: "notes.md",
      status: "missing-file",
    },
    {
      requestIndex: 1,
      fileIndex: 2,
      folder,
      commit: snap2.commit,
      path: "guide.md",
      status: "read",
    },
    {
      requestIndex: 2,
      fileIndex: 0,
      folder,
      commit: snap3.commit,
      path: "SKILL.md",
      status: "read",
    },
    {
      requestIndex: 2,
      fileIndex: 1,
      folder,
      commit: snap3.commit,
      path: "notes.md",
      status: "read",
    },
    {
      requestIndex: 2,
      fileIndex: 2,
      folder,
      commit: snap3.commit,
      path: "guide.md",
      status: "missing-file",
    },
  ]);

  // Previously cached byte buffers remain untouched after the selective retry.
  assert.strictEqual(afterRetry[0].bytes, snap1SkillBytes);
  assert.strictEqual(afterRetry[1].bytes, snap1NotesBytes);
  assert.strictEqual(afterRetry[6].bytes, snap3SkillBytes);
  assert.strictEqual(afterRetry[7].bytes, snap3NotesBytes);
  assert.deepEqual(Buffer.from(afterRetry[3].bytes), skillBytes);
  assert.deepEqual(Buffer.from(afterRetry[5].bytes), renamedCompanionBytes);

  // After repairing the middle pin, the cached sequence is complete and exposes
  // both renames as intermediate-only changes while net endpoint diff stays empty.
  const sequenceAfter = await compareCachedSkillFolderRevisionSequence({
    identities,
    cacheRoot,
  });
  assert.equal(sequenceAfter.complete, true);
  assert.equal(sequenceAfter.endpointGap, null);
  assert.deepEqual(sequenceAfter.gaps, []);
  assert.ok(sequenceAfter.netChanges);
  assert.deepEqual(summarizeDiff(sequenceAfter.netChanges), {
    added: [],
    removed: [],
    byteChanged: [],
    executableOnly: [],
    executableChanged: [],
  });
  assert.deepEqual(summarizeDiff(sequenceAfter.steps[0].diff), {
    added: ["guide.md"],
    removed: ["notes.md"],
    byteChanged: [],
    executableOnly: [],
    executableChanged: [],
  });
  assert.deepEqual(summarizeDiff(sequenceAfter.steps[1].diff), {
    added: ["notes.md"],
    removed: ["guide.md"],
    byteChanged: [],
    executableOnly: [],
    executableChanged: [],
  });
  assert.deepEqual(
    sequenceAfter.intermediateOnly.map((entry) => ({
      path: entry.path,
      changes: entry.changes.map((c) => ({ step: c.step, types: c.types })),
    })),
    [
      {
        path: "guide.md",
        changes: [
          { step: 1, types: ["added"] },
          { step: 2, types: ["removed"] },
        ],
      },
      {
        path: "notes.md",
        changes: [
          { step: 1, types: ["removed"] },
          { step: 2, types: ["added"] },
        ],
      },
    ],
  );

  // Verify both adjacent comparisons against direct revision diffs and actual cached files.
  const [actual1, actual2, actual3] = await Promise.all(
    identities.map((identity) => readActualFolderFiles(identity, cacheRoot)),
  );
  assert.deepEqual(
    actual1,
    new Map([
      ["SKILL.md", skillBytes],
      ["notes.md", originalCompanionBytes],
    ]),
  );
  assert.deepEqual(
    actual2,
    new Map([
      ["SKILL.md", skillBytes],
      ["guide.md", renamedCompanionBytes],
    ]),
  );
  assert.deepEqual(
    actual3,
    new Map([
      ["SKILL.md", skillBytes],
      ["notes.md", originalCompanionBytes],
    ]),
  );

  const directStep1 = await compareCachedSkillFolderRevisions({
    from: identities[0],
    to: identities[1],
    cacheRoot,
  });
  const directStep2 = await compareCachedSkillFolderRevisions({
    from: identities[1],
    to: identities[2],
    cacheRoot,
  });
  assert.equal(directStep1.complete, true);
  assert.equal(directStep2.complete, true);
  assert.deepEqual(summarizeDiff(directStep1), diffFileMaps(actual1, actual2));
  assert.deepEqual(summarizeDiff(directStep2), diffFileMaps(actual2, actual3));
  assert.deepEqual(
    summarizeDiff(directStep1),
    summarizeDiff(sequenceAfter.steps[0].diff),
  );
  assert.deepEqual(
    summarizeDiff(directStep2),
    summarizeDiff(sequenceAfter.steps[1].diff),
  );

  // Reopen the cache offline with a reader that fails on any call.
  let offlineCalls = 0;
  const failingReader = async () => {
    offlineCalls += 1;
    throw new Error("reader must not be called offline");
  };

  const reopened = await runRenamedFileRetry({
    requests: identities.map((identity) => ({
      ...identity,
      files: requestedFiles,
    })),
    cacheRoot,
    readSnapshot: failingReader,
  });
  assert.equal(offlineCalls, 0);
  assert.deepEqual(
    summarizeResults(reopened.results),
    summarizeResults(afterRetry),
  );
  assert.deepEqual(
    Buffer.from(reopened.results[1].bytes),
    originalCompanionBytes,
  );
  assert.deepEqual(
    Buffer.from(reopened.results[5].bytes),
    renamedCompanionBytes,
  );
  assert.deepEqual(
    Buffer.from(reopened.results[7].bytes),
    originalCompanionBytes,
  );

  const historyAfter = await compareOfflineSkillFileHistory({
    identities,
    paths: requestedFiles,
    cacheRoot,
    readSnapshotOnMiss: failingReader,
  });
  assert.equal(offlineCalls, 0);
  assert.deepEqual(
    historyAfter.map((entry) => ({
      path: entry.path,
      statuses: entry.observations.map((obs) => obs.status),
      runs: entry.identicalByteRuns.map((r) => [
        r.firstPosition,
        r.lastPosition,
      ]),
      changes: entry.changes,
    })),
    [
      {
        path: "SKILL.md",
        statuses: ["read", "read", "read"],
        runs: [[1, 3]],
        changes: [],
      },
      {
        path: "notes.md",
        statuses: ["read", "missing-file", "read"],
        runs: [
          [1, 1],
          [3, 3],
        ],
        changes: [],
      },
      {
        path: "guide.md",
        statuses: ["missing-file", "read", "missing-file"],
        runs: [[2, 2]],
        changes: [],
      },
    ],
  );
});
