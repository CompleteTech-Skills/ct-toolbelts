import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";
import { streamOfflineSkillFolderFiles } from "../packages/core/src/offline-folder-copy-stream.ts";

const repository = "example-org/large-stream-fixture";

const objectId = (type, body) =>
  createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");

function snapshot(folder, files, marker = "v1") {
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
        .sort(([a], [b]) => a.localeCompare(b))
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

function buildFiles(count, prefix) {
  const files = {};
  for (let i = 0; i < count; i += 1) {
    const name = `f-${String(i).padStart(4, "0")}.txt`;
    files[name] = `${prefix}:${i}`;
  }
  return files;
}

async function setup(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "stream-large-pin-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot);
  return cacheRoot;
}

function snapshotResults(results) {
  return results.map((result) => {
    const base = {
      requestIndex: result.requestIndex,
      fileIndex: result.fileIndex,
      identity: result.identity,
      path: result.path,
      status: result.status,
    };
    if (result.status === "read") {
      return { ...base, bytes: Buffer.from(result.bytes) };
    }
    return base;
  });
}

function sameValueZero(a, b) {
  return a === b || (Number.isNaN(a) && Number.isNaN(b));
}

async function measureMembership(fn) {
  const originalIncludes = Array.prototype.includes;
  const originalHas = Set.prototype.has;
  const counts = {
    arrayIncludesCalls: 0,
    arrayIncludesComparisons: 0,
    setHasCalls: 0,
  };

  Array.prototype.includes = function patchedIncludes(
    searchElement,
    fromIndex,
  ) {
    counts.arrayIncludesCalls += 1;
    const len = this.length >>> 0;
    if (len === 0) return false;
    let n = Number(fromIndex) || 0;
    if (n === Infinity) return false;
    if (n < 0) n = Math.max(len + n, 0);
    for (let k = n; k < len; k += 1) {
      counts.arrayIncludesComparisons += 1;
      if (sameValueZero(this[k], searchElement)) return true;
    }
    return false;
  };

  Set.prototype.has = function patchedHas(value) {
    counts.setHasCalls += 1;
    return originalHas.call(this, value);
  };

  try {
    const result = await fn();
    return { result, counts };
  } finally {
    Array.prototype.includes = originalIncludes;
    Set.prototype.has = originalHas;
  }
}

test("matches bulk copy for large selections with late hits, misses, duplicates, and a second commit", async (t) => {
  const bulkCache = await setup(t);
  const streamCache = await setup(t);

  const fileCount = 240;
  const firstFiles = buildFiles(fileCount, "v1");
  const secondFiles = buildFiles(fileCount, "v2");
  const first = snapshot("skills/large", firstFiles, "v1");
  const second = snapshot("skills/large", secondFiles, "v2");
  const absent = {
    repository,
    folder: "skills/large",
    commit: "a".repeat(40),
  };

  const lateHits = [];
  for (let i = fileCount - 1; i >= fileCount - 50; i -= 1) {
    lateHits.push(`f-${String(i).padStart(4, "0")}.txt`);
  }
  const misses = Array.from(
    { length: 25 },
    (_, i) => `missing-${String(i).padStart(3, "0")}.txt`,
  );
  const duplicates = [
    lateHits[0],
    lateHits[1],
    misses[0],
    lateHits[lateHits.length - 1],
    misses[misses.length - 1],
  ];

  const requests = [
    {
      repository,
      folder: first.folder,
      commit: first.commit,
      files: [...lateHits, ...misses, ...duplicates],
    },
    {
      repository,
      folder: second.folder,
      commit: second.commit,
      files: [...lateHits.slice(0, 30), ...misses.slice(0, 10), ...duplicates],
    },
    {
      ...absent,
      files: [lateHits[0], misses[0]],
    },
  ];

  const readSnapshotOnMiss = async (identity) => {
    const found = [first, second].find(
      (item) => item.commit === identity.commit,
    );
    if (!found) throw new Error("missing pin");
    return found;
  };

  const bulk = await copyOfflineSkillFolderFiles({
    cacheRoot: bulkCache,
    requests,
    readSnapshotOnMiss,
  });

  const streamed = [];
  for await (const item of streamOfflineSkillFolderFiles(
    {
      cacheRoot: streamCache,
      requests,
      readSnapshotOnMiss,
    },
    16,
  )) {
    streamed.push(item);
  }

  assert.deepEqual(snapshotResults(streamed), snapshotResults(bulk.results));

  const firstLateRead = streamed.find(
    (item) => item.requestIndex === 0 && item.path === lateHits[0],
  );
  const secondLateRead = streamed.find(
    (item) => item.requestIndex === 1 && item.path === lateHits[0],
  );
  assert.equal(firstLateRead?.status, "read");
  assert.equal(secondLateRead?.status, "read");
  assert.equal(Buffer.from(firstLateRead.bytes).toString("utf8"), "v1:239");
  assert.equal(Buffer.from(secondLateRead.bytes).toString("utf8"), "v2:239");
});

test("uses linear membership lookups instead of scanning cached.files per path", async (t) => {
  const cacheRoot = await setup(t);
  const fileCount = 240;
  const fixture = snapshot("skills/linear", buildFiles(fileCount, "v1"), "v1");

  const warmReader = async () => fixture;
  // Warm the cache once before measuring lookup work on repeated selections.
  await copyOfflineSkillFolderFiles({
    cacheRoot,
    requests: [
      {
        repository,
        folder: fixture.folder,
        commit: fixture.commit,
        files: ["SKILL.md"],
      },
    ],
    readSnapshotOnMiss: warmReader,
  });

  const makeSelection = (hitCount, missCount) => {
    const paths = [];
    for (let i = 0; i < hitCount; i += 1) {
      const idx = fileCount - 1 - (i % 40);
      paths.push(`f-${String(idx).padStart(4, "0")}.txt`);
    }
    for (let i = 0; i < missCount; i += 1) {
      paths.push(`absent-${String(i).padStart(4, "0")}.txt`);
    }
    return paths;
  };

  const singleSelection = ["SKILL.md"];
  const smallSelection = makeSelection(60, 20);
  const largeSelection = makeSelection(120, 40);

  let sourceReads = 0;
  const noReadExpected = async () => {
    sourceReads += 1;
    throw new Error("cache should already contain fixture");
  };

  const runSelection = (files) =>
    measureMembership(async () => {
      const out = [];
      for await (const item of streamOfflineSkillFolderFiles(
        {
          cacheRoot,
          requests: [
            {
              repository,
              folder: fixture.folder,
              commit: fixture.commit,
              files,
            },
          ],
          readSnapshotOnMiss: noReadExpected,
        },
        16,
      )) {
        out.push(item);
      }
      return out;
    });

  const baseline = await runSelection(singleSelection);
  const small = await runSelection(smallSelection);
  const large = await runSelection(largeSelection);

  assert.equal(sourceReads, 0);
  assert.equal(baseline.result.length, singleSelection.length);
  assert.equal(small.result.length, smallSelection.length);
  assert.equal(large.result.length, largeSelection.length);

  assert.equal(baseline.counts.arrayIncludesCalls, 0);
  assert.equal(baseline.counts.arrayIncludesComparisons, 0);
  assert.equal(small.counts.arrayIncludesCalls, 0);
  assert.equal(small.counts.arrayIncludesComparisons, 0);
  assert.equal(large.counts.arrayIncludesCalls, 0);
  assert.equal(large.counts.arrayIncludesComparisons, 0);

  const smallAddedLookups =
    small.counts.setHasCalls - baseline.counts.setHasCalls;
  const largeAddedLookups =
    large.counts.setHasCalls - baseline.counts.setHasCalls;
  assert.equal(
    smallAddedLookups,
    smallSelection.length - singleSelection.length,
  );
  assert.equal(
    largeAddedLookups,
    largeSelection.length - singleSelection.length,
  );
  assert.equal(
    large.counts.setHasCalls - small.counts.setHasCalls,
    largeSelection.length - smallSelection.length,
  );
});

test("indexes exact file names without case folding", async (t) => {
  const cacheRoot = await setup(t);
  const fixture = snapshot("skills/exact", {
    "f-0001.txt": "lower",
    "nested/entry.txt": "nested",
  });

  const out = [];
  for await (const item of streamOfflineSkillFolderFiles(
    {
      cacheRoot,
      requests: [
        {
          repository,
          folder: fixture.folder,
          commit: fixture.commit,
          files: ["f-0001.txt", "F-0001.txt", "nested/Entry.txt"],
        },
      ],
      readSnapshotOnMiss: async () => fixture,
    },
    2,
  )) {
    out.push(item);
  }

  assert.deepEqual(
    out.map((item) => [item.path, item.status]),
    [
      ["f-0001.txt", "read"],
      ["F-0001.txt", "missing-file"],
      ["nested/Entry.txt", "missing-file"],
    ],
  );
});

test("early consumer exit stops before resolving later pins", async (t) => {
  const cacheRoot = await setup(t);
  const first = snapshot("skills/early", buildFiles(80, "v1"), "v1");
  const second = snapshot("skills/later", buildFiles(80, "v2"), "v2");

  let calls = 0;
  const requestedCommits = [];
  const iterator = streamOfflineSkillFolderFiles(
    {
      cacheRoot,
      requests: [
        {
          repository,
          folder: first.folder,
          commit: first.commit,
          files: Array.from(
            { length: 60 },
            (_, i) => `f-${String(79 - i).padStart(4, "0")}.txt`,
          ),
        },
        {
          repository,
          folder: second.folder,
          commit: second.commit,
          files: ["f-0079.txt"],
        },
      ],
      readSnapshotOnMiss: async (identity) => {
        calls += 1;
        requestedCommits.push(identity.commit);
        if (identity.commit === first.commit) return first;
        throw new Error("later pin must not be resolved");
      },
    },
    16,
  );

  const firstItem = await iterator.next();
  assert.equal(firstItem.done, false);
  assert.equal(firstItem.value.status, "read");
  assert.equal(firstItem.value.path, "f-0079.txt");
  await iterator.return();

  assert.equal(calls, 1);
  assert.deepEqual(requestedCommits, [first.commit]);
});
