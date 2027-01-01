import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";
import { streamOfflineSkillFolderFiles } from "../packages/core/src/offline-folder-copy-stream.ts";

const repository = "example-org/pin-arrival-fixture";
const folder = "skills/alpha";

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");
}

function compareGitEntries(left, right) {
  const leftName = left[0] === "40000" ? `${left[1]}/` : left[1];
  const rightName = right[0] === "40000" ? `${right[1]}/` : right[1];
  return leftName < rightName ? -1 : leftName > rightName ? 1 : 0;
}

function makeSnapshot(targetFolder, files, marker) {
  const entries = Object.entries({ "SKILL.md": `skill ${marker}\n`, ...files })
    .map(([path, value]) => ({
      path,
      kind: "file",
      executable: false,
      bytes: Buffer.from(value),
    }))
    .sort((left, right) =>
      left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
    );

  const root = new Map();
  for (const { path, bytes } of entries) {
    const parts = `${targetFolder}/${path}`.split("/");
    let directory = root;
    for (const part of parts.slice(0, -1)) {
      if (!directory.has(part)) directory.set(part, new Map());
      directory = directory.get(part);
    }
    directory.set(parts.at(-1), bytes);
  }

  const trees = {};
  const buildTree = (directory) => {
    const body = Buffer.concat(
      [...directory.entries()]
        .map(([name, value]) =>
          value instanceof Map
            ? ["40000", name, buildTree(value)]
            : ["100644", name, objectId("blob", value)],
        )
        .sort(compareGitEntries)
        .flatMap(([mode, name, id]) => [
          Buffer.from(`${mode} ${name}\0`),
          Buffer.from(id, "hex"),
        ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const tree = buildTree(root);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${tree}\nauthor ${author}\ncommitter ${author}\n\n${marker}\n`,
  );
  const commit = objectId("commit", commitBody);

  return {
    repository,
    folder: targetFolder,
    commit,
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries,
  };
}

function cloneSnapshot(snapshot) {
  return {
    ...snapshot,
    git: {
      commit: snapshot.git.commit,
      trees: { ...snapshot.git.trees },
    },
    entries: snapshot.entries.map((entry) => ({
      ...entry,
      bytes: Buffer.from(entry.bytes),
    })),
  };
}

function identityOf(snapshot) {
  return {
    repository: snapshot.repository,
    folder: snapshot.folder,
    commit: snapshot.commit,
  };
}

function pinKey(identity) {
  return JSON.stringify([
    identity.repository,
    identity.folder,
    identity.commit,
  ]);
}

async function createCacheRoot(t, label) {
  const root = await realpath(await mkdtemp(join(tmpdir(), `${label}-`)));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot);
  return cacheRoot;
}

async function warmCache(cacheRoot, snapshot) {
  const identity = identityOf(snapshot);
  const seeded = await copyOfflineSkillFolderFiles({
    cacheRoot,
    requests: [{ ...identity, files: ["SKILL.md"] }],
    readSnapshotOnMiss: async (requested) => {
      assert.deepEqual(requested, identity);
      return cloneSnapshot(snapshot);
    },
  });
  assert.equal(seeded.results.length, 1);
  assert.equal(seeded.results[0].status, "read");
}

function createMissOnceReader(arrivingSnapshot) {
  const arrivingKey = pinKey(identityOf(arrivingSnapshot));
  const calls = [];
  let arrivingAttempts = 0;

  const readSnapshotOnMiss = async (identity) => {
    const recorded = {
      repository: identity.repository,
      folder: identity.folder,
      commit: identity.commit,
    };
    calls.push(recorded);
    if (pinKey(recorded) !== arrivingKey) {
      throw new Error(`Unexpected reader call for ${pinKey(recorded)}`);
    }
    arrivingAttempts += 1;
    if (arrivingAttempts === 1) {
      throw new Error("pin not yet available");
    }
    return cloneSnapshot(arrivingSnapshot);
  };

  return { readSnapshotOnMiss, calls };
}

function createDisabledReader() {
  const calls = [];
  const readSnapshotOnMiss = async (identity) => {
    calls.push({
      repository: identity.repository,
      folder: identity.folder,
      commit: identity.commit,
    });
    throw new Error(
      `Offline read must not invoke reader for ${pinKey(identity)}`,
    );
  };
  return { readSnapshotOnMiss, calls };
}

function summarize(results) {
  return results.map(({ requestIndex, fileIndex, identity, path, status }) => ({
    requestIndex,
    fileIndex,
    identity,
    path,
    status,
  }));
}

function assertResultsMatch(actual, expected) {
  assert.deepEqual(summarize(actual), summarize(expected));
  assert.equal(actual.length, expected.length);
  for (let i = 0; i < expected.length; i += 1) {
    if (expected[i].status === "read") {
      assert.equal(actual[i].status, "read");
      assert.deepEqual(
        Buffer.from(actual[i].bytes),
        Buffer.from(expected[i].bytes),
      );
    } else {
      assert.equal("bytes" in actual[i], false);
    }
  }
}

test("missing pin arriving between requests matches between copy and stream across batch sizes", async (t) => {
  const cachedBinary = Buffer.from([0x00, 0x11, 0x7f, 0x80, 0xfe]);
  const arrivingBinary = Buffer.from([0xff, 0x22, 0x00, 0x81, 0x42, 0x09]);
  const emptyBytes = Buffer.alloc(0);

  const cachedSnapshot = makeSnapshot(
    folder,
    {
      "SKILL.md": "# Cached Skill v1\n",
      "shared.txt": "shared content v1\n",
      "only-cached.txt": "present only in cached v1\n",
      "empty.txt": emptyBytes,
      "assets/data.bin": cachedBinary,
    },
    "v1-cached",
  );
  const arrivingSnapshot = makeSnapshot(
    folder,
    {
      "SKILL.md": "# Arriving Skill v2\n",
      "shared.txt": "shared content v2\n",
      "only-arriving.txt": "present only in arriving v2\n",
      "empty.txt": emptyBytes,
      "assets/data.bin": arrivingBinary,
    },
    "v2-arriving",
  );

  const cachedPin = identityOf(cachedSnapshot);
  const arrivingPin = identityOf(arrivingSnapshot);
  assert.notEqual(cachedPin.commit, arrivingPin.commit);

  const requests = [
    {
      ...arrivingPin,
      files: [
        "SKILL.md",
        "only-arriving.txt",
        "only-cached.txt",
        "SKILL.md",
        "assets/data.bin",
      ],
    },
    {
      ...cachedPin,
      files: [
        "only-cached.txt",
        "only-arriving.txt",
        "shared.txt",
        "empty.txt",
        "only-cached.txt",
      ],
    },
    {
      ...arrivingPin,
      files: [
        "SKILL.md",
        "only-cached.txt",
        "only-arriving.txt",
        "assets/data.bin",
        "only-arriving.txt",
      ],
    },
    {
      ...cachedPin,
      files: ["shared.txt", "assets/data.bin", "only-arriving.txt", "SKILL.md"],
    },
    {
      ...arrivingPin,
      files: [
        "only-arriving.txt",
        "only-cached.txt",
        "shared.txt",
        "empty.txt",
        "assets/data.bin",
        "only-arriving.txt",
      ],
    },
  ];

  const expectedMetadata = [
    // request 0: arrivingPin misses once
    {
      requestIndex: 0,
      fileIndex: 0,
      identity: arrivingPin,
      path: "SKILL.md",
      status: "missing-pin",
    },
    {
      requestIndex: 0,
      fileIndex: 1,
      identity: arrivingPin,
      path: "only-arriving.txt",
      status: "missing-pin",
    },
    {
      requestIndex: 0,
      fileIndex: 2,
      identity: arrivingPin,
      path: "only-cached.txt",
      status: "missing-pin",
    },
    {
      requestIndex: 0,
      fileIndex: 3,
      identity: arrivingPin,
      path: "SKILL.md",
      status: "missing-pin",
    },
    {
      requestIndex: 0,
      fileIndex: 4,
      identity: arrivingPin,
      path: "assets/data.bin",
      status: "missing-pin",
    },
    // request 1: cachedPin already cached
    {
      requestIndex: 1,
      fileIndex: 0,
      identity: cachedPin,
      path: "only-cached.txt",
      status: "read",
    },
    {
      requestIndex: 1,
      fileIndex: 1,
      identity: cachedPin,
      path: "only-arriving.txt",
      status: "missing-file",
    },
    {
      requestIndex: 1,
      fileIndex: 2,
      identity: cachedPin,
      path: "shared.txt",
      status: "read",
    },
    {
      requestIndex: 1,
      fileIndex: 3,
      identity: cachedPin,
      path: "empty.txt",
      status: "read",
    },
    {
      requestIndex: 1,
      fileIndex: 4,
      identity: cachedPin,
      path: "only-cached.txt",
      status: "read",
    },
    // request 2: arrivingPin becomes available
    {
      requestIndex: 2,
      fileIndex: 0,
      identity: arrivingPin,
      path: "SKILL.md",
      status: "read",
    },
    {
      requestIndex: 2,
      fileIndex: 1,
      identity: arrivingPin,
      path: "only-cached.txt",
      status: "missing-file",
    },
    {
      requestIndex: 2,
      fileIndex: 2,
      identity: arrivingPin,
      path: "only-arriving.txt",
      status: "read",
    },
    {
      requestIndex: 2,
      fileIndex: 3,
      identity: arrivingPin,
      path: "assets/data.bin",
      status: "read",
    },
    {
      requestIndex: 2,
      fileIndex: 4,
      identity: arrivingPin,
      path: "only-arriving.txt",
      status: "read",
    },
    // request 3: cachedPin still cached
    {
      requestIndex: 3,
      fileIndex: 0,
      identity: cachedPin,
      path: "shared.txt",
      status: "read",
    },
    {
      requestIndex: 3,
      fileIndex: 1,
      identity: cachedPin,
      path: "assets/data.bin",
      status: "read",
    },
    {
      requestIndex: 3,
      fileIndex: 2,
      identity: cachedPin,
      path: "only-arriving.txt",
      status: "missing-file",
    },
    {
      requestIndex: 3,
      fileIndex: 3,
      identity: cachedPin,
      path: "SKILL.md",
      status: "read",
    },
    // request 4: arrivingPin reuses verified bytes without calling reader
    {
      requestIndex: 4,
      fileIndex: 0,
      identity: arrivingPin,
      path: "only-arriving.txt",
      status: "read",
    },
    {
      requestIndex: 4,
      fileIndex: 1,
      identity: arrivingPin,
      path: "only-cached.txt",
      status: "missing-file",
    },
    {
      requestIndex: 4,
      fileIndex: 2,
      identity: arrivingPin,
      path: "shared.txt",
      status: "read",
    },
    {
      requestIndex: 4,
      fileIndex: 3,
      identity: arrivingPin,
      path: "empty.txt",
      status: "read",
    },
    {
      requestIndex: 4,
      fileIndex: 4,
      identity: arrivingPin,
      path: "assets/data.bin",
      status: "read",
    },
    {
      requestIndex: 4,
      fileIndex: 5,
      identity: arrivingPin,
      path: "only-arriving.txt",
      status: "read",
    },
  ];

  // Run bulk copyOfflineSkillFolderFiles on its own independent temporary root.
  const bulkCacheRoot = await createCacheRoot(t, "pin-arrival-bulk");
  await warmCache(bulkCacheRoot, cachedSnapshot);
  const bulkReader = createMissOnceReader(arrivingSnapshot);
  const bulk = await copyOfflineSkillFolderFiles({
    cacheRoot: bulkCacheRoot,
    requests,
    readSnapshotOnMiss: bulkReader.readSnapshotOnMiss,
  });

  assert.deepEqual(bulkReader.calls, [arrivingPin, arrivingPin]);
  assert.deepEqual(summarize(bulk.results), expectedMetadata);

  // Earlier missing-pin results stay distinct from later missing-file results.
  for (let i = 0; i < 5; i += 1) {
    assert.equal(bulk.results[i].status, "missing-pin");
    assert.equal("bytes" in bulk.results[i], false);
  }
  for (const index of [6, 11, 17, 20]) {
    assert.equal(bulk.results[index].status, "missing-file");
    assert.equal("bytes" in bulk.results[index], false);
  }

  // Exact contents across duplicates and interleaved revisions.
  assert.deepEqual(
    Buffer.from(bulk.results[5].bytes),
    Buffer.from("present only in cached v1\n"),
  );
  assert.deepEqual(
    Buffer.from(bulk.results[9].bytes),
    Buffer.from("present only in cached v1\n"),
  );
  assert.deepEqual(
    Buffer.from(bulk.results[7].bytes),
    Buffer.from("shared content v1\n"),
  );
  assert.equal(bulk.results[8].bytes.byteLength, 0);
  assert.deepEqual(
    Buffer.from(bulk.results[10].bytes),
    Buffer.from("# Arriving Skill v2\n"),
  );
  assert.deepEqual(
    Buffer.from(bulk.results[12].bytes),
    Buffer.from("present only in arriving v2\n"),
  );
  assert.deepEqual(Buffer.from(bulk.results[13].bytes), arrivingBinary);
  assert.deepEqual(
    Buffer.from(bulk.results[14].bytes),
    Buffer.from("present only in arriving v2\n"),
  );
  assert.deepEqual(
    Buffer.from(bulk.results[15].bytes),
    Buffer.from("shared content v1\n"),
  );
  assert.deepEqual(Buffer.from(bulk.results[16].bytes), cachedBinary);
  assert.deepEqual(
    Buffer.from(bulk.results[18].bytes),
    Buffer.from("# Cached Skill v1\n"),
  );
  assert.deepEqual(
    Buffer.from(bulk.results[19].bytes),
    Buffer.from("present only in arriving v2\n"),
  );
  assert.deepEqual(
    Buffer.from(bulk.results[21].bytes),
    Buffer.from("shared content v2\n"),
  );
  assert.equal(bulk.results[22].bytes.byteLength, 0);
  assert.deepEqual(Buffer.from(bulk.results[23].bytes), arrivingBinary);
  assert.deepEqual(
    Buffer.from(bulk.results[24].bytes),
    Buffer.from("present only in arriving v2\n"),
  );

  // Follow-up offline read must reuse verified bytes without invoking the reader.
  bulk.results[13].bytes[0] = 0x00;
  const bulkDisabled = createDisabledReader();
  const bulkReplay = await copyOfflineSkillFolderFiles({
    cacheRoot: bulkCacheRoot,
    requests: [
      { ...arrivingPin, files: ["assets/data.bin", "only-cached.txt"] },
      { ...cachedPin, files: ["assets/data.bin", "only-arriving.txt"] },
    ],
    readSnapshotOnMiss: bulkDisabled.readSnapshotOnMiss,
  });
  assert.equal(bulkDisabled.calls.length, 0);
  assert.deepEqual(Buffer.from(bulkReplay.results[0].bytes), arrivingBinary);
  assert.equal(bulkReplay.results[1].status, "missing-file");
  assert.deepEqual(Buffer.from(bulkReplay.results[2].bytes), cachedBinary);
  assert.equal(bulkReplay.results[3].status, "missing-file");

  // Restore mutated byte so bulk.results remains canonical for comparison.
  bulk.results[13].bytes[0] = arrivingBinary[0];

  // Compare streamOfflineSkillFolderFiles on independent roots at several batch sizes.
  for (const batchSize of [1, 2, 3, 5, 32]) {
    await t.test(`stream batch size ${batchSize}`, async (st) => {
      const streamCacheRoot = await createCacheRoot(
        st,
        `pin-arrival-stream-b${batchSize}`,
      );
      await warmCache(streamCacheRoot, cachedSnapshot);
      const streamReader = createMissOnceReader(arrivingSnapshot);
      const streamed = [];
      const seenCallCounts = [];

      for await (const result of streamOfflineSkillFolderFiles(
        {
          cacheRoot: streamCacheRoot,
          requests,
          readSnapshotOnMiss: streamReader.readSnapshotOnMiss,
        },
        batchSize,
      )) {
        streamed.push(result);
        seenCallCounts.push([result.requestIndex, streamReader.calls.length]);
      }

      assert.deepEqual(streamReader.calls, [arrivingPin, arrivingPin]);
      assertResultsMatch(streamed, bulk.results);

      // Reader misses once for request 0, stays at 1 for request 1, fills on
      // request 2, and stays at 2 for requests 3 and 4.
      for (const [requestIndex, callCount] of seenCallCounts) {
        if (requestIndex <= 1) assert.equal(callCount, 1);
        else assert.equal(callCount, 2);
      }

      const streamDisabled = createDisabledReader();
      const streamReplay = [];
      for await (const result of streamOfflineSkillFolderFiles(
        {
          cacheRoot: streamCacheRoot,
          requests: [
            { ...arrivingPin, files: ["assets/data.bin", "only-arriving.txt"] },
            { ...cachedPin, files: ["assets/data.bin", "only-cached.txt"] },
          ],
          readSnapshotOnMiss: streamDisabled.readSnapshotOnMiss,
        },
        batchSize,
      )) {
        streamReplay.push(result);
      }
      assert.equal(streamDisabled.calls.length, 0);
      assert.deepEqual(Buffer.from(streamReplay[0].bytes), arrivingBinary);
      assert.deepEqual(
        Buffer.from(streamReplay[1].bytes),
        Buffer.from("present only in arriving v2\n"),
      );
      assert.deepEqual(Buffer.from(streamReplay[2].bytes), cachedBinary);
      assert.deepEqual(
        Buffer.from(streamReplay[3].bytes),
        Buffer.from("present only in cached v1\n"),
      );
    });
  }
});

test("empty file list for a missing pin does not consume the miss or trigger arrival", async (t) => {
  const cachedSnapshot = makeSnapshot(
    folder,
    { "only-cached.txt": "cached\n" },
    "v1-empty-check",
  );
  const arrivingSnapshot = makeSnapshot(
    folder,
    { "only-arriving.txt": "arrived\n" },
    "v2-empty-check",
  );
  const cachedPin = identityOf(cachedSnapshot);
  const arrivingPin = identityOf(arrivingSnapshot);

  const requests = [
    { ...arrivingPin, files: [] },
    { ...arrivingPin, files: ["only-arriving.txt"] },
    { ...cachedPin, files: ["only-cached.txt", "only-arriving.txt"] },
    { ...arrivingPin, files: ["only-arriving.txt", "only-cached.txt"] },
    { ...arrivingPin, files: ["only-arriving.txt"] },
  ];

  const bulkCacheRoot = await createCacheRoot(t, "pin-arrival-empty-bulk");
  await warmCache(bulkCacheRoot, cachedSnapshot);
  const bulkReader = createMissOnceReader(arrivingSnapshot);
  const bulk = await copyOfflineSkillFolderFiles({
    cacheRoot: bulkCacheRoot,
    requests,
    readSnapshotOnMiss: bulkReader.readSnapshotOnMiss,
  });

  assert.deepEqual(bulkReader.calls, [arrivingPin, arrivingPin]);
  assert.deepEqual(summarize(bulk.results), [
    {
      requestIndex: 1,
      fileIndex: 0,
      identity: arrivingPin,
      path: "only-arriving.txt",
      status: "missing-pin",
    },
    {
      requestIndex: 2,
      fileIndex: 0,
      identity: cachedPin,
      path: "only-cached.txt",
      status: "read",
    },
    {
      requestIndex: 2,
      fileIndex: 1,
      identity: cachedPin,
      path: "only-arriving.txt",
      status: "missing-file",
    },
    {
      requestIndex: 3,
      fileIndex: 0,
      identity: arrivingPin,
      path: "only-arriving.txt",
      status: "read",
    },
    {
      requestIndex: 3,
      fileIndex: 1,
      identity: arrivingPin,
      path: "only-cached.txt",
      status: "missing-file",
    },
    {
      requestIndex: 4,
      fileIndex: 0,
      identity: arrivingPin,
      path: "only-arriving.txt",
      status: "read",
    },
  ]);

  for (const batchSize of [1, 2]) {
    await t.test(`stream batch size ${batchSize}`, async (st) => {
      const streamCacheRoot = await createCacheRoot(
        st,
        `pin-arrival-empty-stream-b${batchSize}`,
      );
      await warmCache(streamCacheRoot, cachedSnapshot);
      const streamReader = createMissOnceReader(arrivingSnapshot);
      const streamed = [];
      for await (const result of streamOfflineSkillFolderFiles(
        {
          cacheRoot: streamCacheRoot,
          requests,
          readSnapshotOnMiss: streamReader.readSnapshotOnMiss,
        },
        batchSize,
      )) {
        streamed.push(result);
      }
      assert.deepEqual(streamReader.calls, [arrivingPin, arrivingPin]);
      assertResultsMatch(streamed, bulk.results);
    });
  }
});
