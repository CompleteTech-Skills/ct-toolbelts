import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { streamOfflineSkillFolderFiles } from "../packages/core/src/offline-folder-copy-stream.ts";

const repository = "example-org/isolation-fixture";
const objectId = (type, body) =>
  createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");

function snapshot(folder, files, marker = "v1") {
  const entries = Object.entries({ "SKILL.md": "fixture skill", ...files }).map(
    ([path, value]) => ({
      path,
      kind: "file",
      executable: false,
      bytes: Buffer.from(value),
    }),
  );
  const root = new Map();
  const addFile = (path, bytes) => {
    const parts = path.split("/");
    let directory = root;
    for (const part of parts.slice(0, -1)) {
      if (!directory.has(part)) directory.set(part, new Map());
      directory = directory.get(part);
    }
    directory.set(parts.at(-1), bytes);
  };
  for (const { path, bytes } of entries) addFile(`${folder}/${path}`, bytes);
  const trees = {};
  const buildTree = (directory) => {
    const body = Buffer.concat(
      [...directory]
        .sort(([a], [b]) => a.localeCompare(b))
        .flatMap(([name, value]) => {
          const isDirectory = value instanceof Map;
          const id = isDirectory ? buildTree(value) : objectId("blob", value);
          return [
            Buffer.from(`${isDirectory ? "40000" : "100644"} ${name}\0`),
            Buffer.from(id, "hex"),
          ];
        }),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };
  const tree = buildTree(root);
  const commitBody = Buffer.from(
    `tree ${tree}\nauthor Fixture <fixture@example.invalid> 1700000000 +0000\ncommitter Fixture <fixture@example.invalid> 1700000000 +0000\n\n${marker}\n`,
  );
  const commit = objectId("commit", commitBody);
  return {
    repository,
    folder,
    commit,
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries,
  };
}

async function setup(t) {
  const rawRoot = await mkdtemp(join(tmpdir(), "stream-pin-isolation-"));
  const root = await realpath(rawRoot);
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot);
  return cacheRoot;
}

