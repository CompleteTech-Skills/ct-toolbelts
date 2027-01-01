import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { streamOfflineSkillFolderFiles } from "../packages/core/src/offline-folder-copy-stream.ts";

const repository = "example-org/interleaved-stream-fixture";
const folder = "skills/interleaved";
const sharedSkillText = "shared fixture skill\n";

const objectId = (type, body) =>
  createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");

function snapshot(files, marker) {
  const entries = Object.entries(files).map(([path, value]) => ({
    path,
    kind: "file",
    executable: false,
    bytes: Buffer.from(value),
  }));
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
  for (const entry of entries) addFile(`${folder}/${entry.path}`, entry.bytes);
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
  return {
    repository,
    folder,
    commit: objectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries,
  };
}

function pinIdentity(fixture) {
  return {
    repository: fixture.repository,
    folder: fixture.folder,
    commit: fixture.commit,
  };
}

function normalizeResult(result) {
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
  assert.equal("bytes" in result, false);
  return base;
}

function buildExpected(requestOrder, fileMaps, selectedFiles) {
  const expected = [];
  for (const [requestIndex, fixture] of requestOrder.entries()) {
    const fileMap = fileMaps.get(fixture.commit);
    const identity = pinIdentity(fixture);
    for (const [fileIndex, path] of selectedFiles.entries()) {
      if (Object.hasOwn(fileMap, path)) {
        expected.push({
          requestIndex,
          fileIndex,
          identity,
          path,
          status: "read",
          bytes: Buffer.from(fileMap[path]),
        });
      } else {
        expected.push({
          requestIndex,
          fileIndex,
          identity,
          path,
          status: "missing-file",
        });
      }
    }
  }
  return expected;
}

test("interleaved streams in opposite pin orders stay isolated across early close and offline reopen", async (t) => {
  const rawRoot = await mkdtemp(join(tmpdir(), "interleaved-folder-streams-"));
  const root = await realpath(rawRoot);
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot);

  const firstFiles = {
    "SKILL.md": sharedSkillText,
    "companion.txt": "companion bytes from first revision",
    "only-in-first.txt": "present only in first revision",
  };
  const secondFiles = {
    "SKILL.md": sharedSkillText,
    "companion.txt": "companion bytes from second revision",
  };

  const first = snapshot(firstFiles, "first revision");
  const second = snapshot(secondFiles, "second revision");
  assert.notEqual(first.commit, second.commit);

  const snapshots = new Map([
    [first.commit, first],
    [second.commit, second],
  ]);
  const fileMaps = new Map([
    [first.commit, firstFiles],
    [second.commit, secondFiles],
  ]);

  const selectedFiles = [
    "SKILL.md",
    "companion.txt",
    "only-in-first.txt",
    "companion.txt",
  ];
  const batchSize = 2;

  const forwardRequests = [
    { ...pinIdentity(first), files: selectedFiles },
    { ...pinIdentity(second), files: selectedFiles },
  ];
  const reverseRequests = [
    { ...pinIdentity(second), files: selectedFiles },
    { ...pinIdentity(first), files: selectedFiles },
  ];

  const missCounts = new Map();
  const readSnapshotOnMiss = async (identity) => {
    missCounts.set(identity.commit, (missCounts.get(identity.commit) ?? 0) + 1);
    const found = snapshots.get(identity.commit);
    if (!found) throw new Error(`unexpected commit ${identity.commit}`);
    return found;
  };

  const expectedForward = buildExpected(
    [first, second],
    fileMaps,
    selectedFiles,
  );
  const expectedReverse = buildExpected(
    [second, first],
    fileMaps,
    selectedFiles,
  );

  const forward = streamOfflineSkillFolderFiles(
    { cacheRoot, requests: forwardRequests, readSnapshotOnMiss },
    batchSize,
  );
  const reverse = streamOfflineSkillFolderFiles(
    { cacheRoot, requests: reverseRequests, readSnapshotOnMiss },
    batchSize,
  );

  const forwardActual = [];
  const reverseActual = [];

  // Step 1: Pause each iterator inside its first batch (fileIndex 0: SKILL.md).
  const f0 = await forward.next();
  assert.equal(f0.done, false);
  forwardActual.push(normalizeResult(f0.value));

  const r0 = await reverse.next();
  assert.equal(r0.done, false);
  reverseActual.push(normalizeResult(r0.value));

  // Step 2: Alternate reads across batch 0 (fileIndex 1: companion.txt)
  // and into batch 1 (fileIndex 2: only-in-first.txt).
  const f1 = await forward.next();
  assert.equal(f1.done, false);
  forwardActual.push(normalizeResult(f1.value));
  // Mutate the yielded bytes to verify later reads remain intact.
  f1.value.bytes[0] = 0xff;

  const r1 = await reverse.next();
  assert.equal(r1.done, false);
  reverseActual.push(normalizeResult(r1.value));

  const f2 = await forward.next();
  assert.equal(f2.done, false);
  forwardActual.push(normalizeResult(f2.value));

  const r2 = await reverse.next();
  assert.equal(r2.done, false);
  reverseActual.push(normalizeResult(r2.value));

  // Verify the early-closing stream saw its own pin's bytes and missing file.
  assert.deepEqual(reverseActual, expectedReverse.slice(0, 3));

  // Step 3: Close the reverse stream early inside batch 1 of request 0.
  const closed = await reverse.return();
  assert.deepEqual(closed, { done: true, value: undefined });
  assert.deepEqual(await reverse.next(), { done: true, value: undefined });

  // Step 4: Drain the surviving forward stream across the revision boundary.
  for (;;) {
    const next = await forward.next();
    if (next.done) break;
    forwardActual.push(normalizeResult(next.value));
  }

  assert.deepEqual(forwardActual, expectedForward);
  assert.equal(missCounts.get(first.commit), 1);
  assert.equal(missCounts.get(second.commit), 1);

  // Step 5: Reopen both cached pins with a reader that fails on any miss.
  const failOnMiss = async (identity) => {
    throw new Error(`unexpected cache miss for ${identity.commit}`);
  };
  const reopened = [];
  for await (const result of streamOfflineSkillFolderFiles(
    {
      cacheRoot,
      requests: reverseRequests,
      readSnapshotOnMiss: failOnMiss,
    },
    batchSize,
  )) {
    reopened.push(normalizeResult(result));
  }

  assert.deepEqual(reopened, expectedReverse);
});
