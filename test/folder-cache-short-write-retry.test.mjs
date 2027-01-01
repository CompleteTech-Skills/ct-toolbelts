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

const repository = "example-org/short-write-retry";
const folder = "skills/short-write-fixture";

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

function normalizePath(filePath) {
  return filePath.split(sep).join("/");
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

async function assertNoTempEntries(cacheRoot) {
  const names = await readdir(cacheRoot);
  for (const name of names) {
    if (!name.startsWith(".entry-")) continue;
    const info = await lstat(join(cacheRoot, name));
    assert.equal(info.isDirectory(), true);
  }
}

function createDisabledReader() {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    readSnapshot: async () => {
      calls += 1;
      throw new Error("reader disabled");
    },
  };
}

function createFixtures() {
  const adjacentSnapshot = buildSnapshot(
    [
      {
        path: "SKILL.md",
        bytes: Buffer.from(
          "---\nname: short-write-adjacent\n---\nAdjacent pinned revision.\n",
        ),
        executable: false,
      },
      {
        path: "references/guide.bin",
        bytes: Buffer.from([
          0x00, 0x01, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0xff,
        ]),
        executable: false,
      },
    ],
    "Adjacent pinned commit that must remain readable offline",
  );

  const targetSnapshot = buildSnapshot(
    [
      {
        path: "SKILL.md",
        bytes: Buffer.from(
          "---\nname: short-write-target\n---\nInert instructions for short-write verification.\n",
        ),
        executable: false,
      },
      {
        path: "docs/guide.md",
        bytes: Buffer.from(
          "Middle documentation file used to check write continuation.\n",
        ),
        executable: false,
      },
      {
        path: "notes/checklist.md",
        bytes: Buffer.from("Checklist notes kept as inert fixture data.\n"),
        executable: false,
      },
      {
        path: "references/diagram.bin",
        bytes: Buffer.from([
          0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00,
          0x0d, 0x49, 0x48, 0x44, 0x52, 0xde, 0xad, 0xbe, 0xef, 0x00, 0xff,
          0x7f, 0x80, 0xfe, 0x01,
        ]),
        executable: false,
      },
    ],
    "Target commit with text and binary reference files",
  );

  assert.notEqual(adjacentSnapshot.commit, targetSnapshot.commit);
  return { adjacentSnapshot, targetSnapshot };
}

test("short write on first file is rejected, preserves adjacent pin, and recovers offline after retry", async (t) => {
  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "ct-toolbelts-short-first-")),
  );
  t.after(async () => {
    await rm(cacheRoot, { recursive: true, force: true });
  });

  const { adjacentSnapshot, targetSnapshot } = createFixtures();
  const adjacent = await cacheSkillFolder({
    repository,
    folder,
    commit: adjacentSnapshot.commit,
    cacheRoot,
    readSnapshot: async () => cloneSnapshot(adjacentSnapshot),
  });
  await assertMatchesSnapshot(adjacent, adjacentSnapshot);
  const rootBefore = (await readdir(cacheRoot)).sort(comparePaths);

  const visited = [];
  const truncatedPath = "SKILL.md";
  await assert.rejects(
    cacheSkillFolder({
      repository,
      folder,
      commit: targetSnapshot.commit,
      cacheRoot,
      readSnapshot: async () => cloneSnapshot(targetSnapshot),
      writeFile: async (filePath, bytes) => {
        const normalized = normalizePath(filePath);
        const rel = targetSnapshot.entries.find((entry) =>
          normalized.endsWith(`/${entry.path}`),
        )?.path;
        assert.ok(rel, `unexpected write target: ${filePath}`);
        visited.push(rel);
        if (rel === truncatedPath) {
          // Silently return success after writing only the first 12 bytes.
          const partial = bytes.subarray(0, 12);
          assert.ok(partial.length > 0 && partial.length < bytes.length);
          await fsWriteFile(filePath, partial);
          return;
        }
        await fsWriteFile(filePath, bytes);
      },
    }),
    new RegExp(`Cached file bytes do not match manifest: ${truncatedPath}`),
  );

  // Silent truncation lets staging proceed through every file before
  // verification rejects the staged folder and removes it.
  assert.deepEqual(
    visited,
    targetSnapshot.entries.map((entry) => entry.path).sort(comparePaths),
  );
  assert.deepEqual((await readdir(cacheRoot)).sort(comparePaths), rootBefore);
  await assertNoTempEntries(cacheRoot);

  // Neither target can be read offline, while the adjacent pin stays intact.
  const disabled = createDisabledReader();
  await assert.rejects(
    cacheSkillFolder({
      repository,
      folder,
      commit: targetSnapshot.commit,
      cacheRoot,
      readSnapshot: disabled.readSnapshot,
    }),
    /reader disabled/,
  );
  assert.equal(disabled.calls, 1);

  const offlineAdjacent = createDisabledReader();
  const adjacentAgain = await cacheSkillFolder({
    repository,
    folder,
    commit: adjacentSnapshot.commit,
    cacheRoot,
    readSnapshot: offlineAdjacent.readSnapshot,
  });
  assert.equal(offlineAdjacent.calls, 0);
  assert.equal(adjacentAgain.path, adjacent.path);
  await assertMatchesSnapshot(adjacentAgain, adjacentSnapshot);

  // A subsequent complete fill publishes the target and enables offline reuse.
  let fillReads = 0;
  const filled = await cacheSkillFolder({
    repository,
    folder,
    commit: targetSnapshot.commit,
    cacheRoot,
    readSnapshot: async () => {
      fillReads += 1;
      return cloneSnapshot(targetSnapshot);
    },
    writeFile: async (filePath, bytes) => {
      await fsWriteFile(filePath, bytes);
    },
  });
  assert.equal(fillReads, 1);
  await assertMatchesSnapshot(filled, targetSnapshot);

  const offlineTarget = createDisabledReader();
  const reused = await cacheSkillFolder({
    repository,
    folder,
    commit: targetSnapshot.commit,
    cacheRoot,
    readSnapshot: offlineTarget.readSnapshot,
  });
  assert.equal(offlineTarget.calls, 0);
  assert.equal(reused.path, filled.path);
  await assertMatchesSnapshot(reused, targetSnapshot);
});

