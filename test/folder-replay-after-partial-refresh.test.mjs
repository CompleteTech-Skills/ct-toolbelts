import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/belt-refresh-replay";
const sharedReferencePath = "references/shared.md";
const sharedReferenceBytes = Buffer.from(
  "Shared reference bytes — unchanged across folders and commits\n",
  "utf8",
);
const deletedPath = "deprecated.md";
const deletedBytes = Buffer.from(
  "Legacy note kept in beta v1 and removed in beta v2\n",
  "utf8",
);

const folders = {
  alpha: "skills/alpha",
  beta: "skills/beta",
  gamma: "skills/gamma",
};

const filesV1 = {
  [folders.alpha]: {
    "SKILL.md": Buffer.from("# Alpha\nOriginal alpha instructions.\n", "utf8"),
    [sharedReferencePath]: sharedReferenceBytes,
    "alpha.txt": Buffer.from("Alpha payload v1\n", "utf8"),
  },
  [folders.beta]: {
    "SKILL.md": Buffer.from("# Beta\nOriginal beta instructions v1.\n", "utf8"),
    [sharedReferencePath]: sharedReferenceBytes,
    [deletedPath]: deletedBytes,
  },
  [folders.gamma]: {
    "SKILL.md": Buffer.from("# Gamma\nOriginal gamma instructions.\n", "utf8"),
    [sharedReferencePath]: sharedReferenceBytes,
    "gamma.txt": Buffer.from("Gamma payload v1\n", "utf8"),
  },
};

const filesV2 = {
  [folders.alpha]: filesV1[folders.alpha],
  [folders.beta]: {
    "SKILL.md": Buffer.from("# Beta\nUpdated beta instructions v2.\n", "utf8"),
    [sharedReferencePath]: sharedReferenceBytes,
    "notes/release.md": Buffer.from(
      "Release note added in beta v2 after removing deprecated.md\n",
      "utf8",
    ),
  },
  [folders.gamma]: filesV1[folders.gamma],
};

