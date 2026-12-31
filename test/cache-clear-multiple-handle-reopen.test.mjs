import test from "node:test";
import assert from "node:assert/strict";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const START = Date.UTC(2026, 11, 30, 12, 0, 0);
const NEXT_MIDNIGHT = Date.UTC(2026, 11, 31, 0, 0, 0);
const PRIMARY = "primary-source";
const SECONDARY = "secondary-source";
const PRIMARY_POLICY = { saveToDisk: true, keepMs: 60_000, dailyLimit: 4 };
const SECONDARY_POLICY = { saveToDisk: true, keepMs: 60_000, dailyLimit: 2 };

const queryOne = { text: "alpha", owner: "synthetic", limit: 5, page: 1 };
const queryTwo = { text: "beta", owner: "synthetic", limit: 5, page: 1 };
const queryThree = { text: "gamma", owner: "synthetic", limit: 5, page: 1 };
const secondaryOne = { text: "delta", owner: "synthetic", limit: 5, page: 1 };
const secondaryTwo = { text: "epsilon", owner: "synthetic", limit: 5, page: 1 };
const secondaryThree = { text: "zeta", owner: "synthetic", limit: 5, page: 1 };

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function createSyntheticStore() {
  let text;
  let lock = Promise.resolve();
  return {
    openHandle(now) {
      const file = {
        withLock(operation) {
          const next = lock.then(operation, operation);
          lock = next.then(
            () => undefined,
            () => undefined,
          );
          return next;
        },
        async read() {
          return text;
        },
        async replace(next) {
          text = next;
        },
      };
      return createSearchCache({ file, now });
    },
  };
}

function ok(label) {
  return { ok: true, results: [label] };
}

