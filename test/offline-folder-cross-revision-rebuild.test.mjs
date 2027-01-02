import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/cross-revision-rebuild";
const folder = "skills/alpha";

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function compareGitEntry(left, right) {
  const leftKey = left.mode === "40000" ? `${left.name}/` : left.name;
  const rightKey = right.mode === "40000" ? `${right.name}/` : right.name;
  return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
}

function makeSnapshot({ message, timestamp, files }) {
  const trees = {};
  const writeTree = (items) => {
    const body = Buffer.concat(
      [...items]
        .sort(compareGitEntry)
        .flatMap(({ mode, name, id }) => [
          Buffer.from(`${mode} ${name}\0`),
          Buffer.from(id, "hex"),
        ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const rootNode = { dirs: new Map(), files: new Map() };
  const entries = [];
  for (const [relativePath, value] of Object.entries(files)) {
    const spec =
      typeof value === "string"
        ? { bytes: Buffer.from(value), executable: false }
        : {
            bytes: Buffer.isBuffer(value.bytes)
              ? value.bytes
              : Buffer.from(value.text),
            executable: value.executable ?? false,
          };
    const segments = relativePath.split("/");
    let current = rootNode;
    for (const segment of segments.slice(0, -1)) {
      if (!current.dirs.has(segment)) {
        current.dirs.set(segment, { dirs: new Map(), files: new Map() });
      }
      current = current.dirs.get(segment);
    }
    const leaf = segments.at(-1);
    current.files.set(leaf, {
      mode: spec.executable ? "100755" : "100644",
      id: objectId("blob", spec.bytes),
    });
    entries.push({
      path: relativePath,
      kind: "file",
      executable: spec.executable,
      bytes: spec.bytes,
    });
  }

  const buildNode = (node) => {
    const items = [];
    for (const [name, child] of node.dirs) {
      items.push({ mode: "40000", name, id: buildNode(child) });
    }
    for (const [name, file] of node.files) {
      items.push({ mode: file.mode, name, id: file.id });
    }
    return writeTree(items);
  };

  const folderTreeId = buildNode(rootNode);
  let rootTreeId = folderTreeId;
  for (const segment of folder.split("/").toReversed()) {
    rootTreeId = writeTree([{ mode: "40000", name: segment, id: rootTreeId }]);
  }

  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const commitBytes = Buffer.from(
    `tree ${rootTreeId}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );

  return {
    snapshot: {
      repository,
      folder,
      commit: objectId("commit", commitBytes),
      complete: true,
      git: { commit: commitBytes.toString("base64"), trees },
      entries,
    },
    folderTreeId,
    rootTreeId,
  };
}

function cacheKey(identity) {
  return createHash("sha256")
    .update(
      JSON.stringify([identity.repository, identity.folder, identity.commit]),
    )
    .digest("hex");
}

function identityOf(fixture) {
  return {
    repository: fixture.repository,
    folder: fixture.folder,
    commit: fixture.commit,
  };
}

function expectedDirectories(entries) {
  const dirs = new Set();
  for (const entry of entries) {
    const segments = entry.path.split("/");
    for (let i = 1; i < segments.length; i++) {
      dirs.add(segments.slice(0, i).join("/"));
    }
  }
  return [...dirs].sort();
}

async function listTree(root) {
  const files = [];
  const directories = [];
  async function walk(directory, prefix) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      assert.equal(entry.isSymbolicLink(), false);
      if (entry.isDirectory()) {
        directories.push(relative);
        await walk(join(directory, entry.name), relative);
      } else if (entry.isFile()) {
        files.push(relative);
      } else {
        assert.fail(`unexpected entry type at ${relative}`);
      }
    }
  }
  await walk(root, "");
  return { files: files.sort(), directories: directories.sort() };
}

async function assertCachedMatchesFixture(cached, fixture, obsoletePaths = []) {
  assert.deepEqual(cached.identity, identityOf(fixture));
  const expectedFiles = [...fixture.entries].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
  assert.deepEqual(
    cached.files,
    expectedFiles.map(({ path }) => path),
  );

  const stored = await listTree(cached.path);
  assert.deepEqual(
    stored.files,
    expectedFiles.map(({ path }) => path),
  );
  assert.deepEqual(stored.directories, expectedDirectories(expectedFiles));

  for (const entry of expectedFiles) {
    const target = join(cached.path, ...entry.path.split("/"));
    assert.deepEqual(await readFile(target), entry.bytes);
    if (process.platform !== "win32") {
      assert.equal(
        (await stat(target)).mode & 0o111,
        entry.executable ? 0o111 : 0,
      );
    }
  }

  for (const obsolete of obsoletePaths) {
    assert.equal(stored.files.includes(obsolete), false);
    assert.equal(stored.directories.includes(obsolete), false);
    await assert.rejects(stat(join(cached.path, ...obsolete.split("/"))), {
      code: "ENOENT",
    });
  }
}

async function removeCachedCopy(cacheRoot, identity) {
  const key = cacheKey(identity);
  const recordPath = join(cacheRoot, key);
  const record = (await readFile(recordPath, "utf8")).trim();
  const [recordKey, entryId] = record.split(" ");
  assert.equal(recordKey, key);
  assert.match(entryId, /^[a-f0-9-]{36}$/);
  await rm(recordPath, { force: true });
  await rm(join(cacheRoot, `.entry-${entryId}`), {
    recursive: true,
    force: true,
  });
}

function makeReader(fixturesByCommit, calls) {
  return async (identity) => {
    calls.set(identity.commit, (calls.get(identity.commit) ?? 0) + 1);
    const found = fixturesByCommit.get(identity.commit);
    assert.ok(found, `unexpected commit requested: ${identity.commit}`);
    assert.deepEqual(identity, identityOf(found));
    return found;
  };
}

function makeOfflineReader(calls) {
  return async (identity) => {
    calls.set(identity.commit, (calls.get(identity.commit) ?? 0) + 1);
    throw new Error(`offline: cannot fetch ${identity.commit}`);
  };
}

function countsFor(calls, commits) {
  return commits.map((commit) => calls.get(commit) ?? 0);
}

function makeThreeRevisions() {
  const originalFiles = {
    "SKILL.md": "# Alpha v1\nUse companion.txt at the folder root.\n",
    "companion.txt": "companion payload bytes\n",
    "notes.bin": { bytes: Buffer.from([0, 17, 128, 255]) },
  };
  const middleFiles = {
    "SKILL.md": "# Alpha v2\nUse sub/companion.txt inside the subfolder.\n",
    "sub/companion.txt": "companion payload bytes\n",
    "notes.bin": { bytes: Buffer.from([0, 17, 128, 255]) },
  };

  const first = makeSnapshot({
    message: "first revision: original tree",
    timestamp: 1700000001,
    files: originalFiles,
  });
  const middle = makeSnapshot({
    message: "middle revision: move companion file and edit instructions",
    timestamp: 1700000002,
    files: middleFiles,
  });
  const last = makeSnapshot({
    message: "last revision: restore original tree under a new commit",
    timestamp: 1700000003,
    files: originalFiles,
  });

  assert.equal(
    new Set([
      first.snapshot.commit,
      middle.snapshot.commit,
      last.snapshot.commit,
    ]).size,
    3,
  );
  assert.equal(first.folderTreeId, last.folderTreeId);
  assert.equal(first.rootTreeId, last.rootTreeId);
  assert.notEqual(first.folderTreeId, middle.folderTreeId);

  return {
    first: first.snapshot,
    middle: middle.snapshot,
    last: last.snapshot,
  };
}

test("populates outer pins before middle, verifies offline, removes and refills middle pin", async (t) => {
  const sandbox = await realpath(
    await mkdtemp(join(tmpdir(), "offline-folder-cross-revision-middle-")),
  );
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  const cacheRoot = join(sandbox, "cache");

  const { first, middle, last } = makeThreeRevisions();
  const commits = [first.commit, middle.commit, last.commit];
  const fixtures = new Map([
    [first.commit, first],
    [middle.commit, middle],
    [last.commit, last],
  ]);

  const populateCalls = new Map();
  const reader = makeReader(fixtures, populateCalls);

  // Populate first and last (identical trees, distinct commits) before middle.
  const cachedFirst = await cacheSkillFolder({
    ...identityOf(first),
    cacheRoot,
    readSnapshot: reader,
  });
  assert.deepEqual(countsFor(populateCalls, commits), [1, 0, 0]);
  await assertCachedMatchesFixture(cachedFirst, first, [
    "sub/companion.txt",
    "sub",
  ]);

  const cachedLast = await cacheSkillFolder({
    ...identityOf(last),
    cacheRoot,
    readSnapshot: reader,
  });
  assert.deepEqual(countsFor(populateCalls, commits), [1, 0, 1]);
  assert.notEqual(dirname(cachedFirst.path), dirname(cachedLast.path));
  await assertCachedMatchesFixture(cachedLast, last, [
    "sub/companion.txt",
    "sub",
  ]);

  const cachedMiddle = await cacheSkillFolder({
    ...identityOf(middle),
    cacheRoot,
    readSnapshot: reader,
  });
  assert.deepEqual(countsFor(populateCalls, commits), [1, 1, 1]);
  await assertCachedMatchesFixture(cachedMiddle, middle, ["companion.txt"]);

  // Reopen all three pins offline.
  const offlineCalls = new Map();
  const offlineReader = makeOfflineReader(offlineCalls);
  for (const [fixture, obsolete] of [
    [first, ["sub/companion.txt", "sub"]],
    [middle, ["companion.txt"]],
    [last, ["sub/companion.txt", "sub"]],
  ]) {
    const reopened = await cacheSkillFolder({
      ...identityOf(fixture),
      cacheRoot,
      readSnapshot: offlineReader,
    });
    await assertCachedMatchesFixture(reopened, fixture, obsolete);
  }
  assert.deepEqual(countsFor(offlineCalls, commits), [0, 0, 0]);

  // Remove only the middle cached copy using the fixture harness.
  await removeCachedCopy(cacheRoot, identityOf(middle));

  const postRemoveOfflineCalls = new Map();
  const postRemoveOfflineReader = makeOfflineReader(postRemoveOfflineCalls);
  await assertCachedMatchesFixture(
    await cacheSkillFolder({
      ...identityOf(first),
      cacheRoot,
      readSnapshot: postRemoveOfflineReader,
    }),
    first,
    ["sub/companion.txt", "sub"],
  );
  await assertCachedMatchesFixture(
    await cacheSkillFolder({
      ...identityOf(last),
      cacheRoot,
      readSnapshot: postRemoveOfflineReader,
    }),
    last,
    ["sub/companion.txt", "sub"],
  );
  await assert.rejects(
    cacheSkillFolder({
      ...identityOf(middle),
      cacheRoot,
      readSnapshot: postRemoveOfflineReader,
    }),
    /offline:/,
  );
  assert.deepEqual(countsFor(postRemoveOfflineCalls, commits), [0, 1, 0]);

  // Refill only the middle pin.
  const refillCalls = new Map();
  const refillReader = makeReader(fixtures, refillCalls);
  const refilledMiddle = await cacheSkillFolder({
    ...identityOf(middle),
    cacheRoot,
    readSnapshot: refillReader,
  });
  assert.deepEqual(countsFor(refillCalls, commits), [0, 1, 0]);
  await assertCachedMatchesFixture(refilledMiddle, middle, ["companion.txt"]);

  // Reopen all three offline again after refill.
  const finalOfflineCalls = new Map();
  const finalOfflineReader = makeOfflineReader(finalOfflineCalls);
  for (const [fixture, obsolete] of [
    [first, ["sub/companion.txt", "sub"]],
    [middle, ["companion.txt"]],
    [last, ["sub/companion.txt", "sub"]],
  ]) {
    const reopened = await cacheSkillFolder({
      ...identityOf(fixture),
      cacheRoot,
      readSnapshot: finalOfflineReader,
    });
    await assertCachedMatchesFixture(reopened, fixture, obsolete);
  }
  assert.deepEqual(countsFor(finalOfflineCalls, commits), [0, 0, 0]);
});

test("identical tree commit never substitutes for a removed pin and rejects mismatched commit evidence", async (t) => {
  const sandbox = await realpath(
    await mkdtemp(join(tmpdir(), "offline-folder-cross-revision-last-")),
  );
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  const cacheRoot = join(sandbox, "cache");

  const { first, middle, last } = makeThreeRevisions();
  const commits = [first.commit, middle.commit, last.commit];
  const fixtures = new Map([
    [first.commit, first],
    [middle.commit, middle],
    [last.commit, last],
  ]);

  const populateCalls = new Map();
  const reader = makeReader(fixtures, populateCalls);

  // Populate first, last, then middle.
  await cacheSkillFolder({
    ...identityOf(first),
    cacheRoot,
    readSnapshot: reader,
  });
  await cacheSkillFolder({
    ...identityOf(last),
    cacheRoot,
    readSnapshot: reader,
  });
  await cacheSkillFolder({
    ...identityOf(middle),
    cacheRoot,
    readSnapshot: reader,
  });
  assert.deepEqual(countsFor(populateCalls, commits), [1, 1, 1]);

  // Remove only the last cached copy (which shares the exact tree of first).
  await removeCachedCopy(cacheRoot, identityOf(last));

  // Reopen offline: first and middle succeed; last must fail rather than reuse first's tree.
  const offlineCalls = new Map();
  const offlineReader = makeOfflineReader(offlineCalls);
  await assertCachedMatchesFixture(
    await cacheSkillFolder({
      ...identityOf(first),
      cacheRoot,
      readSnapshot: offlineReader,
    }),
    first,
    ["sub/companion.txt", "sub"],
  );
  await assertCachedMatchesFixture(
    await cacheSkillFolder({
      ...identityOf(middle),
      cacheRoot,
      readSnapshot: offlineReader,
    }),
    middle,
    ["companion.txt"],
  );
  await assert.rejects(
    cacheSkillFolder({
      ...identityOf(last),
      cacheRoot,
      readSnapshot: offlineReader,
    }),
    /offline:/,
  );
  assert.deepEqual(countsFor(offlineCalls, commits), [0, 0, 1]);

  // Supplying the identical-tree snapshot from the first commit must be rejected with no cache write.
  const wrongCommitCalls = new Map();
  await assert.rejects(
    cacheSkillFolder({
      ...identityOf(last),
      cacheRoot,
      readSnapshot: async (identity) => {
        wrongCommitCalls.set(
          identity.commit,
          (wrongCommitCalls.get(identity.commit) ?? 0) + 1,
        );
        return first;
      },
    }),
    /identity/i,
  );
  assert.deepEqual(countsFor(wrongCommitCalls, commits), [0, 0, 1]);
  await assert.rejects(stat(join(cacheRoot, cacheKey(identityOf(last)))), {
    code: "ENOENT",
  });

  // Refill last using its own commit evidence.
  const refillCalls = new Map();
  const refillReader = makeReader(fixtures, refillCalls);
  const refilledLast = await cacheSkillFolder({
    ...identityOf(last),
    cacheRoot,
    readSnapshot: refillReader,
  });
  assert.deepEqual(countsFor(refillCalls, commits), [0, 0, 1]);
  await assertCachedMatchesFixture(refilledLast, last, [
    "sub/companion.txt",
    "sub",
  ]);

  // All three pins now reopen offline with zero reader calls.
  const finalOfflineCalls = new Map();
  const finalOfflineReader = makeOfflineReader(finalOfflineCalls);
  for (const [fixture, obsolete] of [
    [first, ["sub/companion.txt", "sub"]],
    [middle, ["companion.txt"]],
    [last, ["sub/companion.txt", "sub"]],
  ]) {
    await assertCachedMatchesFixture(
      await cacheSkillFolder({
        ...identityOf(fixture),
        cacheRoot,
        readSnapshot: finalOfflineReader,
      }),
      fixture,
      obsolete,
    );
  }
  assert.deepEqual(countsFor(finalOfflineCalls, commits), [0, 0, 0]);
});