function compareNames(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function hashGitObject(algorithm, type, body) {
  return createHash(algorithm)
    .update(Buffer.from(`${type} ${body.length}\0`, "utf8"))
    .update(body)
    .digest("hex");
}

function encodeGitTree(entries) {
  const sorted = [...entries].sort((a, b) => {
    const keyA = Buffer.from(a[0] === "40000" ? `${a[1]}/` : a[1], "utf8");
    const keyB = Buffer.from(b[0] === "40000" ? `${b[1]}/` : b[1], "utf8");
    return Buffer.compare(keyA, keyB);
  });
  return Buffer.concat(
    sorted.flatMap(([mode, name, id]) => [
      Buffer.from(`${mode} ${name}\0`, "utf8"),
      Buffer.from(id, "hex"),
    ]),
  );
}

function buildFolderTree(algorithm, fileMap, saveTree) {
  const root = { dirs: new Map(), files: new Map() };
  for (const [relativePath, bytes] of Object.entries(fileMap)) {
    const parts = relativePath.split("/");
    let node = root;
    for (const part of parts.slice(0, -1)) {
      if (!node.dirs.has(part))
        node.dirs.set(part, { dirs: new Map(), files: new Map() });
      node = node.dirs.get(part);
    }
    node.files.set(parts.at(-1), bytes);
  }

  function writeNode(node) {
    const entries = [];
    for (const [name, child] of node.dirs)
      entries.push(["40000", name, writeNode(child)]);
    for (const [name, bytes] of node.files)
      entries.push(["100644", name, hashGitObject(algorithm, "blob", bytes)]);
    return saveTree(entries);
  }

  return writeNode(root);
}

function buildCommitFixture({
  algorithm,
  folderFiles,
  parent,
  timestamp,
  message,
}) {
  const allTrees = {};
  const folderTrees = new Map();

  function recordTree(target, entries) {
    const body = encodeGitTree(entries);
    const id = hashGitObject(algorithm, "tree", body);
    const encoded = body.toString("base64");
    allTrees[id] = encoded;
    if (target) target[id] = encoded;
    return id;
  }

  const skillTreeIds = {};
  for (const folder of Object.values(folders)) {
    const localTrees = {};
    const leafId = buildFolderTree(algorithm, folderFiles[folder], (entries) =>
      recordTree(localTrees, entries),
    );
    skillTreeIds[folder] = { leafId, localTrees };
  }

  const skillsTreeId = recordTree(
    null,
    Object.values(folders).map((folder) => [
      "40000",
      folder.split("/").at(-1),
      skillTreeIds[folder].leafId,
    ]),
  );
  const rootTreeId = recordTree(null, [["40000", "skills", skillsTreeId]]);

  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const parentLine = parent ? `parent ${parent}\n` : "";
  const commitBody = Buffer.from(
    `tree ${rootTreeId}\n${parentLine}author ${author}\ncommitter ${author}\n\n${message}\n`,
    "utf8",
  );
  const commit = hashGitObject(algorithm, "commit", commitBody);

  for (const folder of Object.values(folders)) {
    const { localTrees } = skillTreeIds[folder];
    folderTrees.set(folder, {
      ...localTrees,
      [skillsTreeId]: allTrees[skillsTreeId],
      [rootTreeId]: allTrees[rootTreeId],
    });
  }

  const snapshots = new Map(
    Object.values(folders).map((folder) => [
      folder,
      {
        repository,
        folder,
        commit,
        complete: true,
        git: {
          commit: commitBody.toString("base64"),
          trees: folderTrees.get(folder),
        },
        entries: Object.entries(folderFiles[folder])
          .sort(([a], [b]) => compareNames(a, b))
          .map(([path, bytes]) => ({
            path,
            kind: "file",
            executable: false,
            bytes: new Uint8Array(bytes),
          })),
      },
    ]),
  );

  return { commit, snapshots, folderFiles };
}

function cloneSnapshot(snapshot) {
  return {
    ...snapshot,
    git: { commit: snapshot.git.commit, trees: { ...snapshot.git.trees } },
    entries: snapshot.entries.map((entry) => ({
      ...entry,
      bytes: entry.bytes ? new Uint8Array(entry.bytes) : undefined,
    })),
  };
}

function identityKey(identity) {
  return `${identity.repository}::${identity.folder}::${identity.commit}`;
}

async function createSandbox(t) {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "folder-replay-after-partial-refresh-")),
  );
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function walkStoredFiles(root, prefix = "") {
  const files = new Map();
  const directory = prefix ? join(root, ...prefix.split("/")) : root;
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    assert.equal(
      entry.isSymbolicLink(),
      false,
      `unexpected symlink at ${prefix ? `${prefix}/${entry.name}` : entry.name}`,
    );
    const relativeName = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      for (const [childName, childBytes] of await walkStoredFiles(
        root,
        relativeName,
      )) {
        files.set(childName, childBytes);
      }
    } else {
      assert.equal(
        entry.isFile(),
        true,
        `expected regular file at ${relativeName}`,
      );
      files.set(
        relativeName,
        await readFile(join(root, ...relativeName.split("/"))),
      );
    }
  }
  return files;
}

async function assertCachedBytes(
  cached,
  expectedFolder,
  expectedCommit,
  expectedFiles,
) {
  assert.deepEqual(cached.identity, {
    repository,
    folder: expectedFolder,
    commit: expectedCommit,
  });
  const expectedNames = Object.keys(expectedFiles).sort(compareNames);
  assert.deepEqual(cached.files, expectedNames);

  const stored = await walkStoredFiles(cached.path);
  const storedNames = [...stored.keys()].sort(compareNames);
  assert.deepEqual(storedNames, expectedNames);

  for (const [name, expectedBytes] of Object.entries(expectedFiles)) {
    const actualBytes = stored.get(name);
    assert.ok(actualBytes, `missing stored file ${name}`);
    assert.equal(
      Buffer.compare(actualBytes, expectedBytes),
      0,
      `byte mismatch for ${expectedFolder}@${expectedCommit}:${name}`,
    );
  }
}

