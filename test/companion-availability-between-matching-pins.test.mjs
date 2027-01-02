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

const repository = "example-org/matching-pins-fixture";
const primaryFolder = "skills/demo";
const sharedCommitFolder = "skills/other";
const requiredFiles = ["SKILL.md", "companion.txt", "note.txt"];
const supportingFiles = ["companion.txt", "note.txt"];

const objectId = (type, body) =>
  createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");

function insertFolderFiles(root, folderPath, files) {
  let node = root;
  for (const segment of folderPath.split("/")) {
    let next = node.get(segment);
    if (!next) {
      next = new Map();
      node.set(segment, next);
    }
    node = next;
  }
  for (const [path, bytes] of Object.entries(files)) {
    node.set(path, Buffer.from(bytes));
  }
}

function makeCommitSnapshots(foldersByPath, message) {
  const root = new Map();
  for (const [folderPath, files] of Object.entries(foldersByPath)) {
    insertFolderFiles(root, folderPath, files);
  }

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
  const commit = objectId("commit", commitBody);
  const snapshots = new Map();
  for (const [folderPath, files] of Object.entries(foldersByPath)) {
    snapshots.set(folderPath, {
      repository,
      folder: folderPath,
      commit,
      complete: true,
      git: { commit: commitBody.toString("base64"), trees },
      entries: Object.entries(files).map(([path, bytes]) => ({
        path,
        kind: "file",
        executable: false,
        bytes: Buffer.from(bytes),
      })),
    });
  }
  return { commit, snapshots };
}

async function seedFixtureCache(t) {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "companion-matching-pins-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = join(temporary, "cache");
  await mkdir(cacheRoot);

  const states = [
    {
      "SKILL.md": "inert synthetic instructions\n",
      "companion.txt": "alpha!\n",
      "note.txt": "old!\n",
    },
    {
      "SKILL.md": "inert synthetic instructions\n",
      "note.txt": "old!\n",
    },
    {
      "SKILL.md": "inert synthetic instructions\n",
      "companion.txt": "omega!\n",
      "note.txt": "new!\n",
    },
    {
      "SKILL.md": "inert synthetic instructions\n",
      "companion.txt": "alpha!\n",
      "note.txt": "old!\n",
    },
  ];
  const siblingFiles = {
    "SKILL.md": "inert sibling instructions\n",
    "companion.txt": "sib-1!\n",
    "note.txt": "sib!\n",
  };

  const commits = states.map((files, index) =>
    makeCommitSnapshots(
      {
        [primaryFolder]: files,
        ...(index === 0 ? { [sharedCommitFolder]: siblingFiles } : {}),
      },
      `synthetic revision ${index}`,
    ),
  );
  assert.equal(new Set(commits.map(({ commit }) => commit)).size, 4);
  assert.deepEqual(states[0], states[3]);

  const identities = commits.map(({ commit }) => ({
    repository,
    folder: primaryFolder,
    commit,
  }));
  const sharedIdentity = {
    repository,
    folder: sharedCommitFolder,
    commit: commits[0].commit,
  };
  const uncachedIdentity = {
    repository,
    folder: primaryFolder,
    commit: "e".repeat(40),
  };
  assert.ok(
    !identities.some(({ commit }) => commit === uncachedIdentity.commit),
  );

  const byKey = new Map();
  for (const { snapshots } of commits) {
    for (const snapshot of snapshots.values()) {
      byKey.set(`${snapshot.folder}\0${snapshot.commit}`, snapshot);
    }
  }

  const seedCalls = [];
  for (const identity of [...identities, sharedIdentity]) {
    await cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot: async (requested) => {
        const key = `${requested.folder}\0${requested.commit}`;
        seedCalls.push(key);
        const snapshot = byKey.get(key);
        assert.ok(snapshot, `unexpected seed lookup for ${key}`);
        return snapshot;
      },
    });
  }
  assert.equal(seedCalls.length, 5);

  return {
    cacheRoot,
    states,
    siblingFiles,
    identities,
    sharedIdentity,
    uncachedIdentity,
  };
}

