import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { streamOfflineSkillFolderFiles } from "../packages/core/src/offline-folder-copy-stream.ts";

const repository = "example-org/stream-freeze-fixture";
const folder = "skills/freeze";

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");
}

function snapshot(files, marker = "v1") {
  const entries = Object.entries({ "SKILL.md": "fixture skill", ...files }).map(
    ([path, value]) => ({
      path,
      kind: "file",
      executable: false,
      bytes: Buffer.isBuffer(value) ? value : Buffer.from(value),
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

async function setup(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "offline-stream-freeze-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot);
  return cacheRoot;
}

const summarize = (results) =>
  results.map(({ requestIndex, fileIndex, identity, path, status, bytes }) => ({
    requestIndex,
    fileIndex,
    identity,
    path,
    status,
    ...(bytes ? { bytes: Buffer.from(bytes) } : {}),
  }));

test("keeps original file order, positions, duplicates, identity and bytes when caller mutates selection between batches", async (t) => {
  const cacheRoot = await setup(t);
  const binary = Buffer.from([0, 255, 17, 128, 42]);
  const first = snapshot(
    {
      "a.txt": "alpha",
      "nested/bin.dat": binary,
      "b.txt": "beta",
    },
    "v1",
  );
  const second = snapshot(
    {
      "later.txt": "second commit",
    },
    "v2",
  );
  assert.notEqual(first.commit, second.commit);

  const expectedFirstIdentity = {
    repository,
    folder,
    commit: first.commit,
  };
  const expectedSecondIdentity = {
    repository,
    folder,
    commit: second.commit,
  };
  const expected = [
    {
      requestIndex: 0,
      fileIndex: 0,
      identity: expectedFirstIdentity,
      path: "a.txt",
      status: "read",
      bytes: Buffer.from("alpha"),
    },
    {
      requestIndex: 0,
      fileIndex: 1,
      identity: expectedFirstIdentity,
      path: "nested/bin.dat",
      status: "read",
      bytes: binary,
    },
    {
      requestIndex: 0,
      fileIndex: 2,
      identity: expectedFirstIdentity,
      path: "a.txt",
      status: "read",
      bytes: Buffer.from("alpha"),
    },
    {
      requestIndex: 0,
      fileIndex: 3,
      identity: expectedFirstIdentity,
      path: "missing.txt",
      status: "missing-file",
    },
    {
      requestIndex: 0,
      fileIndex: 4,
      identity: expectedFirstIdentity,
      path: "b.txt",
      status: "read",
      bytes: Buffer.from("beta"),
    },
    {
      requestIndex: 1,
      fileIndex: 0,
      identity: expectedSecondIdentity,
      path: "later.txt",
      status: "read",
      bytes: Buffer.from("second commit"),
    },
  ];

  const snapshots = new Map([
    [first.commit, first],
    [second.commit, second],
  ]);

  const coldCalls = [];
  const coldFiles = [
    "a.txt",
    "nested/bin.dat",
    "a.txt",
    "missing.txt",
    "b.txt",
  ];
  const coldRequest = {
    repository,
    folder,
    commit: first.commit,
    files: coldFiles,
  };
  const coldIterator = streamOfflineSkillFolderFiles(
    {
      cacheRoot,
      requests: [
        coldRequest,
        {
          repository,
          folder,
          commit: second.commit,
          files: ["later.txt"],
        },
      ],
      readSnapshotOnMiss: async (identity) => {
        coldCalls.push(identity.commit);
        const found = snapshots.get(identity.commit);
        if (!found) throw new Error("unexpected commit lookup");
        return found;
      },
    },
    1,
  );

  const coldResults = [];
  const firstBatch = await coldIterator.next();
  assert.equal(firstBatch.done, false);
  coldResults.push(firstBatch.value);

  // Later pin must remain lazy while consuming the first request.
  assert.deepEqual(coldCalls, [first.commit]);

  // Reorder and shorten the caller's selection array and mutate identity fields.
  coldFiles.reverse();
  coldFiles.length = 2;
  coldRequest.repository = "mutated/repo";
  coldRequest.folder = "skills/mutated";
  coldRequest.commit = "f".repeat(40);

  for await (const item of coldIterator) {
    coldResults.push(item);
  }
  assert.deepEqual(coldCalls, [first.commit, second.commit]);
  assert.deepEqual(summarize(coldResults), expected);

  // Repeat from warm cache with a reader that fails on contact.
  let warmCalls = 0;
  const warmFiles = [
    "a.txt",
    "nested/bin.dat",
    "a.txt",
    "missing.txt",
    "b.txt",
  ];
  const warmRequest = {
    repository,
    folder,
    commit: first.commit,
    files: warmFiles,
  };
  const warmIterator = streamOfflineSkillFolderFiles(
    {
      cacheRoot,
      requests: [
        warmRequest,
        {
          repository,
          folder,
          commit: second.commit,
          files: ["later.txt"],
        },
      ],
      readSnapshotOnMiss: async () => {
        warmCalls += 1;
        throw new Error("warm cache must not consult source reader");
      },
    },
    1,
  );

  const warmResults = [];
  const warmFirst = await warmIterator.next();
  assert.equal(warmFirst.done, false);
  warmResults.push(warmFirst.value);

  warmFiles.reverse();
  warmFiles.length = 2;
  warmRequest.repository = "mutated/repo";
  warmRequest.folder = "skills/mutated";
  warmRequest.commit = "e".repeat(40);

  for await (const item of warmIterator) {
    warmResults.push(item);
  }
  assert.equal(warmCalls, 0);
  assert.deepEqual(summarize(warmResults), expected);
});

test("preserves early return without resolving later pins after selection mutation", async (t) => {
  const cacheRoot = await setup(t);
  const first = snapshot(
    {
      "a.txt": "alpha",
      "b.txt": "beta",
    },
    "early",
  );
  const calls = [];
  const files = ["a.txt", "b.txt"];
  const iterator = streamOfflineSkillFolderFiles(
    {
      cacheRoot,
      requests: [
        { repository, folder, commit: first.commit, files },
        {
          repository,
          folder: "skills/never",
          commit: "d".repeat(40),
          files: ["never.txt"],
        },
      ],
      readSnapshotOnMiss: async (identity) => {
        calls.push(identity.commit);
        if (identity.commit !== first.commit) {
          throw new Error("later pin must not be resolved");
        }
        return first;
      },
    },
    1,
  );

  const head = await iterator.next();
  assert.equal(head.done, false);
  assert.equal(head.value.path, "a.txt");
  assert.equal(head.value.fileIndex, 0);
  assert.deepEqual(Buffer.from(head.value.bytes), Buffer.from("alpha"));

  files.reverse();
  files.length = 1;

  const returned = await iterator.return();
  assert.equal(returned.done, true);
  assert.deepEqual(calls, [first.commit]);
});
