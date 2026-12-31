import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inventoryOfflineFolderPins } from "../packages/core/src/folder-pin-offline-inventory.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/offline-isolation";
const alpha = "alpha";
const beta = "beta";

function makeFixture(filesByFolder, message) {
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
    await mkdtemp(join(tmpdir(), "offline-pin-result-isolation-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function assertFolderMatches(folder, expectedIdentity, expectedFiles) {
  assert.deepEqual(folder.identity, expectedIdentity);
  assert.deepEqual(folder.files, Object.keys(expectedFiles).sort());
  for (const [name, bytes] of Object.entries(expectedFiles)) {
    assert.deepEqual(await readFile(join(folder.path, name)), bytes);
  }
}

test("isolates duplicate pin results, preserves order, and survives mutations and later reads", async (t) => {
  const cacheRoot = await sandbox(t);
  const first = makeFixture(
    {
      [alpha]: {
        "SKILL.md": Buffer.from("alpha v1\n"),
        "a-guide.md": Buffer.from([1, 2, 3]),
        "z-notes.md": Buffer.from("notes v1\n"),
      },
      [beta]: {
        "SKILL.md": Buffer.from("beta v1\n"),
        "ref.md": Buffer.from("beta ref\n"),
      },
    },
    "first revision",
  );
  const second = makeFixture(
    {
      [alpha]: {
        "SKILL.md": Buffer.from("alpha v2\n"),
        "b-extra.md": Buffer.from([9, 8, 7]),
      },
    },
    "second revision",
  );
  const missingCommit = "b".repeat(40);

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

  await fill(first, alpha);
  await fill(first, beta);
  await fill(second, alpha);
  assert.equal(sourceReads, 3);

  const alphaV1Id = { repository, folder: alpha, commit: first.commit };
  const alphaV2Id = { repository, folder: alpha, commit: second.commit };
  const betaV1Id = { repository, folder: beta, commit: first.commit };
  const missingId = { repository, folder: alpha, commit: missingCommit };
  const invalidId = {
    repository: "not valid repo",
    folder: alpha,
    commit: first.commit,
  };

  const pins = [
    { ...alphaV1Id },
    { ...missingId },
    { ...alphaV2Id },
    { ...invalidId },
    { ...alphaV1Id },
    { ...betaV1Id },
    { ...missingId },
    { ...invalidId },
  ];

  // Capture identities at entry: mutating the input array and objects after
  // starting the call must not affect the returned results or order.
  const pending = inventoryOfflineFolderPins({ cacheRoot, pins });
  pins[0].repository = "mutated/after-call";
  pins[0].folder = "mutated-folder";
  pins[0].commit = "c".repeat(40);
  pins.reverse();

  const results = await pending;
  assert.deepEqual(
    results.map((r) => r.status),
    [
      "available",
      "missing",
      "available",
      "error",
      "available",
      "available",
      "missing",
      "error",
    ],
  );
  assert.equal(sourceReads, 3);

  // Duplicate available slots must be distinct objects with independent metadata.
  assert.notEqual(results[0], results[4]);
  assert.notEqual(results[0].folder, results[4].folder);
  assert.notEqual(results[0].folder.files, results[4].folder.files);
  assert.notEqual(results[0].folder.identity, results[4].folder.identity);

  // Duplicate missing and error wrappers must be distinct objects.
  assert.notEqual(results[1], results[6]);
  assert.notEqual(results[3], results[7]);
  assert.equal(results[3].error instanceof Error, true);
  assert.equal(results[7].error instanceof Error, true);
  assert.equal(results[3].error, results[7].error);
  assert.match(results[3].error.message, /Invalid repository identity/i);

  // Mutate the first alpha v1 result heavily (sort/edit files, identity, path, status).
  results[0].folder.files.sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
  results[0].folder.files.push("injected.md");
  results[0].folder.identity.repository = "tampered/repo";
  results[0].folder.identity.folder = "tampered-folder";
  results[0].folder.identity.commit = "d".repeat(40);
  results[0].folder.path = "/tampered/path";
  results[0].status = "missing";

  // Mutate one missing and one error wrapper.
  results[1].status = "available";
  results[3].status = "missing";

  // Twin, other revision, other folder, and other missing/error slots stay intact.
  await assertFolderMatches(
    results[4].folder,
    alphaV1Id,
    first.filesByFolder[alpha],
  );
  await assertFolderMatches(
    results[2].folder,
    alphaV2Id,
    second.filesByFolder[alpha],
  );
  await assertFolderMatches(
    results[5].folder,
    betaV1Id,
    first.filesByFolder[beta],
  );
  assert.equal(results[6].status, "missing");
  assert.equal(results[7].status, "error");
  assert.match(results[7].error.message, /Invalid repository identity/i);

  // A later offline inventory read still describes original files and bytes.
  const later = await inventoryOfflineFolderPins({
    cacheRoot,
    pins: [alphaV1Id, alphaV2Id, betaV1Id, missingId],
  });
  assert.deepEqual(
    later.map((r) => r.status),
    ["available", "available", "available", "missing"],
  );
  await assertFolderMatches(
    later[0].folder,
    alphaV1Id,
    first.filesByFolder[alpha],
  );
  await assertFolderMatches(
    later[1].folder,
    alphaV2Id,
    second.filesByFolder[alpha],
  );
  await assertFolderMatches(
    later[2].folder,
    betaV1Id,
    first.filesByFolder[beta],
  );
  assert.equal(sourceReads, 3);
});

test("preserves storage error classification separately from missing pins", async (t) => {
  const temporary = await sandbox(t);
  const blockedCacheRoot = join(temporary, "not-a-directory");
  await writeFile(blockedCacheRoot, "blocks cache directory creation");

  const pin = { repository, folder: alpha, commit: "e".repeat(40) };
  const results = await inventoryOfflineFolderPins({
    cacheRoot: blockedCacheRoot,
    pins: [pin, { ...pin }],
  });

  assert.equal(results.length, 2);
  assert.equal(results[0].status, "error");
  assert.equal(results[1].status, "error");
  assert.notEqual(results[0], results[1]);
  assert.equal(results[0].error, results[1].error);
  assert.equal(results[0].error instanceof Error, true);
  assert.equal(results[0].error.code, "ENOTDIR");
});
