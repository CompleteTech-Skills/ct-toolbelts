import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/parallel-skills";
const folder = "skills/parallel-check";

async function sandbox(t) {
  const dir = await mkdtemp(join(tmpdir(), "parallel-revision-pub-"));
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function compareGitNames(a, b) {
  const aKey = a.mode === "40000" ? `${a.name}/` : a.name;
  const bKey = b.mode === "40000" ? `${b.name}/` : b.name;
  return aKey < bKey ? -1 : aKey > bKey ? 1 : 0;
}

function buildSnapshot({ message, files, algorithm = "sha1" }) {
  const trees = {};
  function objectId(type, body) {
    return createHash(algorithm)
      .update(Buffer.from(`${type} ${body.length}\0`))
      .update(body)
      .digest("hex");
  }
  function makeTree(items) {
    const sorted = [...items].sort(compareGitNames);
    const body = Buffer.concat(
      sorted.flatMap(({ mode, name, id }) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  }

  const rootDir = new Map();
  const entries = [];
  for (const file of files) {
    const bytes = Buffer.from(file.content);
    const blobId = objectId("blob", bytes);
    const mode = file.executable ? "100755" : "100644";
    const parts = file.path.split("/");
    let current = rootDir;
    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i];
      if (!current.has(part)) {
        current.set(part, { kind: "dir", children: new Map() });
      }
      current = current.get(part).children;
    }
    current.set(parts.at(-1), { kind: "file", mode, id: blobId });
    entries.push({
      path: file.path,
      kind: "file",
      executable: file.executable,
      bytes,
    });
  }

  function serializeDir(dirMap) {
    const items = [];
    for (const [name, node] of dirMap) {
      if (node.kind === "dir") {
        items.push({
          mode: "40000",
          name,
          id: serializeDir(node.children),
        });
      } else {
        items.push({ mode: node.mode, name, id: node.id });
      }
    }
    return makeTree(items);
  }

  const folderTree = serializeDir(rootDir);
  const skillsTree = makeTree([
    { mode: "40000", name: "parallel-check", id: folderTree },
  ]);
  const rootTree = makeTree([
    { mode: "40000", name: "skills", id: skillsTree },
  ]);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );

  return {
    repository,
    folder,
    commit: objectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries,
  };
}

function expectedState(snapshot) {
  const sorted = [...snapshot.entries].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
  return {
    files: sorted.map((entry) => entry.path),
    contents: Object.fromEntries(
      sorted.map((entry) => [entry.path, Buffer.from(entry.bytes)]),
    ),
    modes: Object.fromEntries(
      sorted.map((entry) => [entry.path, entry.executable ? 0o755 : 0o644]),
    ),
  };
}

async function listPayloadFiles(root, prefix = "") {
  const found = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      found.push(...(await listPayloadFiles(join(root, entry.name), rel)));
    } else {
      assert.equal(entry.isFile(), true, `expected regular file at ${rel}`);
      found.push(rel);
    }
  }
  return found.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

async function assertCachedRevision(result, snapshot) {
  const expected = expectedState(snapshot);
  assert.deepEqual(result.identity, {
    repository,
    folder,
    commit: snapshot.commit,
  });
  assert.deepEqual(result.files, expected.files);
  assert.deepEqual(await listPayloadFiles(result.path), expected.files);

  for (const rel of expected.files) {
    const fullPath = join(result.path, ...rel.split("/"));
    const bytes = await readFile(fullPath);
    assert.deepEqual(bytes, expected.contents[rel], `content mismatch: ${rel}`);
    if (process.platform !== "win32") {
      const info = await lstat(fullPath);
      assert.equal(
        info.mode & 0o777,
        expected.modes[rel],
        `mode mismatch: ${rel}`,
      );
    }
  }
}

async function reopenOffline(cacheRoot, snapshot) {
  let reads = 0;
  const result = await cacheSkillFolder({
    repository,
    folder,
    commit: snapshot.commit,
    cacheRoot,
    readSnapshot: async () => {
      reads++;
      throw new Error(`unexpected offline read for ${snapshot.commit}`);
    },
  });
  assert.equal(reads, 0);
  await assertCachedRevision(result, snapshot);
  return result;
}

const unchangedFile = {
  path: "references/shared.txt",
  executable: false,
  content: "Unchanged shared reference bytes.\n",
};

