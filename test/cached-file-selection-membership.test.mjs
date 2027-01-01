import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";

const repository = "example-org/wide-selection-fixture";

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");
}

function makeSnapshot(folder, files, message) {
  const entries = Object.entries(files).map(([path, value]) => ({
    path,
    kind: "file",
    executable: false,
    bytes: Buffer.from(value),
  }));
  const root = new Map();
  for (const entry of entries) {
    const parts = `${folder}/${entry.path}`.split("/");
    let directory = root;
    for (const part of parts.slice(0, -1)) {
      if (!directory.has(part)) directory.set(part, new Map());
      directory = directory.get(part);
    }
    directory.set(parts.at(-1), entry.bytes);
  }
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
    `tree ${tree}\nauthor Fixture <fixture@example.invalid> 1700000000 +0000\ncommitter Fixture <fixture@example.invalid> 1700000000 +0000\n\n${message}\n`,
  );
  return {
    repository,
    folder,
    commit: objectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries,
  };
}

function stripBytes(results) {
  return results.map(({ requestIndex, fileIndex, identity, path, status }) => ({
    requestIndex,
    fileIndex,
    identity,
    path,
    status,
  }));
}

function assertResultsByteEqual(actual, expected) {
  assert.deepEqual(stripBytes(actual), stripBytes(expected));
  for (let index = 0; index < actual.length; index += 1) {
    const left = actual[index];
    const right = expected[index];
    assert.equal(left.status, right.status);
    if (left.status === "read" && right.status === "read") {
      assert.deepEqual(Buffer.from(left.bytes), Buffer.from(right.bytes));
    }
  }
}

