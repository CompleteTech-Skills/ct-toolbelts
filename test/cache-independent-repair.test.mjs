import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/shared-skills";
const folders = ["skills/alpha", "skills/beta"];
const contents = {
  [folders[0]]: {
    "SKILL.md": Buffer.from("# Alpha instructions\nUse the alpha workflow.\n"),
    "shared.md": Buffer.from("Shared reference bytes\n"),
  },
  [folders[1]]: {
    "SKILL.md": Buffer.from("# Beta instructions\nUse the beta workflow.\n"),
    "shared.md": Buffer.from("Shared reference bytes\n"),
  },
};

function makeSnapshot() {
  const trees = {};
  const objectId = (type, body) =>
    createHash("sha1")
      .update(Buffer.from(`${type} ${body.length}\0`))
      .update(body)
      .digest("hex");
  const tree = (items) => {
    const body = Buffer.concat(
      items.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };
  const skillTrees = folders.map((folder) => {
    const files = contents[folder];
    return tree(
      Object.entries(files).map(([path, bytes]) => [
        "100644",
        path,
        objectId("blob", bytes),
      ]),
    );
  });
  const skillsTree = tree(
    folders.map((folder, index) => [
      "40000",
      folder.split("/").at(-1),
      skillTrees[index],
    ]),
  );
  const rootTree = tree([["40000", "skills", skillsTree]]);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\nshared sibling fixture\n`,
  );
  const commit = objectId("commit", commitBody);
  const snapshots = new Map(
    folders.map((folder) => [
      folder,
      {
        repository,
        folder,
        commit,
        complete: true,
        git: { commit: commitBody.toString("base64"), trees },
        entries: Object.entries(contents[folder]).map(([path, bytes]) => ({
          path,
          kind: "file",
          executable: false,
          bytes,
        })),
      },
    ]),
  );
  return { commit, snapshots };
}

async function sandbox(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "cache-independent-repair-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function request(cacheRoot, folder, readSnapshot, extra = {}) {
  return cacheSkillFolder({
    repository,
    folder,
    commit: source.commit,
    cacheRoot,
    readSnapshot,
    ...extra,
  });
}

async function assertContents(result, expected) {
  assert.deepEqual(result.files, Object.keys(expected).sort());
  for (const [path, bytes] of Object.entries(expected))
    assert.deepEqual(await readFile(join(result.path, path)), bytes);
}

const source = makeSnapshot();

test("repairing one incomplete sibling preserves the other publication offline", async (t) => {
  const cacheRoot = await sandbox(t);
  let reads = 0;
  const online = async (identity) => {
    reads++;
    return source.snapshots.get(identity.folder);
  };
  const [alpha, beta] = await Promise.all(
    folders.map((folder) => request(cacheRoot, folder, online)),
  );
  assert.equal(reads, 2);
  await assertContents(alpha, contents[folders[0]]);
  await assertContents(beta, contents[folders[1]]);

  const betaPath = beta.path;
  const betaBytes = await readFile(join(beta.path, "shared.md"));
  await rm(join(alpha.path, "shared.md"));

  const entered = Promise.withResolvers();
  const interrupt = Promise.withResolvers();
  const failedRepair = request(cacheRoot, folders[0], online, {
    writeFile: async (path, bytes) => {
      await writeFile(path, bytes);
      entered.resolve();
      await interrupt.promise;
      throw new Error("synthetic interrupted replacement");
    },
  });
  await entered.promise;
  try {
    const offline = async () => {
      throw new Error("reader must not be called for a cached sibling");
    };
    const reopenedBeta = await request(cacheRoot, folders[1], offline);
    assert.deepEqual(reopenedBeta, beta);
    assert.equal(reopenedBeta.path, betaPath);
    assert.deepEqual(
      await readFile(join(reopenedBeta.path, "shared.md")),
      betaBytes,
    );
    assert.ok((await lstat(betaPath)).isDirectory());
    interrupt.resolve();
    await assert.rejects(failedRepair, /synthetic interrupted replacement/);
  } finally {
    interrupt.resolve();
  }

  assert.equal(reads, 3);
  assert.ok((await lstat(betaPath)).isDirectory());
  const repairedAlpha = await request(cacheRoot, folders[0], online);
  assert.deepEqual(repairedAlpha.files, alpha.files);
  await assertContents(repairedAlpha, contents[folders[0]]);
  assert.deepEqual(
    await request(cacheRoot, folders[0], async () => {
      throw new Error("reader must not be called after repair");
    }),
    repairedAlpha,
  );
  assert.deepEqual(
    await request(cacheRoot, folders[1], async () => {
      throw new Error("reader must not be called for intact sibling");
    }),
    beta,
  );
  await assertContents(repairedAlpha, contents[folders[0]]);
  await assertContents(beta, contents[folders[1]]);
  assert.deepEqual(await readFile(join(beta.path, "shared.md")), betaBytes);
  assert.equal(reads, 4);
});
