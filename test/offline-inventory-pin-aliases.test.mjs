import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inventoryOfflineFolderPins } from "../packages/core/src/folder-pin-offline-inventory.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const canonicalRepo = "example-org/pin-aliases";
const forkRepo = "other-org/pin-aliases";

function makeFixture(repository, filesByFolder, message) {
  const trees = {};
  const hash = (type, body) =>
    createHash("sha1")
      .update(Buffer.from(`${type} ${body.length}\0`))
      .update(body)
      .digest("hex");
  const tree = (entries) => {
    const body = Buffer.concat(
      entries.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = hash("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };
  const folderTrees = Object.entries(filesByFolder).map(([folder, files]) => {
    const id = tree(
      Object.entries(files).map(([name, bytes]) => [
        "100644",
        name,
        hash("blob", bytes),
      ]),
    );
    return [folder, id];
  });
  const root = tree(
    folderTrees.map(([folder, id]) => ["40000", folder.split("/").at(-1), id]),
  );
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const body = Buffer.from(
    `tree ${root}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );
  const commit = hash("commit", body);
  const snapshots = new Map(
    Object.entries(filesByFolder).map(([folder, files]) => [
      folder,
      {
        repository,
        folder,
        commit,
        complete: true,
        git: { commit: body.toString("base64"), trees },
        entries: Object.entries(files).map(([path, bytes]) => ({
          path,
          kind: "file",
          executable: false,
          bytes,
        })),
      },
    ]),
  );
  return { commit, snapshots, filesByFolder };
}

async function sandbox(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "offline-inventory-pin-aliases-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function assertFolderBytes(folder, expectedIdentity, expectedFiles) {
  assert.deepEqual(folder.identity, expectedIdentity);
  assert.deepEqual(folder.files, Object.keys(expectedFiles).sort());
  for (const [name, bytes] of Object.entries(expectedFiles)) {
    assert.deepEqual(await readFile(join(folder.path, name)), bytes);
  }
}

test("shares cache opens across repository and commit aliases while preserving folder case, order, and isolation", async (t) => {
  const cacheRoot = await sandbox(t);
  const mainFixture = makeFixture(
    canonicalRepo,
    {
      Alpha: {
        "SKILL.md": Buffer.from("Alpha upper bytes\n"),
        "data.bin": Buffer.from([0, 1, 2, 255]),
      },
      alpha: {
        "SKILL.md": Buffer.from("alpha lower bytes\n"),
      },
    },
    "main revision",
  );
  const forkFixture = makeFixture(
    forkRepo,
    {
      Alpha: {
        "SKILL.md": Buffer.from("fork Alpha bytes\n"),
      },
    },
    "fork revision",
  );

  let sourceReads = 0;
  const fill = async (fixture, folder) =>
    cacheSkillFolder({
      ...fixture.snapshots.get(folder),
      cacheRoot,
      readSnapshot: async () => {
        sourceReads++;
        return fixture.snapshots.get(folder);
      },
    });

  await fill(mainFixture, "Alpha");
  await fill(mainFixture, "alpha");
  await fill(forkFixture, "Alpha");
  assert.equal(sourceReads, 3);

  const upperCommit = mainFixture.commit.toUpperCase();
  const mixedCommit = mainFixture.commit
    .split("")
    .map((ch, i) => (i % 2 === 0 ? ch.toUpperCase() : ch.toLowerCase()))
    .join("");
  const pins = [
    { repository: canonicalRepo, folder: "Alpha", commit: mainFixture.commit },
    {
      repository: "github.com/Example-Org/Pin-Aliases",
      folder: "Alpha",
      commit: upperCommit,
    },
    {
      repository: "GITHUB.COM/EXAMPLE-ORG/PIN-ALIASES",
      folder: "Alpha",
      commit: mixedCommit,
    },
    { repository: canonicalRepo, folder: "alpha", commit: mainFixture.commit },
    { repository: forkRepo, folder: "Alpha", commit: forkFixture.commit },
    {
      repository: `github.com/${forkRepo.toUpperCase()}`,
      folder: "Alpha",
      commit: forkFixture.commit.toUpperCase(),
    },
  ];

  const opened = [];
  const results = await inventoryOfflineFolderPins({
    cacheRoot,
    pins,
    onCacheOpen: (identity) => opened.push(identity),
  });

  // One cache open for canonical Alpha, one for canonical alpha, one for fork Alpha.
  assert.equal(opened.length, 3);
  assert.equal(sourceReads, 3);
  assert.deepEqual(
    results.map((result) => result.status),
    [
      "available",
      "available",
      "available",
      "available",
      "available",
      "available",
    ],
  );

  // Separate result wrappers, folder objects, files arrays, and identity objects.
  assert.notEqual(results[0], results[1]);
  assert.notEqual(results[0].folder, results[1].folder);
  assert.notEqual(results[0].folder.files, results[1].folder.files);
  assert.notEqual(results[0].folder.identity, results[1].folder.identity);
  assert.notEqual(results[4], results[5]);
  assert.notEqual(results[4].folder.files, results[5].folder.files);

  const alphaIdentity = {
    repository: canonicalRepo,
    folder: "Alpha",
    commit: mainFixture.commit,
  };
  const lowerAlphaIdentity = {
    repository: canonicalRepo,
    folder: "alpha",
    commit: mainFixture.commit,
  };
  const forkAlphaIdentity = {
    repository: forkRepo,
    folder: "Alpha",
    commit: forkFixture.commit,
  };

  await assertFolderBytes(
    results[0].folder,
    alphaIdentity,
    mainFixture.filesByFolder.Alpha,
  );
  await assertFolderBytes(
    results[1].folder,
    alphaIdentity,
    mainFixture.filesByFolder.Alpha,
  );
  await assertFolderBytes(
    results[2].folder,
    alphaIdentity,
    mainFixture.filesByFolder.Alpha,
  );
  await assertFolderBytes(
    results[3].folder,
    lowerAlphaIdentity,
    mainFixture.filesByFolder.alpha,
  );
  await assertFolderBytes(
    results[4].folder,
    forkAlphaIdentity,
    forkFixture.filesByFolder.Alpha,
  );
  await assertFolderBytes(
    results[5].folder,
    forkAlphaIdentity,
    forkFixture.filesByFolder.Alpha,
  );

  // Mutating one alias result's files array must not leak into sibling aliases.
  results[0].folder.files.push("tampered.md");
  results[0].folder.identity.repository = "tampered/repo";
  assert.deepEqual(
    results[1].folder.files,
    Object.keys(mainFixture.filesByFolder.Alpha).sort(),
  );
  assert.deepEqual(results[2].folder.identity, alphaIdentity);
});

test("deduplicates missing aliases and sees them after a later cache fill", async (t) => {
  const cacheRoot = await sandbox(t);
  const laterFixture = makeFixture(
    canonicalRepo,
    {
      Alpha: {
        "SKILL.md": Buffer.from("later Alpha bytes\n"),
      },
    },
    "later revision",
  );

  const pins = [
    {
      repository: "github.com/Example-Org/Pin-Aliases",
      folder: "Alpha",
      commit: laterFixture.commit.toUpperCase(),
    },
    { repository: canonicalRepo, folder: "Alpha", commit: laterFixture.commit },
    {
      repository: "EXAMPLE-ORG/PIN-ALIASES",
      folder: "Alpha",
      commit: laterFixture.commit,
    },
  ];

  const firstOpened = [];
  const beforeFill = await inventoryOfflineFolderPins({
    cacheRoot,
    pins,
    onCacheOpen: (identity) => firstOpened.push(identity),
  });

  assert.equal(firstOpened.length, 1);
  assert.deepEqual(
    beforeFill.map((result) => result.status),
    ["missing", "missing", "missing"],
  );
  assert.notEqual(beforeFill[0], beforeFill[1]);
  assert.notEqual(beforeFill[1], beforeFill[2]);

  await cacheSkillFolder({
    ...laterFixture.snapshots.get("Alpha"),
    cacheRoot,
    readSnapshot: async () => laterFixture.snapshots.get("Alpha"),
  });

  const secondOpened = [];
  const afterFill = await inventoryOfflineFolderPins({
    cacheRoot,
    pins,
    onCacheOpen: (identity) => secondOpened.push(identity),
  });

  assert.equal(secondOpened.length, 1);
  assert.deepEqual(
    afterFill.map((result) => result.status),
    ["available", "available", "available"],
  );
  const expectedIdentity = {
    repository: canonicalRepo,
    folder: "Alpha",
    commit: laterFixture.commit,
  };
  for (const entry of afterFill) {
    await assertFolderBytes(
      entry.folder,
      expectedIdentity,
      laterFixture.filesByFolder.Alpha,
    );
  }
});

test("isolates invalid inputs beside good pins and preserves individual error results", async (t) => {
  const cacheRoot = await sandbox(t);
  const fixture = makeFixture(
    canonicalRepo,
    {
      Alpha: {
        "SKILL.md": Buffer.from("valid Alpha bytes\n"),
      },
    },
    "valid revision",
  );

  await cacheSkillFolder({
    ...fixture.snapshots.get("Alpha"),
    cacheRoot,
    readSnapshot: async () => fixture.snapshots.get("Alpha"),
  });

  const pins = [
    {
      repository: "github.com/Example-Org/Pin-Aliases",
      folder: "Alpha",
      commit: fixture.commit.toUpperCase(),
    },
    {
      repository: "not valid repo",
      folder: "Alpha",
      commit: fixture.commit,
    },
    {
      repository: canonicalRepo,
      folder: "../escape",
      commit: fixture.commit,
    },
    {
      repository: canonicalRepo,
      folder: "Alpha",
      commit: "NOT-A-COMMIT",
    },
    {
      repository: canonicalRepo,
      folder: "Alpha",
      commit: "not-a-commit",
    },
    {
      repository: canonicalRepo,
      folder: "Alpha",
      commit: fixture.commit,
    },
  ];

  const opened = [];
  const results = await inventoryOfflineFolderPins({
    cacheRoot,
    pins,
    onCacheOpen: (identity) => opened.push(identity),
  });

  // 1 shared valid open + 4 distinct invalid inputs (repo, folder, upper bad commit, lower bad commit).
  assert.equal(opened.length, 5);
  assert.deepEqual(
    results.map((result) => result.status),
    ["available", "error", "error", "error", "error", "available"],
  );

  assert.match(results[1].error.message, /Invalid repository identity/i);
  assert.match(results[2].error.message, /Invalid folder identity/i);
  assert.match(
    results[3].error.message,
    /Commit must be an exact full hexadecimal object id/i,
  );
  assert.match(
    results[4].error.message,
    /Commit must be an exact full hexadecimal object id/i,
  );
  assert.notEqual(results[3], results[4]);
  assert.notEqual(results[3].error, results[4].error);

  const expectedIdentity = {
    repository: canonicalRepo,
    folder: "Alpha",
    commit: fixture.commit,
  };
  await assertFolderBytes(
    results[0].folder,
    expectedIdentity,
    fixture.filesByFolder.Alpha,
  );
  await assertFolderBytes(
    results[5].folder,
    expectedIdentity,
    fixture.filesByFolder.Alpha,
  );
});
