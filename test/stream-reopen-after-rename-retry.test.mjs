import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runRenamedFileRetry } from "../packages/core/src/folder-retry-renamed-files.ts";
import { streamOfflineSkillFolderFiles } from "../packages/core/src/offline-folder-copy-stream.ts";

const repository = "example-org/stream-reopen-rename";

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

async function setupCache(t, prefix) {
  const rawRoot = await mkdtemp(join(tmpdir(), prefix));
  const root = await realpath(rawRoot);
  t.after(() => rm(rawRoot, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot);
  return cacheRoot;
}

function summarize(results) {
  return results.map(({ requestIndex, fileIndex, identity, path, status }) => ({
    requestIndex,
    fileIndex,
    repository: identity.repository,
    folder: identity.folder,
    commit: identity.commit,
    path,
    status,
  }));
}

async function collectStream(options, batchSize) {
  const results = [];
  for await (const item of streamOfflineSkillFolderFiles(options, batchSize)) {
    results.push(item);
  }
  return results;
}

test("offline stream reflects middle pin recovery after rename-and-return retry across batch boundaries", async (t) => {
  const cacheRoot = await setupCache(t, "stream-reopen-rename-");
  const folder = "skills/alpha";

  const skillV1 = Buffer.from("# Alpha v1\n");
  const skillV2 = Buffer.from("# Alpha v2\n");
  const skillV3 = Buffer.from("# Alpha v3\n");
  const notesV1 = Buffer.from("notes original bytes v1\n");
  const guideV2 = Buffer.from("guide renamed bytes v2\n");
  const notesV3 = Buffer.from("notes returned bytes v3\n");

  const snap1 = makeCommitSnapshot({
    folder,
    message: "commit 1: initial companion name",
    files: { "SKILL.md": skillV1, "notes.md": notesV1 },
  });
  const snap2 = makeCommitSnapshot({
    folder,
    message: "commit 2: companion renamed to guide.md",
    files: { "SKILL.md": skillV2, "guide.md": guideV2 },
  });
  const snap3 = makeCommitSnapshot({
    folder,
    message: "commit 3: companion returned to notes.md",
    files: { "SKILL.md": skillV3, "notes.md": notesV3 },
  });

  const snapshots = new Map(
    [snap1, snap2, snap3].map((snap) => [snap.commit, snap]),
  );

  const requests = [
    {
      repository,
      folder,
      commit: snap1.commit,
      files: ["notes.md", "guide.md", "notes.md", "SKILL.md"],
    },
    {
      repository,
      folder,
      commit: snap2.commit,
      files: ["notes.md", "guide.md", "guide.md", "SKILL.md"],
    },
    {
      repository,
      folder,
      commit: snap3.commit,
      files: ["guide.md", "notes.md", "notes.md", "SKILL.md"],
    },
  ];

  let middleAvailable = false;
  const retryReadCalls = [];
  const run = await runRenamedFileRetry({
    requests,
    cacheRoot,
    readSnapshot: async (identity) => {
      retryReadCalls.push(`${identity.folder}@${identity.commit}`);
      if (identity.commit === snap2.commit && !middleAvailable) {
        throw new Error("middle pin temporarily unavailable");
      }
      const found = snapshots.get(identity.commit);
      if (!found) throw new Error("unexpected commit");
      return found;
    },
  });

  assert.deepEqual(retryReadCalls, [
    `${folder}@${snap1.commit}`,
    `${folder}@${snap2.commit}`,
    `${folder}@${snap3.commit}`,
  ]);

  const expectedBeforeRetry = [
    {
      requestIndex: 0,
      fileIndex: 0,
      repository,
      folder,
      commit: snap1.commit,
      path: "notes.md",
      status: "read",
    },
    {
      requestIndex: 0,
      fileIndex: 1,
      repository,
      folder,
      commit: snap1.commit,
      path: "guide.md",
      status: "missing-file",
    },
    {
      requestIndex: 0,
      fileIndex: 2,
      repository,
      folder,
      commit: snap1.commit,
      path: "notes.md",
      status: "read",
    },
    {
      requestIndex: 0,
      fileIndex: 3,
      repository,
      folder,
      commit: snap1.commit,
      path: "SKILL.md",
      status: "read",
    },
    {
      requestIndex: 1,
      fileIndex: 0,
      repository,
      folder,
      commit: snap2.commit,
      path: "notes.md",
      status: "missing-pin",
    },
    {
      requestIndex: 1,
      fileIndex: 1,
      repository,
      folder,
      commit: snap2.commit,
      path: "guide.md",
      status: "missing-pin",
    },
    {
      requestIndex: 1,
      fileIndex: 2,
      repository,
      folder,
      commit: snap2.commit,
      path: "guide.md",
      status: "missing-pin",
    },
    {
      requestIndex: 1,
      fileIndex: 3,
      repository,
      folder,
      commit: snap2.commit,
      path: "SKILL.md",
      status: "missing-pin",
    },
    {
      requestIndex: 2,
      fileIndex: 0,
      repository,
      folder,
      commit: snap3.commit,
      path: "guide.md",
      status: "missing-file",
    },
    {
      requestIndex: 2,
      fileIndex: 1,
      repository,
      folder,
      commit: snap3.commit,
      path: "notes.md",
      status: "read",
    },
    {
      requestIndex: 2,
      fileIndex: 2,
      repository,
      folder,
      commit: snap3.commit,
      path: "notes.md",
      status: "read",
    },
    {
      requestIndex: 2,
      fileIndex: 3,
      repository,
      folder,
      commit: snap3.commit,
      path: "SKILL.md",
      status: "read",
    },
  ];
  assert.deepEqual(summarize(run.results), expectedBeforeRetry);

  // Stream before retry with batchSize=2 so selections span batch boundaries.
  // Cached pins (snap1, snap3) must not trigger fetches; only snap2 misses once.
  const preRetryFetches = [];
  const beforeStream = await collectStream(
    {
      cacheRoot,
      requests,
      readSnapshotOnMiss: async (identity) => {
        preRetryFetches.push(identity.commit);
        if (identity.commit !== snap2.commit) {
          throw new Error(`unexpected fetch for cached pin ${identity.commit}`);
        }
        throw new Error("middle pin still unavailable");
      },
    },
    2,
  );
  assert.deepEqual(preRetryFetches, [snap2.commit]);
  assert.deepEqual(summarize(beforeStream), expectedBeforeRetry);
  assert.equal(beforeStream[1].bytes, undefined);
  assert.equal(beforeStream[4].bytes, undefined);
  assert.equal(beforeStream[5].bytes, undefined);
  assert.equal(beforeStream[6].bytes, undefined);
  assert.equal(beforeStream[7].bytes, undefined);
  assert.equal(beforeStream[8].bytes, undefined);
  assert.deepEqual(Buffer.from(beforeStream[0].bytes), notesV1);
  assert.deepEqual(Buffer.from(beforeStream[2].bytes), notesV1);
  assert.deepEqual(Buffer.from(beforeStream[3].bytes), skillV1);
  assert.deepEqual(Buffer.from(beforeStream[9].bytes), notesV3);
  assert.deepEqual(Buffer.from(beforeStream[10].bytes), notesV3);
  assert.deepEqual(Buffer.from(beforeStream[11].bytes), skillV3);

  // Retry only the previously unavailable middle pin after it becomes available.
  middleAvailable = true;
  retryReadCalls.length = 0;
  const retried = await run.retryFailedPins();
  assert.deepEqual(retryReadCalls, [`${folder}@${snap2.commit}`]);

  const expectedAfterRetry = expectedBeforeRetry.map((entry) => {
    if (entry.commit !== snap2.commit) return entry;
    if (entry.path === "notes.md") {
      return { ...entry, status: "missing-file" };
    }
    return { ...entry, status: "read" };
  });
  assert.deepEqual(summarize(retried), expectedAfterRetry);
  assert.equal(retried[4].bytes, undefined);
  assert.deepEqual(Buffer.from(retried[5].bytes), guideV2);
  assert.deepEqual(Buffer.from(retried[6].bytes), guideV2);
  assert.deepEqual(Buffer.from(retried[7].bytes), skillV2);

  // Reopen the same cache with a reader that fails on any unexpected fetch.
  let unexpectedFetches = 0;
  const reopenOptions = {
    cacheRoot,
    requests,
    readSnapshotOnMiss: async (identity) => {
      unexpectedFetches += 1;
      throw new Error(`unexpected fetch for ${identity.commit}`);
    },
  };
  const afterStream = await collectStream(reopenOptions, 2);
  assert.equal(unexpectedFetches, 0);
  assert.deepEqual(summarize(afterStream), expectedAfterRetry);

  // Middle pin is readable only at its actual paths, with no borrowed bytes.
  assert.equal(afterStream[4].status, "missing-file");
  assert.equal(afterStream[4].bytes, undefined);
  assert.deepEqual(Buffer.from(afterStream[0].bytes), notesV1);
  assert.deepEqual(Buffer.from(afterStream[2].bytes), notesV1);
  assert.deepEqual(Buffer.from(afterStream[3].bytes), skillV1);
  assert.deepEqual(Buffer.from(afterStream[5].bytes), guideV2);
  assert.deepEqual(Buffer.from(afterStream[6].bytes), guideV2);
  assert.deepEqual(Buffer.from(afterStream[7].bytes), skillV2);
  assert.deepEqual(Buffer.from(afterStream[9].bytes), notesV3);
  assert.deepEqual(Buffer.from(afterStream[10].bytes), notesV3);
  assert.deepEqual(Buffer.from(afterStream[11].bytes), skillV3);

  // Verify duplicate selections yield isolated byte buffers.
  assert.notStrictEqual(afterStream[0].bytes, afterStream[2].bytes);
  assert.notStrictEqual(afterStream[5].bytes, afterStream[6].bytes);
  assert.notStrictEqual(afterStream[9].bytes, afterStream[10].bytes);
  afterStream[0].bytes[0] ^= 0xff;
  afterStream[5].bytes[0] ^= 0xff;
  afterStream[9].bytes[0] ^= 0xff;
  assert.deepEqual(Buffer.from(afterStream[2].bytes), notesV1);
  assert.deepEqual(Buffer.from(afterStream[6].bytes), guideV2);
  assert.deepEqual(Buffer.from(afterStream[10].bytes), notesV3);

  // Reopen once more to confirm mutation did not affect the cache on disk.
  const verificationStream = await collectStream(reopenOptions, 3);
  assert.equal(unexpectedFetches, 0);
  assert.deepEqual(summarize(verificationStream), expectedAfterRetry);
  assert.deepEqual(Buffer.from(verificationStream[0].bytes), notesV1);
  assert.deepEqual(Buffer.from(verificationStream[5].bytes), guideV2);
  assert.deepEqual(Buffer.from(verificationStream[9].bytes), notesV3);
});

test("reopen stream keeps an unrecovered pin unavailable while reading recovered renamed pin", async (t) => {
  const cacheRoot = await setupCache(t, "stream-reopen-partial-");
  const folder = "skills/alpha";

  const snap1 = makeCommitSnapshot({
    folder,
    message: "commit 1",
    files: { "SKILL.md": Buffer.from("s1"), "notes.md": Buffer.from("n1") },
  });
  const snap2 = makeCommitSnapshot({
    folder,
    message: "commit 2 renamed",
    files: { "SKILL.md": Buffer.from("s2"), "guide.md": Buffer.from("g2") },
  });
  const snap3 = makeCommitSnapshot({
    folder,
    message: "commit 3 returned",
    files: { "SKILL.md": Buffer.from("s3"), "notes.md": Buffer.from("n3") },
  });
  const missingCommit = "d".repeat(40);

  const snapshots = new Map(
    [snap1, snap2, snap3].map((snap) => [snap.commit, snap]),
  );

  let middleAvailable = false;
  const run = await runRenamedFileRetry({
    requests: [
      { repository, folder, commit: snap1.commit, files: ["notes.md"] },
      {
        repository,
        folder,
        commit: snap2.commit,
        files: ["notes.md", "guide.md"],
      },
      { repository, folder, commit: snap3.commit, files: ["notes.md"] },
      {
        repository,
        folder,
        commit: missingCommit,
        files: ["notes.md", "guide.md"],
      },
    ],
    cacheRoot,
    readSnapshot: async (identity) => {
      if (identity.commit === snap2.commit && !middleAvailable) {
        throw new Error("temporarily unavailable");
      }
      const found = snapshots.get(identity.commit);
      if (!found) throw new Error("not found");
      return found;
    },
  });

  assert.equal(run.results[1].status, "missing-pin");
  assert.equal(run.results[2].status, "missing-pin");
  assert.equal(run.results[4].status, "missing-pin");
  assert.equal(run.results[5].status, "missing-pin");

  // Retry only the middle pin (request index 1).
  middleAvailable = true;
  await run.retryFailedPins([1]);

  const fetches = [];
  const reopened = await collectStream(
    {
      cacheRoot,
      requests: [
        { repository, folder, commit: snap1.commit, files: ["notes.md"] },
        {
          repository,
          folder,
          commit: snap2.commit,
          files: ["notes.md", "guide.md"],
        },
        { repository, folder, commit: snap3.commit, files: ["notes.md"] },
        {
          repository,
          folder,
          commit: missingCommit,
          files: ["notes.md", "guide.md"],
        },
      ],
      readSnapshotOnMiss: async (identity) => {
        fetches.push(identity.commit);
        if (identity.commit !== missingCommit) {
          throw new Error(`unexpected fetch for cached pin ${identity.commit}`);
        }
        throw new Error("still unavailable");
      },
    },
    1,
  );

  // Only the unrecovered pin is looked up, once per request rather than per file.
  assert.deepEqual(fetches, [missingCommit]);
  assert.deepEqual(
    reopened.map(({ requestIndex, fileIndex, path, status }) => ({
      requestIndex,
      fileIndex,
      path,
      status,
    })),
    [
      { requestIndex: 0, fileIndex: 0, path: "notes.md", status: "read" },
      {
        requestIndex: 1,
        fileIndex: 0,
        path: "notes.md",
        status: "missing-file",
      },
      { requestIndex: 1, fileIndex: 1, path: "guide.md", status: "read" },
      { requestIndex: 2, fileIndex: 0, path: "notes.md", status: "read" },
      {
        requestIndex: 3,
        fileIndex: 0,
        path: "notes.md",
        status: "missing-pin",
      },
      {
        requestIndex: 3,
        fileIndex: 1,
        path: "guide.md",
        status: "missing-pin",
      },
    ],
  );
  assert.deepEqual(Buffer.from(reopened[0].bytes), Buffer.from("n1"));
  assert.equal(reopened[1].bytes, undefined);
  assert.deepEqual(Buffer.from(reopened[2].bytes), Buffer.from("g2"));
  assert.deepEqual(Buffer.from(reopened[3].bytes), Buffer.from("n3"));
  assert.equal(reopened[4].bytes, undefined);
  assert.equal(reopened[5].bytes, undefined);
});

test("reopen stream rejects invalid relative paths before calling the reader", async (t) => {
  const cacheRoot = await setupCache(t, "stream-reopen-invalid-");
  let calls = 0;
  await assert.rejects(
    collectStream(
      {
        cacheRoot,
        requests: [
          {
            repository,
            folder: "skills/alpha",
            commit: "a".repeat(40),
            files: ["../other/notes.md"],
          },
        ],
        readSnapshotOnMiss: async () => {
          calls += 1;
          throw new Error("reader must not be called");
        },
      },
      2,
    ),
    /Invalid relative skill file path/,
  );
  assert.equal(calls, 0);
});
