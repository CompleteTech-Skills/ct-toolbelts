import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/repeated-subtrees";
const folder = "skills/case-conflict-repeated-subtrees";

async function sandbox(t) {
  const dir = await mkdtemp(join(tmpdir(), "case-conflict-repeated-subtrees-"));
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function comparePaths(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function createObjectStore(algorithm) {
  const trees = {};
  const objectId = (type, body) =>
    createHash(algorithm)
      .update(Buffer.from(`${type} ${body.length}\0`))
      .update(body)
      .digest("hex");

  const treeSortKey = (mode, name) => (mode === "40000" ? `${name}/` : name);
  const makeTree = (items) => {
    const sorted = [...items].sort(([modeA, nameA], [modeB, nameB]) =>
      Buffer.compare(
        Buffer.from(treeSortKey(modeA, nameA)),
        Buffer.from(treeSortKey(modeB, nameB)),
      ),
    );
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

  const makeBlob = (bytes) => objectId("blob", bytes);

  const makeCommit = (rootTree, { parent, timestamp, message }) => {
    const parentLine = parent ? `parent ${parent}\n` : "";
    const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
    const body = Buffer.from(
      `tree ${rootTree}\n${parentLine}author ${author}\ncommitter ${author}\n\n${message}\n`,
    );
    return {
      id: objectId("commit", body),
      encoded: body.toString("base64"),
    };
  };

  return { trees, makeTree, makeBlob, makeCommit };
}

function parseTreeEntries(encoded, algorithm) {
  const raw = Buffer.from(encoded, "base64");
  const width = algorithm === "sha256" ? 32 : 20;
  const entries = [];
  for (let offset = 0; offset < raw.length;) {
    const end = raw.indexOf(0, offset);
    const next = end + 1 + width;
    assert.ok(end > offset && next <= raw.length, "valid synthetic tree entry");
    const field = raw.toString("utf8", offset, end);
    const space = field.indexOf(" ");
    assert.ok(space > 0, "valid mode/name separator");
    entries.push({
      mode: field.slice(0, space),
      name: field.slice(space + 1),
      id: raw.toString("hex", end + 1, next),
    });
    offset = next;
  }
  return entries;
}

function buildSharedSubtree(store, subtreeFiles) {
  const nested = new Map();
  const ensureDir = (dirPath) => {
    let current = nested;
    for (const segment of dirPath.split("/")) {
      if (!current.has(segment)) current.set(segment, new Map());
      current = current.get(segment);
    }
    return current;
  };

  for (const { path, bytes } of subtreeFiles) {
    const segments = path.split("/");
    const parentNode =
      segments.length > 1 ? ensureDir(segments.slice(0, -1).join("/")) : nested;
    parentNode.set(segments.at(-1), {
      mode: "100644",
      id: store.makeBlob(bytes),
    });
  }

  const writeTree = (node) =>
    store.makeTree(
      [...node.entries()].map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, writeTree(value)]
          : [value.mode, name, value.id],
      ),
    );

  return writeTree(nested);
}

function buildSnapshotFromTree({
  algorithm,
  store,
  skillBytes,
  skillTreeEntries,
  entries,
  parent,
  timestamp,
  message,
  entryOrder = "as-given",
}) {
  const skillTreeId = store.makeTree([
    ["100644", "SKILL.md", store.makeBlob(skillBytes)],
    ...skillTreeEntries,
  ]);
  let rootTreeId = skillTreeId;
  for (const segment of folder.split("/").reverse()) {
    rootTreeId = store.makeTree([["40000", segment, rootTreeId]]);
  }
  const commit = store.makeCommit(rootTreeId, { parent, timestamp, message });
  const rawEntries = [
    { path: "SKILL.md", kind: "file", executable: false, bytes: skillBytes },
    ...entries.map(({ path, bytes }) => ({
      path,
      kind: "file",
      executable: false,
      bytes,
    })),
  ];
  const orderedEntries =
    entryOrder === "reverse" ? [...rawEntries].reverse() : rawEntries;

  return {
    skillTreeId,
    snapshot: {
      repository,
      folder,
      commit: commit.id,
      complete: true,
      git: { commit: commit.encoded, trees: { ...store.trees } },
      entries: orderedEntries,
    },
  };
}

function expandSubtreeEntries(prefix, subtreeFiles) {
  return subtreeFiles.map(({ path, bytes }) => ({
    path: `${prefix}/${path}`,
    bytes,
  }));
}

function expandSubtreeDirs(prefix, subtreeDirs) {
  return [prefix, ...subtreeDirs.map((dir) => `${prefix}/${dir}`)];
}

async function readInventoryAndBytes(root) {
  const dirs = [];
  const files = {};

  async function walk(prefix) {
    const dirPath = prefix ? join(root, ...prefix.split("/")) : root;
    for (const entry of await readdir(dirPath, { withFileTypes: true })) {
      assert.equal(
        entry.isSymbolicLink(),
        false,
        `unexpected symlink: ${prefix ? `${prefix}/` : ""}${entry.name}`,
      );
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        dirs.push(rel);
        await walk(rel);
      } else {
        assert.equal(entry.isFile(), true, `unexpected entry type: ${rel}`);
        files[rel] = await readFile(join(root, ...rel.split("/")));
      }
    }
  }

  await walk("");
  dirs.sort(comparePaths);
  return { dirs, files };
}

