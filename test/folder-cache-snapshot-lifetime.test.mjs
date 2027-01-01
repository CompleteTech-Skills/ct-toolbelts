import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const REPOSITORY = "example-org/sample-skills";
const FOLDER = "skills/sample-skill";

async function createTempRoot(t) {
  const dir = await mkdtemp(join(tmpdir(), "folder-cache-snapshot-lifetime-"));
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function gitObjectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function buildTreeObject(entries) {
  const sorted = [...entries].sort((a, b) => {
    const left = a.mode === "40000" ? `${a.name}/` : a.name;
    const right = b.mode === "40000" ? `${b.name}/` : b.name;
    return left < right ? -1 : left > right ? 1 : 0;
  });
  return Buffer.concat(
    sorted.flatMap((entry) => [
      Buffer.from(`${entry.mode} ${entry.name}\0`),
      Buffer.from(entry.id, "hex"),
    ]),
  );
}

function buildSyntheticRevision({ label, files, parents = [] }) {
  const trees = {};
  const recordTree = (entries) => {
    const body = buildTreeObject(entries);
    const id = gitObjectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  // Build nested directories from a flat map of relative POSIX paths to bytes.
  const directoryMap = new Map();
  directoryMap.set("", []);

  const ensureDir = (dirPath) => {
    if (directoryMap.has(dirPath)) return;
    const parts = dirPath.split("/");
    const name = parts.at(-1);
    const parent = parts.slice(0, -1).join("/");
    ensureDir(parent);
    directoryMap.set(dirPath, []);
    directoryMap.get(parent).push({ kind: "dir", name, path: dirPath });
  };

  const originalFiles = new Map();
  for (const [filePath, sourceBytes] of files) {
    const independent = Buffer.from(sourceBytes);
    originalFiles.set(filePath, independent);
    const parts = filePath.split("/");
    const name = parts.at(-1);
    const parent = parts.slice(0, -1).join("/");
    ensureDir(parent);
    directoryMap.get(parent).push({
      kind: "file",
      name,
      id: gitObjectId("blob", independent),
    });
  }

  const writeTree = (dirPath) => {
    const children = directoryMap.get(dirPath);
    const entries = children.map((child) =>
      child.kind === "dir"
        ? { mode: "40000", name: child.name, id: writeTree(child.path) }
        : { mode: "100644", name: child.name, id: child.id },
    );
    return recordTree(entries);
  };

  const folderTreeId = writeTree("");
  const skillsTreeId = recordTree([
    { mode: "40000", name: "sample-skill", id: folderTreeId },
  ]);
  const rootTreeId = recordTree([
    { mode: "40000", name: "skills", id: skillsTreeId },
  ]);

  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const parentLines = parents.map((parent) => `parent ${parent}\n`).join("");
  const commitBody = Buffer.from(
    `tree ${rootTreeId}\n${parentLines}author ${author}\ncommitter ${author}\n\n${label}\n`,
  );
  const commit = gitObjectId("commit", commitBody);

  return {
    commit,
    identity: Object.freeze({
      repository: REPOSITORY,
      folder: FOLDER,
      commit,
    }),
    git: {
      commit: commitBody.toString("base64"),
      trees: { ...trees },
    },
    files: originalFiles,
    sortedPaths: Object.freeze([...originalFiles.keys()].sort()),
  };
}

function createSharedBackingReader(revisions) {
  const byCommit = new Map(
    revisions.map((revision) => [revision.commit, revision]),
  );
  const sharedEntries = [];
  const sharedEntryPool = [];
  const sharedBuffers = [];
  const sharedTrees = {};
  const sharedGit = {
    commit: "",
    trees: sharedTrees,
  };
  const sharedSnapshot = {
    repository: "",
    folder: "",
    commit: "",
    complete: true,
    git: sharedGit,
    entries: sharedEntries,
  };

  const calls = [];

  function loadIntoSharedStorage(revision) {
    // Wipe previous tree evidence in place.
    for (const key of Object.keys(sharedTrees)) {
      delete sharedTrees[key];
    }
    sharedGit.commit = revision.git.commit;
    for (const [treeId, treeBody] of Object.entries(revision.git.trees)) {
      sharedTrees[treeId] = treeBody;
    }

    // Overwrite every previously lent buffer so any retained alias sees new data.
    for (const buffer of sharedBuffers) {
      buffer.fill(0xee);
    }

    sharedEntries.length = 0;
    const entries = [...revision.files.entries()];
    for (let index = 0; index < entries.length; index += 1) {
      const [filePath, bytes] = entries[index];
      let backing = sharedBuffers[index];
      if (!backing || backing.length < bytes.length) {
        backing = Buffer.alloc(bytes.length);
        sharedBuffers[index] = backing;
      }
      bytes.copy(backing, 0);
      const view = backing.subarray(0, bytes.length);

      let entry = sharedEntryPool[index];
      if (!entry) {
        entry = { path: "", kind: "file", executable: false, bytes: view };
        sharedEntryPool[index] = entry;
      }
      entry.path = filePath;
      entry.kind = "file";
      entry.executable = false;
      entry.bytes = view;
      sharedEntries.push(entry);
    }

    sharedSnapshot.repository = revision.identity.repository;
    sharedSnapshot.folder = revision.identity.folder;
    sharedSnapshot.commit = revision.identity.commit;
    sharedSnapshot.complete = true;
    sharedSnapshot.git = sharedGit;
    sharedSnapshot.entries = sharedEntries;
    return sharedSnapshot;
  }

  return {
    calls,
    sharedSnapshot,
    sharedEntries,
    sharedBuffers,
    sharedTrees,
    sharedGit,
    loadIntoSharedStorage,
    async readSnapshot(identity) {
      calls.push({ ...identity });
      const revision = byCommit.get(identity.commit);
      assert.ok(revision, `unexpected commit requested: ${identity.commit}`);
      return loadIntoSharedStorage(revision);
    },
  };
}

async function listRelativeFiles(rootDir) {
  const found = [];
  async function walk(currentDir) {
    for (const entry of await readdir(currentDir, { withFileTypes: true })) {
      assert.equal(entry.isSymbolicLink(), false, "cached folder has symlink");
      const fullPath = join(currentDir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else {
        assert.equal(entry.isFile(), true, "cached entry must be a file");
        found.push(relative(rootDir, fullPath).split(sep).join("/"));
      }
    }
  }
  await walk(rootDir);
  return found.sort();
}

async function assertMatchesOriginal(result, original) {
  assert.deepEqual(result.identity, original.identity);
  assert.deepEqual(result.files, [...original.sortedPaths]);

  const storedFiles = await listRelativeFiles(result.path);
  assert.deepEqual(storedFiles, [...original.sortedPaths]);

  for (const [relPath, expectedBytes] of original.files) {
    const diskBytes = await readFile(join(result.path, ...relPath.split("/")));
    assert.equal(
      Buffer.compare(diskBytes, expectedBytes),
      0,
      `bytes mismatch for ${relPath} at ${original.commit}`,
    );
  }
}

function makeFailingReader() {
  let invocations = 0;
  return {
    get invocations() {
      return invocations;
    },
    async readSnapshot(identity) {
      invocations += 1;
      throw new Error(
        `reader must not be invoked on offline reopen for ${identity.commit}`,
      );
    },
  };
}

function makeBinaryAsset(seed) {
  const bytes = new Uint8Array(64);
  bytes[0] = 0x89;
  bytes[1] = 0x50;
  bytes[2] = 0x4e;
  bytes[3] = 0x47;
  bytes[4] = 0x00;
  bytes[5] = 0xff;
  for (let i = 6; i < bytes.length; i += 1) {
    bytes[i] = (i * 31 + seed) & 0xff;
  }
  return bytes;
}

function buildRevisionPair() {
  const firstOnlyBytes = Buffer.from(
    "# Initial-only guide\n\nPresent exclusively in revision 1.\n",
  );
  const rev1 = buildSyntheticRevision({
    label: "revision 1",
    files: [
      ["SKILL.md", Buffer.from("# Sample Skill v1\n\nFirst revision body.\n")],
      ["assets/icon.bin", makeBinaryAsset(17)],
      [
        "references/guide.md",
        Buffer.from("# Guide v1\n\nNested reference for revision 1.\n"),
      ],
      ["references/first-only.md", firstOnlyBytes],
    ],
  });

  const rev2 = buildSyntheticRevision({
    label: "revision 2",
    parents: [rev1.commit],
    files: [
      ["SKILL.md", Buffer.from("# Sample Skill v2\n\nSecond revision body.\n")],
      ["assets/icon.bin", makeBinaryAsset(93)],
      [
        "references/guide.md",
        Buffer.from("# Guide v2\n\nUpdated nested reference for revision 2.\n"),
      ],
    ],
  });

  return { rev1, rev2 };
}

test("cacheSkillFolder isolates published pins from recycled reader storage and caller mutations", async (t) => {
  const cacheRoot = await createTempRoot(t);
  const { rev1, rev2 } = buildRevisionPair();
  const reader = createSharedBackingReader([rev1, rev2]);

  // Publish revision 1 from shared backing storage.
  const firstResult = await cacheSkillFolder({
    repository: REPOSITORY,
    folder: FOLDER,
    commit: rev1.commit,
    cacheRoot,
    readSnapshot: reader.readSnapshot,
  });
  await assertMatchesOriginal(firstResult, rev1);

  // Edit the returned identity and file list from revision 1 immediately.
  const firstPath = firstResult.path;
  firstResult.identity.repository = "mutated/repo";
  firstResult.identity.folder = "mutated/folder";
  firstResult.identity.commit = "f".repeat(40);
  firstResult.files.push("extra-injected.txt");
  firstResult.files[0] = "corrupted-name.md";

  // Publish revision 2, recycling the exact same snapshot, entries array,
  // entry objects, backing byte buffers (overwriting rev1-only resource buffer),
  // and Git evidence object in place.
  const secondResult = await cacheSkillFolder({
    repository: REPOSITORY,
    folder: FOLDER,
    commit: rev2.commit,
    cacheRoot,
    readSnapshot: reader.readSnapshot,
  });
  await assertMatchesOriginal(secondResult, rev2);
  assert.notEqual(secondResult.path, firstPath);

  // Edit the returned identity and file list from revision 2 as well.
  const secondPath = secondResult.path;
  secondResult.identity.repository = "other/repo";
  secondResult.identity.folder = "other/folder";
  secondResult.identity.commit = "0".repeat(40);
  secondResult.files.splice(0, secondResult.files.length, "replaced.md");

  assert.equal(reader.calls.length, 2);

  // Reopen both pins with a reader that fails immediately if invoked.
  const failingReader = makeFailingReader();

  const reopenedFirst = await cacheSkillFolder({
    repository: REPOSITORY,
    folder: FOLDER,
    commit: rev1.commit,
    cacheRoot,
    readSnapshot: failingReader.readSnapshot,
  });
  assert.equal(reopenedFirst.path, firstPath);
  await assertMatchesOriginal(reopenedFirst, rev1);
  assert.ok(reopenedFirst.files.includes("references/first-only.md"));

  const reopenedSecond = await cacheSkillFolder({
    repository: REPOSITORY,
    folder: FOLDER,
    commit: rev2.commit,
    cacheRoot,
    readSnapshot: failingReader.readSnapshot,
  });
  assert.equal(reopenedSecond.path, secondPath);
  await assertMatchesOriginal(reopenedSecond, rev2);
  assert.equal(
    reopenedSecond.files.includes("references/first-only.md"),
    false,
  );

  assert.equal(failingReader.invocations, 0);

  // Confirm an uncached commit still invokes the reader and does not disturb cached pins.
  const uncachedCommit = "a".repeat(40);
  await assert.rejects(
    cacheSkillFolder({
      repository: REPOSITORY,
      folder: FOLDER,
      commit: uncachedCommit,
      cacheRoot,
      readSnapshot: failingReader.readSnapshot,
    }),
    /reader must not be invoked/,
  );
  assert.equal(failingReader.invocations, 1);

  const recheckFirst = await cacheSkillFolder({
    repository: REPOSITORY,
    folder: FOLDER,
    commit: rev1.commit,
    cacheRoot,
    readSnapshot: failingReader.readSnapshot,
  });
  await assertMatchesOriginal(recheckFirst, rev1);
  assert.equal(failingReader.invocations, 1);
});

test("cacheSkillFolder survives recycling of reader storage during async write of the first revision", async (t) => {
  const { writeFile } = await import("node:fs/promises");
  const cacheRoot = await createTempRoot(t);
  const { rev1, rev2 } = buildRevisionPair();
  const reader = createSharedBackingReader([rev1, rev2]);

  let recycledDuringWrite = false;
  const firstResult = await cacheSkillFolder({
    repository: REPOSITORY,
    folder: FOLDER,
    commit: rev1.commit,
    cacheRoot,
    readSnapshot: reader.readSnapshot,
    writeFile: async (targetPath, bytes) => {
      if (!recycledDuringWrite) {
        recycledDuringWrite = true;
        // Overwrite the reader's backing buffers, entries array, and evidence
        // with revision 2 while revision 1 is still being written to disk.
        reader.loadIntoSharedStorage(rev2);
      }
      await writeFile(targetPath, bytes, { flag: "wx" });
    },
  });
  assert.equal(recycledDuringWrite, true);
  await assertMatchesOriginal(firstResult, rev1);

  const secondResult = await cacheSkillFolder({
    repository: REPOSITORY,
    folder: FOLDER,
    commit: rev2.commit,
    cacheRoot,
    readSnapshot: reader.readSnapshot,
  });
  await assertMatchesOriginal(secondResult, rev2);

  // Mutate returned objects before offline reopen.
  firstResult.identity.commit = "1".repeat(40);
  firstResult.files.pop();
  secondResult.identity.folder = "tampered";
  secondResult.files.push("tampered.bin");

  const failingReader = makeFailingReader();
  const reopenedFirst = await cacheSkillFolder({
    repository: REPOSITORY,
    folder: FOLDER,
    commit: rev1.commit,
    cacheRoot,
    readSnapshot: failingReader.readSnapshot,
  });
  const reopenedSecond = await cacheSkillFolder({
    repository: REPOSITORY,
    folder: FOLDER,
    commit: rev2.commit,
    cacheRoot,
    readSnapshot: failingReader.readSnapshot,
  });

  await assertMatchesOriginal(reopenedFirst, rev1);
  await assertMatchesOriginal(reopenedSecond, rev2);
  assert.equal(failingReader.invocations, 0);
});