test("short write on late binary reference is rejected, preserves adjacent pin, and recovers offline after retry", async (t) => {
  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "ct-toolbelts-short-late-bin-")),
  );
  t.after(async () => {
    await rm(cacheRoot, { recursive: true, force: true });
  });

  const { adjacentSnapshot, targetSnapshot } = createFixtures();
  const adjacent = await cacheSkillFolder({
    repository,
    folder,
    commit: adjacentSnapshot.commit,
    cacheRoot,
    readSnapshot: async () => cloneSnapshot(adjacentSnapshot),
  });
  await assertMatchesSnapshot(adjacent, adjacentSnapshot);
  const rootBefore = (await readdir(cacheRoot)).sort(comparePaths);

  const visited = [];
  const truncatedPath = "references/diagram.bin";
  await assert.rejects(
    cacheSkillFolder({
      repository,
      folder,
      commit: targetSnapshot.commit,
      cacheRoot,
      readSnapshot: async () => cloneSnapshot(targetSnapshot),
      writeFile: async (filePath, bytes) => {
        const normalized = normalizePath(filePath);
        const rel = targetSnapshot.entries.find((entry) =>
          normalized.endsWith(`/${entry.path}`),
        )?.path;
        assert.ok(rel, `unexpected write target: ${filePath}`);
        visited.push(rel);
        if (rel === truncatedPath) {
          // Silently return success after writing everything except the final byte.
          const partial = bytes.subarray(0, bytes.length - 1);
          assert.equal(partial.length, bytes.length - 1);
          await fsWriteFile(filePath, partial);
          return;
        }
        await fsWriteFile(filePath, bytes);
      },
    }),
    /Cached file bytes do not match manifest: references\/diagram\.bin/,
  );

  assert.deepEqual(
    visited,
    targetSnapshot.entries.map((entry) => entry.path).sort(comparePaths),
  );
  assert.deepEqual((await readdir(cacheRoot)).sort(comparePaths), rootBefore);
  await assertNoTempEntries(cacheRoot);

  const offlineTargetBeforeRetry = createDisabledReader();
  await assert.rejects(
    cacheSkillFolder({
      repository,
      folder,
      commit: targetSnapshot.commit,
      cacheRoot,
      readSnapshot: offlineTargetBeforeRetry.readSnapshot,
    }),
    /reader disabled/,
  );
  assert.equal(offlineTargetBeforeRetry.calls, 1);

  const offlineAdjacent = createDisabledReader();
  const adjacentAgain = await cacheSkillFolder({
    repository,
    folder,
    commit: adjacentSnapshot.commit,
    cacheRoot,
    readSnapshot: offlineAdjacent.readSnapshot,
  });
  assert.equal(offlineAdjacent.calls, 0);
  assert.equal(adjacentAgain.path, adjacent.path);
  await assertMatchesSnapshot(adjacentAgain, adjacentSnapshot);

  // Subsequent complete fill restores exact bytes including the binary reference.
  let fillReads = 0;
  const filled = await cacheSkillFolder({
    repository,
    folder,
    commit: targetSnapshot.commit,
    cacheRoot,
    readSnapshot: async () => {
      fillReads += 1;
      return cloneSnapshot(targetSnapshot);
    },
  });
  assert.equal(fillReads, 1);
  await assertMatchesSnapshot(filled, targetSnapshot);

  const offlineTarget = createDisabledReader();
  const reused = await cacheSkillFolder({
    repository,
    folder,
    commit: targetSnapshot.commit,
    cacheRoot,
    readSnapshot: offlineTarget.readSnapshot,
  });
  assert.equal(offlineTarget.calls, 0);
  assert.equal(reused.path, filled.path);
  await assertMatchesSnapshot(reused, targetSnapshot);
});

