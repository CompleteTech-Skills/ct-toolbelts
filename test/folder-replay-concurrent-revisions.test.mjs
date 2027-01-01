import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile as fsWriteFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/concurrent-revision-replay";
const folder = "skills/concurrent-replay";

function compareGitNames(a, b) {
  const keyA = a.isDir ? `${a.name}/` : a.name;
  const keyB = b.isDir ? `${b.name}/` : b.name;
  return keyA < keyB ? -1 : keyA > keyB ? 1 : 0;
}

function comparePaths(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function gitObjectId(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function buildSnapshot(files, message) {
  const trees = {};
  const writeTree = (items) => {
    const body = Buffer.concat(
      [...items]
        .sort(compareGitNames)
        .flatMap(({ mode, name, id }) => [
          Buffer.from(`${mode} ${name}\0`),
          Buffer.from(id, "hex"),
        ]),
    );
    const id = gitObjectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const root = new Map();
  for (const file of files) {
    const segments = file.path.split("/");
    let node = root;
    for (const segment of segments.slice(0, -1)) {
      if (!node.has(segment)) node.set(segment, new Map());
      node = node.get(segment);
    }
    node.set(segments.at(-1), {
      mode: file.executable ? "100755" : "100644",
      id: gitObjectId("blob", file.bytes),
    });
  }

  const encodeDir = (node) =>
    writeTree(
      [...node.entries()].map(([name, value]) =>
        value instanceof Map
          ? { mode: "40000", name, id: encodeDir(value), isDir: true }
          : { mode: value.mode, name, id: value.id, isDir: false },
      ),
    );

  let treeId = encodeDir(root);
  for (const segment of folder.split("/").reverse()) {
    treeId = writeTree([
      { mode: "40000", name: segment, id: treeId, isDir: true },
    ]);
  }

  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${treeId}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );
  return {
    repository,
    folder,
    commit: gitObjectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: files.map((file) => ({
      path: file.path,
      kind: "file",
      executable: file.executable,
      bytes: Buffer.from(file.bytes),
    })),
  };
}

function cloneSnapshot(snapshot) {
  return {
    ...snapshot,
    git: { commit: snapshot.git.commit, trees: { ...snapshot.git.trees } },
    entries: snapshot.entries.map((entry) => ({
      ...entry,
      bytes: Buffer.from(entry.bytes),
    })),
  };
}

function toPosixRelative(root, target) {
  return relative(root, target).split(sep).join("/");
}

async function listPayloadFiles(root) {
  const found = [];
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      assert.equal(entry.isSymbolicLink(), false);
      const fullPath = join(directory, entry.name);
      if (entry.isDirectory()) await walk(fullPath);
      else if (entry.isFile()) found.push(toPosixRelative(root, fullPath));
      else assert.fail(`Unexpected entry type at ${fullPath}`);
    }
  }
  await walk(root);
  return found.sort(comparePaths);
}

async function assertMatchesSnapshot(cached, snapshot) {
  assert.deepEqual(cached.identity, {
    repository,
    folder,
    commit: snapshot.commit,
  });
  const expectedFiles = snapshot.entries
    .map((entry) => entry.path)
    .sort(comparePaths);
  assert.deepEqual(cached.files, expectedFiles);
  assert.deepEqual(await listPayloadFiles(cached.path), expectedFiles);
  for (const entry of snapshot.entries) {
    assert.deepEqual(
      await readFile(join(cached.path, ...entry.path.split("/"))),
      entry.bytes,
      `wrong bytes for ${entry.path} at ${snapshot.commit}`,
    );
  }
}

