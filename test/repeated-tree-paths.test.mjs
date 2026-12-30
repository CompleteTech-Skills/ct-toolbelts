import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/skills";
const folder = "skills/example";

async function sandbox(t) {
  const dir = await mkdtemp(join(tmpdir(), "repeated-tree-paths-"));
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function listFiles(root) {
  const found = [];
  async function walk(dir) {
    for (const item of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, item.name);
      if (item.isDirectory()) await walk(path);
      else found.push(relative(root, path).split(sep).join("/"));
    }
  }
  await walk(root);
  return found.sort();
}

// Build raw Git objects independently of the cache. Only metadata for the
// selected folder and its ancestors is included in git.trees; the unrelated
// sibling tree is omitted.
function buildFixture({
  algorithm = "sha1",
  message = "first",
  betaGuideContents = "Shared guide bytes\n",
} = {}) {
  const trees = {};
  function objectId(type, body) {
    return createHash(algorithm)
      .update(Buffer.from(`${type} ${body.length}\0`))
      .update(body)
      .digest("hex");
  }
  function makeTree(items, { record = true } = {}) {
    const body = Buffer.concat(
      items.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    if (record) trees[id] = body.toString("base64");
    return id;
  }

  const file = (path, contents) => ({
    path,
    kind: "file",
    executable: false,
    bytes: Buffer.from(contents),
  });

  const skill = file("SKILL.md", "# Repeated tree skill\n");
  const sharedGuideBytes = Buffer.from("Shared guide bytes\n");
  const sharedNotesBytes = Buffer.from("Shared notes bytes\n");
  const betaGuideBytes = Buffer.from(betaGuideContents);

  const sharedGuideBlob = objectId("blob", sharedGuideBytes);
  const sharedNotesBlob = objectId("blob", sharedNotesBytes);
  const betaGuideBlob = objectId("blob", betaGuideBytes);

  const alphaTree = makeTree([
    ["100644", "guide.md", sharedGuideBlob],
    ["100644", "notes.txt", sharedNotesBlob],
  ]);
  const betaTree = makeTree([
    ["100644", "guide.md", betaGuideBlob],
    ["100644", "notes.txt", sharedNotesBlob],
  ]);
  // Third sibling shares the guide blob under a different filename.
  const gammaTree = makeTree([["100644", "handbook.md", sharedGuideBlob]]);

  const exampleTree = makeTree([
    ["100644", "SKILL.md", objectId("blob", skill.bytes)],
    ["40000", "alpha", alphaTree],
    ["40000", "beta", betaTree],
    ["40000", "gamma", gammaTree],
  ]);

  // Unrelated sibling outside the selected folder, never exported in git.trees.
  const unrelatedBlob = objectId("blob", Buffer.from("Outside folder bytes\n"));
  const unrelatedTree = makeTree([["100644", "outside.txt", unrelatedBlob]], {
    record: false,
  });

  const skillsTree = makeTree([
    ["40000", "example", exampleTree],
    ["40000", "unrelated", unrelatedTree],
  ]);
  const rootTree = makeTree([["40000", "skills", skillsTree]]);

  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );
  const commit = objectId("commit", commitBody);

  const entries = [
    skill,
    file("alpha/guide.md", sharedGuideBytes),
    file("alpha/notes.txt", sharedNotesBytes),
    file("beta/guide.md", betaGuideBytes),
    file("beta/notes.txt", sharedNotesBytes),
    file("gamma/handbook.md", sharedGuideBytes),
  ];

  return {
    snapshot: {
      repository,
      folder,
      commit,
      complete: true,
      git: { commit: commitBody.toString("base64"), trees },
      entries,
    },
    ids: {
      alphaTree,
      betaTree,
      gammaTree,
      sharedGuideBlob,
      unrelatedTree,
    },
    expected: new Map(entries.map((entry) => [entry.path, entry.bytes])),
  };
}

