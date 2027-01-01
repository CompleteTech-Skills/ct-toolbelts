import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";

const repository = "example-org/repeated-copy";

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${bytes.length}\0`), bytes]))
    .digest("hex");
}

function makeSnapshot(folder, files) {
  const root = new Map();
  let folderNode = root;
  for (const segment of folder === "." ? [] : folder.split("/")) {
    const next = new Map();
    folderNode.set(segment, next);
    folderNode = next;
  }
  for (const [path, bytes] of Object.entries(files)) {
    folderNode.set(path, { bytes });
  }
  const trees = {};
  const makeTree = (node) => {
    const entries = [...node]
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, makeTree(value)]
          : ["100644", name, objectId("blob", value.bytes)],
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
  const rootTree = makeTree(root);
  const commitBytes = Buffer.from(
    `tree ${rootTree}\nauthor Fixture <fixture@example.invalid> 1700000000 +0000\ncommitter Fixture <fixture@example.invalid> 1700000000 +0000\n\nsynthetic copy fixture\n`,
  );
  const commit = objectId("commit", commitBytes);
  return {
    repository,
    folder,
    commit,
    complete: true,
    git: { commit: commitBytes.toString("base64"), trees },
    entries: Object.entries(files).map(([path, bytes]) => ({
      path,
      kind: "file",
      executable: false,
      bytes,
    })),
  };
}

test("reads each successful pin and file once per call, preserving independent positions", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "offline-copy-repeated-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = join(temporary, "cache");
  const firstBytes = Buffer.from("folder one");
  const secondBytes = Buffer.from("folder two");
  const emptyBytes = Buffer.alloc(0);
  const first = makeSnapshot("skills/one", {
    "SKILL.md": Buffer.from("synthetic first folder"),
    "same.txt": firstBytes,
    "empty.bin": emptyBytes,
  });
  const second = makeSnapshot("skills/two", {
    "SKILL.md": Buffer.from("synthetic second folder"),
    "same.txt": secondBytes,
  });
  const retry = makeSnapshot("skills/retry", {
    "SKILL.md": Buffer.from("synthetic retry folder"),
    "same.txt": Buffer.from("later"),
  });
  const snapshots = new Map([
    [first.commit, first],
    [second.commit, second],
    [retry.commit, retry],
  ]);
  let retryReads = 0;
  const snapshotReader = async (identity) => {
    if (identity.commit === retry.commit && retryReads++ === 0) {
      throw new Error("synthetic pin not available yet");
    }
    const snapshot = snapshots.get(identity.commit);
    assert.ok(snapshot);
    return snapshot;
  };
  const cachedReadPaths = [];
  const result = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: snapshotReader,
    readCachedFile: async (path) => {
      cachedReadPaths.push(path);
      return readFile(path);
    },
    requests: [
      { ...first, files: ["same.txt", "empty.bin", "same.txt"] },
      { ...second, files: ["same.txt", "same.txt"] },
      { ...retry, files: ["same.txt"] },
      { ...first, files: ["empty.bin", "same.txt"] },
      { ...retry, files: ["same.txt"] },
    ],
  });

  assert.deepEqual(
    result.results.map(({ requestIndex, fileIndex, status }) => [
      requestIndex,
      fileIndex,
      status,
    ]),
    [
      [0, 0, "read"],
      [0, 1, "read"],
      [0, 2, "read"],
      [1, 0, "read"],
      [1, 1, "read"],
      [2, 0, "missing-pin"],
      [3, 0, "read"],
      [3, 1, "read"],
      [4, 0, "read"],
    ],
  );
  assert.deepEqual(
    cachedReadPaths.map((path) => path.split(/[\\/]/).at(-1)),
    ["same.txt", "empty.bin", "same.txt", "same.txt"],
  );
  assert.equal(cachedReadPaths.length, 4);
  const bytes = result.results.map((entry) =>
    entry.status === "read" ? entry.bytes : undefined,
  );
  assert.deepEqual(Buffer.from(bytes[0]), firstBytes);
  assert.deepEqual(Buffer.from(bytes[1]), emptyBytes);
  assert.deepEqual(Buffer.from(bytes[2]), firstBytes);
  assert.deepEqual(Buffer.from(bytes[3]), secondBytes);
  assert.deepEqual(Buffer.from(bytes[4]), secondBytes);
  assert.deepEqual(Buffer.from(bytes[6]), emptyBytes);
  assert.deepEqual(Buffer.from(bytes[7]), firstBytes);
  assert.deepEqual(Buffer.from(bytes[8]), Buffer.from("later"));
  assert.notEqual(bytes[0], bytes[2]);
  assert.notEqual(bytes[3], bytes[4]);
  bytes[0][0] = 0;
  assert.deepEqual(Buffer.from(bytes[2]), firstBytes);
});