async function runGenerationBoundary(order) {
  const store = createSyntheticStore();
  let now = START;
  const clock = () => now;
  const handleA = store.openHandle(clock);
  const handleB = store.openHandle(clock);
  const handleC = store.openHandle(clock);

  const primaryAsks = { value: 0 };
  const secondaryAsks = { value: 0 };

  const oldOneStarted = deferred();
  const oldTwoStarted = deferred();
  const oldOneGate = deferred();
  const oldTwoGate = deferred();
  const freshOneStarted = deferred();
  const freshOneGate = deferred();

  // Start two different uncached queries from independent handles.
  const oldOne = handleA.search(PRIMARY, queryOne, PRIMARY_POLICY, async () => {
    primaryAsks.value++;
    oldOneStarted.resolve();
    return oldOneGate.promise;
  });
  const oldTwo = handleB.search(PRIMARY, queryTwo, PRIMARY_POLICY, async () => {
    primaryAsks.value++;
    oldTwoStarted.resolve();
    return oldTwoGate.promise;
  });
  await Promise.all([oldOneStarted.promise, oldTwoStarted.promise]);
  assert.equal(primaryAsks.value, 2);

  // Clear from the third handle to advance the shared generation boundary.
  await handleC.clear();

  // Repeat queryOne in the new generation and complete it before the old work finishes.
  const tFreshOne = START + 10_000;
  now = tFreshOne;
  const freshOne = handleA.search(
    PRIMARY,
    queryOne,
    PRIMARY_POLICY,
    async () => {
      primaryAsks.value++;
      freshOneStarted.resolve();
      return freshOneGate.promise;
    },
  );
  await freshOneStarted.promise;
  assert.equal(primaryAsks.value, 3);

  freshOneGate.resolve(ok("alpha-new"));
  const freshResult = await freshOne;
  assert.equal(freshResult.ok, true);
  assert.equal(freshResult.fromCache, undefined);
  assert.equal(freshResult.fetchedAt, tFreshOne);
  assert.deepEqual(freshResult.results, ["alpha-new"]);

  // Populate the independent second source in the new generation.
  const tSecondaryOne = START + 11_000;
  now = tSecondaryOne;
  const secResultOne = await handleC.search(
    SECONDARY,
    secondaryOne,
    SECONDARY_POLICY,
    async () => {
      secondaryAsks.value++;
      return ok("delta-one");
    },
  );
  assert.equal(secResultOne.ok, true);
  assert.equal(secResultOne.fetchedAt, tSecondaryOne);
  assert.deepEqual(secResultOne.results, ["delta-one"]);
  assert.equal(secondaryAsks.value, 1);

  // Complete the pre-clear requests in the requested order.
  const oldTasks = {
    one: { gate: oldOneGate, promise: oldOne, label: "alpha-old" },
    two: { gate: oldTwoGate, promise: oldTwo, label: "beta-old" },
  };
  for (const [index, key] of order.entries()) {
    const completedAt = START + 20_000 + index * 1_000;
    now = completedAt;
    oldTasks[key].gate.resolve(ok(oldTasks[key].label));
    const settled = await oldTasks[key].promise;
    assert.equal(settled.ok, true);
    assert.equal(settled.fromCache, undefined);
    assert.equal(settled.fetchedAt, completedAt);
    assert.deepEqual(settled.results, [oldTasks[key].label]);
  }
  assert.equal(primaryAsks.value, 3);
  assert.equal(secondaryAsks.value, 1);

  // Reopen and inspect answers, fetched times, and remaining allowance through public searches.
  const tReopen = START + 30_000;
  now = tReopen;
  const reopened = store.openHandle(clock);

  // Repeated queryOne keeps the new-generation answer and costs nothing.
  for (const handle of [reopened, handleA, handleB]) {
    const hitOne = await handle.search(
      PRIMARY,
      queryOne,
      PRIMARY_POLICY,
      async () => {
        primaryAsks.value++;
        return ok("unexpected-alpha");
      },
    );
    assert.equal(hitOne.ok, true);
    assert.equal(hitOne.fromCache, true);
    assert.equal(hitOne.fetchedAt, tFreshOne);
    assert.deepEqual(hitOne.results, ["alpha-new"]);
  }
  assert.equal(primaryAsks.value, 3);

  // Cleared queryTwo was not repopulated by the late completion and uses the last remaining ask.
  const reopenTwo = await reopened.search(
    PRIMARY,
    queryTwo,
    PRIMARY_POLICY,
    async () => {
      primaryAsks.value++;
      return ok("beta-reopened");
    },
  );
  assert.equal(reopenTwo.ok, true);
  assert.equal(reopenTwo.fromCache, undefined);
  assert.equal(reopenTwo.fetchedAt, tReopen);
  assert.deepEqual(reopenTwo.results, ["beta-reopened"]);
  assert.equal(primaryAsks.value, 4);

  // A new uncached query on the primary source is blocked because all 4 asks remain counted.
  const primaryBlocked = await reopened.search(
    PRIMARY,
    queryThree,
    PRIMARY_POLICY,
    async () => {
      primaryAsks.value++;
      return ok("unexpected-gamma");
    },
  );
  assert.deepEqual(primaryBlocked, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${PRIMARY}`,
    retryAt: NEXT_MIDNIGHT,
  });
  assert.equal(primaryAsks.value, 4);

  // Cache hits remain free even after the primary source daily limit is exhausted.
  const hitOneAtLimit = await reopened.search(
    PRIMARY,
    queryOne,
    PRIMARY_POLICY,
    async () => {
      primaryAsks.value++;
      return ok("unexpected-alpha-at-limit");
    },
  );
  assert.equal(hitOneAtLimit.ok, true);
  assert.equal(hitOneAtLimit.fromCache, true);
  assert.equal(hitOneAtLimit.fetchedAt, tFreshOne);
  assert.deepEqual(hitOneAtLimit.results, ["alpha-new"]);

  const hitTwoAtLimit = await reopened.search(
    PRIMARY,
    queryTwo,
    PRIMARY_POLICY,
    async () => {
      primaryAsks.value++;
      return ok("unexpected-beta-at-limit");
    },
  );
  assert.equal(hitTwoAtLimit.ok, true);
  assert.equal(hitTwoAtLimit.fromCache, true);
  assert.equal(hitTwoAtLimit.fetchedAt, tReopen);
  assert.deepEqual(hitTwoAtLimit.results, ["beta-reopened"]);
  assert.equal(primaryAsks.value, 4);

  // Second source keeps its own cache and independent daily allowance.
  const secHit = await reopened.search(
    SECONDARY,
    secondaryOne,
    SECONDARY_POLICY,
    async () => {
      secondaryAsks.value++;
      return ok("unexpected-delta");
    },
  );
  assert.equal(secHit.ok, true);
  assert.equal(secHit.fromCache, true);
  assert.equal(secHit.fetchedAt, tSecondaryOne);
  assert.deepEqual(secHit.results, ["delta-one"]);
  assert.equal(secondaryAsks.value, 1);

  const tSecondaryTwo = START + 31_000;
  now = tSecondaryTwo;
  const secResultTwo = await reopened.search(
    SECONDARY,
    secondaryTwo,
    SECONDARY_POLICY,
    async () => {
      secondaryAsks.value++;
      return ok("epsilon-two");
    },
  );
  assert.equal(secResultTwo.ok, true);
  assert.equal(secResultTwo.fromCache, undefined);
  assert.equal(secResultTwo.fetchedAt, tSecondaryTwo);
  assert.deepEqual(secResultTwo.results, ["epsilon-two"]);
  assert.equal(secondaryAsks.value, 2);

  const secBlocked = await reopened.search(
    SECONDARY,
    secondaryThree,
    SECONDARY_POLICY,
    async () => {
      secondaryAsks.value++;
      return ok("unexpected-zeta");
    },
  );
  assert.deepEqual(secBlocked, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${SECONDARY}`,
    retryAt: NEXT_MIDNIGHT,
  });
  assert.equal(secondaryAsks.value, 2);

  const secHitAtLimit = await reopened.search(
    SECONDARY,
    secondaryOne,
    SECONDARY_POLICY,
    async () => {
      secondaryAsks.value++;
      return ok("unexpected-delta-at-limit");
    },
  );
  assert.equal(secHitAtLimit.ok, true);
  assert.equal(secHitAtLimit.fromCache, true);
  assert.equal(secHitAtLimit.fetchedAt, tSecondaryOne);
  assert.deepEqual(secHitAtLimit.results, ["delta-one"]);
  assert.equal(secondaryAsks.value, 2);
}

test("cache clear generation boundary holds across three handles and reopen", async (t) => {
  await t.test(
    "late repeated query completes before late unrepeated query",
    async () => {
      await runGenerationBoundary(["one", "two"]);
    },
  );
  await t.test(
    "late unrepeated query completes before late repeated query",
    async () => {
      await runGenerationBoundary(["two", "one"]);
    },
  );
});
