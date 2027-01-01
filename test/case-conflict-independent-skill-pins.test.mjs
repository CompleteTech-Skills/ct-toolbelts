import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import { createCoalescedSnapshotReader } from "../packages/core/src/folder-snapshot-coalescing.ts";

const repository = "example-org/independent-case-pins";
const folder = "skills/portable-check";

function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function comparePaths(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function makeSnapshot(files, message) {
  const trees = {};
  const objectId = (type, bytes) =>
    createHash("sha1")
      .update(Buffer.from(`${type} ${bytes.length}\0`))
      .update(bytes)
      .digest("hex");

  const makeTree = (items) => {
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

  const root = new Map();
  for (const [path, source] of Object.entries(files)) {
    const bytes = Buffer.from(source);
    const segments = path.split("/");
    let parent = root;
    for (const segment of segments.slice(0, -1)) {
      if (!parent.has(segment)) parent.set(segment, new Map());
      parent = parent.get(segment);
    }
    parent.set(segments.at(-1), { id: objectId("blob", bytes) });
  }

  const encodeTree = (entries) =>
    makeTree(
      [...entries].map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, encodeTree(value)]
          : ["100644", name, value.id],
      ),
    );

  let treeId = encodeTree(root);
  for (const segment of folder.split("/").reverse()) {
    treeId = makeTree([["40000", segment, treeId]]);
  }

  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${treeId}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );

  return {
    repository,
    folder,
    commit: objectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: Object.entries(files).map(([path, source]) => ({
      path,
      kind: "file",
      executable: false,
      bytes: new Uint8Array(Buffer.from(source)),
    })),
  };
}

function cacheKey(identity) {
  return createHash("sha256")
    .update(
      JSON.stringify([identity.repository, identity.folder, identity.commit]),
    )
    .digest("hex");
}

async function withCacheRoot(t) {
  const dir = await mkdtemp(join(tmpdir(), "case-conflict-independent-"));
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function readInventoryAndBytes(root) {
  const dirs = [];
  const files = {};

  async function walk(prefix) {
    const current = prefix ? join(root, ...prefix.split("/")) : root;
    for (const entry of await readdir(current, { withFileTypes: true })) {
      assert.equal(
        entry.isSymbolicLink(),
        false,
        `unexpected symlink at ${prefix ? `${prefix}/` : ""}${entry.name}`,
      );
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        dirs.push(rel);
        await walk(rel);
      } else {
        assert.equal(entry.isFile(), true, `unexpected entry type at ${rel}`);
        files[rel] = await readFile(join(root, ...rel.split("/")));
      }
    }
  }

  await walk("");
  dirs.sort(comparePaths);
  return { dirs, files };
}

async function assertCachedMatchesSnapshot(
  cached,
  snapshot,
  expectedDirs,
  label,
) {
  const expectedFiles = Object.fromEntries(
    [...snapshot.entries]
      .sort((a, b) => comparePaths(a.path, b.path))
      .map(({ path, bytes }) => [path, Buffer.from(bytes)]),
  );
  const expectedPaths = Object.keys(expectedFiles);

  assert.deepEqual(
    cached.identity,
    { repository, folder, commit: snapshot.commit },
    `${label}: identity`,
  );
  assert.deepEqual(cached.files, expectedPaths, `${label}: listed files`);

  const actual = await readInventoryAndBytes(cached.path);
  assert.deepEqual(
    actual.dirs,
    [...expectedDirs].sort(comparePaths),
    `${label}: directories`,
  );
  assert.deepEqual(
    Object.keys(actual.files).sort(comparePaths),
    expectedPaths,
    `${label}: stored files`,
  );
  assert.deepEqual(actual.files, expectedFiles, `${label}: stored bytes`);
}

function makeGatedReader(snapshot) {
  const started = deferred();
  const release = deferred();
  let reads = 0;
  const coalesced = createCoalescedSnapshotReader(async (identity) => {
    reads += 1;
    assert.deepEqual(identity, {
      repository,
      folder,
      commit: snapshot.commit,
    });
    started.resolve();
    await release.promise;
    return snapshot;
  });
  return {
    started,
    release,
    getReads: () => reads,
    read: coalesced,
  };
}