test("concurrent revision writes preserve readable pins and replay offline", async (t) => {
  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "ct-toolbelts-concurrent-revisions-")),
  );
  t.after(async () => {
    await rm(cacheRoot, { recursive: true, force: true });
  });

  const skill = (text) =>
    Buffer.from(`---\nname: concurrent-replay\n---\n${text}\n`);
  const oldFile = Buffer.from("present in oldest revision\n");
  const returnedFile = Buffer.from("returned with changed contents\n");
  const oldestSnapshot = buildSnapshot(
    [
      { path: "SKILL.md", bytes: skill("oldest"), executable: false },
      {
        path: "revision.txt",
        bytes: Buffer.from("oldest\n"),
        executable: false,
      },
      { path: "transient.txt", bytes: oldFile, executable: false },
    ],
    "oldest cached pin",
  );
  const interruptedSnapshot = buildSnapshot(
    [
      {
        path: "SKILL.md",
        bytes: skill("interrupted revision"),
        executable: false,
      },
      {
        path: "revision.txt",
        bytes: Buffer.from("interrupted\n"),
        executable: false,
      },
    ],
    "revision where transient file disappeared",
  );
  const concurrentSnapshot = buildSnapshot(
    [
      {
        path: "SKILL.md",
        bytes: skill("concurrent revision"),
        executable: false,
      },
      {
        path: "revision.txt",
        bytes: Buffer.from("concurrent\n"),
        executable: false,
      },
      { path: "transient.txt", bytes: returnedFile, executable: false },
    ],
    "revision where transient file returned with changed contents",
  );
  assert.notEqual(oldestSnapshot.commit, interruptedSnapshot.commit);
  assert.notEqual(oldestSnapshot.commit, concurrentSnapshot.commit);
  assert.notEqual(interruptedSnapshot.commit, concurrentSnapshot.commit);

  const oldest = await cacheSkillFolder({
    repository,
    folder,
    commit: oldestSnapshot.commit,
    cacheRoot,
    readSnapshot: async () => cloneSnapshot(oldestSnapshot),
  });
  await assertMatchesSnapshot(oldest, oldestSnapshot);

  const pausedWriteReached = Promise.withResolvers();
  const releasePausedWrite = Promise.withResolvers();
  let pausedWrites = 0;
  const interruptedWrite = cacheSkillFolder({
    repository,
    folder,
    commit: interruptedSnapshot.commit,
    cacheRoot,
    readSnapshot: async (identity) => {
      assert.equal(identity.commit, interruptedSnapshot.commit);
      return cloneSnapshot(interruptedSnapshot);
    },
    writeFile: async (path, bytes) => {
      await fsWriteFile(path, bytes);
      if (path.split(sep).join("/").endsWith("/revision.txt")) {
        pausedWrites += 1;
        pausedWriteReached.resolve();
        await releasePausedWrite.promise;
        throw new Error("synthetic interrupted revision write");
      }
    },
  });

  await pausedWriteReached.promise;
  let concurrent;
  try {
    concurrent = await cacheSkillFolder({
      repository,
      folder,
      commit: concurrentSnapshot.commit,
      cacheRoot,
      readSnapshot: async (identity) => {
        assert.equal(identity.commit, concurrentSnapshot.commit);
        return cloneSnapshot(concurrentSnapshot);
      },
    });
    await assertMatchesSnapshot(concurrent, concurrentSnapshot);

    const offlineDuringPause = async () => {
      throw new Error("snapshot provider must not be called for cached pins");
    };
    const reopenedOldest = await cacheSkillFolder({
      repository,
      folder,
      commit: oldestSnapshot.commit,
      cacheRoot,
      readSnapshot: offlineDuringPause,
    });
    const reopenedConcurrent = await cacheSkillFolder({
      repository,
      folder,
      commit: concurrentSnapshot.commit,
      cacheRoot,
      readSnapshot: offlineDuringPause,
    });
    assert.equal(reopenedOldest.path, oldest.path);
    assert.equal(reopenedConcurrent.path, concurrent.path);
    await assertMatchesSnapshot(reopenedOldest, oldestSnapshot);
    await assertMatchesSnapshot(reopenedConcurrent, concurrentSnapshot);

    let interruptedProviderCalls = 0;
    await assert.rejects(
      cacheSkillFolder({
        repository,
        folder,
        commit: interruptedSnapshot.commit,
        cacheRoot,
        readSnapshot: async () => {
          interruptedProviderCalls += 1;
          throw new Error("interrupted pin is not published");
        },
      }),
      /interrupted pin is not published/,
    );
    assert.equal(interruptedProviderCalls, 1);
  } finally {
    releasePausedWrite.resolve();
  }
  await assert.rejects(
    interruptedWrite,
    /synthetic interrupted revision write/,
  );
  assert.equal(pausedWrites, 1);

  const interruptedRetry = await cacheSkillFolder({
    repository,
    folder,
    commit: interruptedSnapshot.commit,
    cacheRoot,
    readSnapshot: async (identity) => {
      assert.equal(identity.commit, interruptedSnapshot.commit);
      return cloneSnapshot(interruptedSnapshot);
    },
  });
  assert.notEqual(interruptedRetry.path, oldest.path);
  assert.notEqual(interruptedRetry.path, concurrent.path);
  await assertMatchesSnapshot(interruptedRetry, interruptedSnapshot);

  const offlineCalls = [];
  const unavailableReader = async (identity) => {
    offlineCalls.push(identity.commit);
    throw new Error("provider unavailable during final replay");
  };
  const replayed = [];
  for (const snapshot of [
    concurrentSnapshot,
    interruptedSnapshot,
    oldestSnapshot,
  ]) {
    replayed.push(
      await cacheSkillFolder({
        repository,
        folder,
        commit: snapshot.commit,
        cacheRoot,
        readSnapshot: unavailableReader,
      }),
    );
  }
  assert.deepEqual(offlineCalls, []);
  assert.deepEqual(
    replayed.map((cached) => cached.path),
    [concurrent.path, interruptedRetry.path, oldest.path],
  );
  for (const [cached, snapshot] of [
    [replayed[0], concurrentSnapshot],
    [replayed[1], interruptedSnapshot],
    [replayed[2], oldestSnapshot],
  ]) {
    await assertMatchesSnapshot(cached, snapshot);
  }

  assert.deepEqual(
    await readFile(join(replayed[2].path, "transient.txt")),
    oldFile,
  );
  await assert.rejects(lstat(join(replayed[1].path, "transient.txt")), {
    code: "ENOENT",
  });
  assert.deepEqual(
    await readFile(join(replayed[0].path, "transient.txt")),
    returnedFile,
  );
});
