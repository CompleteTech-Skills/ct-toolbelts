import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeFolderFileReuseAcrossGaps } from "../packages/core/src/folder-file-reuse-across-gaps.ts";
import { checkOfflineRequiredFileCoverage } from "../packages/core/src/offline-required-file-coverage.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/companion-return-fixture";
const folder = "skills/demo";
const entryFile = "SKILL.md";
const companionA = "alpha.md";
const companionB = "beta.md";
const allPaths = [entryFile, companionA, companionB];
const supportingFiles = [companionA, companionB];

const skillBytes = Buffer.from("skill entry v1\n");
const alphaV1Bytes = Buffer.from("alpha companion v1\n");
const alphaV2Bytes = Buffer.from("alpha companion v2\n");
const betaBytes = Buffer.from("beta sibling v1\n");

function sha256Hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function gitObjectId(type, body) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");
}

function buildSnapshot(targetFolder, files, message) {
  const tree = new Map();
  for (const [relativePath, value] of Object.entries(files)) {
    const parts = relativePath.split("/");
    let parent = tree;
    for (const part of parts.slice(0, -1)) {
      if (!parent.has(part)) parent.set(part, new Map());
      parent = parent.get(part);
    }
    parent.set(parts.at(-1), Buffer.from(value));
  }

  const trees = {};
  const serializeTree = (directory) => {
    const entries = [...directory]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, serializeTree(value)]
          : ["100644", name, gitObjectId("blob", value)],
      );
    const body = Buffer.concat(
      entries.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = gitObjectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const rootTree = serializeTree(tree);
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor Fixture <fixture@example.invalid> 1700000000 +0000\ncommitter Fixture <fixture@example.invalid> 1700000000 +0000\n\n${message}\n`,
  );
  const commit = gitObjectId("commit", commitBody);
  const prefix = `${targetFolder}/`;

  return {
    repository,
    folder: targetFolder,
    commit,
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: Object.entries(files)
      .filter(([relativePath]) => relativePath.startsWith(prefix))
      .map(([relativePath, bytes]) => ({
        path: relativePath.slice(prefix.length),
        kind: "file",
        executable: false,
        bytes: Buffer.from(bytes),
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

async function createCacheRoot(t, prefix) {
  const root = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot);
  return cacheRoot;
}

async function seedPin(cacheRoot, snapshot) {
  await cacheSkillFolder({
    ...identityOf(snapshot),
    cacheRoot,
    readSnapshot: async () => snapshot,
  });
}

function summarizeCoverage(coverage) {
  return coverage.map(
    ({ requestIndex, status, entry, supportingFiles: s }) => ({
      requestIndex,
      status,
      entry,
      supportingFiles: s.map(({ fileIndex, path, status: fileStatus }) => ({
        fileIndex,
        path,
        status: fileStatus,
      })),
    }),
  );
}

function rangesShape(entry) {
  return entry.ranges.map((range) => [
    range.status,
    range.startIndex,
    range.endIndex,
    range.count,
  ]);
}

function fileByPath(reuseResult) {
  return new Map(reuseResult.files.map((entry) => [entry.path, entry]));
}

async function inspectHistory(cacheRoot, identities) {
  const [reuse, coverage] = await Promise.all([
    analyzeFolderFileReuseAcrossGaps({
      identities,
      paths: allPaths,
      cacheRoot,
    }),
    checkOfflineRequiredFileCoverage({
      cacheRoot,
      requests: identities.map((identity) => ({
        ...identity,
        supportingFiles,
      })),
    }),
  ]);
  return { reuse, coverage };
}

test("omitting the middle pin breaks coverage and continuity until only that pin is filled", async (t) => {
  const cacheRoot = await createCacheRoot(t, "companion-return-gap-");
  const c0 = buildSnapshot(
    folder,
    {
      [`${folder}/${entryFile}`]: skillBytes,
      [`${folder}/${companionA}`]: alphaV1Bytes,
      [`${folder}/${companionB}`]: betaBytes,
    },
    "initial commit",
  );
  const c1 = buildSnapshot(
    folder,
    {
      [`${folder}/${entryFile}`]: skillBytes,
      [`${folder}/${companionA}`]: alphaV1Bytes,
      [`${folder}/${companionB}`]: betaBytes,
    },
    "middle commit omitted from cache",
  );
  const c2 = buildSnapshot(
    folder,
    {
      [`${folder}/${entryFile}`]: skillBytes,
      [`${folder}/${companionA}`]: alphaV1Bytes,
      [`${folder}/${companionB}`]: betaBytes,
    },
    "final commit",
  );
  const identities = [identityOf(c0), identityOf(c1), identityOf(c2)];

  await seedPin(cacheRoot, c0);
  await seedPin(cacheRoot, c2);

  const before = await inspectHistory(cacheRoot, identities);
  const originalReuse = structuredClone(before.reuse);
  const originalCoverage = structuredClone(before.coverage);

  assert.deepEqual(summarizeCoverage(before.coverage), [
    {
      requestIndex: 0,
      status: "complete",
      entry: "present",
      supportingFiles: [
        { fileIndex: 0, path: companionA, status: "present" },
        { fileIndex: 1, path: companionB, status: "present" },
      ],
    },
    {
      requestIndex: 1,
      status: "missing-pin",
      entry: "unavailable",
      supportingFiles: [
        { fileIndex: 0, path: companionA, status: "unavailable" },
        { fileIndex: 1, path: companionB, status: "unavailable" },
      ],
    },
    {
      requestIndex: 2,
      status: "complete",
      entry: "present",
      supportingFiles: [
        { fileIndex: 0, path: companionA, status: "present" },
        { fileIndex: 1, path: companionB, status: "present" },
      ],
    },
  ]);

  assert.equal(before.reuse.complete, false);
  const beforeFiles = fileByPath(before.reuse);
  for (const [path, expectedBytes] of [
    [entryFile, skillBytes],
    [companionA, alphaV1Bytes],
    [companionB, betaBytes],
  ]) {
    const entry = beforeFiles.get(path);
    assert.ok(entry);
    assert.equal(entry.continuouslyIdentical, false);
    assert.equal(entry.continuouslyIdenticalWithSameMode, false);
    assert.equal(entry.hasUnknownInterval, true);
    assert.deepEqual(rangesShape(entry), [
      ["present", 0, 0, 1],
      ["unknown", 1, 1, 1],
      ["present", 2, 2, 1],
    ]);
    assert.equal(entry.ranges[0].sha256, sha256Hex(expectedBytes));
    assert.equal(entry.ranges[2].sha256, sha256Hex(expectedBytes));
  }

  // Fill only the missing middle pin and recheck offline.
  await seedPin(cacheRoot, c1);
  const after = await inspectHistory(cacheRoot, identities);

  assert.deepEqual(
    summarizeCoverage(after.coverage),
    [0, 1, 2].map((requestIndex) => ({
      requestIndex,
      status: "complete",
      entry: "present",
      supportingFiles: [
        { fileIndex: 0, path: companionA, status: "present" },
        { fileIndex: 1, path: companionB, status: "present" },
      ],
    })),
  );

  assert.equal(after.reuse.complete, true);
  const afterFiles = fileByPath(after.reuse);
  for (const [path, expectedBytes] of [
    [entryFile, skillBytes],
    [companionA, alphaV1Bytes],
    [companionB, betaBytes],
  ]) {
    const entry = afterFiles.get(path);
    assert.ok(entry);
    assert.equal(entry.continuouslyIdentical, true);
    assert.equal(entry.continuouslyIdenticalWithSameMode, true);
    assert.equal(entry.hasUnknownInterval, false);
    assert.deepEqual(rangesShape(entry), [["present", 0, 2, 3]]);
    assert.equal(entry.ranges[0].sha256, sha256Hex(expectedBytes));
    assert.equal(entry.ranges[0].byteLength, expectedBytes.length);
  }

  // Original summaries must remain unchanged after filling the missing pin.
  assert.deepEqual(before.reuse, originalReuse);
  assert.deepEqual(before.coverage, originalCoverage);
});

test("omitting one companion in the middle pin breaks only that companion's reuse", async (t) => {
  const cacheRoot = await createCacheRoot(t, "companion-return-omitted-");
  const c0 = buildSnapshot(
    folder,
    {
      [`${folder}/${entryFile}`]: skillBytes,
      [`${folder}/${companionA}`]: alphaV1Bytes,
      [`${folder}/${companionB}`]: betaBytes,
    },
    "all files present",
  );
  const c1 = buildSnapshot(
    folder,
    {
      [`${folder}/${entryFile}`]: skillBytes,
      [`${folder}/${companionB}`]: betaBytes,
    },
    "alpha omitted",
  );
  const c2 = buildSnapshot(
    folder,
    {
      [`${folder}/${entryFile}`]: skillBytes,
      [`${folder}/${companionA}`]: alphaV1Bytes,
      [`${folder}/${companionB}`]: betaBytes,
    },
    "alpha returns with identical bytes",
  );
  const identities = [identityOf(c0), identityOf(c1), identityOf(c2)];

  await seedPin(cacheRoot, c0);
  await seedPin(cacheRoot, c1);
  await seedPin(cacheRoot, c2);

  const { reuse, coverage } = await inspectHistory(cacheRoot, identities);

  assert.deepEqual(summarizeCoverage(coverage), [
    {
      requestIndex: 0,
      status: "complete",
      entry: "present",
      supportingFiles: [
        { fileIndex: 0, path: companionA, status: "present" },
        { fileIndex: 1, path: companionB, status: "present" },
      ],
    },
    {
      requestIndex: 1,
      status: "missing-companions",
      entry: "present",
      supportingFiles: [
        { fileIndex: 0, path: companionA, status: "missing" },
        { fileIndex: 1, path: companionB, status: "present" },
      ],
    },
    {
      requestIndex: 2,
      status: "complete",
      entry: "present",
      supportingFiles: [
        { fileIndex: 0, path: companionA, status: "present" },
        { fileIndex: 1, path: companionB, status: "present" },
      ],
    },
  ]);

  assert.equal(Object.hasOwn(coverage[0], "contents"), false);
  assert.equal(Object.hasOwn(coverage[0].supportingFiles[0], "bytes"), false);

  assert.equal(reuse.complete, true);
  const byPath = fileByPath(reuse);

  const skill = byPath.get(entryFile);
  assert.equal(skill.continuouslyIdentical, true);
  assert.equal(skill.continuouslyIdenticalWithSameMode, true);
  assert.equal(skill.hasUnknownInterval, false);
  assert.deepEqual(rangesShape(skill), [["present", 0, 2, 3]]);
  assert.equal(skill.ranges[0].sha256, sha256Hex(skillBytes));

  const alpha = byPath.get(companionA);
  assert.equal(alpha.continuouslyIdentical, false);
  assert.equal(alpha.continuouslyIdenticalWithSameMode, false);
  assert.equal(alpha.hasUnknownInterval, false);
  assert.deepEqual(rangesShape(alpha), [
    ["present", 0, 0, 1],
    ["missing", 1, 1, 1],
    ["present", 2, 2, 1],
  ]);
  assert.equal(alpha.ranges[0].sha256, sha256Hex(alphaV1Bytes));
  assert.equal(alpha.ranges[2].sha256, sha256Hex(alphaV1Bytes));

  const beta = byPath.get(companionB);
  assert.equal(beta.continuouslyIdentical, true);
  assert.equal(beta.continuouslyIdenticalWithSameMode, true);
  assert.equal(beta.hasUnknownInterval, false);
  assert.deepEqual(rangesShape(beta), [["present", 0, 2, 3]]);
  assert.equal(beta.ranges[0].sha256, sha256Hex(betaBytes));
});

test("changing one companion in the middle pin keeps coverage complete while splitting only that companion's reuse", async (t) => {
  const cacheRoot = await createCacheRoot(t, "companion-return-changed-");
  const c0 = buildSnapshot(
    folder,
    {
      [`${folder}/${entryFile}`]: skillBytes,
      [`${folder}/${companionA}`]: alphaV1Bytes,
      [`${folder}/${companionB}`]: betaBytes,
    },
    "initial alpha v1",
  );
  const c1 = buildSnapshot(
    folder,
    {
      [`${folder}/${entryFile}`]: skillBytes,
      [`${folder}/${companionA}`]: alphaV2Bytes,
      [`${folder}/${companionB}`]: betaBytes,
    },
    "alpha edited to v2",
  );
  const c2 = buildSnapshot(
    folder,
    {
      [`${folder}/${entryFile}`]: skillBytes,
      [`${folder}/${companionA}`]: alphaV1Bytes,
      [`${folder}/${companionB}`]: betaBytes,
    },
    "alpha reverted to v1",
  );
  const identities = [identityOf(c0), identityOf(c1), identityOf(c2)];

  await seedPin(cacheRoot, c0);
  await seedPin(cacheRoot, c1);
  await seedPin(cacheRoot, c2);

  const { reuse, coverage } = await inspectHistory(cacheRoot, identities);

  assert.deepEqual(
    summarizeCoverage(coverage),
    [0, 1, 2].map((requestIndex) => ({
      requestIndex,
      status: "complete",
      entry: "present",
      supportingFiles: [
        { fileIndex: 0, path: companionA, status: "present" },
        { fileIndex: 1, path: companionB, status: "present" },
      ],
    })),
  );

  assert.equal(reuse.complete, true);
  const byPath = fileByPath(reuse);

  const skill = byPath.get(entryFile);
  assert.equal(skill.continuouslyIdentical, true);
  assert.equal(skill.continuouslyIdenticalWithSameMode, true);
  assert.equal(skill.hasUnknownInterval, false);
  assert.deepEqual(rangesShape(skill), [["present", 0, 2, 3]]);
  assert.equal(skill.ranges[0].sha256, sha256Hex(skillBytes));

  const alpha = byPath.get(companionA);
  assert.equal(alpha.continuouslyIdentical, false);
  assert.equal(alpha.continuouslyIdenticalWithSameMode, false);
  assert.equal(alpha.hasUnknownInterval, false);
  assert.deepEqual(rangesShape(alpha), [
    ["present", 0, 0, 1],
    ["present", 1, 1, 1],
    ["present", 2, 2, 1],
  ]);
  assert.equal(alpha.ranges[0].sha256, sha256Hex(alphaV1Bytes));
  assert.equal(alpha.ranges[1].sha256, sha256Hex(alphaV2Bytes));
  assert.equal(alpha.ranges[2].sha256, sha256Hex(alphaV1Bytes));
  assert.notEqual(alpha.ranges[0].sha256, alpha.ranges[1].sha256);

  const beta = byPath.get(companionB);
  assert.equal(beta.continuouslyIdentical, true);
  assert.equal(beta.continuouslyIdenticalWithSameMode, true);
  assert.equal(beta.hasUnknownInterval, false);
  assert.deepEqual(rangesShape(beta), [["present", 0, 2, 3]]);
  assert.equal(beta.ranges[0].sha256, sha256Hex(betaBytes));
});
