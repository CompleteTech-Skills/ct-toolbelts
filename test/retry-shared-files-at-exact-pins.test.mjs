import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runRenamedFileRetry } from "../packages/core/src/folder-retry-renamed-files.ts";
import { inventoryOfflineFolderPins } from "../packages/core/src/folder-pin-offline-inventory.ts";
import { summarizeOfflineFolderStorage } from "../packages/core/src/offline-folder-storage-sharing.ts";
import {
  cacheSkillFolder,
  canonicalRepository,
} from "../packages/core/src/skill-folder-cache.ts";

const bareRepository = "example-org/retry-shared-files";
const githubRepository = "github.com/Example-Org/Retry-Shared-Files";
const folder = "skills/shared-pin-check";

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${bytes.length}\0`), bytes]))
    .digest("hex");
}

function encodeTree(entries) {
  const sorted = [...entries].sort((left, right) => {
    const a = Buffer.from(`${left[1]}${left[0] === "40000" ? "/" : ""}`);
    const b = Buffer.from(`${right[1]}${right[0] === "40000" ? "/" : ""}`);
    return Buffer.compare(a, b);
  });
  return Buffer.concat(
    sorted.flatMap(([mode, name, id]) => [
      Buffer.from(`${mode} ${name}\0`),
      Buffer.from(id, "hex"),
    ]),
  );
}

function buildSnapshot(repository, targetFolder, files, marker) {
  const root = new Map();
  const entryList = [];
  for (const relativePath of Object.keys(files).sort()) {
    const bytes = files[relativePath];
    assert.ok(bytes instanceof Uint8Array);
    const parts = `${targetFolder}/${relativePath}`.split("/");
    let node = root;
    for (const segment of parts.slice(0, -1)) {
      if (!node.has(segment)) node.set(segment, new Map());
      node = node.get(segment);
    }
    node.set(parts.at(-1), Buffer.from(bytes));
    entryList.push({
      path: relativePath,
      kind: "file",
      executable: false,
      bytes: new Uint8Array(bytes),
    });
  }

  const trees = {};
  function addTree(directory) {
    const entries = [...directory].map(([name, value]) =>
      value instanceof Map
        ? ["40000", name, addTree(value)]
        : ["100644", name, objectId("blob", value)],
    );
    const body = encodeTree(entries);
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  }

  const rootId = addTree(root);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootId}\nauthor ${author}\ncommitter ${author}\n\nsynthetic revision ${marker}\n`,
  );
  const commit = objectId("commit", commitBody);

  return {
    repository,
    folder: targetFolder,
    commit,
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: entryList,
  };
}

function createDiskReader() {
  const reads = [];
  return {
    reads,
    async readFile(folderPath, relativePath) {
      reads.push({ folderPath, relativePath });
      return new Uint8Array(
        await readFile(join(folderPath, ...relativePath.split("/"))),
      );
    },
  };
}

function toStorageRequests(pins, results) {
  return pins.map((identity, index) => ({
    identity: { ...identity },
    result: results[index],
  }));
}

function totalBytes(files) {
  return Object.values(files).reduce((sum, bytes) => sum + bytes.byteLength, 0);
}

function summarizeResults(results) {
  return results.map(({ requestIndex, fileIndex, identity, path, status }) => ({
    requestIndex,
    fileIndex,
    repository: identity.repository,
    folder: identity.folder,
    commit: identity.commit,
    path,
    status,
  }));
}

