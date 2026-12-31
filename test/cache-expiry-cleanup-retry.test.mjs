import test from "node:test";
import assert from "node:assert/strict";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const START = Date.UTC(2026, 11, 30, 12, 0, 0);
const UTC_MIDNIGHT = Date.UTC(2026, 11, 31, 0, 0, 0);
const RETRY_AT = START + 3_600_000;
const CLEANUP_TIME = START + 50_000;

const DAY_KEY = "2026-12-30";

const POLICIES = {
  expiredAlpha: { saveToDisk: true, keepMs: 30_000, dailyLimit: 2 },
  expiredBeta: { saveToDisk: true, keepMs: 45_000, dailyLimit: 1 },
  freshGamma: { saveToDisk: true, keepMs: 120_000, dailyLimit: 2 },
  freshDelta: { saveToDisk: true, keepMs: 180_000, dailyLimit: 1 },
  backoffEpsilon: { saveToDisk: true, keepMs: 60_000, dailyLimit: 2 },
};

function controlledClock(start) {
  let time = start;
  return {
    now: () => time,
    set(value) {
      time = value;
    },
  };
}

function memoryCacheFile() {
  let durable;
  let replaceCount = 0;
  let shouldFailReplace;
  let lastRejectedPayload;
  let lock = Promise.resolve();

  return {
    failNextCleanupReplace(
      error = new Error("injected cleanup write failure"),
    ) {
      shouldFailReplace = error;
    },
    get replaceCount() {
      return replaceCount;
    },
    lastRejectedState() {
      return lastRejectedPayload === undefined
        ? undefined
        : JSON.parse(lastRejectedPayload);
    },
    durableState() {
      return durable === undefined ? undefined : JSON.parse(durable);
    },
    createHandle() {
      return {
        withLock(operation) {
          const result = lock.then(operation);
          lock = result.then(
            () => undefined,
            () => undefined,
          );
          return result;
        },
        async read() {
          return durable;
        },
        async replace(text) {
          replaceCount += 1;
          if (shouldFailReplace !== undefined) {
            const error = shouldFailReplace;
            shouldFailReplace = undefined;
            lastRejectedPayload = text;
            throw error;
          }
          durable = text;
        },
      };
    },
  };
}

function okAnswer(source, version) {
  return { ok: true, results: [{ source, version }] };
}

function sourcesIn(state) {
  return Object.values(state.results)
    .map((entry) => entry.answer.results[0].source)
    .sort();
}

async function populateStore(clock, file) {
  const handle = createSearchCache({
    file: file.createHandle(),
    now: clock.now,
  });
  const calls = [];
  const ask =
    (source, version, answer = okAnswer(source, version)) =>
    async () => {
      calls.push(`${source}:${version}`);
      return answer;
    };

  await handle.search(
    "expired-alpha",
    { text: "shared query", page: 1 },
    POLICIES.expiredAlpha,
    ask("expired-alpha", "v1"),
  );

  clock.set(START + 5_000);
  await handle.search(
    "expired-beta",
    { text: "shared query", page: 1 },
    POLICIES.expiredBeta,
    ask("expired-beta", "v1"),
  );

  clock.set(START + 10_000);
  await handle.search(
    "fresh-gamma",
    { text: "shared query", page: 1 },
    POLICIES.freshGamma,
    ask("fresh-gamma", "v1"),
  );

  clock.set(START + 15_000);
  await handle.search(
    "fresh-delta",
    { text: "shared query", page: 1 },
    POLICIES.freshDelta,
    ask("fresh-delta", "v1"),
  );

  clock.set(START + 20_000);
  const backoffAnswer = await handle.search(
    "backoff-epsilon",
    { text: "shared query", page: 1 },
    POLICIES.backoffEpsilon,
    ask("backoff-epsilon", "v1", {
      ok: false,
      kind: "rate-limited",
      message: "source asked to wait",
      retryAt: RETRY_AT,
    }),
  );
  assert.deepEqual(backoffAnswer, {
    ok: false,
    kind: "rate-limited",
    message: "source asked to wait",
    retryAt: RETRY_AT,
  });

  assert.deepEqual(calls, [
    "expired-alpha:v1",
    "expired-beta:v1",
    "fresh-gamma:v1",
    "fresh-delta:v1",
    "backoff-epsilon:v1",
  ]);

  return { first: handle, initialCalls: calls };
}

