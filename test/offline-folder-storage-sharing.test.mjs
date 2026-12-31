import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { summarizeOfflineFolderStorage } from "../packages/core/src/offline-folder-storage-sharing.ts";

async function sandbox(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "offline-folder-storage-sharing-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function writeFixtureFolder(root, name, files) {
  const folderPath = join(root, name);
  await mkdir(folderPath, { recursive: true });
  const relativePaths = Object.keys(files).sort();
  for (const relativePath of relativePaths) {
    const destination = join(folderPath, ...relativePath.split("/"));
    await mkdir(dirname(destination), { recursive: true });
    const value = files[relativePath];
    await writeFile(
      destination,
      typeof value === "string" ? Buffer.from(value, "utf8") : value,
    );
  }
  return { path: folderPath, files: relativePaths };
}

function makeAvailableRequest(identity, fixture) {
  return {
    identity,
    result: {
      status: "available",
      folder: {
        path: fixture.path,
        files: [...fixture.files],
        identity: { ...identity },
      },
    },
  };
}

function createCountingReader() {
  const reads = [];
  const readFileFn = async (folderPath, relativePath) => {
    reads.push({ folderPath, relativePath });
    return new Uint8Array(
      await readFile(join(folderPath, ...relativePath.split("/"))),
    );
  };
  return { reads, readFile: readFileFn };
}

test("groups pins by repository and folder, deduplicates duplicate requests, and reports logical bytes without physical savings", async (t) => {
  const root = await sandbox(t);
  const c1 = "1".repeat(40);
  const c2 = "2".repeat(40);
  const alphaV1 = await writeFixtureFolder(root, "alpha-v1", {
    "SKILL.md": "same-skill\n",
    "docs/guide.md": "version-1",
  });
  const alphaV2 = await writeFixtureFolder(root, "alpha-v2", {
    "SKILL.md": "same-skill\n",
    "docs/guide.md": "version-2-longer",
  });
  const betaV1 = await writeFixtureFolder(root, "beta-v1", {
    "SKILL.md": "beta",
  });

  const alphaId1 = {
    repository: "org/repo-a",
    folder: "skills/alpha",
    commit: c1,
  };
  const alphaId2 = {
    repository: "org/repo-a",
    folder: "skills/alpha",
    commit: c2,
  };
  const betaId1 = {
    repository: "org/repo-b",
    folder: "skills/beta",
    commit: c1,
  };

  const reader = createCountingReader();
  const summary = await summarizeOfflineFolderStorage({
    requests: [
      makeAvailableRequest(betaId1, betaV1),
      makeAvailableRequest(alphaId1, alphaV1),
      makeAvailableRequest(alphaId1, alphaV1),
      makeAvailableRequest(alphaId2, alphaV2),
    ],
    readFile: reader.readFile,
  });

  assert.equal(summary.groups.length, 2);
  assert.deepEqual(
    summary.groups.map((g) => `${g.repository}/${g.folder}`),
    ["org/repo-a/skills/alpha", "org/repo-b/skills/beta"],
  );

  const alpha = summary.groups[0];
  assert.equal(alpha.requestedRevisionCount, 2);
  assert.equal(alpha.availableRevisionCount, 2);
  assert.equal(alpha.emptyRevisionCount, 0);
  assert.equal(alpha.incompleteComparison, false);
  assert.deepEqual(alpha.missingCommits, []);
  assert.deepEqual(alpha.unreadableCommits, []);
  assert.equal(alpha.totalLogicalBytesAcrossAvailable, 20 + 27);
  assert.deepEqual(alpha.commonPaths, ["SKILL.md"]);
  assert.equal(alpha.commonFileCount, 1);
  assert.equal(alpha.commonBytes, 11);
  assert.deepEqual(alpha.revisions, [
    {
      commit: c1,
      requestCount: 2,
      status: "available",
      fileCount: 2,
      logicalBytes: 20,
      empty: false,
    },
    {
      commit: c2,
      requestCount: 1,
      status: "available",
      fileCount: 2,
      logicalBytes: 27,
      empty: false,
    },
  ]);

  const beta = summary.groups[1];
  assert.equal(beta.commonBytes, 4);
  assert.equal(beta.incompleteComparison, false);

  assert.deepEqual(summary.totals, {
    groupCount: 2,
    requestedPinCount: 4,
    uniqueRevisionCount: 3,
    availableRevisionCount: 3,
    emptyRevisionCount: 0,
    missingRevisionCount: 0,
    unreadableRevisionCount: 0,
    incompleteGroupCount: 0,
  });

  // Duplicate request for alpha@c1 should not be read twice.
  assert.equal(reader.reads.length, 5);

  // Never report inferred physical disk savings.
  const serialized = JSON.stringify(summary);
  assert.doesNotMatch(serialized, /physical|diskSaving|savedBytes|dedup/i);
});

