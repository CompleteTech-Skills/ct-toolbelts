import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/historical-subsets";
const FOLDERS = ["skills/alpha", "skills/beta", "skills/gamma"];

async function sandbox(t) {
  const dir = await mkdtemp(join(tmpdir(), "folder-offline-subsets-"));
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function listFiles(root) {
  const found = [];
  async function walk(dir) {
    for (const item of await readdir(dir, { withFileTypes: true })) {
      const target = join(dir, item.name);
      if (item.isDirectory()) await walk(target);
      else found.push(relative(root, target).split(sep).join("/"));
    }
  }
  await walk(root);
  return found.sort();
}

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function encodeTree(entries) {
  const sorted = [...entries].sort((a, b) => {
    const keyA = a.mode === "40000" ? `${a.name}/` : a.name;
    const keyB = b.mode === "40000" ? `${b.name}/` : b.name;
    return keyA < keyB ? -1 : keyA > keyB ? 1 : 0;
  });
  const body = Buffer.concat(
    sorted.flatMap((entry) => [
      Buffer.from(`${entry.mode} ${entry.name}\0`),
      Buffer.from(entry.id, "hex"),
    ]),
  );
  return { id: objectId("tree", body), body };
}

function buildFolderTrees(fileMap, store) {
  const treeNode = new Map();
  for (const [path, bytes] of fileMap) {
    const segments = path.split("/");
    let current = treeNode;
    for (const segment of segments.slice(0, -1)) {
      if (!current.has(segment)) current.set(segment, new Map());
      current = current.get(segment);
    }
    current.set(segments.at(-1), bytes);
  }

  function writeNode(node) {
    const entries = [];
    for (const [name, value] of node) {
      if (value instanceof Map) {
        entries.push({ mode: "40000", name, id: writeNode(value) });
      } else {
        entries.push({ mode: "100644", name, id: objectId("blob", value) });
      }
    }
    const { id, body } = encodeTree(entries);
    store[id] = body.toString("base64");
    return id;
  }

  return writeNode(treeNode);
}

function buildHistory() {
  const specs = [
    {
      label: "c1",
      skills: {
        "skills/alpha": {
          "SKILL.md": "# alpha\n",
          "references/shared.md": "identical-shared-bytes\n",
          "notes/alpha.md": "alpha at c1\n",
        },
        "skills/beta": {
          "SKILL.md": "# beta\n",
          "references/shared.md": "identical-shared-bytes\n",
          "notes/beta.md": "beta at c1\n",
        },
        "skills/gamma": {
          "SKILL.md": "# gamma\n",
          "references/shared.md": "identical-shared-bytes\n",
          "notes/gamma.md": "gamma at c1\n",
        },
      },
    },
    {
      label: "c2",
      skills: {
        "skills/alpha": {
          "SKILL.md": "# alpha\n",
          "references/shared.md": "identical-shared-bytes\n",
          "notes/alpha.md": "alpha at c1\n",
        },
        "skills/beta": {
          "SKILL.md": "# beta\n",
          "references/shared.md": "identical-shared-bytes\n",
          "notes/beta.md": "beta at c2\n",
        },
        "skills/gamma": {
          "SKILL.md": "# gamma\n",
          "references/shared.md": "identical-shared-bytes\n",
          "notes/gamma.md": "gamma at c2\n",
        },
      },
    },
    {
      label: "c3",
      skills: {
        "skills/alpha": {
          "SKILL.md": "# alpha\n",
          "references/shared.md": "identical-shared-bytes\n",
          "notes/alpha.md": "alpha at c3\n",
          "assets/extra.txt": "alpha extra c3\n",
        },
        "skills/beta": {
          "SKILL.md": "# beta\n",
          "references/shared.md": "identical-shared-bytes\n",
          "notes/beta.md": "beta at c2\n",
        },
        "skills/gamma": {
          "SKILL.md": "# gamma\n",
          "references/shared.md": "identical-shared-bytes\n",
          "notes/gamma.md": "gamma at c3\n",
        },
      },
    },
    {
      label: "c4",
      skills: {
        "skills/alpha": {
          "SKILL.md": "# alpha\n",
          "references/shared.md": "identical-shared-bytes\n",
          "notes/alpha.md": "alpha at c3\n",
          "assets/extra.txt": "alpha extra c3\n",
        },
        "skills/beta": {
          "SKILL.md": "# beta\n",
          "references/shared.md": "identical-shared-bytes\n",
          "notes/beta.md": "beta at c4\n",
        },
        "skills/gamma": {
          "SKILL.md": "# gamma\n",
          "references/shared.md": "identical-shared-bytes\n",
          "notes/gamma.md": "gamma at c2\n",
        },
      },
    },
  ];

  const revisions = {};
  const fixtures = new Map();
  let parent = null;

  for (let index = 0; index < specs.length; index += 1) {
    const spec = specs[index];
    const perFolderTrees = {};
    const folderIds = {};
    const expectedByFolder = {};

    for (const folder of FOLDERS) {
      const files = new Map(
        Object.entries(spec.skills[folder]).map(([path, text]) => [
          path,
          Buffer.from(text),
        ]),
      );
      const localTrees = {};
      folderIds[folder] = buildFolderTrees(files, localTrees);
      perFolderTrees[folder] = localTrees;
      expectedByFolder[folder] = files;
    }

    const skillsTree = encodeTree(
      FOLDERS.map((folder) => ({
        mode: "40000",
        name: folder.slice("skills/".length),
        id: folderIds[folder],
      })),
    );
    const rootTree = encodeTree([
      { mode: "40000", name: "skills", id: skillsTree.id },
    ]);

    const author = `Fixture <fixture@example.invalid> ${1700000000 + index} +0000`;
    const parentLine = parent ? `parent ${parent}\n` : "";
    const commitBody = Buffer.from(
      `tree ${rootTree.id}\n${parentLine}author ${author}\ncommitter ${author}\n\n${spec.label}\n`,
    );
    const commit = objectId("commit", commitBody);
    parent = commit;

    revisions[spec.label] = {
      label: spec.label,
      commit,
      folderIds,
      expectedByFolder,
    };

    for (const folder of FOLDERS) {
      // Sparse Git evidence: commit + root + skills + this folder subtree only.
      const trees = {
        [rootTree.id]: rootTree.body.toString("base64"),
        [skillsTree.id]: skillsTree.body.toString("base64"),
        ...perFolderTrees[folder],
      };
      const expected = expectedByFolder[folder];
      const key = pairKey(commit, folder);
      fixtures.set(key, {
        label: `${spec.label}:${folder}`,
        identity: { repository, folder, commit },
        folderTreeId: folderIds[folder],
        expected,
        snapshot: {
          repository,
          folder,
          commit,
          complete: true,
          git: { commit: commitBody.toString("base64"), trees },
          entries: [...expected].map(([path, bytes]) => ({
            path,
            kind: "file",
            executable: false,
            bytes: new Uint8Array(bytes),
          })),
        },
      });
    }
  }

  // Confirm four distinct commits and intentional identical folder trees across commits.
  const commits = Object.values(revisions).map((rev) => rev.commit);
  assert.equal(new Set(commits).size, 4);
  assert.equal(
    revisions.c1.folderIds["skills/alpha"],
    revisions.c2.folderIds["skills/alpha"],
  );
  assert.equal(
    revisions.c2.folderIds["skills/beta"],
    revisions.c3.folderIds["skills/beta"],
  );
  assert.equal(
    revisions.c3.folderIds["skills/alpha"],
    revisions.c4.folderIds["skills/alpha"],
  );
  assert.equal(
    revisions.c2.folderIds["skills/gamma"],
    revisions.c4.folderIds["skills/gamma"],
  );

  return { revisions, fixtures };
}

function pairKey(commit, folder) {
  return `${commit}\0${folder}`;
}

function cloneSnapshot(snapshot) {
  return {
    ...snapshot,
    git: {
      commit: snapshot.git.commit,
      trees: { ...snapshot.git.trees },
    },
    entries: snapshot.entries.map((entry) => ({
      ...entry,
      bytes: new Uint8Array(entry.bytes),
    })),
  };
}

function openCacheHandle(cacheRoot, readSnapshot) {
  let closed = false;
  const calls = [];
  return {
    calls,
    close() {
      closed = true;
    },
    async load(folder, commit) {
      if (closed) {
        throw new Error("cache handle is closed");
      }
      return cacheSkillFolder({
        repository,
        folder,
        commit,
        cacheRoot,
        readSnapshot: async (identity) => {
          calls.push({ ...identity });
          return readSnapshot(identity);
        },
      });
    },
  };
}

async function assertCachedFixture(result, fixture) {
  const expectedPaths = [...fixture.expected.keys()].sort();
  assert.deepEqual(result.identity, fixture.identity);
  assert.deepEqual(result.files, expectedPaths);
  assert.deepEqual(await listFiles(result.path), expectedPaths);
  for (const [path, bytes] of fixture.expected) {
    assert.deepEqual(
      await readFile(join(result.path, ...path.split("/"))),
      bytes,
    );
  }
}

test("sparse folder subsets stay independent of revisions across offline handle restarts", async (t) => {
  const cacheRoot = await sandbox(t);
  const { revisions, fixtures } = buildHistory();

  // Cache different sparse subsets at successive exact commits, closing each handle.
  const warmPlan = [
    { rev: revisions.c1, folders: ["skills/alpha", "skills/beta"] },
    { rev: revisions.c2, folders: ["skills/beta", "skills/gamma"] },
    { rev: revisions.c3, folders: ["skills/alpha", "skills/gamma"] },
    { rev: revisions.c4, folders: ["skills/beta"] },
  ];

  const warmKeys = new Set();
  const warmPaths = new Set();

  for (const step of warmPlan) {
    const allowed = new Set(
      step.folders.map((folder) => pairKey(step.rev.commit, folder)),
    );
    const handle = openCacheHandle(cacheRoot, async (identity) => {
      const key = pairKey(identity.commit, identity.folder);
      assert.ok(allowed.has(key), `unexpected read for ${key}`);
      return cloneSnapshot(fixtures.get(key).snapshot);
    });

    for (const folder of step.folders) {
      const key = pairKey(step.rev.commit, folder);
      const fixture = fixtures.get(key);
      const cached = await handle.load(folder, step.rev.commit);
      await assertCachedFixture(cached, fixture);
      warmKeys.add(key);
      warmPaths.add(cached.path);
    }

    assert.deepEqual(
      handle.calls,
      step.folders.map((folder) => ({
        repository,
        folder,
        commit: step.rev.commit,
      })),
    );
    handle.close();
    await assert.rejects(
      handle.load(step.folders[0], step.rev.commit),
      /cache handle is closed/,
    );
  }

  assert.equal(warmKeys.size, 7);
  assert.equal(warmPaths.size, 7);

  // Mixed historical pin sequence interleaving warm and cold pairs.
  const mixedSequence = [
    [revisions.c1, "skills/alpha"], // warm
    [revisions.c2, "skills/alpha"], // cold (identical tree to c1 alpha)
    [revisions.c2, "skills/beta"], // warm
    [revisions.c1, "skills/gamma"], // cold
    [revisions.c3, "skills/alpha"], // warm
    [revisions.c3, "skills/beta"], // cold (identical tree to c2 beta)
    [revisions.c4, "skills/beta"], // warm
    [revisions.c4, "skills/alpha"], // cold (identical tree to c3 alpha)
    [revisions.c1, "skills/beta"], // warm
    [revisions.c4, "skills/gamma"], // cold (identical tree to c2 gamma)
    [revisions.c2, "skills/gamma"], // warm
    [revisions.c3, "skills/gamma"], // warm
  ];

  const entriesBeforeOffline = (await readdir(cacheRoot)).sort();
  const offlineHandle = openCacheHandle(cacheRoot, async () => {
    throw new Error("reader unavailable");
  });

  const expectedColdCalls = [];
  const warmResultPaths = new Set();

  for (const [rev, folder] of mixedSequence) {
    const key = pairKey(rev.commit, folder);
    const fixture = fixtures.get(key);
    if (warmKeys.has(key)) {
      const reused = await offlineHandle.load(folder, rev.commit);
      await assertCachedFixture(reused, fixture);
      warmResultPaths.add(reused.path);
    } else {
      expectedColdCalls.push({ repository, folder, commit: rev.commit });
      await assert.rejects(
        offlineHandle.load(folder, rev.commit),
        /reader unavailable/,
      );
    }
  }

  assert.equal(warmResultPaths.size, 7);
  assert.deepEqual(offlineHandle.calls, expectedColdCalls);
  assert.deepEqual((await readdir(cacheRoot)).sort(), entriesBeforeOffline);
  offlineHandle.close();

  // Supply only the missing fixtures from a fresh handle.
  const missingIdentities = expectedColdCalls;
  assert.equal(missingIdentities.length, 5);
  const missingKeys = new Set(
    missingIdentities.map((id) => pairKey(id.commit, id.folder)),
  );
  const fillHandle = openCacheHandle(cacheRoot, async (identity) => {
    const key = pairKey(identity.commit, identity.folder);
    assert.ok(missingKeys.has(key), `unexpected fill read for ${key}`);
    return cloneSnapshot(fixtures.get(key).snapshot);
  });

  for (const id of missingIdentities) {
    const key = pairKey(id.commit, id.folder);
    const cached = await fillHandle.load(id.folder, id.commit);
    await assertCachedFixture(cached, fixtures.get(key));
  }
  assert.deepEqual(fillHandle.calls, missingIdentities);
  fillHandle.close();

  // Replay every historical pin offline in reverse order from a fresh handle.
  const replayHandle = openCacheHandle(cacheRoot, async () => {
    throw new Error("offline replay reader must not be called");
  });
  const allReplayPaths = new Set();

  for (const [rev, folder] of [...mixedSequence].reverse()) {
    const key = pairKey(rev.commit, folder);
    const replayed = await replayHandle.load(folder, rev.commit);
    await assertCachedFixture(replayed, fixtures.get(key));
    allReplayPaths.add(replayed.path);
  }

  assert.equal(allReplayPaths.size, 12);
  assert.deepEqual(replayHandle.calls, []);
  replayHandle.close();
});

test("cold pin rejects evidence borrowed from another commit with identical folder tree", async (t) => {
  const cacheRoot = await sandbox(t);
  const { revisions, fixtures } = buildHistory();

  const warmKey = pairKey(revisions.c1.commit, "skills/alpha");
  const coldKey = pairKey(revisions.c2.commit, "skills/alpha");
  const warmFixture = fixtures.get(warmKey);
  const coldFixture = fixtures.get(coldKey);

  // Confirm identical folder tree across different exact commits.
  assert.equal(warmFixture.folderTreeId, coldFixture.folderTreeId);
  assert.notEqual(warmFixture.identity.commit, coldFixture.identity.commit);

  const seedHandle = openCacheHandle(cacheRoot, async (identity) => {
    assert.deepEqual(identity, warmFixture.identity);
    return cloneSnapshot(warmFixture.snapshot);
  });
  await assertCachedFixture(
    await seedHandle.load("skills/alpha", revisions.c1.commit),
    warmFixture,
  );
  seedHandle.close();

  const entriesBefore = (await readdir(cacheRoot)).sort();
  const rejectHandle = openCacheHandle(cacheRoot, async (identity) => {
    assert.deepEqual(identity, coldFixture.identity);
    const borrowed = cloneSnapshot(warmFixture.snapshot);
    borrowed.commit = coldFixture.identity.commit;
    return borrowed;
  });

  await assert.rejects(rejectHandle.load("skills/alpha", revisions.c2.commit));
  assert.deepEqual(rejectHandle.calls, [coldFixture.identity]);
  assert.deepEqual((await readdir(cacheRoot)).sort(), entriesBefore);
  rejectHandle.close();
});
