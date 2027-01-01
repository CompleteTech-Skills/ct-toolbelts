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

async function sandbox(t) {
  const dir = await mkdtemp(join(tmpdir(), "folder-case-scope-isolation-"));
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function comparePaths(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Build a synthetic Git commit and its raw tree objects in memory.
 * All case-variant directory names live only inside the synthetic Git trees
 * and base64 object map, so the test never materializes colliding siblings
 * on a case-insensitive host filesystem.
 */
function buildSyntheticRepo({ algorithm, message, timestamp, files }) {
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

  const rootNode = new Map();
  for (const { path, bytes } of files) {
    const segments = path.split("/");
    let current = rootNode;
    for (const segment of segments.slice(0, -1)) {
      if (!current.has(segment)) current.set(segment, new Map());
      current = current.get(segment);
    }
    current.set(segments.at(-1), {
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

  const rootTree = writeTree(rootNode);
  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );
  const commit = objectId("commit", commitBody);
  const git = { commit: commitBody.toString("base64"), trees };

  function snapshotFor(folder) {
    const prefix = folder === "." ? "" : `${folder}/`;
    const entries = files
      .filter((file) => file.path.startsWith(prefix))
      .map((file) => ({
        path: file.path.slice(prefix.length),
        kind: "file",
        executable: false,
        bytes: file.bytes,
      }));
    return {
      repository,
      folder,
      commit,
      complete: true,
      git,
      entries,
    };
  }

  return { commit, snapshotFor };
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

function buildScenarioCases() {
  return [
    {
      label: "root-level-matching-children",
      widerFolder: ".",
      firstFolder: "alpha",
      secondFolder: "Alpha",
      files: [
        {
          path: "SKILL.md",
          bytes: Buffer.from("# Root bundle skill\n"),
        },
        {
          path: "alpha/SKILL.md",
          bytes: Buffer.from("# Lowercase alpha skill\n"),
        },
        {
          path: "alpha/references/guide.md",
          bytes: Buffer.from("lowercase alpha guide bytes\n"),
        },
        {
          path: "Alpha/SKILL.md",
          bytes: Buffer.from("# Capitalized Alpha skill\n"),
        },
        {
          path: "Alpha/references/guide.md",
          bytes: Buffer.from("capitalized Alpha guide bytes\n"),
        },
      ],
    },
    {
      label: "nested-common-parent",
      widerFolder: "skills",
      firstFolder: "skills/alpha",
      secondFolder: "skills/Alpha",
      files: [
        {
          path: "skills/SKILL.md",
          bytes: Buffer.from("# Skills parent bundle\n"),
        },
        {
          path: "skills/alpha/SKILL.md",
          bytes: Buffer.from("# Nested lowercase alpha\n"),
        },
        {
          path: "skills/alpha/references/guide.md",
          bytes: Buffer.from("nested lowercase guide bytes\n"),
        },
        {
          path: "skills/Alpha/SKILL.md",
          bytes: Buffer.from("# Nested capitalized Alpha\n"),
        },
        {
          path: "skills/Alpha/references/guide.md",
          bytes: Buffer.from("nested capitalized guide bytes\n"),
        },
      ],
    },
    {
      label: "disjoint-child-filenames",
      widerFolder: "skills",
      firstFolder: "skills/alpha",
      secondFolder: "skills/Alpha",
      files: [
        {
          path: "skills/SKILL.md",
          bytes: Buffer.from("# Skills disjoint bundle\n"),
        },
        {
          path: "skills/alpha/SKILL.md",
          bytes: Buffer.from("# Disjoint lowercase alpha\n"),
        },
        {
          path: "skills/alpha/lower-only.md",
          bytes: Buffer.from("only in lowercase alpha\n"),
        },
        {
          path: "skills/Alpha/SKILL.md",
          bytes: Buffer.from("# Disjoint capitalized Alpha\n"),
        },
        {
          path: "skills/Alpha/upper-only.md",
          bytes: Buffer.from("only in capitalized Alpha\n"),
        },
      ],
    },
  ];
}

test("portable case checks scope strictly to the requested folder", async (t) => {
  const scenarios = buildScenarioCases();

  for (const algorithm of ["sha1", "sha256"]) {
    for (const scenario of scenarios) {
      for (const fillOrder of ["lower-then-upper", "upper-then-lower"]) {
        const name = `${algorithm}/${scenario.label}/${fillOrder}`;
        await t.test(name, async (t) => {
          const base = await sandbox(t);
          const cacheRoot = join(base, "cache");
          const repo = buildSyntheticRepo({
            algorithm,
            message: `Synthetic case scope isolation (${scenario.label})`,
            timestamp: 1700000201,
            files: scenario.files,
          });

          const first =
            fillOrder === "lower-then-upper"
              ? scenario.firstFolder
              : scenario.secondFolder;
          const second =
            fillOrder === "lower-then-upper"
              ? scenario.secondFolder
              : scenario.firstFolder;

          const firstSnapshot = repo.snapshotFor(first);
          const secondSnapshot = repo.snapshotFor(second);
          const widerSnapshot = repo.snapshotFor(scenario.widerFolder);

          // Attempting the wider request on an empty cache must fail without
          // creating the cache root.
          let coldWiderReads = 0;
          await assert.rejects(
            cacheSkillFolder({
              repository,
              folder: scenario.widerFolder,
              commit: repo.commit,
              cacheRoot,
              readSnapshot: async (identity) => {
                coldWiderReads++;
                assert.deepEqual(identity, {
                  repository,
                  folder: scenario.widerFolder,
                  commit: repo.commit,
                });
                return widerSnapshot;
              },
            }),
            /Duplicate portable snapshot path/,
            `wider request must be rejected on empty cache (${name})`,
          );
          assert.equal(coldWiderReads, 1);
          await assert.rejects(
            lstat(cacheRoot),
            { code: "ENOENT" },
            "rejected wider request must not create cache root",
          );

          // Fill each exact narrower child folder separately.
          let firstReads = 0;
          const cachedFirst = await cacheSkillFolder({
            repository,
            folder: first,
            commit: repo.commit,
            cacheRoot,
            readSnapshot: async (identity) => {
              firstReads++;
              assert.deepEqual(identity, {
                repository,
                folder: first,
                commit: repo.commit,
              });
              return firstSnapshot;
            },
          });
          assert.equal(firstReads, 1);
          await assertSnapshotOnDisk(
            cachedFirst,
            firstSnapshot,
            `first child online fill (${first})`,
          );

          let secondReads = 0;
          const cachedSecond = await cacheSkillFolder({
            repository,
            folder: second,
            commit: repo.commit,
            cacheRoot,
            readSnapshot: async (identity) => {
              secondReads++;
              assert.deepEqual(identity, {
                repository,
                folder: second,
                commit: repo.commit,
              });
              return secondSnapshot;
            },
          });
          assert.equal(secondReads, 1);
          assert.notEqual(
            cachedSecond.path,
            cachedFirst.path,
            "distinct case-variant child requests must occupy separate cache entries",
          );
          await assertSnapshotOnDisk(
            cachedSecond,
            secondSnapshot,
            `second child online fill (${second})`,
          );

          const entriesBeforeWider = await readCacheRootEntries(cacheRoot);
          assert.ok(entriesBeforeWider.length > 0);

          // A wider request covering both conflicting names must fail without
          // disturbing either narrower cache entry.
          let widerReads = 0;
          await assert.rejects(
            cacheSkillFolder({
              repository,
              folder: scenario.widerFolder,
              commit: repo.commit,
              cacheRoot,
              readSnapshot: async (identity) => {
                widerReads++;
                assert.deepEqual(identity, {
                  repository,
                  folder: scenario.widerFolder,
                  commit: repo.commit,
                });
                return widerSnapshot;
              },
            }),
            /Duplicate portable snapshot path/,
            `wider request must be rejected after child fills (${name})`,
          );
          assert.equal(widerReads, 1);
          assert.deepEqual(
            await readCacheRootEntries(cacheRoot),
            entriesBeforeWider,
            "rejected wider request must leave cache root entries untouched",
          );

          // Second offline read of the wider folder must miss (no partial hit).
          let offlineWiderReads = 0;
          await assert.rejects(
            cacheSkillFolder({
              repository,
              folder: scenario.widerFolder,
              commit: repo.commit,
              cacheRoot,
              readSnapshot: async () => {
                offlineWiderReads++;
                throw new Error("offline: wider source unavailable");
              },
            }),
            /offline: wider source unavailable/,
            "offline wider request must not reuse any partial folder",
          );
          assert.equal(offlineWiderReads, 1);
          assert.deepEqual(
            await readCacheRootEntries(cacheRoot),
            entriesBeforeWider,
            "offline miss for wider request must leave cache root entries untouched",
          );

          // Offline reuse of both narrower children must succeed with zero
          // reader calls and exact bytes for each child.
          let offlineChildReads = 0;
          const offlineChildReader = async () => {
            offlineChildReads++;
            throw new Error("offline reader must not be called for child hits");
          };

          const reopenedFirst = await cacheSkillFolder({
            repository,
            folder: first,
            commit: repo.commit,
            cacheRoot,
            readSnapshot: offlineChildReader,
          });
          const reopenedSecond = await cacheSkillFolder({
            repository,
            folder: second,
            commit: repo.commit,
            cacheRoot,
            readSnapshot: offlineChildReader,
          });

          assert.equal(offlineChildReads, 0);
          assert.deepEqual(reopenedFirst, cachedFirst);
          assert.deepEqual(reopenedSecond, cachedSecond);
          await assertSnapshotOnDisk(
            reopenedFirst,
            firstSnapshot,
            `first child offline reuse (${first})`,
          );
          await assertSnapshotOnDisk(
            reopenedSecond,
            secondSnapshot,
            `second child offline reuse (${second})`,
          );
        });
      }
    }
  }
});

test("noncolliding control allows both child folders and wider parent offline", async (t) => {
  for (const algorithm of ["sha1", "sha256"]) {
    for (const fillOrder of ["first-then-second", "second-then-first"]) {
      const name = `${algorithm}/noncolliding-control/${fillOrder}`;
      await t.test(name, async (t) => {
        const base = await sandbox(t);
        const cacheRoot = join(base, "cache");
        const repo = buildSyntheticRepo({
          algorithm,
          message: "Synthetic noncolliding control commit",
          timestamp: 1700000301,
          files: [
            {
              path: "control/SKILL.md",
              bytes: Buffer.from("# Control parent bundle\n"),
            },
            {
              path: "control/beta/SKILL.md",
              bytes: Buffer.from("# Beta control skill\n"),
            },
            {
              path: "control/beta/beta-only.md",
              bytes: Buffer.from("beta control bytes\n"),
            },
            {
              path: "control/gamma/SKILL.md",
              bytes: Buffer.from("# Gamma control skill\n"),
            },
            {
              path: "control/gamma/gamma-only.md",
              bytes: Buffer.from("gamma control bytes\n"),
            },
          ],
        });

        const first =
          fillOrder === "first-then-second" ? "control/beta" : "control/gamma";
        const second =
          fillOrder === "first-then-second" ? "control/gamma" : "control/beta";
        const wider = "control";

        const firstSnapshot = repo.snapshotFor(first);
        const secondSnapshot = repo.snapshotFor(second);
        const widerSnapshot = repo.snapshotFor(wider);

        const cachedFirst = await cacheSkillFolder({
          repository,
          folder: first,
          commit: repo.commit,
          cacheRoot,
          readSnapshot: async () => firstSnapshot,
        });
        const cachedSecond = await cacheSkillFolder({
          repository,
          folder: second,
          commit: repo.commit,
          cacheRoot,
          readSnapshot: async () => secondSnapshot,
        });
        const cachedWider = await cacheSkillFolder({
          repository,
          folder: wider,
          commit: repo.commit,
          cacheRoot,
          readSnapshot: async () => widerSnapshot,
        });

        assert.equal(
          new Set([cachedFirst.path, cachedSecond.path, cachedWider.path]).size,
          3,
          "each control request must occupy its own cache path",
        );

        let offlineReads = 0;
        const offlineReader = async () => {
          offlineReads++;
          throw new Error("offline reader must not be called for control hits");
        };

        const reopenedFirst = await cacheSkillFolder({
          repository,
          folder: first,
          commit: repo.commit,
          cacheRoot,
          readSnapshot: offlineReader,
        });
        const reopenedSecond = await cacheSkillFolder({
          repository,
          folder: second,
          commit: repo.commit,
          cacheRoot,
          readSnapshot: offlineReader,
        });
        const reopenedWider = await cacheSkillFolder({
          repository,
          folder: wider,
          commit: repo.commit,
          cacheRoot,
          readSnapshot: offlineReader,
        });

        assert.equal(offlineReads, 0);
        assert.deepEqual(reopenedFirst, cachedFirst);
        assert.deepEqual(reopenedSecond, cachedSecond);
        assert.deepEqual(reopenedWider, cachedWider);
        await assertSnapshotOnDisk(
          reopenedFirst,
          firstSnapshot,
          `control offline reuse (${first})`,
        );
        await assertSnapshotOnDisk(
          reopenedSecond,
          secondSnapshot,
          `control offline reuse (${second})`,
        );
        await assertSnapshotOnDisk(
          reopenedWider,
          widerSnapshot,
          `control offline reuse (${wider})`,
        );
      });
    }
  }
});
