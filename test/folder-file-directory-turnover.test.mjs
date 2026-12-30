import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/skills";
const folder = "skills/layout-demo";

const sharedSkillBytes = Buffer.from(
  "---\nname: layout-demo\ndescription: Synthetic skill with changing layout\n---\n# Layout demo\n",
);
const sharedSiblingBytes = Buffer.from("Unchanged sibling reference\n");

async function sandbox(t) {
  const dir = await mkdtemp(join(tmpdir(), "folder-layout-changes-"));
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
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

function buildRevisions(algorithm) {
  const unchanged = [
    { path: "SKILL.md", bytes: sharedSkillBytes },
    { path: "references/sibling.md", bytes: sharedSiblingBytes },
  ];

  const fileFirst = buildSnapshot(algorithm, "revision 1: notes is a file", [
    ...unchanged,
    { path: "notes", bytes: Buffer.from("notes as a file in revision 1\n") },
  ]);
  const asDirectory = buildSnapshot(
    algorithm,
    "revision 2: notes is a directory with two files",
    [
      ...unchanged,
      {
        path: "notes/part-a.md",
        bytes: Buffer.from("notes part A in revision 2\n"),
      },
      {
        path: "notes/part-b.md",
        bytes: Buffer.from("notes part B in revision 2\n"),
      },
    ],
  );
  const fileAgain = buildSnapshot(
    algorithm,
    "revision 3: notes is a file again",
    [
      ...unchanged,
      {
        path: "notes",
        bytes: Buffer.from("notes as a file again in revision 3\n"),
      },
      { path: "empty.txt", bytes: Buffer.alloc(0) },
    ],
  );

  return [
    { label: "file-first", snapshot: fileFirst, expectedDirs: ["references"] },
    {
      label: "directory",
      snapshot: asDirectory,
      expectedDirs: ["notes", "references"],
    },
    { label: "file-again", snapshot: fileAgain, expectedDirs: ["references"] },
  ];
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
  dirs.sort();
  return { dirs, files };
}

function expectedBytesMap(snapshot) {
  const entries = [...snapshot.entries].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
  return Object.fromEntries(entries.map(({ path, bytes }) => [path, bytes]));
}

async function assertRevisionAtPath(cachedPath, revision) {
  const expectedFiles = expectedBytesMap(revision.snapshot);
  const actual = await readInventoryAndBytes(cachedPath);
  assert.deepEqual(actual.dirs, revision.expectedDirs, revision.label);
  assert.deepEqual(
    Object.keys(actual.files).sort(),
    Object.keys(expectedFiles),
    revision.label,
  );
  assert.deepEqual(actual.files, expectedFiles, revision.label);
  assert.deepEqual(actual.files["SKILL.md"], sharedSkillBytes, revision.label);
  assert.deepEqual(
    actual.files["references/sibling.md"],
    sharedSiblingBytes,
    revision.label,
  );
}

test("offline reopen preserves file-directory-file turnover and empty files", async (t) => {
  for (const algorithm of ["sha1", "sha256"]) {
    await t.test(algorithm, async (t) => {
      const cacheRoot = await sandbox(t);
      const revisions = buildRevisions(algorithm);
      const [fileFirst, asDirectory, fileAgain] = revisions;

      assert.equal(
        new Set(revisions.map((r) => r.snapshot.commit)).size,
        3,
        "all revisions must have distinct commit IDs",
      );

      // Fill out of chronological order: directory, file-again, file-first.
      const fillOrder = [asDirectory, fileAgain, fileFirst];
      const originalResults = new Map();

      for (const revision of fillOrder) {
        let reads = 0;
        const result = await cacheSkillFolder({
          repository,
          folder,
          commit: revision.snapshot.commit,
          cacheRoot,
          readSnapshot: async (identity) => {
            reads++;
            assert.deepEqual(identity, {
              repository,
              folder,
              commit: revision.snapshot.commit,
            });
            return revision.snapshot;
          },
        });
        assert.equal(reads, 1, revision.label);
        assert.deepEqual(
          result.files,
          Object.keys(expectedBytesMap(revision.snapshot)),
          revision.label,
        );
        originalResults.set(revision.label, result);

        // Verify the newly filled revision and every previously returned location.
        for (const [label, saved] of originalResults) {
          const savedRevision = revisions.find((r) => r.label === label);
          await assertRevisionAtPath(saved.path, savedRevision);
        }
      }

      assert.equal(
        new Set([...originalResults.values()].map((r) => r.path)).size,
        3,
        "each revision must keep a distinct cache path",
      );

      // Revisit every revision in both chronological and reverse order offline.
      let offlineCalls = 0;
      const failOnAnyCall = async () => {
        offlineCalls++;
        throw new Error("reader must not be called for cached revision");
      };

      for (const revision of [...revisions, ...[...revisions].reverse()]) {
        const original = originalResults.get(revision.label);
        const revisited = await cacheSkillFolder({
          repository,
          folder,
          commit: revision.snapshot.commit,
          cacheRoot,
          readSnapshot: failOnAnyCall,
        });
        assert.deepEqual(revisited, original, revision.label);
        await assertRevisionAtPath(revisited.path, revision);
        await assertRevisionAtPath(original.path, revision);
      }

      assert.equal(offlineCalls, 0);
    });
  }
});
