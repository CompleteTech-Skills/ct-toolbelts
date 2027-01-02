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

const repository = "example-org/mode-swap-fixture";
const folder = "skills/identical-blob-mode-swap";

const skillBytes = Buffer.from(
  "---\nname: identical-blob-mode-swap\ndescription: Synthetic inert fixture for Git mode swap recovery\n---\n# Identical blob mode swap\n",
);
const sharedBytes = Buffer.from(
  "Inert synthetic fixture text shared across files with different Git modes.\n",
);

async function makeTempCache(t) {
  const dir = await mkdtemp(join(tmpdir(), "folder-identical-blob-mode-swap-"));
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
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

function buildSnapshot(message, files) {
  const trees = {};
  const writeTree = (items) => {
    const sorted = [...items].sort((a, b) => {
      const keyA = a.mode === "40000" ? `${a.name}/` : a.name;
      const keyB = b.mode === "40000" ? `${b.name}/` : b.name;
      return Buffer.compare(Buffer.from(keyA), Buffer.from(keyB));
    });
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
  const blobIds = {};
  for (const file of files) {
    const segments = file.path.split("/");
    let node = root;
    for (const segment of segments.slice(0, -1)) {
      if (!node.has(segment)) node.set(segment, new Map());
      node = node.get(segment);
    }
    const id = gitObjectId("blob", file.bytes);
    blobIds[file.path] = id;
    node.set(segments.at(-1), {
      mode: file.executable ? "100755" : "100644",
      id,
    });
  }

  const encodeDir = (node) =>
    writeTree(
      [...node.entries()].map(([name, value]) =>
        value instanceof Map
          ? { mode: "40000", name, id: encodeDir(value) }
          : { mode: value.mode, name, id: value.id },
      ),
    );

  let treeId = encodeDir(root);
  for (const segment of folder.split("/").reverse()) {
    treeId = writeTree([{ mode: "40000", name: segment, id: treeId }]);
  }

  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${treeId}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );

  return {
    snapshot: {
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
    },
    blobIds,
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

function createFixtures() {
  const initial = buildSnapshot(
    "Pin 1: identical blobs with opposite modes and a nested copy",
    [
      { path: "SKILL.md", bytes: skillBytes, executable: false },
      { path: "alpha.txt", bytes: sharedBytes, executable: false },
      { path: "beta.txt", bytes: sharedBytes, executable: true },
      { path: "nested/copy.txt", bytes: sharedBytes, executable: false },
    ],
  );

  const swapped = buildSnapshot(
    "Pin 2: swap modes between alpha.txt and beta.txt without changing blobs",
    [
      { path: "SKILL.md", bytes: skillBytes, executable: false },
      { path: "alpha.txt", bytes: sharedBytes, executable: true },
      { path: "beta.txt", bytes: sharedBytes, executable: false },
      { path: "nested/copy.txt", bytes: sharedBytes, executable: false },
    ],
  );

  const deletedOne = buildSnapshot(
    "Pin 3: delete one occurrence while keeping the remaining copies intact",
    [
      { path: "SKILL.md", bytes: skillBytes, executable: false },
      { path: "alpha.txt", bytes: sharedBytes, executable: true },
      { path: "nested/copy.txt", bytes: sharedBytes, executable: false },
    ],
  );

  return { initial, swapped, deletedOne };
}

function toPosixRelative(root, target) {
  return relative(root, target).split(sep).join("/");
}

async function listInventory(root) {
  const files = [];
  const directories = [];
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      assert.equal(entry.isSymbolicLink(), false);
      const fullPath = join(directory, entry.name);
      const relPath = toPosixRelative(root, fullPath);
      if (entry.isDirectory()) {
        directories.push(relPath);
        await walk(fullPath);
      } else if (entry.isFile()) {
        files.push(relPath);
      } else {
        assert.fail(`Unexpected entry type at ${relPath}`);
      }
    }
  }
  await walk(root);
  return {
    files: files.sort(comparePaths),
    directories: directories.sort(comparePaths),
  };
}

async function assertMatchesSnapshot(cached, snapshot, expectedDirectories) {
  assert.deepEqual(cached.identity, {
    repository,
    folder,
    commit: snapshot.commit,
  });

  const expectedFiles = snapshot.entries
    .map((entry) => entry.path)
    .sort(comparePaths);
  assert.deepEqual(cached.files, expectedFiles);

  const inventory = await listInventory(cached.path);
  assert.deepEqual(inventory.files, expectedFiles);
  assert.deepEqual(
    inventory.directories,
    [...expectedDirectories].sort(comparePaths),
  );

  for (const entry of snapshot.entries) {
    const filePath = join(cached.path, ...entry.path.split("/"));
    const info = await lstat(filePath);
    assert.equal(info.isFile(), true);
    assert.deepEqual(await readFile(filePath), entry.bytes);
    if (process.platform !== "win32") {
      assert.equal(
        info.mode & 0o7111,
        entry.executable ? 0o111 : 0,
        `Unexpected mode bits for ${entry.path}`,
      );
    }
  }
}

function createThrowingReader() {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    readSnapshot: async () => {
      calls += 1;
      throw new Error("Offline reader must not be called");
    },
  };
}

