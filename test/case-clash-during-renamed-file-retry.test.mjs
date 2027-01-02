import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runRenamedFileRetry } from "../packages/core/src/folder-retry-renamed-files.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/case-clash-retry";
const mainFolder = "skills/alpha";
const siblingFolder = "skills/beta";

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");
}

function makeCommitSnapshot({ folder, message, files }) {
  const root = new Map();
  for (const [path, bytes] of Object.entries(files)) {
    const parts = `${folder}/${path}`.split("/");
    let node = root;
    for (const segment of parts.slice(0, -1)) {
      if (!node.has(segment)) node.set(segment, new Map());
      node = node.get(segment);
    }
    node.set(parts.at(-1), Buffer.from(bytes));
  }
  const trees = {};
  const buildTree = (directory) => {
    const entries = [...directory]
      .sort(([left], [right]) => {
        const leftIsDir = directory.get(left) instanceof Map;
        const rightIsDir = directory.get(right) instanceof Map;
        return Buffer.compare(
          Buffer.from(`${left}${leftIsDir ? "/" : ""}`),
          Buffer.from(`${right}${rightIsDir ? "/" : ""}`),
        );
      })
      .map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, buildTree(value)]
          : ["100644", name, objectId("blob", value)],
      );
    const body = Buffer.concat(
      entries.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };
  const rootTree = buildTree(root);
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
    entries: Object.entries(files).map(([path, bytes]) => ({
      path,
      kind: "file",
      executable: false,
      bytes: Buffer.from(bytes),
    })),
  };
}

function summarize(results) {
  return results.map(({ requestIndex, fileIndex, identity, path, status }) => ({
    requestIndex,
    fileIndex,
    folder: identity.folder,
    commit: identity.commit,
    path,
    status,
  }));
}