test("mutating an earlier result and reusing the caller's file array do not alter later results", async (t) => {
  const cacheRoot = await setup(t);
  const first = snapshot("skills/alpha", {
    "a.txt": "alpha-one",
    "b.txt": "alpha-two",
    "nested/c.txt": "alpha-three",
  });
  const missingIdentity = {
    repository,
    folder: "skills/missing",
    commit: "a".repeat(40),
  };

  const sharedFiles = ["a.txt", "absent.txt", "a.txt", "b.txt", "nested/c.txt"];
  const expectedFirstFiles = [...sharedFiles];
  const firstRequest = {
    repository: first.repository,
    folder: first.folder,
    commit: first.commit,
    files: sharedFiles,
  };
  const missingFiles = ["x.txt", "x.txt", "y.txt"];
  const expectedMissingFiles = [...missingFiles];
  const missingRequest = {
    ...missingIdentity,
    files: missingFiles,
  };

  const readSnapshotOnMiss = async (identity) => {
    if (identity.commit === first.commit) {
      // Mutate the active request and caller's array while the pin read is in flight.
      firstRequest.repository = "example-org/tampered-in-flight";
      firstRequest.folder = "skills/tampered-in-flight";
      firstRequest.commit = "f".repeat(40);
      sharedFiles.splice(0, sharedFiles.length, "replaced.txt");
      return first;
    }
    missingRequest.repository = "example-org/tampered-missing";
    missingRequest.folder = "skills/tampered-missing";
    missingRequest.commit = "0".repeat(40);
    missingFiles.splice(0, missingFiles.length, "mutated.txt");
    throw new Error("pin unavailable");
  };

  const iterator = streamOfflineSkillFolderFiles(
    {
      cacheRoot,
      requests: [firstRequest, missingRequest],
      readSnapshotOnMiss,
    },
    2,
  );

  const collected = [];
  const originalIdentities = [];
  while (true) {
    const step = await iterator.next();
    if (step.done) break;
    const item = step.value;
    collected.push({
      requestIndex: item.requestIndex,
      fileIndex: item.fileIndex,
      identity: { ...item.identity },
      path: item.path,
      status: item.status,
      bytes: item.status === "read" ? Buffer.from(item.bytes) : undefined,
    });
    originalIdentities.push(item.identity);

    // Pause between batches and reuse/mutate the caller array and yielded result.
    if (collected.length === 1) {
      sharedFiles.push("extra.txt");
      sharedFiles[0] = "changed-after-first-yield.txt";
    }
    item.identity.repository = "example-org/mutated-result";
    item.identity.folder = "skills/mutated-result";
    item.identity.commit = "1".repeat(40);
    item.path = "mutated-path.txt";
    item.requestIndex = 99;
    item.fileIndex = 99;
    if (item.status === "read") item.bytes[0] ^= 0xff;
  }

  // Every yielded result must carry its own distinct identity object.
  assert.equal(new Set(originalIdentities).size, originalIdentities.length);

  assert.deepEqual(
    collected.map(({ requestIndex, fileIndex, identity, path, status }) => ({
      requestIndex,
      fileIndex,
      identity,
      path,
      status,
    })),
    [
      ...expectedFirstFiles.map((path, fileIndex) => ({
        requestIndex: 0,
        fileIndex,
        identity: {
          repository: first.repository,
          folder: first.folder,
          commit: first.commit,
        },
        path,
        status: path === "absent.txt" ? "missing-file" : "read",
      })),
      ...expectedMissingFiles.map((path, fileIndex) => ({
        requestIndex: 1,
        fileIndex,
        identity: missingIdentity,
        path,
        status: "missing-pin",
      })),
    ],
  );

  assert.deepEqual(collected[0].bytes, Buffer.from("alpha-one"));
  assert.equal(collected[1].bytes, undefined);
  assert.deepEqual(collected[2].bytes, Buffer.from("alpha-one"));
  assert.deepEqual(collected[3].bytes, Buffer.from("alpha-two"));
  assert.deepEqual(collected[4].bytes, Buffer.from("alpha-three"));
});

test("early return after mutating the active request leaves subsequent pins unread", async (t) => {
  const cacheRoot = await setup(t);
  const first = snapshot("skills/early-one", {
    "one.txt": "1",
    "two.txt": "2",
    "three.txt": "3",
  });
  const second = snapshot(
    "skills/early-two",
    { "later.txt": "should-not-read" },
    "v2",
  );

  const requestedCommits = [];
  const callerFiles = ["one.txt", "two.txt", "three.txt"];
  const requests = [
    {
      repository: first.repository,
      folder: first.folder,
      commit: first.commit,
      files: callerFiles,
    },
    {
      repository: second.repository,
      folder: second.folder,
      commit: second.commit,
      files: ["later.txt"],
    },
  ];

  const iterator = streamOfflineSkillFolderFiles(
    {
      cacheRoot,
      requests,
      readSnapshotOnMiss: async (identity) => {
        requestedCommits.push(identity.commit);
        if (identity.commit === first.commit) return first;
        return second;
      },
    },
    1,
  );

  const firstItem = (await iterator.next()).value;
  assert.equal(firstItem.path, "one.txt");
  assert.deepEqual(firstItem.identity, {
    repository: first.repository,
    folder: first.folder,
    commit: first.commit,
  });

  firstItem.identity.commit = "2".repeat(40);
  callerFiles.splice(0, callerFiles.length, "other.txt");

  const secondItem = (await iterator.next()).value;
  assert.equal(secondItem.path, "two.txt");
  assert.equal(secondItem.fileIndex, 1);
  assert.deepEqual(secondItem.identity, {
    repository: first.repository,
    folder: first.folder,
    commit: first.commit,
  });
  assert.deepEqual(Buffer.from(secondItem.bytes), Buffer.from("2"));

  await iterator.return();
  assert.deepEqual(requestedCommits, [first.commit]);
});