function cacheKey(commit) {
  return createHash("sha256")
    .update(JSON.stringify([repository, folder, commit]))
    .digest("hex");
}

test("identical blob mode swap and single-occurrence deletion reopen offline in reverse order", async (t) => {
  const { initial, swapped, deletedOne } = createFixtures();
  const sharedBlobId = gitObjectId("blob", sharedBytes);

  assert.equal(initial.blobIds["alpha.txt"], sharedBlobId);
  assert.equal(initial.blobIds["beta.txt"], sharedBlobId);
  assert.equal(initial.blobIds["nested/copy.txt"], sharedBlobId);
  assert.equal(swapped.blobIds["alpha.txt"], sharedBlobId);
  assert.equal(swapped.blobIds["beta.txt"], sharedBlobId);
  assert.equal(swapped.blobIds["nested/copy.txt"], sharedBlobId);
  assert.equal(deletedOne.blobIds["alpha.txt"], sharedBlobId);
  assert.equal(deletedOne.blobIds["nested/copy.txt"], sharedBlobId);

  assert.notEqual(initial.snapshot.commit, swapped.snapshot.commit);
  assert.notEqual(swapped.snapshot.commit, deletedOne.snapshot.commit);
  assert.notEqual(initial.snapshot.commit, deletedOne.snapshot.commit);

  const cacheRoot = await makeTempCache(t);
  const pins = [initial.snapshot, swapped.snapshot, deletedOne.snapshot];
  const cachedPaths = [];

  await t.test("cache all three pins from synthetic snapshots", async () => {
    for (const snapshot of pins) {
      let reads = 0;
      const cached = await cacheSkillFolder({
        repository,
        folder,
        commit: snapshot.commit,
        cacheRoot,
        readSnapshot: async () => {
          reads += 1;
          return cloneSnapshot(snapshot);
        },
      });
      assert.equal(reads, 1);
      cachedPaths.push(cached.path);
      await assertMatchesSnapshot(cached, snapshot, ["nested"]);
    }
    assert.equal(new Set(cachedPaths).size, 3);
  });

  await t.test(
    "reopen all three pins in reverse order without calling reader",
    async () => {
      const offline = createThrowingReader();
      for (const snapshot of [...pins].reverse()) {
        const reopened = await cacheSkillFolder({
          repository,
          folder,
          commit: snapshot.commit,
          cacheRoot,
          readSnapshot: offline.readSnapshot,
        });
        await assertMatchesSnapshot(reopened, snapshot, ["nested"]);
      }
      assert.equal(offline.calls, 0);
    },
  );

  await t.test(
    "reject swapped executable metadata that disagrees with the pinned Git tree",
    async () => {
      const freshCache = await makeTempCache(t);
      const tampered = cloneSnapshot(swapped.snapshot);
      for (const entry of tampered.entries) {
        if (entry.path === "alpha.txt") entry.executable = false;
        if (entry.path === "beta.txt") entry.executable = true;
      }

      await assert.rejects(
        () =>
          cacheSkillFolder({
            repository,
            folder,
            commit: tampered.commit,
            cacheRoot: freshCache,
            readSnapshot: async () => tampered,
          }),
        /File does not match pinned Git commit/,
      );

      const offline = createThrowingReader();
      await assert.rejects(
        () =>
          cacheSkillFolder({
            repository,
            folder,
            commit: tampered.commit,
            cacheRoot: freshCache,
            readSnapshot: offline.readSnapshot,
          }),
        /Offline reader must not be called/,
      );
      assert.equal(offline.calls, 1);
    },
  );
});