test("normalizes supported GitHub repository spellings and commit case before grouping and matching", async (t) => {
  const root = await sandbox(t);
  const commit = "a".repeat(40);
  const fixture = await writeFixtureFolder(root, "normalized", {
    "SKILL.md": "cached",
  });
  const reader = createCountingReader();
  const summary = await summarizeOfflineFolderStorage({
    requests: [
      makeAvailableRequest(
        {
          repository: `GITHUB.COM/Org/Repo`,
          folder: "skills/alpha",
          commit: commit.toUpperCase(),
        },
        fixture,
      ),
      makeAvailableRequest(
        {
          repository: "org/repo",
          folder: "skills/alpha",
          commit,
        },
        fixture,
      ),
    ],
    readFile: reader.readFile,
  });

  assert.equal(summary.groups.length, 1);
  assert.equal(summary.groups[0].repository, "org/repo");
  assert.equal(summary.groups[0].requestedRevisionCount, 1);
  assert.deepEqual(summary.groups[0].revisions[0], {
    commit,
    requestCount: 2,
    status: "available",
    fileCount: 1,
    logicalBytes: 6,
    empty: false,
  });
  assert.equal(reader.reads.length, 1);
});

test("does not count equal-length files with changed bytes or moved files as common", async (t) => {
  const root = await sandbox(t);
  const c1 = "a".repeat(40);
  const c2 = "b".repeat(40);
  const v1 = await writeFixtureFolder(root, "v1", {
    "same-len.bin": Buffer.from([1, 2, 3, 4]),
    "old/path.txt": "moved content",
    "unchanged.txt": "kept\n",
  });
  const v2 = await writeFixtureFolder(root, "v2", {
    "same-len.bin": Buffer.from([1, 2, 9, 4]),
    "new/path.txt": "moved content",
    "unchanged.txt": "kept\n",
  });

  const reader = createCountingReader();
  const summary = await summarizeOfflineFolderStorage({
    requests: [
      makeAvailableRequest(
        { repository: "org/repo", folder: "skill", commit: c1 },
        v1,
      ),
      makeAvailableRequest(
        { repository: "org/repo", folder: "skill", commit: c2 },
        v2,
      ),
    ],
    readFile: reader.readFile,
  });

  const [group] = summary.groups;
  assert.equal(group.incompleteComparison, false);
  assert.deepEqual(group.commonPaths, ["unchanged.txt"]);
  assert.equal(group.commonFileCount, 1);
  assert.equal(group.commonBytes, 5);
  assert.equal(group.revisions[0].logicalBytes, 4 + 13 + 5);
  assert.equal(group.revisions[1].logicalBytes, 4 + 13 + 5);
});

