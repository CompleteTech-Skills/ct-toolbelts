import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Worker } from "node:worker_threads";

const repository = "example-org/handoff-skills";
const folder = "skills/example-skill";
const siblingFolder = "skills/sibling-skill";
const cacheModuleUrl = new URL(
  "../packages/core/src/skill-folder-cache.ts",
  import.meta.url,
).href;

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function comparePaths(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function buildRevision({ folderEntries, siblingEntries, message }) {
  const trees = {};
  const root = new Map();

  function insertFile(relPath, entry) {
    const segments = relPath.split("/");
    let current = root;
    for (const segment of segments.slice(0, -1)) {
      if (!current.has(segment)) current.set(segment, new Map());
      current = current.get(segment);
    }
    current.set(segments[segments.length - 1], entry);
  }

  for (const entry of folderEntries) {
    insertFile(`${folder}/${entry.path}`, entry);
  }
  for (const entry of siblingEntries) {
    insertFile(`${siblingFolder}/${entry.path}`, entry);
  }

  function writeTree(entries) {
    const body = Buffer.concat(
      [...entries]
        .sort(([a], [b]) => comparePaths(a, b))
        .flatMap(([name, value]) => {
          const isDirectory = value instanceof Map;
          const id = isDirectory
            ? writeTree(value)
            : objectId("blob", value.bytes);
          const mode = isDirectory
            ? "40000"
            : value.executable
              ? "100755"
              : "100644";
          return [Buffer.from(`${mode} ${name}\0`), Buffer.from(id, "hex")];
        }),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  }

  const rootTree = writeTree(root);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );
  const commit = objectId("commit", commitBody);

  return {
    repository,
    folder,
    commit,
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: folderEntries.map((entry) => ({
      path: entry.path,
      kind: "file",
      executable: entry.executable,
      bytesBase64: entry.bytes.toString("base64"),
    })),
  };
}

function makeFixtures() {
  const rev1Entries = [
    {
      path: "SKILL.md",
      executable: false,
      bytes: Buffer.from("# Example Skill\nRevision one documentation.\n"),
    },
    {
      path: "data/config.json",
      executable: false,
      bytes: Buffer.from('{"revision":1,"flag":false}\n'),
    },
    {
      path: "scripts/helper.sh",
      executable: false,
      bytes: Buffer.from("# synthetic non-executable helper in rev1\n"),
    },
    {
      path: "scripts/run.sh",
      executable: true,
      bytes: Buffer.from("# synthetic executable runner in rev1\n"),
    },
  ];

  const rev2Entries = [
    {
      path: "SKILL.md",
      executable: false,
      bytes: Buffer.from("# Example Skill\nRevision two documentation.\n"),
    },
    {
      path: "data/config.json",
      executable: false,
      bytes: Buffer.from('{"revision":2,"flag":true}\n'),
    },
    {
      path: "scripts/helper.sh",
      executable: true,
      bytes: Buffer.from("# synthetic executable helper in rev2\n"),
    },
    {
      path: "scripts/run.sh",
      executable: false,
      bytes: Buffer.from("# synthetic non-executable runner in rev2\n"),
    },
  ];

  const rev3Entries = [
    {
      path: "SKILL.md",
      executable: false,
      bytes: Buffer.from("# Example Skill\nRevision three uncached.\n"),
    },
    {
      path: "data/config.json",
      executable: false,
      bytes: Buffer.from('{"revision":3,"flag":false}\n'),
    },
    {
      path: "scripts/helper.sh",
      executable: false,
      bytes: Buffer.from("# synthetic helper in rev3\n"),
    },
    {
      path: "scripts/run.sh",
      executable: true,
      bytes: Buffer.from("# synthetic runner in rev3\n"),
    },
  ];

  const siblingEntries = [
    {
      path: "SKILL.md",
      executable: false,
      bytes: Buffer.from("# Sibling Skill\nUncached sibling payload.\n"),
    },
  ];

  const rev1 = buildRevision({
    folderEntries: rev1Entries,
    siblingEntries,
    message: "synthetic revision one",
  });
  const rev2 = buildRevision({
    folderEntries: rev2Entries,
    siblingEntries,
    message: "synthetic revision two",
  });
  const rev3 = buildRevision({
    folderEntries: rev3Entries,
    siblingEntries,
    message: "synthetic revision three uncached",
  });

  return { rev1, rev2, rev3 };
}

const writerScript = `
import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { parentPort, workerData } from "node:worker_threads";

const { cacheModuleUrl, cacheRoot, revisions } = workerData;
const { cacheSkillFolder } = await import(cacheModuleUrl);

function comparePaths(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

async function inspectFolder(root) {
  const inventory = [];
  async function visit(dir, prefix) {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const rel = prefix ? prefix + "/" + entry.name : entry.name;
      const full = join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        throw new Error("Unexpected symlink in cached folder: " + rel);
      }
      if (entry.isDirectory()) {
        await visit(full, rel);
      } else if (entry.isFile()) {
        const info = await lstat(full);
        const bytes = await readFile(full);
        inventory.push({
          path: rel,
          bytesBase64: bytes.toString("base64"),
          executable: process.platform === "win32" ? null : (info.mode & 0o111) !== 0,
        });
      } else {
        throw new Error("Unexpected entry type in cached folder: " + rel);
      }
    }
  }
  await visit(root, "");
  return inventory.sort((a, b) => comparePaths(a.path, b.path));
}

const snapshotCalls = [];
const written = [];

for (const rev of revisions) {
  const result = await cacheSkillFolder({
    repository: rev.repository,
    folder: rev.folder,
    commit: rev.commit,
    cacheRoot,
    readSnapshot: async (identity) => {
      snapshotCalls.push({
        repository: identity.repository,
        folder: identity.folder,
        commit: identity.commit,
      });
      if (
        identity.repository !== rev.repository ||
        identity.folder !== rev.folder ||
        identity.commit !== rev.commit
      ) {
        throw new Error("Unexpected snapshot request in writer");
      }
      return {
        repository: rev.repository,
        folder: rev.folder,
        commit: rev.commit,
        complete: true,
        git: rev.git,
        entries: rev.entries.map((entry) => ({
          path: entry.path,
          kind: "file",
          executable: entry.executable,
          bytes: Buffer.from(entry.bytesBase64, "base64"),
        })),
      };
    },
  });

  written.push({
    identity: result.identity,
    path: result.path,
    files: result.files,
    inventory: await inspectFolder(result.path),
  });
}

parentPort.postMessage({
  type: "writer-done",
  snapshotCalls,
  written,
});
`;

const readerScript = `
import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { parentPort, workerData } from "node:worker_threads";

const { cacheModuleUrl, cacheRoot, cachedIdentities, siblingIdentities } = workerData;
const { cacheSkillFolder } = await import(cacheModuleUrl);

function comparePaths(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

async function inspectFolder(root) {
  const inventory = [];
  async function visit(dir, prefix) {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const rel = prefix ? prefix + "/" + entry.name : entry.name;
      const full = join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        throw new Error("Unexpected symlink in cached folder: " + rel);
      }
      if (entry.isDirectory()) {
        await visit(full, rel);
      } else if (entry.isFile()) {
        const info = await lstat(full);
        const bytes = await readFile(full);
        inventory.push({
          path: rel,
          bytesBase64: bytes.toString("base64"),
          executable: process.platform === "win32" ? null : (info.mode & 0o111) !== 0,
        });
      } else {
        throw new Error("Unexpected entry type in cached folder: " + rel);
      }
    }
  }
  await visit(root, "");
  return inventory.sort((a, b) => comparePaths(a.path, b.path));
}

const snapshotCalls = [];
const rejectingSnapshot = async (identity) => {
  snapshotCalls.push({
    repository: identity.repository,
    folder: identity.folder,
    commit: identity.commit,
  });
  throw new Error(
    "snapshot callback rejected offline request for " +
      identity.repository +
      " " +
      identity.folder +
      " " +
      identity.commit,
  );
};

const cached = [];
for (const identity of cachedIdentities) {
  const result = await cacheSkillFolder({
    repository: identity.repository,
    folder: identity.folder,
    commit: identity.commit,
    cacheRoot,
    readSnapshot: rejectingSnapshot,
  });
  cached.push({
    identity: result.identity,
    path: result.path,
    files: result.files,
    inventory: await inspectFolder(result.path),
  });
}

const rejectedSiblings = [];
for (const identity of siblingIdentities) {
  let rejectedMessage = null;
  try {
    await cacheSkillFolder({
      repository: identity.repository,
      folder: identity.folder,
      commit: identity.commit,
      cacheRoot,
      readSnapshot: rejectingSnapshot,
    });
  } catch (error) {
    rejectedMessage = error instanceof Error ? error.message : String(error);
  }
  rejectedSiblings.push({
    identity,
    rejectedMessage,
  });
}

parentPort.postMessage({
  type: "reader-done",
  cached,
  rejectedSiblings,
  snapshotCalls,
});
`;

async function runWorker(script, workerData) {
  const source = new URL(
    `data:text/javascript;base64,${Buffer.from(script, "utf8").toString("base64")}`,
  );
  const worker = new Worker(source, { workerData });
  const messages = [];
  const exited = new Promise((resolve, reject) => {
    worker.on("message", (msg) => messages.push(msg));
    worker.on("error", reject);
    worker.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Worker exited with non-zero code ${code}`));
    });
  });
  await exited;
  return messages;
}

function expectedInventory(revision) {
  return revision.entries
    .map((entry) => ({
      path: entry.path,
      bytesBase64: entry.bytesBase64,
      executable: process.platform === "win32" ? null : entry.executable,
    }))
    .sort((a, b) => comparePaths(a.path, b.path));
}

test("fresh reader worker reads two cached revisions in reverse order and rejects uncached siblings", async (t) => {
  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "folder-fresh-reader-handoff-")),
  );
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));

  const { rev1, rev2, rev3 } = makeFixtures();

  const rev1Identity = {
    repository: rev1.repository,
    folder: rev1.folder,
    commit: rev1.commit,
  };
  const rev2Identity = {
    repository: rev2.repository,
    folder: rev2.folder,
    commit: rev2.commit,
  };
  const siblingFolderIdentity = {
    repository: rev2.repository,
    folder: siblingFolder,
    commit: rev2.commit,
  };
  const uncachedCommitIdentity = {
    repository: rev3.repository,
    folder: rev3.folder,
    commit: rev3.commit,
  };

  assert.notEqual(rev1.commit, rev2.commit);
  assert.notEqual(rev2.commit, rev3.commit);
  assert.deepEqual(
    rev1.entries.map((entry) => entry.path).sort(comparePaths),
    rev2.entries.map((entry) => entry.path).sort(comparePaths),
  );

  // Step 1: Run writer worker to populate both revisions, then wait for exit.
  const writerMessages = await runWorker(writerScript, {
    cacheModuleUrl,
    cacheRoot,
    revisions: [rev1, rev2],
  });
  assert.equal(writerMessages.length, 1);
  const writerResult = writerMessages[0];
  assert.equal(writerResult.type, "writer-done");
  assert.deepEqual(writerResult.snapshotCalls, [rev1Identity, rev2Identity]);
  assert.equal(writerResult.written.length, 2);
  assert.deepEqual(writerResult.written[0].identity, rev1Identity);
  assert.deepEqual(writerResult.written[1].identity, rev2Identity);
  assert.notEqual(writerResult.written[0].path, writerResult.written[1].path);
  assert.deepEqual(writerResult.written[0].inventory, expectedInventory(rev1));
  assert.deepEqual(writerResult.written[1].inventory, expectedInventory(rev2));

  const cacheEntriesAfterWriter = (await readdir(cacheRoot)).sort(comparePaths);

  // Step 2: Start a brand new reader worker with no shared memory after writer has stopped.
  const readerMessages = await runWorker(readerScript, {
    cacheModuleUrl,
    cacheRoot,
    cachedIdentities: [rev2Identity, rev1Identity],
    siblingIdentities: [siblingFolderIdentity, uncachedCommitIdentity],
  });
  assert.equal(readerMessages.length, 1);
  const readerResult = readerMessages[0];
  assert.equal(readerResult.type, "reader-done");

  // Both cached revisions were served offline in reverse order with exact inventory, bytes, and modes.
  assert.equal(readerResult.cached.length, 2);
  const [readRev2, readRev1] = readerResult.cached;

  assert.deepEqual(readRev2.identity, rev2Identity);
  assert.deepEqual(readRev1.identity, rev1Identity);
  assert.notEqual(readRev2.path, readRev1.path);
  assert.equal(readRev2.path, writerResult.written[1].path);
  assert.equal(readRev1.path, writerResult.written[0].path);

  const expectedRev2 = expectedInventory(rev2);
  const expectedRev1 = expectedInventory(rev1);

  assert.deepEqual(
    readRev2.files,
    expectedRev2.map((entry) => entry.path),
  );
  assert.deepEqual(
    readRev1.files,
    expectedRev1.map((entry) => entry.path),
  );
  assert.deepEqual(readRev2.inventory, expectedRev2);
  assert.deepEqual(readRev1.inventory, expectedRev1);

  // Confirm identical filenames have distinct bytes and toggled executable flags across revisions.
  for (let i = 0; i < expectedRev1.length; i++) {
    assert.equal(readRev1.inventory[i].path, readRev2.inventory[i].path);
    assert.notEqual(
      readRev1.inventory[i].bytesBase64,
      readRev2.inventory[i].bytesBase64,
    );
  }
  if (process.platform !== "win32") {
    const rev1Run = readRev1.inventory.find(
      (entry) => entry.path === "scripts/run.sh",
    );
    const rev2Run = readRev2.inventory.find(
      (entry) => entry.path === "scripts/run.sh",
    );
    const rev1Helper = readRev1.inventory.find(
      (entry) => entry.path === "scripts/helper.sh",
    );
    const rev2Helper = readRev2.inventory.find(
      (entry) => entry.path === "scripts/helper.sh",
    );
    assert.equal(rev1Run.executable, true);
    assert.equal(rev2Run.executable, false);
    assert.equal(rev1Helper.executable, false);
    assert.equal(rev2Helper.executable, true);
  }

  // Uncached sibling folder and uncached sibling commit must hit the rejecting snapshot callback.
  assert.deepEqual(readerResult.snapshotCalls, [
    siblingFolderIdentity,
    uncachedCommitIdentity,
  ]);
  assert.equal(readerResult.rejectedSiblings.length, 2);
  for (const sibling of readerResult.rejectedSiblings) {
    assert.match(
      sibling.rejectedMessage ?? "",
      new RegExp(
        `snapshot callback rejected offline request for ${sibling.identity.repository} ${sibling.identity.folder} ${sibling.identity.commit}`,
      ),
    );
  }

  // Rejected sibling requests must leave no new files or staging directories in the cache root.
  const cacheEntriesAfterReader = (await readdir(cacheRoot)).sort(comparePaths);
  assert.deepEqual(cacheEntriesAfterReader, cacheEntriesAfterWriter);
});
