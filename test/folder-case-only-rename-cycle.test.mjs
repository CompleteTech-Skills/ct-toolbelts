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
const folder = "skills/case-cycle-demo";
const sharedSkillBytes = Buffer.from(
  "---\nname: case-cycle-demo\ndescription: Synthetic skill for folder case rename cycle\n---\n# Case cycle demo\n",
);

async function sandbox(t) {
  const dir = await mkdtemp(join(tmpdir(), "folder-case-only-rename-cycle-"));
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function comparePaths(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function buildSnapshot(algorithm, message, files) {
  const trees = {};
  const objectId = (type, body) =>
    createHash(algorithm)
      .update(Buffer.from(`${type} ${body.length}\0`))
      .update(body)
      .digest("hex");

  const treeSortKey = (mode, name) => (mode === "40000" ? `${name}/` : name);
  const makeTree = (items) => {
    const sorted = [...items].sort(([modeA, nameA], [modeB, nameB]) => {
      const keyA = treeSortKey(modeA, nameA);
      const keyB = treeSortKey(modeB, nameB);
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

  const nested = new Map();
  for (const { path, bytes } of files) {
    const segments = path.split("/");
    let current = nested;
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

  const skillTree = writeTree(nested);
  let rootTree = skillTree;
  for (const segment of folder.split("/").reverse()) {
    rootTree = makeTree([["40000", segment, rootTree]]);
  }

  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );

  return {
    repository,
    folder,
    commit: objectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: files.map(({ path, bytes }) => ({
      path,
      kind: "file",
      executable: false,
      bytes,
    })),
  };
}

function buildFixtures(algorithm) {
  const skill = { path: "SKILL.md", bytes: sharedSkillBytes };

  const valid = [
    {
      label: "v1-lower-dir-lower-file",
      expectedDirs: ["references"],
      snapshot: buildSnapshot(algorithm, "v1: lowercase dir and file", [
        skill,
        {
          path: "references/guide.md",
          bytes: Buffer.from("v1: lowercase dir and lowercase file\n"),
        },
      ]),
    },
    {
      label: "v2-upper-dir-lower-file",
      expectedDirs: ["References"],
      snapshot: buildSnapshot(algorithm, "v2: rename containing directory", [
        skill,
        {
          path: "References/guide.md",
          bytes: Buffer.from("v2: capitalized dir and lowercase file\n"),
        },
      ]),
    },
    {
      label: "v3-upper-dir-upper-file",
      expectedDirs: ["References"],
      snapshot: buildSnapshot(algorithm, "v3: rename reference file", [
        skill,
        {
          path: "References/Guide.md",
          bytes: Buffer.from("v3: capitalized dir and capitalized file\n"),
        },
      ]),
    },
    {
      label: "v4-settled-lower-dir-lower-file",
      expectedDirs: ["references"],
      snapshot: buildSnapshot(algorithm, "v4: settle on lowercase spelling", [
        skill,
        {
          path: "references/guide.md",
          bytes: Buffer.from("v4: settled spelling after rename cycle\n"),
        },
        {
          path: "references/lower-only.md",
          bytes: Buffer.from("v4: retained lowercase child\n"),
        },
      ]),
    },
    {
      label: "control-distinct-parents",
      expectedDirs: ["archives", "references"],
      snapshot: buildSnapshot(
        algorithm,
        "control: distinct parent names with differing child case",
        [
          skill,
          {
            path: "references/guide.md",
            bytes: Buffer.from("control: lowercase child under references\n"),
          },
          {
            path: "archives/Guide.md",
            bytes: Buffer.from("control: capitalized child under archives\n"),
          },
          {
            path: "archives/archive-only.md",
            bytes: Buffer.from("control: distinct child under archives\n"),
          },
        ],
      ),
    },
  ];

  const invalid = [
    {
      label: "invalid-coexisting-directories",
      snapshot: buildSnapshot(
        algorithm,
        "invalid intermediate: colliding directories with distinct children",
        [
          skill,
          {
            path: "references/guide.md",
            bytes: Buffer.from("intermediate: lowercase dir guide\n"),
          },
          {
            path: "references/lower-only.md",
            bytes: Buffer.from("intermediate: only under lowercase dir\n"),
          },
          {
            path: "References/Guide.md",
            bytes: Buffer.from("intermediate: capitalized dir Guide\n"),
          },
          {
            path: "References/upper-only.md",
            bytes: Buffer.from("intermediate: only under capitalized dir\n"),
          },
        ],
      ),
    },
    {
      label: "invalid-coexisting-files",
      snapshot: buildSnapshot(
        algorithm,
        "invalid intermediate: colliding files in same directory",
        [
          skill,
          {
            path: "references/guide.md",
            bytes: Buffer.from("intermediate: lowercase file\n"),
          },
          {
            path: "references/Guide.md",
            bytes: Buffer.from("intermediate: capitalized file\n"),
          },
        ],
      ),
    },
  ];

  return { valid, invalid };
}

async function readInventoryAndBytes(root) {
  const dirs = [];
  const files = {};

  const walk = async (prefix) => {
    const dirPath = prefix ? join(root, ...prefix.split("/")) : root;
    const entries = await readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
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
  };

  await walk("");
  dirs.sort(comparePaths);
  return { dirs, files };
}

function expectedBytesMap(snapshot) {
  const entries = [...snapshot.entries].sort((a, b) =>
    comparePaths(a.path, b.path),
  );
  return Object.fromEntries(entries.map(({ path, bytes }) => [path, bytes]));
}

async function assertFixtureAtPath(cachedPath, fixture) {
  const expectedFiles = expectedBytesMap(fixture.snapshot);
  const actual = await readInventoryAndBytes(cachedPath);
  assert.deepEqual(actual.dirs, fixture.expectedDirs, fixture.label);
  assert.deepEqual(
    Object.keys(actual.files).sort(comparePaths),
    Object.keys(expectedFiles),
    fixture.label,
  );
  assert.deepEqual(actual.files, expectedFiles, fixture.label);
  assert.deepEqual(actual.files["SKILL.md"], sharedSkillBytes, fixture.label);
}

async function readCacheRootEntries(cacheRoot) {
  try {
    return (await readdir(cacheRoot)).sort(comparePaths);
  } catch (error) {
    if (error && typeof error === "object" && error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

test("case-only rename cycle allows cross-commit changes and refuses intra-snapshot collisions", async (t) => {
  for (const algorithm of ["sha1", "sha256"]) {
    for (const order of ["forward", "reverse"]) {
      await t.test(`${algorithm}-${order}`, async (t) => {
        const base = await sandbox(t);
        const cacheRoot = join(base, "cache");
        const { valid, invalid } = buildFixtures(algorithm);

        assert.equal(
          new Set([...valid, ...invalid].map((f) => f.snapshot.commit)).size,
          valid.length + invalid.length,
          "every fixture commit must have a distinct id",
        );

        // Refusing invalid intermediate snapshots on an empty cache must not
        // create the cache root or publish anything.
        for (const bad of invalid) {
          let reads = 0;
          await assert.rejects(
            cacheSkillFolder({
              repository,
              folder,
              commit: bad.snapshot.commit,
              cacheRoot,
              readSnapshot: async (identity) => {
                reads++;
                assert.deepEqual(identity, {
                  repository,
                  folder,
                  commit: bad.snapshot.commit,
                });
                return bad.snapshot;
              },
            }),
            /Duplicate portable snapshot path/,
            bad.label,
          );
          assert.equal(reads, 1, bad.label);
          await assert.rejects(
            lstat(cacheRoot),
            { code: "ENOENT" },
            `cache root must not be created for refused ${bad.label}`,
          );
        }

        // Fill valid commits in the chosen order under one cache root.
        const fillOrder = order === "forward" ? valid : [...valid].reverse();
        const saved = new Map();

        for (const fixture of fillOrder) {
          let reads = 0;
          const result = await cacheSkillFolder({
            repository,
            folder,
            commit: fixture.snapshot.commit,
            cacheRoot,
            readSnapshot: async (identity) => {
              reads++;
              assert.deepEqual(identity, {
                repository,
                folder,
                commit: fixture.snapshot.commit,
              });
              return fixture.snapshot;
            },
          });
          assert.equal(reads, 1, fixture.label);
          assert.deepEqual(
            result.files,
            Object.keys(expectedBytesMap(fixture.snapshot)),
            fixture.label,
          );
          saved.set(fixture.label, result);
          await assertFixtureAtPath(result.path, fixture);
        }

        assert.equal(
          new Set([...saved.values()].map((entry) => entry.path)).size,
          valid.length,
          "each valid commit must occupy its own cache path",
        );

        // Refusing invalid intermediate snapshots after valid publications must
        // leave the cache root entries untouched and older versions intact.
        const entriesBeforeRefusal = await readCacheRootEntries(cacheRoot);
        assert.ok(entriesBeforeRefusal && entriesBeforeRefusal.length > 0);

        for (const bad of invalid) {
          let reads = 0;
          await assert.rejects(
            cacheSkillFolder({
              repository,
              folder,
              commit: bad.snapshot.commit,
              cacheRoot,
              readSnapshot: async () => {
                reads++;
                return bad.snapshot;
              },
            }),
            /Duplicate portable snapshot path/,
            bad.label,
          );
          assert.equal(reads, 1, bad.label);
          assert.deepEqual(
            await readCacheRootEntries(cacheRoot),
            entriesBeforeRefusal,
            `refused ${bad.label} must not mutate cache root`,
          );
        }

        // Replay every valid version offline in both forward and reverse order.
        let offlineReads = 0;
        const offlineReader = async () => {
          offlineReads++;
          throw new Error("reader must not be called during offline replay");
        };

        for (const fixture of [...valid, ...[...valid].reverse()]) {
          const original = saved.get(fixture.label);
          const replayed = await cacheSkillFolder({
            repository,
            folder,
            commit: fixture.snapshot.commit,
            cacheRoot,
            readSnapshot: offlineReader,
          });
          assert.deepEqual(replayed, original, fixture.label);
          await assertFixtureAtPath(replayed.path, fixture);
        }

        assert.equal(offlineReads, 0);
      });
    }
  }
});