for (const algorithm of ["sha1", "sha256"]) {
  test(`partial refresh interruption preserves prior pins and replays updated belt offline in reverse (${algorithm})`, async (t) => {
    const cacheRoot = await createSandbox(t);
    const v1 = buildCommitFixture({
      algorithm,
      folderFiles: filesV1,
      timestamp: 1700001000,
      message: "Initial belt sibling pins",
    });
    const v2 = buildCommitFixture({
      algorithm,
      folderFiles: filesV2,
      parent: v1.commit,
      timestamp: 1700002000,
      message: "Refresh beta with updated instructions and deleted legacy note",
    });
    assert.notEqual(v1.commit, v2.commit);

    const requested = [];
    const byKey = new Map();
    for (const fixture of [v1, v2]) {
      for (const [folder, snapshot] of fixture.snapshots) {
        byKey.set(
          identityKey({ repository, folder, commit: fixture.commit }),
          snapshot,
        );
      }
    }

    const onlineReader = async (identity) => {
      const key = identityKey(identity);
      requested.push(key);
      const snapshot = byKey.get(key);
      assert.ok(snapshot, `unexpected snapshot request for ${key}`);
      return cloneSnapshot(snapshot);
    };

    const offlineRequested = [];
    const rejectingReader = async (identity) => {
      offlineRequested.push(identityKey(identity));
      throw new Error(
        `offline reader rejected ${identity.folder}@${identity.commit}`,
      );
    };

    // Initial cache of all sibling folders at v1.
    const alphaV1 = await cacheSkillFolder({
      repository,
      folder: folders.alpha,
      commit: v1.commit,
      cacheRoot,
      readSnapshot: onlineReader,
    });
    const betaV1 = await cacheSkillFolder({
      repository,
      folder: folders.beta,
      commit: v1.commit,
      cacheRoot,
      readSnapshot: onlineReader,
    });
    const gammaV1 = await cacheSkillFolder({
      repository,
      folder: folders.gamma,
      commit: v1.commit,
      cacheRoot,
      readSnapshot: onlineReader,
    });

    assert.deepEqual(requested, [
      identityKey({ repository, folder: folders.alpha, commit: v1.commit }),
      identityKey({ repository, folder: folders.beta, commit: v1.commit }),
      identityKey({ repository, folder: folders.gamma, commit: v1.commit }),
    ]);

    await assertCachedBytes(
      alphaV1,
      folders.alpha,
      v1.commit,
      filesV1[folders.alpha],
    );
    await assertCachedBytes(
      betaV1,
      folders.beta,
      v1.commit,
      filesV1[folders.beta],
    );
    await assertCachedBytes(
      gammaV1,
      folders.gamma,
      v1.commit,
      filesV1[folders.gamma],
    );

    const cacheEntriesBeforeInterrupt = (await readdir(cacheRoot)).sort(
      compareNames,
    );

    // Interrupt only the new folder revision's writer after writing partial bytes.
    let interruptedWrites = 0;
    await assert.rejects(
      cacheSkillFolder({
        repository,
        folder: folders.beta,
        commit: v2.commit,
        cacheRoot,
        readSnapshot: onlineReader,
        writeFile: async (targetPath, bytes) => {
          interruptedWrites += 1;
          await writeFile(
            targetPath,
            bytes.subarray(0, Math.min(8, bytes.length)),
          );
          throw new Error("synthetic interrupted writer for beta v2");
        },
      }),
      /synthetic interrupted writer for beta v2/,
    );
    assert.equal(interruptedWrites, 1);
    assert.deepEqual(
      (await readdir(cacheRoot)).sort(compareNames),
      cacheEntriesBeforeInterrupt,
    );

    // Reopen with a reader that rejects every call.
    const reopenedAlphaV1 = await cacheSkillFolder({
      repository,
      folder: folders.alpha,
      commit: v1.commit,
      cacheRoot,
      readSnapshot: rejectingReader,
    });
    const reopenedBetaV1 = await cacheSkillFolder({
      repository,
      folder: folders.beta,
      commit: v1.commit,
      cacheRoot,
      readSnapshot: rejectingReader,
    });
    const reopenedGammaV1 = await cacheSkillFolder({
      repository,
      folder: folders.gamma,
      commit: v1.commit,
      cacheRoot,
      readSnapshot: rejectingReader,
    });

    assert.equal(reopenedAlphaV1.path, alphaV1.path);
    assert.equal(reopenedBetaV1.path, betaV1.path);
    assert.equal(reopenedGammaV1.path, gammaV1.path);
    await assertCachedBytes(
      reopenedAlphaV1,
      folders.alpha,
      v1.commit,
      filesV1[folders.alpha],
    );
    await assertCachedBytes(
      reopenedBetaV1,
      folders.beta,
      v1.commit,
      filesV1[folders.beta],
    );
    await assertCachedBytes(
      reopenedGammaV1,
      folders.gamma,
      v1.commit,
      filesV1[folders.gamma],
    );
    assert.deepEqual(offlineRequested, []);

    // The missing revision cannot report success when the reader rejects.
    await assert.rejects(
      cacheSkillFolder({
        repository,
        folder: folders.beta,
        commit: v2.commit,
        cacheRoot,
        readSnapshot: rejectingReader,
      }),
      /offline reader rejected/,
    );
    assert.deepEqual(offlineRequested, [
      identityKey({ repository, folder: folders.beta, commit: v2.commit }),
    ]);

    // Retry only the new pin online and verify which identities requested snapshots.
    const requestsBeforeRetry = requested.length;
    const betaV2 = await cacheSkillFolder({
      repository,
      folder: folders.beta,
      commit: v2.commit,
      cacheRoot,
      readSnapshot: onlineReader,
    });
    assert.deepEqual(requested.slice(requestsBeforeRetry), [
      identityKey({ repository, folder: folders.beta, commit: v2.commit }),
    ]);
    assert.notEqual(betaV2.path, betaV1.path);
    await assertCachedBytes(
      betaV2,
      folders.beta,
      v2.commit,
      filesV2[folders.beta],
    );

    // Replay the entire updated belt offline in reverse order, plus previous beta pin.
    const replayOfflineCalls = [];
    const strictOfflineReader = async (identity) => {
      replayOfflineCalls.push(identityKey(identity));
      throw new Error(
        `unexpected replay snapshot request for ${identity.folder}`,
      );
    };

    const replayedGammaV1 = await cacheSkillFolder({
      repository,
      folder: folders.gamma,
      commit: v1.commit,
      cacheRoot,
      readSnapshot: strictOfflineReader,
    });
    const replayedBetaV2 = await cacheSkillFolder({
      repository,
      folder: folders.beta,
      commit: v2.commit,
      cacheRoot,
      readSnapshot: strictOfflineReader,
    });
    const replayedAlphaV1 = await cacheSkillFolder({
      repository,
      folder: folders.alpha,
      commit: v1.commit,
      cacheRoot,
      readSnapshot: strictOfflineReader,
    });
    const replayedBetaV1 = await cacheSkillFolder({
      repository,
      folder: folders.beta,
      commit: v1.commit,
      cacheRoot,
      readSnapshot: strictOfflineReader,
    });

    assert.deepEqual(replayOfflineCalls, []);
    assert.equal(replayedGammaV1.path, gammaV1.path);
    assert.equal(replayedBetaV2.path, betaV2.path);
    assert.equal(replayedAlphaV1.path, alphaV1.path);
    assert.equal(replayedBetaV1.path, betaV1.path);

    await assertCachedBytes(
      replayedGammaV1,
      folders.gamma,
      v1.commit,
      filesV1[folders.gamma],
    );
    await assertCachedBytes(
      replayedBetaV2,
      folders.beta,
      v2.commit,
      filesV2[folders.beta],
    );
    await assertCachedBytes(
      replayedAlphaV1,
      folders.alpha,
      v1.commit,
      filesV1[folders.alpha],
    );
    await assertCachedBytes(
      replayedBetaV1,
      folders.beta,
      v1.commit,
      filesV1[folders.beta],
    );

    // Explicitly verify unchanged shared reference bytes across all pins.
    for (const cached of [
      replayedGammaV1,
      replayedBetaV2,
      replayedAlphaV1,
      replayedBetaV1,
    ]) {
      const refBytes = await readFile(
        join(cached.path, ...sharedReferencePath.split("/")),
      );
      assert.equal(Buffer.compare(refBytes, sharedReferenceBytes), 0);
    }

    // Explicitly verify the deleted file remains in beta v1 and is absent from beta v2.
    const oldDeletedBytes = await readFile(
      join(replayedBetaV1.path, deletedPath),
    );
    assert.equal(Buffer.compare(oldDeletedBytes, deletedBytes), 0);
    assert.equal(replayedBetaV2.files.includes(deletedPath), false);
    await assert.rejects(readFile(join(replayedBetaV2.path, deletedPath)));
  });
}

