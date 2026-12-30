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
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/shared-blob-skills";
const folder = "skills/shared-blobs";

function compareGitNames(a, b) {
  const keyA = a.isDir ? `${a.name}/` : a.name;
  const keyB = b.isDir ? `${b.name}/` : b.name;
  return keyA < keyB ? -1 : keyA > keyB ? 1 : 0;
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function gitObjectId(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function comparePaths(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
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
  const blobIds = new Map();
  for (const file of files) {
    const segments = file.path.split("/");
    let node = root;
    for (const segment of segments.slice(0, -1)) {
      if (!node.has(segment)) node.set(segment, new Map());
      node = node.get(segment);
    }
    const id = gitObjectId("blob", file.bytes);
    blobIds.set(file.path, id);
    node.set(segments.at(-1), {
      mode: file.executable ? "100755" : "100644",
      id,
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
    blobIds,
  };
}

function makeBaseFiles() {
  const skillBytes = Buffer.from(
    "---\nname: shared-blobs\ndescription: Synthetic shared blob fixture\n---\nInstructions only.\n",
  );
  const sharedBytes = Buffer.from("synthetic shared blob bytes\n");
  const emptyBytes = Buffer.alloc(0);
  return [
    { path: "SKILL.md", bytes: skillBytes, executable: false },
    { path: "data/shared-plain.txt", bytes: sharedBytes, executable: false },
    { path: "bin/shared-exec.sh", bytes: sharedBytes, executable: true },
    {
      path: "nested/deep/shared-exec-copy.sh",
      bytes: sharedBytes,
      executable: true,
    },
    {
      path: "nested/deep/shared-readonly.txt",
      bytes: sharedBytes,
      executable: false,
    },
    { path: "empty-plain.txt", bytes: emptyBytes, executable: false },
    { path: "nested/empty-exec.txt", bytes: emptyBytes, executable: true },
    {
      path: "nested/deep/empty-plain.txt",
      bytes: emptyBytes,
      executable: false,
    },
  ];
}

function expectedDirectories(files) {
  const dirs = new Set();
  for (const file of files) {
    const parts = file.path.split("/");
    for (let i = 1; i < parts.length; i++) {
      dirs.add(parts.slice(0, i).join("/"));
    }
  }
  return [...dirs].sort(comparePaths);
}

async function listPayload(root) {
  const files = [];
  const directories = [];
  const visit = async (dir, prefix) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      assert.equal(entry.isSymbolicLink(), false, `unexpected symlink: ${rel}`);
      if (entry.isDirectory()) {
        directories.push(rel);
        await visit(join(dir, entry.name), rel);
      } else {
        assert.equal(entry.isFile(), true, `unexpected entry type: ${rel}`);
        files.push(rel);
      }
    }
  };
  await visit(root, "");
  return {
    files: files.sort(comparePaths),
    directories: directories.sort(comparePaths),
  };
}

async function assertCachedMatches(cached, expected) {
  assert.deepEqual(cached.identity, {
    repository: expected.repository,
    folder: expected.folder,
    commit: expected.commit,
  });

  const expectedFilePaths = expected.entries
    .map((entry) => entry.path)
    .sort(comparePaths);
  assert.deepEqual(cached.files, expectedFilePaths);

  const stored = await listPayload(cached.path);
  assert.deepEqual(stored.files, expectedFilePaths);
  assert.deepEqual(stored.directories, expectedDirectories(expected.entries));

  const manifestPath = join(dirname(cached.path), "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  assert.equal(manifest.complete, true);
  assert.deepEqual(manifest.identity, cached.identity);
  const expectedManifestFiles = expected.entries
    .map((entry) => ({
      path: entry.path,
      sha256: sha256(entry.bytes),
      executable: entry.executable,
    }))
    .sort((a, b) => comparePaths(a.path, b.path));
  assert.deepEqual(
    [...manifest.files].sort((a, b) => comparePaths(a.path, b.path)),
    expectedManifestFiles,
  );

  for (const entry of expected.entries) {
    const filePath = join(cached.path, ...entry.path.split("/"));
    const bytes = await readFile(filePath);
    assert.deepEqual(bytes, entry.bytes, `bytes mismatch for ${entry.path}`);

    if (process.platform !== "win32") {
      const info = await lstat(filePath);
      assert.equal(info.isFile(), true, `not a regular file: ${entry.path}`);
      assert.equal(
        info.mode & 0o777,
        entry.executable ? 0o755 : 0o644,
        `filesystem mode mismatch for ${entry.path}`,
      );
    }
  }
}

test("shared blobs keep distinct paths, modes, and empty files across generations", async (t) => {
  const temp = await mkdtemp(join(tmpdir(), "shared-blob-file-modes-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const cacheRoot = await realpath(temp);

  const firstFiles = makeBaseFiles();
  const secondFiles = makeBaseFiles().map((file) =>
    file.path === "nested/deep/shared-readonly.txt"
      ? { ...file, executable: true }
      : file,
  );
  const first = buildSnapshot(firstFiles, "initial shared blob fixture");
  const second = buildSnapshot(secondFiles, "flip one shared blob file mode");

  // Confirm multiple paths truly share the same Git blob IDs with mixed modes.
  assert.equal(
    first.blobIds.get("data/shared-plain.txt"),
    first.blobIds.get("bin/shared-exec.sh"),
  );
  assert.equal(
    first.blobIds.get("data/shared-plain.txt"),
    first.blobIds.get("nested/deep/shared-exec-copy.sh"),
  );
  assert.equal(
    first.blobIds.get("data/shared-plain.txt"),
    first.blobIds.get("nested/deep/shared-readonly.txt"),
  );
  assert.equal(
    first.blobIds.get("empty-plain.txt"),
    first.blobIds.get("nested/empty-exec.txt"),
  );
  assert.equal(
    first.blobIds.get("empty-plain.txt"),
    first.blobIds.get("nested/deep/empty-plain.txt"),
  );
  assert.notEqual(first.commit, second.commit);

  let failReaderCalls = 0;
  const failReader = async () => {
    failReaderCalls += 1;
    throw new Error("reader must not be called for cached generation");
  };

  const cachedFirst = await cacheSkillFolder({
    repository,
    folder,
    commit: first.commit,
    cacheRoot,
    readSnapshot: async () => first,
  });
  await assertCachedMatches(cachedFirst, first);

  const reopenedFirst = await cacheSkillFolder({
    repository,
    folder,
    commit: first.commit,
    cacheRoot,
    readSnapshot: failReader,
  });
  assert.equal(failReaderCalls, 0);
  assert.deepEqual(reopenedFirst, cachedFirst);
  await assertCachedMatches(reopenedFirst, first);

  const cachedSecond = await cacheSkillFolder({
    repository,
    folder,
    commit: second.commit,
    cacheRoot,
    readSnapshot: async () => second,
  });
  assert.notEqual(cachedSecond.path, cachedFirst.path);
  await assertCachedMatches(cachedSecond, second);

  const offlineFirst = await cacheSkillFolder({
    repository,
    folder,
    commit: first.commit,
    cacheRoot,
    readSnapshot: failReader,
  });
  const offlineSecond = await cacheSkillFolder({
    repository,
    folder,
    commit: second.commit,
    cacheRoot,
    readSnapshot: failReader,
  });
  assert.equal(failReaderCalls, 0);
  assert.deepEqual(offlineFirst, cachedFirst);
  assert.deepEqual(offlineSecond, cachedSecond);
  await assertCachedMatches(offlineFirst, first);
  await assertCachedMatches(offlineSecond, second);
});

test("rejects incomplete snapshot missing one occurrence of a shared blob", async (t) => {
  const temp = await mkdtemp(join(tmpdir(), "shared-blob-incomplete-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const cacheRoot = await realpath(temp);

  const base = buildSnapshot(makeBaseFiles(), "complete base fixture");

  for (const omittedPath of [
    "nested/deep/shared-exec-copy.sh",
    "nested/empty-exec.txt",
  ]) {
    const isolated = join(cacheRoot, omittedPath.replace(/[^a-z0-9]+/gi, "-"));
    const incomplete = {
      repository: base.repository,
      folder: base.folder,
      commit: base.commit,
      complete: true,
      git: base.git,
      entries: base.entries.filter((entry) => entry.path !== omittedPath),
    };

    await assert.rejects(
      cacheSkillFolder({
        repository,
        folder,
        commit: base.commit,
        cacheRoot: isolated,
        readSnapshot: async () => incomplete,
      }),
      /Snapshot does not match pinned Git folder/,
    );

    await assert.rejects(readdir(isolated), { code: "ENOENT" });
  }
});
