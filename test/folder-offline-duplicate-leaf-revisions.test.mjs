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
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/duplicate-leaf-revisions";
const folder = "skills/duplicate-leaf-demo";

function comparePaths(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareGitNames(a, b) {
  const keyA = a.isDir ? `${a.name}/` : a.name;
  const keyB = b.isDir ? `${b.name}/` : b.name;
  return comparePaths(keyA, keyB);
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function gitObjectId(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`, "utf8"))
    .update(body)
    .digest("hex");
}

function buildSnapshot(files, { parent, message, timestamp }) {
  const trees = {};
  const writeTree = (items) => {
    const sorted = [...items].sort(compareGitNames);
    const body = Buffer.concat(
      sorted.flatMap(({ mode, name, id }) => [
        Buffer.from(`${mode} ${name}\0`, "utf8"),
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
    const blobId = gitObjectId("blob", file.bytes);
    node.set(segments.at(-1), {
      mode: file.executable ? "100755" : "100644",
      id: blobId,
    });
  }

  const encodeDirectory = (node) =>
    writeTree(
      [...node.entries()].map(([name, value]) =>
        value instanceof Map
          ? { mode: "40000", name, id: encodeDirectory(value), isDir: true }
          : { mode: value.mode, name, id: value.id, isDir: false },
      ),
    );

  let treeId = encodeDirectory(root);
  for (const segment of folder.split("/").reverse()) {
    treeId = writeTree([
      { mode: "40000", name: segment, id: treeId, isDir: true },
    ]);
  }

  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const commitBody = Buffer.from(
    `tree ${treeId}\n${parent ? `parent ${parent}\n` : ""}author ${author}\ncommitter ${author}\n\n${message}\n`,
    "utf8",
  );
  const commit = gitObjectId("commit", commitBody);
  const entries = files
    .map((file) => ({
      path: file.path,
      kind: "file",
      executable: file.executable,
      bytes: Buffer.from(file.bytes),
    }))
    .sort((a, b) => comparePaths(a.path, b.path));

  return {
    repository,
    folder,
    commit,
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries,
  };
}

function expectedDirectories(entries) {
  const dirs = new Set();
  for (const entry of entries) {
    const segments = entry.path.split("/");
    for (let i = 1; i < segments.length; i += 1) {
      dirs.add(segments.slice(0, i).join("/"));
    }
  }
  return [...dirs].sort(comparePaths);
}

async function listPayload(rootPath) {
  const files = [];
  const directories = [];
  async function walk(current) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const fullPath = join(current, entry.name);
      const relPath = relative(rootPath, fullPath).split(sep).join("/");
      if (entry.isDirectory()) {
        directories.push(relPath);
        await walk(fullPath);
      } else {
        files.push(relPath);
      }
    }
  }
  await walk(rootPath);
  return {
    files: files.sort(comparePaths),
    directories: directories.sort(comparePaths),
  };
}

async function assertRevision(cached, expected, label) {
  assert.deepEqual(
    cached.identity,
    {
      repository: expected.repository,
      folder: expected.folder,
      commit: expected.commit,
    },
    `${label}: identity mismatch`,
  );

  const expectedPaths = expected.entries
    .map((entry) => entry.path)
    .sort(comparePaths);
  assert.deepEqual(
    cached.files,
    expectedPaths,
    `${label}: cached.files mismatch`,
  );

  const stored = await listPayload(cached.path);
  assert.deepEqual(
    stored.files,
    expectedPaths,
    `${label}: stored files mismatch`,
  );
  assert.deepEqual(
    stored.directories,
    expectedDirectories(expected.entries),
    `${label}: stored directories mismatch`,
  );

  const manifestPath = join(dirname(cached.path), "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  assert.equal(manifest.complete, true, `${label}: manifest.complete mismatch`);
  assert.deepEqual(
    manifest.identity,
    cached.identity,
    `${label}: manifest.identity mismatch`,
  );
  const expectedManifestFiles = expected.entries
    .map((entry) => ({
      path: entry.path,
      sha256: sha256(entry.bytes),
      executable: entry.executable,
    }))
    .sort((a, b) => comparePaths(a.path, b.path));
  assert.deepEqual(
    [...manifest.files].sort((a, b) => comparePaths(a.path, b.path)),
    expectedManifestFiles,
    `${label}: manifest.files mismatch`,
  );

  for (const entry of expected.entries) {
    const filePath = join(cached.path, ...entry.path.split("/"));
    const bytes = await readFile(filePath);
    assert.deepEqual(
      bytes,
      entry.bytes,
      `${label}: bytes mismatch for ${entry.path}`,
    );
    if (process.platform !== "win32") {
      const info = await lstat(filePath);
      assert.equal(
        info.isFile(),
        true,
        `${label}: expected regular file for ${entry.path}`,
      );
      assert.equal(
        info.mode & 0o777,
        entry.executable ? 0o755 : 0o644,
        `${label}: mode mismatch for ${entry.path}`,
      );
    }
  }
}

function makeSubdirEntries(subdir, { note, script, runExecutable, empty }) {
  return [
    { path: `${subdir}/empty.txt`, bytes: empty, executable: false },
    { path: `${subdir}/note.txt`, bytes: note, executable: false },
    { path: `${subdir}/run.sh`, bytes: script, executable: runExecutable },
  ];
}

test("duplicate-leaf subdirectory copies replay independently offline across revisions", async (t) => {
  const tempRoot = await realpath(
    await mkdtemp(join(tmpdir(), "folder-offline-duplicate-leaf-")),
  );
  t.after(() => rm(tempRoot, { recursive: true, force: true }));
  const cacheRoot = join(tempRoot, "cache");

  const skillHeader = Buffer.from(
    "---\nname: duplicate-leaf-demo\ndescription: Synthetic duplicate leaf fixture\n---\nNo files executed.\n",
    "utf8",
  );
  const sharedNote = Buffer.from("shared note v1\n", "utf8");
  const sharedScript = Buffer.from("#!/bin/sh\necho fixture-v1\n", "utf8");
  const emptyBytes = Buffer.alloc(0);

  const alphaChangedNote = Buffer.from("alpha note v2\n", "utf8");
  const alphaChangedScript = Buffer.from("#!/bin/sh\necho alpha-v2\n", "utf8");
  const intermediateBetaNote = Buffer.from("beta intermediate v3\n", "utf8");
  const intermediateEmptyFilled = Buffer.from("alpha filled at v3\n", "utf8");

  // rev1: both subdirectories have identically named files with identical bytes and modes.
  const rev1 = buildSnapshot(
    [
      { path: "SKILL.md", bytes: skillHeader, executable: false },
      ...makeSubdirEntries("alpha", {
        note: sharedNote,
        script: sharedScript,
        runExecutable: true,
        empty: emptyBytes,
      }),
      ...makeSubdirEntries("beta", {
        note: sharedNote,
        script: sharedScript,
        runExecutable: true,
        empty: emptyBytes,
      }),
    ],
    {
      message: "initial identical copies in alpha and beta",
      timestamp: 1700001000,
    },
  );

  // rev2: change just one copy (alpha); beta stays identical to rev1.
  const rev2 = buildSnapshot(
    [
      { path: "SKILL.md", bytes: skillHeader, executable: false },
      ...makeSubdirEntries("alpha", {
        note: alphaChangedNote,
        script: alphaChangedScript,
        runExecutable: false,
        empty: emptyBytes,
      }),
      ...makeSubdirEntries("beta", {
        note: sharedNote,
        script: sharedScript,
        runExecutable: true,
        empty: emptyBytes,
      }),
    ],
    {
      parent: rev1.commit,
      message: "modify alpha copy only and drop executable bit",
      timestamp: 1700002000,
    },
  );

  // rev3 (intermediate, left uncached initially): both copies diverge further.
  const rev3 = buildSnapshot(
    [
      { path: "SKILL.md", bytes: skillHeader, executable: false },
      ...makeSubdirEntries("alpha", {
        note: alphaChangedNote,
        script: alphaChangedScript,
        runExecutable: false,
        empty: intermediateEmptyFilled,
      }),
      ...makeSubdirEntries("beta", {
        note: intermediateBetaNote,
        script: sharedScript,
        runExecutable: true,
        empty: emptyBytes,
      }),
    ],
    {
      parent: rev2.commit,
      message: "intermediate divergence in both subdirectories",
      timestamp: 1700003000,
    },
  );

  // rev4: remove the other copy (beta) while alpha keeps its changed copy.
  const rev4 = buildSnapshot(
    [
      { path: "SKILL.md", bytes: skillHeader, executable: false },
      ...makeSubdirEntries("alpha", {
        note: alphaChangedNote,
        script: alphaChangedScript,
        runExecutable: false,
        empty: emptyBytes,
      }),
    ],
    {
      parent: rev3.commit,
      message: "remove beta copy",
      timestamp: 1700004000,
    },
  );

  // rev5: restore both copies with matching names, bytes, modes, and empty files.
  const rev5 = buildSnapshot(
    [
      { path: "SKILL.md", bytes: skillHeader, executable: false },
      ...makeSubdirEntries("alpha", {
        note: sharedNote,
        script: sharedScript,
        runExecutable: true,
        empty: emptyBytes,
      }),
      ...makeSubdirEntries("beta", {
        note: sharedNote,
        script: sharedScript,
        runExecutable: true,
        empty: emptyBytes,
      }),
    ],
    {
      parent: rev4.commit,
      message: "restore both identical copies",
      timestamp: 1700005000,
    },
  );

  const allRevisions = [rev1, rev2, rev3, rev4, rev5];
  assert.equal(
    new Set(allRevisions.map((rev) => rev.commit)).size,
    allRevisions.length,
    "all fixture revisions must have distinct commit IDs",
  );

  const snapshotByCommit = new Map(
    allRevisions.map((rev) => [rev.commit, rev]),
  );
  const onlineCalls = [];
  const supplySnapshot = async (identity) => {
    onlineCalls.push(`${identity.folder}@${identity.commit}`);
    const snapshot = snapshotByCommit.get(identity.commit);
    assert.ok(snapshot, `unexpected snapshot request for ${identity.commit}`);
    return snapshot;
  };

  const load = (commit, readSnapshot) =>
    cacheSkillFolder({ repository, folder, commit, cacheRoot, readSnapshot });

  // Populate the cache in nonchronological order, omitting intermediate rev3.
  const populateOrder = [
    ["rev5", rev5],
    ["rev2", rev2],
    ["rev4", rev4],
    ["rev1", rev1],
  ];
  for (const [label, revision] of populateOrder) {
    const cached = await load(revision.commit, supplySnapshot);
    await assertRevision(cached, revision, `populate ${label}`);
  }
  assert.deepEqual(
    onlineCalls,
    populateOrder.map(([, rev]) => `${folder}@${rev.commit}`),
  );

  // Reopen every cached pin with a source that records and fails every call.
  const offlineCalls = [];
  const failOnAnyCall = async (identity) => {
    offlineCalls.push(`${identity.folder}@${identity.commit}`);
    throw new Error(`unexpected offline fetch for ${identity.commit}`);
  };

  const reopenOrder = [
    ["rev1", rev1],
    ["rev4", rev4],
    ["rev2", rev2],
    ["rev5", rev5],
  ];
  for (const [label, revision] of reopenOrder) {
    const reopened = await load(revision.commit, failOnAnyCall);
    await assertRevision(reopened, revision, `reopen ${label}`);
  }
  assert.deepEqual(offlineCalls, []);

  // The uncached intermediate commit must stay missing until explicitly supplied.
  await assert.rejects(
    load(rev3.commit, failOnAnyCall),
    new RegExp(`unexpected offline fetch for ${rev3.commit}`),
  );
  assert.deepEqual(offlineCalls, [`${folder}@${rev3.commit}`]);

  // Cached revisions remain readable offline after the missed intermediate lookup.
  await assertRevision(
    await load(rev2.commit, failOnAnyCall),
    rev2,
    "reopen rev2 after rev3 miss",
  );
  await assertRevision(
    await load(rev4.commit, failOnAnyCall),
    rev4,
    "reopen rev4 after rev3 miss",
  );
  assert.equal(offlineCalls.length, 1);

  // Explicitly supplying the intermediate commit populates it cleanly.
  const loadedRev3 = await load(rev3.commit, supplySnapshot);
  await assertRevision(loadedRev3, rev3, "populate rev3");
  assert.equal(onlineCalls.at(-1), `${folder}@${rev3.commit}`);

  // Once supplied, the intermediate commit also reopens offline without source calls.
  const reopenedRev3 = await load(rev3.commit, failOnAnyCall);
  await assertRevision(reopenedRev3, rev3, "reopen rev3 offline");
  assert.equal(offlineCalls.length, 1);
});
