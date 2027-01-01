import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";
import { compareCachedSkillFolderRevisionSequence } from "../packages/core/src/folder-offline-intermediate-changes.ts";
import { checkOfflineRequiredFileCoverage } from "../packages/core/src/offline-required-file-coverage.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/equal-pin-fixture";
const folder = "skills/demo";
const sibling = "skills/other";

const objectId = (type, body) =>
  createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");

function makeSnapshot(folderPath, files, message) {
  const root = new Map();
  let folderNode = root;
  const segments = folderPath.split("/");
  for (const segment of segments) {
    const next = new Map();
    folderNode.set(segment, next);
    folderNode = next;
  }
  for (const [path, bytes] of Object.entries(files))
    folderNode.set(path, Buffer.from(bytes));

  const trees = {};
  const buildTree = (directory) => {
    const body = Buffer.concat(
      [...directory]
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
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

  const rootTree = buildTree(root);
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor Fixture <fixture@example.invalid> 1700000000 +0000\ncommitter Fixture <fixture@example.invalid> 1700000000 +0000\n\n${message}\n`,
  );
  return {
    repository,
    folder: folderPath,
    commit: objectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: Object.entries(files).map(([path, bytes]) => ({
      path,
      kind: "file",
      executable: false,
      bytes: Buffer.from(bytes),
    })),
  };
}

test("finds companion loss between equal pins and keeps missing evidence distinct", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "companion-loss-equal-pins-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = join(temporary, "cache");
  await mkdir(cacheRoot);

  const states = [
    {
      "SKILL.md": "synthetic instructions\n",
      "companion.txt": "returned\n",
      "same-size.txt": "old!",
    },
    {
      "SKILL.md": "synthetic instructions\n",
      "same-size.txt": "new!",
    },
    {
      "SKILL.md": "synthetic instructions\n",
      "companion.txt": "returned\n",
      "same-size.txt": "old!",
    },
  ];
  const snapshots = states.map((files, index) =>
    makeSnapshot(folder, files, `primary revision ${index}`),
  );
  const identities = snapshots.map(({ commit }) => ({
    repository,
    folder,
    commit,
  }));
  assert.equal(new Set(identities.map(({ commit }) => commit)).size, 3);
  assert.deepEqual(
    snapshots[0].entries.map(({ path, bytes }) => [path, bytes]),
    snapshots[2].entries.map(({ path, bytes }) => [path, bytes]),
  );

  const siblingSnapshot = makeSnapshot(
    sibling,
    {
      "SKILL.md": "other synthetic instructions\n",
      "companion.txt": "sibling bytes\n",
      "same-size.txt": "sib!",
    },
    "sibling revision",
  );
  const byKey = new Map(
    [...snapshots, siblingSnapshot].map((snapshot) => [
      `${snapshot.folder}\0${snapshot.commit}`,
      snapshot,
    ]),
  );
  const seedRequests = [];
  for (const identity of [
    ...identities,
    {
      repository,
      folder: sibling,
      commit: siblingSnapshot.commit,
    },
  ]) {
    await cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot: async (requested) => {
        seedRequests.push(`${requested.folder}\0${requested.commit}`);
        const snapshot = byKey.get(`${requested.folder}\0${requested.commit}`);
        assert.ok(snapshot, "seed reader received an unexpected pin");
        return snapshot;
      },
    });
  }
  assert.equal(seedRequests.length, 4);

  const sequence = await compareCachedSkillFolderRevisionSequence({
    identities,
    cacheRoot,
  });
  assert.equal(sequence.complete, true);
  assert.deepEqual(sequence.netChanges.added, []);
  assert.deepEqual(sequence.netChanges.removed, []);
  assert.deepEqual(sequence.netChanges.byteChanged, []);
  assert.deepEqual(
    sequence.intermediateOnly.map(({ path, changes }) => [
      path,
      changes.map(({ step, types }) => [step, types]),
    ]),
    [
      [
        "companion.txt",
        [
          [1, ["removed"]],
          [2, ["added"]],
        ],
      ],
      [
        "same-size.txt",
        [
          [1, ["byteChanged"]],
          [2, ["byteChanged"]],
        ],
      ],
    ],
  );

  const absentPin = {
    repository,
    folder,
    commit: "f".repeat(40),
  };
  assert.ok(!identities.some(({ commit }) => commit === absentPin.commit));
  const withAbsentMiddle = await compareCachedSkillFolderRevisionSequence({
    identities: [identities[0], absentPin, identities[2]],
    cacheRoot,
  });
  assert.equal(withAbsentMiddle.complete, false);
  assert.deepEqual(
    withAbsentMiddle.gaps.map(({ step, missing }) => [
      step,
      missing.map(({ commit }) => commit),
    ]),
    [
      [1, [absentPin.commit]],
      [2, [absentPin.commit]],
    ],
  );
  assert.equal(withAbsentMiddle.endpointGap, null);
  assert.deepEqual(withAbsentMiddle.netChanges.added, []);
  assert.deepEqual(withAbsentMiddle.netChanges.removed, []);

  const unexpectedFetches = [];
  const copied = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: async (identity) => {
      unexpectedFetches.push(identity);
      throw new Error(
        `unexpected offline fetch for ${identity.folder}@${identity.commit}`,
      );
    },
    requests: [
      ...identities.map((identity) => ({
        ...identity,
        files: ["SKILL.md", "companion.txt", "same-size.txt"],
      })),
      {
        repository,
        folder: sibling,
        commit: siblingSnapshot.commit,
        files: ["SKILL.md", "companion.txt", "same-size.txt"],
      },
      { ...absentPin, files: ["SKILL.md", "companion.txt"] },
    ],
  });
  assert.deepEqual(unexpectedFetches, [absentPin]);
  for (let requestIndex = 0; requestIndex < 4; requestIndex += 1) {
    const expected =
      requestIndex < 3
        ? states[requestIndex]
        : siblingSnapshot.entries.reduce(
            (files, entry) => ({ ...files, [entry.path]: entry.bytes }),
            {},
          );
    for (const [fileIndex, path] of [
      "SKILL.md",
      "companion.txt",
      "same-size.txt",
    ].entries()) {
      const result = copied.results[requestIndex * 3 + fileIndex];
      if (!Object.hasOwn(expected, path))
        assert.equal(result.status, "missing-file");
      else {
        assert.equal(result.status, "read");
        assert.deepEqual(
          Buffer.from(result.bytes),
          Buffer.from(expected[path]),
        );
      }
    }
  }
  assert.equal(copied.results[12].status, "missing-pin");
  assert.equal(copied.results[13].status, "missing-pin");

  const coverage = await checkOfflineRequiredFileCoverage({
    cacheRoot,
    requests: [
      ...identities.map((identity) => ({
        ...identity,
        supportingFiles: ["companion.txt", "same-size.txt"],
      })),
      { ...absentPin, supportingFiles: ["companion.txt"] },
      {
        repository,
        folder: sibling,
        commit: siblingSnapshot.commit,
        supportingFiles: ["companion.txt", "same-size.txt"],
      },
    ],
  });
  assert.deepEqual(
    coverage.map(({ status, supportingFiles }) => [
      status,
      supportingFiles.map(({ status: fileStatus }) => fileStatus),
    ]),
    [
      ["complete", ["present", "present"]],
      ["missing-companions", ["missing", "present"]],
      ["complete", ["present", "present"]],
      ["missing-pin", ["unavailable"]],
      ["complete", ["present", "present"]],
    ],
  );
});