function expectedBytesMap(snapshot) {
  const sorted = [...snapshot.entries].sort((a, b) =>
    comparePaths(a.path, b.path),
  );
  return Object.fromEntries(sorted.map(({ path, bytes }) => [path, bytes]));
}

async function assertSnapshotOnDisk(cached, expectedDirs, snapshot, label) {
  const expectedFiles = expectedBytesMap(snapshot);
  assert.deepEqual(cached.files, Object.keys(expectedFiles), label);
  const actual = await readInventoryAndBytes(cached.path);
  assert.deepEqual(actual.dirs, [...expectedDirs].sort(comparePaths), label);
  assert.deepEqual(
    Object.keys(actual.files).sort(comparePaths),
    Object.keys(expectedFiles),
    label,
  );
  assert.deepEqual(actual.files, expectedFiles, label);
}

async function readCacheRootEntries(cacheRoot) {
  return (await readdir(cacheRoot)).sort(comparePaths);
}

test("case conflict between repeated Git subtrees is rejected without partial cache state", async (t) => {
  const skillBytes = Buffer.from(
    "---\nname: case-conflict-repeated-subtrees\ndescription: Synthetic skill with repeated subtrees\n---\n# Repeated Subtrees\n",
  );
  const subtreeFiles = [
    { path: "note.txt", bytes: Buffer.from("shared subtree note\n") },
    {
      path: "nested/guide.md",
      bytes: Buffer.from("# Shared Guide\nIdentical bytes in both parents.\n"),
    },
  ];
  const subtreeDirs = ["nested"];

  for (const algorithm of ["sha1", "sha256"]) {
    for (const entryOrder of ["as-given", "reverse"]) {
      const name = `${algorithm}/${entryOrder}`;
      await t.test(name, async (t) => {
        const base = await sandbox(t);
        const cacheRoot = join(base, "cache");
        const store = createObjectStore(algorithm);
        const sharedTreeId = buildSharedSubtree(store, subtreeFiles);

        // 1. Distinctly named sibling directories sharing the exact same Git subtree.
        const initial = buildSnapshotFromTree({
          algorithm,
          store,
          skillBytes,
          skillTreeEntries: [
            ["40000", "alpha", sharedTreeId],
            ["40000", "beta", sharedTreeId],
          ],
          entries: [
            ...expandSubtreeEntries("alpha", subtreeFiles),
            ...expandSubtreeEntries("beta", subtreeFiles),
          ],
          timestamp: 1700000201,
          message: "v1: distinct siblings sharing one subtree",
          entryOrder,
        });

        const initialTreeEntries = parseTreeEntries(
          initial.snapshot.git.trees[initial.skillTreeId],
          algorithm,
        ).filter((entry) => entry.mode === "40000");
        assert.deepEqual(
          initialTreeEntries.map((entry) => entry.name),
          ["alpha", "beta"],
        );
        assert.equal(initialTreeEntries[0].id, sharedTreeId);
        assert.equal(initialTreeEntries[1].id, sharedTreeId);

        // 2. Change only the second parent name so both parents differ solely in case,
        //    retaining the identical Git subtree object ID and file bytes.
        const colliding = buildSnapshotFromTree({
          algorithm,
          store,
          skillBytes,
          skillTreeEntries: [
            ["40000", "Alpha", sharedTreeId],
            ["40000", "alpha", sharedTreeId],
          ],
          entries: [
            ...expandSubtreeEntries("Alpha", subtreeFiles),
            ...expandSubtreeEntries("alpha", subtreeFiles),
          ],
          parent: initial.snapshot.commit,
          timestamp: 1700000202,
          message: "v2: case-colliding parents sharing one subtree",
          entryOrder,
        });

        const collidingTreeEntries = parseTreeEntries(
          colliding.snapshot.git.trees[colliding.skillTreeId],
          algorithm,
        ).filter((entry) => entry.mode === "40000");
        assert.deepEqual(
          collidingTreeEntries.map((entry) => entry.name),
          ["Alpha", "alpha"],
        );
        assert.equal(collidingTreeEntries[0].id, sharedTreeId);
        assert.equal(collidingTreeEntries[1].id, sharedTreeId);

        // 3. Corrected revision keeping one spelling alongside a distinct sibling,
        //    still reusing the exact same Git subtree object ID.
        const corrected = buildSnapshotFromTree({
          algorithm,
          store,
          skillBytes,
          skillTreeEntries: [
            ["40000", "Alpha", sharedTreeId],
            ["40000", "gamma", sharedTreeId],
          ],
          entries: [
            ...expandSubtreeEntries("Alpha", subtreeFiles),
            ...expandSubtreeEntries("gamma", subtreeFiles),
          ],
          parent: colliding.snapshot.commit,
          timestamp: 1700000203,
          message: "v3: corrected siblings sharing one subtree",
          entryOrder,
        });

        assert.equal(
          new Set([
            initial.snapshot.commit,
            colliding.snapshot.commit,
            corrected.snapshot.commit,
          ]).size,
          3,
          "all three commits must have distinct object IDs",
        );

        // Cold and warm cache reads of the initial distinct siblings.
        let initialReads = 0;
        const cachedInitial = await cacheSkillFolder({
          repository,
          folder,
          commit: initial.snapshot.commit,
          cacheRoot,
          readSnapshot: async (identity) => {
            initialReads++;
            assert.deepEqual(identity, {
              repository,
              folder,
              commit: initial.snapshot.commit,
            });
            return initial.snapshot;
          },
        });
        assert.equal(initialReads, 1);
        const initialDirs = [
          ...expandSubtreeDirs("alpha", subtreeDirs),
          ...expandSubtreeDirs("beta", subtreeDirs),
        ];
        await assertSnapshotOnDisk(
          cachedInitial,
          initialDirs,
          initial.snapshot,
          "initial cold read",
        );

        let initialWarmReads = 0;
        const warmInitial = await cacheSkillFolder({
          repository,
          folder,
          commit: initial.snapshot.commit,
          cacheRoot,
          readSnapshot: async () => {
            initialWarmReads++;
            throw new Error("offline: warm read must not fetch");
          },
        });
        assert.equal(initialWarmReads, 0);
        assert.deepEqual(warmInitial, cachedInitial);
        await assertSnapshotOnDisk(
          warmInitial,
          initialDirs,
          initial.snapshot,
          "initial warm read",
        );

        const rootEntriesAfterInitial = await readCacheRootEntries(cacheRoot);
        assert.ok(rootEntriesAfterInitial.length > 0);

        // Reject colliding snapshot even though both parents reuse the cached parsed tree.
        let collidingReads = 0;
        await assert.rejects(
          cacheSkillFolder({
            repository,
            folder,
            commit: colliding.snapshot.commit,
            cacheRoot,
            readSnapshot: async (identity) => {
              collidingReads++;
              assert.deepEqual(identity, {
                repository,
                folder,
                commit: colliding.snapshot.commit,
              });
              return colliding.snapshot;
            },
          }),
          /Duplicate portable snapshot path/,
          `case-colliding repeated subtrees must be rejected (${name})`,
        );
        assert.equal(collidingReads, 1);
        assert.deepEqual(
          await readCacheRootEntries(cacheRoot),
          rootEntriesAfterInitial,
          "rejection must leave no partial staging or publication entries",
        );

        // Second offline attempt for the rejected commit must miss, never return partial state.
        let offlineCollidingReads = 0;
        await assert.rejects(
          cacheSkillFolder({
            repository,
            folder,
            commit: colliding.snapshot.commit,
            cacheRoot,
            readSnapshot: async () => {
              offlineCollidingReads++;
              throw new Error("offline: snapshot unavailable");
            },
          }),
          /offline: snapshot unavailable/,
        );
        assert.equal(offlineCollidingReads, 1);
        assert.deepEqual(
          await readCacheRootEntries(cacheRoot),
          rootEntriesAfterInitial,
        );

        // Corrected revision works in the same temporary cache root (cold and warm).
        let correctedReads = 0;
        const cachedCorrected = await cacheSkillFolder({
          repository,
          folder,
          commit: corrected.snapshot.commit,
          cacheRoot,
          readSnapshot: async (identity) => {
            correctedReads++;
            assert.deepEqual(identity, {
              repository,
              folder,
              commit: corrected.snapshot.commit,
            });
            return corrected.snapshot;
          },
        });
        assert.equal(correctedReads, 1);
        assert.notEqual(cachedCorrected.path, cachedInitial.path);
        const correctedDirs = [
          ...expandSubtreeDirs("Alpha", subtreeDirs),
          ...expandSubtreeDirs("gamma", subtreeDirs),
        ];
        await assertSnapshotOnDisk(
          cachedCorrected,
          correctedDirs,
          corrected.snapshot,
          "corrected cold read",
        );

        let offlineValidReads = 0;
        const offlineReader = async () => {
          offlineValidReads++;
          throw new Error("offline: valid pins must remain cached");
        };
        const reopenedInitial = await cacheSkillFolder({
          repository,
          folder,
          commit: initial.snapshot.commit,
          cacheRoot,
          readSnapshot: offlineReader,
        });
        const reopenedCorrected = await cacheSkillFolder({
          repository,
          folder,
          commit: corrected.snapshot.commit,
          cacheRoot,
          readSnapshot: offlineReader,
        });
        assert.equal(offlineValidReads, 0);
        assert.deepEqual(reopenedInitial, cachedInitial);
        assert.deepEqual(reopenedCorrected, cachedCorrected);
        await assertSnapshotOnDisk(
          reopenedInitial,
          initialDirs,
          initial.snapshot,
          "initial offline reopen after recovery",
        );
        await assertSnapshotOnDisk(
          reopenedCorrected,
          correctedDirs,
          corrected.snapshot,
          "corrected offline reopen",
        );
      });
    }
  }
});

