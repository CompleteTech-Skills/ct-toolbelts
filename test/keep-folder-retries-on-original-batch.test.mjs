import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { cacheSkillFolderBatch } from "../packages/core/src/folder-batch-retry-selection.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/original-batch-retries";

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

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

test("batch retries stay bound to original resolved root and private retry state", async (t) => {
  const originalCwd = process.cwd();
  const rawBase = await mkdtemp(join(tmpdir(), "folder-original-batch-"));
  const base = await realpath(rawBase);
  const workA = join(base, "work-a");
  const workB = join(base, "work-b");
  const relCache = join("nested", "cache");
  const expectedCacheRoot = join(workA, relCache);
  const wrongCacheRoot = join(workB, relCache);
  await mkdir(workA, { recursive: true });
  await mkdir(workB, { recursive: true });
  t.after(async () => {
    process.chdir(originalCwd);
    await rm(rawBase, { recursive: true, force: true });
  });

  const bytes = [
    Buffer.from("alpha cached initially\n"),
    Buffer.from("beta recovers after failed retry\n"),
    Buffer.from("gamma independent retry\n"),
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
  ];
  const requests = snapshots.map(({ repository: repo, folder, commit }) => ({
    repository: repo,
    folder,
    commit,
  }));
  const pinnedIdentities = requests.map((item) => ({ ...item }));

  const callCounts = [0, 0, 0];
  let betaMode = "fail";
  let betaGate = null;
  let betaStarted = null;
  let gammaGate = null;
  let gammaStarted = null;
  let initialPhase = true;

  const readSnapshot = async (identity) => {
    const position = pinnedIdentities.findIndex(
      (candidate) =>
        candidate.repository === identity.repository &&
        candidate.folder === identity.folder &&
        candidate.commit === identity.commit,
    );
    assert.notEqual(
      position,
      -1,
      "reader must receive only original pinned identities",
    );
    callCounts[position]++;

    if (initialPhase) {
      if (position === 0) return snapshots[0];
      throw new Error(`initial failure for position ${position}`);
    }

    if (position === 0) {
      assert.fail("completed position 0 must not be re-read on retry");
    }

    if (position === 1) {
      if (betaStarted) betaStarted.resolve();
      if (betaGate) return betaGate.promise;
      if (betaMode === "fail") throw new Error("beta retry still failed");
      return snapshots[1];
    }

    if (gammaStarted) gammaStarted.resolve();
    if (gammaGate) return gammaGate.promise;
    return snapshots[2];
  };

  process.chdir(workA);
  const relativeRoot = relative(workA, expectedCacheRoot);
  const batch = await cacheSkillFolderBatch(requests, {
    cacheRoot: relativeRoot,
    readSnapshot,
  });
  assert.deepEqual(
    batch.outcomes.map(({ status }) => status),
    ["cached", "failed", "failed"],
  );
  assert.deepEqual(callCounts, [1, 1, 1]);

  // Switch working directory before retries to verify root was resolved once.
  process.chdir(workB);

  // Mutate caller request inputs and returned outcome objects in every way.
  requests[1].repository = "other-org/other-repo";
  requests[1].folder = "skills/redirected";
  requests[1].commit = "a".repeat(40);

  const cachedOutcome = batch.outcomes[0];
  assert.equal(cachedOutcome.status, "cached");
  cachedOutcome.status = "failed";
  cachedOutcome.identity.repository = "tampered/repo";
  cachedOutcome.identity.folder = "skills/tampered";
  cachedOutcome.identity.commit = "b".repeat(40);
  cachedOutcome.value.files.push("extra.txt");
  cachedOutcome.value.identity.folder = "skills/tampered";

  const betaOutcome = batch.outcomes[1];
  assert.equal(betaOutcome.status, "failed");
  betaOutcome.status = "cached";
  betaOutcome.identity.repository = "redirected/repo";
  betaOutcome.identity.folder = "skills/redirected";
  betaOutcome.identity.commit = "c".repeat(40);

  // Also replace the public array slot for position 2.
  batch.outcomes[2] = {
    status: "cached",
    identity: {
      repository: "replaced/repo",
      folder: "skills/replaced",
      commit: "d".repeat(40),
    },
    value: {
      path: wrongCacheRoot,
      files: ["fake.md"],
      identity: {
        repository: "replaced/repo",
        folder: "skills/replaced",
        commit: "d".repeat(40),
      },
    },
  };

  // First retry: overlapping retry sets share pending beta read (fails);
  // gamma finishes independently while beta is still pending; alpha is not reread.
  initialPhase = false;
  betaGate = deferred();
  betaStarted = deferred();
  gammaGate = deferred();
  gammaStarted = deferred();

  const retryA = batch.retry([0, 1]);
  const betaDidStart = await Promise.race([
    betaStarted.promise.then(() => true),
    retryA.then(() => false),
  ]);
  assert.equal(
    betaDidStart,
    true,
    "editing reported status must not suppress retry of failed position",
  );
  const retryB = batch.retry([1, 2]);
  const gammaDidStart = await Promise.race([
    gammaStarted.promise.then(() => true),
    retryB.then(() => false),
  ]);
  assert.equal(
    gammaDidStart,
    true,
    "replacing reported outcome must not suppress retry of failed position",
  );

  // Gamma must complete while beta is still pending.
  gammaGate.resolve(snapshots[2]);
  await assert.doesNotReject(() => Promise.resolve());
  const retryGammaOnly = batch.retry([2]);
  await retryGammaOnly;
  assert.equal(batch.outcomes[2].status, "cached");
  assert.deepEqual(batch.outcomes[2].identity, pinnedIdentities[2]);
  assert.deepEqual(callCounts, [1, 2, 2]);

  // Fail beta on this first retry.
  betaGate.reject(new Error("beta first retry failed"));
  await Promise.all([retryA, retryB]);

  assert.deepEqual(callCounts, [1, 2, 2]);
  assert.equal(batch.outcomes[1].status, "failed");
  assert.deepEqual(batch.outcomes[1].identity, pinnedIdentities[1]);
  assert.match(String(batch.outcomes[1].error), /beta first retry failed/);

  // Tamper with beta again before the second retry succeeds.
  batch.outcomes[1].status = "cached";
  betaGate = null;
  betaStarted = null;
  gammaGate = null;
  gammaStarted = null;
  betaMode = "ok";

  await batch.retry([0, 1, 2]);
  assert.deepEqual(callCounts, [1, 3, 2]);
  assert.equal(batch.outcomes[1].status, "cached");
  assert.deepEqual(batch.outcomes[1].identity, pinnedIdentities[1]);
  assert.deepEqual(batch.outcomes[1].value.files, ["SKILL.md"]);

  // A subsequent retry must not re-read any completed position.
  batch.outcomes[1].status = "failed";
  await batch.retry([0, 1, 2]);
  assert.deepEqual(callCounts, [1, 3, 2]);

  // Verify nothing was written under workB's relative cache path.
  assert.equal(
    await exists(wrongCacheRoot),
    false,
    "retry must not write under the new working directory",
  );

  // Reopen all three pins from the original cache root with the reader disabled.
  for (let position = 0; position < snapshots.length; position++) {
    const reopened = await cacheSkillFolder({
      ...pinnedIdentities[position],
      cacheRoot: expectedCacheRoot,
      readSnapshot: async () => {
        throw new Error("reader disabled for offline reopen");
      },
    });
    assert.deepEqual(reopened.files, ["SKILL.md"]);
    assert.deepEqual(
      await readFile(join(reopened.path, "SKILL.md")),
      bytes[position],
    );
  }
});
