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

const repository = "example-org/resume-between-pins";
const folder = "skills/write-resume";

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

async function assertMatchesSnapshot(cached, snapshot, absentPaths = []) {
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
  for (const missing of absentPaths) {
    const missingPath = join(cached.path, ...missing.split("/"));
    await assert.rejects(lstat(missingPath), { code: "ENOENT" });
  }
}

function createUnavailableReader() {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    readSnapshot: async () => {
      calls += 1;
      throw new Error("reader unavailable");
    },
  };
}

test("interrupted local write between pinned commits keeps first pin readable and completes on retry", async (t) => {
  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "ct-toolbelts-write-resume-")),
  );
  t.after(async () => {
    await rm(cacheRoot, { recursive: true, force: true });
  });

  const sharedSkill = Buffer.from(
    "---\nname: write-resume\ndescription: Synthetic fixture\n---\nInstructions only.\n",
  );
  const sharedNested = Buffer.from("unchanged nested content\n");
  const sharedNotes = Buffer.from("unchanged notes content\n");
  const deletedBytes = Buffer.from("present only in first commit\n");
  const updatedV1 = Buffer.from("revision one payload\n");
  const updatedV2 = Buffer.from("revision two payload\n");
  const addedV2 = Buffer.from("added in revision two\n");

  const firstSnapshot = buildSnapshot(
    [
      { path: "SKILL.md", bytes: sharedSkill, executable: false },
      { path: "data/updated.txt", bytes: updatedV1, executable: false },
      { path: "nested/removed.txt", bytes: deletedBytes, executable: false },
      { path: "nested/shared.txt", bytes: sharedNested, executable: false },
      { path: "notes/common.txt", bytes: sharedNotes, executable: false },
    ],
    "First revision with file slated for deletion",
  );
  const secondSnapshot = buildSnapshot(
    [
      { path: "SKILL.md", bytes: sharedSkill, executable: false },
      { path: "data/updated.txt", bytes: updatedV2, executable: false },
      { path: "nested/added.txt", bytes: addedV2, executable: false },
      { path: "nested/shared.txt", bytes: sharedNested, executable: false },
      { path: "notes/common.txt", bytes: sharedNotes, executable: false },
    ],
    "Second revision sharing unchanged files and deleting nested/removed.txt",
  );
  assert.notEqual(firstSnapshot.commit, secondSnapshot.commit);

  const snapshotReads = new Map();
  const recordRead = (commit) => {
    snapshotReads.set(commit, (snapshotReads.get(commit) ?? 0) + 1);
  };

  let first;
  let entriesAfterFirst;
  await t.test("cache first commit and verify initial inventory", async () => {
    first = await cacheSkillFolder({
      repository,
      folder,
      commit: firstSnapshot.commit,
      cacheRoot,
      readSnapshot: async (identity) => {
        recordRead(identity.commit);
        assert.equal(identity.commit, firstSnapshot.commit);
        return cloneSnapshot(firstSnapshot);
      },
    });
    assert.equal(snapshotReads.get(firstSnapshot.commit), 1);
    assert.equal(snapshotReads.get(secondSnapshot.commit) ?? 0, 0);
    await assertMatchesSnapshot(first, firstSnapshot, ["nested/added.txt"]);
    entriesAfterFirst = (await readdir(cacheRoot)).sort(comparePaths);
  });

  await t.test(
    "stop second revision after a nested file is written while reader is unavailable",
    async () => {
      const nestedWritten = Promise.withResolvers();
      const releaseInterrupt = Promise.withResolvers();
      const writtenTargets = [];

      const failedSecond = cacheSkillFolder({
        repository,
        folder,
        commit: secondSnapshot.commit,
        cacheRoot,
        readSnapshot: async (identity) => {
          recordRead(identity.commit);
          assert.equal(identity.commit, secondSnapshot.commit);
          return cloneSnapshot(secondSnapshot);
        },
        writeFile: async (path, bytes) => {
          await fsWriteFile(path, bytes);
          writtenTargets.push(path);
          const normalized = path.split(sep).join("/");
          if (normalized.endsWith("/nested/added.txt")) {
            assert.deepEqual(await readFile(path), addedV2);
            nestedWritten.resolve();
            await releaseInterrupt.promise;
            throw new Error("interrupted local write after nested file");
          }
        },
      });

      await nestedWritten.promise;
      try {
        // While staging is paused with nested/added.txt already written, the
        // first pin stays readable offline and the second never looks complete.
        const offlineDuringWrite = createUnavailableReader();
        const reopenedFirst = await cacheSkillFolder({
          repository,
          folder,
          commit: firstSnapshot.commit,
          cacheRoot,
          readSnapshot: offlineDuringWrite.readSnapshot,
        });
        assert.equal(reopenedFirst.path, first.path);
        await assertMatchesSnapshot(reopenedFirst, firstSnapshot, [
          "nested/added.txt",
        ]);
        await assert.rejects(
          cacheSkillFolder({
            repository,
            folder,
            commit: secondSnapshot.commit,
            cacheRoot,
            readSnapshot: offlineDuringWrite.readSnapshot,
          }),
          /reader unavailable/,
        );
        assert.equal(offlineDuringWrite.calls, 1);

        releaseInterrupt.resolve();
        await assert.rejects(
          failedSecond,
          /interrupted local write after nested file/,
        );
      } finally {
        releaseInterrupt.resolve();
      }

      assert.ok(
        writtenTargets.some((target) =>
          target.split(sep).join("/").endsWith("/nested/added.txt"),
        ),
      );
      assert.deepEqual(
        (await readdir(cacheRoot)).sort(comparePaths),
        entriesAfterFirst,
      );
      assert.equal(snapshotReads.get(firstSnapshot.commit), 1);
      assert.equal(snapshotReads.get(secondSnapshot.commit), 1);
    },
  );

  await t.test(
    "reopen both identities offline after interruption",
    async () => {
      const offlineAfterInterrupt = createUnavailableReader();
      const reopenedFirst = await cacheSkillFolder({
        repository,
        folder,
        commit: firstSnapshot.commit,
        cacheRoot,
        readSnapshot: offlineAfterInterrupt.readSnapshot,
      });
      assert.equal(reopenedFirst.path, first.path);
      await assertMatchesSnapshot(reopenedFirst, firstSnapshot, [
        "nested/added.txt",
      ]);

      await assert.rejects(
        cacheSkillFolder({
          repository,
          folder,
          commit: secondSnapshot.commit,
          cacheRoot,
          readSnapshot: offlineAfterInterrupt.readSnapshot,
        }),
        /reader unavailable/,
      );
      assert.equal(offlineAfterInterrupt.calls, 1);
      assert.equal(snapshotReads.get(firstSnapshot.commit), 1);
      assert.equal(snapshotReads.get(secondSnapshot.commit), 1);
    },
  );

  await t.test(
    "retry with only missing snapshot supplied and verify both final offline reads",
    async () => {
      const second = await cacheSkillFolder({
        repository,
        folder,
        commit: secondSnapshot.commit,
        cacheRoot,
        readSnapshot: async (identity) => {
          recordRead(identity.commit);
          if (identity.commit !== secondSnapshot.commit) {
            throw new Error(`unexpected snapshot request: ${identity.commit}`);
          }
          return cloneSnapshot(secondSnapshot);
        },
      });
      assert.notEqual(second.path, first.path);
      await assertMatchesSnapshot(second, secondSnapshot, [
        "nested/removed.txt",
      ]);
      assert.equal(snapshotReads.get(firstSnapshot.commit), 1);
      assert.equal(snapshotReads.get(secondSnapshot.commit), 2);

      const finalOffline = createUnavailableReader();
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
      assert.equal(finalFirst.path, first.path);
      assert.equal(finalSecond.path, second.path);
      assert.notEqual(finalFirst.path, finalSecond.path);

      await assertMatchesSnapshot(finalFirst, firstSnapshot, [
        "nested/added.txt",
      ]);
      await assertMatchesSnapshot(finalSecond, secondSnapshot, [
        "nested/removed.txt",
      ]);
      assert.equal(snapshotReads.get(firstSnapshot.commit), 1);
      assert.equal(snapshotReads.get(secondSnapshot.commit), 2);
    },
  );
});