async function withTempCache(t) {
  const rawRoot = await mkdtemp(join(tmpdir(), "case-clash-retry-"));
  const root = await realpath(rawRoot);
  t.after(() => rm(rawRoot, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot);
  return cacheRoot;
}

async function listCacheState(cacheRoot) {
  const names = (await readdir(cacheRoot)).sort();
  const records = names.filter((name) => /^[a-f0-9]{64}$/.test(name));
  const entryDirs = names.filter((name) => name.startsWith(".entry-"));
  const publishedEntries = [];
  for (const record of records) {
    const content = await readFile(join(cacheRoot, record), "utf8");
    const match = /^([a-f0-9]{64}) ([a-f0-9-]{36}) ([a-f0-9]{64})$/.exec(
      content,
    );
    assert.ok(match, `unexpected publication record format for ${record}`);
    publishedEntries.push(`.entry-${match[2]}`);
  }
  publishedEntries.sort();
  return {
    records,
    entryDirs,
    orphanedEntries: entryDirs.filter(
      (name) => !publishedEntries.includes(name),
    ),
  };
}

test("selective retry refuses companion files differing only in case and keeps unaffected pins usable offline", async (t) => {
  const cacheRoot = await withTempCache(t);

  const olderBytes = Buffer.from("older single spelling bytes\n");
  const lowerBytes = Buffer.from("conflicting lower spelling\n");
  const upperBytes = Buffer.from("conflicting upper spelling\n");
  const siblingBytes = Buffer.from("unaffected sibling bytes\n");
  const recoveryBytes = Buffer.from("valid recovered companion bytes\n");

  const olderSnap = makeCommitSnapshot({
    folder: mainFolder,
    message: "older revision with single companion spelling",
    files: {
      "SKILL.md": Buffer.from("# Alpha\n"),
      "ref/notes.md": olderBytes,
    },
  });
  const clashSnap = makeCommitSnapshot({
    folder: mainFolder,
    message: "missing revision with case-colliding companion names",
    files: {
      "SKILL.md": Buffer.from("# Alpha\n"),
      "ref/notes.md": lowerBytes,
      "ref/Notes.md": upperBytes,
    },
  });
  const siblingSnap = makeCommitSnapshot({
    folder: siblingFolder,
    message: "unaffected sibling revision",
    files: {
      "SKILL.md": Buffer.from("# Beta\n"),
      "companion.md": siblingBytes,
    },
  });
  const recoverySnap = makeCommitSnapshot({
    folder: mainFolder,
    message: "separate valid revision with renamed companion",
    files: {
      "SKILL.md": Buffer.from("# Alpha\n"),
      "ref/guide.md": recoveryBytes,
    },
  });
  const otherMissingCommit = "d".repeat(40);

  const snapshots = new Map(
    [olderSnap, clashSnap, siblingSnap, recoverySnap].map((snap) => [
      `${snap.folder}@${snap.commit}`,
      snap,
    ]),
  );

  let clashAvailable = false;
  const readCalls = [];
  const readSnapshot = async (identity) => {
    readCalls.push(`${identity.folder}@${identity.commit}`);
    if (identity.commit === clashSnap.commit && !clashAvailable) {
      throw new Error("missing revision temporarily unavailable");
    }
    const found = snapshots.get(`${identity.folder}@${identity.commit}`);
    if (!found) throw new Error("commit not found");
    return found;
  };

  const run = await runRenamedFileRetry({
    requests: [
      {
        repository,
        folder: mainFolder,
        commit: olderSnap.commit,
        files: ["ref/notes.md", "ref/Notes.md"],
      },
      {
        repository,
        folder: mainFolder,
        commit: clashSnap.commit,
        files: ["ref/notes.md"],
      },
      {
        repository,
        folder: siblingFolder,
        commit: siblingSnap.commit,
        files: ["companion.md"],
      },
      {
        repository,
        folder: mainFolder,
        commit: otherMissingCommit,
        files: ["ref/notes.md"],
      },
    ],
    cacheRoot,
    readSnapshot,
  });

  assert.deepEqual(summarize(run.results), [
    {
      requestIndex: 0,
      fileIndex: 0,
      folder: mainFolder,
      commit: olderSnap.commit,
      path: "ref/notes.md",
      status: "read",
    },
    {
      requestIndex: 0,
      fileIndex: 1,
      folder: mainFolder,
      commit: olderSnap.commit,
      path: "ref/Notes.md",
      status: "missing-file",
    },
    {
      requestIndex: 1,
      fileIndex: 0,
      folder: mainFolder,
      commit: clashSnap.commit,
      path: "ref/notes.md",
      status: "missing-pin",
    },
    {
      requestIndex: 2,
      fileIndex: 0,
      folder: siblingFolder,
      commit: siblingSnap.commit,
      path: "companion.md",
      status: "read",
    },
    {
      requestIndex: 3,
      fileIndex: 0,
      folder: mainFolder,
      commit: otherMissingCommit,
      path: "ref/notes.md",
      status: "missing-pin",
    },
  ]);

  const initialOlderBytes = run.results[0].bytes;
  const initialSiblingBytes = run.results[3].bytes;
  assert.deepEqual(Buffer.from(initialOlderBytes), olderBytes);
  assert.deepEqual(Buffer.from(initialSiblingBytes), siblingBytes);

  // Selective retry returns the case-colliding snapshot for only request 1.
  clashAvailable = true;
  readCalls.length = 0;
  const afterRetry = await run.retryFailedPins([1]);

  assert.deepEqual(readCalls, [`${mainFolder}@${clashSnap.commit}`]);
  assert.deepEqual(summarize(afterRetry), [
    {
      requestIndex: 0,
      fileIndex: 0,
      folder: mainFolder,
      commit: olderSnap.commit,
      path: "ref/notes.md",
      status: "read",
    },
    {
      requestIndex: 0,
      fileIndex: 1,
      folder: mainFolder,
      commit: olderSnap.commit,
      path: "ref/Notes.md",
      status: "missing-file",
    },
    {
      requestIndex: 1,
      fileIndex: 0,
      folder: mainFolder,
      commit: clashSnap.commit,
      path: "ref/notes.md",
      status: "missing-pin",
    },
    {
      requestIndex: 2,
      fileIndex: 0,
      folder: siblingFolder,
      commit: siblingSnap.commit,
      path: "companion.md",
      status: "read",
    },
    {
      requestIndex: 3,
      fileIndex: 0,
      folder: mainFolder,
      commit: otherMissingCommit,
      path: "ref/notes.md",
      status: "missing-pin",
    },
  ]);
  assert.strictEqual(afterRetry[0].bytes, initialOlderBytes);
  assert.strictEqual(afterRetry[3].bytes, initialSiblingBytes);

  // Direct cache check confirms rejection is due to portable path collision.
  await assert.rejects(
    cacheSkillFolder({
      repository,
      folder: mainFolder,
      commit: clashSnap.commit,
      cacheRoot,
      readSnapshot: async () => clashSnap,
    }),
    /Duplicate portable snapshot path/,
  );

  // Only the two valid pins exist in cache, with no orphaned entry folder.
  const stateAfterClash = await listCacheState(cacheRoot);
  assert.equal(stateAfterClash.records.length, 2);
  assert.equal(stateAfterClash.entryDirs.length, 2);
  assert.deepEqual(stateAfterClash.orphanedEntries, []);

  // Offline replay hits valid pins without invoking the reader and misses clashSnap.
  const offlineCalls = [];
  const offline = await runRenamedFileRetry({
    requests: [
      {
        repository,
        folder: mainFolder,
        commit: olderSnap.commit,
        files: ["ref/notes.md", "ref/Notes.md"],
      },
      {
        repository,
        folder: mainFolder,
        commit: clashSnap.commit,
        files: ["ref/notes.md", "ref/Notes.md"],
      },
      {
        repository,
        folder: siblingFolder,
        commit: siblingSnap.commit,
        files: ["companion.md"],
      },
    ],
    cacheRoot,
    readSnapshot: async (identity) => {
      offlineCalls.push(`${identity.folder}@${identity.commit}`);
      throw new Error("offline cache miss");
    },
  });

  assert.deepEqual(offlineCalls, [`${mainFolder}@${clashSnap.commit}`]);
  assert.deepEqual(summarize(offline.results), [
    {
      requestIndex: 0,
      fileIndex: 0,
      folder: mainFolder,
      commit: olderSnap.commit,
      path: "ref/notes.md",
      status: "read",
    },
    {
      requestIndex: 0,
      fileIndex: 1,
      folder: mainFolder,
      commit: olderSnap.commit,
      path: "ref/Notes.md",
      status: "missing-file",
    },
    {
      requestIndex: 1,
      fileIndex: 0,
      folder: mainFolder,
      commit: clashSnap.commit,
      path: "ref/notes.md",
      status: "missing-pin",
    },
    {
      requestIndex: 1,
      fileIndex: 1,
      folder: mainFolder,
      commit: clashSnap.commit,
      path: "ref/Notes.md",
      status: "missing-pin",
    },
    {
      requestIndex: 2,
      fileIndex: 0,
      folder: siblingFolder,
      commit: siblingSnap.commit,
      path: "companion.md",
      status: "read",
    },
  ]);
  assert.deepEqual(Buffer.from(offline.results[0].bytes), olderBytes);
  assert.deepEqual(Buffer.from(offline.results[4].bytes), siblingBytes);

  // Recovery with a separate valid revision succeeds on selective retry.
  let recoveryAvailable = false;
  const recoveryCalls = [];
  const recoveryRun = await runRenamedFileRetry({
    requests: [
      {
        repository,
        folder: mainFolder,
        commit: olderSnap.commit,
        files: ["ref/notes.md"],
      },
      {
        repository,
        folder: mainFolder,
        commit: recoverySnap.commit,
        files: ["ref/guide.md", "ref/notes.md"],
      },
      {
        repository,
        folder: siblingFolder,
        commit: siblingSnap.commit,
        files: ["companion.md"],
      },
    ],
    cacheRoot,
    readSnapshot: async (identity) => {
      recoveryCalls.push(`${identity.folder}@${identity.commit}`);
      if (identity.commit === recoverySnap.commit && !recoveryAvailable) {
        throw new Error("recovery revision temporarily unavailable");
      }
      const found = snapshots.get(`${identity.folder}@${identity.commit}`);
      if (!found) throw new Error("commit not found");
      return found;
    },
  });

  assert.deepEqual(recoveryCalls, [`${mainFolder}@${recoverySnap.commit}`]);
  assert.equal(recoveryRun.results[0].status, "read");
  assert.equal(recoveryRun.results[1].status, "missing-pin");
  assert.equal(recoveryRun.results[2].status, "missing-pin");
  assert.equal(recoveryRun.results[3].status, "read");

  recoveryAvailable = true;
  recoveryCalls.length = 0;
  const recovered = await recoveryRun.retryFailedPins([1]);

  assert.deepEqual(recoveryCalls, [`${mainFolder}@${recoverySnap.commit}`]);
  assert.deepEqual(summarize(recovered), [
    {
      requestIndex: 0,
      fileIndex: 0,
      folder: mainFolder,
      commit: olderSnap.commit,
      path: "ref/notes.md",
      status: "read",
    },
    {
      requestIndex: 1,
      fileIndex: 0,
      folder: mainFolder,
      commit: recoverySnap.commit,
      path: "ref/guide.md",
      status: "read",
    },
    {
      requestIndex: 1,
      fileIndex: 1,
      folder: mainFolder,
      commit: recoverySnap.commit,
      path: "ref/notes.md",
      status: "missing-file",
    },
    {
      requestIndex: 2,
      fileIndex: 0,
      folder: siblingFolder,
      commit: siblingSnap.commit,
      path: "companion.md",
      status: "read",
    },
  ]);
  assert.deepEqual(Buffer.from(recovered[0].bytes), olderBytes);
  assert.deepEqual(Buffer.from(recovered[1].bytes), recoveryBytes);
  assert.deepEqual(Buffer.from(recovered[3].bytes), siblingBytes);

  // Final cache contains only the three valid pins (older, sibling, recovery).
  const finalState = await listCacheState(cacheRoot);
  assert.equal(finalState.records.length, 3);
  assert.equal(finalState.entryDirs.length, 3);
  assert.deepEqual(finalState.orphanedEntries, []);

  // Offline replay serves all three valid pins with reader disabled.
  let warmCalls = 0;
  const warm = await runRenamedFileRetry({
    requests: [
      {
        repository,
        folder: mainFolder,
        commit: olderSnap.commit,
        files: ["ref/notes.md"],
      },
      {
        repository,
        folder: mainFolder,
        commit: recoverySnap.commit,
        files: ["ref/guide.md"],
      },
      {
        repository,
        folder: siblingFolder,
        commit: siblingSnap.commit,
        files: ["companion.md"],
      },
    ],
    cacheRoot,
    readSnapshot: async () => {
      warmCalls += 1;
      throw new Error("reader must not be called for cached valid pins");
    },
  });
  assert.equal(warmCalls, 0);
  assert.deepEqual(Buffer.from(warm.results[0].bytes), olderBytes);
  assert.deepEqual(Buffer.from(warm.results[1].bytes), recoveryBytes);
  assert.deepEqual(Buffer.from(warm.results[2].bytes), siblingBytes);
});

test("selective retry refuses companion parent folders differing only in case", async (t) => {
  const cacheRoot = await withTempCache(t);

  const olderBytes = Buffer.from("older docs guide bytes\n");
  const validBytes = Buffer.from("recovered docs guide bytes\n");

  const olderSnap = makeCommitSnapshot({
    folder: mainFolder,
    message: "older revision with lowercase parent folder",
    files: {
      "SKILL.md": Buffer.from("# Alpha\n"),
      "docs/guide.md": olderBytes,
    },
  });
  const dirClashSnap = makeCommitSnapshot({
    folder: mainFolder,
    message: "missing revision with case-colliding parent folders",
    files: {
      "SKILL.md": Buffer.from("# Alpha\n"),
      "docs/guide.md": Buffer.from("lower parent\n"),
      "Docs/guide.md": Buffer.from("upper parent\n"),
    },
  });
  const validSnap = makeCommitSnapshot({
    folder: mainFolder,
    message: "separate valid revision after parent folder clash",
    files: {
      "SKILL.md": Buffer.from("# Alpha\n"),
      "docs/guide.md": validBytes,
    },
  });

  const snapshots = new Map(
    [olderSnap, dirClashSnap, validSnap].map((snap) => [snap.commit, snap]),
  );

  let clashAvailable = false;
  const calls = [];
  const run = await runRenamedFileRetry({
    requests: [
      {
        repository,
        folder: mainFolder,
        commit: olderSnap.commit,
        files: ["docs/guide.md", "Docs/guide.md"],
      },
      {
        repository,
        folder: mainFolder,
        commit: dirClashSnap.commit,
        files: ["docs/guide.md"],
      },
    ],
    cacheRoot,
    readSnapshot: async (identity) => {
      calls.push(identity.commit);
      if (identity.commit === dirClashSnap.commit && !clashAvailable) {
        throw new Error("missing revision unavailable");
      }
      const found = snapshots.get(identity.commit);
      if (!found) throw new Error("commit not found");
      return found;
    },
  });

  assert.equal(run.results[0].status, "read");
  assert.equal(run.results[1].status, "missing-file");
  assert.equal(run.results[2].status, "missing-pin");

  clashAvailable = true;
  calls.length = 0;
  const retried = await run.retryFailedPins([1]);

  assert.deepEqual(calls, [dirClashSnap.commit]);
  assert.equal(retried[2].status, "missing-pin");
  assert.deepEqual(Buffer.from(retried[0].bytes), olderBytes);

  await assert.rejects(
    cacheSkillFolder({
      repository,
      folder: mainFolder,
      commit: dirClashSnap.commit,
      cacheRoot,
      readSnapshot: async () => dirClashSnap,
    }),
    /Duplicate portable snapshot path/,
  );

  const state = await listCacheState(cacheRoot);
  assert.equal(state.records.length, 1);
  assert.equal(state.entryDirs.length, 1);
  assert.deepEqual(state.orphanedEntries, []);

  // Offline replay confirms valid revision works and conflicting revision never became usable.
  const offlineCalls = [];
  const replay = await runRenamedFileRetry({
    requests: [
      {
        repository,
        folder: mainFolder,
        commit: olderSnap.commit,
        files: ["docs/guide.md"],
      },
      {
        repository,
        folder: mainFolder,
        commit: dirClashSnap.commit,
        files: ["docs/guide.md"],
      },
    ],
    cacheRoot,
    readSnapshot: async (identity) => {
      offlineCalls.push(identity.commit);
      throw new Error("offline miss");
    },
  });
  assert.deepEqual(offlineCalls, [dirClashSnap.commit]);
  assert.equal(replay.results[0].status, "read");
  assert.deepEqual(Buffer.from(replay.results[0].bytes), olderBytes);
  assert.equal(replay.results[1].status, "missing-pin");

  // Separate valid revision caches cleanly alongside the older pin.
  const recovered = await runRenamedFileRetry({
    requests: [
      {
        repository,
        folder: mainFolder,
        commit: validSnap.commit,
        files: ["docs/guide.md"],
      },
    ],
    cacheRoot,
    readSnapshot: async (identity) => snapshots.get(identity.commit),
  });
  assert.equal(recovered.results[0].status, "read");
  assert.deepEqual(Buffer.from(recovered.results[0].bytes), validBytes);

  const finalState = await listCacheState(cacheRoot);
  assert.equal(finalState.records.length, 2);
  assert.equal(finalState.entryDirs.length, 2);
  assert.deepEqual(finalState.orphanedEntries, []);
});