test("traces companion deletion, byte change, uncached commit, and restore between matching pins", async (t) => {
  const { cacheRoot, states, identities, uncachedIdentity } =
    await seedFixtureCache(t);

  const fullSequence = await compareCachedSkillFolderRevisionSequence({
    identities,
    cacheRoot,
  });
  assert.equal(fullSequence.complete, true);
  assert.equal(fullSequence.endpointGap, null);
  assert.deepEqual(fullSequence.gaps, []);
  assert.deepEqual(fullSequence.netChanges.added, []);
  assert.deepEqual(fullSequence.netChanges.removed, []);
  assert.deepEqual(fullSequence.netChanges.byteChanged, []);
  assert.deepEqual(fullSequence.netChanges.executableOnly, []);
  assert.deepEqual(fullSequence.netChanges.executableChanged, []);
  assert.deepEqual(
    fullSequence.steps.map(({ step, diff, missing }) => [
      step,
      missing,
      diff.added,
      diff.removed,
      diff.byteChanged,
    ]),
    [
      [1, [], [], ["companion.txt"], []],
      [2, [], ["companion.txt"], [], ["note.txt"]],
      [3, [], [], [], ["companion.txt", "note.txt"]],
    ],
  );
  assert.deepEqual(
    fullSequence.intermediateOnly.map(({ path, changes }) => [
      path,
      changes.map(({ step, types }) => [step, types]),
    ]),
    [
      [
        "companion.txt",
        [
          [1, ["removed"]],
          [2, ["added"]],
          [3, ["byteChanged"]],
        ],
      ],
      [
        "note.txt",
        [
          [2, ["byteChanged"]],
          [3, ["byteChanged"]],
        ],
      ],
    ],
  );

  const gappedSequence = await compareCachedSkillFolderRevisionSequence({
    identities: [identities[0], uncachedIdentity, identities[2], identities[3]],
    cacheRoot,
  });
  assert.equal(gappedSequence.complete, false);
  assert.equal(gappedSequence.endpointGap, null);
  assert.deepEqual(gappedSequence.netChanges.added, []);
  assert.deepEqual(gappedSequence.netChanges.removed, []);
  assert.deepEqual(gappedSequence.netChanges.byteChanged, []);
  assert.deepEqual(
    gappedSequence.gaps.map(({ step, missing }) => [
      step,
      missing.map(({ commit }) => commit),
    ]),
    [
      [1, [uncachedIdentity.commit]],
      [2, [uncachedIdentity.commit]],
    ],
  );
  assert.equal(gappedSequence.steps[0].diff, null);
  assert.equal(gappedSequence.steps[1].diff, null);
  assert.deepEqual(gappedSequence.steps[2].missing, []);
  assert.deepEqual(gappedSequence.steps[2].diff.byteChanged, [
    "companion.txt",
    "note.txt",
  ]);

  const coverage = await checkOfflineRequiredFileCoverage({
    cacheRoot,
    requests: [
      ...identities.map((identity) => ({
        ...identity,
        supportingFiles,
      })),
      { ...uncachedIdentity, supportingFiles },
    ],
  });
  assert.deepEqual(
    coverage.map((item) => [
      item.status,
      item.entry,
      item.supportingFiles
        .filter((file) => file.status === "missing")
        .map((file) => file.path),
      item.supportingFiles
        .filter((file) => file.status === "unavailable")
        .map((file) => file.path),
    ]),
    [
      ["complete", "present", [], []],
      ["missing-companions", "present", ["companion.txt"], []],
      ["complete", "present", [], []],
      ["complete", "present", [], []],
      ["missing-pin", "unavailable", [], ["companion.txt", "note.txt"]],
    ],
  );

  const missedPins = [];
  const copied = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: async (identity) => {
      missedPins.push(identity);
      throw new Error(`offline reader disabled for ${identity.commit}`);
    },
    requests: [
      ...identities.map((identity) => ({
        ...identity,
        files: requiredFiles,
      })),
      { ...uncachedIdentity, files: requiredFiles },
    ],
  });
  assert.deepEqual(missedPins, [uncachedIdentity]);

  for (let requestIndex = 0; requestIndex < states.length; requestIndex += 1) {
    for (const [fileIndex, path] of requiredFiles.entries()) {
      const result =
        copied.results[requestIndex * requiredFiles.length + fileIndex];
      if (!Object.hasOwn(states[requestIndex], path)) {
        assert.equal(result.status, "missing-file");
      } else {
        assert.equal(result.status, "read");
        assert.equal(
          Buffer.from(result.bytes).toString("utf8"),
          states[requestIndex][path],
        );
      }
    }
  }
  const restoredOffset = 3 * requiredFiles.length;
  for (const [fileIndex, path] of requiredFiles.entries()) {
    assert.deepEqual(
      Buffer.from(copied.results[restoredOffset + fileIndex].bytes),
      Buffer.from(copied.results[fileIndex].bytes),
    );
    assert.equal(
      Buffer.from(copied.results[restoredOffset + fileIndex].bytes).toString(
        "utf8",
      ),
      states[0][path],
    );
  }
  const uncachedOffset = 4 * requiredFiles.length;
  for (let fileIndex = 0; fileIndex < requiredFiles.length; fileIndex += 1) {
    assert.equal(
      copied.results[uncachedOffset + fileIndex].status,
      "missing-pin",
    );
  }
});

