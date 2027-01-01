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
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/handoff-skills";
const folder = "skills/handoff-sample";

const expectedFiles = {
  "SKILL.md": Buffer.from(
    "# Handoff skill fixture\nInert text only; nothing is executed.\n",
  ),
  "empty.txt": Buffer.alloc(0),
  "references/nested/guide.txt": Buffer.from(
    "Nested reference bytes for reader handoff verification.\n",
  ),
  "references/notes.txt": Buffer.from("Ordinary companion file.\n"),
};

const expectedInventory = Object.keys(expectedFiles).sort((a, b) =>
  a < b ? -1 : a > b ? 1 : 0,
);

async function createSandbox(t) {
  const dir = await mkdtemp(join(tmpdir(), "folder-pub-handoff-"));
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function compareGitNames(a, b) {
  const aKey = a.mode === "40000" ? `${a.name}/` : a.name;
  const bKey = b.mode === "40000" ? `${b.name}/` : b.name;
  return aKey < bKey ? -1 : aKey > bKey ? 1 : 0;
}

function buildSnapshot(algorithm = "sha1") {
  const trees = {};
  const objectId = (type, body) =>
    createHash(algorithm)
      .update(Buffer.from(`${type} ${body.length}\0`))
      .update(body)
      .digest("hex");

  const makeTree = (items) => {
    const sorted = [...items].sort(compareGitNames);
    const body = Buffer.concat(
      sorted.flatMap(({ mode, name, id }) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const rootDir = new Map();
  const entries = [];
  for (const [relPath, bytes] of Object.entries(expectedFiles)) {
    const blobId = objectId("blob", bytes);
    const parts = relPath.split("/");
    let current = rootDir;
    for (const part of parts.slice(0, -1)) {
      if (!current.has(part)) {
        current.set(part, { kind: "dir", children: new Map() });
      }
      current = current.get(part).children;
    }
    current.set(parts.at(-1), { kind: "file", mode: "100644", id: blobId });
    entries.push({
      path: relPath,
      kind: "file",
      executable: false,
      bytes: Buffer.from(bytes),
    });
  }

  const serializeDir = (dirMap) => {
    const items = [];
    for (const [name, node] of dirMap) {
      if (node.kind === "dir") {
        items.push({
          mode: "40000",
          name,
          id: serializeDir(node.children),
        });
      } else {
        items.push({ mode: node.mode, name, id: node.id });
      }
    }
    return makeTree(items);
  };

  const folderTree = serializeDir(rootDir);
  const skillsTree = makeTree([
    { mode: "40000", name: "handoff-sample", id: folderTree },
  ]);
  const rootTree = makeTree([
    { mode: "40000", name: "skills", id: skillsTree },
  ]);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\nreader handoff fixture\n`,
  );

  return {
    repository,
    folder,
    commit: objectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries,
  };
}

function cloneSnapshot(snapshot) {
  return {
    repository: snapshot.repository,
    folder: snapshot.folder,
    commit: snapshot.commit,
    complete: true,
    git: {
      commit: snapshot.git.commit,
      trees: { ...snapshot.git.trees },
    },
    entries: snapshot.entries.map((entry) => ({
      ...entry,
      bytes: Buffer.from(entry.bytes),
    })),
  };
}

function cacheKey(identity) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        identity.repository.toLowerCase(),
        identity.folder,
        identity.commit.toLowerCase(),
      ]),
    )
    .digest("hex");
}

async function listPayloadFiles(root, prefix = "") {
  const found = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      found.push(...(await listPayloadFiles(join(root, entry.name), rel)));
    } else {
      assert.equal(entry.isFile(), true, `expected regular file at ${rel}`);
      found.push(rel);
    }
  }
  return found.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

async function assertFullInventory(cached, commit) {
  assert.deepEqual(cached.identity, {
    repository,
    folder,
    commit,
  });
  assert.deepEqual(cached.files, expectedInventory);
  assert.deepEqual(await listPayloadFiles(cached.path), expectedInventory);

  for (const rel of expectedInventory) {
    const fullPath = join(cached.path, ...rel.split("/"));
    const info = await lstat(fullPath);
    assert.equal(info.isFile(), true, `expected file at ${rel}`);
    const actual = await readFile(fullPath);
    assert.deepEqual(actual, expectedFiles[rel], `byte mismatch for ${rel}`);
    if (process.platform !== "win32") {
      assert.equal(info.mode & 0o777, 0o644, `mode mismatch for ${rel}`);
    }
  }
}

function makeOfflineReader(label) {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    readSnapshot: async (identity) => {
      calls++;
      throw new Error(
        `fetch disabled (${label}) for ${identity.folder}@${identity.commit}`,
      );
    },
  };
}

async function assertSinglePublishedGeneration(cacheRoot, identity) {
  const names = await readdir(cacheRoot);
  const key = cacheKey(identity);
  const slots = names.filter(
    (name) => name === key || name.startsWith(`${key}.`),
  );
  const stagingDirs = names.filter((name) => name.startsWith(".entry-"));
  assert.equal(slots.length, 1, `expected one publication slot, got ${slots}`);
  assert.equal(
    stagingDirs.length,
    1,
    `expected one retained staging dir, got ${stagingDirs}`,
  );
}

test("second reader completes during paused staging and successful first writer returns the winner", async (t) => {
  const cacheRoot = await createSandbox(t);
  const snapshot = buildSnapshot();
  const paused = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const writtenByFirst = [];

  const firstPending = cacheSkillFolder({
    repository,
    folder,
    commit: snapshot.commit,
    cacheRoot,
    readSnapshot: async () => cloneSnapshot(snapshot),
    writeFile: async (target, bytes) => {
      await writeFile(target, bytes, { flag: "wx" });
      const name = basename(target);
      writtenByFirst.push(name);
      if (writtenByFirst.length === 1) {
        paused.resolve(name);
        await resume.promise;
      }
    },
  });

  let winner;
  try {
    const firstFile = await paused.promise;
    assert.equal(firstFile, "SKILL.md");

    // Staged files from the first writer must not be visible before publication.
    const duringStageOffline = makeOfflineReader("during staging");
    await assert.rejects(
      cacheSkillFolder({
        repository,
        folder,
        commit: snapshot.commit,
        cacheRoot,
        readSnapshot: duringStageOffline.readSnapshot,
      }),
      /fetch disabled \(during staging\)/,
    );
    assert.equal(duringStageOffline.calls, 1);

    // Second request for the exact same pin completes from the same fixture.
    winner = await cacheSkillFolder({
      repository,
      folder,
      commit: snapshot.commit,
      cacheRoot,
      readSnapshot: async () => cloneSnapshot(snapshot),
    });
    await assertFullInventory(winner, snapshot.commit);
  } finally {
    resume.resolve();
  }

  const firstResult = await firstPending;
  assert.deepEqual(writtenByFirst, [
    "SKILL.md",
    "empty.txt",
    "guide.txt",
    "notes.txt",
  ]);
  assert.deepEqual(firstResult, winner);
  await assertFullInventory(firstResult, snapshot.commit);
  await assertSinglePublishedGeneration(cacheRoot, snapshot);

  // Reopen with a reader that cannot fetch anything.
  const offline = makeOfflineReader("after successful resume");
  const reopened = await cacheSkillFolder({
    repository,
    folder,
    commit: snapshot.commit,
    cacheRoot,
    readSnapshot: offline.readSnapshot,
  });
  assert.equal(offline.calls, 0);
  assert.deepEqual(reopened, winner);
  await assertFullInventory(reopened, snapshot.commit);
});

test("interrupted writer after second reader publishes never removes the published copy", async (t) => {
  const cacheRoot = await createSandbox(t);
  const snapshot = buildSnapshot();
  const paused = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const interruption = new Error("writer interrupted between ordinary files");
  const writtenByFirst = [];

  const firstPending = cacheSkillFolder({
    repository,
    folder,
    commit: snapshot.commit,
    cacheRoot,
    readSnapshot: async () => cloneSnapshot(snapshot),
    writeFile: async (target, bytes) => {
      if (writtenByFirst.length === 1) {
        paused.resolve(writtenByFirst[0]);
        await resume.promise;
        throw interruption;
      }
      await writeFile(target, bytes, { flag: "wx" });
      writtenByFirst.push(basename(target));
    },
  });

  let winner;
  try {
    const firstFile = await paused.promise;
    assert.equal(firstFile, "SKILL.md");

    // Second request completes while the first writer is paused between files.
    winner = await cacheSkillFolder({
      repository,
      folder,
      commit: snapshot.commit,
      cacheRoot,
      readSnapshot: async () => cloneSnapshot(snapshot),
    });
    await assertFullInventory(winner, snapshot.commit);
  } finally {
    resume.resolve();
  }

  await assert.rejects(firstPending, (error) => error === interruption);
  assert.deepEqual(writtenByFirst, ["SKILL.md"]);
  await assertSinglePublishedGeneration(cacheRoot, snapshot);

  // Interruption must leave the already published winner intact and readable offline.
  const offline = makeOfflineReader("after interrupted resume");
  const reopened = await cacheSkillFolder({
    repository,
    folder,
    commit: snapshot.commit,
    cacheRoot,
    readSnapshot: offline.readSnapshot,
  });
  assert.equal(offline.calls, 0);
  assert.deepEqual(reopened, winner);
  await assertFullInventory(reopened, snapshot.commit);
});