test("paused writer for new revision does not block offline reads of previous pins", async (t) => {
  const cacheRoot = await createSandbox(t);
  const v1 = buildCommitFixture({
    algorithm: "sha1",
    folderFiles: filesV1,
    timestamp: 1700003000,
    message: "Baseline pins before concurrent paused write",
  });
  const v2 = buildCommitFixture({
    algorithm: "sha1",
    folderFiles: filesV2,
    parent: v1.commit,
    timestamp: 1700004000,
    message: "Paused refresh of beta",
  });

  const alphaV1 = await cacheSkillFolder({
    repository,
    folder: folders.alpha,
    commit: v1.commit,
    cacheRoot,
    readSnapshot: async () => cloneSnapshot(v1.snapshots.get(folders.alpha)),
  });
  const betaV1 = await cacheSkillFolder({
    repository,
    folder: folders.beta,
    commit: v1.commit,
    cacheRoot,
    readSnapshot: async () => cloneSnapshot(v1.snapshots.get(folders.beta)),
  });
  const entriesBefore = (await readdir(cacheRoot)).sort(compareNames);

  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const pendingBetaV2 = cacheSkillFolder({
    repository,
    folder: folders.beta,
    commit: v2.commit,
    cacheRoot,
    readSnapshot: async () => cloneSnapshot(v2.snapshots.get(folders.beta)),
    writeFile: async (targetPath, bytes) => {
      await writeFile(targetPath, bytes);
      entered.resolve();
      await release.promise;
      throw new Error("synthetic paused writer failure");
    },
  });

  await entered.promise;
  try {
    const offline = async () => {
      throw new Error("offline reader must not be called");
    };
    const reopenedAlpha = await cacheSkillFolder({
      repository,
      folder: folders.alpha,
      commit: v1.commit,
      cacheRoot,
      readSnapshot: offline,
    });
    const reopenedBeta = await cacheSkillFolder({
      repository,
      folder: folders.beta,
      commit: v1.commit,
      cacheRoot,
      readSnapshot: offline,
    });
    assert.equal(reopenedAlpha.path, alphaV1.path);
    assert.equal(reopenedBeta.path, betaV1.path);
    await assertCachedBytes(
      reopenedAlpha,
      folders.alpha,
      v1.commit,
      filesV1[folders.alpha],
    );
    await assertCachedBytes(
      reopenedBeta,
      folders.beta,
      v1.commit,
      filesV1[folders.beta],
    );
    await assert.rejects(
      cacheSkillFolder({
        repository,
        folder: folders.beta,
        commit: v2.commit,
        cacheRoot,
        readSnapshot: offline,
      }),
      /offline reader must not be called/,
    );
  } finally {
    release.resolve();
  }

  await assert.rejects(pendingBetaV2, /synthetic paused writer failure/);
  assert.deepEqual(
    (await readdir(cacheRoot)).sort(compareNames),
    entriesBefore,
  );
});
