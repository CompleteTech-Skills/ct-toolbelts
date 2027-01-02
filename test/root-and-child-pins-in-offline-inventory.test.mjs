import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { inventoryOfflineFolderPins } from "../packages/core/src/folder-pin-offline-inventory.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const canonicalRepo = "example-org/root-and-child-inventory";
const beltRepo = `github.com/${canonicalRepo}`;
const rootFolder = ".";
const childFolder = "skills/guide";
const prefixFolder = "skills/guide-extra";
const dottedFolder = "skills/v1.2.dotted";
const hiddenDottedFolder = ".skills/note.v2";

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function insertPath(treeMap, relativePath, bytes) {
  const segments = relativePath.split("/");
  let current = treeMap;
  for (const segment of segments.slice(0, -1)) {
    if (!current.has(segment)) current.set(segment, new Map());
    current = current.get(segment);
  }
  current.set(segments.at(-1), bytes);
}

function makeRevision(label, filesByFolder, rootOnlyFiles) {
  const trees = {};
  const repoTree = new Map();
  const rootEntries = new Map();

  for (const [path, bytes] of Object.entries(rootOnlyFiles)) {
    insertPath(repoTree, path, bytes);
    rootEntries.set(path, bytes);
  }
  for (const [folder, files] of Object.entries(filesByFolder)) {
    for (const [path, bytes] of Object.entries(files)) {
      const fullPath = `${folder}/${path}`;
      insertPath(repoTree, fullPath, bytes);
      rootEntries.set(fullPath, bytes);
    }
  }

  function buildTree(node) {
    const body = Buffer.concat(
      [...node].flatMap(([name, value]) => {
        const mode = value instanceof Map ? "40000" : "100644";
        const id =
          value instanceof Map ? buildTree(value) : objectId("blob", value);
        return [Buffer.from(`${mode} ${name}\0`), Buffer.from(id, "hex")];
      }),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  }

  const rootTreeId = buildTree(repoTree);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTreeId}\nauthor ${author}\ncommitter ${author}\n\n${label}\n`,
  );
  const commit = objectId("commit", commitBody);
  const git = { commit: commitBody.toString("base64"), trees };

  const makeSnapshot = (folder, fileEntries) => ({
    repository: beltRepo,
    folder,
    commit,
    complete: true,
    git,
    entries: [...fileEntries].map(([path, bytes]) => ({
      path,
      kind: "file",
      executable: false,
      bytes,
    })),
  });

  const snapshots = new Map();
  snapshots.set(rootFolder, makeSnapshot(rootFolder, rootEntries));
  for (const [folder, files] of Object.entries(filesByFolder)) {
    snapshots.set(folder, makeSnapshot(folder, Object.entries(files)));
  }

  const expected = new Map();
  expected.set(rootFolder, rootEntries);
  for (const [folder, files] of Object.entries(filesByFolder)) {
    expected.set(folder, new Map(Object.entries(files)));
  }

  return { commit, snapshots, expected };
}

function parseBelt(yaml) {
  const result = readBelt(yaml, "portable");
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.belt;
}

function skillPins(belt) {
  return belt.items
    .filter((item) => item.kind === "skill")
    .map((item) => ({
      repository: item.repo,
      folder: item.path,
      commit: item.commit,
    }));
}

async function sandbox(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "root-and-child-offline-inventory-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function assertAvailable(result, expectedIdentity, expectedFiles) {
  assert.equal(result.status, "available");
  assert.deepEqual(result.folder.identity, expectedIdentity);
  assert.deepEqual(result.folder.files, [...expectedFiles.keys()].sort());
  for (const [path, bytes] of expectedFiles) {
    assert.deepEqual(
      await readFile(join(result.folder.path, ...path.split("/"))),
      bytes,
    );
  }
}

test("keeps root, child, similar-prefix, second-commit, and dotted pins distinct in offline inventory", async (t) => {
  const cacheRoot = await sandbox(t);

  const first = makeRevision(
    "first commit",
    {
      [childFolder]: {
        "SKILL.md": Buffer.from("# Guide v1\n"),
        "notes/detail.md": Buffer.from("child v1 detail\n"),
      },
      [prefixFolder]: {
        "SKILL.md": Buffer.from("# Guide Extra v1\n"),
      },
      [dottedFolder]: {
        "SKILL.md": Buffer.from("# Dotted v1.2\n"),
      },
      [hiddenDottedFolder]: {
        "SKILL.md": Buffer.from("# Hidden Dotted v2\n"),
      },
    },
    {
      "SKILL.md": Buffer.from("# Root v1\n"),
    },
  );

  const second = makeRevision(
    "second commit",
    {
      [childFolder]: {
        "SKILL.md": Buffer.from("# Guide v2\n"),
        "notes/detail.md": Buffer.from("child v2 detail\n"),
      },
      [dottedFolder]: {
        "SKILL.md": Buffer.from("# Dotted v1.2 rev2\n"),
      },
      [hiddenDottedFolder]: {
        "SKILL.md": Buffer.from("# Hidden Dotted v2 rev2\n"),
      },
    },
    {
      "SKILL.md": Buffer.from("# Root v2\n"),
    },
  );

  assert.notEqual(first.commit, second.commit);

  const primaryBelt = parseBelt(`format_version: 1
name: primary-belt
version: 1.0.0
items:
  - kind: skill
    name: root-skill
    repo: ${beltRepo}
    path: ${rootFolder}
    commit: ${first.commit}
  - kind: skill
    name: guide-skill
    repo: ${beltRepo}
    path: ${childFolder}
    commit: ${first.commit}
  - kind: skill
    name: guide-extra-skill
    repo: ${beltRepo}
    path: ${prefixFolder}
    commit: ${first.commit}
  - kind: skill
    name: dotted-skill
    repo: ${beltRepo}
    path: ${dottedFolder}
    commit: ${first.commit}
  - kind: skill
    name: hidden-dotted-skill
    repo: ${beltRepo}
    path: ${hiddenDottedFolder}
    commit: ${first.commit}
`);

  const repeatBelt = parseBelt(`format_version: 1
name: repeat-belt
version: 1.0.0
items:
  - kind: skill
    name: root-again
    repo: ${beltRepo}
    path: ${rootFolder}
    commit: ${first.commit}
  - kind: skill
    name: guide-again
    repo: ${beltRepo}
    path: ${childFolder}
    commit: ${first.commit}
`);

  const secondCommitBelt = parseBelt(`format_version: 1
name: second-commit-belt
version: 2.0.0
items:
  - kind: skill
    name: guide-next
    repo: ${beltRepo}
    path: ${childFolder}
    commit: ${second.commit}
  - kind: skill
    name: dotted-next
    repo: ${beltRepo}
    path: ${dottedFolder}
    commit: ${second.commit}
  - kind: skill
    name: hidden-dotted-next
    repo: ${beltRepo}
    path: ${hiddenDottedFolder}
    commit: ${second.commit}
`);

  // Verify dotted paths survive readBelt unchanged.
  assert.deepEqual(
    primaryBelt.items.map((item) => item.path),
    [rootFolder, childFolder, prefixFolder, dottedFolder, hiddenDottedFolder],
  );
  assert.deepEqual(
    secondCommitBelt.items.map((item) => item.path),
    [childFolder, dottedFolder, hiddenDottedFolder],
  );

  const fill = (revision, folder) =>
    cacheSkillFolder({
      ...revision.snapshots.get(folder),
      cacheRoot,
      readSnapshot: async () => revision.snapshots.get(folder),
    });

  // 1. Populate only the root snapshot at the first commit.
  await fill(first, rootFolder);

  const rootOnlyOpens = [];
  const afterRoot = await inventoryOfflineFolderPins({
    cacheRoot,
    pins: [...skillPins(primaryBelt), ...skillPins(repeatBelt)],
    onCacheOpen: (identity) => rootOnlyOpens.push(identity),
  });

  assert.equal(afterRoot.length, 7);
  // Repeated root and child pins share one underlying cache open each.
  assert.equal(rootOnlyOpens.length, 5);
  await assertAvailable(
    afterRoot[0],
    { repository: canonicalRepo, folder: rootFolder, commit: first.commit },
    first.expected.get(rootFolder),
  );
  await assertAvailable(
    afterRoot[5],
    { repository: canonicalRepo, folder: rootFolder, commit: first.commit },
    first.expected.get(rootFolder),
  );
  // Child files live inside the root snapshot, yet child must stay missing.
  assert.deepEqual(afterRoot[1], { status: "missing" });
  assert.deepEqual(afterRoot[6], { status: "missing" });
  assert.deepEqual(afterRoot[2], { status: "missing" });
  assert.deepEqual(afterRoot[3], { status: "missing" });
  assert.deepEqual(afterRoot[4], { status: "missing" });

  // 2. Populate the child at the first commit.
  await fill(first, childFolder);

  const afterChildOpens = [];
  const afterChild = await inventoryOfflineFolderPins({
    cacheRoot,
    pins: [
      ...skillPins(primaryBelt),
      ...skillPins(repeatBelt),
      ...skillPins(secondCommitBelt),
    ],
    onCacheOpen: (identity) => afterChildOpens.push(identity),
  });

  assert.equal(afterChild.length, 10);
  // 5 unique pins at commit 1 + 3 unique pins at commit 2.
  assert.equal(afterChildOpens.length, 8);
  await assertAvailable(
    afterChild[0],
    { repository: canonicalRepo, folder: rootFolder, commit: first.commit },
    first.expected.get(rootFolder),
  );
  await assertAvailable(
    afterChild[1],
    { repository: canonicalRepo, folder: childFolder, commit: first.commit },
    first.expected.get(childFolder),
  );
  // Similar-prefix sibling remains missing.
  assert.deepEqual(afterChild[2], { status: "missing" });
  assert.deepEqual(afterChild[3], { status: "missing" });
  assert.deepEqual(afterChild[4], { status: "missing" });
  // Repeated references from repeatBelt see exact availability.
  await assertAvailable(
    afterChild[5],
    { repository: canonicalRepo, folder: rootFolder, commit: first.commit },
    first.expected.get(rootFolder),
  );
  await assertAvailable(
    afterChild[6],
    { repository: canonicalRepo, folder: childFolder, commit: first.commit },
    first.expected.get(childFolder),
  );
  // Same child and dotted folders at the second commit are still missing.
  assert.deepEqual(afterChild[7], { status: "missing" });
  assert.deepEqual(afterChild[8], { status: "missing" });
  assert.deepEqual(afterChild[9], { status: "missing" });

  // 3. Populate the child and normal dotted folders at the second commit,
  //    plus dotted folders at the first commit.
  await fill(second, childFolder);
  await fill(first, dottedFolder);
  await fill(second, dottedFolder);
  await fill(first, hiddenDottedFolder);
  await fill(second, hiddenDottedFolder);

  const finalOpens = [];
  const finalResults = await inventoryOfflineFolderPins({
    cacheRoot,
    pins: [
      ...skillPins(primaryBelt),
      ...skillPins(repeatBelt),
      ...skillPins(secondCommitBelt),
    ],
    onCacheOpen: (identity) => finalOpens.push(identity),
  });

  assert.equal(finalResults.length, 10);
  assert.equal(finalOpens.length, 8);
  await assertAvailable(
    finalResults[1],
    { repository: canonicalRepo, folder: childFolder, commit: first.commit },
    first.expected.get(childFolder),
  );
  assert.deepEqual(finalResults[2], { status: "missing" });
  await assertAvailable(
    finalResults[3],
    { repository: canonicalRepo, folder: dottedFolder, commit: first.commit },
    first.expected.get(dottedFolder),
  );
  await assertAvailable(
    finalResults[4],
    {
      repository: canonicalRepo,
      folder: hiddenDottedFolder,
      commit: first.commit,
    },
    first.expected.get(hiddenDottedFolder),
  );
  await assertAvailable(
    finalResults[7],
    { repository: canonicalRepo, folder: childFolder, commit: second.commit },
    second.expected.get(childFolder),
  );
  await assertAvailable(
    finalResults[8],
    { repository: canonicalRepo, folder: dottedFolder, commit: second.commit },
    second.expected.get(dottedFolder),
  );
  await assertAvailable(
    finalResults[9],
    {
      repository: canonicalRepo,
      folder: hiddenDottedFolder,
      commit: second.commit,
    },
    second.expected.get(hiddenDottedFolder),
  );
});
