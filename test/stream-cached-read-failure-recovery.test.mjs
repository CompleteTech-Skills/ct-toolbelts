import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";
import { streamOfflineSkillFolderFiles } from "../packages/core/src/offline-folder-copy-stream.ts";

const repository = "example-org/stream-cached-read";

const objectId = (type, body) =>
  createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");

function makeSnapshot(folder, files, marker = "v1") {
  const entries = Object.entries({
    "SKILL.md": "synthetic skill",
    ...files,
  }).map(([path, value]) => ({
    path,
    kind: "file",
    executable: false,
    bytes: Buffer.from(value),
  }));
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
    await mkdtemp(join(tmpdir(), "stream-cached-read-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot);
  return cacheRoot;
}

const metadata = (results) =>
  results.map(({ requestIndex, fileIndex, identity, path, status }) => ({
    requestIndex,
    fileIndex,
    identity,
    path,
    status,
  }));

test("honors readCachedFile, isolates failed batch, skips missing paths, and recovers with a fresh iterator", async (t) => {
  const cacheRoot = await setupCache(t);
  const first = makeSnapshot("skills/one", {
    "a.txt": "alpha",
    "b.bin": Buffer.from([0, 1, 255]),
    "c.txt": "charlie",
    "d.txt": "delta",
    "e.txt": "echo",
  });
  const second = makeSnapshot(
    "skills/two",
    {
      "later.txt": "second pin",
    },
    "v2",
  );
  const absentPin = {
    repository,
    folder: "skills/absent",
    commit: "a".repeat(40),
  };

  for (const fixture of [first, second]) {
    await cacheSkillFolder({
      repository: fixture.repository,
      folder: fixture.folder,
      commit: fixture.commit,
      cacheRoot,
      readSnapshot: async () => fixture,
    });
  }

  const requests = [
    {
      repository,
      folder: first.folder,
      commit: first.commit,
      files: [
        "a.txt",
        "missing-in-batch-1.txt",
        "b.bin",
        "c.txt",
        "d.txt",
        "missing-in-batch-2.txt",
        "e.txt",
      ],
    },
    {
      repository,
      folder: second.folder,
      commit: second.commit,
      files: ["later.txt"],
    },
    {
      ...absentPin,
      files: ["missing-pin.txt"],
    },
  ];

  const readPaths = [];
  const missCalls = [];
  const completed = [];
  let shouldFail = true;

  const readSnapshotOnMiss = async (identity) => {
    missCalls.push(`${identity.folder}@${identity.commit}`);
    throw new Error("offline cache miss");
  };

  const failingIterator = streamOfflineSkillFolderFiles(
    {
      cacheRoot,
      requests,
      readSnapshotOnMiss,
      readCachedFile: async (filePath) => {
        readPaths.push(filePath);
        if (shouldFail && basename(filePath) === "c.txt") {
          shouldFail = false;
          throw new Error("injected cached read failure");
        }
        return readFile(filePath);
      },
    },
    3,
  );

  await assert.rejects(async () => {
    for await (const result of failingIterator) {
      completed.push(result);
    }
  }, /injected cached read failure/);

  // Batch 1 (a.txt, missing-in-batch-1.txt, b.bin) completed and yielded.
  // Batch 2 (c.txt, d.txt, missing-in-batch-2.txt) failed on c.txt and yielded no partial result.
  // Later requests (second pin and absentPin) were untouched.
  assert.deepEqual(
    completed.map(({ requestIndex, fileIndex, path, status }) => [
      requestIndex,
      fileIndex,
      path,
      status,
    ]),
    [
      [0, 0, "a.txt", "read"],
      [0, 1, "missing-in-batch-1.txt", "missing-file"],
      [0, 2, "b.bin", "read"],
    ],
  );
  assert.deepEqual(
    readPaths.map((filePath) => basename(filePath)),
    ["a.txt", "b.bin", "c.txt"],
  );
  assert.deepEqual(missCalls, []);

  // Mutating bytes from completed batch results does not corrupt later reads.
  const firstAlphaCopy = completed[0].bytes;
  assert.equal(Buffer.from(firstAlphaCopy).toString("utf8"), "alpha");
  assert.deepEqual(Buffer.from(completed[2].bytes), Buffer.from([0, 1, 255]));
  firstAlphaCopy[0] = 0;

  // Resume from scratch with a fresh iterator and compare against bulk reader.
  const resumedPaths = [];
  const resumed = [];
  for await (const result of streamOfflineSkillFolderFiles(
    {
      cacheRoot,
      requests,
      readSnapshotOnMiss,
      readCachedFile: async (filePath) => {
        resumedPaths.push(filePath);
        return readFile(filePath);
      },
    },
    3,
  )) {
    resumed.push(result);
  }

  const bulkPaths = [];
  const bulk = await copyOfflineSkillFolderFiles({
    cacheRoot,
    requests,
    readSnapshotOnMiss,
    readCachedFile: async (filePath) => {
      bulkPaths.push(filePath);
      return readFile(filePath);
    },
  });

  assert.deepEqual(metadata(resumed), metadata(bulk.results));
  assert.deepEqual(
    resumed.map((entry) =>
      entry.status === "read" ? Buffer.from(entry.bytes) : undefined,
    ),
    bulk.results.map((entry) =>
      entry.status === "read" ? Buffer.from(entry.bytes) : undefined,
    ),
  );
  assert.equal(
    resumedPaths.some((filePath) => basename(filePath).startsWith("missing-")),
    false,
  );
  assert.deepEqual(
    resumedPaths.map((filePath) => basename(filePath)),
    ["a.txt", "b.bin", "c.txt", "d.txt", "e.txt", "later.txt"],
  );
});

test("failed read midway through the second batch yields no partial results from that batch", async (t) => {
  const cacheRoot = await setupCache(t);
  const fixture = makeSnapshot("skills/midway", {
    "one.txt": "1",
    "two.txt": "2",
    "three.txt": "3",
    "four.txt": "4",
  });
  await cacheSkillFolder({
    repository: fixture.repository,
    folder: fixture.folder,
    commit: fixture.commit,
    cacheRoot,
    readSnapshot: async () => fixture,
  });

  const requests = [
    {
      repository,
      folder: fixture.folder,
      commit: fixture.commit,
      files: ["one.txt", "two.txt", "three.txt", "four.txt"],
    },
    {
      repository,
      folder: "skills/never-reached",
      commit: "b".repeat(40),
      files: ["untouched.txt"],
    },
  ];

  const readNames = [];
  const yielded = [];
  let laterQueried = false;

  await assert.rejects(async () => {
    for await (const result of streamOfflineSkillFolderFiles(
      {
        cacheRoot,
        requests,
        readSnapshotOnMiss: async () => {
          laterQueried = true;
          throw new Error("later request must stay untouched");
        },
        readCachedFile: async (filePath) => {
          const name = basename(filePath);
          readNames.push(name);
          if (name === "four.txt") {
            throw new Error("mid-batch disk error");
          }
          return readFile(filePath);
        },
      },
      2,
    )) {
      yielded.push(result);
    }
  }, /mid-batch disk error/);

  // Batch 1 yielded completely; batch 2 read "three.txt" then threw on "four.txt",
  // so neither "three.txt" nor "four.txt" was yielded.
  assert.deepEqual(
    yielded.map((item) => item.path),
    ["one.txt", "two.txt"],
  );
  assert.deepEqual(readNames, ["one.txt", "two.txt", "three.txt", "four.txt"]);
  assert.equal(laterQueried, false);
});

test("returns independent byte copies when readCachedFile returns a shared buffer", async (t) => {
  const cacheRoot = await setupCache(t);
  const fixture = makeSnapshot("skills/copies", {
    "dup.txt": "payload",
  });
  await cacheSkillFolder({
    repository: fixture.repository,
    folder: fixture.folder,
    commit: fixture.commit,
    cacheRoot,
    readSnapshot: async () => fixture,
  });

  const shared = Buffer.from("payload");
  const results = [];
  for await (const result of streamOfflineSkillFolderFiles(
    {
      cacheRoot,
      requests: [
        {
          repository,
          folder: fixture.folder,
          commit: fixture.commit,
          files: ["dup.txt", "dup.txt"],
        },
      ],
      readSnapshotOnMiss: async () => {
        throw new Error("unexpected miss");
      },
      readCachedFile: async () => shared,
    },
    1,
  )) {
    results.push(result);
  }

  assert.equal(results.length, 2);
  assert.notEqual(results[0].bytes, results[1].bytes);
  assert.notEqual(results[0].bytes.buffer, shared.buffer);
  results[0].bytes[0] = 0;
  assert.equal(Buffer.from(results[1].bytes).toString("utf8"), "payload");
  assert.equal(shared.toString("utf8"), "payload");
});

test("preserves default filesystem reads and bounded lookahead when readCachedFile is omitted", async (t) => {
  const cacheRoot = await setupCache(t);
  const fixture = makeSnapshot("skills/default-read", {
    "0.txt": "zero",
    "1.txt": "one",
    "2.txt": "two",
    "3.txt": "three",
  });
  await cacheSkillFolder({
    repository: fixture.repository,
    folder: fixture.folder,
    commit: fixture.commit,
    cacheRoot,
    readSnapshot: async () => fixture,
  });

  const readNames = [];
  const iterator = streamOfflineSkillFolderFiles(
    {
      cacheRoot,
      requests: [
        {
          repository,
          folder: fixture.folder,
          commit: fixture.commit,
          files: ["0.txt", "1.txt", "2.txt", "3.txt"],
        },
      ],
      readSnapshotOnMiss: async () => {
        throw new Error("unexpected miss");
      },
      readCachedFile: async (filePath) => {
        readNames.push(basename(filePath));
        return readFile(filePath);
      },
    },
    2,
  );

  assert.equal((await iterator.next()).value.path, "0.txt");
  assert.deepEqual(readNames, ["0.txt", "1.txt"]);
  assert.equal((await iterator.next()).value.path, "1.txt");
  assert.deepEqual(readNames, ["0.txt", "1.txt"]);
  await iterator.return();
  assert.deepEqual(readNames, ["0.txt", "1.txt"]);

  const defaultResults = [];
  for await (const result of streamOfflineSkillFolderFiles(
    {
      cacheRoot,
      requests: [
        {
          repository,
          folder: fixture.folder,
          commit: fixture.commit,
          files: ["0.txt", "missing.txt", "3.txt"],
        },
      ],
      readSnapshotOnMiss: async () => {
        throw new Error("unexpected miss");
      },
    },
    2,
  )) {
    defaultResults.push(result);
  }
  assert.deepEqual(
    defaultResults.map((item) => [
      item.path,
      item.status,
      item.status === "read" ? Buffer.from(item.bytes).toString("utf8") : null,
    ]),
    [
      ["0.txt", "read", "zero"],
      ["missing.txt", "missing-file", null],
      ["3.txt", "read", "three"],
    ],
  );
});
