import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const START = Date.UTC(2026, 11, 30, 12, 0, 0);
const NEXT_MIDNIGHT = Date.UTC(2026, 11, 31, 0, 0, 0);
const PRIMARY = "primary-source";
const CONTROL = "control-source";
const PRIMARY_POLICY = { saveToDisk: true, keepMs: 60_000, dailyLimit: 3 };
const CONTROL_POLICY = { saveToDisk: true, keepMs: 120_000, dailyLimit: 2 };

const SHARED_QUERY = {
  text: "shared question",
  owner: "synthetic",
  limit: 5,
  page: 1,
};
const SECOND_PRIMARY_QUERY = {
  text: "exhausted check",
  owner: "synthetic",
  limit: 5,
  page: 1,
};
const CONTROL_QUERY_ONE = {
  text: "control one",
  owner: "synthetic",
  limit: 5,
  page: 1,
};
const CONTROL_QUERY_TWO = {
  text: "control two",
  owner: "synthetic",
  limit: 5,
  page: 1,
};

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function createDisposableStore(t) {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "cache-cleared-gen-late-")),
  );
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cachePath = join(dir, "search-cache.json");
  return {
    open(now) {
      return createSearchCache({ file: nodeCacheFile(cachePath), now });
    },
  };
}

function ok(results) {
  return { ok: true, results };
}

