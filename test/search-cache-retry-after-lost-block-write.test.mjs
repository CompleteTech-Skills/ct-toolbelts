import test from "node:test";
import assert from "node:assert/strict";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const START = Date.UTC(2026, 0, 1, 12, 0, 0);
const SHORT_WAIT_MS = 10_000;
const LONG_WAIT_MS = 60_000;
const SOURCE = "skills.sh";
const OTHER_SOURCE = "unrelated-source";

function nextUtcMidnight(now) {
  const date = new Date(now);
  return Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate() + 1,
  );
}

function deferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function createMemoryFile(options = {}) {
  let text;
  let failed = false;
  const file = {
    readCount: 0,
    replaceCount: 0,
    failedReplaceCount: 0,
    snapshot() {
      return text === undefined ? undefined : JSON.parse(text);
    },
    async read() {
      file.readCount++;
      return text;
    },
    async replace(nextText) {
      file.replaceCount++;
      const parsed = JSON.parse(nextText);
      if (!failed && options.failWhen && options.failWhen(parsed)) {
        failed = true;
        file.failedReplaceCount++;
        throw new Error("simulated block replace failure");
      }
      text = nextText;
    },
  };
  return file;
}

test("recovers a lost longer cooldown across a peer shorter write without dropping allowance", async () => {
  let now = START;
  const shortRetryAt = START + SHORT_WAIT_MS;
  const longRetryAt = START + LONG_WAIT_MS;
  const policy = { saveToDisk: true, keepMs: 30_000, dailyLimit: 4 };
  const file = createMemoryFile({
    failWhen: (state) => state.blocks[SOURCE] === longRetryAt,
  });

  const handleA = createSearchCache({ file, now: () => now });
  const handleB = createSearchCache({ file, now: () => now });

  const callbacks = {
    warm: 0,
    first: 0,
    second: 0,
    cachedMiss: 0,
    blockedMiss: 0,
    other: 0,
    afterExpiry: 0,
    overLimit: 0,
  };

  // Warm a cached page on handleA (uses 1 of 4 daily requests).
  const cachedInput = { text: "cached page", page: 1 };
  const warmed = await handleA.search(SOURCE, cachedInput, policy, async () => {
    callbacks.warm++;
    return { ok: true, results: ["cached-entry"] };
  });
  assert.equal(warmed.ok, true);
  assert.deepEqual(warmed.results, ["cached-entry"]);
  assert.equal(callbacks.warm, 1);

  // Reserve two different searches before either retry deadline arrives
  // (uses 2 more requests: 3 of 4 total).
  const firstDeferred = deferred();
  const secondDeferred = deferred();
  const firstStarted = deferred();
  const secondStarted = deferred();

  const firstPromise = handleA.search(
    SOURCE,
    { text: "query one" },
    policy,
    async () => {
      callbacks.first++;
      firstStarted.resolve();
      return firstDeferred.promise;
    },
  );
  await firstStarted.promise;

  const secondPromise = handleB.search(
    SOURCE,
    { text: "query two" },
    policy,
    async () => {
      callbacks.second++;
      secondStarted.resolve();
      return secondDeferred.promise;
    },
  );
  await secondStarted.promise;

  // Return the longer retry deadline first; only its file replace fails.
  firstDeferred.resolve({
    ok: false,
    kind: "rate-limited",
    message: "longer cooldown",
    retryAt: longRetryAt,
  });
  const firstResult = await firstPromise;
  assert.equal(firstResult.ok, false);
  assert.equal(firstResult.retryAt, longRetryAt);
  assert.equal(file.failedReplaceCount, 1);
  assert.equal(file.snapshot().blocks[SOURCE], undefined);

  // Let the peer handle persist a shorter retry deadline.
  secondDeferred.resolve({
    ok: false,
    kind: "rate-limited",
    message: "shorter cooldown",
    retryAt: shortRetryAt,
  });
  const secondResult = await secondPromise;
  assert.equal(secondResult.ok, false);
  assert.equal(secondResult.retryAt, shortRetryAt);
  assert.equal(file.snapshot().blocks[SOURCE], shortRetryAt);

  // Move to exact expiry of the shorter wait (still inside cached page keepMs).
  now = shortRetryAt;

  const cacheHit = await handleA.search(
    SOURCE,
    cachedInput,
    policy,
    async () => {
      callbacks.cachedMiss++;
      return { ok: true, results: ["should-not-run"] };
    },
  );
  assert.equal(cacheHit.ok, true);
  assert.equal(cacheHit.fromCache, true);
  assert.equal(cacheHit.fetchedAt, START);
  assert.deepEqual(cacheHit.results, ["cached-entry"]);
  assert.equal(callbacks.cachedMiss, 0);

  // handleA still blocks a miss after the shorter wait with its pending longer deadline.
  const blocked = await handleA.search(
    SOURCE,
    { text: "miss after short wait" },
    policy,
    async () => {
      callbacks.blockedMiss++;
      return { ok: true, results: ["should-not-run"] };
    },
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.kind, "limit-reached");
  assert.equal(blocked.retryAt, longRetryAt);
  assert.equal(callbacks.blockedMiss, 0);

  // An unrelated source reservation on handleA persists the pending longer deadline.
  const otherResult = await handleA.search(
    OTHER_SOURCE,
    { text: "unrelated" },
    policy,
    async () => {
      callbacks.other++;
      return { ok: true, results: ["other-entry"] };
    },
  );
  assert.equal(otherResult.ok, true);
  assert.equal(callbacks.other, 1);
  assert.equal(file.snapshot().blocks[SOURCE], longRetryAt);

  // Reopen the cache; the longer cooldown now applies there as well.
  const reopened = createSearchCache({ file, now: () => now });
  now = longRetryAt - 1;
  const stillBlocked = await reopened.search(
    SOURCE,
    { text: "before long expiry" },
    policy,
    async () => {
      callbacks.blockedMiss++;
      return { ok: true, results: ["should-not-run"] };
    },
  );
  assert.equal(stillBlocked.ok, false);
  assert.equal(stillBlocked.kind, "limit-reached");
  assert.equal(stillBlocked.retryAt, longRetryAt);
  assert.equal(callbacks.blockedMiss, 0);

  // At exact expiry of the longer wait, the remaining 1 daily request is allowed.
  now = longRetryAt;
  const afterExpiry = await reopened.search(
    SOURCE,
    { text: "at long expiry" },
    policy,
    async () => {
      callbacks.afterExpiry++;
      return { ok: true, results: ["fresh-entry"] };
    },
  );
  assert.equal(afterExpiry.ok, true);
  assert.deepEqual(afterExpiry.results, ["fresh-entry"]);
  assert.equal(callbacks.afterExpiry, 1);

  // The daily allowance of 4 is now exhausted.
  const overLimit = await reopened.search(
    SOURCE,
    { text: "over daily limit" },
    policy,
    async () => {
      callbacks.overLimit++;
      return { ok: true, results: ["should-not-run"] };
    },
  );
  assert.equal(overLimit.ok, false);
  assert.equal(overLimit.kind, "limit-reached");
  assert.equal(overLimit.retryAt, nextUtcMidnight(now));
  assert.equal(callbacks.overLimit, 0);

  const sourceRequests =
    callbacks.warm +
    callbacks.first +
    callbacks.second +
    callbacks.cachedMiss +
    callbacks.blockedMiss +
    callbacks.afterExpiry +
    callbacks.overLimit;
  assert.equal(sourceRequests, policy.dailyLimit);
});

