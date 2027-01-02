import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";
import { compareTwoCacheFileCoverage } from "../packages/core/src/folder-two-cache-file-coverage.ts";

const repository = "example-org/two-cache-fixture";
const folder = "skills/demo";

const objectId = (type, body) =>
  createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");

function makeSnapshot(allFiles, targetFolder, message) {
  const root = new Map();
  for (const [path, bytes] of Object.entries(allFiles)) {
    const parts = path.split("/");
    let parent = root;
    for (const segment of parts.slice(0, -1)) {
      if (!parent.has(segment)) parent.set(segment, new Map());
      parent = parent.get(segment);
    }
    parent.set(parts.at(-1), Buffer.from(bytes));
  }
  const trees = {};
  const build = (directory) => {
    const entries = [...directory]
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([name, value]) => {
        if (value instanceof Map) return ["40000", name, build(value)];
        return ["100644", name, objectId("blob", value)];
      });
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
  const rootTree = build(root);
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor Fixture <fixture@example.invalid> 1700000000 +0000\ncommitter Fixture <fixture@example.invalid> 1700000000 +0000\n\n${message}\n`,
  );
  const commit = objectId("commit", commitBody);
  const prefix = `${targetFolder}/`;
  const entries = Object.entries(allFiles)
    .filter(([path]) => path.startsWith(prefix))
    .map(([path, bytes]) => ({
      path: path.slice(prefix.length),
      kind: "file",
      executable: false,
      bytes: Buffer.from(bytes),
    }));
  return {
    identity: { repository, folder: targetFolder, commit },
    snapshot: {
      repository,
      folder: targetFolder,
      commit,
      complete: true,
      git: { commit: commitBody.toString("base64"), trees },
      entries,
    },
  };
}

function makeUnavailableReader() {
  const missedCommits = [];
  return {
    missedCommits,
    async read(identity) {
      missedCommits.push(identity.commit);
      throw new Error("offline reader unavailable");
    },
  };
}

function makeSeedReader(snapshots) {
  const byCommit = new Map(
    snapshots.map((item) => [item.identity.commit, item.snapshot]),
  );
  return async (identity) => {
    const found = byCommit.get(identity.commit);
    if (!found) throw new Error("unexpected seed miss");
    return found;
  };
}

test("compares two separate offline cache roots symmetrically without combining commits", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "two-cache-coverage-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const cacheA = join(root, "cache-a");
  const cacheB = join(root, "cache-b");
  await mkdir(cacheA);
  await mkdir(cacheB);

  const leftOnly = makeSnapshot(
    {
      "skills/demo/SKILL.md": Buffer.from("left only skill\n"),
      "skills/demo/notes.txt": Buffer.from("left notes\n"),
    },
    folder,
    "left only revision",
  );
  const rightOnly = makeSnapshot(
    {
      "skills/demo/SKILL.md": Buffer.from("right only skill\n"),
      "skills/demo/notes.txt": Buffer.from("right notes\n"),
    },
    folder,
    "right only revision",
  );
  const common = makeSnapshot(
    {
      "skills/demo/SKILL.md": Buffer.from("common skill\n"),
      "skills/demo/data.bin": Buffer.from([0, 1, 127, 128, 255]),
    },
    folder,
    "common revision",
  );
  const commonPartial = makeSnapshot(
    {
      "skills/demo/SKILL.md": Buffer.from("common partial skill\n"),
    },
    folder,
    "common partial revision",
  );
  const absentIdentity = {
    repository,
    folder,
    commit: "d".repeat(40),
  };

  // Seed cache A with leftOnly + common + commonPartial.
  await copyOfflineSkillFolderFiles({
    cacheRoot: cacheA,
    readSnapshotOnMiss: makeSeedReader([leftOnly, common, commonPartial]),
    requests: [
      { ...leftOnly.identity, files: ["SKILL.md"] },
      { ...common.identity, files: ["SKILL.md"] },
      { ...commonPartial.identity, files: ["SKILL.md"] },
    ],
  });
  // Seed cache B with rightOnly + common + commonPartial.
  await copyOfflineSkillFolderFiles({
    cacheRoot: cacheB,
    readSnapshotOnMiss: makeSeedReader([rightOnly, common, commonPartial]),
    requests: [
      { ...rightOnly.identity, files: ["SKILL.md"] },
      { ...common.identity, files: ["SKILL.md"] },
      { ...commonPartial.identity, files: ["SKILL.md"] },
    ],
  });

  // Identical requests containing repetitions across request and file indices.
  const requests = [
    { ...leftOnly.identity, files: ["SKILL.md", "notes.txt"] },
    { ...rightOnly.identity, files: ["SKILL.md", "notes.txt"] },
    { ...common.identity, files: ["SKILL.md", "data.bin", "data.bin"] },
    { ...common.identity, files: ["SKILL.md"] },
    { ...commonPartial.identity, files: ["SKILL.md", "missing.txt"] },
    { ...absentIdentity, files: ["SKILL.md", "notes.txt"] },
  ];

  const readerA = makeUnavailableReader();
  const readerB = makeUnavailableReader();
  const copyA = await copyOfflineSkillFolderFiles({
    cacheRoot: cacheA,
    readSnapshotOnMiss: (identity) => readerA.read(identity),
    requests,
  });
  const copyB = await copyOfflineSkillFolderFiles({
    cacheRoot: cacheB,
    readSnapshotOnMiss: (identity) => readerB.read(identity),
    requests,
  });

  // Unavailable reader is invoked only for the pin missing from each root.
  assert.deepEqual(readerA.missedCommits, [
    rightOnly.identity.commit,
    absentIdentity.commit,
  ]);
  assert.deepEqual(readerB.missedCommits, [
    leftOnly.identity.commit,
    absentIdentity.commit,
  ]);

  const ab = compareTwoCacheFileCoverage(copyA, copyB);

  // Pin-level completeness never combines distinct commits.
  assert.deepEqual(ab.leftCompletePins, [leftOnly.identity, common.identity]);
  assert.deepEqual(ab.rightCompletePins, [rightOnly.identity, common.identity]);
  assert.deepEqual(ab.bothCompletePins, [common.identity]);
  assert.deepEqual(ab.neitherCompletePins, [
    commonPartial.identity,
    absentIdentity,
  ]);

  assert.deepEqual(
    ab.pins.map((pin) => ({
      commit: pin.identity.commit,
      requestIndices: pin.requestIndices,
      fileCount: pin.fileCount,
      suppliedBy: pin.suppliedBy,
      leftStatusCounts: pin.leftStatusCounts,
      rightStatusCounts: pin.rightStatusCounts,
    })),
    [
      {
        commit: leftOnly.identity.commit,
        requestIndices: [0],
        fileCount: 2,
        suppliedBy: "left-only",
        leftStatusCounts: { read: 2, missingFile: 0, missingPin: 0 },
        rightStatusCounts: { read: 0, missingFile: 0, missingPin: 2 },
      },
      {
        commit: rightOnly.identity.commit,
        requestIndices: [1],
        fileCount: 2,
        suppliedBy: "right-only",
        leftStatusCounts: { read: 0, missingFile: 0, missingPin: 2 },
        rightStatusCounts: { read: 2, missingFile: 0, missingPin: 0 },
      },
      {
        commit: common.identity.commit,
        requestIndices: [2, 3],
        fileCount: 4,
        suppliedBy: "both",
        leftStatusCounts: { read: 4, missingFile: 0, missingPin: 0 },
        rightStatusCounts: { read: 4, missingFile: 0, missingPin: 0 },
      },
      {
        commit: commonPartial.identity.commit,
        requestIndices: [4],
        fileCount: 2,
        suppliedBy: "neither",
        leftStatusCounts: { read: 1, missingFile: 1, missingPin: 0 },
        rightStatusCounts: { read: 1, missingFile: 1, missingPin: 0 },
      },
      {
        commit: absentIdentity.commit,
        requestIndices: [5],
        fileCount: 2,
        suppliedBy: "neither",
        leftStatusCounts: { read: 0, missingFile: 0, missingPin: 2 },
        rightStatusCounts: { read: 0, missingFile: 0, missingPin: 2 },
      },
    ],
  );

  // Request and file positions are retained for repetitions.
  assert.deepEqual(
    ab.identicalFiles.map((entry) => [
      entry.requestIndex,
      entry.fileIndex,
      entry.identity.commit,
      entry.path,
    ]),
    [
      [2, 0, common.identity.commit, "SKILL.md"],
      [2, 1, common.identity.commit, "data.bin"],
      [2, 2, common.identity.commit, "data.bin"],
      [3, 0, common.identity.commit, "SKILL.md"],
      [4, 0, commonPartial.identity.commit, "SKILL.md"],
    ],
  );
  assert.deepEqual(ab.differingFiles, []);

  // Missing files stay distinct from missing pins.
  assert.deepEqual(
    ab.missingFiles.map((entry) => ({
      requestIndex: entry.requestIndex,
      fileIndex: entry.fileIndex,
      commit: entry.identity.commit,
      path: entry.path,
      leftStatus: entry.leftStatus,
      rightStatus: entry.rightStatus,
    })),
    [
      {
        requestIndex: 4,
        fileIndex: 1,
        commit: commonPartial.identity.commit,
        path: "missing.txt",
        leftStatus: "missing-file",
        rightStatus: "missing-file",
      },
      {
        requestIndex: 5,
        fileIndex: 0,
        commit: absentIdentity.commit,
        path: "SKILL.md",
        leftStatus: "missing-pin",
        rightStatus: "missing-pin",
      },
      {
        requestIndex: 5,
        fileIndex: 1,
        commit: absentIdentity.commit,
        path: "notes.txt",
        leftStatus: "missing-pin",
        rightStatus: "missing-pin",
      },
    ],
  );

  // Reverse the roots and verify exact symmetry.
  const ba = compareTwoCacheFileCoverage(copyB, copyA);
  assert.deepEqual(ba.leftCompletePins, ab.rightCompletePins);
  assert.deepEqual(ba.rightCompletePins, ab.leftCompletePins);
  assert.deepEqual(ba.bothCompletePins, ab.bothCompletePins);
  assert.deepEqual(ba.neitherCompletePins, ab.neitherCompletePins);
  assert.deepEqual(
    ba.files.map((entry) => ({
      requestIndex: entry.requestIndex,
      fileIndex: entry.fileIndex,
      leftStatus: entry.leftStatus,
      rightStatus: entry.rightStatus,
      coverage: entry.coverage,
    })),
    ab.files.map((entry) => ({
      requestIndex: entry.requestIndex,
      fileIndex: entry.fileIndex,
      leftStatus: entry.rightStatus,
      rightStatus: entry.leftStatus,
      coverage:
        entry.coverage === "left-only"
          ? "right-only"
          : entry.coverage === "right-only"
            ? "left-only"
            : entry.coverage,
    })),
  );
  assert.deepEqual(
    ba.pins.map((pin) => ({
      commit: pin.identity.commit,
      leftComplete: pin.leftComplete,
      rightComplete: pin.rightComplete,
      suppliedBy: pin.suppliedBy,
      leftStatusCounts: pin.leftStatusCounts,
      rightStatusCounts: pin.rightStatusCounts,
    })),
    ab.pins.map((pin) => ({
      commit: pin.identity.commit,
      leftComplete: pin.rightComplete,
      rightComplete: pin.leftComplete,
      suppliedBy:
        pin.suppliedBy === "left-only"
          ? "right-only"
          : pin.suppliedBy === "right-only"
            ? "left-only"
            : pin.suppliedBy,
      leftStatusCounts: pin.rightStatusCounts,
      rightStatusCounts: pin.leftStatusCounts,
    })),
  );
  assert.deepEqual(
    ba.requests.map((req) => ({
      requestIndex: req.requestIndex,
      leftComplete: req.leftComplete,
      rightComplete: req.rightComplete,
      bothComplete: req.bothComplete,
      neitherComplete: req.neitherComplete,
      leftOnly: req.leftOnly,
      rightOnly: req.rightOnly,
    })),
    ab.requests.map((req) => ({
      requestIndex: req.requestIndex,
      leftComplete: req.rightComplete,
      rightComplete: req.leftComplete,
      bothComplete: req.bothComplete,
      neitherComplete: req.neitherComplete,
      leftOnly: req.rightOnly,
      rightOnly: req.leftOnly,
    })),
  );
});

test("keeps differing bytes, complementary missing files, and mixed missing statuses distinct", () => {
  const pin = { repository, folder, commit: "a".repeat(40) };
  const otherPin = { repository, folder, commit: "b".repeat(40) };

  const left = {
    results: [
      {
        requestIndex: 0,
        fileIndex: 0,
        identity: pin,
        path: "SKILL.md",
        status: "read",
        bytes: new Uint8Array([1, 2, 3]),
      },
      {
        requestIndex: 0,
        fileIndex: 1,
        identity: pin,
        path: "notes.txt",
        status: "missing-file",
      },
      {
        requestIndex: 0,
        fileIndex: 2,
        identity: pin,
        path: "data.bin",
        status: "read",
        bytes: new Uint8Array([10, 20]),
      },
      {
        requestIndex: 1,
        fileIndex: 0,
        identity: otherPin,
        path: "SKILL.md",
        status: "missing-pin",
      },
    ],
  };
  const right = {
    results: [
      {
        requestIndex: 0,
        fileIndex: 0,
        identity: pin,
        path: "SKILL.md",
        status: "missing-file",
      },
      {
        requestIndex: 0,
        fileIndex: 1,
        identity: pin,
        path: "notes.txt",
        status: "read",
        bytes: new Uint8Array([4, 5]),
      },
      {
        requestIndex: 0,
        fileIndex: 2,
        identity: pin,
        path: "data.bin",
        status: "read",
        bytes: new Uint8Array([10, 21]),
      },
      {
        requestIndex: 1,
        fileIndex: 0,
        identity: otherPin,
        path: "SKILL.md",
        status: "missing-file",
      },
    ],
  };

  const compared = compareTwoCacheFileCoverage(left, right);
  assert.deepEqual(compared.leftCompletePins, []);
  assert.deepEqual(compared.rightCompletePins, []);
  assert.deepEqual(compared.bothCompletePins, []);
  assert.deepEqual(compared.neitherCompletePins, [pin, otherPin]);
  assert.equal(compared.pins[0].allCommonBytesIdentical, false);
  assert.deepEqual(compared.pins[0].differingPositions, [
    { requestIndex: 0, fileIndex: 2 },
  ]);
  assert.deepEqual(
    compared.differingFiles.map((entry) => [
      entry.requestIndex,
      entry.fileIndex,
      entry.coverage,
    ]),
    [[0, 2, "bytes-differ"]],
  );
  assert.deepEqual(
    compared.missingFiles.map((entry) => ({
      requestIndex: entry.requestIndex,
      fileIndex: entry.fileIndex,
      leftStatus: entry.leftStatus,
      rightStatus: entry.rightStatus,
    })),
    [
      {
        requestIndex: 1,
        fileIndex: 0,
        leftStatus: "missing-pin",
        rightStatus: "missing-file",
      },
    ],
  );
});

test("handles empty result sets and rejects mismatched or duplicate entries", () => {
  const empty = compareTwoCacheFileCoverage({ results: [] }, { results: [] });
  assert.deepEqual(empty, {
    files: [],
    requests: [],
    pins: [],
    leftCompletePins: [],
    rightCompletePins: [],
    bothCompletePins: [],
    neitherCompletePins: [],
    identicalFiles: [],
    differingFiles: [],
    missingFiles: [],
  });

  const pinA = { repository, folder, commit: "a".repeat(40) };
  const pinB = { repository, folder, commit: "b".repeat(40) };

  assert.throws(
    () =>
      compareTwoCacheFileCoverage(
        {
          results: [
            {
              requestIndex: 0,
              fileIndex: 0,
              identity: pinA,
              path: "SKILL.md",
              status: "missing-pin",
            },
          ],
        },
        { results: [] },
      ),
    /matching length/,
  );

  assert.throws(
    () =>
      compareTwoCacheFileCoverage(
        {
          results: [
            {
              requestIndex: 0,
              fileIndex: 0,
              identity: pinA,
              path: "SKILL.md",
              status: "missing-pin",
            },
          ],
        },
        {
          results: [
            {
              requestIndex: 0,
              fileIndex: 0,
              identity: pinB,
              path: "SKILL.md",
              status: "missing-pin",
            },
          ],
        },
      ),
    /must match/,
  );

  assert.throws(
    () =>
      compareTwoCacheFileCoverage(
        {
          results: [
            {
              requestIndex: 0,
              fileIndex: 0,
              identity: pinA,
              path: "SKILL.md",
              status: "missing-pin",
            },
            {
              requestIndex: 0,
              fileIndex: 0,
              identity: pinA,
              path: "SKILL.md",
              status: "missing-pin",
            },
          ],
        },
        {
          results: [
            {
              requestIndex: 0,
              fileIndex: 0,
              identity: pinA,
              path: "SKILL.md",
              status: "missing-pin",
            },
            {
              requestIndex: 0,
              fileIndex: 0,
              identity: pinA,
              path: "SKILL.md",
              status: "missing-pin",
            },
          ],
        },
      ),
    /Duplicate/,
  );

  assert.throws(
    () =>
      compareTwoCacheFileCoverage(
        {
          results: [
            {
              requestIndex: 0,
              fileIndex: 0,
              identity: pinA,
              path: "SKILL.md",
              status: "missing-pin",
            },
            {
              requestIndex: 0,
              fileIndex: 1,
              identity: pinB,
              path: "notes.txt",
              status: "missing-pin",
            },
          ],
        },
        {
          results: [
            {
              requestIndex: 0,
              fileIndex: 0,
              identity: pinA,
              path: "SKILL.md",
              status: "missing-pin",
            },
            {
              requestIndex: 0,
              fileIndex: 1,
              identity: pinB,
              path: "notes.txt",
              status: "missing-pin",
            },
          ],
        },
      ),
    /Conflicting pin identities/,
  );
});
