import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolderBatch } from "../packages/core/src/folder-batch-retry-selection.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/case-retry-shared-batch";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${bytes.length}\0`), bytes]))
    .digest("hex");
}

function makeTree(items) {
  const sorted = [...items].sort(([modeA, nameA], [modeB, nameB]) =>
    Buffer.compare(
      Buffer.from(`${nameA}${modeA === "40000" ? "/" : ""}`),
      Buffer.from(`${nameB}${modeB === "40000" ? "/" : ""}`),
    ),
  );
  return Buffer.concat(
    sorted.flatMap(([mode, name, id]) => [
      Buffer.from(`${mode} ${name}\0`),
      Buffer.from(id, "hex"),
    ]),
  );
}

function buildSnapshot({ folder, files, message, timestamp, reverse = false }) {
  const trees = {};
  const recordTree = (items) => {
    const body = makeTree(items);
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const nested = new Map();
  const ensureDir = (dirPath) => {
    let current = nested;
    for (const segment of dirPath.split("/")) {
      if (!current.has(segment)) current.set(segment, new Map());
      current = current.get(segment);
    }
    return current;
  };

  for (const { path, bytes } of files) {
    const segments = path.split("/");
    const parent =
      segments.length > 1 ? ensureDir(segments.slice(0, -1).join("/")) : nested;
    parent.set(segments.at(-1), {
      mode: "100644",
      id: objectId("blob", bytes),
    });
  }

  const writeTree = (node) =>
    recordTree(
      [...node.entries()].map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, writeTree(value)]
          : [value.mode, name, value.id],
      ),
    );

  let rootTree = writeTree(nested);
  for (const segment of folder.split("/").reverse()) {
    rootTree = recordTree([["40000", segment, rootTree]]);
  }

  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );

  const entries = files.map(({ path, bytes }) => ({
    path,
    kind: "file",
    bytes,
    executable: false,
  }));
  if (reverse) entries.reverse();

  return {
    repository,
    folder,
    commit: objectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries,
  };
}

function toIdentity(snapshot) {
  return {
    repository: snapshot.repository,
    folder: snapshot.folder,
    commit: snapshot.commit,
  };
}

async function readOffline(cacheRoot, identity) {
  return cacheSkillFolder({
    ...identity,
    cacheRoot,
    readSnapshot: async () => {
      throw new Error("reader disabled for offline check");
    },
  });
}

async function assertFileBytes(cachedPath, expectedFiles) {
  for (const { path, bytes } of expectedFiles) {
    const actual = await readFile(join(cachedPath, ...path.split("/")));
    assert.deepEqual(actual, bytes, `byte mismatch for ${path}`);
  }
}

test("overlapping retries share failure for case-colliding files while preserving a valid batch pin and accepting a distinct fixed commit", async (t) => {
  const rawRoot = await mkdtemp(join(tmpdir(), "folder-case-retry-batch-"));
  const cacheRoot = await realpath(rawRoot);
  t.after(() => rm(rawRoot, { recursive: true, force: true }));

  const skillBytes = Buffer.from("# Case Retry Fixture\n");
  const lowerBytes = Buffer.from("lower\n");
  const upperBytes = Buffer.from("UPPER\n");
  const validGuideBytes = Buffer.from("independent valid guide\n");

  const collidingFolder = "skills/case-retry";
  const collidingFiles = [
    { path: "SKILL.md", bytes: skillBytes },
    { path: "ref/a.md", bytes: lowerBytes },
    { path: "ref/A.md", bytes: upperBytes },
  ];
  const collidingForward = buildSnapshot({
    folder: collidingFolder,
    files: collidingFiles,
    message: "colliding forward order",
    timestamp: 1700000201,
    reverse: false,
  });
  const collidingReverse = buildSnapshot({
    folder: collidingFolder,
    files: collidingFiles,
    message: "colliding forward order",
    timestamp: 1700000201,
    reverse: true,
  });
  assert.equal(collidingForward.commit, collidingReverse.commit);

  const validFiles = [
    { path: "SKILL.md", bytes: Buffer.from("# Valid Pin Fixture\n") },
    { path: "ref/guide.md", bytes: validGuideBytes },
  ];
  const validPin = buildSnapshot({
    folder: "skills/valid-pin",
    files: validFiles,
    message: "independent valid pin",
    timestamp: 1700000202,
  });

  const fixedFiles = [
    { path: "SKILL.md", bytes: skillBytes },
    { path: "ref/a-lower.md", bytes: lowerBytes },
    { path: "ref/a-upper.md", bytes: upperBytes },
  ];
  const fixedCommit = buildSnapshot({
    folder: collidingFolder,
    files: fixedFiles,
    message: "fixed unique filenames",
    timestamp: 1700000203,
  });
  assert.notEqual(fixedCommit.commit, collidingForward.commit);

  const collidingIdentity = toIdentity(collidingForward);
  const validIdentity = toIdentity(validPin);
  const fixedIdentity = toIdentity(fixedCommit);

  const requests = [collidingIdentity, validIdentity];
  const attemptsByPosition = [0, 0];
  let activeSnapshot = collidingForward;
  let activeGate = null;
  let activeStarted = null;

  const readSnapshot = async (identity) => {
    const position = requests.findIndex(
      (item) =>
        item.repository === identity.repository &&
        item.folder === identity.folder &&
        item.commit === identity.commit,
    );
    assert.notEqual(position, -1, "unexpected identity passed to reader");
    attemptsByPosition[position]++;
    if (position === 1) return validPin;
    if (activeStarted) activeStarted.resolve();
    if (activeGate) return activeGate.promise;
    return activeSnapshot;
  };

  // Initial batch: position 0 fails due to case collision; position 1 succeeds.
  const batch = await cacheSkillFolderBatch(requests, {
    cacheRoot,
    readSnapshot,
  });
  assert.equal(attemptsByPosition[0], 1);
  assert.equal(attemptsByPosition[1], 1);
  assert.equal(batch.outcomes[0].status, "failed");
  assert.match(
    String(batch.outcomes[0].error),
    /Duplicate portable snapshot path/,
  );
  assert.equal(batch.outcomes[1].status, "cached");
  assert.deepEqual(batch.outcomes[1].value.files, ["SKILL.md", "ref/guide.md"]);

  // Verify independent valid pin is readable offline and colliding pin is not cached.
  const validOfflineInitial = await readOffline(cacheRoot, validIdentity);
  assert.deepEqual(validOfflineInitial.files, ["SKILL.md", "ref/guide.md"]);
  await assertFileBytes(validOfflineInitial.path, validFiles);
  await assert.rejects(
    () => readOffline(cacheRoot, collidingIdentity),
    /reader disabled for offline check/,
  );

  // Overlapping retries for position 0 with forward file order share one attempt.
  activeSnapshot = collidingForward;
  activeGate = deferred();
  activeStarted = deferred();
  const forwardRetryA = batch.retry([0]);
  await activeStarted.promise;
  const forwardRetryB = batch.retry([0, 1]);
  assert.equal(attemptsByPosition[0], 2);
  assert.equal(attemptsByPosition[1], 1);

  activeGate.resolve(collidingForward);
  const [forwardOutcomesA, forwardOutcomesB] = await Promise.all([
    forwardRetryA,
    forwardRetryB,
  ]);
  assert.equal(forwardOutcomesA, forwardOutcomesB);
  assert.equal(forwardOutcomesA[0].status, "failed");
  assert.equal(forwardOutcomesB[0].status, "failed");
  assert.match(
    String(forwardOutcomesA[0].error),
    /Duplicate portable snapshot path/,
  );
  assert.equal(attemptsByPosition[0], 2);
  assert.equal(attemptsByPosition[1], 1);

  // Repeat the rejected read with reversed file order and overlapping callers.
  activeSnapshot = collidingReverse;
  activeGate = deferred();
  activeStarted = deferred();
  const reverseRetryA = batch.retry([0]);
  await activeStarted.promise;
  const reverseRetryB = batch.retry([0]);
  assert.equal(attemptsByPosition[0], 3);
  assert.equal(attemptsByPosition[1], 1);

  activeGate.resolve(collidingReverse);
  const [reverseOutcomesA, reverseOutcomesB] = await Promise.all([
    reverseRetryA,
    reverseRetryB,
  ]);
  assert.equal(reverseOutcomesA, reverseOutcomesB);
  assert.equal(reverseOutcomesA[0].status, "failed");
  assert.equal(reverseOutcomesB[0].status, "failed");
  assert.match(
    String(reverseOutcomesA[0].error),
    /Duplicate portable snapshot path/,
  );
  assert.equal(attemptsByPosition[0], 3);
  assert.equal(attemptsByPosition[1], 1);

  // Valid pin remains readable offline after both rejected retry rounds.
  const validOfflineAfterRetries = await readOffline(cacheRoot, validIdentity);
  assert.deepEqual(validOfflineAfterRetries.files, [
    "SKILL.md",
    "ref/guide.md",
  ]);
  await assertFileBytes(validOfflineAfterRetries.path, validFiles);
  await assert.rejects(
    () => readOffline(cacheRoot, collidingIdentity),
    /reader disabled for offline check/,
  );

  // Supply a distinct valid commit in the same cache root and verify both files materialize uniquely.
  let fixedAttempts = 0;
  const fixedBatch = await cacheSkillFolderBatch([fixedIdentity], {
    cacheRoot,
    readSnapshot: async (identity) => {
      assert.deepEqual(identity, fixedIdentity);
      fixedAttempts++;
      return fixedCommit;
    },
  });
  assert.equal(fixedAttempts, 1);
  assert.equal(fixedBatch.outcomes[0].status, "cached");

  const fixedOffline = await readOffline(cacheRoot, fixedIdentity);
  assert.deepEqual(fixedOffline.files, [
    "SKILL.md",
    "ref/a-lower.md",
    "ref/a-upper.md",
  ]);
  const foldedNames = new Set(
    fixedOffline.files.map((name) => name.normalize("NFD").toLowerCase()),
  );
  assert.equal(foldedNames.size, fixedOffline.files.length);
  await assertFileBytes(fixedOffline.path, fixedFiles);
  assert.notEqual(fixedOffline.path, validOfflineAfterRetries.path);

  // Valid pin stays intact offline and colliding commit still misses offline.
  const validOfflineFinal = await readOffline(cacheRoot, validIdentity);
  assert.deepEqual(validOfflineFinal.files, ["SKILL.md", "ref/guide.md"]);
  await assertFileBytes(validOfflineFinal.path, validFiles);
  await assert.rejects(
    () => readOffline(cacheRoot, collidingIdentity),
    /reader disabled for offline check/,
  );
});
