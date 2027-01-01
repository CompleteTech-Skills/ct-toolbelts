import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";
import { inventoryOfflineFolderPins } from "../packages/core/src/folder-pin-offline-inventory.ts";
import { createCoalescedSnapshotReader } from "../packages/core/src/folder-snapshot-coalescing.ts";

const repository = "example-org/sample-skills";
const altRepository = "GitHub.com/Example-Org/Sample-Skills";
const folder = "skills/alpha";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");
}

function makeSnapshot(files, message) {
  const trees = {};
  const tree = (entries) => {
    const body = Buffer.concat(
      entries
        .sort(([, left], [, right]) =>
          left < right ? -1 : left > right ? 1 : 0,
        )
        .flatMap(([mode, name, id]) => [
          Buffer.from(`${mode} ${name}\0`),
          Buffer.from(id, "hex"),
        ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const root = new Map();
  for (const [path, bytes] of Object.entries(files)) {
    const segments = path.split("/");
    let current = root;
    for (const segment of segments.slice(0, -1)) {
      if (!current.has(segment)) current.set(segment, new Map());
      current = current.get(segment);
    }
    current.set(segments.at(-1), Buffer.from(bytes));
  }

  const buildTree = (map) =>
    tree(
      [...map.entries()].map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, buildTree(value)]
          : ["100644", name, objectId("blob", value)],
      ),
    );

  const folderTreeId = buildTree(root);
  const skillsTreeId = tree([["40000", "alpha", folderTreeId]]);
  const rootTreeId = tree([["40000", "skills", skillsTreeId]]);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTreeId}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );
  const commit = objectId("commit", commitBody);

  return {
    repository,
    folder,
    commit,
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: Object.entries(files).map(([path, bytes]) => ({
      path,
      kind: "file",
      executable: false,
      bytes: new Uint8Array(bytes),
    })),
  };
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

async function tempCacheRoot(t, prefix) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function assertInventoryFiles(result, expectedFiles) {
  assert.equal(result.status, "available");
  assert.deepEqual(result.folder.files, Object.keys(expectedFiles).sort());
  for (const [path, bytes] of Object.entries(expectedFiles)) {
    assert.deepEqual(
      await readFile(join(result.folder.path, ...path.split("/"))),
      Buffer.from(bytes),
    );
  }
}

test("cancels one coalesced copy waiter while survivor finishes, retries cancelled selection, and reopens offline", async (t) => {
  const cancelledCache = await tempCacheRoot(t, "ct-copy-cancel-");
  const survivorCache = await tempCacheRoot(t, "ct-copy-survivor-");

  const sharedFiles = {
    "SKILL.md": Buffer.from("# Alpha v1\nShared commit fixture.\n"),
    "notes/first.txt": Buffer.from("first caller selection\n"),
    "notes/second.txt": Buffer.from("second caller selection\n"),
    "data.bin": Buffer.from([0, 1, 127, 128, 255]),
  };
  const controlFiles = {
    "SKILL.md": Buffer.from("# Alpha v2\nControl commit fixture.\n"),
    "notes/control.txt": Buffer.from("control commit bytes\n"),
  };

  const sharedSnapshot = makeSnapshot(sharedFiles, "shared pin fixture");
  const controlSnapshot = makeSnapshot(controlFiles, "control pin fixture");
  assert.notEqual(sharedSnapshot.commit, controlSnapshot.commit);

  const sharedKey = `${folder}@${sharedSnapshot.commit}`;
  const controlKey = `${folder}@${controlSnapshot.commit}`;

  const upstreamCounts = new Map([
    [sharedKey, 0],
    [controlKey, 0],
  ]);
  const sharedPending = deferred();
  const controlPending = deferred();
  const sharedStarted = deferred();
  const controlStarted = deferred();
  const cancelledEntered = deferred();
  const survivorEntered = deferred();

  const coalesced = createCoalescedSnapshotReader(async (identity) => {
    const key = `${identity.folder}@${identity.commit.toLowerCase()}`;
    const nextCount = (upstreamCounts.get(key) ?? 0) + 1;
    upstreamCounts.set(key, nextCount);
    if (key === sharedKey) {
      if (nextCount === 1) {
        sharedStarted.resolve();
        return sharedPending.promise;
      }
      return sharedSnapshot;
    }
    if (key === controlKey) {
      if (nextCount === 1) {
        controlStarted.resolve();
        return controlPending.promise;
      }
      return controlSnapshot;
    }
    throw new Error(`Unexpected upstream read for ${key}`);
  });

  const cancelledController = new AbortController();
  const survivorController = new AbortController();
  const cancelledSignal = trackedSignal(cancelledController.signal);
  const survivorSignal = trackedSignal(survivorController.signal);

  const cancelledReader = (identity) => {
    if (identity.commit.toLowerCase() === sharedSnapshot.commit) {
      cancelledEntered.resolve();
    }
    return coalesced(identity, { signal: cancelledSignal });
  };
  const survivorReader = (identity) => {
    if (identity.commit.toLowerCase() === sharedSnapshot.commit) {
      survivorEntered.resolve();
    }
    return coalesced(identity, { signal: survivorSignal });
  };

  const sharedPin = { repository, folder, commit: sharedSnapshot.commit };
  const sharedPinAlt = {
    repository: altRepository,
    folder,
    commit: sharedSnapshot.commit.toUpperCase(),
  };
  const controlPin = { repository, folder, commit: controlSnapshot.commit };
  const pins = [sharedPin, controlPin];

  const cancelledCopyPromise = copyOfflineSkillFolderFiles({
    cacheRoot: cancelledCache,
    readSnapshotOnMiss: cancelledReader,
    requests: [{ ...sharedPin, files: ["notes/first.txt", "data.bin"] }],
  });

  const survivorCopyPromise = copyOfflineSkillFolderFiles({
    cacheRoot: survivorCache,
    readSnapshotOnMiss: survivorReader,
    requests: [
      { ...sharedPinAlt, files: ["SKILL.md", "notes/second.txt"] },
      { ...controlPin, files: ["SKILL.md", "notes/control.txt"] },
    ],
  });

  await Promise.all([
    sharedStarted.promise,
    cancelledEntered.promise,
    survivorEntered.promise,
  ]);
  assert.equal(upstreamCounts.get(sharedKey), 1);
  assert.equal(upstreamCounts.get(controlKey), 0);

  // Cancel one waiter before releasing the pending synthetic snapshot reader.
  const cancelReason = new Error("cancelled copy waiter");
  cancelledController.abort(cancelReason);
  const cancelledResult = await cancelledCopyPromise;
  assert.equal(cancelledSignal.listeners, 0);
  assert.deepEqual(cancelledResult.results, [
    {
      requestIndex: 0,
      fileIndex: 0,
      identity: sharedPin,
      path: "notes/first.txt",
      status: "missing-pin",
    },
    {
      requestIndex: 0,
      fileIndex: 1,
      identity: sharedPin,
      path: "data.bin",
      status: "missing-pin",
    },
  ]);
  assert.equal(upstreamCounts.get(sharedKey), 1);

  const cancelledInventoryBeforeRetry = await inventoryOfflineFolderPins({
    cacheRoot: cancelledCache,
    pins,
  });
  assert.deepEqual(
    cancelledInventoryBeforeRetry.map(({ status }) => status),
    ["missing", "missing"],
  );

  // Release the shared snapshot so the survivor writes it and advances to control.
  sharedPending.resolve(sharedSnapshot);
  await controlStarted.promise;
  assert.equal(upstreamCounts.get(sharedKey), 1);
  assert.equal(upstreamCounts.get(controlKey), 1);

  controlPending.resolve(controlSnapshot);
  const survivorResult = await survivorCopyPromise;
  assert.equal(survivorSignal.listeners, 0);

  assert.deepEqual(
    survivorResult.results.map(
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
        identity: sharedPinAlt,
        path: "SKILL.md",
        status: "read",
      },
      {
        requestIndex: 0,
        fileIndex: 1,
        identity: sharedPinAlt,
        path: "notes/second.txt",
        status: "read",
      },
      {
        requestIndex: 1,
        fileIndex: 0,
        identity: controlPin,
        path: "SKILL.md",
        status: "read",
      },
      {
        requestIndex: 1,
        fileIndex: 1,
        identity: controlPin,
        path: "notes/control.txt",
        status: "read",
      },
    ],
  );
  assert.deepEqual(
    Buffer.from(survivorResult.results[0].bytes),
    sharedFiles["SKILL.md"],
  );
  assert.deepEqual(
    Buffer.from(survivorResult.results[1].bytes),
    sharedFiles["notes/second.txt"],
  );
  assert.deepEqual(
    Buffer.from(survivorResult.results[2].bytes),
    controlFiles["SKILL.md"],
  );
  assert.deepEqual(
    Buffer.from(survivorResult.results[3].bytes),
    controlFiles["notes/control.txt"],
  );

  const survivorInventory = await inventoryOfflineFolderPins({
    cacheRoot: survivorCache,
    pins,
  });
  await assertInventoryFiles(survivorInventory[0], sharedFiles);
  await assertInventoryFiles(survivorInventory[1], controlFiles);

  // Retry the cancelled selection after the survivor finishes.
  const retryController = new AbortController();
  const retrySignal = trackedSignal(retryController.signal);
  const retryResult = await copyOfflineSkillFolderFiles({
    cacheRoot: cancelledCache,
    readSnapshotOnMiss: (identity) =>
      coalesced(identity, { signal: retrySignal }),
    requests: [
      { ...sharedPin, files: ["notes/first.txt", "data.bin"] },
      { ...controlPin, files: ["notes/control.txt"] },
    ],
  });
  assert.equal(retrySignal.listeners, 0);
  assert.equal(upstreamCounts.get(sharedKey), 2);
  assert.equal(upstreamCounts.get(controlKey), 2);

  assert.deepEqual(
    retryResult.results.map(({ status, path }) => ({ status, path })),
    [
      { status: "read", path: "notes/first.txt" },
      { status: "read", path: "data.bin" },
      { status: "read", path: "notes/control.txt" },
    ],
  );
  assert.deepEqual(
    Buffer.from(retryResult.results[0].bytes),
    sharedFiles["notes/first.txt"],
  );
  assert.deepEqual(
    Buffer.from(retryResult.results[1].bytes),
    sharedFiles["data.bin"],
  );
  assert.deepEqual(
    Buffer.from(retryResult.results[2].bytes),
    controlFiles["notes/control.txt"],
  );

  const cancelledInventoryAfterRetry = await inventoryOfflineFolderPins({
    cacheRoot: cancelledCache,
    pins,
  });
  await assertInventoryFiles(cancelledInventoryAfterRetry[0], sharedFiles);
  await assertInventoryFiles(cancelledInventoryAfterRetry[1], controlFiles);

  // Reopen successful copies offline with a reader that rejects all misses.
  let offlineMisses = 0;
  const rejectAllMisses = async () => {
    offlineMisses += 1;
    throw new Error("offline reopen must not miss");
  };

  const reopenedSurvivor = await copyOfflineSkillFolderFiles({
    cacheRoot: survivorCache,
    readSnapshotOnMiss: rejectAllMisses,
    requests: [
      { ...sharedPin, files: ["SKILL.md", "notes/second.txt"] },
      { ...controlPin, files: ["SKILL.md", "notes/control.txt"] },
    ],
  });
  const reopenedCancelled = await copyOfflineSkillFolderFiles({
    cacheRoot: cancelledCache,
    readSnapshotOnMiss: rejectAllMisses,
    requests: [
      { ...sharedPin, files: ["notes/first.txt", "data.bin"] },
      { ...controlPin, files: ["notes/control.txt"] },
    ],
  });

  assert.equal(offlineMisses, 0);
  assert.deepEqual(
    reopenedSurvivor.results.map(({ status }) => status),
    ["read", "read", "read", "read"],
  );
  assert.deepEqual(
    reopenedCancelled.results.map(({ status }) => status),
    ["read", "read", "read"],
  );
  assert.deepEqual(
    Buffer.from(reopenedSurvivor.results[0].bytes),
    sharedFiles["SKILL.md"],
  );
  assert.deepEqual(
    Buffer.from(reopenedSurvivor.results[1].bytes),
    sharedFiles["notes/second.txt"],
  );
  assert.deepEqual(
    Buffer.from(reopenedSurvivor.results[2].bytes),
    controlFiles["SKILL.md"],
  );
  assert.deepEqual(
    Buffer.from(reopenedSurvivor.results[3].bytes),
    controlFiles["notes/control.txt"],
  );
  assert.deepEqual(
    Buffer.from(reopenedCancelled.results[0].bytes),
    sharedFiles["notes/first.txt"],
  );
  assert.deepEqual(
    Buffer.from(reopenedCancelled.results[1].bytes),
    sharedFiles["data.bin"],
  );
  assert.deepEqual(
    Buffer.from(reopenedCancelled.results[2].bytes),
    controlFiles["notes/control.txt"],
  );

  // Mutating a returned copy must not alter subsequent offline reads.
  reopenedCancelled.results[1].bytes[0] = 99;
  const reread = await copyOfflineSkillFolderFiles({
    cacheRoot: cancelledCache,
    readSnapshotOnMiss: rejectAllMisses,
    requests: [{ ...sharedPin, files: ["data.bin"] }],
  });
  assert.equal(offlineMisses, 0);
  assert.deepEqual(
    Buffer.from(reread.results[0].bytes),
    sharedFiles["data.bin"],
  );
});

test("pre-aborted signal returns missing-pin with zero upstream reads and empty inventory", async (t) => {
  const cacheRoot = await tempCacheRoot(t, "ct-copy-preabort-");
  const snapshot = makeSnapshot(
    { "SKILL.md": Buffer.from("# Preabort fixture\n") },
    "preabort fixture",
  );
  let upstreamCalls = 0;
  const coalesced = createCoalescedSnapshotReader(async () => {
    upstreamCalls += 1;
    return snapshot;
  });
  const controller = new AbortController();
  controller.abort(new Error("already aborted"));
  const pin = { repository, folder, commit: snapshot.commit };

  const result = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: (identity) =>
      coalesced(identity, { signal: controller.signal }),
    requests: [{ ...pin, files: ["SKILL.md"] }],
  });

  assert.equal(upstreamCalls, 0);
  assert.deepEqual(result.results, [
    {
      requestIndex: 0,
      fileIndex: 0,
      identity: pin,
      path: "SKILL.md",
      status: "missing-pin",
    },
  ]);

  const inventory = await inventoryOfflineFolderPins({
    cacheRoot,
    pins: [pin],
  });
  assert.deepEqual(
    inventory.map(({ status }) => status),
    ["missing"],
  );
});
