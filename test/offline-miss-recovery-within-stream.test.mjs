import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import { streamOfflineSkillFolderFiles } from "../packages/core/src/offline-folder-copy-stream.ts";

const repository = "example-org/offline-stream-miss-fixture";
const folder = "skills/sample";
const author = "Fixture <fixture@example.invalid> 1700000000 +0000";

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");
}

function makeSnapshot(message, files) {
  const entries = Object.entries({
    "SKILL.md": Buffer.from(`${message}\n`),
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

for (const batchSize of [1, 3]) {
  test(`offline stream recovers a missed exact pin with batch size ${batchSize}`, async (t) => {
    const cacheRoot = await realpath(
      await mkdtemp(join(tmpdir(), "offline-miss-stream-")),
    );
    t.after(() => rm(cacheRoot, { recursive: true, force: true }));

    const original = makeSnapshot("recovered exact commit", {
      "nested/value.bin": Buffer.from([0, 255, 1, 128]),
    });
    const other = makeSnapshot("different exact commit", {
      "nested/value.bin": Buffer.from([9, 0, 200, 7]),
    });
    assert.notEqual(original.commit, other.commit);
    const requests = [
      {
        repository,
        folder,
        commit: original.commit,
        files: ["nested/value.bin", "absent-companion.txt", "nested/value.bin"],
      },
      {
        repository,
        folder,
        commit: original.commit,
        files: ["nested/value.bin", "absent-companion.txt", "nested/value.bin"],
      },
      {
        repository,
        folder,
        commit: other.commit,
        files: ["nested/value.bin"],
      },
      {
        repository,
        folder,
        commit: original.commit,
        files: ["nested/value.bin", "nested/value.bin"],
      },
    ];
    const available = new Map();
    const calls = [];
    let originalAttempts = 0;
    const readSnapshotOnMiss = async (identity) => {
      calls.push({ ...identity });
      const snapshot = available.get(identity.commit);
      if (identity.commit === original.commit && originalAttempts++ === 0)
        throw new Error("synthetic offline miss");
      if (!snapshot) throw new Error("synthetic snapshot unavailable");
      return snapshot;
    };

    const iterator = streamOfflineSkillFolderFiles(
      { cacheRoot, requests, readSnapshotOnMiss },
      batchSize,
    );
    const first = await iterator.next();
    assert.equal(first.done, false);
    assert.deepEqual(
      [first.value.requestIndex, first.value.fileIndex, first.value.status],
      [0, 0, "missing-pin"],
    );

    // Make another exact revision available while the first request is paused.
    // It must not alter the pin result captured for request 0.
    const otherPin = await cacheSkillFolder({
      repository,
      folder,
      commit: other.commit,
      cacheRoot,
      readSnapshot: async () => other,
    });
    assert.deepEqual(
      await readFile(join(otherPin.path, "nested", "value.bin")),
      Buffer.from([9, 0, 200, 7]),
    );
    available.set(original.commit, original);

    const streamed = [first.value];
    for (;;) {
      const next = await iterator.next();
      if (next.done) break;
      streamed.push(next.value);
    }

    assert.deepEqual(
      streamed
        .slice(0, 3)
        .map(({ requestIndex, fileIndex, status }) => [
          requestIndex,
          fileIndex,
          status,
        ]),
      [
        [0, 0, "missing-pin"],
        [0, 1, "missing-pin"],
        [0, 2, "missing-pin"],
      ],
    );
    assert.deepEqual(
      streamed.map(({ requestIndex, fileIndex, status }) => [
        requestIndex,
        fileIndex,
        status,
      ]),
      [
        [0, 0, "missing-pin"],
        [0, 1, "missing-pin"],
        [0, 2, "missing-pin"],
        [1, 0, "read"],
        [1, 1, "missing-file"],
        [1, 2, "read"],
        [2, 0, "read"],
        [3, 0, "read"],
        [3, 1, "read"],
      ],
    );
    for (const result of streamed.filter(({ status }) => status === "read")) {
      const expected =
        result.identity.commit === original.commit
          ? Buffer.from([0, 255, 1, 128])
          : Buffer.from([9, 0, 200, 7]);
      assert.deepEqual(Buffer.from(result.bytes), expected);
    }
    assert.deepEqual(
      calls.map(({ commit }) => commit),
      [original.commit, original.commit],
      "only the initial miss and the later recovery should call the snapshot reader",
    );

    const reopened = [];
    for await (const result of streamOfflineSkillFolderFiles(
      {
        cacheRoot,
        requests,
        readSnapshotOnMiss: async () => {
          throw new Error("fresh offline reopen must stay in the cache");
        },
      },
      batchSize,
    )) {
      reopened.push(result);
    }
    assert.deepEqual(
      reopened.map(({ requestIndex, fileIndex, status }) => [
        requestIndex,
        fileIndex,
        status,
      ]),
      [
        [0, 0, "read"],
        [0, 1, "missing-file"],
        [0, 2, "read"],
        [1, 0, "read"],
        [1, 1, "missing-file"],
        [1, 2, "read"],
        [2, 0, "read"],
        [3, 0, "read"],
        [3, 1, "read"],
      ],
    );
    assert.deepEqual(
      Buffer.from(reopened[0].bytes),
      Buffer.from([0, 255, 1, 128]),
      "the recovered exact pin is available on a fresh offline reopen",
    );
  });
}
