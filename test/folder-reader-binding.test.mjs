import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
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

const repository = "example-org/reader-binding-skills";
const folder = "skills/bound-reader";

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
    const sorted = [...items].sort(compareGitNames);
    const body = Buffer.concat(
      sorted.flatMap(({ mode, name, id }) => [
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
    repository: snapshot.repository,
    folder: snapshot.folder,
    commit: snapshot.commit,
    complete: snapshot.complete,
    git: {
      commit: snapshot.git.commit,
      trees: { ...snapshot.git.trees },
    },
    entries: snapshot.entries.map((entry) => ({
      ...entry,
      bytes: Buffer.from(entry.bytes),
    })),
  };
}

function toPosixRelative(root, target) {
  return relative(root, target).split(sep).join("/");
}

function cacheKey(commit) {
  return createHash("sha256")
    .update(JSON.stringify([repository, folder, commit.toLowerCase()]))
    .digest("hex");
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
    const filePath = join(cached.path, ...entry.path.split("/"));
    assert.deepEqual(await readFile(filePath), entry.bytes);
  }
}

function createThrowingReader(label) {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    readSnapshot: async () => {
      calls += 1;
      throw new Error(`${label} reader must not be called`);
    },
  };
}

function createFixturePair() {
  const firstSnapshot = buildSnapshot(
    [
      {
        path: "SKILL.md",
        bytes: Buffer.from(
          "---\nname: bound-reader\ndescription: First commit fixture\n---\nRevision 1.\n",
        ),
        executable: false,
      },
      {
        path: "data/config.txt",
        bytes: Buffer.from("config-v1\n"),
        executable: false,
      },
      {
        path: "scripts/inert.mjs",
        bytes: Buffer.from('throw new Error("must never execute v1");\n'),
        executable: true,
      },
    ],
    "First synthetic commit",
  );
  const secondSnapshot = buildSnapshot(
    [
      {
        path: "SKILL.md",
        bytes: Buffer.from(
          "---\nname: bound-reader\ndescription: Second commit fixture\n---\nRevision 2.\n",
        ),
        executable: false,
      },
      {
        path: "data/config.txt",
        bytes: Buffer.from("config-v2\n"),
        executable: false,
      },
      {
        path: "notes/extra.txt",
        bytes: Buffer.from("extra-v2\n"),
        executable: false,
      },
      {
        path: "scripts/inert.mjs",
        bytes: Buffer.from('throw new Error("must never execute v2");\n'),
        executable: true,
      },
    ],
    "Second synthetic commit",
  );
  assert.notEqual(firstSnapshot.commit, secondSnapshot.commit);
  return { firstSnapshot, secondSnapshot };
}

