import test from "node:test";
import assert from "node:assert/strict";
import { summarizeOfflineFolderStorage } from "../packages/core/src/offline-folder-storage-sharing.ts";

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeAvailablePin(repository, folder, commit, path, files) {
  const identity = { repository, folder, commit };
  return {
    identity,
    result: {
      status: "available",
      folder: {
        path,
        files: [...files],
        identity: { ...identity },
      },
    },
  };
}

function makeMissingPin(repository, folder, commit) {
  return {
    identity: { repository, folder, commit },
    result: { status: "missing" },
  };
}

test("keeps an in-flight comparison tied to its initial reader and request count", async () => {
  const repository = "org/repo";
  const folder = "skills/alpha";
  const c1 = "1".repeat(40);
  const c2 = "2".repeat(40);
  const c3 = "3".repeat(40);
  const c4 = "4".repeat(40);
  const files = ["SKILL.md", "notes.txt"];

  const firstContents = new Map([
    [
      "mem/alpha-1",
      new Map([
        ["SKILL.md", "shared"],
        ["notes.txt", "v1-note"],
      ]),
    ],
    [
      "mem/alpha-2",
      new Map([
        ["SKILL.md", "shared"],
        ["notes.txt", "v2-note"],
      ]),
    ],
  ]);

  const secondContents = new Map([
    [
      "mem/alpha-1",
      new Map([
        ["SKILL.md", "Shared"],
        ["notes.txt", "alt-one"],
      ]),
    ],
    [
      "mem/alpha-2",
      new Map([
        ["SKILL.md", "SHARED"],
        ["notes.txt", "alt-two"],
      ]),
    ],
    [
      "mem/alpha-4",
      new Map([
        ["SKILL.md", "fourth"],
        ["notes.txt", "alt-4th"],
      ]),
    ],
  ]);

  const firstReadStarted = createDeferred();
  const releaseFirstRead = createDeferred();
  const firstReads = [];
  const secondReads = [];
  const revisionReadError = new Error("synthetic read failure for commit 4");

  const firstReader = async (folderPath, relativePath) => {
    firstReads.push({ folderPath, relativePath });
    if (firstReads.length === 1) {
      firstReadStarted.resolve();
      await releaseFirstRead.promise;
    }
    const text = firstContents.get(folderPath).get(relativePath);
    return new Uint8Array(Buffer.from(text, "utf8"));
  };

  const secondReader = async (folderPath, relativePath) => {
    secondReads.push({ folderPath, relativePath });
    if (folderPath === "mem/alpha-4" && relativePath === "notes.txt") {
      throw revisionReadError;
    }
    const text = secondContents.get(folderPath).get(relativePath);
    return new Uint8Array(Buffer.from(text, "utf8"));
  };

  const requests = [
    makeAvailablePin(repository, folder, c1, "mem/alpha-1", files),
    makeAvailablePin(repository, folder, c1, "mem/alpha-1", files),
    makeAvailablePin(repository, folder, c2, "mem/alpha-2", files),
    makeMissingPin(repository, folder, c3),
  ];

  const options = { requests, readFile: firstReader };
  const firstReportPromise = summarizeOfflineFolderStorage(options);

  await firstReadStarted.promise;

  // Replace the reader and reuse the same request array for a different review.
  options.readFile = secondReader;
  requests.splice(
    0,
    requests.length,
    makeAvailablePin(repository, folder, c1, "mem/alpha-1", files),
    makeAvailablePin(repository, folder, c2, "mem/alpha-2", files),
    makeAvailablePin(repository, folder, c4, "mem/alpha-4", files),
  );

  const secondReportPromise = summarizeOfflineFolderStorage(options);
  releaseFirstRead.resolve();

  const [firstReport, secondReport] = await Promise.all([
    firstReportPromise,
    secondReportPromise,
  ]);

  assert.equal(firstReads.length, 4);
  assert.deepEqual(firstReads, [
    { folderPath: "mem/alpha-1", relativePath: "SKILL.md" },
    { folderPath: "mem/alpha-1", relativePath: "notes.txt" },
    { folderPath: "mem/alpha-2", relativePath: "SKILL.md" },
    { folderPath: "mem/alpha-2", relativePath: "notes.txt" },
  ]);

  assert.deepEqual(firstReport.totals, {
    groupCount: 1,
    requestedPinCount: 4,
    uniqueRevisionCount: 3,
    availableRevisionCount: 2,
    emptyRevisionCount: 0,
    missingRevisionCount: 1,
    unreadableRevisionCount: 0,
    incompleteGroupCount: 1,
  });

  const [firstGroup] = firstReport.groups;
  assert.equal(firstGroup.repository, repository);
  assert.equal(firstGroup.folder, folder);
  assert.equal(firstGroup.requestedRevisionCount, 3);
  assert.equal(firstGroup.availableRevisionCount, 2);
  assert.equal(firstGroup.emptyRevisionCount, 0);
  assert.deepEqual(firstGroup.missingCommits, [c3]);
  assert.deepEqual(firstGroup.unreadableCommits, []);
  assert.equal(firstGroup.incompleteComparison, true);
  assert.equal(firstGroup.totalLogicalBytesAcrossAvailable, 26);
  assert.deepEqual(firstGroup.commonPaths, ["SKILL.md"]);
  assert.equal(firstGroup.commonFileCount, 1);
  assert.equal(firstGroup.commonBytes, 6);
  assert.deepEqual(firstGroup.revisions, [
    {
      commit: c1,
      requestCount: 2,
      status: "available",
      fileCount: 2,
      logicalBytes: 13,
      empty: false,
    },
    {
      commit: c2,
      requestCount: 1,
      status: "available",
      fileCount: 2,
      logicalBytes: 13,
      empty: false,
    },
    {
      commit: c3,
      requestCount: 1,
      status: "missing",
      fileCount: null,
      logicalBytes: null,
      empty: null,
    },
  ]);

  assert.equal(secondReads.length, 6);
  assert.deepEqual(secondReads, [
    { folderPath: "mem/alpha-1", relativePath: "SKILL.md" },
    { folderPath: "mem/alpha-1", relativePath: "notes.txt" },
    { folderPath: "mem/alpha-2", relativePath: "SKILL.md" },
    { folderPath: "mem/alpha-2", relativePath: "notes.txt" },
    { folderPath: "mem/alpha-4", relativePath: "SKILL.md" },
    { folderPath: "mem/alpha-4", relativePath: "notes.txt" },
  ]);

  assert.deepEqual(secondReport.totals, {
    groupCount: 1,
    requestedPinCount: 3,
    uniqueRevisionCount: 3,
    availableRevisionCount: 2,
    emptyRevisionCount: 0,
    missingRevisionCount: 0,
    unreadableRevisionCount: 1,
    incompleteGroupCount: 1,
  });

  const [secondGroup] = secondReport.groups;
  assert.equal(secondGroup.repository, repository);
  assert.equal(secondGroup.folder, folder);
  assert.equal(secondGroup.requestedRevisionCount, 3);
  assert.equal(secondGroup.availableRevisionCount, 2);
  assert.equal(secondGroup.emptyRevisionCount, 0);
  assert.deepEqual(secondGroup.missingCommits, []);
  assert.deepEqual(secondGroup.unreadableCommits, [c4]);
  assert.equal(secondGroup.incompleteComparison, true);
  assert.equal(secondGroup.totalLogicalBytesAcrossAvailable, 26);
  assert.deepEqual(secondGroup.commonPaths, []);
  assert.equal(secondGroup.commonFileCount, 0);
  assert.equal(secondGroup.commonBytes, 0);
  assert.deepEqual(secondGroup.revisions[0], {
    commit: c1,
    requestCount: 1,
    status: "available",
    fileCount: 2,
    logicalBytes: 13,
    empty: false,
  });
  assert.deepEqual(secondGroup.revisions[1], {
    commit: c2,
    requestCount: 1,
    status: "available",
    fileCount: 2,
    logicalBytes: 13,
    empty: false,
  });
  assert.deepEqual(secondGroup.revisions[2], {
    commit: c4,
    requestCount: 1,
    status: "unreadable",
    fileCount: null,
    logicalBytes: null,
    empty: null,
    error: revisionReadError,
  });
});
