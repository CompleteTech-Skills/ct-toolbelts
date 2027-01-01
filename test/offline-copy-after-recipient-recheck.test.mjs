import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix, relative, sep } from "node:path";
import test from "node:test";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import {
  checkAvailability,
  chooseItems,
} from "../packages/core/src/unavailable-items.ts";

const REPOSITORY = "github.com/example-org/recheck-skills";
const CANONICAL_REPOSITORY = "example-org/recheck-skills";
const SHARED_FOLDER = "skills/site-check";

function hashObject(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function encodeTree(entries) {
  const sorted = [...entries].sort((a, b) => {
    const keyA = a[0] === "40000" ? `${a[1]}/` : a[1];
    const keyB = b[0] === "40000" ? `${b[1]}/` : b[1];
    return keyA < keyB ? -1 : keyA > keyB ? 1 : 0;
  });
  return Buffer.concat(
    sorted.flatMap(([mode, name, id]) => [
      Buffer.from(`${mode} ${name}\0`),
      Buffer.from(id, "hex"),
    ]),
  );
}

function buildRevision({ folder, parent, timestamp, message, fileSpecs }) {
  const trees = {};
  const saveTree = (entries) => {
    const body = encodeTree(entries);
    const id = hashObject("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const files = new Map();
  const dirChildren = new Map([[".", []]]);

  const ensureDir = (dirPath) => {
    if (dirChildren.has(dirPath)) return;
    const slash = dirPath.lastIndexOf("/");
    const parentDir = slash === -1 ? "." : dirPath.slice(0, slash);
    const name = slash === -1 ? dirPath : dirPath.slice(slash + 1);
    ensureDir(parentDir);
    dirChildren.set(dirPath, []);
    dirChildren.get(parentDir).push({ kind: "dir", name, path: dirPath });
  };

  for (const [path, raw, executable = false] of fileSpecs) {
    const bytes = Buffer.isBuffer(raw) ? Buffer.from(raw) : Buffer.from(raw);
    files.set(path, { bytes, executable });
    const slash = path.lastIndexOf("/");
    const dirPath = slash === -1 ? "." : path.slice(0, slash);
    const name = slash === -1 ? path : path.slice(slash + 1);
    ensureDir(dirPath);
    dirChildren.get(dirPath).push({
      kind: "file",
      name,
      mode: executable ? "100755" : "100644",
      id: hashObject("blob", bytes),
    });
  }

  const buildTree = (dirPath) => {
    const entries = dirChildren.get(dirPath).map((child) => {
      if (child.kind === "dir")
        return ["40000", child.name, buildTree(child.path)];
      return [child.mode, child.name, child.id];
    });
    return saveTree(entries);
  };

  let currentTree = buildTree(".");
  const segments = folder.split("/").reverse();
  for (const segment of segments) {
    currentTree = saveTree([["40000", segment, currentTree]]);
  }

  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const parentLine = parent ? `parent ${parent}\n` : "";
  const commitBody = Buffer.from(
    `tree ${currentTree}\n${parentLine}author ${author}\ncommitter ${author}\n\n${message}\n`,
  );
  const commit = hashObject("commit", commitBody);

  const snapshot = () => ({
    repository: REPOSITORY,
    folder,
    commit,
    complete: true,
    git: {
      commit: commitBody.toString("base64"),
      trees: { ...trees },
    },
    entries: [...files.entries()].map(([path, entry]) => ({
      path,
      kind: "file",
      executable: entry.executable,
      bytes: new Uint8Array(entry.bytes),
    })),
  });

  return { commit, folder, files, snapshot };
}

function createFixtureRevisions() {
  const older = buildRevision({
    folder: SHARED_FOLDER,
    timestamp: 1700000100,
    message: "Initial synthetic skill revision",
    fileSpecs: [
      [
        "SKILL.md",
        "---\nname: site-check\ndescription: Revision one fixture\n---\nUse v1 steps.\n",
      ],
      ["references/guide.md", "Guide version 1\n"],
      ["legacy.txt", "Only present in revision 1\n"],
    ],
  });

  const newer = buildRevision({
    folder: SHARED_FOLDER,
    parent: older.commit,
    timestamp: 1700000200,
    message: "Updated synthetic skill revision",
    fileSpecs: [
      [
        "SKILL.md",
        "---\nname: site-check\ndescription: Revision two fixture\n---\nUse v2 steps.\n",
      ],
      ["references/guide.md", "Guide version 2\n"],
      ["added.txt", "Only present in revision 2\n"],
    ],
  });

  return { older, newer };
}

async function createCacheRoot(t) {
  const raw = await mkdtemp(join(tmpdir(), "ct-toolbelts-recheck-"));
  const root = await realpath(raw);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function readStoredFiles(folderPath) {
  const found = new Map();
  async function visit(currentDir) {
    for (const entry of await readdir(currentDir, { withFileTypes: true })) {
      const fullPath = join(currentDir, entry.name);
      assert.equal(
        entry.isSymbolicLink(),
        false,
        `unexpected symlink: ${fullPath}`,
      );
      if (entry.isDirectory()) {
        await visit(fullPath);
      } else if (entry.isFile()) {
        const rel = relative(folderPath, fullPath).split(sep).join(posix.sep);
        found.set(rel, await readFile(fullPath));
      } else {
        assert.fail(`unexpected entry type: ${fullPath}`);
      }
    }
  }
  await visit(folderPath);
  return found;
}

async function assertExactCopy(cached, revision) {
  assert.deepEqual(cached.identity, {
    repository: CANONICAL_REPOSITORY,
    folder: revision.folder,
    commit: revision.commit,
  });

  const expectedNames = [...revision.files.keys()].sort();
  assert.deepEqual([...cached.files].sort(), expectedNames);

  const actual = await readStoredFiles(cached.path);
  assert.deepEqual([...actual.keys()].sort(), expectedNames);

  for (const name of expectedNames) {
    const expectedBytes = revision.files.get(name).bytes;
    const actualBytes = actual.get(name);
    assert.ok(actualBytes, `missing file ${name}`);
    assert.deepEqual(actualBytes, expectedBytes, `byte mismatch for ${name}`);
  }
}

async function cacheSnapshotEntries(cacheRoot) {
  return (await readdir(cacheRoot)).sort();
}

test("regaining access never turns an older cached folder into a hit and reopens both revisions offline", async (t) => {
  const cacheRoot = await createCacheRoot(t);
  const { older, newer } = createFixtureRevisions();

  // Seed only the older revision through cacheSkillFolder.
  let olderSeedReads = 0;
  const olderSeeded = await cacheSkillFolder({
    repository: REPOSITORY,
    folder: SHARED_FOLDER,
    commit: older.commit,
    cacheRoot,
    readSnapshot: async (identity) => {
      olderSeedReads += 1;
      assert.equal(identity.commit, older.commit);
      return older.snapshot();
    },
  });
  assert.equal(olderSeedReads, 1);
  await assertExactCopy(olderSeeded, older);

  const entriesAfterSeed = await cacheSnapshotEntries(cacheRoot);

  // Track changing in-memory access facts for the recipient.
  let repoAccessResult = "no-access";
  const facts = {
    repoAccess: (repo) => {
      assert.equal(repo, REPOSITORY);
      return repoAccessResult;
    },
    serverPresent: () => false,
  };

  const reviewedSkill = {
    kind: "skill",
    name: "site-check",
    repo: REPOSITORY,
    path: SHARED_FOLDER,
    commit: newer.commit,
  };

  // Denied: item is unavailable and no cache side effects occur.
  const denied = checkAvailability([reviewedSkill], facts);
  assert.deepEqual(denied.available, []);
  assert.equal(denied.unavailable.length, 1);
  assert.equal(denied.unavailable[0].reason, "repo-no-access");
  assert.deepEqual(denied.choices, ["cancel"]);
  assert.deepEqual(chooseItems(denied, "load-all"), {
    status: "needs-choice",
    items: [],
  });
  assert.deepEqual(chooseItems(denied, "cancel"), {
    status: "cancelled",
    items: [],
  });
  assert.deepEqual(await cacheSnapshotEntries(cacheRoot), entriesAfterSeed);

  // Unknown: still unavailable and no cache side effects occur.
  repoAccessResult = "unknown";
  const unknown = checkAvailability([reviewedSkill], facts);
  assert.deepEqual(unknown.available, []);
  assert.equal(unknown.unavailable.length, 1);
  assert.equal(unknown.unavailable[0].reason, "repo-not-checked");
  assert.deepEqual(unknown.choices, ["cancel"]);
  assert.deepEqual(await cacheSnapshotEntries(cacheRoot), entriesAfterSeed);

  // Recipient regains access: item is now available for exact-commit lookup.
  repoAccessResult = "readable";
  const regained = checkAvailability([reviewedSkill], facts);
  assert.deepEqual(regained.unavailable, []);
  assert.deepEqual(regained.choices, ["load-all", "cancel"]);
  const chosen = chooseItems(regained, "load-all");
  assert.deepEqual(chosen, { status: "continue", items: [reviewedSkill] });

  const selected = chosen.items[0];
  assert.equal(selected.commit, newer.commit);
  assert.notEqual(selected.commit, older.commit);

  // A successful access check must never turn the older cached copy into a hit.
  let missReads = 0;
  await assert.rejects(
    () =>
      cacheSkillFolder({
        repository: selected.repo,
        folder: selected.path,
        commit: selected.commit,
        cacheRoot,
        readSnapshot: async (identity) => {
          missReads += 1;
          assert.equal(identity.repository, CANONICAL_REPOSITORY);
          assert.equal(identity.folder, SHARED_FOLDER);
          assert.equal(identity.commit, newer.commit);
          throw new Error("missing-newer-revision");
        },
      }),
    /missing-newer-revision/,
  );
  assert.equal(missReads, 1);
  assert.deepEqual(await cacheSnapshotEntries(cacheRoot), entriesAfterSeed);

  // Supply only the missing revision through a counted fixture reader.
  let newerFetchReads = 0;
  const newerCached = await cacheSkillFolder({
    repository: selected.repo,
    folder: selected.path,
    commit: selected.commit,
    cacheRoot,
    readSnapshot: async (identity) => {
      newerFetchReads += 1;
      assert.equal(identity.repository, CANONICAL_REPOSITORY);
      assert.equal(identity.folder, SHARED_FOLDER);
      assert.equal(identity.commit, newer.commit);
      return newer.snapshot();
    },
  });
  assert.equal(newerFetchReads, 1);
  assert.notEqual(newerCached.path, olderSeeded.path);
  await assertExactCopy(newerCached, newer);

  // Reopen both revisions with the reader unavailable.
  let offlineReads = 0;
  const unavailableReader = async () => {
    offlineReads += 1;
    throw new Error("reader-unavailable-offline");
  };

  const reopenedNewer = await cacheSkillFolder({
    repository: selected.repo,
    folder: selected.path,
    commit: newer.commit,
    cacheRoot,
    readSnapshot: unavailableReader,
  });
  const reopenedOlder = await cacheSkillFolder({
    repository: REPOSITORY,
    folder: SHARED_FOLDER,
    commit: older.commit,
    cacheRoot,
    readSnapshot: unavailableReader,
  });

  assert.equal(offlineReads, 0);
  assert.notEqual(reopenedNewer.path, reopenedOlder.path);
  await assertExactCopy(reopenedNewer, newer);
  await assertExactCopy(reopenedOlder, older);
});

test("recheck with a throwing access check and partial selection fetches only the selected exact commit", async (t) => {
  const cacheRoot = await createCacheRoot(t);
  const { older, newer } = createFixtureRevisions();

  // Seed only the older copy.
  const olderCached = await cacheSkillFolder({
    repository: REPOSITORY,
    folder: SHARED_FOLDER,
    commit: older.commit,
    cacheRoot,
    readSnapshot: async () => older.snapshot(),
  });
  await assertExactCopy(olderCached, older);
  const entriesAfterSeed = await cacheSnapshotEntries(cacheRoot);

  const selectedSkill = {
    kind: "skill",
    name: "site-check",
    repo: REPOSITORY,
    path: SHARED_FOLDER,
    commit: newer.commit,
  };
  const blockedSkill = {
    kind: "skill",
    name: "private-skill",
    repo: "github.com/example-org/private-skills",
    path: "skills/private-check",
    commit: "f".repeat(40),
  };

  // A throwing repoAccess check reports unknown without touching the cache.
  const failedCheck = checkAvailability([selectedSkill, blockedSkill], {
    repoAccess: () => {
      throw new Error("access-check-offline");
    },
    serverPresent: () => false,
  });
  assert.deepEqual(failedCheck.available, []);
  assert.deepEqual(
    failedCheck.unavailable.map((entry) => entry.reason),
    ["repo-not-checked", "repo-not-checked"],
  );
  assert.deepEqual(failedCheck.choices, ["cancel"]);
  assert.deepEqual(await cacheSnapshotEntries(cacheRoot), entriesAfterSeed);

  // Only the rechecked skill becomes readable; the sibling remains denied.
  const partialCheck = checkAvailability([selectedSkill, blockedSkill], {
    repoAccess: (repo) => (repo === REPOSITORY ? "readable" : "no-access"),
    serverPresent: () => false,
  });
  assert.deepEqual(partialCheck.available, [selectedSkill]);
  assert.equal(partialCheck.unavailable.length, 1);
  assert.equal(partialCheck.unavailable[0].item, blockedSkill);
  assert.equal(partialCheck.unavailable[0].reason, "repo-no-access");
  assert.deepEqual(partialCheck.choices, ["load-rest", "cancel"]);

  const chosen = chooseItems(partialCheck, "load-rest");
  assert.deepEqual(chosen, { status: "continue", items: [selectedSkill] });

  const requestedCommits = [];
  const newerCached = await cacheSkillFolder({
    repository: chosen.items[0].repo,
    folder: chosen.items[0].path,
    commit: chosen.items[0].commit,
    cacheRoot,
    readSnapshot: async (identity) => {
      requestedCommits.push(identity.commit);
      if (identity.commit === newer.commit) return newer.snapshot();
      throw new Error(`unexpected commit requested: ${identity.commit}`);
    },
  });
  assert.deepEqual(requestedCommits, [newer.commit]);

  // Verify both copies independently with the reader completely unavailable.
  let offlineReads = 0;
  const offlineReader = async () => {
    offlineReads += 1;
    throw new Error("reader-unavailable");
  };
  const reopenedOlder = await cacheSkillFolder({
    repository: REPOSITORY,
    folder: SHARED_FOLDER,
    commit: older.commit,
    cacheRoot,
    readSnapshot: offlineReader,
  });
  const reopenedNewer = await cacheSkillFolder({
    repository: REPOSITORY,
    folder: SHARED_FOLDER,
    commit: newer.commit,
    cacheRoot,
    readSnapshot: offlineReader,
  });
  assert.equal(offlineReads, 0);
  assert.notEqual(newerCached.path, olderCached.path);
  await assertExactCopy(reopenedOlder, older);
  await assertExactCopy(reopenedNewer, newer);
});
