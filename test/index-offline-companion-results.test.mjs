import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";
import { checkOfflineRequiredFileCoverage } from "../packages/core/src/offline-required-file-coverage.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/positional-fixture";
const folder = ".";

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");
}

function makeSnapshot(commitNumber, files) {
  const directory = new Map();
  for (const [path, value] of Object.entries(files))
    directory.set(path, Buffer.from(value));
  const treeBody = Buffer.concat(
    [...directory]
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .flatMap(([name, bytes]) => [
        Buffer.from(`100644 ${name}\0`),
        Buffer.from(objectId("blob", bytes), "hex"),
      ]),
  );
  const treeId = objectId("tree", treeBody);
  const commitBody = Buffer.from(
    `tree ${treeId}\nauthor Fixture <fixture@example.invalid> 1700000000 +0000\ncommitter Fixture <fixture@example.invalid> 1700000000 +0000\n\nrevision ${commitNumber}\n`,
  );
  const commit = objectId("commit", commitBody);
  return {
    repository,
    folder,
    commit,
    complete: true,
    git: {
      commit: commitBody.toString("base64"),
      trees: { [treeId]: treeBody.toString("base64") },
    },
    entries: Object.entries(files).map(([path, value]) => ({
      path,
      kind: "file",
      executable: false,
      bytes: Buffer.from(value),
    })),
  };
}

function publicExpectation(requests, filesByCommit) {
  return requests.map((request, requestIndex) => {
    const files = filesByCommit.get(request.commit);
    const entry = !files
      ? "unavailable"
      : files.has("SKILL.md")
        ? "present"
        : "missing";
    const supportingFiles = request.supportingFiles.map((path, fileIndex) => ({
      fileIndex,
      path,
      status: !files ? "unavailable" : files.has(path) ? "present" : "missing",
    }));
    const status =
      entry === "unavailable"
        ? "missing-pin"
        : entry === "missing"
          ? "missing-skill-md"
          : supportingFiles.some((file) => file.status !== "present")
            ? "missing-companions"
            : "complete";
    return {
      requestIndex,
      identity: {
        repository: request.repository,
        folder: request.folder,
        commit: request.commit,
      },
      status,
      entry,
      supportingFiles,
    };
  });
}

test("groups offline companion results by request and file position", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "offline-positional-results-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = join(temporary, "cache");
  await mkdir(cacheRoot);

  const snapshots = Array.from({ length: 16 }, (_, index) => {
    const files = {
      "SKILL.md": `synthetic skill ${index}\n`,
      "shared.md": `shared bytes ${index}\n`,
    };
    if (index % 3 !== 0) files[`specific-${index}.md`] = `specific ${index}\n`;
    return makeSnapshot(index, files);
  });
  const filesByCommit = new Map(
    snapshots.map((snapshot) => [
      snapshot.commit,
      new Map(
        snapshot.entries.map(({ path, bytes }) => [path, Buffer.from(bytes)]),
      ),
    ]),
  );
  for (const snapshot of snapshots) {
    await cacheSkillFolder({
      repository,
      folder,
      commit: snapshot.commit,
      cacheRoot,
      readSnapshot: async () => snapshot,
    });
  }

  const requests = snapshots.map((snapshot, index) => ({
    repository,
    folder,
    commit: snapshot.commit,
    supportingFiles: [
      "shared.md",
      `specific-${index}.md`,
      "shared.md",
      "absent.md",
    ],
  }));
  requests.push(
    {
      ...requests[5],
      supportingFiles: ["shared.md", "absent.md", "shared.md"],
    },
    {
      ...requests[5],
      supportingFiles: ["absent.md", "shared.md", "absent.md"],
    },
    {
      repository,
      folder,
      commit: "f".repeat(40),
      supportingFiles: ["shared.md", "absent.md", "shared.md"],
    },
  );
  requests.push({
    repository,
    folder,
    commit: snapshots[1].commit,
    supportingFiles: Array.from({ length: 600 }, (_, index) =>
      index % 3 === 0
        ? "shared.md"
        : index % 3 === 1
          ? "wide-absent.md"
          : "shared.md",
    ),
  });

  const originalIterator = Array.prototype[Symbol.iterator];
  const originalFilter = Array.prototype.filter;
  const originalFind = Array.prototype.find;
  let resultTraversals = 0;
  let resultFilters = 0;
  let resultFinds = 0;
  const isResultArray = (array) => {
    const first = array[0];
    return (
      first &&
      typeof first === "object" &&
      "requestIndex" in first &&
      "fileIndex" in first &&
      "status" in first
    );
  };
  Array.prototype[Symbol.iterator] = function (...args) {
    if (isResultArray(this)) resultTraversals += 1;
    return originalIterator.apply(this, args);
  };
  Array.prototype.filter = function (...args) {
    if (isResultArray(this)) resultFilters += 1;
    return originalFilter.apply(this, args);
  };
  Array.prototype.find = function (...args) {
    if (isResultArray(this)) resultFinds += 1;
    return originalFind.apply(this, args);
  };

  let coverage;
  try {
    coverage = await checkOfflineRequiredFileCoverage({ cacheRoot, requests });
  } finally {
    Array.prototype[Symbol.iterator] = originalIterator;
    Array.prototype.filter = originalFilter;
    Array.prototype.find = originalFind;
  }
  assert.deepEqual(
    coverage,
    publicExpectation(requests, filesByCommit),
    "public results preserve request identity, repeated paths, and each file position",
  );
  assert.equal(
    resultTraversals,
    1,
    "the copied result array is grouped in one pass",
  );
  assert.equal(resultFilters, 0);
  assert.equal(resultFinds, 0);

  const secondCoverage = await checkOfflineRequiredFileCoverage({
    cacheRoot,
    requests,
  });
  assert.deepEqual(secondCoverage, coverage);

  const copied = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: async () => {
      throw new Error("offline byte verification must not fetch");
    },
    requests: requests.map((request) => ({
      repository: request.repository,
      folder: request.folder,
      commit: request.commit,
      files: ["SKILL.md", ...request.supportingFiles],
    })),
  });
  for (const result of copied.results) {
    const expectedFiles = filesByCommit.get(result.identity.commit);
    const path =
      result.fileIndex === 0
        ? "SKILL.md"
        : requests[result.requestIndex].supportingFiles[result.fileIndex - 1];
    const bytes = expectedFiles?.get(path);
    if (!expectedFiles) assert.equal(result.status, "missing-pin");
    else if (!bytes) assert.equal(result.status, "missing-file");
    else {
      assert.equal(result.status, "read");
      assert.deepEqual(Buffer.from(result.bytes), bytes);
    }
  }
});
