import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile as fsWriteFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/interrupted-upgrade";
const folder = "skills/offline-upgrade";

function compareNames(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function gitObjectId(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function buildSnapshot(files, message) {
  const trees = {};
  const writeTree = (items) => {
    const body = Buffer.concat(
      [...items]
        .sort((a, b) => {
          const left = a.isDir ? `${a.name}/` : a.name;
          const right = b.isDir ? `${b.name}/` : b.name;
          return compareNames(left, right);
        })
        .flatMap(({ mode, name, id }) => [
          Buffer.from(`${mode} ${name}\0`),
          Buffer.from(id, "hex"),
        ]),
    );
    const id = gitObjectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const root = new Map();
  for (const file of files) {
    const segments = file.path.split("/");
    let node = root;
    for (const segment of segments.slice(0, -1)) {
      if (!node.has(segment)) node.set(segment, new Map());
      node = node.get(segment);
    }
    node.set(segments.at(-1), {
      mode: "100644",
      id: gitObjectId("blob", file.bytes),
    });
  }

  const encodeDirectory = (node) =>
    writeTree(
      [...node.entries()].map(([name, value]) =>
        value instanceof Map
          ? {
              mode: "40000",
              name,
              id: encodeDirectory(value),
              isDir: true,
            }
          : { mode: value.mode, name, id: value.id, isDir: false },
      ),
    );

  let treeId = encodeDirectory(root);
  for (const segment of folder.split("/").reverse()) {
    treeId = writeTree([
      { mode: "40000", name: segment, id: treeId, isDir: true },
    ]);
  }
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${treeId}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );
  return {
    repository,
    folder,
    commit: gitObjectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: files.map((file) => ({
      path: file.path,
      kind: "file",
      executable: false,
      bytes: Buffer.from(file.bytes),
    })),
  };
}

function cloneSnapshot(snapshot) {
  return {
    ...snapshot,
    git: { commit: snapshot.git.commit, trees: { ...snapshot.git.trees } },
    entries: snapshot.entries.map((entry) => ({
      ...entry,
      bytes: Buffer.from(entry.bytes),
    })),
  };
}

function toPosixRelative(root, target) {
  return relative(root, target).split(sep).join("/");
}

async function listFiles(root) {
  const found = [];
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      assert.equal(entry.isSymbolicLink(), false);
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) found.push(toPosixRelative(root, path));
      else assert.fail(`Unexpected entry type at ${path}`);
    }
  }
  await walk(root);
  return found.sort(compareNames);
}

async function assertMatchesSnapshot(cached, snapshot, missing = []) {
  assert.deepEqual(cached.identity, {
    repository,
    folder,
    commit: snapshot.commit,
  });
  const expected = snapshot.entries
    .map((entry) => entry.path)
    .sort(compareNames);
  assert.deepEqual(cached.files, expected);
  assert.deepEqual(await listFiles(cached.path), expected);
  for (const entry of snapshot.entries) {
    assert.deepEqual(
      await readFile(join(cached.path, ...entry.path.split("/"))),
      entry.bytes,
    );
  }
  for (const path of missing)
    await assert.rejects(lstat(join(cached.path, ...path.split("/"))), {
      code: "ENOENT",
    });
}

test("interrupted folder upgrade preserves the old offline pin and retries the new pin", async (t) => {
  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "ct-toolbelts-interrupted-upgrade-")),
  );
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));

  const skill = Buffer.from("synthetic skill instructions\n");
  const changedV1 = Buffer.from("first revision of changed asset\n");
  const changedV2 = Buffer.from("replacement revision of changed asset\n");
  const removed = Buffer.from("only present in the first pin\n");
  const shared = Buffer.from("unchanged sibling asset\n");
  const firstSnapshot = buildSnapshot(
    [
      { path: "SKILL.md", bytes: skill },
      { path: "changed.txt", bytes: changedV1 },
      { path: "removed.txt", bytes: removed },
      { path: "shared/sibling.txt", bytes: shared },
    ],
    "initial pinned folder",
  );
  const secondSnapshot = buildSnapshot(
    [
      { path: "SKILL.md", bytes: skill },
      { path: "changed.txt", bytes: changedV2 },
      { path: "shared/sibling.txt", bytes: shared },
    ],
    "replacement removes one file and changes another",
  );
  assert.notEqual(firstSnapshot.commit, secondSnapshot.commit);

  let firstReaderCalls = 0;
  const first = await cacheSkillFolder({
    repository,
    folder,
    commit: firstSnapshot.commit,
    cacheRoot,
    readSnapshot: async (identity) => {
      firstReaderCalls += 1;
      assert.equal(identity.commit, firstSnapshot.commit);
      return cloneSnapshot(firstSnapshot);
    },
  });
  assert.equal(firstReaderCalls, 1);
  await assertMatchesSnapshot(first, firstSnapshot, ["new.txt"]);

  const changedAssetWritten = Promise.withResolvers();
  const continueWrite = Promise.withResolvers();
  let replacementReaderCalls = 0;
  const interruptedUpgrade = cacheSkillFolder({
    repository,
    folder,
    commit: secondSnapshot.commit,
    cacheRoot,
    readSnapshot: async (identity) => {
      replacementReaderCalls += 1;
      assert.equal(identity.commit, secondSnapshot.commit);
      return cloneSnapshot(secondSnapshot);
    },
    writeFile: async (path, bytes) => {
      await fsWriteFile(path, bytes);
      if (path.split(sep).join("/").endsWith("/changed.txt")) {
        changedAssetWritten.resolve();
        await continueWrite.promise;
        throw new Error("synthetic interrupted asset write");
      }
    },
  });

  await changedAssetWritten.promise;
  let offlineReaderCalls = 0;
  const throwingReader = async () => {
    offlineReaderCalls += 1;
    throw new Error("offline reader must not be used for a cached pin");
  };
  const oldDuringPause = await cacheSkillFolder({
    repository,
    folder,
    commit: firstSnapshot.commit,
    cacheRoot,
    readSnapshot: throwingReader,
  });
  await assertMatchesSnapshot(oldDuringPause, firstSnapshot, ["new.txt"]);
  assert.equal(offlineReaderCalls, 0);
  assert.equal(replacementReaderCalls, 1);

  continueWrite.resolve();
  await assert.rejects(interruptedUpgrade, /synthetic interrupted asset write/);

  const replacement = await cacheSkillFolder({
    repository,
    folder,
    commit: secondSnapshot.commit,
    cacheRoot,
    readSnapshot: async (identity) => {
      replacementReaderCalls += 1;
      assert.equal(identity.commit, secondSnapshot.commit);
      return cloneSnapshot(secondSnapshot);
    },
  });
  assert.equal(replacementReaderCalls, 2);
  await assertMatchesSnapshot(replacement, secondSnapshot, ["removed.txt"]);

  const reopenedFirst = await cacheSkillFolder({
    repository,
    folder,
    commit: firstSnapshot.commit,
    cacheRoot,
    readSnapshot: throwingReader,
  });
  const reopenedSecond = await cacheSkillFolder({
    repository,
    folder,
    commit: secondSnapshot.commit,
    cacheRoot,
    readSnapshot: throwingReader,
  });
  assert.equal(offlineReaderCalls, 0);
  await assertMatchesSnapshot(reopenedFirst, firstSnapshot, ["new.txt"]);
  await assertMatchesSnapshot(reopenedSecond, secondSnapshot, ["removed.txt"]);
});