test("control: similar case-only names sharing a subtree under different parents are allowed", async (t) => {
  const base = await sandbox(t);
  const cacheRoot = join(base, "cache");
  const algorithm = "sha1";
  const store = createObjectStore(algorithm);
  const skillBytes = Buffer.from(
    "---\nname: case-conflict-repeated-subtrees-control\ndescription: Control fixture\n---\n# Control\n",
  );
  const subtreeFiles = [
    { path: "note.txt", bytes: Buffer.from("shared subtree note\n") },
    {
      path: "nested/guide.md",
      bytes: Buffer.from("# Shared Guide\nControl under distinct parents.\n"),
    },
  ];
  const sharedTreeId = buildSharedSubtree(store, subtreeFiles);
  const groupATreeId = store.makeTree([["40000", "Shared", sharedTreeId]]);
  const groupBTreeId = store.makeTree([["40000", "shared", sharedTreeId]]);

  const control = buildSnapshotFromTree({
    algorithm,
    store,
    skillBytes,
    skillTreeEntries: [
      ["40000", "group-a", groupATreeId],
      ["40000", "group-b", groupBTreeId],
    ],
    entries: [
      ...expandSubtreeEntries("group-a/Shared", subtreeFiles),
      ...expandSubtreeEntries("group-b/shared", subtreeFiles),
    ],
    timestamp: 1700000301,
    message:
      "control: matching child names differing only in case under different parents",
  });

  const expectedDirs = [
    "group-a",
    ...expandSubtreeDirs("group-a/Shared", ["nested"]),
    "group-b",
    ...expandSubtreeDirs("group-b/shared", ["nested"]),
  ];

  let coldReads = 0;
  const cached = await cacheSkillFolder({
    repository,
    folder,
    commit: control.snapshot.commit,
    cacheRoot,
    readSnapshot: async (identity) => {
      coldReads++;
      assert.deepEqual(identity, {
        repository,
        folder,
        commit: control.snapshot.commit,
      });
      return control.snapshot;
    },
  });
  assert.equal(coldReads, 1);
  await assertSnapshotOnDisk(
    cached,
    expectedDirs,
    control.snapshot,
    "control cold read",
  );

  let warmReads = 0;
  const warm = await cacheSkillFolder({
    repository,
    folder,
    commit: control.snapshot.commit,
    cacheRoot,
    readSnapshot: async () => {
      warmReads++;
      throw new Error("offline: control warm read must not fetch");
    },
  });
  assert.equal(warmReads, 0);
  assert.deepEqual(warm, cached);
  await assertSnapshotOnDisk(
    warm,
    expectedDirs,
    control.snapshot,
    "control warm read",
  );
});
