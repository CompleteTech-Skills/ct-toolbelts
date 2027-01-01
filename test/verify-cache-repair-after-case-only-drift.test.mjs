import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/skills";
const targetFolder = "skills/target";
const siblingFolder = "skills/sibling";

function comparePaths(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function buildSnapshot({ folder, message, timestamp, files }) {
  const trees = {};
  const root = new Map();

  for (const [relPath, content] of Object.entries(files)) {
    const parts = relPath.split("/");
    let node = root;
    for (const part of parts.slice(0, -1)) {
      if (!node.has(part)) node.set(part, new Map());
      node = node.get(part);
    }
    node.set(parts.at(-1), Buffer.from(content));
  }

  const saveTree = (items) => {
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

  const writeTree = (node) =>
    saveTree(
      [...node.entries()].map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, writeTree(value)]
          : ["100644", name, objectId("blob", value)],
      ),
    );

  let treeId = writeTree(root);
  for (const part of folder.split("/").reverse()) {
    treeId = saveTree([["40000", part, treeId]]);
  }

  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const commitBody = Buffer.from(
    `tree ${treeId}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );

  const entries = Object.entries(files)
    .sort(([a], [b]) => comparePaths(a, b))
    .map(([path, content]) => ({
      path,
      kind: "file",
      executable: false,
      bytes: new Uint8Array(Buffer.from(content)),
    }));

  return {
    repository,
    folder,
    commit: objectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries,
  };
}

async function createCacheRoot(t) {
  const dir = await mkdtemp(join(tmpdir(), "verify-case-drift-"));
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function readTree(root) {
  const dirs = [];
  const files = {};

  async function walk(prefix) {
    const current = prefix ? join(root, ...prefix.split("/")) : root;
    for (const entry of await readdir(current, { withFileTypes: true })) {
      assert.equal(entry.isSymbolicLink(), false);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        dirs.push(rel);
        await walk(rel);
      } else {
        assert.equal(entry.isFile(), true);
        files[rel] = await readFile(join(root, ...rel.split("/")));
      }
    }
  }

  await walk("");
  return { dirs: dirs.sort(comparePaths), files };
}

async function assertSnapshotMatchesDisk(
  cached,
  expectedFiles,
  expectedDirs,
  label,
) {
  const expectedNames = Object.keys(expectedFiles).sort(comparePaths);
  const expectedBytes = Object.fromEntries(
    expectedNames.map((name) => [name, Buffer.from(expectedFiles[name])]),
  );
  assert.deepEqual(cached.files, expectedNames, label);
  const actual = await readTree(cached.path);
  assert.deepEqual(actual.dirs, [...expectedDirs].sort(comparePaths), label);
  assert.deepEqual(
    Object.keys(actual.files).sort(comparePaths),
    expectedNames,
    label,
  );
  assert.deepEqual(actual.files, expectedBytes, label);
}

async function renameCaseOnly(fromPath, toPath) {
  const tempPath = join(dirname(fromPath), ".case-rename-intermediate");
  await rename(fromPath, tempPath);
  await rename(tempPath, toPath);
}

async function assertSiblingOffline(
  cacheRoot,
  siblingSnapshot,
  siblingFiles,
  expectedPath,
  label,
) {
  const reopened = await cacheSkillFolder({
    repository,
    folder: siblingFolder,
    commit: siblingSnapshot.commit,
    cacheRoot,
    readSnapshot: async () => {
      assert.fail(`${label}: sibling pin must remain readable offline`);
    },
  });
  assert.equal(reopened.path, expectedPath, label);
  await assertSnapshotMatchesDisk(reopened, siblingFiles, ["notes"], label);
}

const cases = [
  {
    name: "case-only rename of nested companion file",
    drift: async (payloadPath) => {
      const original = join(payloadPath, "refs", "notes.md");
      const renamed = join(payloadPath, "refs", "Notes.md");
      const before = await readFile(original);
      await renameCaseOnly(original, renamed);
      assert.deepEqual(await readFile(renamed), before);
      return { renamedPath: renamed, expectedDirs: ["refs"] };
    },
    collidingEntry: {
      path: "refs/Notes.md",
      kind: "file",
      executable: false,
      bytes: new Uint8Array(Buffer.from("colliding companion bytes\n")),
    },
  },
  {
    name: "case-only rename of companion parent directory",
    drift: async (payloadPath) => {
      const originalDir = join(payloadPath, "refs");
      const renamedDir = join(payloadPath, "Refs");
      const before = await readFile(join(originalDir, "notes.md"));
      await renameCaseOnly(originalDir, renamedDir);
      assert.deepEqual(await readFile(join(renamedDir, "notes.md")), before);
      return {
        renamedPath: join(renamedDir, "notes.md"),
        expectedDirs: ["Refs"],
      };
    },
    collidingEntry: {
      path: "Refs/notes.md",
      kind: "file",
      executable: false,
      bytes: new Uint8Array(Buffer.from("colliding parent bytes\n")),
    },
  },
];

for (const scenario of cases) {
  test(scenario.name, async (t) => {
    const cacheRoot = await createCacheRoot(t);
    const targetFiles = {
      "SKILL.md": "---\nname: target\n---\n# Target\n",
      "refs/notes.md": "original companion bytes\n",
    };
    const siblingFiles = {
      "SKILL.md": "---\nname: sibling\n---\n# Sibling\n",
      "notes/sibling.md": "sibling pin bytes\n",
    };

    const target = buildSnapshot({
      folder: targetFolder,
      message: "warm target pin",
      timestamp: 1700002001,
      files: targetFiles,
    });
    const sibling = buildSnapshot({
      folder: siblingFolder,
      message: "warm sibling pin",
      timestamp: 1700002002,
      files: siblingFiles,
    });

    // Warm both the target pin and an unrelated sibling pin.
    let targetReads = 0;
    const warmed = await cacheSkillFolder({
      repository,
      folder: targetFolder,
      commit: target.commit,
      cacheRoot,
      readSnapshot: async () => {
        targetReads += 1;
        return target;
      },
    });
    assert.equal(targetReads, 1);
    await assertSnapshotMatchesDisk(warmed, targetFiles, ["refs"], "warm");

    let siblingReads = 0;
    const warmedSibling = await cacheSkillFolder({
      repository,
      folder: siblingFolder,
      commit: sibling.commit,
      cacheRoot,
      readSnapshot: async () => {
        siblingReads += 1;
        return sibling;
      },
    });
    assert.equal(siblingReads, 1);
    await assertSiblingOffline(
      cacheRoot,
      sibling,
      siblingFiles,
      warmedSibling.path,
      "after warm",
    );

    const manifestPath = join(dirname(warmed.path), "manifest.json");
    const manifestBefore = await readFile(manifestPath, "utf8");

    // Rename only case on disk via an intermediate name; bytes stay untouched.
    const drifted = await scenario.drift(warmed.path);
    assert.equal(await readFile(manifestPath, "utf8"), manifestBefore);
    assert.deepEqual(
      await readFile(drifted.renamedPath),
      Buffer.from(targetFiles["refs/notes.md"]),
    );
    const actualDrifted = await readTree(warmed.path);
    assert.deepEqual(actualDrifted.dirs, drifted.expectedDirs);

    // Offline reopen must reject and never report the original spelling intact.
    let offlineAttempts = 0;
    await assert.rejects(
      cacheSkillFolder({
        repository,
        folder: targetFolder,
        commit: target.commit,
        cacheRoot,
        readSnapshot: async () => {
          offlineAttempts += 1;
          throw new Error("offline");
        },
      }),
      /Stored copy is damaged.*Cached folder is incomplete.*offline/,
    );
    assert.equal(offlineAttempts, 1);
    await assertSiblingOffline(
      cacheRoot,
      sibling,
      siblingFiles,
      warmedSibling.path,
      "after drift offline failure",
    );

    const rootBeforeCollision = (await readdir(cacheRoot)).sort(comparePaths);

    // Attempt recovery with a case-colliding replacement snapshot.
    const colliding = {
      ...target,
      entries: [...target.entries, scenario.collidingEntry],
    };
    let collidingAttempts = 0;
    await assert.rejects(
      cacheSkillFolder({
        repository,
        folder: targetFolder,
        commit: target.commit,
        cacheRoot,
        readSnapshot: async () => {
          collidingAttempts += 1;
          return colliding;
        },
      }),
      /Duplicate portable snapshot path/,
    );
    assert.equal(collidingAttempts, 1);
    assert.deepEqual(
      (await readdir(cacheRoot)).sort(comparePaths),
      rootBeforeCollision,
    );

    // Colliding attempt must not publish a usable generation.
    let postCollisionOfflineAttempts = 0;
    await assert.rejects(
      cacheSkillFolder({
        repository,
        folder: targetFolder,
        commit: target.commit,
        cacheRoot,
        readSnapshot: async () => {
          postCollisionOfflineAttempts += 1;
          throw new Error("offline");
        },
      }),
      /Stored copy is damaged.*Cached folder is incomplete.*offline/,
    );
    assert.equal(postCollisionOfflineAttempts, 1);
    await assertSiblingOffline(
      cacheRoot,
      sibling,
      siblingFiles,
      warmedSibling.path,
      "after colliding recovery refusal",
    );

    // Recover with the correct pinned snapshot.
    let repairReads = 0;
    const repaired = await cacheSkillFolder({
      repository,
      folder: targetFolder,
      commit: target.commit,
      cacheRoot,
      readSnapshot: async () => {
        repairReads += 1;
        return target;
      },
    });
    assert.equal(repairReads, 1);
    assert.notEqual(repaired.path, warmed.path);
    await assertSnapshotMatchesDisk(
      repaired,
      targetFiles,
      ["refs"],
      "after repair",
    );

    // Corrected spelling and bytes must survive another offline read.
    const offlineRepaired = await cacheSkillFolder({
      repository,
      folder: targetFolder,
      commit: target.commit,
      cacheRoot,
      readSnapshot: async () => {
        assert.fail("repaired pin must be served offline");
      },
    });
    assert.equal(offlineRepaired.path, repaired.path);
    await assertSnapshotMatchesDisk(
      offlineRepaired,
      targetFiles,
      ["refs"],
      "offline after repair",
    );

    await assertSiblingOffline(
      cacheRoot,
      sibling,
      siblingFiles,
      warmedSibling.path,
      "after repair",
    );
  });
}