test("repeats offline checks with reader disabled and a second folder sharing the commit", async (t) => {
  const {
    cacheRoot,
    states,
    siblingFiles,
    identities,
    sharedIdentity,
    uncachedIdentity,
  } = await seedFixtureCache(t);
  assert.equal(sharedIdentity.commit, identities[0].commit);
  assert.notEqual(sharedIdentity.folder, identities[0].folder);

  const disabledCalls = [];
  const disabledReader = async (identity) => {
    disabledCalls.push(`${identity.folder}\0${identity.commit}`);
    throw new Error("reader disabled");
  };

  for (const identity of [...identities, sharedIdentity]) {
    const cached = await cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot: disabledReader,
    });
    assert.equal(cached.identity.folder, identity.folder);
    assert.equal(cached.identity.commit, identity.commit);
  }
  assert.deepEqual(disabledCalls, []);

  const coverage = await checkOfflineRequiredFileCoverage({
    cacheRoot,
    requests: [
      { ...identities[0], supportingFiles },
      { ...identities[1], supportingFiles },
      { ...identities[2], supportingFiles },
      { ...identities[3], supportingFiles },
      { ...sharedIdentity, supportingFiles },
      { ...uncachedIdentity, supportingFiles },
    ],
  });
  assert.deepEqual(
    coverage.map(({ identity, status, supportingFiles: files }) => [
      identity.folder,
      identity.commit === sharedIdentity.commit,
      status,
      files.map(({ status: fileStatus }) => fileStatus),
    ]),
    [
      [primaryFolder, true, "complete", ["present", "present"]],
      [primaryFolder, false, "missing-companions", ["missing", "present"]],
      [primaryFolder, false, "complete", ["present", "present"]],
      [primaryFolder, false, "complete", ["present", "present"]],
      [sharedCommitFolder, true, "complete", ["present", "present"]],
      [primaryFolder, false, "missing-pin", ["unavailable", "unavailable"]],
    ],
  );

  const copied = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: disabledReader,
    requests: [
      { ...identities[0], files: requiredFiles },
      { ...sharedIdentity, files: requiredFiles },
      { ...identities[3], files: requiredFiles },
      { ...uncachedIdentity, files: requiredFiles },
    ],
  });
  assert.deepEqual(disabledCalls, [
    `${uncachedIdentity.folder}\0${uncachedIdentity.commit}`,
  ]);

  const readText = (requestIndex, fileIndex) => {
    const result =
      copied.results[requestIndex * requiredFiles.length + fileIndex];
    assert.equal(result.status, "read");
    return Buffer.from(result.bytes).toString("utf8");
  };
  for (const [fileIndex, path] of requiredFiles.entries()) {
    assert.equal(readText(0, fileIndex), states[0][path]);
    assert.equal(readText(1, fileIndex), siblingFiles[path]);
    assert.notEqual(readText(0, fileIndex), readText(1, fileIndex));
    assert.equal(readText(2, fileIndex), states[0][path]);
    assert.equal(
      copied.results[3 * requiredFiles.length + fileIndex].status,
      "missing-pin",
    );
  }
});