async function runStaleWriterScenario(
  t,
  { oldResults, freshResults, expiryResults },
) {
  const store = await createDisposableStore(t);
  let now = START;
  const clock = () => now;

  const handleA = store.open(clock);
  const handleB = store.open(clock);

  const primaryAsks = { value: 0 };
  const controlAsks = { value: 0 };

  const oldStarted = deferred();
  const oldGate = deferred();

  // Start the first synthetic request on handle A and hold it open.
  const oldPromise = handleA.search(
    PRIMARY,
    SHARED_QUERY,
    PRIMARY_POLICY,
    async () => {
      primaryAsks.value++;
      oldStarted.resolve();
      return oldGate.promise;
    },
  );
  await oldStarted.promise;
  assert.equal(primaryAsks.value, 1);

  // Clear through handle B to advance the stored generation while preserving counts.
  await handleB.clear();

  // Repopulate the identical question through handle B before the old response arrives.
  const tFresh = START + 10_000;
  now = tFresh;
  const freshAnswer = await handleB.search(
    PRIMARY,
    SHARED_QUERY,
    PRIMARY_POLICY,
    async () => {
      primaryAsks.value++;
      return ok(freshResults);
    },
  );
  assert.equal(freshAnswer.ok, true);
  assert.equal(freshAnswer.fromCache, undefined);
  assert.equal(freshAnswer.fetchedAt, tFresh);
  assert.deepEqual(freshAnswer.results, freshResults);
  assert.equal(primaryAsks.value, 2);

  // Populate an independent control source in the new generation.
  const tControlOne = START + 11_000;
  now = tControlOne;
  const controlOne = await handleB.search(
    CONTROL,
    CONTROL_QUERY_ONE,
    CONTROL_POLICY,
    async () => {
      controlAsks.value++;
      return ok(["control-one-item"]);
    },
  );
  assert.equal(controlOne.ok, true);
  assert.equal(controlOne.fromCache, undefined);
  assert.equal(controlOne.fetchedAt, tControlOne);
  assert.deepEqual(controlOne.results, ["control-one-item"]);
  assert.equal(controlAsks.value, 1);

  // Now deliver the stale pre-clear response to handle A.
  const tOldDelivered = START + 20_000;
  now = tOldDelivered;
  oldGate.resolve(ok(oldResults));
  const oldSettled = await oldPromise;
  assert.equal(oldSettled.ok, true);
  assert.equal(oldSettled.fromCache, undefined);
  assert.equal(oldSettled.fetchedAt, tOldDelivered);
  assert.deepEqual(oldSettled.results, oldResults);
  assert.equal(primaryAsks.value, 2);
  assert.equal(controlAsks.value, 1);

  // Reopen through a third handle and verify the fresh answer survived across all handles.
  const tReopen = START + 30_000;
  now = tReopen;
  const handleC = store.open(clock);

  for (const handle of [handleC, handleA, handleB]) {
    const hit = await handle.search(
      PRIMARY,
      SHARED_QUERY,
      PRIMARY_POLICY,
      async () => {
        primaryAsks.value++;
        return ok(["unexpected-primary-refetch"]);
      },
    );
    assert.equal(hit.ok, true);
    assert.equal(hit.fromCache, true);
    assert.equal(hit.fetchedAt, tFresh);
    assert.deepEqual(hit.results, freshResults);
  }
  assert.equal(primaryAsks.value, 2);

  // The control source remains cached and independent.
  const controlHit = await handleC.search(
    CONTROL,
    CONTROL_QUERY_ONE,
    CONTROL_POLICY,
    async () => {
      controlAsks.value++;
      return ok(["unexpected-control-refetch"]);
    },
  );
  assert.equal(controlHit.ok, true);
  assert.equal(controlHit.fromCache, true);
  assert.equal(controlHit.fetchedAt, tControlOne);
  assert.deepEqual(controlHit.results, ["control-one-item"]);
  assert.equal(controlAsks.value, 1);

  // Advance to the exact expiry of the fresh primary answer.
  const tExpiry = tFresh + PRIMARY_POLICY.keepMs;
  now = tExpiry;
  const afterExpiry = await handleC.search(
    PRIMARY,
    SHARED_QUERY,
    PRIMARY_POLICY,
    async () => {
      primaryAsks.value++;
      return ok(expiryResults);
    },
  );
  assert.equal(afterExpiry.ok, true);
  assert.equal(afterExpiry.fromCache, undefined);
  assert.equal(afterExpiry.fetchedAt, tExpiry);
  assert.deepEqual(afterExpiry.results, expiryResults);
  assert.equal(primaryAsks.value, 3);

  // Repeating the post-expiry query hits the cache and costs no extra allowance.
  const afterExpiryHit = await handleC.search(
    PRIMARY,
    SHARED_QUERY,
    PRIMARY_POLICY,
    async () => {
      primaryAsks.value++;
      return ok(["unexpected-after-expiry-refetch"]);
    },
  );
  assert.equal(afterExpiryHit.ok, true);
  assert.equal(afterExpiryHit.fromCache, true);
  assert.equal(afterExpiryHit.fetchedAt, tExpiry);
  assert.deepEqual(afterExpiryHit.results, expiryResults);
  assert.equal(primaryAsks.value, 3);

  // Daily allowance counts pre-clear, post-clear, and post-expiry asks (3 of 3 used).
  const primaryBlocked = await handleC.search(
    PRIMARY,
    SECOND_PRIMARY_QUERY,
    PRIMARY_POLICY,
    async () => {
      primaryAsks.value++;
      return ok(["unexpected-over-limit"]);
    },
  );
  assert.deepEqual(primaryBlocked, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${PRIMARY}`,
    retryAt: NEXT_MIDNIGHT,
  });
  assert.equal(primaryAsks.value, 3);

  // Control source is still fresh (keepMs 120_000) and still has its remaining daily ask.
  const controlStillCached = await handleC.search(
    CONTROL,
    CONTROL_QUERY_ONE,
    CONTROL_POLICY,
    async () => {
      controlAsks.value++;
      return ok(["unexpected-control-expired"]);
    },
  );
  assert.equal(controlStillCached.ok, true);
  assert.equal(controlStillCached.fromCache, true);
  assert.equal(controlStillCached.fetchedAt, tControlOne);
  assert.deepEqual(controlStillCached.results, ["control-one-item"]);
  assert.equal(controlAsks.value, 1);

  const controlTwo = await handleC.search(
    CONTROL,
    CONTROL_QUERY_TWO,
    CONTROL_POLICY,
    async () => {
      controlAsks.value++;
      return ok(["control-two-item"]);
    },
  );
  assert.equal(controlTwo.ok, true);
  assert.equal(controlTwo.fromCache, undefined);
  assert.equal(controlTwo.fetchedAt, tExpiry);
  assert.deepEqual(controlTwo.results, ["control-two-item"]);
  assert.equal(controlAsks.value, 2);
}

test("stale writer after clear cannot overwrite a fresh answer to the identical question", async (t) => {
  await t.test(
    "fresh empty result survives delayed nonempty pre-clear response",
    async (subtest) => {
      await runStaleWriterScenario(subtest, {
        oldResults: ["old-nonempty-item"],
        freshResults: [],
        expiryResults: ["expiry-refetched-item"],
      });
    },
  );

  await t.test(
    "fresh nonempty result survives delayed empty pre-clear response",
    async (subtest) => {
      await runStaleWriterScenario(subtest, {
        oldResults: [],
        freshResults: ["fresh-nonempty-item"],
        expiryResults: [],
      });
    },
  );
});
