import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import { createCoalescedSnapshotReader } from "../packages/core/src/folder-snapshot-coalescing.ts";

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function isPathInside(parent, target) {
  const rel = relative(parent, target);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

function buildSyntheticSnapshot({
  repository = "example-org/sample-skills",
  folder = "skills/alpha",
  files = {
    "SKILL.md": Buffer.from("# Alpha\nSynthetic inert skill.\n"),
    "references/guide.md": Buffer.from("Synthetic inert reference.\n"),
  },
  algorithm = "sha1",
  commitMessage = "synthetic snapshot",
} = {}) {
  const trees = {};
  const objectId = (type, body) =>
    createHash(algorithm)
      .update(Buffer.from(`${type} ${body.length}\0`))
      .update(body)
      .digest("hex");

  const makeTree = (items) => {
    const sorted = [...items].sort(([modeA, nameA], [modeB, nameB]) => {
      const keyA = modeA === "40000" ? `${nameA}/` : nameA;
      const keyB = modeB === "40000" ? `${nameB}/` : nameB;
      return Buffer.compare(Buffer.from(keyA), Buffer.from(keyB));
    });
    const body = Buffer.concat(
      sorted.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const nested = new Map();
  const entries = [];
  for (const [relPath, rawBytes] of Object.entries(files)) {
    const bytes = new Uint8Array(rawBytes);
    entries.push({
      path: relPath,
      kind: "file",
      executable: false,
      bytes,
    });
    const parts = relPath.split("/");
    let node = nested;
    for (const part of parts.slice(0, -1)) {
      if (!node.has(part)) node.set(part, new Map());
      node = node.get(part);
    }
    node.set(parts.at(-1), {
      mode: "100644",
      id: objectId("blob", bytes),
    });
  }

  const buildTree = (node) =>
    makeTree(
      [...node.entries()].map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, buildTree(value)]
          : [value.mode, name, value.id],
      ),
    );

  let currentTreeId = buildTree(nested);
  const folderParts = folder === "." ? [] : folder.split("/");
  for (let i = folderParts.length - 1; i >= 0; i -= 1) {
    currentTreeId = makeTree([["40000", folderParts[i], currentTreeId]]);
  }

  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${currentTreeId}\nauthor ${author}\ncommitter ${author}\n\n${commitMessage}\n`,
  );
  const commit = objectId("commit", commitBody);

  return {
    repository,
    folder,
    commit,
    complete: true,
    git: {
      commit: commitBody.toString("base64"),
      trees,
    },
    entries,
  };
}

function cloneSnapshot(snapshot) {
  return {
    repository: snapshot.repository,
    folder: snapshot.folder,
    commit: snapshot.commit,
    complete: snapshot.complete,
    git: {
      commit: snapshot.git.commit,
      trees: { ...snapshot.git.trees },
    },
    entries: snapshot.entries.map((entry) => ({
      path: entry.path,
      kind: entry.kind,
      executable: entry.executable,
      bytes: new Uint8Array(entry.bytes),
    })),
  };
}

async function assertCachedContents(result, cacheRoot, expectedFiles) {
  assert.equal(isPathInside(cacheRoot, result.path), true);
  assert.deepEqual([...result.files].sort(), Object.keys(expectedFiles).sort());
  for (const [relPath, expectedBytes] of Object.entries(expectedFiles)) {
    const actual = await readFile(join(result.path, ...relPath.split("/")));
    assert.deepEqual(actual, expectedBytes);
  }
}

async function assertOfflineReuse(
  cacheRoot,
  identity,
  expectedFiles,
  expectedPath,
) {
  let offlineCalls = 0;
  const reused = await cacheSkillFolder({
    cacheRoot,
    repository: identity.repository,
    folder: identity.folder,
    commit: identity.commit,
    readSnapshot: async () => {
      offlineCalls += 1;
      throw new Error("offline reuse must not invoke source reader");
    },
  });
  assert.equal(offlineCalls, 0);
  assert.equal(reused.path, expectedPath);
  await assertCachedContents(reused, cacheRoot, expectedFiles);
  return reused;
}

test("retries a coalesced source failure from a rejection handler while sibling and other commit stay active", async (t) => {
  for (const algorithm of ["sha1", "sha256"]) {
    await t.test(`two-wave retry (${algorithm})`, async (t) => {
      const baseDir = await realpath(
        await mkdtemp(join(tmpdir(), "ct-coalesced-source-retry-")),
      );
      t.after(() => rm(baseDir, { recursive: true, force: true }));

      const rootPrimary = join(baseDir, "primary");
      const rootDeferred = join(baseDir, "deferred");
      const rootSibling = join(baseDir, "sibling");
      const rootOtherCommit = join(baseDir, "other-commit");

      const primaryFiles = {
        "SKILL.md": Buffer.from(`# Primary ${algorithm}\nFresh retry bytes.\n`),
        "references/guide.md": Buffer.from(
          `Primary guide (${algorithm}) recovered.\n`,
        ),
      };
      const siblingFiles = {
        "SKILL.md": Buffer.from(`# Sibling ${algorithm}\nInert sibling.\n`),
        "references/note.md": Buffer.from(`Sibling note (${algorithm}).\n`),
      };
      const otherCommitFiles = {
        "SKILL.md": Buffer.from(
          `# Primary ${algorithm} alt commit\nOther exact commit bytes.\n`,
        ),
        "references/guide.md": Buffer.from(
          `Other commit guide (${algorithm}).\n`,
        ),
      };

      const primary = buildSyntheticSnapshot({
        repository: "example-org/sample-skills",
        folder: "skills/alpha",
        files: primaryFiles,
        algorithm,
        commitMessage: `primary ${algorithm}`,
      });
      const sibling = buildSyntheticSnapshot({
        repository: "example-org/sample-skills",
        folder: "skills/beta",
        files: siblingFiles,
        algorithm,
        commitMessage: `sibling ${algorithm}`,
      });
      const otherCommit = buildSyntheticSnapshot({
        repository: "example-org/sample-skills",
        folder: "skills/alpha",
        files: otherCommitFiles,
        algorithm,
        commitMessage: `other commit ${algorithm}`,
      });

      assert.notEqual(primary.commit, otherCommit.commit);

      const primaryFirstGate = createDeferred();
      const primaryRetryGate = createDeferred();
      const primaryDeferredRecoveryGate = createDeferred();
      const siblingGate = createDeferred();
      const otherCommitGate = createDeferred();

      const wave1AllEntered = createDeferred();
      const wave2RetryEntered = createDeferred();
      const wave2RecoveryEntered = createDeferred();

      const firstFailure = new Error(`transient source failure (${algorithm})`);
      const sourceCalls = [];
      let wrapperCalls = 0;

      const keyOf = (identity) =>
        `${identity.folder}|${identity.commit.toLowerCase()}`;
      const primaryKey = keyOf(primary);
      const siblingKey = keyOf(sibling);
      const otherCommitKey = keyOf(otherCommit);
      let primarySourceAttempts = 0;

      const coalesced = createCoalescedSnapshotReader(async (identity) => {
        const key = keyOf(identity);
        sourceCalls.push(key);
        if (key === primaryKey) {
          primarySourceAttempts += 1;
          if (primarySourceAttempts === 1) return primaryFirstGate.promise;
          if (primarySourceAttempts === 2) {
            wave2RetryEntered.resolve();
            return primaryRetryGate.promise;
          }
          if (primarySourceAttempts === 3) {
            wave2RecoveryEntered.resolve();
            return primaryDeferredRecoveryGate.promise;
          }
          assert.fail(
            `unexpected extra primary read #${primarySourceAttempts}`,
          );
        }
        if (key === siblingKey) return siblingGate.promise;
        if (key === otherCommitKey) return otherCommitGate.promise;
        assert.fail(`unexpected source read for ${key}`);
      });

      const sharedReader = (identity) => {
        wrapperCalls += 1;
        if (wrapperCalls === 4) wave1AllEntered.resolve();
        return coalesced(identity);
      };

      let primaryFirstError = null;
      let deferredCallerError = null;
      let siblingSettled = false;
      let otherCommitSettled = false;

      // Launch Wave 1: two equivalent spellings of primary, one sibling folder, one other commit.
      const primaryWithRetry = cacheSkillFolder({
        cacheRoot: rootPrimary,
        repository: "example-org/sample-skills",
        folder: primary.folder,
        commit: primary.commit,
        readSnapshot: sharedReader,
      }).catch((error) => {
        primaryFirstError = error;
        return cacheSkillFolder({
          cacheRoot: rootPrimary,
          repository: "github.com/Example-Org/Sample-Skills",
          folder: primary.folder,
          commit: primary.commit.toUpperCase(),
          readSnapshot: sharedReader,
        });
      });

      const deferredCaller = cacheSkillFolder({
        cacheRoot: rootDeferred,
        repository: "github.com/Example-Org/Sample-Skills",
        folder: primary.folder,
        commit: primary.commit.toUpperCase(),
        readSnapshot: sharedReader,
      }).catch((error) => {
        deferredCallerError = error;
        return null;
      });

      const siblingPromise = cacheSkillFolder({
        cacheRoot: rootSibling,
        repository: sibling.repository,
        folder: sibling.folder,
        commit: sibling.commit,
        readSnapshot: sharedReader,
      }).then((result) => {
        siblingSettled = true;
        return result;
      });

      const otherCommitPromise = cacheSkillFolder({
        cacheRoot: rootOtherCommit,
        repository: otherCommit.repository,
        folder: otherCommit.folder,
        commit: otherCommit.commit,
        readSnapshot: sharedReader,
      }).then((result) => {
        otherCommitSettled = true;
        return result;
      });

      await wave1AllEntered.promise;
      assert.equal(sourceCalls.length, 3);
      assert.deepEqual(
        [...sourceCalls].sort(),
        [primaryKey, siblingKey, otherCommitKey].sort(),
      );
      assert.equal(siblingSettled, false);
      assert.equal(otherCommitSettled, false);

      // Fail Wave 1 for primary; primaryWithRetry immediately starts Wave 2 from its rejection handler.
      primaryFirstGate.reject(firstFailure);

      await wave2RetryEntered.promise;
      const deferredWave1Result = await deferredCaller;
      assert.equal(deferredWave1Result, null);
      assert.equal(primaryFirstError, firstFailure);
      assert.equal(deferredCallerError, firstFailure);
      assert.equal(primarySourceAttempts, 2);
      assert.equal(sourceCalls.length, 4);
      assert.equal(siblingSettled, false);
      assert.equal(otherCommitSettled, false);

      // Nothing is published yet in either primary root.
      await assert.rejects(readdir(rootPrimary), { code: "ENOENT" });
      await assert.rejects(readdir(rootDeferred), { code: "ENOENT" });

      // Resolve Wave 2 retry with fresh bytes while sibling and otherCommit remain active.
      primaryRetryGate.resolve(cloneSnapshot(primary));
      const primaryResult = await primaryWithRetry;
      await assertCachedContents(primaryResult, rootPrimary, primaryFiles);
      assert.equal(siblingSettled, false);
      assert.equal(otherCommitSettled, false);

      // Complete the other exact commit and sibling independently.
      otherCommitGate.resolve(cloneSnapshot(otherCommit));
      const otherCommitResult = await otherCommitPromise;
      await assertCachedContents(
        otherCommitResult,
        rootOtherCommit,
        otherCommitFiles,
      );
      assert.equal(siblingSettled, false);

      siblingGate.resolve(cloneSnapshot(sibling));
      const siblingResult = await siblingPromise;
      await assertCachedContents(siblingResult, rootSibling, siblingFiles);

      // Now the caller that deferred its recovery retries and obtains fresh bytes.
      const deferredRecoveryPromise = cacheSkillFolder({
        cacheRoot: rootDeferred,
        repository: "example-org/sample-skills",
        folder: primary.folder,
        commit: primary.commit,
        readSnapshot: sharedReader,
      });
      await wave2RecoveryEntered.promise;
      assert.equal(primarySourceAttempts, 3);
      primaryDeferredRecoveryGate.resolve(cloneSnapshot(primary));
      const deferredResult = await deferredRecoveryPromise;
      await assertCachedContents(deferredResult, rootDeferred, primaryFiles);

      assert.equal(sourceCalls.length, 5);
      assert.equal(sourceCalls.filter((key) => key === primaryKey).length, 3);
      assert.equal(sourceCalls.filter((key) => key === siblingKey).length, 1);
      assert.equal(
        sourceCalls.filter((key) => key === otherCommitKey).length,
        1,
      );

      // Every published copy must reopen offline with zero source calls.
      await assertOfflineReuse(
        rootPrimary,
        primary,
        primaryFiles,
        primaryResult.path,
      );
      await assertOfflineReuse(
        rootDeferred,
        primary,
        primaryFiles,
        deferredResult.path,
      );
      await assertOfflineReuse(
        rootSibling,
        sibling,
        siblingFiles,
        siblingResult.path,
      );
      await assertOfflineReuse(
        rootOtherCommit,
        otherCommit,
        otherCommitFiles,
        otherCommitResult.path,
      );
    });
  }
});