test("distinguishes silent truncation from a writer throwing an exception mid-fill", async (t) => {
  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "ct-toolbelts-writer-throw-")),
  );
  t.after(async () => {
    await rm(cacheRoot, { recursive: true, force: true });
  });

  const { adjacentSnapshot, targetSnapshot } = createFixtures();
  const adjacent = await cacheSkillFolder({
    repository,
    folder,
    commit: adjacentSnapshot.commit,
    cacheRoot,
    readSnapshot: async () => cloneSnapshot(adjacentSnapshot),
  });
  const rootBefore = (await readdir(cacheRoot)).sort(comparePaths);

  const throwVisited = [];
  const thrownError = new Error("simulated disk write error on SKILL.md");
  await t.test(
    "writer throw aborts immediately with the writer error",
    async () => {
      let caught;
      try {
        await cacheSkillFolder({
          repository,
          folder,
          commit: targetSnapshot.commit,
          cacheRoot,
          readSnapshot: async () => cloneSnapshot(targetSnapshot),
          writeFile: async (filePath, bytes) => {
            const normalized = normalizePath(filePath);
            const rel = targetSnapshot.entries.find((entry) =>
              normalized.endsWith(`/${entry.path}`),
            )?.path;
            assert.ok(rel, `unexpected write target: ${filePath}`);
            throwVisited.push(rel);
            if (rel === "SKILL.md") {
              await fsWriteFile(filePath, bytes.subarray(0, 8));
              throw thrownError;
            }
            await fsWriteFile(filePath, bytes);
          },
        });
      } catch (error) {
        caught = error;
      }

      assert.equal(caught, thrownError);
      assert.doesNotMatch(
        String(caught),
        /Cached file bytes do not match manifest/,
      );
      // Unlike silent truncation, a thrown write stops before later files.
      assert.deepEqual(throwVisited, ["SKILL.md"]);
      assert.deepEqual(
        (await readdir(cacheRoot)).sort(comparePaths),
        rootBefore,
      );
    },
  );

  const silentVisited = [];
  await t.test(
    "silent truncation fails integrity verification after staging all files",
    async () => {
      let caught;
      try {
        await cacheSkillFolder({
          repository,
          folder,
          commit: targetSnapshot.commit,
          cacheRoot,
          readSnapshot: async () => cloneSnapshot(targetSnapshot),
          writeFile: async (filePath, bytes) => {
            const normalized = normalizePath(filePath);
            const rel = targetSnapshot.entries.find((entry) =>
              normalized.endsWith(`/${entry.path}`),
            )?.path;
            assert.ok(rel, `unexpected write target: ${filePath}`);
            silentVisited.push(rel);
            if (rel === "SKILL.md") {
              await fsWriteFile(filePath, bytes.subarray(0, 8));
              return;
            }
            await fsWriteFile(filePath, bytes);
          },
        });
      } catch (error) {
        caught = error;
      }

      assert.ok(caught instanceof Error);
      assert.match(
        caught.message,
        /Cached file bytes do not match manifest: SKILL\.md/,
      );
      assert.deepEqual(
        silentVisited,
        targetSnapshot.entries.map((entry) => entry.path).sort(comparePaths),
      );
      assert.deepEqual(
        (await readdir(cacheRoot)).sort(comparePaths),
        rootBefore,
      );
    },
  );

  await t.test(
    "adjacent pin remains offline and complete retry restores target reuse",
    async () => {
      const offlineAdjacent = createDisabledReader();
      const adjacentAgain = await cacheSkillFolder({
        repository,
        folder,
        commit: adjacentSnapshot.commit,
        cacheRoot,
        readSnapshot: offlineAdjacent.readSnapshot,
      });
      assert.equal(offlineAdjacent.calls, 0);
      assert.equal(adjacentAgain.path, adjacent.path);
      await assertMatchesSnapshot(adjacentAgain, adjacentSnapshot);

      const filled = await cacheSkillFolder({
        repository,
        folder,
        commit: targetSnapshot.commit,
        cacheRoot,
        readSnapshot: async () => cloneSnapshot(targetSnapshot),
      });
      await assertMatchesSnapshot(filled, targetSnapshot);

      const offlineTarget = createDisabledReader();
      const reused = await cacheSkillFolder({
        repository,
        folder,
        commit: targetSnapshot.commit,
        cacheRoot,
        readSnapshot: offlineTarget.readSnapshot,
      });
      assert.equal(offlineTarget.calls, 0);
      assert.equal(reused.path, filled.path);
      await assertMatchesSnapshot(reused, targetSnapshot);
    },
  );
});
