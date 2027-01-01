import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";
import { createCoalescedSnapshotReader } from "../packages/core/src/folder-snapshot-coalescing.ts";
import { checkOfflineRequiredFileCoverage } from "../packages/core/src/offline-required-file-coverage.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/shared-read-coverage";
const primaryFolder = "skills/primary";
const otherFolder = "skills/other";

const identityKey = (identity) => `${identity.folder}\0${identity.commit}`;

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function trackedSignal(signal) {
  let listeners = 0;
  return {
    get aborted() {
      return signal.aborted;
    },
    get reason() {
      return signal.reason;
    },
    addEventListener(...args) {
      listeners += 1;
      signal.addEventListener(...args);
    },
    removeEventListener(...args) {
      listeners -= 1;
      signal.removeEventListener(...args);
    },
    get listeners() {
      return listeners;
    },
  };
}

const objectId = (type, body) =>
  createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");

function makeSnapshot(folderPath, files, message) {
  const root = new Map();
  let folderNode = root;
  for (const segment of folderPath.split("/")) {
    const next = new Map();
    folderNode.set(segment, next);
    folderNode = next;
  }
  for (const [path, bytes] of Object.entries(files)) {
    folderNode.set(path, Buffer.from(bytes));
  }

  const trees = {};
  const buildTree = (directory) => {
    const body = Buffer.concat(
      [...directory]
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .flatMap(([name, value]) => {
          const isDirectory = value instanceof Map;
          const id = isDirectory ? buildTree(value) : objectId("blob", value);
          return [
            Buffer.from(`${isDirectory ? "40000" : "100644"} ${name}\0`),
            Buffer.from(id, "hex"),
          ];
        }),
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
  return {
    repository,
    folder: folderPath,
    commit: objectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: Object.entries(files).map(([path, bytes]) => ({
      path,
      kind: "file",
      executable: false,
      bytes: new Uint8Array(Buffer.from(bytes)),
    })),
  };
}

test("offline companion coverage stays exact after a cancelled waiter shares a delayed read", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "companion-coverage-shared-read-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = join(temporary, "cache");
  await mkdir(cacheRoot);

  const primaryV1Files = {
    "SKILL.md": "# Primary v1\nInert synthetic instructions.\n",
    "alpha.txt": "primary v1 alpha bytes\n",
    "beta.txt": "primary v1 beta bytes\n",
  };
  const primaryV2Files = {
    "SKILL.md": "# Primary v2\nInert synthetic instructions.\n",
    "alpha.txt": "primary v2 alpha bytes\n",
  };
  const otherFiles = {
    "SKILL.md": "# Other\nInert synthetic instructions.\n",
    "alpha.txt": "other alpha bytes\n",
    "beta.txt": "other beta bytes still present\n",
  };

  const primaryV1 = makeSnapshot(primaryFolder, primaryV1Files, "primary v1");
  const primaryV2 = makeSnapshot(primaryFolder, primaryV2Files, "primary v2");
  const otherPin = makeSnapshot(otherFolder, otherFiles, "other folder pin");

  const primaryV1Id = {
    repository,
    folder: primaryFolder,
    commit: primaryV1.commit,
  };
  const primaryV2Id = {
    repository,
    folder: primaryFolder,
    commit: primaryV2.commit,
  };
  const otherId = {
    repository,
    folder: otherFolder,
    commit: otherPin.commit,
  };

  assert.notEqual(primaryV1.commit, primaryV2.commit);
  assert.notEqual(primaryV1.commit, otherPin.commit);

  const pendingByKey = new Map([
    [identityKey(primaryV1Id), deferred()],
    [identityKey(primaryV2Id), deferred()],
    [identityKey(otherId), deferred()],
  ]);
  let totalSourceReads = 0;
  const sourceReadsByKey = new Map();
  const coalescedReader = createCoalescedSnapshotReader((requested) => {
    const key = identityKey(requested);
    totalSourceReads += 1;
    sourceReadsByKey.set(key, (sourceReadsByKey.get(key) ?? 0) + 1);
    const pending = pendingByKey.get(key);
    assert.ok(pending, `unexpected snapshot request for ${key}`);
    return pending.promise;
  });

  // Two callers share the delayed read for primary v1: one cancels, one caches.
  const controller = new AbortController();
  const signal = trackedSignal(controller.signal);
  const departing = coalescedReader(primaryV1Id, { signal });
  const cacheJoined = deferred();
  const survivingCache = cacheSkillFolder({
    ...primaryV1Id,
    cacheRoot,
    readSnapshot: (pin) => {
      const read = coalescedReader(pin);
      cacheJoined.resolve();
      return read;
    },
  });
  await cacheJoined.promise;

  assert.equal(totalSourceReads, 1);
  assert.equal(sourceReadsByKey.get(identityKey(primaryV1Id)), 1);
  assert.equal(signal.listeners, 1);

  const cancelReason = new Error("waiting caller cancelled");
  controller.abort(cancelReason);
  await assert.rejects(departing, (error) => error === cancelReason);
  assert.equal(signal.listeners, 0);

  // A late waiter after cancellation still shares the same in-flight read.
  const lateWaiter = coalescedReader(primaryV1Id);
  assert.equal(totalSourceReads, 1);
  assert.equal(sourceReadsByKey.get(identityKey(primaryV1Id)), 1);

  pendingByKey.get(identityKey(primaryV1Id)).resolve(primaryV1);
  const [cachedV1, lateSnapshot] = await Promise.all([
    survivingCache,
    lateWaiter,
  ]);
  assert.deepEqual([...cachedV1.files].sort(), [
    "SKILL.md",
    "alpha.txt",
    "beta.txt",
  ]);
  assert.notEqual(
    lateSnapshot.entries[0].bytes.buffer,
    primaryV1.entries[0].bytes.buffer,
  );
  assert.equal(sourceReadsByKey.get(identityKey(primaryV1Id)), 1);

  // Cache the second commit where beta.txt disappears and another folder that keeps it.
  const cacheV2 = cacheSkillFolder({
    ...primaryV2Id,
    cacheRoot,
    readSnapshot: (pin) => coalescedReader(pin),
  });
  const cacheOther = cacheSkillFolder({
    ...otherId,
    cacheRoot,
    readSnapshot: (pin) => coalescedReader(pin),
  });
  pendingByKey.get(identityKey(primaryV2Id)).resolve(primaryV2);
  pendingByKey.get(identityKey(otherId)).resolve(otherPin);
  const [cachedV2, cachedOther] = await Promise.all([cacheV2, cacheOther]);
  assert.deepEqual([...cachedV2.files].sort(), ["SKILL.md", "alpha.txt"]);
  assert.deepEqual([...cachedOther.files].sort(), [
    "SKILL.md",
    "alpha.txt",
    "beta.txt",
  ]);

  assert.equal(totalSourceReads, 3);
  assert.equal(sourceReadsByKey.get(identityKey(primaryV1Id)), 1);
  assert.equal(sourceReadsByKey.get(identityKey(primaryV2Id)), 1);
  assert.equal(sourceReadsByKey.get(identityKey(otherId)), 1);

  // Reopen with the reader unavailable: must reuse the cached pin with zero reads.
  let reopenReads = 0;
  const reopenedV1 = await cacheSkillFolder({
    ...primaryV1Id,
    cacheRoot,
    readSnapshot: async () => {
      reopenReads += 1;
      throw new Error("reader unavailable during offline reopen");
    },
  });
  assert.equal(reopenReads, 0);
  assert.equal(reopenedV1.path, cachedV1.path);

  const requests = [
    { ...primaryV1Id, supportingFiles: ["alpha.txt"] },
    { ...primaryV1Id, supportingFiles: ["beta.txt"] },
    { ...primaryV2Id, supportingFiles: ["alpha.txt"] },
    { ...primaryV2Id, supportingFiles: ["beta.txt"] },
    { ...otherId, supportingFiles: ["alpha.txt"] },
    { ...otherId, supportingFiles: ["beta.txt"] },
  ];
  const coverage = await checkOfflineRequiredFileCoverage({
    cacheRoot,
    requests,
  });
  assert.deepEqual(
    coverage.map(({ requestIndex, status, entry, supportingFiles }) => ({
      requestIndex,
      status,
      entry,
      supportingFiles,
    })),
    [
      {
        requestIndex: 0,
        status: "complete",
        entry: "present",
        supportingFiles: [
          { fileIndex: 0, path: "alpha.txt", status: "present" },
        ],
      },
      {
        requestIndex: 1,
        status: "complete",
        entry: "present",
        supportingFiles: [
          { fileIndex: 0, path: "beta.txt", status: "present" },
        ],
      },
      {
        requestIndex: 2,
        status: "complete",
        entry: "present",
        supportingFiles: [
          { fileIndex: 0, path: "alpha.txt", status: "present" },
        ],
      },
      {
        requestIndex: 3,
        status: "missing-companions",
        entry: "present",
        supportingFiles: [
          { fileIndex: 0, path: "beta.txt", status: "missing" },
        ],
      },
      {
        requestIndex: 4,
        status: "complete",
        entry: "present",
        supportingFiles: [
          { fileIndex: 0, path: "alpha.txt", status: "present" },
        ],
      },
      {
        requestIndex: 5,
        status: "complete",
        entry: "present",
        supportingFiles: [
          { fileIndex: 0, path: "beta.txt", status: "present" },
        ],
      },
    ],
  );

  // Assert surviving bytes and per-request missing paths independently with reader unavailable.
  let offlineCopyMissReads = 0;
  const copied = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: async (requested) => {
      offlineCopyMissReads += 1;
      throw new Error(
        `unexpected offline miss for ${requested.folder}@${requested.commit}`,
      );
    },
    requests: requests.map((request) => ({
      repository: request.repository,
      folder: request.folder,
      commit: request.commit,
      files: ["SKILL.md", ...request.supportingFiles],
    })),
  });
  assert.equal(offlineCopyMissReads, 0);
  assert.equal(totalSourceReads, 3);
  assert.equal(sourceReadsByKey.get(identityKey(primaryV1Id)), 1);
  assert.equal(sourceReadsByKey.get(identityKey(primaryV2Id)), 1);
  assert.equal(sourceReadsByKey.get(identityKey(otherId)), 1);

  const expectedByRequest = [
    primaryV1Files,
    primaryV1Files,
    primaryV2Files,
    primaryV2Files,
    otherFiles,
    otherFiles,
  ];
  for (const [requestIndex, request] of requests.entries()) {
    const expectedFiles = expectedByRequest[requestIndex];
    const requestedPaths = ["SKILL.md", ...request.supportingFiles];
    for (const [fileIndex, path] of requestedPaths.entries()) {
      const result = copied.results.find(
        (item) =>
          item.requestIndex === requestIndex && item.fileIndex === fileIndex,
      );
      assert.ok(result, `missing result for request ${requestIndex}:${path}`);
      if (Object.hasOwn(expectedFiles, path)) {
        assert.equal(result.status, "read");
        assert.deepEqual(
          Buffer.from(result.bytes),
          Buffer.from(expectedFiles[path]),
        );
      } else {
        assert.equal(result.status, "missing-file");
        assert.equal(requestIndex, 3);
        assert.equal(path, "beta.txt");
      }
    }
  }
});
