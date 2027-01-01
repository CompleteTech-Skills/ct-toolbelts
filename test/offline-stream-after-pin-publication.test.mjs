import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";
import { streamOfflineSkillFolderFiles } from "../packages/core/src/offline-folder-copy-stream.ts";

const repository = "example-org/offline-publication-fixture";
const folder = "skills/sample";
const author = "Fixture <fixture@example.invalid> 1700000000 +0000";

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");
}

function makeSnapshot(message, files) {
  const entries = Object.entries({
    "SKILL.md": Buffer.from(`fixture ${message}\n`),
    ...files,
  })
    .map(([path, bytes]) => ({ path, bytes: Buffer.from(bytes) }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const root = new Map();
  for (const entry of entries) {
    let directory = root;
    const segments = `${folder}/${entry.path}`.split("/");
    for (const segment of segments.slice(0, -1)) {
      if (!directory.has(segment)) directory.set(segment, new Map());
      directory = directory.get(segment);
    }
    directory.set(segments.at(-1), entry.bytes);
  }
  const trees = {};
  function writeTree(directory) {
    const body = Buffer.concat(
      [...directory]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .flatMap(([name, value]) => {
          const isDirectory = value instanceof Map;
          const id = isDirectory ? writeTree(value) : objectId("blob", value);
          return [
            Buffer.from(`${isDirectory ? "40000" : "100644"} ${name}\0`),
            Buffer.from(id, "hex"),
          ];
        }),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  }
  const tree = writeTree(root);
  const commitBody = Buffer.from(
    `tree ${tree}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );
  const commit = objectId("commit", commitBody);
  return {
    repository,
    folder,
    commit,
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: entries.map(({ path, bytes }) => ({
      path,
      kind: "file",
      executable: false,
      bytes: new Uint8Array(bytes),
    })),
  };
}

function shape(results) {
  return results.map(
    ({ requestIndex, fileIndex, identity, path, status, bytes }) => ({
      requestIndex,
      fileIndex,
      identity,
      path,
      status,
      ...(bytes !== undefined ? { bytes: Buffer.from(bytes) } : {}),
    }),
  );
}

async function assertFiles(cacheRoot, cached, snapshot) {
  assert.deepEqual(
    cached.files,
    snapshot.entries.map(({ path }) => path).sort(),
  );
  for (const { path, bytes } of snapshot.entries) {
    assert.deepEqual(
      await readFile(join(cached.path, ...path.split("/"))),
      Buffer.from(bytes),
    );
  }
  assert.equal(cacheRoot, await realpath(cacheRoot));
}

test("a later request sees a pin published while a stream is paused, and reopen matches bulk", async (t) => {
  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "offline-publication-")),
  );
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));

  const first = makeSnapshot("revision one", {
    "nested/value.bin": Buffer.from([0, 255, 1, 128]),
    "nested/empty.dat": Buffer.alloc(0),
    "only-v1.txt": Buffer.from("first revision only"),
  });
  const second = makeSnapshot("revision two", {
    "nested/value.bin": Buffer.from([9, 0, 200, 7]),
    "nested/empty.dat": Buffer.alloc(0),
    "only-v2.txt": Buffer.from("second revision only"),
  });
  assert.notEqual(first.commit, second.commit);

  const supplied = [];
  const snapshots = new Map([
    [first.commit, first],
    [second.commit, second],
  ]);
  const readSnapshotOnMiss = async (identity) => {
    supplied.push(identity.commit);
    const result = snapshots.get(identity.commit);
    if (!result) throw new Error("unknown synthetic revision");
    return result;
  };
  const firstPin = await cacheSkillFolder({
    repository,
    folder,
    commit: first.commit,
    cacheRoot,
    readSnapshot: (identity) => readSnapshotOnMiss(identity),
  });
  await assertFiles(cacheRoot, firstPin, first);
  assert.deepEqual(supplied, [first.commit]);

  const requests = [
    {
      repository,
      folder,
      commit: first.commit,
      files: ["nested/value.bin", "nested/empty.dat", "only-v1.txt"],
    },
    {
      repository,
      folder,
      commit: second.commit,
      files: [
        "nested/value.bin",
        "nested/empty.dat",
        "only-v2.txt",
        "only-v1.txt",
        "nested/value.bin",
      ],
    },
    {
      repository,
      folder,
      commit: first.commit,
      files: ["nested/value.bin", "nested/empty.dat"],
    },
  ];
  const streamSupplierCalls = [];
  const iterator = streamOfflineSkillFolderFiles(
    {
      cacheRoot,
      requests,
      readSnapshotOnMiss: async (identity) => {
        streamSupplierCalls.push(identity.commit);
        const result = snapshots.get(identity.commit);
        if (!result) throw new Error("unknown synthetic revision");
        return result;
      },
    },
    2,
  );

  const firstBatch = [await iterator.next(), await iterator.next()];
  assert.deepEqual(
    firstBatch.map(({ value }) => [value.path, value.status]),
    [
      ["nested/value.bin", "read"],
      ["nested/empty.dat", "read"],
    ],
  );
  assert.deepEqual(
    Buffer.from(firstBatch[0].value.bytes),
    Buffer.from([0, 255, 1, 128]),
  );
  assert.deepEqual(Buffer.from(firstBatch[1].value.bytes), Buffer.alloc(0));
  const earlierResults = firstBatch.map(({ value }) => ({
    ...value,
    bytes: new Uint8Array(value.bytes),
  }));

  const secondPin = await cacheSkillFolder({
    repository,
    folder,
    commit: second.commit,
    cacheRoot,
    readSnapshot: (identity) => readSnapshotOnMiss(identity),
  });
  await assertFiles(cacheRoot, secondPin, second);
  assert.deepEqual(supplied, [first.commit, second.commit]);

  const streamed = [...earlierResults];
  for (;;) {
    const next = await iterator.next();
    if (next.done) break;
    streamed.push(next.value);
  }
  assert.deepEqual(streamSupplierCalls, []);
  assert.deepEqual(shape(streamed.slice(0, 2)), shape(earlierResults));

  const warmRead = async () => {
    throw new Error("warm exact pin consulted snapshot supplier");
  };
  const reopened = [];
  for await (const result of streamOfflineSkillFolderFiles(
    { cacheRoot, requests, readSnapshotOnMiss: warmRead },
    2,
  )) {
    reopened.push(result);
  }
  const bulk = await copyOfflineSkillFolderFiles({
    cacheRoot,
    requests,
    readSnapshotOnMiss: warmRead,
  });
  assert.deepEqual(shape(reopened), shape(bulk.results));
  assert.deepEqual(shape(streamed), shape(reopened));
  for (const result of reopened) {
    if (result.status !== "read") continue;
    const request = requests[result.requestIndex];
    const fixture = snapshots.get(request.commit);
    const expected = fixture.entries.find(
      (entry) => entry.path === result.path,
    );
    assert.ok(expected, `fixture contains ${request.commit}:${result.path}`);
    assert.deepEqual(Buffer.from(result.bytes), Buffer.from(expected.bytes));
  }
  assert.deepEqual(
    streamed.map(({ status }) => status),
    [
      "read",
      "read",
      "read",
      "read",
      "read",
      "read",
      "missing-file",
      "read",
      "read",
      "read",
    ],
  );
  assert.deepEqual(Buffer.from(streamed[3].bytes), Buffer.from([9, 0, 200, 7]));
  assert.deepEqual(Buffer.from(streamed[4].bytes), Buffer.alloc(0));
  assert.deepEqual(Buffer.from(streamed[7].bytes), Buffer.from([9, 0, 200, 7]));
  assert.deepEqual(
    Buffer.from(streamed[8].bytes),
    Buffer.from([0, 255, 1, 128]),
  );
  assert.deepEqual(Buffer.from(streamed[9].bytes), Buffer.alloc(0));
});
