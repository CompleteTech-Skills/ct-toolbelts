import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { cacheSkillFolderBatch } from "../packages/core/src/folder-batch-retry-selection.ts";
import { createCoalescedSnapshotReader } from "../packages/core/src/folder-snapshot-coalescing.ts";

const repository = "example-org/shared-skills";
const repositoryAlias = "github.com/Example-Org/Shared-Skills";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function objectId(type, bytes, algorithm) {
  return createHash(algorithm)
    .update(Buffer.concat([Buffer.from(`${type} ${bytes.length}\0`), bytes]))
    .digest("hex");
}

function gitTree(entries) {
  const sorted = [...entries].sort((a, b) => {
    const left = Buffer.from(`${a[1]}${a[0] === "40000" ? "/" : ""}`);
    const right = Buffer.from(`${b[1]}${b[0] === "40000" ? "/" : ""}`);
    return Buffer.compare(left, right);
  });
  return Buffer.concat(
    sorted.flatMap(([mode, name, id]) => [
      Buffer.from(`${mode} ${name}\0`),
      Buffer.from(id, "hex"),
    ]),
  );
}

function buildSnapshot(folder, content, algorithm = "sha1") {
  const bytes = Buffer.from(content);
  const blobId = objectId("blob", bytes, algorithm);
  const folderTree = gitTree([["100644", "SKILL.md", blobId]]);
  const folderTreeId = objectId("tree", folderTree, algorithm);
  const trees = { [folderTreeId]: folderTree.toString("base64") };

  const parts = folder.split("/");
  let nestedTreeId = folderTreeId;
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const parent = gitTree([["40000", parts[index], nestedTreeId]]);
    nestedTreeId = objectId("tree", parent, algorithm);
    trees[nestedTreeId] = parent.toString("base64");
  }

  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBytes = Buffer.from(
    `tree ${nestedTreeId}\nauthor ${author}\ncommitter ${author}\n\nsynthetic snapshot\n`,
  );
  const commit = objectId("commit", commitBytes, algorithm);

  return {
    repository,
    folder,
    commit,
    complete: true,
    git: { commit: commitBytes.toString("base64"), trees },
    entries: [{ path: "SKILL.md", kind: "file", executable: false, bytes }],
  };
}

function canonicalKey(identity) {
  return `${identity.folder}|${identity.commit.toLowerCase()}`;
}

function toRequest(
  snapshot,
  repoOverride = snapshot.repository,
  upper = false,
) {
  return {
    repository: repoOverride,
    folder: snapshot.folder,
    commit: upper ? snapshot.commit.toUpperCase() : snapshot.commit,
  };
}

function isWithinRoot(root, targetPath) {
  const rel = relative(root, targetPath);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

async function listSlotEntries(root) {
  const entries = await readdir(root);
  return entries.sort();
}

async function countMatchingCopies(root, expectedBytes) {
  const found = [];
  async function walk(dir) {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile() && entry.name === "SKILL.md") {
        const bytes = await readFile(full);
        if (Buffer.compare(bytes, expectedBytes) === 0) {
          found.push(full);
        }
      }
    }
  }
  await walk(root);
  return found.sort();
}

async function assertCachedBytes(outcome, root, expectedBytes) {
  assert.equal(outcome.status, "cached");
  assert.ok(
    isWithinRoot(root, outcome.value.path),
    `expected ${outcome.value.path} to stay inside ${root}`,
  );
  assert.deepEqual(
    await readFile(join(outcome.value.path, "SKILL.md")),
    expectedBytes,
  );
}