async function assertCachedMatches(result, expected) {
  const expectedPaths = [...expected.keys()].sort();
  assert.deepEqual(result.files, expectedPaths);
  assert.equal(new Set(result.files).size, expectedPaths.length);

  const onDisk = await listFiles(result.path);
  assert.deepEqual(onDisk, expectedPaths);
  assert.equal(new Set(onDisk).size, expectedPaths.length);

  assert.equal(
    onDisk.some(
      (path) => path.includes("unrelated") || path.includes("outside"),
    ),
    false,
  );
  assert.equal((await readdir(result.path)).includes("unrelated"), false);

  for (const [relPath, expectedBytes] of expected) {
    const actualBytes = await readFile(
      join(result.path, ...relPath.split("/")),
    );
    assert.deepEqual(
      actualBytes,
      expectedBytes,
      `bytes mismatch for ${relPath}`,
    );
  }
}

test("keeps identical subdirectories and shared blobs distinct through publish and offline reuse", async (t) => {
  for (const algorithm of ["sha1", "sha256"]) {
    await t.test(algorithm, async (t) => {
      const cacheRoot = await sandbox(t);
      const first = buildFixture({
        algorithm,
        message: "first commit with repeated tree",
      });
      const second = buildFixture({
        algorithm,
        message: "second commit changing only beta",
        betaGuideContents: "Updated beta guide bytes\n",
      });

      // Verify the fixture shape itself.
      assert.equal(first.ids.alphaTree, first.ids.betaTree);
      assert.notEqual(first.ids.gammaTree, first.ids.alphaTree);
      assert.equal(first.ids.unrelatedTree in first.snapshot.git.trees, false);

      assert.notEqual(second.snapshot.commit, first.snapshot.commit);
      assert.equal(second.ids.alphaTree, first.ids.alphaTree);
      assert.equal(second.ids.gammaTree, first.ids.gammaTree);
      assert.notEqual(second.ids.betaTree, first.ids.betaTree);
      assert.equal(
        second.ids.unrelatedTree in second.snapshot.git.trees,
        false,
      );

      let fixtureReads = 0;
      const snapshots = new Map([
        [first.snapshot.commit, first.snapshot],
        [second.snapshot.commit, second.snapshot],
      ]);
      const readFixture = async (identity) => {
        fixtureReads++;
        const snapshot = snapshots.get(identity.commit);
        assert.ok(snapshot, `unexpected commit ${identity.commit}`);
        return snapshot;
      };

      let offlineReads = 0;
      const offlineReader = async () => {
        offlineReads++;
        throw new Error("reader must not be called offline");
      };

      const publishedFirst = await cacheSkillFolder({
        repository,
        folder,
        commit: first.snapshot.commit,
        cacheRoot,
        readSnapshot: readFixture,
      });
      assert.equal(fixtureReads, 1);
      await assertCachedMatches(publishedFirst, first.expected);

      const reopenedFirst = await cacheSkillFolder({
        repository,
        folder,
        commit: first.snapshot.commit,
        cacheRoot,
        readSnapshot: offlineReader,
      });
      assert.equal(offlineReads, 0);
      assert.deepEqual(reopenedFirst, publishedFirst);
      await assertCachedMatches(reopenedFirst, first.expected);

      const publishedSecond = await cacheSkillFolder({
        repository,
        folder,
        commit: second.snapshot.commit,
        cacheRoot,
        readSnapshot: readFixture,
      });
      assert.equal(fixtureReads, 2);
      assert.notEqual(publishedSecond.path, publishedFirst.path);
      await assertCachedMatches(publishedSecond, second.expected);

      // Reopen both commits offline and confirm neither overwrote the other.
      const reopenedFirstAgain = await cacheSkillFolder({
        repository,
        folder,
        commit: first.snapshot.commit,
        cacheRoot,
        readSnapshot: offlineReader,
      });
      const reopenedSecond = await cacheSkillFolder({
        repository,
        folder,
        commit: second.snapshot.commit,
        cacheRoot,
        readSnapshot: offlineReader,
      });
      assert.equal(offlineReads, 0);
      assert.deepEqual(reopenedFirstAgain, publishedFirst);
      assert.deepEqual(reopenedSecond, publishedSecond);
      await assertCachedMatches(reopenedFirstAgain, first.expected);
      await assertCachedMatches(reopenedSecond, second.expected);
    });
  }
});