const snapshotFirst = buildSnapshot({
  message: "revision one inert fixture",
  files: [
    {
      path: "SKILL.md",
      executable: false,
      content: "# Parallel skill revision 1\n",
    },
    unchangedFile,
    {
      path: "scripts/check.sh",
      executable: true,
      content: "#!/bin/sh\n# inert fixture revision 1\n",
    },
    {
      path: "references/only-first.txt",
      executable: false,
      content: "Present only on revision 1.\n",
    },
  ],
});

const snapshotSecond = buildSnapshot({
  message: "revision two inert fixture",
  files: [
    {
      path: "SKILL.md",
      executable: false,
      content: "# Parallel skill revision 2\n",
    },
    unchangedFile,
    {
      path: "scripts/check.sh",
      executable: false,
      content: "#!/bin/sh\n# inert fixture revision 2\n",
    },
    {
      path: "references/only-second.txt",
      executable: false,
      content: "Present only on revision 2.\n",
    },
  ],
});

test("revisions of the same folder finishing in reverse order remain isolated and readable offline", async (t) => {
  assert.notEqual(snapshotFirst.commit, snapshotSecond.commit);

  const cacheRoot = await sandbox(t);
  const firstEntered = Promise.withResolvers();
  const secondEntered = Promise.withResolvers();
  const releaseFirst = Promise.withResolvers();
  const releaseSecond = Promise.withResolvers();
  let firstReads = 0;
  let secondReads = 0;

  const firstPending = cacheSkillFolder({
    repository,
    folder,
    commit: snapshotFirst.commit,
    cacheRoot,
    readSnapshot: async () => {
      firstReads++;
      firstEntered.resolve();
      await releaseFirst.promise;
      return snapshotFirst;
    },
  });

  const secondPending = cacheSkillFolder({
    repository,
    folder,
    commit: snapshotSecond.commit,
    cacheRoot,
    readSnapshot: async () => {
      secondReads++;
      secondEntered.resolve();
      await releaseSecond.promise;
      return snapshotSecond;
    },
  });

  let secondResult;
  let firstSettled = false;
  firstPending.then(
    () => {
      firstSettled = true;
    },
    () => {
      firstSettled = true;
    },
  );

  try {
    await Promise.all([firstEntered.promise, secondEntered.promise]);
    assert.equal(firstReads, 1);
    assert.equal(secondReads, 1);

    releaseSecond.resolve();
    secondResult = await secondPending;
    await assertCachedRevision(secondResult, snapshotSecond);

    const earlyOfflineSecond = await reopenOffline(cacheRoot, snapshotSecond);
    assert.deepEqual(earlyOfflineSecond, secondResult);
    assert.equal(firstSettled, false);

    releaseFirst.resolve();
  } finally {
    releaseSecond.resolve();
    releaseFirst.resolve();
  }

  const firstResult = await firstPending;
  await assertCachedRevision(firstResult, snapshotFirst);
  assert.notEqual(firstResult.path, secondResult.path);
  assert.equal(firstReads, 1);
  assert.equal(secondReads, 1);

  const offlineFirst = await reopenOffline(cacheRoot, snapshotFirst);
  const offlineSecond = await reopenOffline(cacheRoot, snapshotSecond);
  assert.deepEqual(offlineFirst, firstResult);
  assert.deepEqual(offlineSecond, secondResult);
  assert.equal(firstReads, 1);
  assert.equal(secondReads, 1);
});

