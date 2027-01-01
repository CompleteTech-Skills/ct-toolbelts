import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runRenamedFileRetry } from "../packages/core/src/folder-retry-renamed-files.ts";

const repository = "example-org/cache-root-pin";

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

function deferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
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

test("keeps initial and retried reads in the original cache when caller mutates options", async (t) => {
  const rawRoot = await mkdtemp(join(tmpdir(), "keep-file-retries-"));
  const root = await realpath(rawRoot);
  t.after(() => rm(rawRoot, { recursive: true, force: true }));

  const originalCacheRoot = join(root, "cache-original");
  const otherCacheRoot = join(root, "cache-other");
  await mkdir(originalCacheRoot);
  await mkdir(otherCacheRoot);

  const folder = "skills/alpha";
  const initialBytes = Buffer.from("initial commit bytes\n");
  const retryBytes = Buffer.from("retried commit bytes\n");

  const snapInitial = makeCommitSnapshot({
    folder,
    message: "initial snapshot",
    files: {
      "SKILL.md": Buffer.from("# Alpha\n"),
      "notes.md": initialBytes,
    },
  });
  const snapRetry = makeCommitSnapshot({
    folder,
    message: "retry snapshot",
    files: {
      "SKILL.md": Buffer.from("# Alpha\n"),
      "guide.md": retryBytes,
    },
  });
  const unavailableCommit = "e".repeat(40);

  const initialStarted = deferred();
  const releaseInitial = deferred();
  const retryStarted = deferred();
  const releaseRetry = deferred();

  let allowRetry = false;
  const originalCalls = [];
  const originalReader = async (identity) => {
    originalCalls.push(`${identity.folder}@${identity.commit}`);
    if (identity.commit === snapInitial.commit) {
      initialStarted.resolve();
      await releaseInitial.promise;
      return snapInitial;
    }
    if (identity.commit === snapRetry.commit) {
      if (!allowRetry) throw new Error("retry snapshot unavailable");
      retryStarted.resolve();
      await releaseRetry.promise;
      return snapRetry;
    }
    throw new Error("commit not found");
  };

  let replacementCalls = 0;
  const replacementReader = async () => {
    replacementCalls += 1;
    throw new Error("replacement reader must not be called");
  };

  const options = {
    requests: [
      {
        repository,
        folder,
        commit: snapInitial.commit,
        files: ["notes.md", "guide.md", "notes.md"],
      },
      {
        repository,
        folder,
        commit: snapRetry.commit,
        files: ["notes.md", "guide.md", "guide.md"],
      },
      {
        repository,
        folder,
        commit: unavailableCommit,
        files: ["notes.md"],
      },
      {
        repository,
        folder: "skills/empty",
        commit: "d".repeat(40),
        files: [],
      },
    ],
    cacheRoot: originalCacheRoot,
    readSnapshot: originalReader,
  };

  const runPromise = runRenamedFileRetry(options);
  await initialStarted.promise;

  // Caller reuses options for another root and reader while initial fill is in flight.
  options.cacheRoot = otherCacheRoot;
  options.readSnapshot = replacementReader;
  releaseInitial.resolve();

  const run = await runPromise;

  assert.equal(replacementCalls, 0);
  assert.deepEqual(await readdir(otherCacheRoot), []);
  assert.deepEqual(summarize(run.results), [
    {
      requestIndex: 0,
      fileIndex: 0,
      folder,
      commit: snapInitial.commit,
      path: "notes.md",
      status: "read",
    },
    {
      requestIndex: 0,
      fileIndex: 1,
      folder,
      commit: snapInitial.commit,
      path: "guide.md",
      status: "missing-file",
    },
    {
      requestIndex: 0,
      fileIndex: 2,
      folder,
      commit: snapInitial.commit,
      path: "notes.md",
      status: "read",
    },
    {
      requestIndex: 1,
      fileIndex: 0,
      folder,
      commit: snapRetry.commit,
      path: "notes.md",
      status: "missing-pin",
    },
    {
      requestIndex: 1,
      fileIndex: 1,
      folder,
      commit: snapRetry.commit,
      path: "guide.md",
      status: "missing-pin",
    },
    {
      requestIndex: 1,
      fileIndex: 2,
      folder,
      commit: snapRetry.commit,
      path: "guide.md",
      status: "missing-pin",
    },
    {
      requestIndex: 2,
      fileIndex: 0,
      folder,
      commit: unavailableCommit,
      path: "notes.md",
      status: "missing-pin",
    },
  ]);

  const initialFirstBytes = run.results[0].bytes;
  const initialDuplicateBytes = run.results[2].bytes;
  assert.notStrictEqual(initialFirstBytes, initialDuplicateBytes);
  assert.deepEqual(Buffer.from(initialFirstBytes), initialBytes);
  assert.deepEqual(Buffer.from(initialDuplicateBytes), initialBytes);

  // Restore options, then mutate again while a selected retry is in flight.
  options.cacheRoot = originalCacheRoot;
  options.readSnapshot = originalReader;
  allowRetry = true;
  originalCalls.length = 0;

  const retryPromise = run.retryFailedPins([1, 1, 3]);
  await retryStarted.promise;

  options.cacheRoot = otherCacheRoot;
  options.readSnapshot = replacementReader;
  releaseRetry.resolve();

  const afterRetry = await retryPromise;

  assert.equal(replacementCalls, 0);
  assert.deepEqual(originalCalls, [`${folder}@${snapRetry.commit}`]);
  assert.deepEqual(await readdir(otherCacheRoot), []);

  assert.deepEqual(summarize(afterRetry), [
    {
      requestIndex: 0,
      fileIndex: 0,
      folder,
      commit: snapInitial.commit,
      path: "notes.md",
      status: "read",
    },
    {
      requestIndex: 0,
      fileIndex: 1,
      folder,
      commit: snapInitial.commit,
      path: "guide.md",
      status: "missing-file",
    },
    {
      requestIndex: 0,
      fileIndex: 2,
      folder,
      commit: snapInitial.commit,
      path: "notes.md",
      status: "read",
    },
    {
      requestIndex: 1,
      fileIndex: 0,
      folder,
      commit: snapRetry.commit,
      path: "notes.md",
      status: "missing-file",
    },
    {
      requestIndex: 1,
      fileIndex: 1,
      folder,
      commit: snapRetry.commit,
      path: "guide.md",
      status: "read",
    },
    {
      requestIndex: 1,
      fileIndex: 2,
      folder,
      commit: snapRetry.commit,
      path: "guide.md",
      status: "read",
    },
    {
      requestIndex: 2,
      fileIndex: 0,
      folder,
      commit: unavailableCommit,
      path: "notes.md",
      status: "missing-pin",
    },
  ]);

  // Successful slots from the initial pass remain untouched.
  assert.strictEqual(afterRetry[0].bytes, initialFirstBytes);
  assert.strictEqual(afterRetry[2].bytes, initialDuplicateBytes);

  // Duplicate retry file entries hold identical bytes in distinct buffers.
  assert.notStrictEqual(afterRetry[4].bytes, afterRetry[5].bytes);
  assert.deepEqual(Buffer.from(afterRetry[4].bytes), retryBytes);
  assert.deepEqual(Buffer.from(afterRetry[5].bytes), retryBytes);

  // Reopen the original cache root offline with a reader that must never run.
  let warmCalls = 0;
  const warm = await runRenamedFileRetry({
    requests: [
      {
        repository,
        folder,
        commit: snapInitial.commit,
        files: ["notes.md", "guide.md"],
      },
      {
        repository,
        folder,
        commit: snapRetry.commit,
        files: ["notes.md", "guide.md"],
      },
    ],
    cacheRoot: originalCacheRoot,
    readSnapshot: async () => {
      warmCalls += 1;
      throw new Error("reader must not run on offline replay");
    },
  });

  assert.equal(warmCalls, 0);
  assert.deepEqual(summarize(warm.results), [
    {
      requestIndex: 0,
      fileIndex: 0,
      folder,
      commit: snapInitial.commit,
      path: "notes.md",
      status: "read",
    },
    {
      requestIndex: 0,
      fileIndex: 1,
      folder,
      commit: snapInitial.commit,
      path: "guide.md",
      status: "missing-file",
    },
    {
      requestIndex: 1,
      fileIndex: 0,
      folder,
      commit: snapRetry.commit,
      path: "notes.md",
      status: "missing-file",
    },
    {
      requestIndex: 1,
      fileIndex: 1,
      folder,
      commit: snapRetry.commit,
      path: "guide.md",
      status: "read",
    },
  ]);
  assert.deepEqual(Buffer.from(warm.results[0].bytes), initialBytes);
  assert.deepEqual(Buffer.from(warm.results[3].bytes), retryBytes);
});
