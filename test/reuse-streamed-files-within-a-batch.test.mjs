import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { streamOfflineSkillFolderFiles } from "../packages/core/src/offline-folder-copy-stream.ts";

const repository = "example-org/stream-batch-reuse";

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");
}

function makeSnapshot(folder, files, marker = "v1") {
  const entries = Object.entries({ "SKILL.md": "fixture skill", ...files }).map(
    ([path, value]) => ({
      path,
      kind: "file",
      executable: false,
      bytes: Buffer.from(value),
    }),
  );
  const root = new Map();
  const addFile = (path, bytes) => {
    const parts = path.split("/");
    let directory = root;
    for (const part of parts.slice(0, -1)) {
      if (!directory.has(part)) directory.set(part, new Map());
      directory = directory.get(part);
    }
    directory.set(parts.at(-1), bytes);
  };
  for (const { path, bytes } of entries) addFile(`${folder}/${path}`, bytes);
  const trees = {};
  const buildTree = (directory) => {
    const body = Buffer.concat(
      [...directory]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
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
  const tree = buildTree(root);
  const commitBody = Buffer.from(
    `tree ${tree}\nauthor Fixture <fixture@example.invalid> 1700000000 +0000\ncommitter Fixture <fixture@example.invalid> 1700000000 +0000\n\n${marker}\n`,
  );
  const commit = objectId("commit", commitBody);
  return {
    repository,
    folder,
    commit,
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries,
  };
}

async function setupCache(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "stream-batch-reuse-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot);
  return cacheRoot;
}

test("reuses reads within a batch, isolates copies, and works offline on second pass", async (t) => {
  const cacheRoot = await setupCache(t);
  const firstAlpha = Buffer.from("alpha-v1");
  const firstBeta = Buffer.from("beta-v1!!");
  const secondAlpha = Buffer.from("alpha-v2");
  const empty = Buffer.alloc(0);

  const first = makeSnapshot(
    "skills/demo",
    {
      "a.txt": firstAlpha,
      "b.txt": firstBeta,
      "empty.bin": empty,
    },
    "v1",
  );
  const second = makeSnapshot(
    "skills/demo",
    {
      "a.txt": secondAlpha,
    },
    "v2",
  );
  const missingPin = {
    repository,
    folder: "skills/missing",
    commit: "a".repeat(40),
  };

  const snapshots = new Map([
    [first.commit, first],
    [second.commit, second],
  ]);

  const requests = [
    {
      repository,
      folder: first.folder,
      commit: first.commit,
      // Batch 1 (size 4): a.txt, b.txt, a.txt, missing.txt -> reads a.txt, b.txt
      // Batch 2 (size 4): a.txt, empty.bin, empty.bin -> reads a.txt, empty.bin (lookup dropped at batch boundary)
      files: [
        "a.txt",
        "b.txt",
        "a.txt",
        "missing.txt",
        "a.txt",
        "empty.bin",
        "empty.bin",
      ],
    },
    {
      repository,
      folder: second.folder,
      commit: second.commit,
      files: ["a.txt", "a.txt"],
    },
    {
      ...missingPin,
      files: ["a.txt"],
    },
  ];

  // First traversal populates cache from synthetic snapshot source.
  const firstReads = [];
  const firstResults = [];
  const snapshotCalls = [];
  for await (const result of streamOfflineSkillFolderFiles(
    {
      cacheRoot,
      requests,
      readSnapshotOnMiss: async (identity) => {
        snapshotCalls.push(identity.commit);
        const found = snapshots.get(identity.commit);
        if (!found) throw new Error("snapshot not found");
        return found;
      },
      readCachedFile: async (path) => {
        firstReads.push(basename(path));
        return readFile(path);
      },
    },
    4,
  )) {
    firstResults.push(result);
    if (result.status === "read" && result.bytes.length > 0) {
      // Mutate yielded buffer after capturing a snapshot for assertions.
      result.bytesCopy = Buffer.from(result.bytes);
      result.bytes[0] = 0xff;
    } else if (result.status === "read") {
      result.bytesCopy = Buffer.from(result.bytes);
    }
  }

  assert.deepEqual(snapshotCalls, [
    first.commit,
    second.commit,
    missingPin.commit,
  ]);
  assert.deepEqual(firstReads, [
    "a.txt",
    "b.txt",
    "a.txt",
    "empty.bin",
    "a.txt",
  ]);
  assert.deepEqual(
    firstResults.map(({ requestIndex, fileIndex, path, status }) => [
      requestIndex,
      fileIndex,
      path,
      status,
    ]),
    [
      [0, 0, "a.txt", "read"],
      [0, 1, "b.txt", "read"],
      [0, 2, "a.txt", "read"],
      [0, 3, "missing.txt", "missing-file"],
      [0, 4, "a.txt", "read"],
      [0, 5, "empty.bin", "read"],
      [0, 6, "empty.bin", "read"],
      [1, 0, "a.txt", "read"],
      [1, 1, "a.txt", "read"],
      [2, 0, "a.txt", "missing-pin"],
    ],
  );
  // Every yielded buffer is an independent copy unaffected by mutating earlier results.
  assert.deepEqual(firstResults[0].bytesCopy, firstAlpha);
  assert.deepEqual(firstResults[1].bytesCopy, firstBeta);
  assert.deepEqual(firstResults[2].bytesCopy, firstAlpha);
  assert.deepEqual(firstResults[4].bytesCopy, firstAlpha);
  assert.deepEqual(firstResults[5].bytesCopy, empty);
  assert.deepEqual(firstResults[6].bytesCopy, empty);
  assert.deepEqual(firstResults[7].bytesCopy, secondAlpha);
  assert.deepEqual(firstResults[8].bytesCopy, secondAlpha);
  assert.notEqual(firstResults[0].bytes, firstResults[2].bytes);
  assert.notEqual(firstResults[5].bytes, firstResults[6].bytes);
  assert.notEqual(firstResults[7].bytes, firstResults[8].bytes);

  // Second traversal runs offline: snapshot source must not be called for cached pins.
  const offlineReads = [];
  const offlineResults = [];
  for await (const result of streamOfflineSkillFolderFiles(
    {
      cacheRoot,
      requests: requests.slice(0, 2),
      readSnapshotOnMiss: async () => {
        throw new Error("offline: snapshot source must not be queried");
      },
      readCachedFile: async (path) => {
        offlineReads.push(basename(path));
        return readFile(path);
      },
    },
    4,
  )) {
    offlineResults.push(result);
  }

  assert.deepEqual(offlineReads, [
    "a.txt",
    "b.txt",
    "a.txt",
    "empty.bin",
    "a.txt",
  ]);
  assert.deepEqual(Buffer.from(offlineResults[0].bytes), firstAlpha);
  assert.deepEqual(Buffer.from(offlineResults[2].bytes), firstAlpha);
  assert.deepEqual(Buffer.from(offlineResults[7].bytes), secondAlpha);
  assert.deepEqual(Buffer.from(offlineResults[8].bytes), secondAlpha);
});

test("snapshots bytes before the next read when readCachedFile recycles a buffer", async (t) => {
  const cacheRoot = await setupCache(t);
  const firstBytes = Buffer.from("first-file-content");
  const secondBytes = Buffer.from("second!");
  const fixture = makeSnapshot("skills/recycled", {
    "one.txt": firstBytes,
    "two.txt": secondBytes,
  });

  // Shared scratch buffer overwritten on every read.
  const scratch = Buffer.alloc(64);
  const readLog = [];
  const results = [];
  for await (const result of streamOfflineSkillFolderFiles(
    {
      cacheRoot,
      requests: [
        {
          repository,
          folder: fixture.folder,
          commit: fixture.commit,
          files: ["one.txt", "two.txt", "one.txt"],
        },
      ],
      readSnapshotOnMiss: async () => fixture,
      readCachedFile: async (path) => {
        readLog.push(basename(path));
        const diskBytes = await readFile(path);
        scratch.fill(0x5a);
        diskBytes.copy(scratch, 0);
        return scratch.subarray(0, diskBytes.length);
      },
    },
    3,
  )) {
    results.push(result);
  }

  assert.deepEqual(readLog, ["one.txt", "two.txt"]);
  assert.deepEqual(Buffer.from(results[0].bytes), firstBytes);
  assert.deepEqual(Buffer.from(results[1].bytes), secondBytes);
  assert.deepEqual(Buffer.from(results[2].bytes), firstBytes);
  assert.notEqual(results[0].bytes.buffer, scratch.buffer);
  assert.notEqual(results[2].bytes.buffer, scratch.buffer);
});

test("propagates thrown readCachedFile errors and respects early return", async (t) => {
  const cacheRoot = await setupCache(t);
  const fixture = makeSnapshot("skills/control", {
    "a.txt": "alpha",
    "b.txt": "beta",
    "c.txt": "gamma",
  });

  // Early return stops before reading the next batch or querying later pins.
  let reads = 0;
  let snapshotQueries = 0;
  const iterator = streamOfflineSkillFolderFiles(
    {
      cacheRoot,
      requests: [
        {
          repository,
          folder: fixture.folder,
          commit: fixture.commit,
          files: ["a.txt", "a.txt", "b.txt", "c.txt"],
        },
        {
          repository,
          folder: "skills/never",
          commit: "b".repeat(40),
          files: ["never.txt"],
        },
      ],
      readSnapshotOnMiss: async (identity) => {
        snapshotQueries += 1;
        if (identity.commit === fixture.commit) return fixture;
        throw new Error("later pin must not be queried");
      },
      readCachedFile: async (path) => {
        reads += 1;
        return readFile(path);
      },
    },
    2,
  );
  const firstItem = await iterator.next();
  assert.equal(firstItem.value.path, "a.txt");
  await iterator.return();
  assert.equal(reads, 1);
  assert.equal(snapshotQueries, 1);

  // Thrown readCachedFile error propagates without being swallowed.
  await assert.rejects(async () => {
    for await (const _result of streamOfflineSkillFolderFiles(
      {
        cacheRoot,
        requests: [
          {
            repository,
            folder: fixture.folder,
            commit: fixture.commit,
            files: ["a.txt", "b.txt"],
          },
        ],
        readSnapshotOnMiss: async () => {
          throw new Error("should stay offline");
        },
        readCachedFile: async () => {
          throw new Error("cached read boom");
        },
      },
      2,
    )) {
      // consume
    }
  }, /cached read boom/);
});