const scenarios = [
  {
    name: "top-level companion files",
    cleanFiles: {
      "SKILL.md": "# Portable Check\n",
      "notes.md": "clean sibling lowercase notes\n",
    },
    cleanDirs: [],
    conflictFiles: {
      "SKILL.md": "# Portable Check (conflict)\n",
      "notes.md": "conflicting lowercase notes\n",
      "Notes.md": "conflicting uppercase notes\n",
    },
    correctedFiles: {
      "SKILL.md": "# Portable Check (corrected)\n",
      "Notes.md": "corrected uppercase notes only\n",
    },
    correctedDirs: [],
  },
  {
    name: "nested directory spelling",
    cleanFiles: {
      "SKILL.md": "# Portable Check Nested\n",
      "docs/guide.md": "clean nested guide\n",
      "docs/ref/item.md": "clean lowercase nested item\n",
    },
    cleanDirs: ["docs", "docs/ref"],
    conflictFiles: {
      "SKILL.md": "# Portable Check Nested (conflict)\n",
      "docs/ref/item.md": "conflicting lowercase nested item\n",
      "docs/Ref/item.md": "conflicting uppercase nested item\n",
    },
    correctedFiles: {
      "SKILL.md": "# Portable Check Nested (corrected)\n",
      "docs/Ref/item.md": "corrected uppercase nested item only\n",
    },
    correctedDirs: ["docs", "docs/Ref"],
  },
];