test("when the pending earlier revision fails, the later revision stays readable offline and only the failed revision is retried", async (t) => {
  const cacheRoot = await sandbox(t);
  const firstEntered = Promise.withResolvers();
  const secondEntered = Promise.withResolvers();
  const releaseFirst = Promise.withResolvers();
  const releaseSecond = Promise.withResolvers();
  const firstError = new Error("revision one snapshot failed");
  let firstReads = 0;
  let secondReads = 0;

  const firstPending = cacheSkillFolder({
    repository,
    folder,
    commit: snapshotFirst.commit,
    cacheRoot,
    readSnapshot: async () => {
      firstReads++;
      firstEntered.resolve();
      await releaseFirst.promise;
      throw firstError;
    },
  });

  const secondPending = cacheSkillFolder({
    repository,
    folder,
    commit: snapshotSecond.commit,
    cacheRoot,
    readSnapshot: async () => {
      secondReads++;
      secondEntered.resolve();
      await releaseSecond.promise;
      return snapshotSecond;
    },
  });

  let secondResult;
  try {
    await Promise.all([firstEntered.promise, secondEntered.promise]);
    releaseSecond.resolve();
    secondResult = await secondPending;
    await assertCachedRevision(secondResult, snapshotSecond);

    const earlyOfflineSecond = await reopenOffline(cacheRoot, snapshotSecond);
    assert.deepEqual(earlyOfflineSecond, secondResult);

    releaseFirst.resolve();
  } finally {
    releaseSecond.resolve();
    releaseFirst.resolve();
  }

  await assert.rejects(firstPending, (error) => error === firstError);
  assert.equal(firstReads, 1);
  assert.equal(secondReads, 1);

  let failedOfflineFirstReads = 0;
  await assert.rejects(
    cacheSkillFolder({
      repository,
      folder,
      commit: snapshotFirst.commit,
      cacheRoot,
      readSnapshot: async () => {
        failedOfflineFirstReads++;
        throw new Error("revision one not cached");
      },
    }),
    /revision one not cached/,
  );
  assert.equal(failedOfflineFirstReads, 1);

  const stillOfflineSecond = await reopenOffline(cacheRoot, snapshotSecond);
  assert.deepEqual(stillOfflineSecond, secondResult);

  let retryFirstReads = 0;
  const retriedFirst = await cacheSkillFolder({
    repository,
    folder,
    commit: snapshotFirst.commit,
    cacheRoot,
    readSnapshot: async () => {
      retryFirstReads++;
      return snapshotFirst;
    },
  });
  assert.equal(retryFirstReads, 1);
  await assertCachedRevision(retriedFirst, snapshotFirst);
  assert.notEqual(retriedFirst.path, secondResult.path);

  assert.deepEqual(await reopenOffline(cacheRoot, snapshotFirst), retriedFirst);
  assert.deepEqual(
    await reopenOffline(cacheRoot, snapshotSecond),
    secondResult,
  );
  assert.equal(firstReads, 1);
  assert.equal(secondReads, 1);
  assert.equal(retryFirstReads, 1);
});

test("when the later revision fails first, the earlier revision finishes cleanly and only the failed revision is retried", async (t) => {
  const cacheRoot = await sandbox(t);
  const firstEntered = Promise.withResolvers();
  const secondEntered = Promise.withResolvers();
  const releaseFirst = Promise.withResolvers();
  const releaseSecond = Promise.withResolvers();
  const secondError = new Error("revision two snapshot failed");
  let firstReads = 0;
  let secondReads = 0;

  const firstPending = cacheSkillFolder({
    repository,
    folder,
    commit: snapshotFirst.commit,
    cacheRoot,
    readSnapshot: async () => {
      firstReads++;
      firstEntered.resolve();
      await releaseFirst.promise;
      return snapshotFirst;
    },
  });

  const secondPending = cacheSkillFolder({
    repository,
    folder,
    commit: snapshotSecond.commit,
    cacheRoot,
    readSnapshot: async () => {
      secondReads++;
      secondEntered.resolve();
      await releaseSecond.promise;
      throw secondError;
    },
  });

  try {
    await Promise.all([firstEntered.promise, secondEntered.promise]);
    releaseSecond.resolve();
    await assert.rejects(secondPending, (error) => error === secondError);
    assert.equal(firstReads, 1);
    assert.equal(secondReads, 1);

    let failedOfflineSecondReads = 0;
    await assert.rejects(
      cacheSkillFolder({
        repository,
        folder,
        commit: snapshotSecond.commit,
        cacheRoot,
        readSnapshot: async () => {
          failedOfflineSecondReads++;
          throw new Error("revision two not cached");
        },
      }),
      /revision two not cached/,
    );
    assert.equal(failedOfflineSecondReads, 1);

    releaseFirst.resolve();
  } finally {
    releaseSecond.resolve();
    releaseFirst.resolve();
  }

  const firstResult = await firstPending;
  await assertCachedRevision(firstResult, snapshotFirst);
  assert.deepEqual(await reopenOffline(cacheRoot, snapshotFirst), firstResult);

  let retrySecondReads = 0;
  const retriedSecond = await cacheSkillFolder({
    repository,
    folder,
    commit: snapshotSecond.commit,
    cacheRoot,
    readSnapshot: async () => {
      retrySecondReads++;
      return snapshotSecond;
    },
  });
  assert.equal(retrySecondReads, 1);
  await assertCachedRevision(retriedSecond, snapshotSecond);
  assert.notEqual(firstResult.path, retriedSecond.path);

  assert.deepEqual(await reopenOffline(cacheRoot, snapshotFirst), firstResult);
  assert.deepEqual(
    await reopenOffline(cacheRoot, snapshotSecond),
    retriedSecond,
  );
  assert.equal(firstReads, 1);
  assert.equal(secondReads, 1);
  assert.equal(retrySecondReads, 1);
});