test("recovering a lost shorter cooldown does not shorten a durable longer wait", async () => {
  let now = START;
  const shortRetryAt = START + SHORT_WAIT_MS;
  const longRetryAt = START + LONG_WAIT_MS;
  const policy = { saveToDisk: true, keepMs: 30_000, dailyLimit: 3 };
  const file = createMemoryFile({
    failWhen: (state) => state.blocks[SOURCE] === shortRetryAt,
  });

  const handleA = createSearchCache({ file, now: () => now });
  const handleB = createSearchCache({ file, now: () => now });

  const callbacks = {
    first: 0,
    second: 0,
    blockedMiss: 0,
    other: 0,
    afterExpiry: 0,
    overLimit: 0,
  };

  // Reserve two different searches (uses 2 of 3 daily requests).
  const firstDeferred = deferred();
  const secondDeferred = deferred();
  const firstStarted = deferred();
  const secondStarted = deferred();

  const firstPromise = handleA.search(
    SOURCE,
    { text: "short query" },
    policy,
    async () => {
      callbacks.first++;
      firstStarted.resolve();
      return firstDeferred.promise;
    },
  );
  await firstStarted.promise;

  const secondPromise = handleB.search(
    SOURCE,
    { text: "long query" },
    policy,
    async () => {
      callbacks.second++;
      secondStarted.resolve();
      return secondDeferred.promise;
    },
  );
  await secondStarted.promise;

  // Return the shorter retry deadline first; only its file replace fails.
  firstDeferred.resolve({
    ok: false,
    kind: "rate-limited",
    message: "shorter cooldown",
    retryAt: shortRetryAt,
  });
  const firstResult = await firstPromise;
  assert.equal(firstResult.ok, false);
  assert.equal(firstResult.retryAt, shortRetryAt);
  assert.equal(file.failedReplaceCount, 1);
  assert.equal(file.snapshot().blocks[SOURCE], undefined);

  // Let the peer handle persist the longer retry deadline.
  secondDeferred.resolve({
    ok: false,
    kind: "rate-limited",
    message: "longer cooldown",
    retryAt: longRetryAt,
  });
  const secondResult = await secondPromise;
  assert.equal(secondResult.ok, false);
  assert.equal(secondResult.retryAt, longRetryAt);
  assert.equal(file.snapshot().blocks[SOURCE], longRetryAt);

  // At exact expiry of the shorter wait, handleA must still honor the durable longer wait.
  now = shortRetryAt;
  const blocked = await handleA.search(
    SOURCE,
    { text: "miss after short wait" },
    policy,
    async () => {
      callbacks.blockedMiss++;
      return { ok: true, results: ["should-not-run"] };
    },
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.kind, "limit-reached");
  assert.equal(blocked.retryAt, longRetryAt);
  assert.equal(callbacks.blockedMiss, 0);

  // Persisting pending state via an unrelated source must keep the longer deadline.
  const otherResult = await handleA.search(
    OTHER_SOURCE,
    { text: "unrelated" },
    policy,
    async () => {
      callbacks.other++;
      return { ok: true, results: ["other-entry"] };
    },
  );
  assert.equal(otherResult.ok, true);
  assert.equal(callbacks.other, 1);
  assert.equal(file.snapshot().blocks[SOURCE], longRetryAt);

  // Reopen the cache and verify exact expiry and remaining daily allowance.
  const reopened = createSearchCache({ file, now: () => now });
  now = longRetryAt - 1;
  const stillBlocked = await reopened.search(
    SOURCE,
    { text: "before long expiry" },
    policy,
    async () => {
      callbacks.blockedMiss++;
      return { ok: true, results: ["should-not-run"] };
    },
  );
  assert.equal(stillBlocked.ok, false);
  assert.equal(stillBlocked.kind, "limit-reached");
  assert.equal(stillBlocked.retryAt, longRetryAt);
  assert.equal(callbacks.blockedMiss, 0);

  now = longRetryAt;
  const afterExpiry = await reopened.search(
    SOURCE,
    { text: "at long expiry" },
    policy,
    async () => {
      callbacks.afterExpiry++;
      return { ok: true, results: ["fresh-entry"] };
    },
  );
  assert.equal(afterExpiry.ok, true);
  assert.deepEqual(afterExpiry.results, ["fresh-entry"]);
  assert.equal(callbacks.afterExpiry, 1);

  const overLimit = await reopened.search(
    SOURCE,
    { text: "over daily limit" },
    policy,
    async () => {
      callbacks.overLimit++;
      return { ok: true, results: ["should-not-run"] };
    },
  );
  assert.equal(overLimit.ok, false);
  assert.equal(overLimit.kind, "limit-reached");
  assert.equal(overLimit.retryAt, nextUtcMidnight(now));
  assert.equal(callbacks.overLimit, 0);

  const sourceRequests =
    callbacks.first +
    callbacks.second +
    callbacks.blockedMiss +
    callbacks.afterExpiry +
    callbacks.overLimit;
  assert.equal(sourceRequests, policy.dailyLimit);
});