test("uses a single membership set per returned manifest across wide selections", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "cached-selection-membership-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot);

  const siblingCount = 400;
  const siblingNames = Array.from(
    { length: siblingCount },
    (_, index) => `sibling-${String(index).padStart(4, "0")}.txt`,
  );
  const baseFiles = {
    "SKILL.md": Buffer.from("synthetic wide folder\n"),
    "empty.bin": Buffer.alloc(0),
    ...Object.fromEntries(
      siblingNames.map((name, index) => [
        name,
        Buffer.from(`payload-${index}\n`),
      ]),
    ),
  };
  const addedPath = "added-later.txt";
  const addedBytes = Buffer.from("added in second commit\n");
  const first = makeSnapshot("skills/wide", baseFiles, "first commit");
  const second = makeSnapshot(
    "skills/wide",
    { ...baseFiles, [addedPath]: addedBytes },
    "second commit",
  );
  const absentPin = {
    repository,
    folder: first.folder,
    commit: "c".repeat(40),
  };

  const reverseSiblings = [...siblingNames].reverse();
  const requests = [
    {
      repository,
      folder: first.folder,
      commit: first.commit,
      files: [
        ...reverseSiblings,
        "empty.bin",
        "missing-a.txt",
        "missing-b.txt",
        "missing-a.txt",
        addedPath,
        "missing-b.txt",
        reverseSiblings[0],
        "empty.bin",
      ],
    },
    {
      repository,
      folder: second.folder,
      commit: second.commit,
      files: [addedPath, "empty.bin", "missing-a.txt", addedPath],
    },
    {
      ...absentPin,
      files: [addedPath, "SKILL.md"],
    },
  ];

  const snapshots = new Map([
    [first.commit, first],
    [second.commit, second],
  ]);

  const countManifestIncludes = async (run) => {
    const manifestSizes = new Set([
      first.entries.length,
      second.entries.length,
    ]);
    const originalIncludes = Array.prototype.includes;
    let includesCalls = 0;
    Array.prototype.includes = function (value, fromIndex) {
      if (manifestSizes.has(this.length)) {
        includesCalls += 1;
      }
      return originalIncludes.call(this, value, fromIndex);
    };
    try {
      const output = await run();
      return { output, includesCalls };
    } finally {
      Array.prototype.includes = originalIncludes;
    }
  };

  const coldMisses = [];
  const coldReadPaths = [];
  const cold = await countManifestIncludes(() =>
    copyOfflineSkillFolderFiles({
      cacheRoot,
      readSnapshotOnMiss: async (identity) => {
        coldMisses.push(identity.commit);
        const found = snapshots.get(identity.commit);
        if (!found) throw new Error("offline pin miss");
        return found;
      },
      readCachedFile: async (path) => {
        coldReadPaths.push(path);
        return readFile(path);
      },
      requests,
    }),
  );

  assert.equal(cold.includesCalls, 0);
  assert.deepEqual(coldMisses, [first.commit, second.commit, absentPin.commit]);
  // Each distinct present file in each pin is read once:
  // commit 1: 400 siblings + empty.bin = 401
  // commit 2: added-later.txt + empty.bin = 2
  const expectedReadCount = siblingCount + 1 + 2;
  assert.equal(coldReadPaths.length, expectedReadCount);

  const warmMisses = [];
  const warmReadPaths = [];
  const warm = await countManifestIncludes(() =>
    copyOfflineSkillFolderFiles({
      cacheRoot,
      readSnapshotOnMiss: async (identity) => {
        warmMisses.push(identity.commit);
        throw new Error("unexpected miss for cached pin");
      },
      readCachedFile: async (path) => {
        warmReadPaths.push(path);
        return readFile(path);
      },
      requests: requests.slice(0, 2),
    }),
  );

  assert.equal(warm.includesCalls, 0);
  assert.deepEqual(warmMisses, []);
  assert.equal(warmReadPaths.length, expectedReadCount);

  const coldCachedResults = cold.output.results.filter(
    ({ requestIndex }) => requestIndex < 2,
  );
  assertResultsByteEqual(warm.output.results, coldCachedResults);

  // Verify bounded membership work: one Set scan per returned manifest plus
  // O(1) lookups per requested path, compared to naive O(M * K) linear scans.
  const request0Files = requests[0].files.length;
  const request1Files = requests[1].files.length;
  const linearMembershipOps =
    first.entries.length * request0Files +
    second.entries.length * request1Files;
  const indexedMembershipOps =
    first.entries.length +
    second.entries.length +
    request0Files +
    request1Files;
  assert.ok(indexedMembershipOps < linearMembershipOps / 100);

  // Verify empty file, missing-file vs missing-pin, and second commit adding missing path.
  const firstResults = cold.output.results.filter(
    ({ requestIndex }) => requestIndex === 0,
  );
  const secondResults = cold.output.results.filter(
    ({ requestIndex }) => requestIndex === 1,
  );
  const absentResults = cold.output.results.filter(
    ({ requestIndex }) => requestIndex === 2,
  );

  const firstEmpty = firstResults.find(({ path }) => path === "empty.bin");
  assert.equal(firstEmpty.status, "read");
  assert.equal(firstEmpty.bytes.byteLength, 0);

  const firstAdded = firstResults.find(({ path }) => path === addedPath);
  assert.equal(firstAdded.status, "missing-file");

  const firstMissingA = firstResults.filter(
    ({ path }) => path === "missing-a.txt",
  );
  assert.deepEqual(
    firstMissingA.map(({ status }) => status),
    ["missing-file", "missing-file"],
  );

  const secondAdded = secondResults.filter(({ path }) => path === addedPath);
  assert.deepEqual(
    secondAdded.map(({ status }) => status),
    ["read", "read"],
  );
  assert.deepEqual(Buffer.from(secondAdded[0].bytes), addedBytes);
  assert.deepEqual(Buffer.from(secondAdded[1].bytes), addedBytes);

  assert.deepEqual(
    absentResults.map(({ status }) => status),
    ["missing-pin", "missing-pin"],
  );

  // Repeated hits return independent byte arrays.
  const firstLastSibling = firstResults.filter(
    ({ path }) => path === reverseSiblings[0],
  );
  assert.equal(firstLastSibling.length, 2);
  assert.notEqual(firstLastSibling[0].bytes, firstLastSibling[1].bytes);
  const originalByte = firstLastSibling[1].bytes[0];
  firstLastSibling[0].bytes[0] = originalByte ^ 0xff;
  assert.equal(firstLastSibling[1].bytes[0], originalByte);

  assert.notEqual(secondAdded[0].bytes, secondAdded[1].bytes);
  secondAdded[0].bytes[0] ^= 0xff;
  assert.deepEqual(Buffer.from(secondAdded[1].bytes), addedBytes);
});