test("two callers retrying from rejection handlers coalesce their second wave into one source read", async (t) => {
  const baseDir = await realpath(
    await mkdtemp(join(tmpdir(), "ct-coalesced-wave2-join-")),
  );
  t.after(() => rm(baseDir, { recursive: true, force: true }));

  const rootOne = join(baseDir, "one");
  const rootTwo = join(baseDir, "two");
  const expectedFiles = {
    "SKILL.md": Buffer.from("# Joined Wave 2\nFresh shared retry bytes.\n"),
    "references/check.md": Buffer.from("Verified offline bytes.\n"),
  };
  const snapshot = buildSyntheticSnapshot({
    repository: "example-org/sample-skills",
    folder: "skills/joined",
    files: expectedFiles,
    algorithm: "sha1",
    commitMessage: "joined retry",
  });

  const firstGate = createDeferred();
  const secondGate = createDeferred();
  const bothWave1Entered = createDeferred();
  const bothWave2Entered = createDeferred();
  const failure = new Error("wave 1 synthetic rejection");

  let wrapperCalls = 0;
  let sourceReads = 0;

  const coalesced = createCoalescedSnapshotReader(async () => {
    sourceReads += 1;
    if (sourceReads === 1) return firstGate.promise;
    if (sourceReads === 2) return secondGate.promise;
    assert.fail(`expected at most two source reads, saw #${sourceReads}`);
  });

  const sharedReader = (identity) => {
    wrapperCalls += 1;
    if (wrapperCalls === 2) bothWave1Entered.resolve();
    if (wrapperCalls === 4) bothWave2Entered.resolve();
    return coalesced(identity);
  };

  const first = cacheSkillFolder({
    cacheRoot: rootOne,
    repository: "example-org/sample-skills",
    folder: snapshot.folder,
    commit: snapshot.commit,
    readSnapshot: sharedReader,
  }).catch((error) => {
    assert.equal(error, failure);
    return cacheSkillFolder({
      cacheRoot: rootOne,
      repository: "github.com/Example-Org/Sample-Skills",
      folder: snapshot.folder,
      commit: snapshot.commit.toUpperCase(),
      readSnapshot: sharedReader,
    });
  });

  const second = cacheSkillFolder({
    cacheRoot: rootTwo,
    repository: "github.com/Example-Org/Sample-Skills",
    folder: snapshot.folder,
    commit: snapshot.commit.toUpperCase(),
    readSnapshot: sharedReader,
  }).catch((error) => {
    assert.equal(error, failure);
    return cacheSkillFolder({
      cacheRoot: rootTwo,
      repository: "example-org/sample-skills",
      folder: snapshot.folder,
      commit: snapshot.commit,
      readSnapshot: sharedReader,
    });
  });

  await bothWave1Entered.promise;
  assert.equal(sourceReads, 1);

  firstGate.reject(failure);
  await bothWave2Entered.promise;
  assert.equal(sourceReads, 2);

  secondGate.resolve(cloneSnapshot(snapshot));
  const [resOne, resTwo] = await Promise.all([first, second]);

  assert.equal(sourceReads, 2);
  await assertCachedContents(resOne, rootOne, expectedFiles);
  await assertCachedContents(resTwo, rootTwo, expectedFiles);

  await assertOfflineReuse(rootOne, snapshot, expectedFiles, resOne.path);
  await assertOfflineReuse(rootTwo, snapshot, expectedFiles, resTwo.path);
});
