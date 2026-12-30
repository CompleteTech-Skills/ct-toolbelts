import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/order-skills";
const folder = "skills/ordered-doc";

function comparePaths(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function toPosixRelative(root, target) {
  const rel = relative(root, target);
  return sep === "/" ? rel : rel.split(sep).join("/");
}

async function sandbox(t) {
  const raw = await mkdtemp(join(tmpdir(), "cache-snapshot-order-"));
  const root = await realpath(raw);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function hashObject(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function buildFixture() {
  const trees = {};
  const expectedFiles = new Map();
  const expectedDirs = [];
  const entries = [];
  const gitTraversalOrder = [];

  function makeTree(items) {
    const body = Buffer.concat(
      items.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = hashObject("tree", body);
    trees[id] = body.toString("base64");
    return id;
  }

  function addFile(path, contents, executable = false) {
    const bytes = Buffer.from(contents);
    expectedFiles.set(path, Buffer.from(bytes));
    entries.push({ path, kind: "file", executable, bytes });
    return hashObject("blob", bytes);
  }

  // Build nested documentation, empty directories, and names whose Git tree
  // traversal order differs from a flat path sort ("-" < "." < "/").
  const skillBlob = addFile("SKILL.md", "# Ordered Doc Skill\n");
  const docsOverviewBlob = addFile("docs/overview.md", "Overview text.\n");
  const docsDetailsBlob = addFile(
    "docs/guide/details.md",
    "Nested guide details.\r\n",
  );
  const alphaBlob = addFile("alpha.md", "Top-level alpha dot.\n");
  const alphaDashBlob = addFile("alpha-extra.md", "Top-level alpha dash.\n");
  const alphaNestedBlob = addFile("alpha/nested.md", "Inside alpha folder.\n");
  const scriptBlob = addFile("scripts/noop.txt", "never executed\n", true);
  const zetaBlob = addFile("zeta.md", "Last top-level file.\n");

  const emptyId = makeTree([]);
  const docsEmptyId = makeTree([]);
  const docsGuideId = makeTree([["100644", "details.md", docsDetailsBlob]]);
  const docsId = makeTree([
    ["40000", "empty-nested", docsEmptyId],
    ["40000", "guide", docsGuideId],
    ["100644", "overview.md", docsOverviewBlob],
  ]);
  const alphaDirId = makeTree([["100644", "nested.md", alphaNestedBlob]]);
  const scriptsId = makeTree([["100755", "noop.txt", scriptBlob]]);

  // Deliberately place entries in Git tree order where "alpha" precedes
  // "alpha-extra.md" and "alpha.md", and "docs" precedes "SKILL.md".
  const skillTreeId = makeTree([
    ["100644", "SKILL.md", skillBlob],
    ["40000", "alpha", alphaDirId],
    ["100644", "alpha-extra.md", alphaDashBlob],
    ["100644", "alpha.md", alphaBlob],
    ["40000", "docs", docsId],
    ["40000", "empty", emptyId],
    ["40000", "scripts", scriptsId],
    ["100644", "zeta.md", zetaBlob],
  ]);

  const skillsParentId = makeTree([["40000", "ordered-doc", skillTreeId]]);
  const rootTreeId = makeTree([["40000", "skills", skillsParentId]]);

  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTreeId}\nauthor ${author}\ncommitter ${author}\n\nsynthetic order fixture\n`,
  );
  const commit = hashObject("commit", commitBody);

  // Independently traverse the encoded Git trees using a LIFO stack so we can
  // confirm Git traversal order differs from flat path sort.
  const pending = [{ id: skillTreeId, prefix: "" }];
  while (pending.length) {
    const current = pending.pop();
    const raw = Buffer.from(trees[current.id], "base64");
    for (let offset = 0; offset < raw.length;) {
      const end = raw.indexOf(0, offset);
      const next = end + 1 + 20;
      const field = raw.toString("utf8", offset, end);
      const space = field.indexOf(" ");
      const mode = field.slice(0, space);
      const name = field.slice(space + 1);
      const id = raw.toString("hex", end + 1, next);
      offset = next;
      const path = current.prefix + name;
      if (mode === "40000") {
        expectedDirs.push(path);
        pending.push({ id, prefix: `${path}/` });
      } else {
        gitTraversalOrder.push(path);
      }
    }
  }

  return {
    identity: { repository, folder, commit },
    git: { commit: commitBody.toString("base64"), trees },
    entries,
    expectedFiles,
    expectedDirs: expectedDirs.sort(comparePaths),
    gitTraversalOrder,
  };
}

function interleave(items) {
  const evens = [];
  const odds = [];
  for (let i = 0; i < items.length; i++) {
    if (i % 2 === 0) evens.push(items[i]);
    else odds.push(items[i]);
  }
  return [...evens, ...odds];
}

function cloneSnapshot(fixture, orderedEntries) {
  return {
    repository: fixture.identity.repository,
    folder: fixture.identity.folder,
    commit: fixture.identity.commit,
    complete: true,
    git: {
      commit: fixture.git.commit,
      trees: { ...fixture.git.trees },
    },
    entries: orderedEntries.map((entry) => ({
      path: entry.path,
      kind: entry.kind,
      executable: entry.executable,
      bytes: new Uint8Array(entry.bytes),
    })),
  };
}

async function readStoredInventory(root) {
  const files = new Map();
  const dirs = [];
  async function visit(dir) {
    for (const item of await readdir(dir, { withFileTypes: true })) {
      assert.equal(
        item.isSymbolicLink(),
        false,
        `unexpected symlink: ${item.name}`,
      );
      const fullPath = join(dir, item.name);
      const rel = toPosixRelative(root, fullPath);
      if (item.isDirectory()) {
        dirs.push(rel);
        await visit(fullPath);
      } else if (item.isFile()) {
        files.set(rel, await readFile(fullPath));
      } else {
        assert.fail(`unexpected entry type at ${rel}`);
      }
    }
  }
  await visit(root);
  return { files, dirs: dirs.sort(comparePaths) };
}

test("reuses pinned folder across differently ordered snapshot enumerations", async (t) => {
  const fixture = buildFixture();
  const flatSortedPaths = [...fixture.expectedFiles.keys()].sort(comparePaths);
  assert.notDeepEqual(fixture.gitTraversalOrder, flatSortedPaths);
  assert.deepEqual(
    new Set(fixture.gitTraversalOrder),
    new Set(flatSortedPaths),
  );

  const forward = [...fixture.entries];
  const reversed = [...fixture.entries].reverse();
  const interleaved = interleave(fixture.entries);

  const orderings = [
    ["forward", forward],
    ["reversed", reversed],
    ["interleaved", interleaved],
  ];
  const orderSignatures = new Set(
    orderings.map(([, items]) => items.map((e) => e.path).join("\n")),
  );
  assert.equal(orderSignatures.size, orderings.length);

  for (const [label, orderedEntries] of orderings) {
    await t.test(`${label} entry enumeration`, async (st) => {
      const cacheRoot = await sandbox(st);
      const snapshot = cloneSnapshot(fixture, orderedEntries);
      let readCalls = 0;

      const first = await cacheSkillFolder({
        ...fixture.identity,
        cacheRoot,
        readSnapshot: async () => {
          readCalls += 1;
          return snapshot;
        },
      });
      assert.equal(readCalls, 1);

      assert.equal(first.files.length, fixture.expectedFiles.size);
      assert.deepEqual(new Set(first.files), new Set(flatSortedPaths));
      assert.deepEqual(first.identity, fixture.identity);

      const stored = await readStoredInventory(first.path);
      assert.deepEqual(stored.dirs, fixture.expectedDirs);
      assert.deepEqual(
        new Set(stored.files.keys()),
        new Set(fixture.expectedFiles.keys()),
      );
      for (const [relPath, expectedBytes] of fixture.expectedFiles) {
        const actualBytes = stored.files.get(relPath);
        assert.ok(actualBytes, `missing stored file: ${relPath}`);
        assert.equal(
          Buffer.compare(Buffer.from(actualBytes), expectedBytes),
          0,
          `byte mismatch for ${relPath}`,
        );
      }

      assert.deepEqual(await readdir(join(first.path, "empty")), []);
      assert.deepEqual(
        await readdir(join(first.path, "docs", "empty-nested")),
        [],
      );

      const offlineReader = async () => {
        assert.fail("offline reopen must not call readSnapshot");
      };

      const second = await cacheSkillFolder({
        ...fixture.identity,
        cacheRoot,
        readSnapshot: offlineReader,
      });
      assert.equal(second.path, first.path);
      assert.deepEqual(new Set(second.files), new Set(flatSortedPaths));
      assert.deepEqual(second.identity, fixture.identity);

      // Mutate returned file list and snapshot bytes to verify isolation.
      first.files.push("tampered.md");
      first.files.reverse();
      second.files.splice(0, second.files.length, "replaced.md");
      snapshot.entries.length = 0;

      const third = await cacheSkillFolder({
        ...fixture.identity,
        cacheRoot,
        readSnapshot: offlineReader,
      });
      assert.equal(third.path, first.path);
      assert.equal(third.files.length, fixture.expectedFiles.size);
      assert.deepEqual(new Set(third.files), new Set(flatSortedPaths));
      assert.deepEqual(third.files, flatSortedPaths);
      assert.deepEqual(third.identity, fixture.identity);
    });
  }
});
