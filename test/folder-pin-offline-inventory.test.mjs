import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inventoryOfflineFolderPins } from "../packages/core/src/folder-pin-offline-inventory.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/offline-inventory";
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
    await mkdtemp(join(tmpdir(), "folder-pin-offline-inventory-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function assertInventory(result, expected) {
  assert.deepEqual(result.files, Object.keys(expected).sort());
  for (const [path, bytes] of Object.entries(expected)) {
    assert.deepEqual(await readFile(join(result.path, path)), bytes);
  }
}

test("inventories exact pins offline, reuses duplicate work, and sees a later fill", async (t) => {
  const cacheRoot = await sandbox(t);
  const first = makeFixture(
    {
      [alpha]: {
        "SKILL.md": Buffer.from("alpha pinned bytes\n"),
        "guide.md": Buffer.from([0, 1, 127, 255]),
      },
      [beta]: { "SKILL.md": Buffer.from("beta pinned bytes\n") },
    },
    "first revision",
  );
  const later = makeFixture(
    { [alpha]: { "SKILL.md": Buffer.from("later alpha bytes\n") } },
    "later revision",
  );
  const pins = [
    { repository, folder: alpha, commit: first.commit },
    { repository, folder: alpha, commit: first.commit },
    { repository, folder: beta, commit: first.commit },
    { repository, folder: alpha, commit: later.commit },
  ];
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
  assert.equal(sourceReads, 2);

  const offline = await inventoryOfflineFolderPins({ cacheRoot, pins });
  assert.deepEqual(
    offline.map(({ status }) => status),
    ["available", "available", "available", "missing"],
  );
  assert.deepEqual(offline[0], offline[1]);
  await assertInventory(offline[0].folder, first.filesByFolder[alpha]);
  await assertInventory(offline[2].folder, first.filesByFolder[beta]);
  assert.equal(sourceReads, 2);

  await fill(later, alpha);
  const reopened = await inventoryOfflineFolderPins({ cacheRoot, pins });
  assert.deepEqual(
    reopened.map(({ status }) => status),
    ["available", "available", "available", "available"],
  );
  await assertInventory(reopened[3].folder, later.filesByFolder[alpha]);
  assert.equal(sourceReads, 3);
});

test("reports a cache storage failure separately from a missing pin", async (t) => {
  const temporary = await sandbox(t);
  const cacheRoot = join(temporary, "not-a-directory");
  await writeFile(cacheRoot, "blocks cache directory creation");
  const result = await inventoryOfflineFolderPins({
    cacheRoot,
    pins: [{ repository, folder: alpha, commit: "a".repeat(40) }],
  });
  assert.equal(result[0].status, "error");
});
