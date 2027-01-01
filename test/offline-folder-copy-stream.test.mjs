import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";
import { streamOfflineSkillFolderFiles } from "../packages/core/src/offline-folder-copy-stream.ts";

const repository = "example-org/stream-fixture";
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

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), "offline-copy-stream-"));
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

test("matches bulk copy across overlapping paths, binary files, revisions and misses", async (t) => {
  const cacheRoot = await setup(t);
  const binary = Buffer.from([0, 255, 1, 128, 42]);
  const first = snapshot("skills/demo", {
    "a.txt": "alpha",
    "bin.dat": binary,
    "nested/z": "z",
  });
  const second = snapshot(
    "skills/demo",
    { "a.txt": "revised", "bin.dat": Buffer.from([9, 8]) },
    "v2",
  );
  const absent = { repository, folder: "skills/demo", commit: "b".repeat(40) };
  const requests = [
    {
      repository,
      folder: first.folder,
      commit: first.commit,
      files: ["a.txt", "bin.dat", "missing", "a.txt"],
    },
    {
      repository,
      folder: second.folder,
      commit: second.commit,
      files: ["a.txt", "bin.dat"],
    },
    { ...absent, files: ["a.txt", "missing"] },
  ];
  const readSnapshotOnMiss = async (identity) => {
    const found = [first, second].find(
      (item) => item.commit === identity.commit,
    );
    if (!found) throw new Error("no cached source for pin");
    return found;
  };
  const bulk = await copyOfflineSkillFolderFiles({
    cacheRoot,
    requests,
    readSnapshotOnMiss,
  });
  const streamed = [];
  for await (const result of streamOfflineSkillFolderFiles(
    { cacheRoot, requests, readSnapshotOnMiss },
    2,
  ))
    streamed.push(result);
  assert.deepEqual(metadata(streamed), metadata(bulk.results));
  assert.deepEqual(
    streamed.map((result) => result.status),
    [
      "read",
      "read",
      "missing-file",
      "read",
      "read",
      "read",
      "missing-pin",
      "missing-pin",
    ],
  );
  assert.deepEqual(Buffer.from(streamed[1].bytes), binary);
  assert.deepEqual(Buffer.from(streamed[4].bytes), Buffer.from("revised"));
});

test("early return does not read the next batch or resolve later pins", async (t) => {
  const cacheRoot = await setup(t);
  const fixture = snapshot("skills/early", {
    0: "zero",
    1: "one",
    2: "two",
    3: "three",
  });
  const missing = {
    repository,
    folder: "skills/missing",
    commit: "c".repeat(40),
  };
  let calls = 0;
  const iterator = streamOfflineSkillFolderFiles(
    {
      cacheRoot,
      requests: [
        {
          repository,
          folder: fixture.folder,
          commit: fixture.commit,
          files: ["0", "1", "2", "3"],
        },
        { ...missing, files: ["never"] },
      ],
      readSnapshotOnMiss: async () => {
        calls += 1;
        return fixture;
      },
    },
    2,
  );
  assert.equal((await iterator.next()).value.path, "0");
  await iterator.return();
  assert.equal(calls, 1);
});

test("consumer errors stop iteration before later requests are read", async (t) => {
  const cacheRoot = await setup(t);
  const fixture = snapshot("skills/error", { first: "ok" });
  let calls = 0;
  await assert.rejects(async () => {
    for await (const result of streamOfflineSkillFolderFiles({
      cacheRoot,
      requests: [
        {
          repository,
          folder: fixture.folder,
          commit: fixture.commit,
          files: ["first"],
        },
        {
          repository,
          folder: "skills/later",
          commit: "d".repeat(40),
          files: ["later"],
        },
      ],
      readSnapshotOnMiss: async (identity) => {
        calls += 1;
        if (identity.folder === fixture.folder) return fixture;
        throw new Error("later source must not be queried");
      },
    })) {
      assert.equal(result.path, "first");
      throw new Error("consumer failed");
    }
  }, /consumer failed/);
  assert.equal(calls, 1);
});

test("a failed source lookup is attempted once per request, not per file", async (t) => {
  const cacheRoot = await setup(t);
  let calls = 0;
  const values = [];
  for await (const result of streamOfflineSkillFolderFiles(
    {
      cacheRoot,
      requests: [
        {
          repository,
          folder: "skills/absent",
          commit: "e".repeat(40),
          files: ["a", "b", "c"],
        },
      ],
      readSnapshotOnMiss: async () => {
        calls += 1;
        throw new Error("offline");
      },
    },
    1,
  ))
    values.push(result);
  assert.equal(calls, 1);
  assert.deepEqual(
    values.map(({ status, fileIndex }) => [status, fileIndex]),
    [
      ["missing-pin", 0],
      ["missing-pin", 1],
      ["missing-pin", 2],
    ],
  );
});