test("interrupted write for the middle mode-swap pin leaves adjacent pins reusable offline", async (t) => {
  const { initial, swapped, deletedOne } = createFixtures();
  const cacheRoot = await makeTempCache(t);

  await t.test("populate first and third pins", async () => {
    for (const snapshot of [initial.snapshot, deletedOne.snapshot]) {
      const cached = await cacheSkillFolder({
        repository,
        folder,
        commit: snapshot.commit,
        cacheRoot,
        readSnapshot: async () => cloneSnapshot(snapshot),
      });
      await assertMatchesSnapshot(cached, snapshot, ["nested"]);
    }
  });

  await t.test(
    "fail mid-write on middle pin without publishing or corrupting others",
    async () => {
      let interrupted = false;
      const writeFile = async (filePath, bytes) => {
        const normalized = filePath.split(sep).join("/");
        if (!interrupted && normalized.endsWith("/beta.txt")) {
          interrupted = true;
          await fsWriteFile(filePath, bytes.subarray(0, 8));
          const err = new Error("Simulated interrupted write");
          err.code = "EIO";
          throw err;
        }
        await fsWriteFile(filePath, bytes);
      };

      await assert.rejects(
        () =>
          cacheSkillFolder({
            repository,
            folder,
            commit: swapped.snapshot.commit,
            cacheRoot,
            readSnapshot: async () => cloneSnapshot(swapped.snapshot),
            writeFile,
          }),
        /Simulated interrupted write/,
      );
      assert.equal(interrupted, true);

      const names = await readdir(cacheRoot);
      assert.equal(
        names.includes(cacheKey(swapped.snapshot.commit)),
        false,
        "Interrupted middle pin must not publish a cache slot",
      );
      assert.equal(
        names.some((name) => name.startsWith(".entry-")),
        true,
        "Published adjacent pins must remain present",
      );
      assert.equal(
        names.filter((name) => name.startsWith(".entry-")).length,
        2,
        "No leftover staging directory should remain after failed write",
      );

      const offline = createThrowingReader();
      await assert.rejects(
        () =>
          cacheSkillFolder({
            repository,
            folder,
            commit: swapped.snapshot.commit,
            cacheRoot,
            readSnapshot: offline.readSnapshot,
          }),
        /Offline reader must not be called/,
      );
      assert.equal(offline.calls, 1);

      const verifyOffline = createThrowingReader();
      const reopenedDeleted = await cacheSkillFolder({
        repository,
        folder,
        commit: deletedOne.snapshot.commit,
        cacheRoot,
        readSnapshot: verifyOffline.readSnapshot,
      });
      await assertMatchesSnapshot(reopenedDeleted, deletedOne.snapshot, [
        "nested",
      ]);

      const reopenedInitial = await cacheSkillFolder({
        repository,
        folder,
        commit: initial.snapshot.commit,
        cacheRoot,
        readSnapshot: verifyOffline.readSnapshot,
      });
      await assertMatchesSnapshot(reopenedInitial, initial.snapshot, [
        "nested",
      ]);
      assert.equal(verifyOffline.calls, 0);
    },
  );

  await t.test(
    "retry middle pin and reopen all three offline in reverse order",
    async () => {
      const cachedMiddle = await cacheSkillFolder({
        repository,
        folder,
        commit: swapped.snapshot.commit,
        cacheRoot,
        readSnapshot: async () => cloneSnapshot(swapped.snapshot),
      });
      await assertMatchesSnapshot(cachedMiddle, swapped.snapshot, ["nested"]);

      const offline = createThrowingReader();
      for (const snapshot of [
        deletedOne.snapshot,
        swapped.snapshot,
        initial.snapshot,
      ]) {
        const reopened = await cacheSkillFolder({
          repository,
          folder,
          commit: snapshot.commit,
          cacheRoot,
          readSnapshot: offline.readSnapshot,
        });
        await assertMatchesSnapshot(reopened, snapshot, ["nested"]);
      }
      assert.equal(offline.calls, 0);
    },
  );
});
