import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";
import { streamOfflineSkillFolderFiles } from "../packages/core/src/offline-folder-copy-stream.ts";
import { compareOfflineSkillFileHistory } from "../packages/core/src/folder-offline-file-history.ts";

const repository = "example-org/stream-history-reconciliation";
const folder = "skills/demo";

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");
}

function snapshot(files, marker) {
  const root = new Map();
  let directory = root;
  for (const segment of folder.split("/")) {
    const child = new Map();
    directory.set(segment, child);
    directory = child;
  }
  for (const [path, value] of Object.entries(files)) {
    const bytes = Buffer.isBuffer(value.bytes)
      ? value.bytes
      : Buffer.from(value.bytes);
    const parts = path.split("/");
    let parent = directory;
    for (const part of parts.slice(0, -1)) {
      if (!parent.has(part)) parent.set(part, new Map());
      parent = parent.get(part);
    }
    parent.set(parts.at(-1), { bytes, executable: value.executable });
  }
  const trees = {};
  function writeTree(node) {
    const body = Buffer.concat(
      [...node]
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .flatMap(([name, value]) => {
          const isDirectory = value instanceof Map;
          const bytes = isDirectory ? undefined : value.bytes;
          const id = isDirectory ? writeTree(value) : objectId("blob", bytes);
          const mode = isDirectory
            ? "40000"
            : value.executable
              ? "100755"
              : "100644";
          return [Buffer.from(`${mode} ${name}\0`), Buffer.from(id, "hex")];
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
    entries: Object.entries(files).map(([path, value]) => ({
      path,
      kind: "file",
      executable: value.executable,
      bytes: Buffer.isBuffer(value.bytes)
        ? value.bytes
        : Buffer.from(value.bytes),
    })),
  };
}

const identity = (revision) => ({
  repository,
  folder,
  commit: revision.commit,
});

test("partial offline stream replay agrees with exact pin history", async (t) => {
  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "offline-stream-history-reconciliation-")),
  );
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));

  const shared = Buffer.from([0, 255, 8, 128]);
  const first = snapshot(
    {
      "SKILL.md": { bytes: "synthetic skill", executable: false },
      "same.bin": { bytes: shared, executable: false },
      "first-only": { bytes: "one", executable: false },
    },
    "first",
  );
  const second = snapshot(
    {
      "SKILL.md": { bytes: "synthetic skill", executable: false },
      "same.bin": { bytes: shared, executable: true },
      "second-only": { bytes: "two", executable: false },
    },
    "second",
  );
  const absent = { repository, folder, commit: "f".repeat(40) };
  const firstPin = identity(first);
  const secondPin = identity(second);
  const missingPin = absent;
  const snapshots = new Map([
    [first.commit, first],
    [second.commit, second],
  ]);
  let fallbackCalls = 0;
  const readSnapshotOnMiss = async (pin) => {
    fallbackCalls += 1;
    assert.equal(
      pin.commit,
      absent.commit,
      "cached pins must never be fetched",
    );
    throw new Error("synthetic missing revision");
  };

  const seeded = await copyOfflineSkillFolderFiles({
    cacheRoot,
    requests: [
      { ...firstPin, files: ["same.bin"] },
      { ...secondPin, files: ["same.bin"] },
    ],
    readSnapshotOnMiss: async (pin) => {
      const value = snapshots.get(pin.commit);
      assert.ok(value, "only exact synthetic commits can seed the cache");
      return value;
    },
  });
  assert.deepEqual(
    seeded.results.map(({ status }) => status),
    ["read", "read"],
  );

  const requests = [
    { ...firstPin, files: ["same.bin", "first-only", "same.bin"] },
    { ...missingPin, files: ["same.bin"] },
    { ...secondPin, files: ["same.bin", "first-only", "second-only"] },
    { ...firstPin, files: ["same.bin"] },
  ];
  const partial = streamOfflineSkillFolderFiles(
    { cacheRoot, requests, readSnapshotOnMiss },
    2,
  );
  const prefix = [];
  for (let index = 0; index < 2; index += 1)
    prefix.push((await partial.next()).value);
  assert.deepEqual(
    prefix.map(({ requestIndex, fileIndex }) => [requestIndex, fileIndex]),
    [
      [0, 0],
      [0, 1],
    ],
  );
  await partial.return();
  assert.equal(
    fallbackCalls,
    0,
    "partial consumption does not reach the absent pin",
  );

  const replay = [];
  for await (const result of streamOfflineSkillFolderFiles(
    { cacheRoot, requests, readSnapshotOnMiss },
    2,
  ))
    replay.push(result);

  const historyIdentities = [firstPin, missingPin, secondPin, firstPin];
  const history = await compareOfflineSkillFileHistory({
    identities: historyIdentities,
    paths: ["same.bin", "first-only", "second-only"],
    cacheRoot,
    readSnapshotOnMiss,
  });
  assert.equal(
    fallbackCalls,
    2,
    "only the two missing-pin requests use fallback",
  );
  assert.deepEqual(
    replay.map(({ requestIndex, fileIndex, identity: pin, path, status }) => [
      requestIndex,
      fileIndex,
      pin.commit,
      path,
      status,
    ]),
    [
      [0, 0, first.commit, "same.bin", "read"],
      [0, 1, first.commit, "first-only", "read"],
      [0, 2, first.commit, "same.bin", "read"],
      [1, 0, absent.commit, "same.bin", "missing-pin"],
      [2, 0, second.commit, "same.bin", "read"],
      [2, 1, second.commit, "first-only", "missing-file"],
      [2, 2, second.commit, "second-only", "read"],
      [3, 0, first.commit, "same.bin", "read"],
    ],
  );

  const historyByPath = new Map(history.map((entry) => [entry.path, entry]));
  for (const [requestIndex, request] of requests.entries()) {
    for (const [fileIndex, path] of request.files.entries()) {
      const streamResult = replay.find(
        (result) =>
          result.requestIndex === requestIndex &&
          result.fileIndex === fileIndex,
      );
      const observation = historyByPath.get(path).observations[requestIndex];
      assert.equal(
        streamResult.status === "missing-pin"
          ? "missing-pin"
          : streamResult.status,
        observation.status,
      );
      if (streamResult.status === "read") {
        assert.deepEqual(
          Buffer.from(streamResult.bytes),
          Buffer.from(observation.bytes),
        );
        assert.notStrictEqual(
          streamResult.bytes,
          observation.bytes,
          "readers own independent byte copies",
        );
      }
    }
  }
  assert.deepEqual(
    historyByPath
      .get("same.bin")
      .changes.map(({ fromPosition, toPosition, byteChanged, executable }) => [
        fromPosition,
        toPosition,
        byteChanged,
        executable,
      ]),
    [
      [1, 3, false, "only"],
      [3, 4, false, "only"],
    ],
  );
  assert.deepEqual(
    historyByPath.get("first-only").observations.map(({ status }) => status),
    ["read", "missing-pin", "missing-file", "read"],
  );
  assert.deepEqual(
    replay
      .filter(({ path }) => path === "same.bin")
      .map(({ status }) => status),
    ["read", "read", "missing-pin", "read", "read"],
  );
  assert.notStrictEqual(
    replay[0].bytes,
    replay[2].bytes,
    "repeated reads return independent copies",
  );
});