test("flags missing intermediate commit as incomplete while summarizing available revisions", async (t) => {
  const root = await sandbox(t);
  const c1 = "1".repeat(40);
  const c2 = "2".repeat(40);
  const c3 = "3".repeat(40);
  const v1 = await writeFixtureFolder(root, "c1", {
    "SKILL.md": "common\n",
    "note.txt": "one",
  });
  const v3 = await writeFixtureFolder(root, "c3", {
    "SKILL.md": "common\n",
    "note.txt": "three",
  });

  const reader = createCountingReader();
  const summary = await summarizeOfflineFolderStorage({
    requests: [
      makeAvailableRequest(
        { repository: "org/repo", folder: "skill", commit: c1 },
        v1,
      ),
      {
        identity: { repository: "org/repo", folder: "skill", commit: c2 },
        result: { status: "missing" },
      },
      makeAvailableRequest(
        { repository: "org/repo", folder: "skill", commit: c3 },
        v3,
      ),
    ],
    readFile: reader.readFile,
  });

  const [group] = summary.groups;
  assert.equal(group.requestedRevisionCount, 3);
  assert.equal(group.availableRevisionCount, 2);
  assert.deepEqual(group.missingCommits, [c2]);
  assert.deepEqual(group.unreadableCommits, []);
  assert.equal(group.incompleteComparison, true);
  assert.deepEqual(group.commonPaths, ["SKILL.md"]);
  assert.equal(group.commonBytes, 7);
  assert.equal(group.revisions[1].status, "missing");
  assert.equal(group.revisions[1].fileCount, null);
  assert.equal(group.revisions[1].logicalBytes, null);
  assert.equal(group.revisions[1].empty, null);
  assert.equal(summary.totals.incompleteGroupCount, 1);
  assert.equal(summary.totals.missingRevisionCount, 1);
});

test("distinguishes empty available revisions from missing and unreadable ones", async (t) => {
  const root = await sandbox(t);
  const cEmpty = "e".repeat(40);
  const cMissing = "m".repeat(40);
  const cError = "f".repeat(40);
  const cReadFail = "d".repeat(40);
  const emptyFolder = await writeFixtureFolder(root, "empty", {});
  const badReadFolder = await writeFixtureFolder(root, "bad", {
    "SKILL.md": "present",
  });
  const readError = new Error("disk read failed");

  const summary = await summarizeOfflineFolderStorage({
    requests: [
      makeAvailableRequest(
        { repository: "org/repo", folder: "skill", commit: cEmpty },
        emptyFolder,
      ),
      {
        identity: { repository: "org/repo", folder: "skill", commit: cMissing },
        result: { status: "missing" },
      },
      {
        identity: { repository: "org/repo", folder: "skill", commit: cError },
        result: { status: "error", error: new Error("corrupt manifest") },
      },
      makeAvailableRequest(
        { repository: "org/repo", folder: "skill", commit: cReadFail },
        badReadFolder,
      ),
    ],
    readFile: async () => {
      throw readError;
    },
  });

  const [group] = summary.groups;
  assert.equal(group.availableRevisionCount, 1);
  assert.equal(group.emptyRevisionCount, 1);
  assert.deepEqual(group.missingCommits, [cMissing]);
  assert.deepEqual(group.unreadableCommits, [cError, cReadFail]);
  assert.equal(group.incompleteComparison, true);
  assert.deepEqual(group.commonPaths, []);
  assert.equal(group.commonFileCount, 0);
  assert.equal(group.commonBytes, 0);

  assert.deepEqual(group.revisions[0], {
    commit: cEmpty,
    requestCount: 1,
    status: "available",
    fileCount: 0,
    logicalBytes: 0,
    empty: true,
  });
  assert.equal(group.revisions[1].status, "missing");
  assert.equal(group.revisions[1].empty, null);
  assert.equal(group.revisions[2].status, "unreadable");
  assert.equal(group.revisions[2].empty, null);
  assert.equal(group.revisions[3].status, "unreadable");
  assert.equal(group.revisions[3].error, readError);
});

test("rejects unsafe relative paths and identity mismatches without invoking the reader", async () => {
  const c1 = "1".repeat(40);
  const c2 = "2".repeat(40);
  let reads = 0;

  const summary = await summarizeOfflineFolderStorage({
    requests: [
      {
        identity: { repository: "org/repo", folder: "skill", commit: c1 },
        result: {
          status: "available",
          folder: {
            path: "/synthetic/path",
            files: ["../escape.txt"],
            identity: { repository: "org/repo", folder: "skill", commit: c1 },
          },
        },
      },
      {
        identity: { repository: "org/repo", folder: "skill", commit: c2 },
        result: {
          status: "available",
          folder: {
            path: "/synthetic/other",
            files: ["SKILL.md"],
            identity: { repository: "org/repo", folder: "other", commit: c2 },
          },
        },
      },
    ],
    readFile: async () => {
      reads += 1;
      return new Uint8Array([1]);
    },
  });

  const [group] = summary.groups;
  assert.equal(reads, 0);
  assert.equal(group.availableRevisionCount, 0);
  assert.deepEqual(group.unreadableCommits, [c1, c2]);
  assert.equal(group.incompleteComparison, true);
  assert.equal(group.commonFileCount, null);
  assert.equal(group.commonBytes, null);
});

