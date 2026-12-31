import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runRenamedFileRetry } from "../packages/core/src/folder-retry-renamed-files.ts";

const repository = "example-org/renamed-retry";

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

test("distinguishes missing commits from renamed files across a three-commit rename and return", async (t) => {
  const rawRoot = await mkdtemp(join(tmpdir(), "folder-retry-renamed-"));
  const root = await realpath(rawRoot);
  t.after(() => rm(rawRoot, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot);

  const mainFolder = "skills/alpha";
  const siblingFolder = "skills/beta";
  const oldBytesV1 = Buffer.from("alpha original bytes\n");
  const renamedBytesV2 = Buffer.from("alpha renamed bytes\n");
  const returnedBytesV3 = Buffer.from("alpha returned bytes\n");
  const siblingBytes = Buffer.from("sibling bytes\n");

  const snap1 = makeCommitSnapshot({
    folder: mainFolder,
    message: "commit 1: initial file",
    files: { "SKILL.md": Buffer.from("# Alpha\n"), "notes.md": oldBytesV1 },
  });
  const snap2 = makeCommitSnapshot({
    folder: mainFolder,
    message: "commit 2: renamed file",
    files: { "SKILL.md": Buffer.from("# Alpha\n"), "guide.md": renamedBytesV2 },
  });
  const snap3 = makeCommitSnapshot({
    folder: mainFolder,
    message: "commit 3: renamed back",
    files: {
      "SKILL.md": Buffer.from("# Alpha\n"),
      "notes.md": returnedBytesV3,
    },
  });
  const siblingSnap = makeCommitSnapshot({
    folder: siblingFolder,
    message: "sibling commit",
    files: { "SKILL.md": siblingBytes, "notes.md": siblingBytes },
  });
  const missingCommit = "e".repeat(40);

  const snapshots = new Map(
    [snap1, snap2, snap3, siblingSnap].map((snap) => [
      `${snap.folder}@${snap.commit}`,
      snap,
    ]),
  );

  let middleAvailable = false;
  const readCalls = [];
  const readSnapshot = async (identity) => {
    readCalls.push(`${identity.folder}@${identity.commit}`);
    if (identity.commit === snap2.commit && !middleAvailable) {
      throw new Error("middle snapshot temporarily unavailable");
    }
    const found = snapshots.get(`${identity.folder}@${identity.commit}`);
    if (!found) throw new Error("commit not found");
    return found;
  };

  const requests = [
    {
      repository,
      folder: mainFolder,
      commit: snap1.commit,
      files: ["notes.md", "guide.md", "notes.md"],
    },
    {
      repository,
      folder: mainFolder,
      commit: snap2.commit,
      files: ["notes.md", "guide.md", "notes.md"],
    },
    {
      repository,
      folder: mainFolder,
      commit: snap3.commit,
      files: ["notes.md", "guide.md"],
    },
    {
      repository,
      folder: siblingFolder,
      commit: siblingSnap.commit,
      files: ["notes.md"],
    },
    {
      repository,
      folder: mainFolder,
      commit: missingCommit,
      files: ["notes.md"],
    },
  ];

  const run = await runRenamedFileRetry({
    requests,
    cacheRoot,
    readSnapshot,
  });

  // Mutate caller input after start to verify pinned identities and file lists are preserved.
  requests[1].folder = "skills/mutated";
  requests[1].commit = "f".repeat(40);
  requests[1].files[0] = "MUTATED.md";

  assert.deepEqual(summarize(run.results), [
    {
      requestIndex: 0,
      fileIndex: 0,
      folder: mainFolder,
      commit: snap1.commit,
      path: "notes.md",
      status: "read",
    },
    {
      requestIndex: 0,
      fileIndex: 1,
      folder: mainFolder,
      commit: snap1.commit,
      path: "guide.md",
      status: "missing-file",
    },
    {
      requestIndex: 0,
      fileIndex: 2,
      folder: mainFolder,
      commit: snap1.commit,
      path: "notes.md",
      status: "read",
    },
    {
      requestIndex: 1,
      fileIndex: 0,
      folder: mainFolder,
      commit: snap2.commit,
      path: "notes.md",
      status: "missing-pin",
    },
    {
      requestIndex: 1,
      fileIndex: 1,
      folder: mainFolder,
      commit: snap2.commit,
      path: "guide.md",
      status: "missing-pin",
    },
    {
      requestIndex: 1,
      fileIndex: 2,
      folder: mainFolder,
      commit: snap2.commit,
      path: "notes.md",
      status: "missing-pin",
    },
    {
      requestIndex: 2,
      fileIndex: 0,
      folder: mainFolder,
      commit: snap3.commit,
      path: "notes.md",
      status: "read",
    },
    {
      requestIndex: 2,
      fileIndex: 1,
      folder: mainFolder,
      commit: snap3.commit,
      path: "guide.md",
      status: "missing-file",
    },
    {
      requestIndex: 3,
      fileIndex: 0,
      folder: siblingFolder,
      commit: siblingSnap.commit,
      path: "notes.md",
      status: "read",
    },
    {
      requestIndex: 4,
      fileIndex: 0,
      folder: mainFolder,
      commit: missingCommit,
      path: "notes.md",
      status: "missing-pin",
    },
  ]);

  assert.equal(readCalls.length, 5);
  const firstBytes = run.results[0].bytes;
  const repeatedBytes = run.results[2].bytes;
  const snap3Bytes = run.results[6].bytes;
  const siblingResultBytes = run.results[8].bytes;
  assert.notStrictEqual(firstBytes, repeatedBytes);
  assert.deepEqual(Buffer.from(firstBytes), oldBytesV1);
  assert.deepEqual(Buffer.from(repeatedBytes), oldBytesV1);
  assert.deepEqual(Buffer.from(snap3Bytes), returnedBytesV3);
  assert.deepEqual(Buffer.from(siblingResultBytes), siblingBytes);

  // Now make only the middle snapshot available and retry failed pins.
  middleAvailable = true;
  readCalls.length = 0;
  const afterRetry = await run.retryFailedPins();

  // Only the previously failed pins are revisited.
  assert.deepEqual(
    readCalls.sort(),
    [`${mainFolder}@${missingCommit}`, `${mainFolder}@${snap2.commit}`].sort(),
  );

  assert.deepEqual(summarize(afterRetry), [
    {
      requestIndex: 0,
      fileIndex: 0,
      folder: mainFolder,
      commit: snap1.commit,
      path: "notes.md",
      status: "read",
    },
    {
      requestIndex: 0,
      fileIndex: 1,
      folder: mainFolder,
      commit: snap1.commit,
      path: "guide.md",
      status: "missing-file",
    },
    {
      requestIndex: 0,
      fileIndex: 2,
      folder: mainFolder,
      commit: snap1.commit,
      path: "notes.md",
      status: "read",
    },
    {
      requestIndex: 1,
      fileIndex: 0,
      folder: mainFolder,
      commit: snap2.commit,
      path: "notes.md",
      status: "missing-file",
    },
    {
      requestIndex: 1,
      fileIndex: 1,
      folder: mainFolder,
      commit: snap2.commit,
      path: "guide.md",
      status: "read",
    },
    {
      requestIndex: 1,
      fileIndex: 2,
      folder: mainFolder,
      commit: snap2.commit,
      path: "notes.md",
      status: "missing-file",
    },
    {
      requestIndex: 2,
      fileIndex: 0,
      folder: mainFolder,
      commit: snap3.commit,
      path: "notes.md",
      status: "read",
    },
    {
      requestIndex: 2,
      fileIndex: 1,
      folder: mainFolder,
      commit: snap3.commit,
      path: "guide.md",
      status: "missing-file",
    },
    {
      requestIndex: 3,
      fileIndex: 0,
      folder: siblingFolder,
      commit: siblingSnap.commit,
      path: "notes.md",
      status: "read",
    },
    {
      requestIndex: 4,
      fileIndex: 0,
      folder: mainFolder,
      commit: missingCommit,
      path: "notes.md",
      status: "missing-pin",
    },
  ]);

  // Successful bytes from the initial pass are preserved untouched.
  assert.strictEqual(afterRetry[0].bytes, firstBytes);
  assert.strictEqual(afterRetry[2].bytes, repeatedBytes);
  assert.strictEqual(afterRetry[6].bytes, snap3Bytes);
  assert.strictEqual(afterRetry[8].bytes, siblingResultBytes);
  assert.deepEqual(Buffer.from(afterRetry[4].bytes), renamedBytesV2);

  // Warm replay over the same cache with the reader completely disabled.
  let warmCalls = 0;
  const warm = await runRenamedFileRetry({
    requests: [
      {
        repository,
        folder: mainFolder,
        commit: snap1.commit,
        files: ["notes.md", "guide.md"],
      },
      {
        repository,
        folder: mainFolder,
        commit: snap2.commit,
        files: ["notes.md", "guide.md"],
      },
      {
        repository,
        folder: mainFolder,
        commit: snap3.commit,
        files: ["notes.md", "guide.md"],
      },
      {
        repository,
        folder: siblingFolder,
        commit: siblingSnap.commit,
        files: ["notes.md"],
      },
    ],
    cacheRoot,
    readSnapshot: async () => {
      warmCalls += 1;
      throw new Error("reader must not be called on warm replay");
    },
  });
  assert.equal(warmCalls, 0);
  assert.deepEqual(summarize(warm.results), [
    {
      requestIndex: 0,
      fileIndex: 0,
      folder: mainFolder,
      commit: snap1.commit,
      path: "notes.md",
      status: "read",
    },
    {
      requestIndex: 0,
      fileIndex: 1,
      folder: mainFolder,
      commit: snap1.commit,
      path: "guide.md",
      status: "missing-file",
    },
    {
      requestIndex: 1,
      fileIndex: 0,
      folder: mainFolder,
      commit: snap2.commit,
      path: "notes.md",
      status: "missing-file",
    },
    {
      requestIndex: 1,
      fileIndex: 1,
      folder: mainFolder,
      commit: snap2.commit,
      path: "guide.md",
      status: "read",
    },
    {
      requestIndex: 2,
      fileIndex: 0,
      folder: mainFolder,
      commit: snap3.commit,
      path: "notes.md",
      status: "read",
    },
    {
      requestIndex: 2,
      fileIndex: 1,
      folder: mainFolder,
      commit: snap3.commit,
      path: "guide.md",
      status: "missing-file",
    },
    {
      requestIndex: 3,
      fileIndex: 0,
      folder: siblingFolder,
      commit: siblingSnap.commit,
      path: "notes.md",
      status: "read",
    },
  ]);
  assert.deepEqual(Buffer.from(warm.results[0].bytes), oldBytesV1);
  assert.deepEqual(Buffer.from(warm.results[3].bytes), renamedBytesV2);
  assert.deepEqual(Buffer.from(warm.results[4].bytes), returnedBytesV3);
  assert.deepEqual(Buffer.from(warm.results[6].bytes), siblingBytes);
});

test("rejects unsafe file paths without calling the reader or mutating the cache", async (t) => {
  const rawRoot = await mkdtemp(join(tmpdir(), "folder-retry-invalid-"));
  const root = await realpath(rawRoot);
  t.after(() => rm(rawRoot, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot);

  let calls = 0;
  await assert.rejects(
    runRenamedFileRetry({
      requests: [
        {
          repository,
          folder: "skills/alpha",
          commit: "a".repeat(40),
          files: ["SKILL.md"],
        },
        {
          repository,
          folder: "skills/beta",
          commit: "b".repeat(40),
          files: ["../alpha/SKILL.md"],
        },
      ],
      cacheRoot,
      readSnapshot: async () => {
        calls += 1;
        throw new Error("reader must not be called");
      },
    }),
    /Invalid relative skill file path/,
  );
  assert.equal(calls, 0);
});

test("supports retrying a selected subset of failed pins without revisiting others", async (t) => {
  const rawRoot = await mkdtemp(join(tmpdir(), "folder-retry-subset-"));
  const root = await realpath(rawRoot);
  t.after(() => rm(rawRoot, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot);

  const snap = makeCommitSnapshot({
    folder: "skills/alpha",
    message: "single snapshot",
    files: { "SKILL.md": Buffer.from("content\n") },
  });
  const missing = "c".repeat(40);
  let allowSnap = false;
  const calls = [];
  const run = await runRenamedFileRetry({
    requests: [
      {
        repository,
        folder: "skills/alpha",
        commit: snap.commit,
        files: ["SKILL.md"],
      },
      {
        repository,
        folder: "skills/alpha",
        commit: missing,
        files: ["SKILL.md"],
      },
      {
        repository,
        folder: "skills/empty",
        commit: "d".repeat(40),
        files: [],
      },
    ],
    cacheRoot,
    readSnapshot: async (identity) => {
      calls.push(identity.commit);
      if (identity.commit === snap.commit && allowSnap) return snap;
      throw new Error("unavailable");
    },
  });
  assert.deepEqual(
    run.results.map(({ status }) => status),
    ["missing-pin", "missing-pin"],
  );
  assert.equal(calls.length, 2, "empty file request does not invoke reader");

  await assert.rejects(
    run.retryFailedPins([9]),
    RangeError,
    "out-of-range retry position is rejected",
  );

  allowSnap = true;
  calls.length = 0;
  const retried = await run.retryFailedPins([0]);
  assert.deepEqual(calls, [snap.commit]);
  assert.deepEqual(
    retried.map(({ status }) => status),
    ["read", "missing-pin"],
  );
});
