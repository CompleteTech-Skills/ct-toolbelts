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
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/case-clash-identical-blobs";
const folder = "skills/identical-blob";
const unrelatedFolder = "skills/unrelated-pin";

function comparePaths(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function objectId(algorithm, type, bytes) {
  return createHash(algorithm)
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function encodeTree(algorithm, trees, items) {
  const sorted = [...items].sort((a, b) => {
    const left = Buffer.from(a.mode === "40000" ? `${a.name}/` : a.name);
    const right = Buffer.from(b.mode === "40000" ? `${b.name}/` : b.name);
    return Buffer.compare(left, right);
  });
  const body = Buffer.concat(
    sorted.flatMap((entry) => [
      Buffer.from(`${entry.mode} ${entry.name}\0`),
      Buffer.from(entry.id, "hex"),
    ]),
  );
  const id = objectId(algorithm, "tree", body);
  trees[id] = body.toString("base64");
  return id;
}

function parseTreeEntries(algorithm, trees, id) {
  const raw = Buffer.from(trees[id], "base64");
  const width = algorithm === "sha1" ? 20 : 32;
  const entries = new Map();
  for (let offset = 0; offset < raw.length;) {
    const end = raw.indexOf(0, offset);
    const next = end + 1 + width;
    assert.ok(end >= 0 && next <= raw.length, "valid synthetic tree entry");
    const field = raw.toString("utf8", offset, end);
    const space = field.indexOf(" ");
    const mode = field.slice(0, space);
    const name = field.slice(space + 1);
    entries.set(name, { mode, id: raw.toString("hex", end + 1, next) });
    offset = next;
  }
  return entries;
}

function buildSnapshot({
  algorithm,
  targetFolder = folder,
  message,
  timestamp,
  files,
  sharedSubtrees = [],
  entryOrder = "as-given",
}) {
  const trees = {};
  const root = new Map();

  function ensureDir(dirPath) {
    let current = root;
    for (const segment of dirPath.split("/")) {
      if (!current.has(segment))
        current.set(segment, { kind: "dir", map: new Map() });
      const node = current.get(segment);
      assert.equal(node.kind, "dir");
      current = node.map;
    }
    return current;
  }

  const snapshotEntries = [];
  for (const file of files) {
    const bytes = Buffer.from(file.bytes);
    const parts = file.path.split("/");
    const parent =
      parts.length > 1 ? ensureDir(parts.slice(0, -1).join("/")) : root;
    const executable = Boolean(file.executable);
    parent.set(parts.at(-1), {
      kind: "file",
      mode: executable ? "100755" : "100644",
      id: objectId(algorithm, "blob", bytes),
    });
    snapshotEntries.push({
      path: file.path,
      kind: "file",
      executable,
      bytes,
    });
  }

  // Mount identical subtree object IDs under multiple directory names.
  for (const group of sharedSubtrees) {
    const subtreeMap = new Map();
    for (const file of group.files) {
      const bytes = Buffer.from(file.bytes);
      const executable = Boolean(file.executable);
      subtreeMap.set(file.name, {
        kind: "file",
        mode: executable ? "100755" : "100644",
        id: objectId(algorithm, "blob", bytes),
      });
    }
    const subtreeId = writeNode(subtreeMap);
    for (const dirName of group.names) {
      root.set(dirName, { kind: "subtree-ref", id: subtreeId });
      for (const file of group.files) {
        snapshotEntries.push({
          path: `${dirName}/${file.name}`,
          kind: "file",
          executable: Boolean(file.executable),
          bytes: Buffer.from(file.bytes),
        });
      }
    }
  }

  function writeNode(node) {
    const items = [];
    for (const [name, child] of node.entries()) {
      if (child.kind === "dir") {
        items.push({ name, mode: "40000", id: writeNode(child.map) });
      } else if (child.kind === "subtree-ref") {
        items.push({ name, mode: "40000", id: child.id });
      } else {
        items.push({ name, mode: child.mode, id: child.id });
      }
    }
    return encodeTree(algorithm, trees, items);
  }

  const folderTreeId = writeNode(root);
  let rootTreeId = folderTreeId;
  for (const segment of targetFolder.split("/").reverse()) {
    rootTreeId = encodeTree(algorithm, trees, [
      { name: segment, mode: "40000", id: rootTreeId },
    ]);
  }

  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const commitBytes = Buffer.from(
    `tree ${rootTreeId}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );
  const entries =
    entryOrder === "reverse" ? [...snapshotEntries].reverse() : snapshotEntries;

  return {
    snapshot: {
      repository,
      folder: targetFolder,
      commit: objectId(algorithm, "commit", commitBytes),
      complete: true,
      git: { commit: commitBytes.toString("base64"), trees },
      entries,
    },
    folderTreeId,
    trees,
  };
}

function lookupTreeEntry(algorithm, trees, folderTreeId, relPath) {
  const parts = relPath.split("/");
  let currentId = folderTreeId;
  for (let i = 0; i < parts.length; i++) {
    const entries = parseTreeEntries(algorithm, trees, currentId);
    const entry = entries.get(parts[i]);
    assert.ok(entry, `missing synthetic tree entry: ${relPath}`);
    if (i === parts.length - 1) return entry;
    assert.equal(entry.mode, "40000");
    currentId = entry.id;
  }
  assert.fail(`unreachable lookup: ${relPath}`);
}

async function sandbox(t) {
  const path = await realpath(
    await mkdtemp(join(tmpdir(), "case-clashes-identical-blob-")),
  );
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

async function listCacheRoot(cacheRoot) {
  try {
    return (await readdir(cacheRoot)).sort(comparePaths);
  } catch (error) {
    if (error && typeof error === "object" && error.code === "ENOENT") {
      return [];
    }
    throw error;
  }
}

async function readStoredFiles(root) {
  const files = {};
  const modes = {};
  async function visit(prefix) {
    const dir = prefix ? join(root, ...prefix.split("/")) : root;
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      assert.equal(entry.isSymbolicLink(), false);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const fullPath = join(root, ...rel.split("/"));
      if (entry.isDirectory()) {
        await visit(rel);
      } else {
        assert.equal(entry.isFile(), true);
        files[rel] = await readFile(fullPath);
        if (process.platform !== "win32") {
          modes[rel] = (await lstat(fullPath)).mode & 0o111;
        }
      }
    }
  }
  await visit("");
  return { files, modes };
}

async function assertFolderMatches(cached, expectedFiles, expectedModes) {
  const expectedNames = Object.keys(expectedFiles).sort(comparePaths);
  assert.deepEqual(cached.files, expectedNames);
  const stored = await readStoredFiles(cached.path);
  assert.deepEqual(Object.keys(stored.files).sort(comparePaths), expectedNames);
  assert.deepEqual(stored.files, expectedFiles);
  if (process.platform !== "win32") {
    assert.deepEqual(stored.modes, expectedModes);
  }
}

const skillBytes = Buffer.from(
  "---\nname: identical-blob-case-clash\ndescription: Synthetic skill fixture\n---\n# Fixture\n",
);
const sharedBytes = Buffer.from("identical synthetic payload bytes\n");
const unrelatedBytes = Buffer.from("unrelated valid cached pin bytes\n");

test("identical Git blobs and subtrees under case-colliding names are rejected portably", async (t) => {
  const variants = [
    {
      label: "matching-file-modes-100644",
      files: [
        { path: "SKILL.md", bytes: skillBytes },
        { path: "ref/note.md", bytes: sharedBytes, executable: false },
        { path: "ref/NOTE.md", bytes: sharedBytes, executable: false },
      ],
      sharedSubtrees: [],
      verifyTree(algorithm, trees, folderTreeId) {
        const lower = lookupTreeEntry(
          algorithm,
          trees,
          folderTreeId,
          "ref/note.md",
        );
        const upper = lookupTreeEntry(
          algorithm,
          trees,
          folderTreeId,
          "ref/NOTE.md",
        );
        assert.equal(lower.mode, "100644");
        assert.equal(upper.mode, "100644");
        assert.equal(lower.id, upper.id);
      },
    },
    {
      label: "differing-file-modes-100644-vs-100755",
      files: [
        { path: "SKILL.md", bytes: skillBytes },
        { path: "ref/tool.sh", bytes: sharedBytes, executable: false },
        { path: "ref/TOOL.sh", bytes: sharedBytes, executable: true },
      ],
      sharedSubtrees: [],
      verifyTree(algorithm, trees, folderTreeId) {
        const plain = lookupTreeEntry(
          algorithm,
          trees,
          folderTreeId,
          "ref/tool.sh",
        );
        const exec = lookupTreeEntry(
          algorithm,
          trees,
          folderTreeId,
          "ref/TOOL.sh",
        );
        assert.equal(plain.mode, "100644");
        assert.equal(exec.mode, "100755");
        assert.equal(plain.id, exec.id);
      },
    },
    {
      label: "colliding-directories-identical-populated-subtree",
      files: [{ path: "SKILL.md", bytes: skillBytes }],
      sharedSubtrees: [
        {
          names: ["assets", "Assets"],
          files: [{ name: "shared.md", bytes: sharedBytes, executable: false }],
        },
      ],
      verifyTree(algorithm, trees, folderTreeId) {
        const lower = lookupTreeEntry(algorithm, trees, folderTreeId, "assets");
        const upper = lookupTreeEntry(algorithm, trees, folderTreeId, "Assets");
        assert.equal(lower.mode, "40000");
        assert.equal(upper.mode, "40000");
        assert.equal(lower.id, upper.id);
      },
    },
    {
      label: "colliding-directories-identical-empty-subtree",
      files: [{ path: "SKILL.md", bytes: skillBytes }],
      sharedSubtrees: [{ names: ["empty", "Empty"], files: [] }],
      verifyTree(algorithm, trees, folderTreeId) {
        const lower = lookupTreeEntry(algorithm, trees, folderTreeId, "empty");
        const upper = lookupTreeEntry(algorithm, trees, folderTreeId, "Empty");
        assert.equal(lower.mode, "40000");
        assert.equal(upper.mode, "40000");
        assert.equal(lower.id, upper.id);
      },
    },
  ];

  for (const algorithm of ["sha1", "sha256"]) {
    for (const variant of variants) {
      for (const entryOrder of ["as-given", "reverse"]) {
        const name = `${algorithm}/${variant.label}/${entryOrder}`;
        await t.test(name, async (t) => {
          const base = await sandbox(t);
          const built = buildSnapshot({
            algorithm,
            message: `colliding: ${name}`,
            timestamp: 1700000201,
            files: variant.files,
            sharedSubtrees: variant.sharedSubtrees,
            entryOrder,
          });
          variant.verifyTree(algorithm, built.trees, built.folderTreeId);

          // Cold cache read: must reject without publishing anything.
          const coldRoot = join(base, "cold-cache");
          let coldReads = 0;
          await assert.rejects(
            cacheSkillFolder({
              repository,
              folder,
              commit: built.snapshot.commit,
              cacheRoot: coldRoot,
              readSnapshot: async () => {
                coldReads++;
                return built.snapshot;
              },
            }),
            /Duplicate portable snapshot path/,
          );
          assert.equal(coldReads, 1);
          assert.deepEqual(await listCacheRoot(coldRoot), []);

          let coldOfflineReads = 0;
          await assert.rejects(
            cacheSkillFolder({
              repository,
              folder,
              commit: built.snapshot.commit,
              cacheRoot: coldRoot,
              readSnapshot: async () => {
                coldOfflineReads++;
                throw new Error("offline: snapshot unavailable");
              },
            }),
            /offline: snapshot unavailable/,
          );
          assert.equal(coldOfflineReads, 1);
          assert.deepEqual(await listCacheRoot(coldRoot), []);

          // Warm cache with a valid unrelated pin, then retry the collision.
          const warmRoot = join(base, "warm-cache");
          const unrelated = buildSnapshot({
            algorithm,
            targetFolder: unrelatedFolder,
            message: `unrelated valid pin: ${name}`,
            timestamp: 1700000202,
            files: [
              { path: "SKILL.md", bytes: skillBytes },
              { path: "docs/info.md", bytes: unrelatedBytes },
            ],
          });
          const cachedUnrelated = await cacheSkillFolder({
            repository,
            folder: unrelatedFolder,
            commit: unrelated.snapshot.commit,
            cacheRoot: warmRoot,
            readSnapshot: async () => unrelated.snapshot,
          });
          const entriesBeforeCollision = await listCacheRoot(warmRoot);
          assert.ok(entriesBeforeCollision.length > 0);

          let warmReads = 0;
          await assert.rejects(
            cacheSkillFolder({
              repository,
              folder,
              commit: built.snapshot.commit,
              cacheRoot: warmRoot,
              readSnapshot: async () => {
                warmReads++;
                return built.snapshot;
              },
            }),
            /Duplicate portable snapshot path/,
          );
          assert.equal(warmReads, 1);
          assert.deepEqual(
            await listCacheRoot(warmRoot),
            entriesBeforeCollision,
          );

          let warmOfflineReads = 0;
          await assert.rejects(
            cacheSkillFolder({
              repository,
              folder,
              commit: built.snapshot.commit,
              cacheRoot: warmRoot,
              readSnapshot: async () => {
                warmOfflineReads++;
                throw new Error("offline: snapshot unavailable");
              },
            }),
            /offline: snapshot unavailable/,
          );
          assert.equal(warmOfflineReads, 1);
          assert.deepEqual(
            await listCacheRoot(warmRoot),
            entriesBeforeCollision,
          );

          // Valid unrelated pin must stay readable offline.
          let unrelatedOfflineReads = 0;
          const reopenedUnrelated = await cacheSkillFolder({
            repository,
            folder: unrelatedFolder,
            commit: unrelated.snapshot.commit,
            cacheRoot: warmRoot,
            readSnapshot: async () => {
              unrelatedOfflineReads++;
              throw new Error("offline reader must not run for cached pin");
            },
          });
          assert.equal(unrelatedOfflineReads, 0);
          assert.deepEqual(reopenedUnrelated, cachedUnrelated);
          await assertFolderMatches(
            reopenedUnrelated,
            {
              "SKILL.md": skillBytes,
              "docs/info.md": unrelatedBytes,
            },
            {
              "SKILL.md": 0,
              "docs/info.md": 0,
            },
          );
        });
      }
    }
  }
});

test("valid control with identical blob bytes and subtrees in noncolliding paths stays readable", async (t) => {
  for (const algorithm of ["sha1", "sha256"]) {
    await t.test(algorithm, async (t) => {
      const base = await sandbox(t);
      const cacheRoot = join(base, "cache");

      const control = buildSnapshot({
        algorithm,
        message: `valid control: ${algorithm}`,
        timestamp: 1700000301,
        files: [
          { path: "SKILL.md", bytes: skillBytes },
          { path: "alpha/shared.md", bytes: sharedBytes, executable: false },
          { path: "beta/shared.md", bytes: sharedBytes, executable: false },
          { path: "gamma/shared.sh", bytes: sharedBytes, executable: true },
        ],
        sharedSubtrees: [
          {
            names: ["left", "right"],
            files: [
              { name: "copy.txt", bytes: sharedBytes, executable: false },
            ],
          },
        ],
      });

      const alphaEntry = lookupTreeEntry(
        algorithm,
        control.trees,
        control.folderTreeId,
        "alpha/shared.md",
      );
      const betaEntry = lookupTreeEntry(
        algorithm,
        control.trees,
        control.folderTreeId,
        "beta/shared.md",
      );
      const gammaEntry = lookupTreeEntry(
        algorithm,
        control.trees,
        control.folderTreeId,
        "gamma/shared.sh",
      );
      assert.equal(alphaEntry.id, betaEntry.id);
      assert.equal(alphaEntry.id, gammaEntry.id);
      assert.equal(alphaEntry.mode, "100644");
      assert.equal(betaEntry.mode, "100644");
      assert.equal(gammaEntry.mode, "100755");

      const leftDir = lookupTreeEntry(
        algorithm,
        control.trees,
        control.folderTreeId,
        "left",
      );
      const rightDir = lookupTreeEntry(
        algorithm,
        control.trees,
        control.folderTreeId,
        "right",
      );
      assert.equal(leftDir.mode, "40000");
      assert.equal(rightDir.mode, "40000");
      assert.equal(leftDir.id, rightDir.id);

      const expectedFiles = {
        "SKILL.md": skillBytes,
        "alpha/shared.md": sharedBytes,
        "beta/shared.md": sharedBytes,
        "gamma/shared.sh": sharedBytes,
        "left/copy.txt": sharedBytes,
        "right/copy.txt": sharedBytes,
      };
      const expectedModes = {
        "SKILL.md": 0,
        "alpha/shared.md": 0,
        "beta/shared.md": 0,
        "gamma/shared.sh": 0o111,
        "left/copy.txt": 0,
        "right/copy.txt": 0,
      };

      let controlReads = 0;
      const cached = await cacheSkillFolder({
        repository,
        folder,
        commit: control.snapshot.commit,
        cacheRoot,
        readSnapshot: async () => {
          controlReads++;
          return control.snapshot;
        },
      });
      assert.equal(controlReads, 1);
      await assertFolderMatches(cached, expectedFiles, expectedModes);

      const entriesAfterControl = await listCacheRoot(cacheRoot);

      // A subsequent colliding snapshot in the same cache root must not affect the control.
      const colliding = buildSnapshot({
        algorithm,
        message: `colliding after control: ${algorithm}`,
        timestamp: 1700000302,
        files: [
          { path: "SKILL.md", bytes: skillBytes },
          { path: "ref/same.md", bytes: sharedBytes, executable: false },
          { path: "ref/SAME.md", bytes: sharedBytes, executable: false },
        ],
      });
      await assert.rejects(
        cacheSkillFolder({
          repository,
          folder,
          commit: colliding.snapshot.commit,
          cacheRoot,
          readSnapshot: async () => colliding.snapshot,
        }),
        /Duplicate portable snapshot path/,
      );
      assert.deepEqual(await listCacheRoot(cacheRoot), entriesAfterControl);

      let offlineReads = 0;
      const reopened = await cacheSkillFolder({
        repository,
        folder,
        commit: control.snapshot.commit,
        cacheRoot,
        readSnapshot: async () => {
          offlineReads++;
          throw new Error("offline reader must not run for valid control");
        },
      });
      assert.equal(offlineReads, 0);
      assert.deepEqual(reopened, cached);
      await assertFolderMatches(reopened, expectedFiles, expectedModes);
    });
  }
});