test("marks conflicting duplicate requests as unreadable instead of hiding an error", async (t) => {
  const root = await sandbox(t);
  const c1 = "9".repeat(40);
  const fixture = await writeFixtureFolder(root, "v1", { "SKILL.md": "hello" });
  const id = { repository: "org/repo", folder: "skill", commit: c1 };
  let reads = 0;

  const summary = await summarizeOfflineFolderStorage({
    requests: [
      makeAvailableRequest(id, fixture),
      {
        identity: id,
        result: { status: "error", error: new Error("failed reopen") },
      },
    ],
    readFile: async () => {
      reads += 1;
      return new Uint8Array([1, 2, 3, 4, 5]);
    },
  });

  const [group] = summary.groups;
  assert.equal(reads, 0);
  assert.equal(group.revisions[0].requestCount, 2);
  assert.equal(group.revisions[0].status, "unreadable");
  assert.equal(group.incompleteComparison, true);
});

test("flags conflicting available duplicate requests before reading either folder", async () => {
  const commit = "7".repeat(40);
  const identity = { repository: "org/repo", folder: "skill", commit };
  const cases = [
    {
      name: "different folder paths",
      first: { path: "/synthetic/A", files: ["SKILL.md"] },
      second: { path: "/synthetic/B", files: ["SKILL.md"] },
    },
    {
      name: "different sorted file lists",
      first: { path: "/synthetic/A", files: ["SKILL.md"] },
      second: { path: "/synthetic/A", files: ["SKILL.md", "extra.txt"] },
    },
    {
      name: "the reported conflicting request",
      first: { path: "/synthetic/A", files: ["SKILL.md"] },
      second: { path: "/synthetic/B", files: ["extra.txt", "SKILL.md"] },
    },
  ];

  for (const scenario of cases) {
    let reads = 0;
    const summary = await summarizeOfflineFolderStorage({
      requests: [
        {
          identity,
          result: {
            status: "available",
            folder: { ...scenario.first, identity: { ...identity } },
          },
        },
        {
          identity,
          result: {
            status: "available",
            folder: { ...scenario.second, identity: { ...identity } },
          },
        },
      ],
      readFile: async () => {
        reads += 1;
        return new Uint8Array([1]);
      },
    });

    const [group] = summary.groups;
    assert.equal(reads, 0, scenario.name);
    assert.equal(group.revisions[0].requestCount, 2, scenario.name);
    assert.equal(group.revisions[0].status, "unreadable", scenario.name);
    assert.match(
      group.revisions[0].error.message,
      /Conflicting offline pin results/,
      scenario.name,
    );
    assert.deepEqual(group.unreadableCommits, [commit], scenario.name);
    assert.equal(group.incompleteComparison, true, scenario.name);
  }
});

test("treats matching available duplicates with reordered file lists as equivalent", async (t) => {
  const root = await sandbox(t);
  const commit = "8".repeat(40);
  const identity = { repository: "org/repo", folder: "skill", commit };
  const fixture = await writeFixtureFolder(root, "v1", {
    "SKILL.md": "hello",
    "extra.txt": "world",
  });
  let reads = 0;

  const summary = await summarizeOfflineFolderStorage({
    requests: [
      makeAvailableRequest(identity, fixture),
      {
        identity,
        result: {
          status: "available",
          folder: {
            path: fixture.path,
            files: [...fixture.files].reverse(),
            identity: { ...identity },
          },
        },
      },
    ],
    readFile: async (folderPath, relativePath) => {
      reads += 1;
      return new Uint8Array(await readFile(join(folderPath, relativePath)));
    },
  });

  const [group] = summary.groups;
  assert.equal(reads, 2);
  assert.equal(group.revisions[0].requestCount, 2);
  assert.equal(group.revisions[0].status, "available");
  assert.equal(group.incompleteComparison, false);
});