for (const scenario of scenarios) {
  for (const order of ["conflict-first", "clean-first"]) {
    test(`${scenario.name}: concurrent publication (${order}) keeps clean sibling offline and publishes corrected pin`, async (t) => {
      const root = await withCacheRoot(t);
      const clean = makeSnapshot(
        scenario.cleanFiles,
        `${scenario.name}: clean sibling`,
      );
      const conflict = makeSnapshot(
        scenario.conflictFiles,
        `${scenario.name}: case collision`,
      );
      const corrected = makeSnapshot(
        scenario.correctedFiles,
        `${scenario.name}: corrected alternate spelling`,
      );

      assert.equal(
        new Set([clean.commit, conflict.commit, corrected.commit]).size,
        3,
        "all three fixture commits must be distinct",
      );

      const cleanGate = makeGatedReader(clean);
      const conflictGate = makeGatedReader(conflict);
      const cleanJoined = [deferred(), deferred()];
      const conflictJoined = [deferred(), deferred()];

      const cleanCalls = cleanJoined.map((joined) =>
        cacheSkillFolder({
          repository,
          folder,
          commit: clean.commit,
          cacheRoot: root,
          readSnapshot: (identity) => {
            joined.resolve();
            return cleanGate.read(identity);
          },
        }),
      );
      const conflictCalls = conflictJoined.map((joined) =>
        cacheSkillFolder({
          repository,
          folder,
          commit: conflict.commit,
          cacheRoot: root,
          readSnapshot: (identity) => {
            joined.resolve();
            return conflictGate.read(identity);
          },
        }),
      );

      await Promise.all([
        cleanGate.started.promise,
        conflictGate.started.promise,
        ...cleanJoined.map((item) => item.promise),
        ...conflictJoined.map((item) => item.promise),
      ]);
      assert.equal(cleanGate.getReads(), 1);
      assert.equal(conflictGate.getReads(), 1);

      let cleanResults;
      if (order === "conflict-first") {
        conflictGate.release.resolve();
        await Promise.all(
          conflictCalls.map((call) =>
            assert.rejects(call, /Duplicate portable snapshot path/),
          ),
        );
        assert.deepEqual(
          await readdir(root),
          [],
          "rejected conflict must not leave staged or published entries",
        );

        cleanGate.release.resolve();
        cleanResults = await Promise.all(cleanCalls);
      } else {
        cleanGate.release.resolve();
        cleanResults = await Promise.all(cleanCalls);
        const rootAfterClean = (await readdir(root)).sort(comparePaths);
        assert.equal(rootAfterClean.length, 2);

        conflictGate.release.resolve();
        await Promise.all(
          conflictCalls.map((call) =>
            assert.rejects(call, /Duplicate portable snapshot path/),
          ),
        );
        assert.deepEqual(
          (await readdir(root)).sort(comparePaths),
          rootAfterClean,
          "rejected conflict must leave clean cache entries unchanged",
        );
      }

      assert.deepEqual(cleanResults[1], cleanResults[0]);
      await assertCachedMatchesSnapshot(
        cleanResults[0],
        clean,
        scenario.cleanDirs,
        "clean online result",
      );

      // Verify only the clean slot exists (no conflict slot or leftover temp dir).
      const cleanSlot = cacheKey(cleanResults[0].identity);
      const conflictSlot = cacheKey({
        repository,
        folder,
        commit: conflict.commit,
      });
      assert.notEqual(cleanSlot, conflictSlot);
      const entriesAfterRace = (await readdir(root)).sort(comparePaths);
      assert.equal(entriesAfterRace.length, 2);
      assert.ok(entriesAfterRace.includes(cleanSlot));
      assert.ok(!entriesAfterRace.includes(conflictSlot));

      // Conflicting commit must miss offline with no partial hit.
      let offlineConflictReads = 0;
      await assert.rejects(
        cacheSkillFolder({
          repository,
          folder,
          commit: conflict.commit,
          cacheRoot: root,
          readSnapshot: async () => {
            offlineConflictReads += 1;
            throw new Error("offline: conflict commit unavailable");
          },
        }),
        /offline: conflict commit unavailable/,
      );
      assert.equal(offlineConflictReads, 1);

      // Clean sibling must reopen offline without calling the reader.
      const offlineClean = await cacheSkillFolder({
        repository,
        folder,
        commit: clean.commit,
        cacheRoot: root,
        readSnapshot: async () => {
          assert.fail("clean sibling must reopen offline");
        },
      });
      assert.deepEqual(offlineClean, cleanResults[0]);
      await assertCachedMatchesSnapshot(
        offlineClean,
        clean,
        scenario.cleanDirs,
        "clean offline reopen",
      );

      // Corrected snapshot under a new commit publishes only its own bytes.
      const cachedCorrected = await cacheSkillFolder({
        repository,
        folder,
        commit: corrected.commit,
        cacheRoot: root,
        readSnapshot: async (identity) => {
          assert.deepEqual(identity, {
            repository,
            folder,
            commit: corrected.commit,
          });
          return corrected;
        },
      });
      assert.notEqual(cachedCorrected.path, cleanResults[0].path);
      await assertCachedMatchesSnapshot(
        cachedCorrected,
        corrected,
        scenario.correctedDirs,
        "corrected online result",
      );

      // Both valid commits reopen offline with their own distinct bytes.
      const reopenedClean = await cacheSkillFolder({
        repository,
        folder,
        commit: clean.commit,
        cacheRoot: root,
        readSnapshot: async () => {
          assert.fail("clean sibling must stay offline after correction");
        },
      });
      const reopenedCorrected = await cacheSkillFolder({
        repository,
        folder,
        commit: corrected.commit,
        cacheRoot: root,
        readSnapshot: async () => {
          assert.fail("corrected pin must reopen offline");
        },
      });
      assert.deepEqual(reopenedClean, cleanResults[0]);
      assert.deepEqual(reopenedCorrected, cachedCorrected);
      await assertCachedMatchesSnapshot(
        reopenedClean,
        clean,
        scenario.cleanDirs,
        "clean final offline reopen",
      );
      await assertCachedMatchesSnapshot(
        reopenedCorrected,
        corrected,
        scenario.correctedDirs,
        "corrected final offline reopen",
      );
    });
  }
}
