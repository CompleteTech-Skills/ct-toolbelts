import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolderBatch } from "../packages/core/src/folder-batch-retry-selection.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/bounded-batch";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function flushMicrotasks() {
  return new Promise((resolve) => setImmediate(resolve));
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

function makeFixtures(names) {
  const contents = names.map((name) =>
    Buffer.from(`synthetic skill content for ${name}\n`),
  );
  const snapshots = names.map((name, index) =>
    snapshot(
      { repository, folder: `skills/${name}`, commit: "0".repeat(40) },
      contents[index],
    ),
  );
  const requests = snapshots.map(({ repository: repo, folder, commit }) => ({
    repository: repo,
    folder,
    commit,
  }));
  return { contents, snapshots, requests };
}

test("rejects invalid maxConcurrency values before any snapshot read or cache write", async (t) => {
  const rawRoot = await mkdtemp(join(tmpdir(), "bounded-batch-invalid-"));
  const cacheRoot = await realpath(rawRoot);
  t.after(() => rm(rawRoot, { recursive: true, force: true }));

  const { requests } = makeFixtures(["alpha"]);
  let readCalls = 0;

  for (const invalid of [
    0,
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    "2",
    null,
  ]) {
    await assert.rejects(
      () =>
        cacheSkillFolderBatch(requests, {
          cacheRoot,
          maxConcurrency: invalid,
          readSnapshot: async () => {
            readCalls += 1;
            throw new Error("readSnapshot must not be called");
          },
        }),
      (error) =>
        error instanceof RangeError &&
        error.message === "maxConcurrency must be a positive integer",
    );
  }

  assert.equal(readCalls, 0);
  assert.deepEqual(await readdir(cacheRoot), []);
});

test("initial fill enforces default maxConcurrency of 4 with out-of-order completion", async (t) => {
  const rawRoot = await mkdtemp(join(tmpdir(), "bounded-batch-default-"));
  const cacheRoot = await realpath(rawRoot);
  t.after(() => rm(rawRoot, { recursive: true, force: true }));

  const names = ["p0", "p1", "p2", "p3", "p4", "p5"];
  const { contents, snapshots, requests } = makeFixtures(names);
  const gates = names.map(() => deferred());
  const started = names.map(() => deferred());

  let active = 0;
  let maxActive = 0;
  const startOrder = [];

  const batchPromise = cacheSkillFolderBatch(requests, {
    cacheRoot,
    readSnapshot: async (identity) => {
      const index = requests.findIndex(
        (candidate) =>
          candidate.repository === identity.repository &&
          candidate.folder === identity.folder &&
          candidate.commit === identity.commit,
      );
      assert.notEqual(index, -1);
      active += 1;
      maxActive = Math.max(maxActive, active);
      startOrder.push(index);
      started[index].resolve();
      try {
        return await gates[index].promise;
      } finally {
        active -= 1;
      }
    },
  });

  await Promise.all([
    started[0].promise,
    started[1].promise,
    started[2].promise,
    started[3].promise,
  ]);
  await flushMicrotasks();
  assert.equal(active, 4);
  assert.deepEqual(
    [...startOrder].sort((a, b) => a - b),
    [0, 1, 2, 3],
  );

  // Release out of order: p2 before p0/p1/p3.
  gates[2].resolve(snapshots[2]);
  await started[4].promise;
  await flushMicrotasks();
  assert.equal(maxActive, 4);
  assert.deepEqual(
    [...startOrder].sort((a, b) => a - b),
    [0, 1, 2, 3, 4],
  );

  gates[0].resolve(snapshots[0]);
  await started[5].promise;
  await flushMicrotasks();
  assert.equal(maxActive, 4);
  assert.deepEqual(
    [...startOrder].sort((a, b) => a - b),
    [0, 1, 2, 3, 4, 5],
  );

  gates[4].resolve(snapshots[4]);
  gates[1].resolve(snapshots[1]);
  gates[5].resolve(snapshots[5]);
  gates[3].resolve(snapshots[3]);

  const batch = await batchPromise;
  assert.equal(maxActive, 4);
  assert.equal(active, 0);
  assert.deepEqual(
    batch.outcomes.map(({ status }) => status),
    names.map(() => "cached"),
  );

  for (let i = 0; i < names.length; i += 1) {
    const offline = await cacheSkillFolder({
      ...requests[i],
      cacheRoot,
      readSnapshot: async () => {
        throw new Error("reader disabled for offline check");
      },
    });
    assert.deepEqual(
      await readFile(join(offline.path, "SKILL.md")),
      contents[i],
    );
  }
});

test("initial fill enforces explicit maxConcurrency and continues after a failure", async (t) => {
  const rawRoot = await mkdtemp(join(tmpdir(), "bounded-batch-initial-"));
  const cacheRoot = await realpath(rawRoot);
  t.after(() => rm(rawRoot, { recursive: true, force: true }));

  const names = ["alpha", "beta", "gamma", "delta", "epsilon"];
  const { contents, snapshots, requests } = makeFixtures(names);
  const gates = names.map(() => deferred());
  const started = names.map(() => deferred());

  let active = 0;
  let maxActive = 0;
  const startOrder = [];

  const batchPromise = cacheSkillFolderBatch(requests, {
    cacheRoot,
    maxConcurrency: 2,
    readSnapshot: async (identity) => {
      const index = requests.findIndex(
        (candidate) =>
          candidate.repository === identity.repository &&
          candidate.folder === identity.folder &&
          candidate.commit === identity.commit,
      );
      assert.notEqual(index, -1);
      active += 1;
      maxActive = Math.max(maxActive, active);
      startOrder.push(index);
      started[index].resolve();
      try {
        return await gates[index].promise;
      } finally {
        active -= 1;
      }
    },
  });

  await Promise.all([started[0].promise, started[1].promise]);
  await flushMicrotasks();
  assert.equal(active, 2);
  assert.deepEqual(
    [...startOrder].sort((a, b) => a - b),
    [0, 1],
  );

  // Complete index 1 before index 0 (out of order).
  gates[1].resolve(snapshots[1]);
  await started[2].promise;
  await flushMicrotasks();
  assert.equal(maxActive, 2);
  assert.deepEqual(
    [...startOrder].sort((a, b) => a - b),
    [0, 1, 2],
  );

  // Fail index 2; queued indices 3 and 4 must continue making progress.
  gates[2].reject(new Error("synthetic gamma failure"));
  await started[3].promise;
  await flushMicrotasks();
  assert.equal(maxActive, 2);
  assert.deepEqual(
    [...startOrder].sort((a, b) => a - b),
    [0, 1, 2, 3],
  );

  gates[0].resolve(snapshots[0]);
  await started[4].promise;
  await flushMicrotasks();
  assert.equal(maxActive, 2);
  assert.deepEqual(
    [...startOrder].sort((a, b) => a - b),
    [0, 1, 2, 3, 4],
  );

  gates[4].resolve(snapshots[4]);
  gates[3].resolve(snapshots[3]);

  const batch = await batchPromise;
  assert.equal(maxActive, 2);
  assert.equal(active, 0);
  assert.deepEqual(
    batch.outcomes.map(({ status }) => status),
    ["cached", "cached", "failed", "cached", "cached"],
  );
  assert.match(String(batch.outcomes[2].error), /synthetic gamma failure/);
  for (const index of [0, 1, 3, 4]) {
    assert.deepEqual(
      await readFile(join(batch.outcomes[index].value.path, "SKILL.md")),
      contents[index],
    );
  }
});

test("overlapping retries share one queue and bound, deduplicate positions, preserve successes, and reopen offline", async (t) => {
  const rawRoot = await mkdtemp(join(tmpdir(), "bounded-batch-retries-"));
  const cacheRoot = await realpath(rawRoot);
  t.after(() => rm(rawRoot, { recursive: true, force: true }));

  const names = ["zero", "one", "two", "three", "four"];
  const { contents, snapshots, requests } = makeFixtures(names);
  const expectedIdentities = requests.map((item) => ({ ...item }));

  let phase = "initial";
  let active = 0;
  let maxActive = 0;
  const retryReadCounts = new Map();
  let gates = [];
  let started = [];
  const retryStartOrder = [];

  const resetGates = () => {
    gates = names.map(() => deferred());
    started = names.map(() => deferred());
  };

  const batch = await cacheSkillFolderBatch(requests, {
    cacheRoot,
    maxConcurrency: 2,
    readSnapshot: async (identity) => {
      const position = expectedIdentities.findIndex(
        (candidate) =>
          candidate.repository === identity.repository &&
          candidate.folder === identity.folder &&
          candidate.commit === identity.commit,
      );
      assert.notEqual(
        position,
        -1,
        "reader must receive exact original identity",
      );
      if (phase === "initial") {
        if (position === 0) return snapshots[0];
        throw new Error(`initial failure ${position}`);
      }
      if (phase === "final") {
        retryReadCounts.set(position, (retryReadCounts.get(position) ?? 0) + 1);
        return snapshots[position];
      }
      retryReadCounts.set(position, (retryReadCounts.get(position) ?? 0) + 1);
      active += 1;
      maxActive = Math.max(maxActive, active);
      retryStartOrder.push(position);
      started[position].resolve();
      try {
        return await gates[position].promise;
      } finally {
        active -= 1;
      }
    },
  });

  assert.deepEqual(
    batch.outcomes.map(({ status }) => status),
    ["cached", "failed", "failed", "failed", "failed"],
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

  // Invalid retry selections must throw before scheduling any work.
  phase = "retry";
  resetGates();
  for (const invalid of [
    [1, -1],
    [1, names.length],
    [1, 0.5],
    [1, Number.NaN],
  ]) {
    await assert.rejects(() => batch.retry(invalid), RangeError);
  }
  assert.equal(retryReadCounts.size, 0);
  assert.equal(active, 0);

  // Launch two overlapping retries:
  // retryA selects [1, 2, 3] (1 and 2 run immediately, 3 waits in queue).
  // retryB selects [2, 3, 4, 0, 1] (1 and 2 are running, 3 is queued, 4 is queued, 0 is cached).
  const retryA = batch.retry([1, 2, 3]);
  await Promise.all([started[1].promise, started[2].promise]);
  await flushMicrotasks();
  assert.equal(active, 2);
  assert.deepEqual(
    [...retryStartOrder].sort((a, b) => a - b),
    [1, 2],
  );

  const retryB = batch.retry([2, 3, 4, 0, 1]);
  await flushMicrotasks();
  assert.equal(active, 2);
  assert.equal(maxActive, 2);
  assert.deepEqual(
    [...retryStartOrder].sort((a, b) => a - b),
    [1, 2],
  );
  assert.equal(retryReadCounts.get(0), undefined);
  assert.equal(retryReadCounts.get(1), 1);
  assert.equal(retryReadCounts.get(2), 1);
  assert.equal(retryReadCounts.get(3), undefined);
  assert.equal(retryReadCounts.get(4), undefined);

  // Fail position 2 first (out of order); position 3 should start next.
  gates[2].reject(new Error("retry failure for two"));
  await started[3].promise;
  await flushMicrotasks();
  assert.equal(maxActive, 2);
  assert.deepEqual(
    [...retryStartOrder].sort((a, b) => a - b),
    [1, 2, 3],
  );

  // Resolve position 1; position 4 should start next.
  gates[1].resolve(snapshots[1]);
  await started[4].promise;
  await flushMicrotasks();
  assert.equal(maxActive, 2);
  assert.deepEqual(
    [...retryStartOrder].sort((a, b) => a - b),
    [1, 2, 3, 4],
  );

  // Release 4 before 3 (out of order).
  gates[4].resolve(snapshots[4]);
  gates[3].resolve(snapshots[3]);

  const [outcomesA, outcomesB] = await Promise.all([retryA, retryB]);
  assert.equal(outcomesA, outcomesB);
  assert.equal(maxActive, 2);
  assert.equal(active, 0);
  assert.deepEqual(
    batch.outcomes.map(({ status }) => status),
    ["cached", "cached", "failed", "cached", "cached"],
  );
  assert.match(String(batch.outcomes[2].error), /retry failure for two/);
  assert.equal(retryReadCounts.get(0), undefined);
  assert.equal(retryReadCounts.get(1), 1);
  assert.equal(retryReadCounts.get(2), 1);
  assert.equal(retryReadCounts.get(3), 1);
  assert.equal(retryReadCounts.get(4), 1);

  for (let i = 0; i < names.length; i += 1) {
    assert.deepEqual(batch.outcomes[i].identity, expectedIdentities[i]);
  }

  // Final retry recovers only position 2; cached positions are untouched.
  phase = "final";
  await batch.retry([0, 1, 2, 3, 4]);
  assert.deepEqual(
    batch.outcomes.map(({ status }) => status),
    ["cached", "cached", "cached", "cached", "cached"],
  );
  assert.equal(retryReadCounts.get(0), undefined);
  assert.equal(retryReadCounts.get(1), 1);
  assert.equal(retryReadCounts.get(2), 2);
  assert.equal(retryReadCounts.get(3), 1);
  assert.equal(retryReadCounts.get(4), 1);

  // Offline reopen succeeds byte-for-byte without another read.
  const cachedPaths = [];
  for (let i = 0; i < names.length; i += 1) {
    const offline = await cacheSkillFolder({
      ...expectedIdentities[i],
      cacheRoot,
      readSnapshot: async () => {
        throw new Error("reader disabled for offline check");
      },
    });
    cachedPaths.push(offline.path);
    assert.deepEqual(
      await readFile(join(offline.path, "SKILL.md")),
      contents[i],
    );
  }

  // Cache verification remains intact: tampering with a cached file is rejected offline.
  await writeFile(join(cachedPaths[0], "SKILL.md"), Buffer.from("tampered\n"));
  await assert.rejects(
    () =>
      cacheSkillFolder({
        ...expectedIdentities[0],
        cacheRoot,
        readSnapshot: async () => {
          throw new Error("reader disabled for tamper check");
        },
      }),
    /Cached file bytes do not match manifest/i,
  );
});
