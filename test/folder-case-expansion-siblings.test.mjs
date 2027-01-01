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

const repository = "example-org/skills";
const folder = "skills/case-expansion-siblings";

const SHARP_S = "\u00df"; // ß -> uppercases to SS, lowercases to ss
const CAPITAL_SHARP_S = "\u1e9e"; // ẞ -> explicitly mapped to ss

async function sandbox(t) {
  const dir = await mkdtemp(join(tmpdir(), "folder-case-expansion-siblings-"));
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

function collectDirs(snapshot) {
  const dirs = new Set();
  for (const { path } of snapshot.entries) {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) {
      dirs.add(parts.slice(0, i).join("/"));
    }
  }
  return [...dirs].sort(comparePaths);
}

function expectedBytesMap(snapshot) {
  const sorted = [...snapshot.entries].sort((a, b) =>
    comparePaths(a.path, b.path),
  );
  return Object.fromEntries(sorted.map(({ path, bytes }) => [path, bytes]));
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

async function assertSnapshotOnDisk(cached, snapshot, label) {
  const expectedFiles = expectedBytesMap(snapshot);
  const expectedDirs = collectDirs(snapshot);
  assert.deepEqual(cached.files, Object.keys(expectedFiles), label);
  const actual = await readInventoryAndBytes(cached.path);
  assert.deepEqual(actual.dirs, expectedDirs, label);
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

const skill = {
  path: "SKILL.md",
  bytes: Buffer.from(
    "---\nname: case-expansion-siblings\ndescription: Synthetic fixture for sharp-s case expansion\n---\n# Case Expansion\n",
  ),
};

const spellingPairs = [
  { label: "sharp-s-vs-double-s", first: SHARP_S, second: "ss" },
  {
    label: "capital-sharp-s-vs-double-s",
    first: CAPITAL_SHARP_S,
    second: "ss",
  },
  {
    label: "sharp-s-vs-capital-sharp-s",
    first: SHARP_S,
    second: CAPITAL_SHARP_S,
  },
];

function buildCollidingCases() {
  const cases = [];
  for (const pair of spellingPairs) {
    cases.push({
      label: `file-pair/${pair.label}`,
      files: [
        skill,
        {
          path: `notes/stra${pair.first}e.md`,
          bytes: Buffer.from(`first spelling for ${pair.label}\n`),
        },
        {
          path: `notes/stra${pair.second}e.md`,
          bytes: Buffer.from(`second spelling for ${pair.label}\n`),
        },
      ],
    });
    cases.push({
      label: `dir-pair/${pair.label}`,
      files: [
        skill,
        {
          path: `stra${pair.first}e/first-child.md`,
          bytes: Buffer.from(`first directory child for ${pair.label}\n`),
        },
        {
          path: `stra${pair.second}e/second-child.md`,
          bytes: Buffer.from(`second directory child for ${pair.label}\n`),
        },
      ],
    });
  }
  return cases;
}

test("sharp-s and capital sharp-s collide with double-s siblings in either enumeration order", async (t) => {
  const collidingCases = buildCollidingCases();

  for (const algorithm of ["sha1", "sha256"]) {
    for (const scenario of collidingCases) {
      for (const entryOrder of ["as-given", "reverse"]) {
        const subtestName = `${algorithm}/${scenario.label}/${entryOrder}`;
        await t.test(subtestName, async (t) => {
          const base = await sandbox(t);
          const cacheRoot = join(base, "cache");

          const colliding = buildSnapshot({
            algorithm,
            message: `colliding (${scenario.label}, ${entryOrder})`,
            timestamp: 1700000401,
            files: scenario.files,
            entryOrder,
          });

          const valid = buildSnapshot({
            algorithm,
            message: `valid revision (${scenario.label}, ${entryOrder})`,
            parent: colliding.commit,
            timestamp: 1700000402,
            files: [
              skill,
              {
                path: "notes/strasse.md",
                bytes: Buffer.from("canonical double-s note\n"),
              },
              {
                path: "strasse/child.md",
                bytes: Buffer.from("canonical double-s directory child\n"),
              },
            ],
            entryOrder,
          });

          assert.notEqual(colliding.commit, valid.commit);

          // Cold cache: colliding snapshot must fail without creating cacheRoot.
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
            `colliding snapshot must be rejected (${subtestName})`,
          );
          assert.equal(collidingReads, 1);
          await assert.rejects(
            lstat(cacheRoot),
            { code: "ENOENT" },
            "rejected colliding snapshot must not create cache root",
          );

          // Offline retry of the colliding snapshot must miss.
          let offlineCollisionReads = 0;
          await assert.rejects(
            cacheSkillFolder({
              repository,
              folder,
              commit: colliding.commit,
              cacheRoot,
              readSnapshot: async () => {
                offlineCollisionReads++;
                throw new Error("offline: snapshot unavailable");
              },
            }),
            /offline: snapshot unavailable/,
            "offline retry of colliding snapshot must not hit cache",
          );
          assert.equal(offlineCollisionReads, 1);

          // Separate valid revision must cache and reopen offline.
          let validReads = 0;
          const cachedValid = await cacheSkillFolder({
            repository,
            folder,
            commit: valid.commit,
            cacheRoot,
            readSnapshot: async (identity) => {
              validReads++;
              assert.deepEqual(identity, {
                repository,
                folder,
                commit: valid.commit,
              });
              return valid;
            },
          });
          assert.equal(validReads, 1);
          await assertSnapshotOnDisk(
            cachedValid,
            valid,
            `valid online fill (${subtestName})`,
          );

          const entriesBeforeRepeat = await readCacheRootEntries(cacheRoot);

          // Colliding snapshot against a populated cache leaves existing entries untouched.
          let repeatCollidingReads = 0;
          await assert.rejects(
            cacheSkillFolder({
              repository,
              folder,
              commit: colliding.commit,
              cacheRoot,
              readSnapshot: async () => {
                repeatCollidingReads++;
                return colliding;
              },
            }),
            /Duplicate portable snapshot path/,
            `colliding snapshot must stay rejected with populated cache (${subtestName})`,
          );
          assert.equal(repeatCollidingReads, 1);
          assert.deepEqual(
            await readCacheRootEntries(cacheRoot),
            entriesBeforeRepeat,
            "rejected snapshot must not alter existing cache entries",
          );

          // Reopen the valid revision offline with zero reader calls.
          let offlineValidReads = 0;
          const reopenedValid = await cacheSkillFolder({
            repository,
            folder,
            commit: valid.commit,
            cacheRoot,
            readSnapshot: async () => {
              offlineValidReads++;
              throw new Error(
                "offline reader must not be called for valid revision",
              );
            },
          });
          assert.equal(offlineValidReads, 0);
          assert.deepEqual(reopenedValid, cachedValid);
          await assertSnapshotOnDisk(
            reopenedValid,
            valid,
            `valid offline reopen (${subtestName})`,
          );
        });
      }
    }
  }
});

test("sharp-s, capital sharp-s, and double-s names are allowed under unrelated parents", async (t) => {
  for (const algorithm of ["sha1", "sha256"]) {
    for (const entryOrder of ["as-given", "reverse"]) {
      const subtestName = `${algorithm}/unrelated-parents/${entryOrder}`;
      await t.test(subtestName, async (t) => {
        const base = await sandbox(t);
        const cacheRoot = join(base, "cache");

        const snapshot = buildSnapshot({
          algorithm,
          message: `unrelated parents control (${entryOrder})`,
          timestamp: 1700000501,
          entryOrder,
          files: [
            skill,
            {
              path: `first/stra${SHARP_S}e.md`,
              bytes: Buffer.from("sharp-s file under first parent\n"),
            },
            {
              path: `second/stra${CAPITAL_SHARP_S}e.md`,
              bytes: Buffer.from("capital sharp-s file under second parent\n"),
            },
            {
              path: "third/strasse.md",
              bytes: Buffer.from("double-s file under third parent\n"),
            },
            {
              path: `dir-first/stra${SHARP_S}e/alpha.md`,
              bytes: Buffer.from("sharp-s dir child under first parent\n"),
            },
            {
              path: `dir-second/stra${CAPITAL_SHARP_S}e/beta.md`,
              bytes: Buffer.from(
                "capital sharp-s dir child under second parent\n",
              ),
            },
            {
              path: "dir-third/strasse/gamma.md",
              bytes: Buffer.from("double-s dir child under third parent\n"),
            },
          ],
        });

        let reads = 0;
        const cached = await cacheSkillFolder({
          repository,
          folder,
          commit: snapshot.commit,
          cacheRoot,
          readSnapshot: async (identity) => {
            reads++;
            assert.deepEqual(identity, {
              repository,
              folder,
              commit: snapshot.commit,
            });
            return snapshot;
          },
        });
        assert.equal(reads, 1);
        await assertSnapshotOnDisk(
          cached,
          snapshot,
          `control online fill (${subtestName})`,
        );

        let offlineReads = 0;
        const reopened = await cacheSkillFolder({
          repository,
          folder,
          commit: snapshot.commit,
          cacheRoot,
          readSnapshot: async () => {
            offlineReads++;
            throw new Error(
              "offline reader must not be called for control revision",
            );
          },
        });
        assert.equal(offlineReads, 0);
        assert.deepEqual(reopened, cached);
        await assertSnapshotOnDisk(
          reopened,
          snapshot,
          `control offline reopen (${subtestName})`,
        );
      });
    }
  }
});