async function verifyReopened(clock, file) {
  const reopened = createSearchCache({
    file: file.createHandle(),
    now: clock.now,
  });
  const calls = [];
  const ask =
    (source, label, answer = okAnswer(source, label)) =>
    async () => {
      calls.push(`${source}:${label}`);
      return answer;
    };

  const gamma = await reopened.search(
    "fresh-gamma",
    { text: "shared query", page: 1 },
    POLICIES.freshGamma,
    ask("fresh-gamma", "unexpected"),
  );
  const delta = await reopened.search(
    "fresh-delta",
    { text: "shared query", page: 1 },
    POLICIES.freshDelta,
    ask("fresh-delta", "unexpected"),
  );
  const betaRefusal = await reopened.search(
    "expired-beta",
    { text: "shared query", page: 1 },
    POLICIES.expiredBeta,
    ask("expired-beta", "unexpected"),
  );
  const epsilonRefusal = await reopened.search(
    "backoff-epsilon",
    { text: "shared query", page: 1 },
    POLICIES.backoffEpsilon,
    ask("backoff-epsilon", "unexpected"),
  );

  // Confirm no connector callbacks ran while serving fresh hits or enforcing limits.
  assert.deepEqual(calls, []);

  // expired-alpha had 1 reservation left (dailyLimit: 2); its expired entry is gone,
  // so it must miss and call the connector once, then exhaust its daily budget.
  const alphaRefreshed = await reopened.search(
    "expired-alpha",
    { text: "shared query", page: 1 },
    POLICIES.expiredAlpha,
    ask("expired-alpha", "v2"),
  );
  const alphaRefusal = await reopened.search(
    "expired-alpha",
    { text: "different query", page: 2 },
    POLICIES.expiredAlpha,
    ask("expired-alpha", "unexpected-after-limit"),
  );

  assert.deepEqual(calls, ["expired-alpha:v2"]);

  return {
    gamma,
    delta,
    betaRefusal,
    epsilonRefusal,
    alphaRefreshed,
    alphaRefusal,
    finalState: file.durableState(),
    finalCalls: calls,
  };
}

