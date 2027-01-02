import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolderBatch } from "../packages/core/src/folder-batch-retry-selection.ts";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";

const repository = "example-org/offline-batch-retry-fixture";

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${bytes.length}\0`), bytes]))
    .digest("hex");
}

function encodeTree(entries) {
  const sorted = [...entries].sort((left, right) => {
    const leftKey = Buffer.from(`${left[1]}${left[0] === "40000" ? "/" : ""}`);
    const rightKey = Buffer.from(
      `${right[1]}${right[0] === "40000" ? "/" : ""}`,
    );
    return Buffer.compare(leftKey, rightKey);
  });
  return Buffer.concat(
    sorted.flatMap(([mode, name, id]) => [
      Buffer.from(`${mode} ${name}\0`),
      Buffer.from(id, "hex"),
    ]),
  );
}

function makeSnapshot({ folder, message, files }) {
  const root = new Map();
  for (const file of files) {
    const parts = file.path.split("/");
    let parent = root;
    for (const segment of parts.slice(0, -1)) {
      if (!parent.has(segment)) parent.set(segment, new Map());
      parent = parent.get(segment);
    }
    parent.set(parts.at(-1), {
      bytes: Buffer.from(file.bytes),
      executable: Boolean(file.executable),
    });
  }

  const trees = {};
  const buildTree = (directory) => {
    const entries = [...directory.entries()].map(([name, value]) => {
      if (value instanceof Map) return ["40000", name, buildTree(value)];
      return [
        value.executable ? "100755" : "100644",
        name,
        objectId("blob", value.bytes),
      ];
    });
    const body = encodeTree(entries);
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  // Nest the fixture files at the exact folder path inside the synthetic commit.
  const folderParts = folder.split("/");
  const treeRoot = new Map();
  let cursor = treeRoot;
  for (const segment of folderParts.slice(0, -1)) {
    const child = new Map();
    cursor.set(segment, child);
    cursor = child;
  }
  cursor.set(folderParts.at(-1), root);

  const rootTreeId = buildTree(treeRoot);
  const commitBody = Buffer.from(
    `tree ${rootTreeId}\nauthor Fixture <fixture@example.invalid> 1700000000 +0000\ncommitter Fixture <fixture@example.invalid> 1700000000 +0000\n\n${message}\n`,
  );
  const commit = objectId("commit", commitBody);

  return {
    repository,
    folder,
    commit,
    complete: true,
    git: {
      commit: commitBody.toString("base64"),
      trees,
    },
    entries: files.map((file) => ({
      path: file.path,
      kind: "file",
      executable: Boolean(file.executable),
      bytes: Buffer.from(file.bytes),
    })),
  };
}

function pinOf(snapshot) {
  return {
    repository: snapshot.repository,
    folder: snapshot.folder,
    commit: snapshot.commit,
  };
}

test("batch retry of one repeated nonadjacent pin hands off to offline file reader without silent refetch", async (t) => {
  const rawRoot = await mkdtemp(join(tmpdir(), "offline-batch-retry-"));
  const root = await realpath(rawRoot);
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot);

  const sharedRev1Skill = Buffer.from("shared skill revision one\n");
  const sharedRev1Helper = Buffer.from(
    "#!/bin/sh\n# synthetic fixture; never executed\n",
  );
  const sharedRev1Binary = Buffer.from([0, 255, 1, 128, 42]);
  const sharedRev2Skill = Buffer.from("shared skill revision two\n");
  const emptyBytes = Buffer.alloc(0);

  const sharedRev1 = makeSnapshot({
    folder: "skills/shared",
    message: "shared revision one",
    files: [
      { path: "SKILL.md", bytes: sharedRev1Skill, executable: false },
      { path: "bin/helper.sh", bytes: sharedRev1Helper, executable: true },
      { path: "nested/data.bin", bytes: sharedRev1Binary, executable: false },
      { path: "empty.txt", bytes: emptyBytes, executable: false },
    ],
  });
  const sharedRev2 = makeSnapshot({
    folder: "skills/shared",
    message: "shared revision two",
    files: [
      { path: "SKILL.md", bytes: sharedRev2Skill, executable: false },
      { path: "empty.txt", bytes: emptyBytes, executable: false },
    ],
  });
  const absentPin = {
    repository,
    folder: "skills/absent",
    commit: "c".repeat(40),
  };

  assert.equal(sharedRev1.folder, sharedRev2.folder);
  assert.notEqual(sharedRev1.commit, sharedRev2.commit);
  assert.notEqual(sharedRev1.commit, absentPin.commit);

  const snapshots = new Map([
    [`${sharedRev1.folder}@${sharedRev1.commit}`, sharedRev1],
    [`${sharedRev2.folder}@${sharedRev2.commit}`, sharedRev2],
  ]);

  // Repeated pin sits at nonadjacent positions 0 and 2; position 1 shares the folder name.
  const batchRequests = [
    pinOf(sharedRev1),
    pinOf(sharedRev2),
    pinOf(sharedRev1),
    absentPin,
  ];

  const batchCalls = [];
  let rev1Available = false;
  const readBatchSnapshot = async (identity) => {
    batchCalls.push({ ...identity });
    if (identity.commit === sharedRev1.commit && !rev1Available) {
      throw new Error("initial shared rev1 snapshot unavailable");
    }
    const found = snapshots.get(`${identity.folder}@${identity.commit}`);
    if (!found) {
      throw new Error("absent pin unavailable");
    }
    return found;
  };

  const batch = await cacheSkillFolderBatch(batchRequests, {
    cacheRoot,
    readSnapshot: readBatchSnapshot,
  });

  assert.deepEqual(
    batch.outcomes.map(({ status }) => status),
    ["failed", "cached", "failed", "failed"],
  );
  const callsAfterInitial = batchCalls.length;
  assert.equal(callsAfterInitial, 4);
  assert.deepEqual(
    batchCalls.map(({ folder, commit }) => [folder, commit]),
    [
      [sharedRev1.folder, sharedRev1.commit],
      [sharedRev2.folder, sharedRev2.commit],
      [sharedRev1.folder, sharedRev1.commit],
      [absentPin.folder, absentPin.commit],
    ],
  );

  // Retry only position 0; leave repeated position 2 untouched.
  rev1Available = true;
  const retried = await batch.retry([0]);
  assert.deepEqual(
    retried.map(({ status }) => status),
    ["cached", "cached", "failed", "failed"],
  );
  assert.deepEqual(
    batchCalls
      .slice(callsAfterInitial)
      .map(({ folder, commit }) => [folder, commit]),
    [[sharedRev1.folder, sharedRev1.commit]],
  );
  assert.equal(batch.outcomes[0].status, "cached");
  assert.equal(batch.outcomes[2].status, "failed");
  assert.match(
    String(batch.outcomes[2].error),
    /initial shared rev1 snapshot unavailable/,
  );

  // Verify executable metadata on the cached payload where the platform exposes POSIX modes.
  const rev1CachedPath = batch.outcomes[0].value.path;
  assert.deepEqual(batch.outcomes[0].value.files, [
    "SKILL.md",
    "bin/helper.sh",
    "empty.txt",
    "nested/data.bin",
  ]);
  if (process.platform !== "win32") {
    const helperStat = await lstat(join(rev1CachedPath, "bin", "helper.sh"));
    const skillStat = await lstat(join(rev1CachedPath, "SKILL.md"));
    const emptyStat = await lstat(join(rev1CachedPath, "empty.txt"));
    const binaryStat = await lstat(join(rev1CachedPath, "nested", "data.bin"));
    assert.equal(helperStat.mode & 0o7111, 0o111);
    assert.equal(skillStat.mode & 0o7111, 0);
    assert.equal(emptyStat.mode & 0o7111, 0);
    assert.equal(binaryStat.mode & 0o7111, 0);
  }

  // Newly opened offline reader requests different subsets, including missing companion and absent pin.
  const offlineMissCalls = [];
  const copySet = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: async (identity) => {
      offlineMissCalls.push({ ...identity });
      throw new Error("offline reader must not fetch");
    },
    requests: [
      {
        ...pinOf(sharedRev1),
        files: [
          "SKILL.md",
          "bin/helper.sh",
          "nested/data.bin",
          "empty.txt",
          "missing-companion.txt",
        ],
      },
      {
        ...pinOf(sharedRev2),
        files: ["SKILL.md", "empty.txt", "bin/helper.sh"],
      },
      {
        // Same pin as unretried batch position 2: historical outcome failed, cache now has it.
        ...pinOf(sharedRev1),
        files: ["nested/data.bin", "SKILL.md"],
      },
      {
        ...absentPin,
        files: ["SKILL.md", "empty.txt"],
      },
    ],
  });

  // Only the genuinely absent pin triggers readSnapshotOnMiss, once per request.
  assert.deepEqual(offlineMissCalls, [absentPin]);

  assert.deepEqual(
    copySet.results.map(
      ({ requestIndex, fileIndex, identity, path, status }) => ({
        requestIndex,
        fileIndex,
        identity,
        path,
        status,
      }),
    ),
    [
      {
        requestIndex: 0,
        fileIndex: 0,
        identity: pinOf(sharedRev1),
        path: "SKILL.md",
        status: "read",
      },
      {
        requestIndex: 0,
        fileIndex: 1,
        identity: pinOf(sharedRev1),
        path: "bin/helper.sh",
        status: "read",
      },
      {
        requestIndex: 0,
        fileIndex: 2,
        identity: pinOf(sharedRev1),
        path: "nested/data.bin",
        status: "read",
      },
      {
        requestIndex: 0,
        fileIndex: 3,
        identity: pinOf(sharedRev1),
        path: "empty.txt",
        status: "read",
      },
      {
        requestIndex: 0,
        fileIndex: 4,
        identity: pinOf(sharedRev1),
        path: "missing-companion.txt",
        status: "missing-file",
      },
      {
        requestIndex: 1,
        fileIndex: 0,
        identity: pinOf(sharedRev2),
        path: "SKILL.md",
        status: "read",
      },
      {
        requestIndex: 1,
        fileIndex: 1,
        identity: pinOf(sharedRev2),
        path: "empty.txt",
        status: "read",
      },
      {
        requestIndex: 1,
        fileIndex: 2,
        identity: pinOf(sharedRev2),
        path: "bin/helper.sh",
        status: "missing-file",
      },
      {
        requestIndex: 2,
        fileIndex: 0,
        identity: pinOf(sharedRev1),
        path: "nested/data.bin",
        status: "read",
      },
      {
        requestIndex: 2,
        fileIndex: 1,
        identity: pinOf(sharedRev1),
        path: "SKILL.md",
        status: "read",
      },
      {
        requestIndex: 3,
        fileIndex: 0,
        identity: absentPin,
        path: "SKILL.md",
        status: "missing-pin",
      },
      {
        requestIndex: 3,
        fileIndex: 1,
        identity: absentPin,
        path: "empty.txt",
        status: "missing-pin",
      },
    ],
  );

  // Verify exact bytes for every read result, including empty and binary files.
  assert.deepEqual(Buffer.from(copySet.results[0].bytes), sharedRev1Skill);
  assert.deepEqual(Buffer.from(copySet.results[1].bytes), sharedRev1Helper);
  assert.deepEqual(Buffer.from(copySet.results[2].bytes), sharedRev1Binary);
  assert.equal(copySet.results[3].bytes.byteLength, 0);
  assert.deepEqual(Buffer.from(copySet.results[5].bytes), sharedRev2Skill);
  assert.equal(copySet.results[6].bytes.byteLength, 0);
  assert.deepEqual(Buffer.from(copySet.results[8].bytes), sharedRev1Binary);
  assert.deepEqual(Buffer.from(copySet.results[9].bytes), sharedRev1Skill);

  // Returned buffers are independent copies.
  assert.notStrictEqual(copySet.results[2].bytes, copySet.results[8].bytes);
  copySet.results[2].bytes[0] ^= 0xff;
  assert.deepEqual(Buffer.from(copySet.results[8].bytes), sharedRev1Binary);

  // A subsequent read of cached pins alone performs zero snapshot calls.
  let replayCalls = 0;
  const replay = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: async () => {
      replayCalls += 1;
      throw new Error("unexpected snapshot fetch on cached replay");
    },
    requests: [
      { ...pinOf(sharedRev1), files: ["empty.txt", "bin/helper.sh"] },
      { ...pinOf(sharedRev2), files: ["SKILL.md", "missing-in-rev2.txt"] },
    ],
  });
  assert.equal(replayCalls, 0);
  assert.deepEqual(
    replay.results.map(({ requestIndex, fileIndex, path, status }) => ({
      requestIndex,
      fileIndex,
      path,
      status,
    })),
    [
      { requestIndex: 0, fileIndex: 0, path: "empty.txt", status: "read" },
      { requestIndex: 0, fileIndex: 1, path: "bin/helper.sh", status: "read" },
      { requestIndex: 1, fileIndex: 0, path: "SKILL.md", status: "read" },
      {
        requestIndex: 1,
        fileIndex: 1,
        path: "missing-in-rev2.txt",
        status: "missing-file",
      },
    ],
  );
  assert.equal(replay.results[0].bytes.byteLength, 0);
  assert.deepEqual(Buffer.from(replay.results[1].bytes), sharedRev1Helper);
  assert.deepEqual(Buffer.from(replay.results[2].bytes), sharedRev2Skill);

  // Historical batch outcomes remain distinct from current cache availability.
  assert.deepEqual(
    batch.outcomes.map(({ status }) => status),
    ["cached", "cached", "failed", "failed"],
  );
});
