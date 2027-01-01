import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";
import { streamOfflineSkillFolderFiles } from "../packages/core/src/offline-folder-copy-stream.ts";

const repository = "example-org/interrupted-pin-stream";
const folder = "skills/example";

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");
}

function snapshot(files, marker) {
  const root = new Map();
  let folderDirectory = root;
  for (const segment of folder.split("/")) {
    const next = new Map();
    folderDirectory.set(segment, next);
    folderDirectory = next;
  }
  for (const [path, value] of Object.entries({
    "SKILL.md": "fixture",
    ...files,
  })) {
    const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value);
    let directory = folderDirectory;
    const parts = path.split("/");
    for (const part of parts.slice(0, -1)) {
      if (!directory.has(part)) directory.set(part, new Map());
      directory = directory.get(part);
    }
    directory.set(parts.at(-1), bytes);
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
    `tree ${tree}\nauthor Fixture <fixture@example.invalid> 1700000000 +0000\ncommitter Fixture <fixture@example.invalid> 1700000000 +0000\n\n${marker}\n`,
  );
  const commit = objectId("commit", commitBody);
  return {
    repository,
    folder,
    commit,
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: Object.entries({ "SKILL.md": "fixture", ...files }).map(
      ([path, value]) => ({
        path,
        kind: "file",
        executable: false,
        bytes: Buffer.isBuffer(value) ? value : Buffer.from(value),
      }),
    ),
  };
}

const identity = (revision) => ({
  repository,
  folder,
  commit: revision.commit,
});

const resultShape = (results) =>
  results.map(
    ({ requestIndex, fileIndex, identity: pin, path, status, bytes }) => ({
      requestIndex,
      fileIndex,
      identity: pin,
      path,
      status,
      ...(bytes ? { bytes: Buffer.from(bytes) } : {}),
    }),
  );

test("reopens an interrupted stream after a missing exact pin is added", async (t) => {
  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "interrupted-pin-stream-reopen-")),
  );
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));

  const binaryV1 = Buffer.from([0, 255, 17, 128, 42]);
  const first = snapshot(
    { "same.txt": "revision one", "nested/data.bin": binaryV1 },
    "revision one",
  );
  const binaryV2 = Buffer.from([255, 0, 9, 200, 3, 128]);
  const second = snapshot(
    {
      "same.txt": "revision two",
      "nested/data.bin": binaryV2,
      "new.txt": "added",
    },
    "revision two",
  );
  assert.notEqual(first.commit, second.commit);

  const snapshots = new Map([
    [first.commit, first],
    [second.commit, second],
  ]);
  const sourceReads = [];
  const readSnapshotOnMiss = async (pin) => {
    sourceReads.push(pin.commit);
    const found = snapshots.get(pin.commit);
    if (!found) throw new Error("unexpected synthetic snapshot request");
    return found;
  };

  const interruptedRequest = {
    ...identity(first),
    files: ["same.txt", "nested/data.bin", "not-here.txt"],
  };
  const interrupted = streamOfflineSkillFolderFiles(
    { cacheRoot, requests: [interruptedRequest], readSnapshotOnMiss },
    2,
  );
  const prefix = await interrupted.next();
  assert.equal(prefix.done, false);
  assert.equal(prefix.value.path, "same.txt");
  assert.equal(prefix.value.status, "read");
  assert.deepEqual(
    Buffer.from(prefix.value.bytes),
    Buffer.from("revision one"),
  );
  await interrupted.return();
  assert.deepEqual(sourceReads, [first.commit]);

  const laterRequests = [
    {
      ...identity(first),
      files: ["nested/data.bin", "same.txt", "same.txt", "missing.txt"],
    },
    {
      ...identity(second),
      files: [
        "same.txt",
        "nested/data.bin",
        "same.txt",
        "new.txt",
        "missing.txt",
      ],
    },
  ];
  const fill = await copyOfflineSkillFolderFiles({
    cacheRoot,
    requests: [{ ...identity(second), files: ["same.txt"] }],
    readSnapshotOnMiss,
  });
  assert.equal(fill.results[0].status, "read");
  assert.deepEqual(sourceReads, [first.commit, second.commit]);

  const resumedSourceReads = [];
  const freshReader = async (pin) => {
    resumedSourceReads.push(pin.commit);
    throw new Error("warm exact pin unexpectedly consulted its source");
  };
  const resumed = [];
  for await (const result of streamOfflineSkillFolderFiles(
    { cacheRoot, requests: laterRequests, readSnapshotOnMiss: freshReader },
    2,
  )) {
    resumed.push(result);
  }
  assert.deepEqual(resumedSourceReads, []);

  const bulk = await copyOfflineSkillFolderFiles({
    cacheRoot,
    requests: laterRequests,
    readSnapshotOnMiss: freshReader,
  });
  assert.deepEqual(resumedSourceReads, []);
  assert.deepEqual(resultShape(resumed), resultShape(bulk.results));
  assert.deepEqual(
    resumed.map(({ requestIndex, fileIndex, path, status }) => [
      requestIndex,
      fileIndex,
      path,
      status,
    ]),
    [
      [0, 0, "nested/data.bin", "read"],
      [0, 1, "same.txt", "read"],
      [0, 2, "same.txt", "read"],
      [0, 3, "missing.txt", "missing-file"],
      [1, 0, "same.txt", "read"],
      [1, 1, "nested/data.bin", "read"],
      [1, 2, "same.txt", "read"],
      [1, 3, "new.txt", "read"],
      [1, 4, "missing.txt", "missing-file"],
    ],
  );
  assert.deepEqual(Buffer.from(resumed[0].bytes), binaryV1);
  assert.deepEqual(Buffer.from(resumed[1].bytes), Buffer.from("revision one"));
  assert.deepEqual(Buffer.from(resumed[4].bytes), Buffer.from("revision two"));
  assert.deepEqual(Buffer.from(resumed[5].bytes), binaryV2);
});