test("failed expiry cleanup write on a cache hit is observable, skips callbacks, recovers from a second handle, and matches successful cleanup", async () => {
  // --- Run 1: fail only the replacement that removes expired results ---
  const retryClock = controlledClock(START);
  const retryFile = memoryCacheFile();
  const { first } = await populateStore(retryClock, retryFile);

  const durableBeforeCleanup = retryFile.durableState();
  const replacesBeforeCleanup = retryFile.replaceCount;
  assert.deepEqual(sourcesIn(durableBeforeCleanup), [
    "expired-alpha",
    "expired-beta",
    "fresh-delta",
    "fresh-gamma",
  ]);
  assert.deepEqual(durableBeforeCleanup.counts, {
    [JSON.stringify(["expired-alpha", DAY_KEY])]: 1,
    [JSON.stringify(["expired-beta", DAY_KEY])]: 1,
    [JSON.stringify(["fresh-gamma", DAY_KEY])]: 1,
    [JSON.stringify(["fresh-delta", DAY_KEY])]: 1,
    [JSON.stringify(["backoff-epsilon", DAY_KEY])]: 1,
  });
  assert.deepEqual(durableBeforeCleanup.blocks, {
    "backoff-epsilon": RETRY_AT,
  });

  retryClock.set(CLEANUP_TIME);
  retryFile.failNextCleanupReplace(new Error("injected cleanup write failure"));

  const failedHitCalls = [];
  await assert.rejects(
    first.search(
      "fresh-gamma",
      { text: "shared query", page: 1 },
      POLICIES.freshGamma,
      async () => {
        failedHitCalls.push("fresh-gamma:unexpected");
        return okAnswer("fresh-gamma", "unexpected");
      },
    ),
    /injected cleanup write failure/,
  );

  // Only the cleanup replacement failed, no connector callback ran, and durable state is untouched.
  assert.deepEqual(failedHitCalls, []);
  assert.equal(retryFile.replaceCount, replacesBeforeCleanup + 1);
  assert.deepEqual(retryFile.durableState(), durableBeforeCleanup);

  // Confirm the rejected write was the exact cleanup write removing both expired entries.
  const rejectedState = retryFile.lastRejectedState();
  assert.deepEqual(sourcesIn(rejectedState), ["fresh-delta", "fresh-gamma"]);
  assert.deepEqual(rejectedState.counts, durableBeforeCleanup.counts);
  assert.deepEqual(rejectedState.blocks, durableBeforeCleanup.blocks);

  // Retry from a second handle without further failures.
  const second = createSearchCache({
    file: retryFile.createHandle(),
    now: retryClock.now,
  });
  const retryHitCalls = [];
  const retryHit = await second.search(
    "fresh-gamma",
    { text: "shared query", page: 1 },
    POLICIES.freshGamma,
    async () => {
      retryHitCalls.push("fresh-gamma:unexpected");
      return okAnswer("fresh-gamma", "unexpected");
    },
  );
  assert.deepEqual(retryHitCalls, []);
  assert.equal(retryFile.replaceCount, replacesBeforeCleanup + 2);
  assert.deepEqual(retryHit, {
    ...okAnswer("fresh-gamma", "v1"),
    fetchedAt: START + 10_000,
    fromCache: true,
  });

  const retryCleanedState = retryFile.durableState();
  assert.deepEqual(sourcesIn(retryCleanedState), [
    "fresh-delta",
    "fresh-gamma",
  ]);
  assert.deepEqual(retryCleanedState.counts, durableBeforeCleanup.counts);
  assert.deepEqual(retryCleanedState.blocks, durableBeforeCleanup.blocks);

  const retryReopened = await verifyReopened(retryClock, retryFile);

  // --- Run 2: baseline successful cleanup run for direct comparison ---
  const cleanClock = controlledClock(START);
  const cleanFile = memoryCacheFile();
  const { first: cleanFirst } = await populateStore(cleanClock, cleanFile);
  const cleanReplacesBeforeCleanup = cleanFile.replaceCount;

  cleanClock.set(CLEANUP_TIME);
  const cleanHitCalls = [];
  const cleanHit = await cleanFirst.search(
    "fresh-gamma",
    { text: "shared query", page: 1 },
    POLICIES.freshGamma,
    async () => {
      cleanHitCalls.push("fresh-gamma:unexpected");
      return okAnswer("fresh-gamma", "unexpected");
    },
  );
  assert.deepEqual(cleanHitCalls, []);
  assert.equal(cleanFile.replaceCount, cleanReplacesBeforeCleanup + 1);

  const cleanCleanedState = cleanFile.durableState();
  const cleanReopened = await verifyReopened(cleanClock, cleanFile);

  // --- Assert concrete outcomes and parity between retry and clean runs ---
  assert.deepEqual(retryHit, cleanHit);
  assert.deepEqual(retryCleanedState, cleanCleanedState);
  assert.deepEqual(retryReopened, cleanReopened);

  assert.deepEqual(retryReopened.gamma, {
    ...okAnswer("fresh-gamma", "v1"),
    fetchedAt: START + 10_000,
    fromCache: true,
  });
  assert.deepEqual(retryReopened.delta, {
    ...okAnswer("fresh-delta", "v1"),
    fetchedAt: START + 15_000,
    fromCache: true,
  });
  assert.deepEqual(retryReopened.betaRefusal, {
    ok: false,
    kind: "limit-reached",
    message: "Daily search limit reached for expired-beta",
    retryAt: UTC_MIDNIGHT,
  });
  assert.deepEqual(retryReopened.epsilonRefusal, {
    ok: false,
    kind: "limit-reached",
    message: "Search source backoff-epsilon asked to wait",
    retryAt: RETRY_AT,
  });
  assert.deepEqual(retryReopened.alphaRefreshed, {
    ...okAnswer("expired-alpha", "v2"),
    fetchedAt: CLEANUP_TIME,
  });
  assert.deepEqual(retryReopened.alphaRefusal, {
    ok: false,
    kind: "limit-reached",
    message: "Daily search limit reached for expired-alpha",
    retryAt: UTC_MIDNIGHT,
  });
  assert.deepEqual(sourcesIn(retryReopened.finalState), [
    "expired-alpha",
    "fresh-delta",
    "fresh-gamma",
  ]);
  assert.deepEqual(retryReopened.finalState.counts, {
    [JSON.stringify(["expired-alpha", DAY_KEY])]: 2,
    [JSON.stringify(["expired-beta", DAY_KEY])]: 1,
    [JSON.stringify(["fresh-gamma", DAY_KEY])]: 1,
    [JSON.stringify(["fresh-delta", DAY_KEY])]: 1,
    [JSON.stringify(["backoff-epsilon", DAY_KEY])]: 1,
  });
  assert.deepEqual(retryReopened.finalState.blocks, {
    "backoff-epsilon": RETRY_AT,
  });
});
