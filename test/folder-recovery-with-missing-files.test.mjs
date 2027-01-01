import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";
import {
  captureOfflineFolderInventory,
  compareOfflineFolderReadiness,
} from "../packages/core/src/offline-folder-readiness-transition.ts";

const repository = "example-org/folder-recovery";

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function makeSnapshot(folder, message, files) {
  const trees = {};
  const buildTree = (entries) => {
    const body = Buffer.concat(
      [...entries]
        .sort((left, right) => {
          const a = `${left[1]}${left[0] === "40000" ? "/" : ""}`;
          const b = `${right[1]}${right[0] === "40000" ? "/" : ""}`;
          return Buffer.compare(Buffer.from(a), Buffer.from(b));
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
  const root = new Map();
  for (const [path, bytes] of Object.entries(files)) {
    const segments = path.split("/");
    let node = root;
    for (const segment of segments.slice(0, -1)) {
      if (!node.has(segment)) node.set(segment, new Map());
      node = node.get(segment);
    }
    node.set(segments.at(-1), Buffer.from(bytes));
  }
  const writeTree = (node) =>
    buildTree(
      [...node].map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, writeTree(value)]
          : ["100644", name, objectId("blob", value)],
      ),
    );
  let tree = writeTree(root);
  for (const segment of folder.split("/").toReversed())
    tree = buildTree([["40000", segment, tree]]);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBytes = Buffer.from(
    `tree ${tree}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );
  return {
    repository,
    folder,
    commit: objectId("commit", commitBytes),
    complete: true,
    git: { commit: commitBytes.toString("base64"), trees },
    entries: Object.entries(files).map(([path, bytes]) => ({
      path,
      kind: "file",
      executable: false,
      bytes: Buffer.from(bytes),
    })),
  };
}

test("recovers folder pins when a selected file is missing and retries a failed read", async (t) => {
  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "folder-recovery-missing-files-")),
  );
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));

  const oldRevision = makeSnapshot("skills/demo", "old revision", {
    "SKILL.md": Buffer.from("demo old\n"),
    "guide-old.md": Buffer.from([0, 255, 17, 42]),
  });
  const newRevision = makeSnapshot("skills/demo", "renamed guide", {
    "SKILL.md": Buffer.from("demo new\n"),
    "guide-new.md": Buffer.from([9, 0, 128, 254]),
  });
  const sibling = makeSnapshot("skills/sibling", "sibling", {
    "SKILL.md": Buffer.from("sibling bytes\n"),
    "data.bin": Buffer.from([3, 0, 4]),
  });
  const pins = [oldRevision, newRevision, sibling].map(
    ({ folder, commit }) => ({ repository, folder, commit }),
  );
  const snapshots = new Map(
    [oldRevision, newRevision, sibling].map((snapshot) => [
      `${snapshot.folder}@${snapshot.commit}`,
      snapshot,
    ]),
  );
  let failNewRevision = true;
  const calls = [];
  const readSnapshotOnMiss = async (identity) => {
    calls.push({ ...identity });
    const snapshot = snapshots.get(`${identity.folder}@${identity.commit}`);
    assert.ok(snapshot, "reader receives an explicitly supplied synthetic pin");
    if (identity.commit === newRevision.commit && failNewRevision)
      throw new Error("temporary synthetic snapshot read failure");
    return snapshot;
  };

  const before = await captureOfflineFolderInventory({ cacheRoot, pins });
  assert.deepEqual(
    before.entries.map(({ result }) => result.status),
    ["missing", "missing", "missing"],
  );

  const mixed = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss,
    requests: [
      {
        ...pins[0],
        files: ["guide-old.md", "guide-new.md"],
      },
      {
        ...pins[1],
        files: ["guide-new.md", "guide-old.md"],
      },
      { ...pins[2], files: ["data.bin", "SKILL.md"] },
    ],
  });
  assert.deepEqual(
    mixed.results.map(({ requestIndex, fileIndex, path, status }) => ({
      requestIndex,
      fileIndex,
      path,
      status,
    })),
    [
      { requestIndex: 0, fileIndex: 0, path: "guide-old.md", status: "read" },
      {
        requestIndex: 0,
        fileIndex: 1,
        path: "guide-new.md",
        status: "missing-file",
      },
      {
        requestIndex: 1,
        fileIndex: 0,
        path: "guide-new.md",
        status: "missing-pin",
      },
      {
        requestIndex: 1,
        fileIndex: 1,
        path: "guide-old.md",
        status: "missing-pin",
      },
      { requestIndex: 2, fileIndex: 0, path: "data.bin", status: "read" },
      { requestIndex: 2, fileIndex: 1, path: "SKILL.md", status: "read" },
    ],
  );
  assert.deepEqual(
    Buffer.from(mixed.results[0].bytes),
    oldRevision.entries[1].bytes,
  );
  assert.deepEqual(
    Buffer.from(mixed.results[4].bytes),
    sibling.entries[1].bytes,
  );
  assert.deepEqual(
    calls.map(({ folder, commit }) => [folder, commit]),
    pins.map(({ folder, commit }) => [folder, commit]),
  );

  const afterMixed = await captureOfflineFolderInventory({ cacheRoot, pins });
  const mixedReadiness = compareOfflineFolderReadiness(before, afterMixed);
  assert.deepEqual(
    mixedReadiness.recovered.map(({ identity }) => identity),
    [pins[0], pins[2]],
  );
  assert.deepEqual(
    mixedReadiness.stillMissing.map(({ identity }) => identity),
    [pins[1]],
  );
  assert.equal(
    mixed.results[1].status,
    "missing-file",
    "a pin is recovered even though one selected path does not exist at that commit",
  );

  failNewRevision = false;
  const retried = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss,
    requests: [{ ...pins[1], files: ["guide-new.md", "guide-old.md"] }],
  });
  assert.deepEqual(
    retried.results.map(({ path, status }) => ({ path, status })),
    [
      { path: "guide-new.md", status: "read" },
      { path: "guide-old.md", status: "missing-file" },
    ],
  );
  assert.deepEqual(
    Buffer.from(retried.results[0].bytes),
    newRevision.entries[1].bytes,
  );
  assert.deepEqual(calls.at(-1), pins[1]);

  const afterRetry = await captureOfflineFolderInventory({ cacheRoot, pins });
  const retryReadiness = compareOfflineFolderReadiness(afterMixed, afterRetry);
  assert.deepEqual(
    retryReadiness.recovered.map(({ identity }) => identity),
    [pins[1]],
  );

  let offlineCalls = 0;
  const reopened = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: async () => {
      offlineCalls += 1;
      throw new Error("offline reopen must not call the synthetic reader");
    },
    requests: [
      { ...pins[0], files: ["guide-old.md"] },
      { ...pins[1], files: ["guide-new.md"] },
      { ...pins[2], files: ["data.bin"] },
    ],
  });
  assert.equal(offlineCalls, 0);
  assert.deepEqual(
    reopened.results.map(({ path, status }) => [path, status]),
    [
      ["guide-old.md", "read"],
      ["guide-new.md", "read"],
      ["data.bin", "read"],
    ],
  );
  assert.deepEqual(
    reopened.results.map(({ bytes }) => Buffer.from(bytes)),
    [
      oldRevision.entries[1].bytes,
      newRevision.entries[1].bytes,
      sibling.entries[1].bytes,
    ],
  );
  for (const result of reopened.results)
    assert.equal(result.identity.commit, pins[result.requestIndex]?.commit);
});
