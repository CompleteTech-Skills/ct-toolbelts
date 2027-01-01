import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";

const repository = "example-org/request-snapshot";

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${bytes.length}\0`), bytes]))
    .digest("hex");
}

function makeSnapshot(commitMessage, bytes) {
  const blob = objectId("blob", bytes);
  const tree = Buffer.concat([
    Buffer.from(`100644 SKILL.md\0`),
    Buffer.from(blob, "hex"),
  ]);
  const treeId = objectId("tree", tree);
  const commit = Buffer.from(
    `tree ${treeId}\nauthor Fixture <fixture@example.invalid> 1700000000 +0000\ncommitter Fixture <fixture@example.invalid> 1700000000 +0000\n\n${commitMessage}\n`,
  );
  const commitId = objectId("commit", commit);
  const identity = { repository, folder: ".", commit: commitId };
  return {
    identity,
    bytes,
    snapshot: {
      ...identity,
      complete: true,
      git: {
        commit: commit.toString("base64"),
        trees: { [treeId]: tree.toString("base64") },
      },
      entries: [{ path: "SKILL.md", kind: "file", executable: false, bytes }],
    },
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("captures ordered requests and options before awaiting cache reads", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "offline-copy-snapshot-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = join(temporary, "cache");
  const replacementCacheRoot = join(temporary, "replacement-cache");
  await mkdir(cacheRoot);
  await mkdir(replacementCacheRoot);

  const first = makeSnapshot("first pin", Buffer.from("first commit bytes"));
  const second = makeSnapshot("second pin", Buffer.from("second commit bytes"));
  const snapshots = new Map([
    [first.identity.commit, first.snapshot],
    [second.identity.commit, second.snapshot],
  ]);
  const enteredReader = deferred();
  const resumeReader = deferred();
  const observed = [];
  const reader = async (identity) => {
    observed.push({ ...identity });
    if (observed.length === 1) {
      enteredReader.resolve();
      await resumeReader.promise;
    }
    const snapshot = snapshots.get(identity.commit);
    if (!snapshot) throw new Error("unexpected synthetic pin");
    return snapshot;
  };
  const originalFiles = ["SKILL.md"];
  const firstRequest = { ...first.identity, files: originalFiles };
  const secondRequest = { ...second.identity, files: ["SKILL.md"] };
  const requests = [firstRequest, secondRequest];
  const options = { requests, cacheRoot, readSnapshotOnMiss: reader };

  const pending = copyOfflineSkillFolderFiles(options);
  await enteredReader.promise;
  firstRequest.commit = second.identity.commit;
  originalFiles.splice(0, 1, "missing.txt");
  secondRequest.commit = first.identity.commit;
  requests.splice(1, 1, { ...first.identity, files: ["missing.txt"] });
  options.cacheRoot = replacementCacheRoot;
  options.readSnapshotOnMiss = async () => {
    throw new Error("replacement reader must not be used");
  };
  resumeReader.resolve();

  const output = await pending;
  assert.deepEqual(
    output.results.map(
      ({ requestIndex, fileIndex, identity, path, status }) => ({
        requestIndex,
        fileIndex,
        identity,
        path,
        status,
      }),
    ),
    [
      {
        requestIndex: 0,
        fileIndex: 0,
        identity: first.identity,
        path: "SKILL.md",
        status: "read",
      },
      {
        requestIndex: 1,
        fileIndex: 0,
        identity: second.identity,
        path: "SKILL.md",
        status: "read",
      },
    ],
  );
  assert.deepEqual(Buffer.from(output.results[0].bytes), first.bytes);
  assert.deepEqual(Buffer.from(output.results[1].bytes), second.bytes);
  assert.deepEqual(observed, [first.identity, second.identity]);

  // Both exact pins are now warm. A throwing reader proves the replay is offline.
  const warmRequests = [
    { ...first.identity, files: ["SKILL.md"] },
    { ...second.identity, files: ["SKILL.md"] },
  ];
  const warmOptions = {
    requests: warmRequests,
    cacheRoot,
    readSnapshotOnMiss: async () => {
      throw new Error("warm cache unexpectedly called the reader");
    },
  };
  const warmPending = copyOfflineSkillFolderFiles(warmOptions);
  warmRequests[0].commit = second.identity.commit;
  warmRequests[1] = { ...first.identity, files: ["missing.txt"] };
  warmOptions.cacheRoot = replacementCacheRoot;
  const warm = await warmPending;
  assert.deepEqual(
    warm.results.map(({ identity, path, status }) => ({
      identity,
      path,
      status,
    })),
    [
      { identity: first.identity, path: "SKILL.md", status: "read" },
      { identity: second.identity, path: "SKILL.md", status: "read" },
    ],
  );
  assert.deepEqual(Buffer.from(warm.results[0].bytes), first.bytes);
  assert.deepEqual(Buffer.from(warm.results[1].bytes), second.bytes);
});