test("coalesced shared read fails once, selective batch retry persists only in its root, and retrying the other batch preserves the first copy", async (t) => {
  const rawRootA = await mkdtemp(join(tmpdir(), "ct-shared-batch-a-"));
  const rawRootB = await mkdtemp(join(tmpdir(), "ct-shared-batch-b-"));
  const rootA = await realpath(rawRootA);
  const rootB = await realpath(rawRootB);
  t.after(async () => {
    await Promise.all([
      rm(rawRootA, { recursive: true, force: true }),
      rm(rawRootB, { recursive: true, force: true }),
    ]);
  });

  const sharedBytes = Buffer.from("# shared pinned skill\nline two\n");
  const siblingBytes = Buffer.from("# sibling skill\n");
  const unretriedBytes = Buffer.from("# unretried sibling skill\n");
  const otherCommitBytes = Buffer.from("# shared skill different commit\n");

  const sharedSnap = buildSnapshot("skills/shared", sharedBytes, "sha1");
  const siblingSnap = buildSnapshot("skills/sibling", siblingBytes, "sha1");
  const unretriedSnap = buildSnapshot(
    "skills/unretried",
    unretriedBytes,
    "sha1",
  );
  const otherCommitSnap = buildSnapshot(
    "skills/shared",
    otherCommitBytes,
    "sha256",
  );

  const sharedKey = canonicalKey(sharedSnap);
  const siblingKey = canonicalKey(siblingSnap);
  const unretriedKey = canonicalKey(unretriedSnap);
  const otherCommitKey = canonicalKey(otherCommitSnap);

  const sharedError = new Error("transient shared read failure");
  const unretriedError = new Error("unretried sibling unavailable");

  const gates = new Map([
    [sharedKey, deferred()],
    [siblingKey, deferred()],
    [unretriedKey, deferred()],
    [otherCommitKey, deferred()],
  ]);
  const allUnderlyingStarted = deferred();
  const allCallersEntered = deferred();

  let sharedReads = 0;
  let totalUnderlyingCalls = 0;
  const underlyingCounts = new Map();
  let callerEntries = 0;

  const coalesced = createCoalescedSnapshotReader(async (identity) => {
    const key = canonicalKey(identity);
    totalUnderlyingCalls += 1;
    underlyingCounts.set(key, (underlyingCounts.get(key) ?? 0) + 1);

    if (totalUnderlyingCalls <= 4) {
      if (totalUnderlyingCalls === 4) allUnderlyingStarted.resolve();
      return gates.get(key).promise;
    }

    if (key === sharedKey) {
      sharedReads += 1;
      return sharedSnap;
    }
    throw new Error(`unexpected underlying read for ${key}`);
  });

  const wrappedReader = (identity) => {
    callerEntries += 1;
    if (callerEntries === 5) allCallersEntered.resolve();
    return coalesced(identity);
  };

  const batchARequests = [
    toRequest(sharedSnap),
    toRequest(siblingSnap),
    toRequest(unretriedSnap),
  ];
  const batchBRequests = [
    toRequest(sharedSnap, repositoryAlias, true),
    toRequest(otherCommitSnap),
  ];

  // Phase 1: launch both batches concurrently so their shared pin overlaps.
  const batchAPromise = cacheSkillFolderBatch(batchARequests, {
    cacheRoot: rootA,
    readSnapshot: wrappedReader,
  });
  const batchBPromise = cacheSkillFolderBatch(batchBRequests, {
    cacheRoot: rootB,
    readSnapshot: wrappedReader,
  });

  await allUnderlyingStarted.promise;
  await allCallersEntered.promise;

  // Verify call counts while all overlapping requests are still in flight.
  assert.equal(callerEntries, 5);
  assert.equal(totalUnderlyingCalls, 4);
  assert.equal(underlyingCounts.get(sharedKey), 1);
  assert.equal(underlyingCounts.get(siblingKey), 1);
  assert.equal(underlyingCounts.get(unretriedKey), 1);
  assert.equal(underlyingCounts.get(otherCommitKey), 1);

  gates.get(sharedKey).reject(sharedError);
  gates.get(siblingKey).resolve(siblingSnap);
  gates.get(unretriedKey).reject(unretriedError);
  gates.get(otherCommitKey).resolve(otherCommitSnap);

  const [batchA, batchB] = await Promise.all([batchAPromise, batchBPromise]);

  assert.deepEqual(
    batchA.outcomes.map((o) => o.status),
    ["failed", "cached", "failed"],
  );
  assert.match(
    String(batchA.outcomes[0].error),
    /transient shared read failure/,
  );
  await assertCachedBytes(batchA.outcomes[1], rootA, siblingBytes);
  assert.match(
    String(batchA.outcomes[2].error),
    /unretried sibling unavailable/,
  );

  assert.deepEqual(
    batchB.outcomes.map((o) => o.status),
    ["failed", "cached"],
  );
  assert.match(
    String(batchB.outcomes[0].error),
    /transient shared read failure/,
  );
  await assertCachedBytes(batchB.outcomes[1], rootB, otherCommitBytes);

  assert.equal(totalUnderlyingCalls, 4);
  assert.equal((await countMatchingCopies(rootA, sharedBytes)).length, 0);
  assert.equal((await countMatchingCopies(rootA, siblingBytes)).length, 1);
  assert.equal((await countMatchingCopies(rootA, unretriedBytes)).length, 0);
  assert.equal((await countMatchingCopies(rootA, otherCommitBytes)).length, 0);

  assert.equal((await countMatchingCopies(rootB, sharedBytes)).length, 0);
  assert.equal((await countMatchingCopies(rootB, siblingBytes)).length, 0);
  assert.equal((await countMatchingCopies(rootB, unretriedBytes)).length, 0);
  assert.equal((await countMatchingCopies(rootB, otherCommitBytes)).length, 1);

  const initialSiblingPathA = batchA.outcomes[1].value.path;
  const initialOtherCommitPathB = batchB.outcomes[1].value.path;

  // Phase 2: retry only positions [0, 1] in batch A (leaving position 2 failed).
  await batchA.retry([0, 1]);

  assert.equal(sharedReads, 1);
  assert.equal(totalUnderlyingCalls, 5);
  assert.equal(underlyingCounts.get(sharedKey), 2);
  assert.equal(underlyingCounts.get(siblingKey), 1);
  assert.equal(underlyingCounts.get(unretriedKey), 1);
  assert.equal(underlyingCounts.get(otherCommitKey), 1);

  assert.deepEqual(
    batchA.outcomes.map((o) => o.status),
    ["cached", "cached", "failed"],
  );
  await assertCachedBytes(batchA.outcomes[0], rootA, sharedBytes);
  await assertCachedBytes(batchA.outcomes[1], rootA, siblingBytes);
  assert.equal(batchA.outcomes[1].value.path, initialSiblingPathA);
  assert.match(
    String(batchA.outcomes[2].error),
    /unretried sibling unavailable/,
  );

  // Batch B outcomes remain unchanged.
  assert.deepEqual(
    batchB.outcomes.map((o) => o.status),
    ["failed", "cached"],
  );
  assert.equal(batchB.outcomes[1].value.path, initialOtherCommitPathB);

  const sharedPathA = batchA.outcomes[0].value.path;
  const sharedFileA = join(sharedPathA, "SKILL.md");
  const sharedStatABefore = await stat(sharedFileA);

  assert.equal((await countMatchingCopies(rootA, sharedBytes)).length, 1);
  assert.equal((await countMatchingCopies(rootA, siblingBytes)).length, 1);
  assert.equal((await countMatchingCopies(rootA, unretriedBytes)).length, 0);
  assert.equal((await countMatchingCopies(rootA, otherCommitBytes)).length, 0);

  assert.equal((await countMatchingCopies(rootB, sharedBytes)).length, 0);
  assert.equal((await countMatchingCopies(rootB, otherCommitBytes)).length, 1);

  // Phase 3: reopen both caches with the snapshot reader unavailable.
  const offlineCalls = [];
  const offlineReader = async (identity) => {
    offlineCalls.push(canonicalKey(identity));
    throw new Error("reader unavailable offline");
  };

  const reopenedA = await cacheSkillFolderBatch(batchARequests, {
    cacheRoot: rootA,
    readSnapshot: offlineReader,
  });
  assert.deepEqual(
    reopenedA.outcomes.map((o) => o.status),
    ["cached", "cached", "failed"],
  );
  await assertCachedBytes(reopenedA.outcomes[0], rootA, sharedBytes);
  await assertCachedBytes(reopenedA.outcomes[1], rootA, siblingBytes);
  assert.equal(reopenedA.outcomes[0].value.path, sharedPathA);
  assert.equal(reopenedA.outcomes[1].value.path, initialSiblingPathA);
  assert.match(
    String(reopenedA.outcomes[2].error),
    /reader unavailable offline/,
  );

  const reopenedB = await cacheSkillFolderBatch(batchBRequests, {
    cacheRoot: rootB,
    readSnapshot: offlineReader,
  });
  assert.deepEqual(
    reopenedB.outcomes.map((o) => o.status),
    ["failed", "cached"],
  );
  assert.match(
    String(reopenedB.outcomes[0].error),
    /reader unavailable offline/,
  );
  await assertCachedBytes(reopenedB.outcomes[1], rootB, otherCommitBytes);
  assert.equal(reopenedB.outcomes[1].value.path, initialOtherCommitPathB);

  assert.deepEqual(offlineCalls.sort(), [sharedKey, unretriedKey].sort());

  // Phase 4: retry batch B and confirm batch A's first copy remains intact.
  const slotsABefore = await listSlotEntries(rootA);
  await batchB.retry([0, 1]);

  assert.equal(sharedReads, 2);
  assert.equal(totalUnderlyingCalls, 6);
  assert.equal(underlyingCounts.get(sharedKey), 3);
  assert.equal(underlyingCounts.get(otherCommitKey), 1);

  assert.deepEqual(
    batchB.outcomes.map((o) => o.status),
    ["cached", "cached"],
  );
  await assertCachedBytes(batchB.outcomes[0], rootB, sharedBytes);
  await assertCachedBytes(batchB.outcomes[1], rootB, otherCommitBytes);
  assert.notEqual(batchB.outcomes[0].value.path, sharedPathA);
  assert.equal(batchB.outcomes[1].value.path, initialOtherCommitPathB);

  // First copy in root A is untouched.
  assert.deepEqual(await listSlotEntries(rootA), slotsABefore);
  assert.deepEqual(await readFile(sharedFileA), sharedBytes);
  const sharedStatAAfter = await stat(sharedFileA);
  assert.equal(sharedStatAAfter.mtimeMs, sharedStatABefore.mtimeMs);
  assert.equal((await countMatchingCopies(rootA, sharedBytes)).length, 1);
  assert.equal((await countMatchingCopies(rootB, sharedBytes)).length, 1);

  // Both cached pins in root B now reopen offline with zero reader calls.
  let finalOfflineCalls = 0;
  const finalReopenedB = await cacheSkillFolderBatch(batchBRequests, {
    cacheRoot: rootB,
    readSnapshot: async () => {
      finalOfflineCalls += 1;
      throw new Error("unexpected offline read");
    },
  });
  assert.equal(finalOfflineCalls, 0);
  assert.deepEqual(
    finalReopenedB.outcomes.map((o) => o.status),
    ["cached", "cached"],
  );
  await assertCachedBytes(finalReopenedB.outcomes[0], rootB, sharedBytes);
  await assertCachedBytes(finalReopenedB.outcomes[1], rootB, otherCommitBytes);
});