test("reused options object keeps each call bound to its entry reader and writer", async (t) => {
  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "ct-toolbelts-reader-binding-")),
  );
  t.after(async () => {
    await rm(cacheRoot, { recursive: true, force: true });
  });

  const { firstSnapshot, secondSnapshot } = createFixturePair();
  const events = [];

  const switchedReader = createThrowingReader("post-invocation");
  const switchedWriterCalls = [];
  const switchedWriter = async (path) => {
    switchedWriterCalls.push(path);
    throw new Error("switched writer must not be called");
  };

  const readerOne = async (identity) => {
    events.push(`readerOne:${identity.commit}`);
    assert.equal(identity.commit, firstSnapshot.commit);
    return cloneSnapshot(firstSnapshot);
  };
  const writerOne = async (path, bytes) => {
    const file = path.split(sep).at(-1);
    events.push(`writerOne:${file}`);
    await fsWriteFile(path, bytes);
    // Switch writer on the shared options object during the multi-file write.
    options.writeFile = switchedWriter;
    options.readSnapshot = switchedReader.readSnapshot;
  };

  const readerTwo = async (identity) => {
    events.push(`readerTwo:${identity.commit}`);
    assert.equal(identity.commit, secondSnapshot.commit);
    return cloneSnapshot(secondSnapshot);
  };
  const writerTwo = async (path, bytes) => {
    const file = path.split(sep).at(-1);
    events.push(`writerTwo:${file}`);
    await fsWriteFile(path, bytes);
    options.writeFile = switchedWriter;
    options.readSnapshot = switchedReader.readSnapshot;
  };

  const options = {
    repository,
    folder,
    commit: firstSnapshot.commit,
    cacheRoot,
    readSnapshot: readerOne,
    writeFile: writerOne,
  };

  const firstPromise = cacheSkillFolder(options);
  // Immediately mutate the reused options object while the first call awaits lookup.
  options.commit = secondSnapshot.commit;
  options.readSnapshot = readerTwo;
  options.writeFile = writerTwo;

  const secondPromise = cacheSkillFolder(options);
  // Immediately mutate again after launching the second call.
  options.readSnapshot = switchedReader.readSnapshot;
  options.writeFile = switchedWriter;

  const [firstCached, secondCached] = await Promise.all([
    firstPromise,
    secondPromise,
  ]);

  assert.equal(switchedReader.calls, 0);
  assert.deepEqual(switchedWriterCalls, []);

  assert.equal(
    events.filter((e) => e === `readerOne:${firstSnapshot.commit}`).length,
    1,
  );
  assert.equal(
    events.filter((e) => e === `readerTwo:${secondSnapshot.commit}`).length,
    1,
  );
  assert.equal(
    events.filter((e) => e.startsWith("writerOne:")).length,
    firstSnapshot.entries.length,
  );
  assert.equal(
    events.filter((e) => e.startsWith("writerTwo:")).length,
    secondSnapshot.entries.length,
  );

  await assertMatchesSnapshot(firstCached, firstSnapshot);
  await assertMatchesSnapshot(secondCached, secondSnapshot);
  assert.notEqual(firstCached.path, secondCached.path);

  const offlineReader = createThrowingReader("offline-reopen");
  const reopenedFirst = await cacheSkillFolder({
    repository,
    folder,
    commit: firstSnapshot.commit,
    cacheRoot,
    readSnapshot: offlineReader.readSnapshot,
  });
  const reopenedSecond = await cacheSkillFolder({
    repository,
    folder,
    commit: secondSnapshot.commit,
    cacheRoot,
    readSnapshot: offlineReader.readSnapshot,
  });

  assert.equal(offlineReader.calls, 0);
  assert.equal(reopenedFirst.path, firstCached.path);
  assert.equal(reopenedSecond.path, secondCached.path);
  await assertMatchesSnapshot(reopenedFirst, firstSnapshot);
  await assertMatchesSnapshot(reopenedSecond, secondSnapshot);
});

test("omitted writeFile at entry is not replaced by a later options.writeFile mutation", async (t) => {
  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "ct-toolbelts-default-writer-")),
  );
  t.after(async () => {
    await rm(cacheRoot, { recursive: true, force: true });
  });

  const { firstSnapshot } = createFixturePair();
  let readerCalls = 0;
  let injectedWriterCalls = 0;

  const options = {
    repository,
    folder,
    commit: firstSnapshot.commit,
    cacheRoot,
    readSnapshot: async (identity) => {
      readerCalls += 1;
      assert.equal(identity.commit, firstSnapshot.commit);
      return cloneSnapshot(firstSnapshot);
    },
  };

  const pending = cacheSkillFolder(options);
  options.readSnapshot = createThrowingReader("late-reader").readSnapshot;
  options.writeFile = async () => {
    injectedWriterCalls += 1;
    throw new Error("late writer must not be called");
  };

  const cached = await pending;
  assert.equal(readerCalls, 1);
  assert.equal(injectedWriterCalls, 0);
  await assertMatchesSnapshot(cached, firstSnapshot);
});

