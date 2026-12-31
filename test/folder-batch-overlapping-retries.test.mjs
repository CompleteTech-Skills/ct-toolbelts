import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolderBatch } from "../packages/core/src/folder-batch-retry-selection.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/overlapping-retries";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${bytes.length}\0`), bytes]))
    .digest("hex");
}

function tree(entries) {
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

function snapshot(identity, contents) {
  const blobId = objectId("blob", contents);
  const leaf = tree([["100644", "SKILL.md", blobId]]);
  const leafId = objectId("tree", leaf);
  const skills = tree([["40000", identity.folder.split("/").at(-1), leafId]]);
  const skillsId = objectId("tree", skills);
  const root = tree([["40000", "skills", skillsId]]);
  const rootId = objectId("tree", root);
  const commitBody = Buffer.from(
    `tree ${rootId}\nauthor Fixture <fixture@example.test> 0 +0000\ncommitter Fixture <fixture@example.test> 0 +0000\n\nsynthetic fixture\n`,
  );
  const commit = objectId("commit", commitBody);
  const trees = Object.fromEntries(
    [leaf, skills, root].map((body) => [
      objectId("tree", body),
      body.toString("base64"),
    ]),
  );
  return {
    ...identity,
    commit,
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: [
      { path: "SKILL.md", kind: "file", bytes: contents, executable: false },
    ],
  };
}

test("overlapping retries share one pending attempt while disjoint positions proceed independently", async (t) => {
  const rawRoot = await mkdtemp(join(tmpdir(), "folder-batch-overlap-"));
  const cacheRoot = await realpath(rawRoot);
  t.after(() => rm(rawRoot, { recursive: true, force: true }));

  const bytes = [
    Buffer.from("alpha cached\n"),
    Buffer.from("beta retry\n"),
    Buffer.from("gamma retry\n"),
    Buffer.from("delta disjoint\n"),
  ];
  const snapshots = [
    snapshot(
      { repository, folder: "skills/alpha", commit: "0".repeat(40) },
      bytes[0],
    ),
    snapshot(
      { repository, folder: "skills/beta", commit: "0".repeat(40) },
      bytes[1],
    ),
    snapshot(
      { repository, folder: "skills/gamma", commit: "0".repeat(40) },
      bytes[2],
    ),
    snapshot(
      { repository, folder: "skills/delta", commit: "0".repeat(40) },
      bytes[3],
    ),
  ];
  const requests = snapshots.map(({ repository: repo, folder, commit }) => ({
    repository: repo,
    folder,
    commit,
  }));
  const expectedIdentities = requests.map((item) => ({ ...item }));

  let retryPhase = false;
  const retryCalls = new Map();
  const gates = [null, deferred(), deferred(), deferred()];
  const started = [null, deferred(), deferred(), deferred()];

  const readSnapshot = async (identity) => {
    const position = expectedIdentities.findIndex(
      (candidate) =>
        candidate.repository === identity.repository &&
        candidate.folder === identity.folder &&
        candidate.commit === identity.commit,
    );
    assert.notEqual(
      position,
      -1,
      "reader receives only original pinned identities",
    );
    if (!retryPhase) {
      if (position === 0) return snapshots[0];
      throw new Error(`initial failure for position ${position}`);
    }
    retryCalls.set(position, (retryCalls.get(position) ?? 0) + 1);
    started[position].resolve();
    return gates[position].promise;
  };

  const batch = await cacheSkillFolderBatch(requests, {
    cacheRoot,
    readSnapshot,
  });
  assert.deepEqual(
    batch.outcomes.map(({ status }) => status),
    ["cached", "failed", "failed", "failed"],
  );

  // Mutate caller inputs and outcome identities after the initial batch.
  requests[1].repository = "changed/repo";
  requests[1].folder = "skills/changed";
  requests[1].commit = "f".repeat(40);
  Object.assign(batch.outcomes[2].identity, {
    repository: "other/repo",
    folder: "skills/other",
    commit: "e".repeat(40),
  });

  retryPhase = true;
  const firstRetry = batch.retry([1, 2]);
  await Promise.all([started[1].promise, started[2].promise]);

  // Partially overlapping retry: 1 is pending, 0 is already cached.
  const overlappingRetry = batch.retry([1, 0, 1]);

  // Disjoint retry for position 3 must finish while 1 and 2 remain pending.
  const disjointRetry = batch.retry([3]);
  await started[3].promise;
  gates[3].resolve(snapshots[3]);
  await disjointRetry;

  assert.equal(batch.outcomes[3].status, "cached");
  assert.equal(retryCalls.get(1), 1);
  assert.equal(retryCalls.get(2), 1);
  assert.equal(retryCalls.get(3), 1);
  assert.equal(retryCalls.get(0), undefined);

  gates[2].resolve(snapshots[2]);
  gates[1].resolve(snapshots[1]);
  const [firstOutcomes, overlappingOutcomes] = await Promise.all([
    firstRetry,
    overlappingRetry,
  ]);

  assert.equal(firstOutcomes, overlappingOutcomes);
  assert.deepEqual(
    batch.outcomes.map(({ status }) => status),
    ["cached", "cached", "cached", "cached"],
  );
  assert.equal(retryCalls.get(1), 1);
  assert.equal(retryCalls.get(2), 1);
  assert.equal(retryCalls.get(3), 1);

  for (let position = 0; position < snapshots.length; position++) {
    assert.deepEqual(
      batch.outcomes[position].identity,
      expectedIdentities[position],
    );
    const offline = await cacheSkillFolder({
      ...expectedIdentities[position],
      cacheRoot,
      readSnapshot: async () => {
        throw new Error("reader disabled for offline check");
      },
    });
    assert.deepEqual(
      await readFile(join(offline.path, "SKILL.md")),
      bytes[position],
    );
  }
});

test("failed attempts release position on settlement, invalid positions have no side effects, and later success sticks", async (t) => {
  const rawRoot = await mkdtemp(join(tmpdir(), "folder-batch-settle-"));
  const cacheRoot = await realpath(rawRoot);
  t.after(() => rm(rawRoot, { recursive: true, force: true }));

  const bytes = [Buffer.from("zero recovered\n"), Buffer.from("one ok\n")];
  const snapshots = [
    snapshot(
      { repository, folder: "skills/zero", commit: "0".repeat(40) },
      bytes[0],
    ),
    snapshot(
      { repository, folder: "skills/one", commit: "0".repeat(40) },
      bytes[1],
    ),
  ];
  const requests = snapshots.map(({ repository: repo, folder, commit }) => ({
    repository: repo,
    folder,
    commit,
  }));

  let attempt = 0;
  let zeroCalls = 0;
  let oneCalls = 0;
  let activeZero = null;
  let activeZeroStarted = null;

  const readSnapshot = async (identity) => {
    const position = snapshots.findIndex(
      (candidate) =>
        candidate.folder === identity.folder &&
        candidate.commit === identity.commit,
    );
    assert.notEqual(position, -1);
    if (attempt === 0) throw new Error(`initial failure ${position}`);
    if (position === 1) {
      oneCalls++;
      return snapshots[1];
    }
    zeroCalls++;
    if (activeZeroStarted) activeZeroStarted.resolve();
    if (activeZero) return activeZero.promise;
    return snapshots[0];
  };

  const batch = await cacheSkillFolderBatch(requests, {
    cacheRoot,
    readSnapshot,
  });
  assert.deepEqual(
    batch.outcomes.map(({ status }) => status),
    ["failed", "failed"],
  );

  // Invalid positions while idle must throw with no side effects.
  attempt = 1;
  for (const invalid of [-1, requests.length, 0.5, Number.NaN]) {
    await assert.rejects(() => batch.retry([0, invalid]), RangeError);
  }
  assert.equal(zeroCalls, 0);
  assert.equal(oneCalls, 0);

  // First overlapping retry fails for position 0 and succeeds for position 1.
  activeZero = deferred();
  activeZeroStarted = deferred();
  const retryA = batch.retry([0]);
  await activeZeroStarted.promise;
  const retryB = batch.retry([0, 1]);
  assert.equal(zeroCalls, 1);

  activeZero.reject(new Error("first retry failure"));
  await Promise.all([retryA, retryB]);

  assert.equal(zeroCalls, 1);
  assert.equal(oneCalls, 1);
  assert.equal(batch.outcomes[0].status, "failed");
  assert.match(String(batch.outcomes[0].error), /first retry failure/);
  assert.equal(batch.outcomes[1].status, "cached");

  // Second retry fails after settlement released the slot; invalid call while pending has no side effects.
  activeZero = deferred();
  activeZeroStarted = deferred();
  const retryC = batch.retry([0]);
  await activeZeroStarted.promise;
  await assert.rejects(() => batch.retry([0, 99]), RangeError);
  assert.equal(zeroCalls, 2);

  activeZero.reject(new Error("second retry failure"));
  await retryC;
  assert.equal(batch.outcomes[0].status, "failed");
  assert.match(String(batch.outcomes[0].error), /second retry failure/);

  // Third retry succeeds and is not overwritten or reread on later retries.
  activeZero = null;
  activeZeroStarted = null;
  await batch.retry([0, 1]);
  assert.equal(zeroCalls, 3);
  assert.equal(oneCalls, 1);
  assert.equal(batch.outcomes[0].status, "cached");

  await batch.retry([0, 1]);
  assert.equal(zeroCalls, 3);
  assert.equal(oneCalls, 1);

  // Second offline read with reader disabled works for both positions.
  for (let position = 0; position < snapshots.length; position++) {
    const offline = await cacheSkillFolder({
      ...requests[position],
      cacheRoot,
      readSnapshot: async () => {
        throw new Error("reader disabled for offline check");
      },
    });
    assert.deepEqual(
      await readFile(join(offline.path, "SKILL.md")),
      bytes[position],
    );
  }
});
