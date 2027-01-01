import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/skills";
const folder = "skills/case-conflict-recovery";

async function sandbox(t) {
  const dir = await mkdtemp(join(tmpdir(), "folder-case-conflict-recovery-"));
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function comparePaths(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function buildSnapshot({
  algorithm,
  message,
  parent,
  timestamp,
  files,
  emptyDirs = [],
  entryOrder = "as-given",
}) {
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

  const nested = new Map();
  const ensureDir = (dirPath) => {
    let current = nested;
    for (const segment of dirPath.split("/")) {
      if (!current.has(segment)) current.set(segment, new Map());
      current = current.get(segment);
    }
    return current;
  };

  for (const dirPath of emptyDirs) {
    ensureDir(dirPath);
  }
  for (const { path, bytes } of files) {
    const segments = path.split("/");
    const parentNode =
      segments.length > 1 ? ensureDir(segments.slice(0, -1).join("/")) : nested;
    parentNode.set(segments.at(-1), {
      mode: "100644",
      id: objectId("blob", bytes),
    });
  }

  const writeTree = (node) =>
    makeTree(
      [...node.entries()].map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, writeTree(value)]
          : [value.mode, name, value.id],
      ),
    );

  let rootTree = writeTree(nested);
  for (const segment of folder.split("/").reverse()) {
    rootTree = makeTree([["40000", segment, rootTree]]);
  }

  const parentLine = parent ? `parent ${parent}\n` : "";
  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const commitBody = Buffer.from(
    `tree ${rootTree}\n${parentLine}author ${author}\ncommitter ${author}\n\n${message}\n`,
  );

  const rawEntries = files.map(({ path, bytes }) => ({
    path,
    kind: "file",
    executable: false,
    bytes,
  }));
  const entries =
    entryOrder === "reverse" ? [...rawEntries].reverse() : rawEntries;

  return {
    repository,
    folder,
    commit: objectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries,
  };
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

test("independent cached pins stay intact around a rejected case collision", async (t) => {
  const skillBytes = Buffer.from(
    "---\nname: case-conflict-recovery\ndescription: Synthetic skill for case conflict recovery\n---\n# Recovery\n",
  );
  const skill = { path: "SKILL.md", bytes: skillBytes };

  const collidingVariants = [
    {
      label: "distinct-children",
      files: [
        skill,
        {
          path: "references/lower-child.md",
          bytes: Buffer.from("lower prefix child\n"),
        },
        {
          path: "References/upper-child.md",
          bytes: Buffer.from("upper prefix child\n"),
        },
      ],
      emptyDirs: [],
    },
    {
      label: "empty-upper-dir",
      files: [
        skill,
        {
          path: "references/lower-child.md",
          bytes: Buffer.from("lower prefix child with empty upper sibling\n"),
        },
      ],
      emptyDirs: ["References"],
    },
    {
      label: "empty-lower-dir",
      files: [
        skill,
        {
          path: "References/upper-child.md",
          bytes: Buffer.from("upper prefix child with empty lower sibling\n"),
        },
      ],
      emptyDirs: ["references"],
    },
  ];

  for (const algorithm of ["sha1", "sha256"]) {
    for (const variant of collidingVariants) {
      for (const entryOrder of ["as-given", "reverse"]) {
        const subtestName = `${algorithm}/${variant.label}/${entryOrder}`;
        await t.test(subtestName, async (t) => {
          const base = await sandbox(t);
          const cacheRoot = join(base, "cache");

          // 1. Initial usable commit using the earlier lowercase directory spelling.
          const initial = buildSnapshot({
            algorithm,
            message: "v1: initial lowercase references",
            timestamp: 1700000101,
            files: [
              skill,
              {
                path: "references/guide.md",
                bytes: Buffer.from("v1 guide under references\n"),
              },
              {
                path: "references/initial-only.md",
                bytes: Buffer.from("v1 initial-only bytes\n"),
              },
            ],
          });

          // 2. Colliding commit with differently cased directory prefixes.
          const colliding = buildSnapshot({
            algorithm,
            message: `v2: colliding (${variant.label}, ${entryOrder})`,
            parent: initial.commit,
            timestamp: 1700000102,
            files: variant.files,
            emptyDirs: variant.emptyDirs,
            entryOrder,
          });

          // 3. Corrected commit keeping the later capitalized directory spelling.
          const corrected = buildSnapshot({
            algorithm,
            message: "v3: corrected References spelling",
            parent: colliding.commit,
            timestamp: 1700000103,
            files: [
              skill,
              {
                path: "References/guide.md",
                bytes: Buffer.from("v3 guide under References\n"),
              },
              {
                path: "References/recovered.md",
                bytes: Buffer.from("v3 recovered bytes\n"),
              },
            ],
          });

          assert.equal(
            new Set([initial.commit, colliding.commit, corrected.commit]).size,
            3,
            "all three synthetic commits must have distinct object ids",
          );

          // Populate v1.
          let initialReads = 0;
          const cachedInitial = await cacheSkillFolder({
            repository,
            folder,
            commit: initial.commit,
            cacheRoot,
            readSnapshot: async (identity) => {
              initialReads++;
              assert.deepEqual(identity, {
                repository,
                folder,
                commit: initial.commit,
              });
              return initial;
            },
          });
          assert.equal(initialReads, 1);
          await assertSnapshotOnDisk(
            cachedInitial,
            ["references"],
            initial,
            "initial online fill",
          );

          const rootEntriesAfterInitial = await readCacheRootEntries(cacheRoot);
          assert.ok(rootEntriesAfterInitial.length > 0);

          // Attempt v2: must reject without creating a partial cache entry.
          let collidingReads = 0;
          await assert.rejects(
            cacheSkillFolder({
              repository,
              folder,
              commit: colliding.commit,
              cacheRoot,
              readSnapshot: async (identity) => {
                collidingReads++;
                assert.deepEqual(identity, {
                  repository,
                  folder,
                  commit: colliding.commit,
                });
                return colliding;
              },
            }),
            /Duplicate portable snapshot path/,
            `colliding commit must be rejected (${subtestName})`,
          );
          assert.equal(collidingReads, 1);
          assert.deepEqual(
            await readCacheRootEntries(cacheRoot),
            rootEntriesAfterInitial,
            "rejected collision must leave cache root entries untouched",
          );

          // Second offline read of v2 must miss (no partial hit).
          let offlineCollisionReads = 0;
          await assert.rejects(
            cacheSkillFolder({
              repository,
              folder,
              commit: colliding.commit,
              cacheRoot,
              readSnapshot: async () => {
                offlineCollisionReads++;
                throw new Error("offline: snapshot source unavailable");
              },
            }),
            /offline: snapshot source unavailable/,
            "second offline read of rejected commit must not return a partial hit",
          );
          assert.equal(offlineCollisionReads, 1);
          assert.deepEqual(
            await readCacheRootEntries(cacheRoot),
            rootEntriesAfterInitial,
            "offline miss for rejected commit must leave cache root entries untouched",
          );

          // Populate v3 with the later spelling.
          let correctedReads = 0;
          const cachedCorrected = await cacheSkillFolder({
            repository,
            folder,
            commit: corrected.commit,
            cacheRoot,
            readSnapshot: async (identity) => {
              correctedReads++;
              assert.deepEqual(identity, {
                repository,
                folder,
                commit: corrected.commit,
              });
              return corrected;
            },
          });
          assert.equal(correctedReads, 1);
          assert.notEqual(cachedCorrected.path, cachedInitial.path);
          await assertSnapshotOnDisk(
            cachedCorrected,
            ["References"],
            corrected,
            "corrected online fill",
          );

          // Reopen both valid pins offline and compare exact file lists and bytes.
          let offlineValidReads = 0;
          const offlineReader = async () => {
            offlineValidReads++;
            throw new Error("offline reader must not be called for valid pins");
          };

          const reopenedInitial = await cacheSkillFolder({
            repository,
            folder,
            commit: initial.commit,
            cacheRoot,
            readSnapshot: offlineReader,
          });
          const reopenedCorrected = await cacheSkillFolder({
            repository,
            folder,
            commit: corrected.commit,
            cacheRoot,
            readSnapshot: offlineReader,
          });

          assert.equal(offlineValidReads, 0);
          assert.deepEqual(reopenedInitial, cachedInitial);
          assert.deepEqual(reopenedCorrected, cachedCorrected);
          await assertSnapshotOnDisk(
            reopenedInitial,
            ["references"],
            initial,
            "initial offline reopen",
          );
          await assertSnapshotOnDisk(
            reopenedCorrected,
            ["References"],
            corrected,
            "corrected offline reopen",
          );
        });
      }
    }
  }
});
