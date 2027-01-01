import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolderBatch } from "../packages/core/src/folder-batch-retry-selection.ts";
import { createCoalescedSnapshotReader } from "../packages/core/src/folder-snapshot-coalescing.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/case-conflict-overlap-retries";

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

function buildSnapshot({ folder, files, message, timestamp }) {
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

  return {
    repository,
    folder,
    commit: objectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: files.map(({ path, bytes }) => ({
      path,
      kind: "file",
      bytes,
      executable: false,
    })),
  };
}

function toIdentity(snapshot) {
  return {
    repository: snapshot.repository,
    folder: snapshot.folder,
    commit: snapshot.commit,
  };
}

function sameIdentity(a, b) {
  return (
    a.repository === b.repository &&
    a.folder === b.folder &&
    a.commit === b.commit
  );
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

async function assertCleanCacheEntries(cacheRoot, expectedCachedCount) {
  const names = await readdir(cacheRoot);
  const entryDirs = names.filter((name) => name.startsWith(".entry-"));
  const publications = names.filter((name) => /^[a-f0-9]{64}$/.test(name));
  assert.equal(
    entryDirs.length,
    expectedCachedCount,
    `expected ${expectedCachedCount} stored entry dir(s), got ${entryDirs.join(", ")}`,
  );
  assert.equal(
    publications.length,
    expectedCachedCount,
    `expected ${expectedCachedCount} publication record(s), got ${publications.join(", ")}`,
  );
}

function createFixtures() {
  const skillBytes = Buffer.from("# Sibling Folder Case Conflict\n");
  const lowerBytes = Buffer.from("lower sibling folder payload\n");
  const upperBytes = Buffer.from("UPPER sibling folder payload\n");
  const validSkillBytes = Buffer.from("# Independent Valid Pin\n");
  const validGuideBytes = Buffer.from("valid tree guide\n");

  const conflictFolder = "skills/sibling-conflict";
  const conflictFiles = [
    { path: "SKILL.md", bytes: skillBytes },
    { path: "notes/alpha.md", bytes: lowerBytes },
    { path: "Notes/beta.md", bytes: upperBytes },
  ];
  const conflictSnapshot = buildSnapshot({
    folder: conflictFolder,
    files: conflictFiles,
    message: "case-conflicting sibling folders",
    timestamp: 1700001001,
  });

  const validFiles = [
    { path: "SKILL.md", bytes: validSkillBytes },
    { path: "refs/guide.md", bytes: validGuideBytes },
  ];
  const validSnapshot = buildSnapshot({
    folder: "skills/valid-tree",
    files: validFiles,
    message: "valid independent skill tree",
    timestamp: 1700001002,
  });

  const correctedFiles = [
    { path: "SKILL.md", bytes: skillBytes },
    { path: "notes-lower/alpha.md", bytes: lowerBytes },
    { path: "notes-upper/beta.md", bytes: upperBytes },
  ];
  const correctedSnapshot = buildSnapshot({
    folder: conflictFolder,
    files: correctedFiles,
    message: "distinct corrected sibling folders",
    timestamp: 1700001003,
  });
  assert.notEqual(correctedSnapshot.commit, conflictSnapshot.commit);

  return {
    conflictSnapshot,
    conflictIdentity: toIdentity(conflictSnapshot),
    validSnapshot,
    validFiles,
    validIdentity: toIdentity(validSnapshot),
    correctedSnapshot,
    correctedFiles,
    correctedIdentity: toIdentity(correctedSnapshot),
  };
}

async function runScenario(t, { reversed }) {
  const rawRoot = await mkdtemp(
    join(
      tmpdir(),
      reversed ? "case-conflict-overlap-rev-" : "case-conflict-overlap-fwd-",
    ),
  );
  const cacheRoot = await realpath(rawRoot);
  t.after(() => rm(rawRoot, { recursive: true, force: true }));

  const {
    conflictSnapshot,
    conflictIdentity,
    validSnapshot,
    validFiles,
    validIdentity,
    correctedSnapshot,
    correctedFiles,
    correctedIdentity,
  } = createFixtures();

  const requests = reversed
    ? [validIdentity, conflictIdentity, conflictIdentity]
    : [conflictIdentity, conflictIdentity, validIdentity];
  const conflictPositions = reversed ? [1, 2] : [0, 1];
  const validPosition = reversed ? 0 : 2;
  const [firstConflictPos, secondConflictPos] = conflictPositions;

  let phase = "unavailable";
  let conflictReads = 0;
  let validReads = 0;
  let correctedReads = 0;
  let conflictGate = null;
  let conflictStarted = null;
  let validGate = null;
  let validStarted = null;

  const coalesced = createCoalescedSnapshotReader(async (identity) => {
    if (phase === "unavailable") {
      throw new Error(`snapshot unavailable: ${identity.folder}`);
    }
    if (sameIdentity(identity, conflictIdentity)) {
      conflictReads++;
      if (conflictStarted) conflictStarted.resolve();
      if (conflictGate) return conflictGate.promise;
      return conflictSnapshot;
    }
    if (sameIdentity(identity, validIdentity)) {
      validReads++;
      if (validStarted) validStarted.resolve();
      if (validGate) return validGate.promise;
      return validSnapshot;
    }
    if (sameIdentity(identity, correctedIdentity)) {
      correctedReads++;
      return correctedSnapshot;
    }
    throw new Error(`unexpected identity: ${JSON.stringify(identity)}`);
  });

  let coalescedConflictEntries = 0;
  let bothConflictCallersAttached = null;
  const readSnapshot = (identity) => {
    if (phase === "fixtures" && sameIdentity(identity, conflictIdentity)) {
      coalescedConflictEntries++;
      if (coalescedConflictEntries === 2 && bothConflictCallersAttached) {
        bothConflictCallersAttached.resolve();
      }
    }
    return coalesced(identity);
  };

  // Initial batch: all pins are synthetically unavailable.
  const batch = await cacheSkillFolderBatch(requests, {
    cacheRoot,
    readSnapshot,
  });
  assert.deepEqual(
    batch.outcomes.map((outcome) => outcome.status),
    ["failed", "failed", "failed"],
  );
  for (const outcome of batch.outcomes) {
    assert.match(String(outcome.error), /snapshot unavailable/);
  }
  await assertCleanCacheEntries(cacheRoot, 0);

  // Overlapping retry selections share one coalesced failing snapshot read
  // across both conflicting positions while the valid pin succeeds independently.
  phase = "fixtures";
  coalescedConflictEntries = 0;
  bothConflictCallersAttached = deferred();
  conflictGate = deferred();
  conflictStarted = deferred();
  validGate = deferred();
  validStarted = deferred();

  const retryA = batch.retry([firstConflictPos, validPosition]);
  await Promise.all([conflictStarted.promise, validStarted.promise]);

  const retryB = batch.retry([secondConflictPos]);
  await bothConflictCallersAttached.promise;
  assert.equal(
    conflictReads,
    1,
    "overlapping retry selections must share one coalesced conflict read",
  );
  assert.equal(validReads, 1);

  // Resolve the valid pin first, then release the shared failing snapshot.
  validGate.resolve(validSnapshot);
  conflictGate.resolve(conflictSnapshot);
  const [outcomesA, outcomesB] = await Promise.all([retryA, retryB]);
  assert.equal(outcomesA, outcomesB);

  assert.equal(conflictReads, 1);
  assert.equal(validReads, 1);

  // Both conflicting positions must be rejected with a portable path error.
  for (const pos of conflictPositions) {
    assert.equal(outcomesA[pos].status, "failed");
    assert.match(
      String(outcomesA[pos].error),
      /Duplicate portable snapshot path/,
    );
  }
  assert.equal(outcomesA[validPosition].status, "cached");
  assert.deepEqual(outcomesA[validPosition].value.files, [
    "SKILL.md",
    "refs/guide.md",
  ]);

  // No readable partial copy exists for the conflicting pin; only the valid pin is stored.
  await assertCleanCacheEntries(cacheRoot, 1);
  await assert.rejects(
    () => readOffline(cacheRoot, conflictIdentity),
    /reader disabled for offline check/,
  );

  const validOffline = await readOffline(cacheRoot, validIdentity);
  assert.deepEqual(validOffline.files, ["SKILL.md", "refs/guide.md"]);
  await assertFileBytes(validOffline.path, validFiles);

  // Distinct corrected commit succeeds using the same coalesced reader and reopens offline.
  conflictGate = null;
  conflictStarted = null;
  validGate = null;
  validStarted = null;

  const correctedBatch = await cacheSkillFolderBatch([correctedIdentity], {
    cacheRoot,
    readSnapshot,
  });
  assert.equal(correctedReads, 1);
  assert.equal(correctedBatch.outcomes[0].status, "cached");

  const correctedOffline = await readOffline(cacheRoot, correctedIdentity);
  assert.deepEqual(correctedOffline.files, [
    "SKILL.md",
    "notes-lower/alpha.md",
    "notes-upper/beta.md",
  ]);
  await assertFileBytes(correctedOffline.path, correctedFiles);
  assert.notEqual(correctedOffline.path, validOffline.path);

  // Two valid entries exist (valid tree + corrected tree); original conflict stays rejected.
  await assertCleanCacheEntries(cacheRoot, 2);
  await assert.rejects(
    () => readOffline(cacheRoot, conflictIdentity),
    /reader disabled for offline check/,
  );

  // Retrying the original conflicting positions after caching the corrected commit still rejects.
  coalescedConflictEntries = 0;
  bothConflictCallersAttached = deferred();
  conflictGate = deferred();
  conflictStarted = deferred();
  const retryAfterFixPromise = batch.retry(conflictPositions);
  await Promise.all([
    conflictStarted.promise,
    bothConflictCallersAttached.promise,
  ]);
  assert.equal(conflictReads, 2);
  conflictGate.resolve(conflictSnapshot);
  const retryAfterFix = await retryAfterFixPromise;
  assert.equal(conflictReads, 2);
  for (const pos of conflictPositions) {
    assert.equal(retryAfterFix[pos].status, "failed");
    assert.match(
      String(retryAfterFix[pos].error),
      /Duplicate portable snapshot path/,
    );
  }
  await assertCleanCacheEntries(cacheRoot, 2);
}

test("overlapping batch retries coalesce case-conflicting sibling folders while valid pin succeeds (forward order)", async (t) => {
  await runScenario(t, { reversed: false });
});

test("overlapping batch retries coalesce case-conflicting sibling folders while valid pin succeeds (reversed order)", async (t) => {
  await runScenario(t, { reversed: true });
});
