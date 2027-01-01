import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeFolderFileReuseAcrossGaps } from "../packages/core/src/folder-file-reuse-across-gaps.ts";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";
import { checkOfflineRequiredFileCoverage } from "../packages/core/src/offline-required-file-coverage.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/mode-only-revisions-fixture";
const folder = "skills/demo";

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");
}

function sha256Hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function buildCommitSnapshot(files, message) {
  const tree = new Map();
  for (const file of files) {
    const fullPath = `${folder}/${file.path}`;
    const parts = fullPath.split("/");
    let parent = tree;
    for (const part of parts.slice(0, -1)) {
      if (!parent.has(part)) parent.set(part, new Map());
      parent = parent.get(part);
    }
    parent.set(parts.at(-1), {
      bytes: Buffer.from(file.bytes),
      executable: file.executable,
    });
  }

  const trees = {};
  const buildTree = (directory) => {
    const entries = [...directory]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, buildTree(value)]
          : [
              value.executable ? "100755" : "100644",
              name,
              objectId("blob", value.bytes),
            ],
      );
    const body = Buffer.concat(
      entries.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const rootTree = buildTree(tree);
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor Fixture <fixture@example.invalid> 1700000000 +0000\ncommitter Fixture <fixture@example.invalid> 1700000000 +0000\n\n${message}\n`,
  );
  const commit = objectId("commit", commitBody);
  const identity = { repository, folder, commit };
  const snapshot = {
    ...identity,
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: files.map((file) => ({
      path: file.path,
      kind: "file",
      executable: file.executable,
      bytes: Buffer.from(file.bytes),
    })),
  };
  return { identity, snapshot };
}

function expandReuseStatuses(entry, count) {
  const positions = new Array(count);
  for (const range of entry.ranges) {
    for (let index = range.startIndex; index <= range.endIndex; index += 1) {
      positions[index] = range.status;
    }
  }
  return positions;
}

function coverageStatusToReuseStatus(status) {
  if (status === "present") return "present";
  if (status === "missing") return "missing";
  return "unknown";
}

function assertCoverageMatchesReuse(coverage, reuse, supportingFiles) {
  const allPaths = ["SKILL.md", ...supportingFiles];
  for (const path of allPaths) {
    const entry = reuse.files.find((file) => file.path === path);
    assert.ok(entry, `reuse report includes ${path}`);
    const reusePositions = expandReuseStatuses(entry, coverage.length);
    const coveragePositions = coverage.map((item) => {
      assert.equal(Object.hasOwn(item, "contents"), false);
      if (path === "SKILL.md") return coverageStatusToReuseStatus(item.entry);
      const file = item.supportingFiles.find(
        (candidate) => candidate.path === path,
      );
      assert.ok(file, `coverage report includes ${path}`);
      assert.equal(Object.hasOwn(file, "bytes"), false);
      return coverageStatusToReuseStatus(file.status);
    });
    assert.deepEqual(
      coveragePositions,
      reusePositions,
      `coverage and reuse agree at every position for ${path}`,
    );
  }
}

test("required files remain usable across mode-only revisions, gaps, missing manuals, and backfill", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "required-files-mode-only-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = join(temporary, "cache");
  await mkdir(cacheRoot);

  const skillBytes = Buffer.from("# Demo skill manual\n");
  const scriptOriginal = Buffer.from("echo synthetic fixture\n");
  const scriptChanged = Buffer.from("echo synthetic updated\n");
  const manualV1 = Buffer.from("companion manual v1\n");
  const manualV2 = Buffer.from("companion manual v2\n");
  const optionalBytes = Buffer.from("optional companion\n");

  const c0 = buildCommitSnapshot(
    [
      { path: "SKILL.md", bytes: skillBytes, executable: false },
      { path: "run.sh", bytes: scriptOriginal, executable: false },
      { path: "manual.txt", bytes: manualV1, executable: false },
      { path: "optional.txt", bytes: optionalBytes, executable: false },
    ],
    "c0 initial skill with manual and non-executable script",
  );
  const c1 = buildCommitSnapshot(
    [
      { path: "SKILL.md", bytes: skillBytes, executable: false },
      { path: "run.sh", bytes: scriptOriginal, executable: true },
      { path: "manual.txt", bytes: manualV1, executable: false },
      { path: "optional.txt", bytes: optionalBytes, executable: false },
    ],
    "c1 mode-only change on run.sh",
  );
  const c2 = buildCommitSnapshot(
    [
      { path: "SKILL.md", bytes: skillBytes, executable: false },
      { path: "run.sh", bytes: scriptChanged, executable: true },
      { path: "manual.txt", bytes: manualV2, executable: false },
    ],
    "c2 uncached revision with changed bytes and missing optional.txt",
  );
  const c3 = buildCommitSnapshot(
    [
      { path: "run.sh", bytes: scriptOriginal, executable: false },
      { path: "manual.txt", bytes: manualV1, executable: false },
    ],
    "c3 revision missing SKILL.md manual and optional.txt",
  );

  const commits = [c0, c1, c2, c3];
  const identities = commits.map((item) => item.identity);
  const snapshotsByCommit = new Map(
    commits.map((item) => [item.identity.commit, item.snapshot]),
  );

  const seedReads = [];
  const seed = (commit) =>
    cacheSkillFolder({
      ...commit.identity,
      cacheRoot,
      readSnapshot: async (requested) => {
        seedReads.push(requested.commit);
        const snapshot = snapshotsByCommit.get(requested.commit);
        assert.ok(snapshot, "fixture has the requested exact commit");
        return snapshot;
      },
    });

  // Seed c0 and c1 (mode-only); leave c2 uncached; c3 is missing SKILL.md and is rejected.
  await seed(c0);
  await seed(c1);
  await assert.rejects(
    () => seed(c3),
    /Snapshot is incomplete: SKILL\.md is missing/,
  );
  assert.deepEqual(seedReads, [
    c0.identity.commit,
    c1.identity.commit,
    c3.identity.commit,
  ]);

  const supportingFiles = ["run.sh", "manual.txt", "optional.txt"];
  const allPaths = ["SKILL.md", ...supportingFiles];

  const reuseBefore = await analyzeFolderFileReuseAcrossGaps({
    identities,
    paths: allPaths,
    cacheRoot,
  });
  const coverageBefore = await checkOfflineRequiredFileCoverage({
    cacheRoot,
    requests: identities.map((identity) => ({ ...identity, supportingFiles })),
  });

  assert.equal(reuseBefore.complete, false);
  assert.deepEqual(
    reuseBefore.sequence.gaps.map((gap) => gap.step),
    [2, 3],
  );
  assertCoverageMatchesReuse(coverageBefore, reuseBefore, supportingFiles);

  // Confirm per-position coverage statuses before backfill.
  assert.deepEqual(
    coverageBefore.map(({ status, entry, supportingFiles: files }) => [
      status,
      entry,
      files.map((file) => file.status),
    ]),
    [
      ["complete", "present", ["present", "present", "present"]],
      ["complete", "present", ["present", "present", "present"]],
      [
        "missing-pin",
        "unavailable",
        ["unavailable", "unavailable", "unavailable"],
      ],
      [
        "missing-pin",
        "unavailable",
        ["unavailable", "unavailable", "unavailable"],
      ],
    ],
  );

  // Mode-only change at c1 keeps run.sh present in a single range across c0..c1,
  // while the uncached pin c2 and rejected pin c3 supply no evidence.
  const runBefore = reuseBefore.files.find((file) => file.path === "run.sh");
  assert.ok(runBefore);
  assert.equal(runBefore.hasUnknownInterval, true);
  assert.equal(runBefore.continuouslyIdentical, false);
  assert.equal(runBefore.continuouslyIdenticalWithSameMode, false);
  assert.deepEqual(
    runBefore.ranges.map((range) => [
      range.status,
      range.startIndex,
      range.endIndex,
    ]),
    [
      ["present", 0, 1],
      ["unknown", 2, 3],
    ],
  );
  assert.equal(runBefore.ranges[0].modeChanged, true);
  assert.equal(runBefore.ranges[0].initialExecutable, false);
  assert.equal(runBefore.ranges[0].finalExecutable, true);
  assert.equal(runBefore.ranges[0].sha256, sha256Hex(scriptOriginal));
  assert.deepEqual(
    runBefore.modeChanges.map((change) => [
      change.step,
      change.fromExecutable,
      change.toExecutable,
    ]),
    [[1, false, true]],
  );

  // Count snapshot misses and cached payload reads, and verify exact copied bytes before backfill.
  const missesBefore = [];
  let payloadReadsBefore = 0;
  const copyBefore = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: async (identity) => {
      missesBefore.push(identity.commit);
      throw new Error("offline copy must not fetch");
    },
    readCachedFile: async (path) => {
      payloadReadsBefore += 1;
      return readFile(path);
    },
    requests: [
      ...identities.map((identity) => ({ ...identity, files: allPaths })),
      { ...c1.identity, files: ["run.sh"] },
    ],
  });
  assert.deepEqual(missesBefore, [c2.identity.commit, c3.identity.commit]);
  // c0: 4 files, c1: 4 files (repeated run.sh reused), c2 and c3: missing-pin.
  assert.equal(payloadReadsBefore, 8);

  for (const result of copyBefore.results) {
    if (
      result.identity.commit === c2.identity.commit ||
      result.identity.commit === c3.identity.commit
    ) {
      assert.equal(result.status, "missing-pin");
      assert.equal(Object.hasOwn(result, "bytes"), false);
      continue;
    }
    const expected = snapshotsByCommit
      .get(result.identity.commit)
      .entries.find((entry) => entry.path === result.path);
    if (!expected) {
      assert.equal(result.status, "missing-file");
      assert.equal(Object.hasOwn(result, "bytes"), false);
    } else {
      assert.equal(result.status, "read");
      assert.deepEqual(result.bytes, new Uint8Array(expected.bytes));
    }
  }

  // Backfill the gap with changed bytes and repeat everything offline.
  await seed(c2);
  assert.equal(seedReads.length, 4);
  assert.equal(seedReads[3], c2.identity.commit);

  const reuseAfter = await analyzeFolderFileReuseAcrossGaps({
    identities,
    paths: allPaths,
    cacheRoot,
  });
  const coverageAfter = await checkOfflineRequiredFileCoverage({
    cacheRoot,
    requests: identities.map((identity) => ({ ...identity, supportingFiles })),
  });

  assert.equal(reuseAfter.complete, false);
  assert.deepEqual(
    reuseAfter.sequence.gaps.map((gap) => gap.step),
    [3],
  );
  assertCoverageMatchesReuse(coverageAfter, reuseAfter, supportingFiles);

  // Missing companion (c2) remains distinct from the rejected missing-manual pin (c3).
  assert.deepEqual(
    coverageAfter.map(({ status, entry, supportingFiles: files }) => [
      status,
      entry,
      files.map((file) => file.status),
    ]),
    [
      ["complete", "present", ["present", "present", "present"]],
      ["complete", "present", ["present", "present", "present"]],
      ["missing-companions", "present", ["present", "present", "missing"]],
      [
        "missing-pin",
        "unavailable",
        ["unavailable", "unavailable", "unavailable"],
      ],
    ],
  );

  // After backfill, run.sh splits at c2 because bytes changed, while c0..c1 stay one mode-changed range.
  const runAfter = reuseAfter.files.find((file) => file.path === "run.sh");
  assert.ok(runAfter);
  assert.equal(runAfter.hasUnknownInterval, true);
  assert.equal(runAfter.continuouslyIdentical, false);
  assert.equal(runAfter.continuouslyIdenticalWithSameMode, false);
  assert.deepEqual(
    runAfter.ranges.map((range) =>
      range.status === "present"
        ? [
            range.status,
            range.startIndex,
            range.endIndex,
            range.sha256,
            range.initialExecutable,
            range.finalExecutable,
            range.modeChanged,
          ]
        : [range.status, range.startIndex, range.endIndex],
    ),
    [
      ["present", 0, 1, sha256Hex(scriptOriginal), false, true, true],
      ["present", 2, 2, sha256Hex(scriptChanged), true, true, false],
      ["unknown", 3, 3],
    ],
  );

  const manualAfter = reuseAfter.files.find(
    (file) => file.path === "manual.txt",
  );
  assert.ok(manualAfter);
  assert.deepEqual(
    manualAfter.ranges.map((range) =>
      range.status === "present"
        ? [range.status, range.startIndex, range.endIndex, range.sha256]
        : [range.status, range.startIndex, range.endIndex],
    ),
    [
      ["present", 0, 1, sha256Hex(manualV1)],
      ["present", 2, 2, sha256Hex(manualV2)],
      ["unknown", 3, 3],
    ],
  );

  const skillAfter = reuseAfter.files.find((file) => file.path === "SKILL.md");
  assert.ok(skillAfter);
  assert.deepEqual(
    skillAfter.ranges.map((range) => [
      range.status,
      range.startIndex,
      range.endIndex,
    ]),
    [
      ["present", 0, 2],
      ["unknown", 3, 3],
    ],
  );

  const optionalAfter = reuseAfter.files.find(
    (file) => file.path === "optional.txt",
  );
  assert.ok(optionalAfter);
  assert.deepEqual(
    optionalAfter.ranges.map((range) => [
      range.status,
      range.startIndex,
      range.endIndex,
    ]),
    [
      ["present", 0, 1],
      ["missing", 2, 2],
      ["unknown", 3, 3],
    ],
  );

  const missesAfter = [];
  let payloadReadsAfter = 0;
  const copyAfter = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: async (identity) => {
      missesAfter.push(identity.commit);
      throw new Error("offline copy after backfill must not fetch");
    },
    readCachedFile: async (path) => {
      payloadReadsAfter += 1;
      return readFile(path);
    },
    requests: [
      ...identities.map((identity) => ({ ...identity, files: allPaths })),
      { ...c2.identity, files: ["run.sh", "manual.txt"] },
    ],
  });
  assert.deepEqual(missesAfter, [c3.identity.commit]);
  // c0: 4, c1: 4, c2: 3 (repeated reads reused), c3: missing-pin.
  assert.equal(payloadReadsAfter, 11);

  for (const result of copyAfter.results) {
    if (result.identity.commit === c3.identity.commit) {
      assert.equal(result.status, "missing-pin");
      assert.equal(Object.hasOwn(result, "bytes"), false);
      continue;
    }
    const expected = snapshotsByCommit
      .get(result.identity.commit)
      .entries.find((entry) => entry.path === result.path);
    if (!expected) {
      assert.equal(result.status, "missing-file");
      assert.equal(Object.hasOwn(result, "bytes"), false);
    } else {
      assert.equal(result.status, "read");
      assert.deepEqual(result.bytes, new Uint8Array(expected.bytes));
    }
  }
});