test("second offline reader gets exact bytes and accurate common storage after retrying a duplicated middle pin", async (t) => {
  const rawRoot = await mkdtemp(join(tmpdir(), "retry-shared-pins-"));
  const cacheRoot = await realpath(rawRoot);
  t.after(() => rm(rawRoot, { recursive: true, force: true }));

  assert.equal(
    canonicalRepository(bareRepository),
    canonicalRepository(githubRepository),
  );

  const stableSkill = Buffer.from(
    "# Shared Pin Skill\nstable header\n",
    "utf8",
  );
  const notesV1 = Buffer.from("status=alpha-v1\n", "utf8");
  const notesV2SameLength = Buffer.from("status=alpha-v2\n", "utf8");
  const companionBytes = Buffer.from("companion reference text\n", "utf8");

  assert.equal(notesV1.byteLength, notesV2SameLength.byteLength);

  const fixtures = [
    {
      "SKILL.md": stableSkill,
      "docs/old-companion.md": companionBytes,
      "notes.txt": notesV1,
    },
    {
      "SKILL.md": stableSkill,
      "docs/new-companion.md": companionBytes,
      "notes.txt": notesV2SameLength,
    },
    {
      "SKILL.md": stableSkill,
      "docs/old-companion.md": companionBytes,
      "notes.txt": notesV1,
    },
  ];

  const snapshots = fixtures.map((files, index) =>
    buildSnapshot(bareRepository, folder, files, index + 1),
  );
  const [snap1, snap2, snap3] = snapshots;
  const [c1, c2, c3] = snapshots.map((item) => item.commit);
  assert.notEqual(c1, c2);
  assert.notEqual(c2, c3);
  assert.notEqual(c1, c3);

  const byCommit = new Map(snapshots.map((snap) => [snap.commit, snap]));
  const requestedFiles = [
    "SKILL.md",
    "notes.txt",
    "docs/old-companion.md",
    "docs/new-companion.md",
  ];

  const requests = [
    { repository: bareRepository, folder, commit: c1, files: requestedFiles },
    { repository: bareRepository, folder, commit: c2, files: requestedFiles },
    { repository: githubRepository, folder, commit: c2, files: requestedFiles },
    { repository: bareRepository, folder, commit: c3, files: requestedFiles },
  ];

  const inventoryPins = [
    { repository: bareRepository, folder, commit: c1 },
    { repository: bareRepository, folder, commit: c2 },
    { repository: githubRepository, folder, commit: c2 },
    { repository: bareRepository, folder, commit: c3 },
  ];

  const fetchCalls = [];
  let middleAvailable = false;
  const readSnapshot = async (identity) => {
    fetchCalls.push({ ...identity });
    assert.equal(identity.folder, folder);
    assert.equal(
      canonicalRepository(identity.repository),
      canonicalRepository(bareRepository),
    );
    const match = byCommit.get(identity.commit);
    assert.ok(match, "reader must only receive pinned synthetic commits");
    if (identity.commit === c2 && !middleAvailable) {
      throw new Error("middle pin temporarily unavailable");
    }
    return {
      ...match,
      repository: identity.repository,
    };
  };

  const run = await runRenamedFileRetry({
    requests,
    cacheRoot,
    readSnapshot,
  });

  // Initial pass: c1 and c3 succeed; both spellings of c2 report missing-pin.
  assert.deepEqual(summarizeResults(run.results), [
    {
      requestIndex: 0,
      fileIndex: 0,
      repository: bareRepository,
      folder,
      commit: c1,
      path: "SKILL.md",
      status: "read",
    },
    {
      requestIndex: 0,
      fileIndex: 1,
      repository: bareRepository,
      folder,
      commit: c1,
      path: "notes.txt",
      status: "read",
    },
    {
      requestIndex: 0,
      fileIndex: 2,
      repository: bareRepository,
      folder,
      commit: c1,
      path: "docs/old-companion.md",
      status: "read",
    },
    {
      requestIndex: 0,
      fileIndex: 3,
      repository: bareRepository,
      folder,
      commit: c1,
      path: "docs/new-companion.md",
      status: "missing-file",
    },
    {
      requestIndex: 1,
      fileIndex: 0,
      repository: bareRepository,
      folder,
      commit: c2,
      path: "SKILL.md",
      status: "missing-pin",
    },
    {
      requestIndex: 1,
      fileIndex: 1,
      repository: bareRepository,
      folder,
      commit: c2,
      path: "notes.txt",
      status: "missing-pin",
    },
    {
      requestIndex: 1,
      fileIndex: 2,
      repository: bareRepository,
      folder,
      commit: c2,
      path: "docs/old-companion.md",
      status: "missing-pin",
    },
    {
      requestIndex: 1,
      fileIndex: 3,
      repository: bareRepository,
      folder,
      commit: c2,
      path: "docs/new-companion.md",
      status: "missing-pin",
    },
    {
      requestIndex: 2,
      fileIndex: 0,
      repository: githubRepository,
      folder,
      commit: c2,
      path: "SKILL.md",
      status: "missing-pin",
    },
    {
      requestIndex: 2,
      fileIndex: 1,
      repository: githubRepository,
      folder,
      commit: c2,
      path: "notes.txt",
      status: "missing-pin",
    },
    {
      requestIndex: 2,
      fileIndex: 2,
      repository: githubRepository,
      folder,
      commit: c2,
      path: "docs/old-companion.md",
      status: "missing-pin",
    },
    {
      requestIndex: 2,
      fileIndex: 3,
      repository: githubRepository,
      folder,
      commit: c2,
      path: "docs/new-companion.md",
      status: "missing-pin",
    },
    {
      requestIndex: 3,
      fileIndex: 0,
      repository: bareRepository,
      folder,
      commit: c3,
      path: "SKILL.md",
      status: "read",
    },
    {
      requestIndex: 3,
      fileIndex: 1,
      repository: bareRepository,
      folder,
      commit: c3,
      path: "notes.txt",
      status: "read",
    },
    {
      requestIndex: 3,
      fileIndex: 2,
      repository: bareRepository,
      folder,
      commit: c3,
      path: "docs/old-companion.md",
      status: "read",
    },
    {
      requestIndex: 3,
      fileIndex: 3,
      repository: bareRepository,
      folder,
      commit: c3,
      path: "docs/new-companion.md",
      status: "missing-file",
    },
  ]);

  const initialSkillBytesC1 = run.results[0].bytes;
  const initialNotesBytesC1 = run.results[1].bytes;
  const initialCompanionBytesC1 = run.results[2].bytes;
  const initialSkillBytesC3 = run.results[12].bytes;
  const initialNotesBytesC3 = run.results[13].bytes;
  const initialCompanionBytesC3 = run.results[14].bytes;

  // Fresh inventory before recovery deduplicates the two spellings of c2.
  const beforeOpens = [];
  const beforeInventory = await inventoryOfflineFolderPins({
    cacheRoot,
    pins: inventoryPins,
    onCacheOpen: (identity) => beforeOpens.push({ ...identity }),
  });
  assert.deepEqual(
    beforeInventory.map((result) => result.status),
    ["available", "missing", "missing", "available"],
  );
  assert.equal(beforeOpens.length, 3);
  assert.deepEqual(
    beforeOpens.map((entry) => entry.commit),
    [c1, c2, c3],
  );

  const beforeReader = createDiskReader();
  const beforeSummary = await summarizeOfflineFolderStorage({
    requests: toStorageRequests(inventoryPins, beforeInventory),
    readFile: beforeReader.readFile,
  });
  const beforeSnapshot = structuredClone(beforeSummary);

  assert.equal(beforeSummary.groups.length, 1);
  const beforeGroup = beforeSummary.groups[0];
  assert.equal(beforeGroup.repository, bareRepository);
  assert.equal(beforeGroup.folder, folder);
  assert.equal(beforeGroup.requestedRevisionCount, 3);
  assert.equal(beforeGroup.availableRevisionCount, 2);
  assert.equal(beforeGroup.emptyRevisionCount, 0);
  assert.deepEqual(beforeGroup.missingCommits, [c2]);
  assert.deepEqual(beforeGroup.unreadableCommits, []);
  assert.equal(beforeGroup.incompleteComparison, true);
  assert.equal(
    beforeGroup.totalLogicalBytesAcrossAvailable,
    totalBytes(fixtures[0]) + totalBytes(fixtures[2]),
  );
  // Before c2 is cached, c1 and c3 share all three files identically.
  assert.deepEqual(beforeGroup.commonPaths, [
    "SKILL.md",
    "docs/old-companion.md",
    "notes.txt",
  ]);
  assert.equal(beforeGroup.commonFileCount, 3);
  assert.equal(
    beforeGroup.commonBytes,
    stableSkill.byteLength + companionBytes.byteLength + notesV1.byteLength,
  );
  assert.deepEqual(beforeGroup.revisions, [
    {
      commit: c1,
      requestCount: 1,
      status: "available",
      fileCount: 3,
      logicalBytes: totalBytes(fixtures[0]),
      empty: false,
    },
    {
      commit: c2,
      requestCount: 2,
      status: "missing",
      fileCount: null,
      logicalBytes: null,
      empty: null,
    },
    {
      commit: c3,
      requestCount: 1,
      status: "available",
      fileCount: 3,
      logicalBytes: totalBytes(fixtures[2]),
      empty: false,
    },
  ]);
  assert.deepEqual(beforeSummary.totals, {
    groupCount: 1,
    requestedPinCount: 4,
    uniqueRevisionCount: 3,
    availableRevisionCount: 2,
    emptyRevisionCount: 0,
    missingRevisionCount: 1,
    unreadableRevisionCount: 0,
    incompleteGroupCount: 1,
  });
  assert.equal(beforeReader.reads.length, 6);

  // Recover the middle pin through folder-retry-renamed-files.
  middleAvailable = true;
  fetchCalls.length = 0;
  const afterRetry = await run.retryFailedPins();

  assert.ok(fetchCalls.length >= 1);
  assert.ok(fetchCalls.every((call) => call.commit === c2));

  assert.deepEqual(summarizeResults(afterRetry), [
    {
      requestIndex: 0,
      fileIndex: 0,
      repository: bareRepository,
      folder,
      commit: c1,
      path: "SKILL.md",
      status: "read",
    },
    {
      requestIndex: 0,
      fileIndex: 1,
      repository: bareRepository,
      folder,
      commit: c1,
      path: "notes.txt",
      status: "read",
    },
    {
      requestIndex: 0,
      fileIndex: 2,
      repository: bareRepository,
      folder,
      commit: c1,
      path: "docs/old-companion.md",
      status: "read",
    },
    {
      requestIndex: 0,
      fileIndex: 3,
      repository: bareRepository,
      folder,
      commit: c1,
      path: "docs/new-companion.md",
      status: "missing-file",
    },
    {
      requestIndex: 1,
      fileIndex: 0,
      repository: bareRepository,
      folder,
      commit: c2,
      path: "SKILL.md",
      status: "read",
    },
    {
      requestIndex: 1,
      fileIndex: 1,
      repository: bareRepository,
      folder,
      commit: c2,
      path: "notes.txt",
      status: "read",
    },
    {
      requestIndex: 1,
      fileIndex: 2,
      repository: bareRepository,
      folder,
      commit: c2,
      path: "docs/old-companion.md",
      status: "missing-file",
    },
    {
      requestIndex: 1,
      fileIndex: 3,
      repository: bareRepository,
      folder,
      commit: c2,
      path: "docs/new-companion.md",
      status: "read",
    },
    {
      requestIndex: 2,
      fileIndex: 0,
      repository: githubRepository,
      folder,
      commit: c2,
      path: "SKILL.md",
      status: "read",
    },
    {
      requestIndex: 2,
      fileIndex: 1,
      repository: githubRepository,
      folder,
      commit: c2,
      path: "notes.txt",
      status: "read",
    },
    {
      requestIndex: 2,
      fileIndex: 2,
      repository: githubRepository,
      folder,
      commit: c2,
      path: "docs/old-companion.md",
      status: "missing-file",
    },
    {
      requestIndex: 2,
      fileIndex: 3,
      repository: githubRepository,
      folder,
      commit: c2,
      path: "docs/new-companion.md",
      status: "read",
    },
    {
      requestIndex: 3,
      fileIndex: 0,
      repository: bareRepository,
      folder,
      commit: c3,
      path: "SKILL.md",
      status: "read",
    },
    {
      requestIndex: 3,
      fileIndex: 1,
      repository: bareRepository,
      folder,
      commit: c3,
      path: "notes.txt",
      status: "read",
    },
    {
      requestIndex: 3,
      fileIndex: 2,
      repository: bareRepository,
      folder,
      commit: c3,
      path: "docs/old-companion.md",
      status: "read",
    },
    {
      requestIndex: 3,
      fileIndex: 3,
      repository: bareRepository,
      folder,
      commit: c3,
      path: "docs/new-companion.md",
      status: "missing-file",
    },
  ]);

  // Previously cached byte buffers remain untouched across retry.
  assert.strictEqual(afterRetry[0].bytes, initialSkillBytesC1);
  assert.strictEqual(afterRetry[1].bytes, initialNotesBytesC1);
  assert.strictEqual(afterRetry[2].bytes, initialCompanionBytesC1);
  assert.strictEqual(afterRetry[12].bytes, initialSkillBytesC3);
  assert.strictEqual(afterRetry[13].bytes, initialNotesBytesC3);
  assert.strictEqual(afterRetry[14].bytes, initialCompanionBytesC3);

  // Fresh inventory after recovery sees all pins available and still deduplicates c2.
  const afterOpens = [];
  const afterInventory = await inventoryOfflineFolderPins({
    cacheRoot,
    pins: inventoryPins,
    onCacheOpen: (identity) => afterOpens.push({ ...identity }),
  });
  assert.deepEqual(
    afterInventory.map((result) => result.status),
    ["available", "available", "available", "available"],
  );
  assert.equal(afterOpens.length, 3);
  assert.deepEqual(
    afterOpens.map((entry) => entry.commit),
    [c1, c2, c3],
  );

  const afterReader = createDiskReader();
  const afterSummary = await summarizeOfflineFolderStorage({
    requests: toStorageRequests(inventoryPins, afterInventory),
    readFile: afterReader.readFile,
  });

  assert.equal(afterSummary.groups.length, 1);
  const afterGroup = afterSummary.groups[0];
  assert.equal(afterGroup.repository, bareRepository);
  assert.equal(afterGroup.folder, folder);
  assert.equal(afterGroup.requestedRevisionCount, 3);
  assert.equal(afterGroup.availableRevisionCount, 3);
  assert.equal(afterGroup.emptyRevisionCount, 0);
  assert.deepEqual(afterGroup.missingCommits, []);
  assert.deepEqual(afterGroup.unreadableCommits, []);
  assert.equal(afterGroup.incompleteComparison, false);
  assert.equal(
    afterGroup.totalLogicalBytesAcrossAvailable,
    totalBytes(fixtures[0]) + totalBytes(fixtures[1]) + totalBytes(fixtures[2]),
  );
  // Only SKILL.md has identical contents at the same path across all three commits.
  // notes.txt has a same-length edit at c2, and docs/old-companion.md was renamed to
  // docs/new-companion.md at c2 despite having identical bytes.
  assert.deepEqual(afterGroup.commonPaths, ["SKILL.md"]);
  assert.equal(afterGroup.commonFileCount, 1);
  assert.equal(afterGroup.commonBytes, stableSkill.byteLength);
  assert.deepEqual(afterGroup.revisions, [
    {
      commit: c1,
      requestCount: 1,
      status: "available",
      fileCount: 3,
      logicalBytes: totalBytes(fixtures[0]),
      empty: false,
    },
    {
      commit: c2,
      requestCount: 2,
      status: "available",
      fileCount: 3,
      logicalBytes: totalBytes(fixtures[1]),
      empty: false,
    },
    {
      commit: c3,
      requestCount: 1,
      status: "available",
      fileCount: 3,
      logicalBytes: totalBytes(fixtures[2]),
      empty: false,
    },
  ]);
  assert.deepEqual(afterSummary.totals, {
    groupCount: 1,
    requestedPinCount: 4,
    uniqueRevisionCount: 3,
    availableRevisionCount: 3,
    emptyRevisionCount: 0,
    missingRevisionCount: 0,
    unreadableRevisionCount: 0,
    incompleteGroupCount: 0,
  });
  // Repeated request for c2 under the second spelling reads c2 files only once.
  assert.equal(afterReader.reads.length, 9);

  // Second offline reader fails on any subsequent miss and must return exact bytes.
  let unexpectedMissCount = 0;
  const failOnMiss = async () => {
    unexpectedMissCount += 1;
    throw new Error("unexpected cache miss during offline read");
  };

  const secondRun = await runRenamedFileRetry({
    requests,
    cacheRoot,
    readSnapshot: failOnMiss,
  });
  assert.equal(unexpectedMissCount, 0);
  assert.deepEqual(
    summarizeResults(secondRun.results),
    summarizeResults(afterRetry),
  );

  // Verify exact returned bytes for every read entry against the fixture bytes.
  const fixtureByCommit = new Map([
    [c1, fixtures[0]],
    [c2, fixtures[1]],
    [c3, fixtures[2]],
  ]);
  for (const entry of secondRun.results) {
    const fixture = fixtureByCommit.get(entry.identity.commit);
    assert.ok(fixture);
    const expected = fixture[entry.path];
    if (expected === undefined) {
      assert.equal(entry.status, "missing-file");
      assert.equal(entry.bytes, undefined);
    } else {
      assert.equal(entry.status, "read");
      assert.deepEqual(new Uint8Array(entry.bytes), new Uint8Array(expected));
    }
  }

  // Reopen each exact pin directly through cacheSkillFolder with fail-on-miss.
  for (const [index, snap] of snapshots.entries()) {
    const reopened = await cacheSkillFolder({
      repository: index === 1 ? githubRepository : bareRepository,
      folder,
      commit: snap.commit,
      cacheRoot,
      readSnapshot: failOnMiss,
    });
    const expectedFiles = Object.keys(fixtures[index]).sort();
    assert.deepEqual(reopened.files, expectedFiles);
    assert.equal(reopened.identity.folder, folder);
    assert.equal(reopened.identity.commit, snap.commit);
    for (const relativePath of expectedFiles) {
      const diskBytes = await readFile(
        join(reopened.path, ...relativePath.split("/")),
      );
      assert.deepEqual(
        new Uint8Array(diskBytes),
        new Uint8Array(fixtures[index][relativePath]),
      );
    }
  }
  assert.equal(unexpectedMissCount, 0);

  // Earlier summary must remain unchanged after recovery and second offline reads.
  assert.deepEqual(beforeSummary, beforeSnapshot);
});