test("interrupted write stays bound to original callbacks and succeeds on retry", async (t) => {
  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "ct-toolbelts-binding-retry-")),
  );
  t.after(async () => {
    await rm(cacheRoot, { recursive: true, force: true });
  });

  const { firstSnapshot, secondSnapshot } = createFixturePair();

  const firstCached = await cacheSkillFolder({
    repository,
    folder,
    commit: firstSnapshot.commit,
    cacheRoot,
    readSnapshot: async () => cloneSnapshot(firstSnapshot),
  });
  const entriesAfterFirst = (await readdir(cacheRoot)).sort(comparePaths);

  const switchedReader = createThrowingReader("switched-during-interrupt");
  let switchedWriterCalls = 0;
  const switchedWriter = async () => {
    switchedWriterCalls += 1;
    throw new Error("switched writer must not be called");
  };

  let interruptReaderCalls = 0;
  const interruptedWrites = [];
  const options = {
    repository,
    folder,
    commit: secondSnapshot.commit,
    cacheRoot,
    readSnapshot: async (identity) => {
      interruptReaderCalls += 1;
      assert.equal(identity.commit, secondSnapshot.commit);
      return cloneSnapshot(secondSnapshot);
    },
    writeFile: async (path, bytes) => {
      const file = path.split(sep).at(-1);
      interruptedWrites.push(file);
      options.readSnapshot = switchedReader.readSnapshot;
      options.writeFile = switchedWriter;
      if (interruptedWrites.length === 2) {
        throw new Error("simulated write interruption");
      }
      await fsWriteFile(path, bytes);
    },
  };

  const failedCall = cacheSkillFolder(options);
  options.readSnapshot = switchedReader.readSnapshot;
  options.writeFile = switchedWriter;

  await assert.rejects(failedCall, /simulated write interruption/);
  assert.equal(interruptReaderCalls, 1);
  assert.equal(interruptedWrites.length, 2);
  assert.equal(switchedReader.calls, 0);
  assert.equal(switchedWriterCalls, 0);

  // Staging directory is cleaned up and second commit is not published.
  assert.deepEqual(
    (await readdir(cacheRoot)).sort(comparePaths),
    entriesAfterFirst,
  );
  assert.equal(
    (await readdir(cacheRoot)).some((name) =>
      name.startsWith(cacheKey(secondSnapshot.commit)),
    ),
    false,
  );

  // First commit remains readable offline; second still demands a read.
  const offlineCheck = createThrowingReader("after-interrupt");
  const reopenedFirst = await cacheSkillFolder({
    repository,
    folder,
    commit: firstSnapshot.commit,
    cacheRoot,
    readSnapshot: offlineCheck.readSnapshot,
  });
  assert.equal(reopenedFirst.path, firstCached.path);
  await assertMatchesSnapshot(reopenedFirst, firstSnapshot);
  assert.equal(offlineCheck.calls, 0);

  await assert.rejects(
    cacheSkillFolder({
      repository,
      folder,
      commit: secondSnapshot.commit,
      cacheRoot,
      readSnapshot: offlineCheck.readSnapshot,
    }),
    /after-interrupt reader must not be called/,
  );
  assert.equal(offlineCheck.calls, 1);

  // Retry using the reused options object, again mutating it after invocation and mid-write.
  let retryReaderCalls = 0;
  const retryWrites = [];
  options.commit = secondSnapshot.commit;
  options.readSnapshot = async (identity) => {
    retryReaderCalls += 1;
    assert.equal(identity.commit, secondSnapshot.commit);
    return cloneSnapshot(secondSnapshot);
  };
  options.writeFile = async (path, bytes) => {
    const file = path.split(sep).at(-1);
    retryWrites.push(file);
    await fsWriteFile(path, bytes);
    options.readSnapshot = switchedReader.readSnapshot;
    options.writeFile = switchedWriter;
  };

  const retryCall = cacheSkillFolder(options);
  options.readSnapshot = switchedReader.readSnapshot;
  options.writeFile = switchedWriter;

  const secondCached = await retryCall;
  assert.equal(retryReaderCalls, 1);
  assert.equal(retryWrites.length, secondSnapshot.entries.length);
  assert.equal(switchedReader.calls, 0);
  assert.equal(switchedWriterCalls, 0);
  await assertMatchesSnapshot(secondCached, secondSnapshot);

  // Repeat both reads with a throwing reader.
  const finalOffline = createThrowingReader("final-offline");
  const finalFirst = await cacheSkillFolder({
    repository,
    folder,
    commit: firstSnapshot.commit,
    cacheRoot,
    readSnapshot: finalOffline.readSnapshot,
  });
  const finalSecond = await cacheSkillFolder({
    repository,
    folder,
    commit: secondSnapshot.commit,
    cacheRoot,
    readSnapshot: finalOffline.readSnapshot,
  });
  assert.equal(finalOffline.calls, 0);
  assert.equal(finalFirst.path, firstCached.path);
  assert.equal(finalSecond.path, secondCached.path);
  await assertMatchesSnapshot(finalFirst, firstSnapshot);
  await assertMatchesSnapshot(finalSecond, secondSnapshot);
});
