import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import { compareOfflineSkillFileHistory } from "../packages/core/src/folder-offline-file-history.ts";
import { streamOfflineSkillFolderFiles } from "../packages/core/src/offline-folder-copy-stream.ts";

const repository = "example-org/cache-stream-history";
const folderAlpha = "skills/alpha";
const folderBeta = "skills/beta";
const companionPath = "data/companion.bin";
const sharedPaths = ["SKILL.md", companionPath, "never-present.txt"];

const objectId = (type, body) =>
  createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");

function buildSnapshot(folder, files, marker) {
  const entries = Object.entries(files).map(([path, value]) => ({
    path,
    kind: "file",
    executable: false,
    bytes: Buffer.from(value),
  }));

  const root = new Map();
  const addFile = (fullPath, bytes) => {
    const parts = fullPath.split("/");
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
    `tree ${tree}\n` +
      `author Fixture <fixture@example.invalid> 1700000000 +0000\n` +
      `committer Fixture <fixture@example.invalid> 1700000000 +0000\n\n` +
      `${marker}\n`,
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

function pinIdentity(snapshot) {
  return {
    repository: snapshot.repository,
    folder: snapshot.folder,
    commit: snapshot.commit,
  };
}

function assertMatchesObservation(streamed, observed, context) {
  assert.deepEqual(
    streamed.identity,
    observed.identity,
    `${context}: identity`,
  );
  assert.equal(streamed.status, observed.status, `${context}: status`);
  if (observed.status === "read") {
    assert.ok(
      streamed.bytes instanceof Uint8Array,
      `${context}: streamed bytes must be Uint8Array`,
    );
    assert.ok(
      observed.bytes instanceof Uint8Array,
      `${context}: observed bytes must be Uint8Array`,
    );
    assert.deepEqual(
      Buffer.from(streamed.bytes),
      Buffer.from(observed.bytes),
      `${context}: exact bytes`,
    );
  } else {
    assert.equal(
      "bytes" in streamed,
      false,
      `${context}: absent streamed result must not carry bytes`,
    );
    assert.equal(
      "bytes" in observed,
      false,
      `${context}: absent observed result must not carry bytes`,
    );
  }
}

async function setupCache(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "cached-history-stream-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot);

  const alphaOriginal = Buffer.from([0x00, 0x41, 0xff, 0x10, 0x61]);
  const betaOriginal = Buffer.from([0x00, 0x42, 0xfe, 0x20, 0x62]);
  const empty = Buffer.alloc(0);

  // Companion file disappears, returns empty, then regains its original bytes.
  const alphaSnapshots = [
    buildSnapshot(
      folderAlpha,
      { "SKILL.md": "alpha v1\n", [companionPath]: alphaOriginal },
      "alpha-1-present",
    ),
    buildSnapshot(folderAlpha, { "SKILL.md": "alpha v2\n" }, "alpha-2-absent"),
    buildSnapshot(
      folderAlpha,
      { "SKILL.md": "alpha v3\n", [companionPath]: empty },
      "alpha-3-empty",
    ),
    buildSnapshot(
      folderAlpha,
      { "SKILL.md": "alpha v4\n", [companionPath]: alphaOriginal },
      "alpha-4-restored",
    ),
  ];

  // Second folder in the same repository with identical relative filenames and distinct bytes.
  const betaSnapshots = [
    buildSnapshot(
      folderBeta,
      { "SKILL.md": "beta v1\n", [companionPath]: betaOriginal },
      "beta-1-present",
    ),
    buildSnapshot(
      folderBeta,
      { "SKILL.md": "beta v2\n", [companionPath]: empty },
      "beta-2-empty",
    ),
    buildSnapshot(folderBeta, { "SKILL.md": "beta v3\n" }, "beta-3-absent"),
    buildSnapshot(
      folderBeta,
      { "SKILL.md": "beta v4\n", [companionPath]: betaOriginal },
      "beta-4-restored",
    ),
  ];

  for (const snapshot of [...alphaSnapshots, ...betaSnapshots]) {
    await cacheSkillFolder({
      ...pinIdentity(snapshot),
      cacheRoot,
      readSnapshot: async () => snapshot,
    });
  }

  return {
    cacheRoot,
    alphaOriginal,
    betaOriginal,
    alphaSnapshots,
    betaSnapshots,
  };
}

test("streamOfflineSkillFolderFiles matches compareOfflineSkillFileHistory offline across batch sizes", async (t) => {
  const {
    cacheRoot,
    alphaOriginal,
    betaOriginal,
    alphaSnapshots,
    betaSnapshots,
  } = await setupCache(t);

  // Revisit the first pin out of order after walking through disappear -> empty -> restored.
  const alphaSequence = [
    pinIdentity(alphaSnapshots[0]),
    pinIdentity(alphaSnapshots[1]),
    pinIdentity(alphaSnapshots[2]),
    pinIdentity(alphaSnapshots[3]),
    pinIdentity(alphaSnapshots[0]),
  ];
  const betaSequence = [
    pinIdentity(betaSnapshots[0]),
    pinIdentity(betaSnapshots[1]),
    pinIdentity(betaSnapshots[2]),
    pinIdentity(betaSnapshots[3]),
    pinIdentity(betaSnapshots[0]),
  ];

  let supplierCalls = 0;
  const failOnAnyRequest = async (identity) => {
    supplierCalls += 1;
    throw new Error(
      `Offline reopen must not request ${identity.repository}:${identity.folder}@${identity.commit}`,
    );
  };

  // Run separate history lookups per folder.
  const alphaHistory = await compareOfflineSkillFileHistory({
    identities: alphaSequence,
    paths: sharedPaths,
    cacheRoot,
    readSnapshotOnMiss: failOnAnyRequest,
  });
  const betaHistory = await compareOfflineSkillFileHistory({
    identities: betaSequence,
    paths: sharedPaths,
    cacheRoot,
    readSnapshotOnMiss: failOnAnyRequest,
  });

  assert.equal(supplierCalls, 0);

  const alphaByPath = new Map(alphaHistory.map((item) => [item.path, item]));
  const betaByPath = new Map(betaHistory.map((item) => [item.path, item]));

  // Verify absence vs empty vs exact restored bytes on both folders.
  assert.deepEqual(
    alphaByPath.get(companionPath).observations.map((obs) => obs.status),
    ["read", "missing-file", "read", "read", "read"],
  );
  assert.deepEqual(
    alphaByPath
      .get(companionPath)
      .observations.map((obs) =>
        obs.status === "read" ? Buffer.from(obs.bytes) : null,
      ),
    [alphaOriginal, null, Buffer.alloc(0), alphaOriginal, alphaOriginal],
  );
  assert.deepEqual(
    alphaByPath
      .get(companionPath)
      .identicalByteRuns.map(({ firstPosition, lastPosition }) => [
        firstPosition,
        lastPosition,
      ]),
    [
      [1, 1],
      [3, 3],
      [4, 5],
    ],
  );

  assert.deepEqual(
    betaByPath.get(companionPath).observations.map((obs) => obs.status),
    ["read", "read", "missing-file", "read", "read"],
  );
  assert.deepEqual(
    betaByPath
      .get(companionPath)
      .observations.map((obs) =>
        obs.status === "read" ? Buffer.from(obs.bytes) : null,
      ),
    [betaOriginal, Buffer.alloc(0), null, betaOriginal, betaOriginal],
  );
  assert.deepEqual(
    betaByPath
      .get(companionPath)
      .identicalByteRuns.map(({ firstPosition, lastPosition }) => [
        firstPosition,
        lastPosition,
      ]),
    [
      [1, 1],
      [2, 2],
      [4, 5],
    ],
  );

  // Interleave both folders in one stream request list, revisiting first pins out of order.
  const combinedRequests = [
    ...alphaSequence.map((identity) => ({ ...identity, files: sharedPaths })),
    ...betaSequence.map((identity) => ({ ...identity, files: sharedPaths })),
  ];
  const expectedObservations = [
    ...alphaSequence.map((_, position) => ({
      folder: folderAlpha,
      position,
      byPath: alphaByPath,
    })),
    ...betaSequence.map((_, position) => ({
      folder: folderBeta,
      position,
      byPath: betaByPath,
    })),
  ];

  for (const batchSize of [1, 2, 3, 32]) {
    const streamed = [];
    for await (const result of streamOfflineSkillFolderFiles(
      {
        cacheRoot,
        requests: combinedRequests,
        readSnapshotOnMiss: failOnAnyRequest,
      },
      batchSize,
    )) {
      streamed.push(result);
    }

    assert.equal(supplierCalls, 0);
    assert.equal(
      streamed.length,
      combinedRequests.length * sharedPaths.length,
      `batchSize=${batchSize}: result count`,
    );

    for (const result of streamed) {
      const expected = expectedObservations[result.requestIndex];
      const historyEntry = expected.byPath.get(result.path);
      assert.ok(historyEntry, `Missing history entry for ${result.path}`);
      const observation = historyEntry.observations[expected.position];
      assert.equal(
        result.path,
        sharedPaths[result.fileIndex],
        `batchSize=${batchSize}: path index`,
      );
      assertMatchesObservation(
        result,
        observation,
        `batchSize=${batchSize} ${expected.folder} pos=${expected.position + 1} path=${result.path}`,
      );
    }
  }
});

test("repeated offline reads return independent byte buffers", async (t) => {
  const { cacheRoot, alphaOriginal, alphaSnapshots } = await setupCache(t);

  let supplierCalls = 0;
  const failOnAnyRequest = async () => {
    supplierCalls += 1;
    throw new Error("Offline cache hit expected");
  };

  const firstIdentity = pinIdentity(alphaSnapshots[0]);
  const readOnce = async () => {
    const results = [];
    for await (const result of streamOfflineSkillFolderFiles(
      {
        cacheRoot,
        requests: [{ ...firstIdentity, files: [companionPath] }],
        readSnapshotOnMiss: failOnAnyRequest,
      },
      1,
    )) {
      results.push(result);
    }
    return results[0];
  };

  const firstStream = await readOnce();
  const secondStream = await readOnce();
  const firstHistory = await compareOfflineSkillFileHistory({
    identities: [firstIdentity],
    paths: [companionPath],
    cacheRoot,
    readSnapshotOnMiss: failOnAnyRequest,
  });
  const secondHistory = await compareOfflineSkillFileHistory({
    identities: [firstIdentity],
    paths: [companionPath],
    cacheRoot,
    readSnapshotOnMiss: failOnAnyRequest,
  });

  assert.equal(supplierCalls, 0);

  // Mutate the first streamed and history buffers and confirm subsequent copies are unaffected.
  firstStream.bytes[0] = 0x99;
  firstHistory[0].observations[0].bytes[0] = 0x88;

  assert.deepEqual(Buffer.from(secondStream.bytes), alphaOriginal);
  assert.deepEqual(
    Buffer.from(secondHistory[0].observations[0].bytes),
    alphaOriginal,
  );
  assert.equal(supplierCalls, 0);
});
