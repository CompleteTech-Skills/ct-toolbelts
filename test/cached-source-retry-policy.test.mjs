import test from "node:test";
import assert from "node:assert/strict";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

function memoryFile() {
  let text;
  return {
    getText: () => text,
    read: async () => text,
    replace: async (next) => {
      text = next;
    },
  };
}

function listing(source, name) {
  return {
    source,
    name,
    listingUrl: `https://example.test/${name}`,
    scores: [],
  };
}

function createRecordingCache(file, now) {
  const inner = createSearchCache({ file, now });
  const reservations = [];
  return {
    reservations,
    async search(source, input, policy, ask) {
      reservations.push({
        source,
        input: { ...input },
        policy: {
          saveToDisk: policy.saveToDisk,
          keepMs: policy.keepMs,
          ...(policy.dailyLimit === undefined
            ? {}
            : { dailyLimit: policy.dailyLimit }),
        },
      });
      return inner.search(source, input, policy, ask);
    },
    clear() {
      return inner.clear();
    },
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

test("retry callers keep their policy snapshots on new-request and join paths after equivalent defaults", async () => {
  const file = memoryFile();
  const cache = createRecordingCache(file, () => 1000);
  const calls = [];
  const firstRelease = deferred();
  const secondRelease = deferred();

  const connector = {
    source: "retry-policy",
    search(input, signal) {
      const index = calls.length;
      calls.push({ input: { ...input }, signal });
      if (index === 0) return firstRelease.promise;
      return secondRelease.promise;
    },
  };

  const initialPolicy = { saveToDisk: false, keepMs: 10, dailyLimit: 5 };
  const starterPolicy = { saveToDisk: true, keepMs: 500, dailyLimit: 5 };
  const joinerPolicy = { saveToDisk: false, keepMs: 100, dailyLimit: 3 };

  const initialSource = createCachedSourceSearch(
    connector,
    cache,
    initialPolicy,
  );
  const starterSource = createCachedSourceSearch(
    connector,
    cache,
    starterPolicy,
  );
  const joinerSource = createCachedSourceSearch(connector, cache, joinerPolicy);

  const firstController = new AbortController();
  const first = initialSource.search(
    { text: "retry query", owner: "alice" },
    firstController.signal,
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 1);
  assert.equal(cache.reservations.length, 1);

  firstController.abort(new Error("abandoned"));
  await assert.rejects(first, /abandoned/);
  assert.equal(calls[0].signal.aborted, true);

  // Start retries using equivalent page defaults (explicit 10/1 vs omitted).
  const starterRetry = starterSource.search({
    text: "retry query",
    owner: "alice",
    limit: 10,
    page: 1,
  });
  const joinerRetry = joinerSource.search({
    text: "retry query",
    owner: "alice",
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 1);
  assert.equal(cache.reservations.length, 1);

  // Mutate both original policies before the held abandoned response settles.
  starterPolicy.saveToDisk = false;
  starterPolicy.keepMs = 1;
  starterPolicy.dailyLimit = 0;

  joinerPolicy.saveToDisk = true;
  joinerPolicy.keepMs = 9999;
  joinerPolicy.dailyLimit = 0;

  // Release the old aborted response so both waiters proceed to cache.search.
  firstRelease.resolve({
    ok: false,
    kind: "offline",
    message: "abandoned failure",
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 2);
  assert.equal(cache.reservations.length, 3);

  secondRelease.resolve({
    ok: true,
    results: [listing("retry-policy", "fresh")],
    more: true,
    dropped: 0,
  });
  const [starterAnswer, joinerAnswer] = await Promise.all([
    starterRetry,
    joinerRetry,
  ]);

  assert.equal(starterAnswer.ok, true);
  assert.equal(joinerAnswer.ok, true);
  assert.equal(calls.length, 2);

  // Both new-request and join paths passed the pre-wait policy snapshots.
  assert.deepEqual(
    cache.reservations.map((entry) => entry.policy),
    [
      { saveToDisk: false, keepMs: 10, dailyLimit: 5 },
      { saveToDisk: true, keepMs: 500, dailyLimit: 5 },
      { saveToDisk: false, keepMs: 100, dailyLimit: 3 },
    ],
  );

  // Storage eligibility reflects the joiner's pre-wait saveToDisk: false.
  assert.deepEqual(JSON.parse(file.getText()).results, {});

  // A later invocation observes the updated policy (dailyLimit: 0).
  const later = await starterSource.search({
    text: "later query",
    owner: "alice",
  });
  assert.equal(later.ok, false);
  assert.equal(later.kind, "limit-reached");
  assert.equal(calls.length, 2);
});

test("a waiter that saves to disk keeps eligibility even when its policy is edited while waiting", async () => {
  const file = memoryFile();
  let now = 2000;
  const cache = createRecordingCache(file, () => now);
  const calls = [];
  const firstRelease = deferred();

  const connector = {
    source: "save-retry-policy",
    search(input, signal) {
      calls.push({ input: { ...input }, signal });
      if (calls.length === 1) return firstRelease.promise;
      return Promise.resolve({
        ok: true,
        results: [listing("save-retry-policy", "saved")],
        more: false,
        dropped: 0,
      });
    },
  };

  const retryPolicy = { saveToDisk: true, keepMs: 500, dailyLimit: 5 };
  const initialSource = createCachedSourceSearch(connector, cache, {
    saveToDisk: false,
    keepMs: 10,
  });
  const retrySource = createCachedSourceSearch(connector, cache, retryPolicy);

  const firstController = new AbortController();
  const first = initialSource.search(
    { text: "save query" },
    firstController.signal,
  );
  await new Promise((resolve) => setImmediate(resolve));
  firstController.abort(new Error("abandoned"));
  await assert.rejects(first, /abandoned/);

  const retry = retrySource.search({
    text: "save query",
    limit: 10,
    page: 1,
  });
  await new Promise((resolve) => setImmediate(resolve));

  retryPolicy.saveToDisk = false;
  retryPolicy.keepMs = 1;
  retryPolicy.dailyLimit = 0;

  firstRelease.resolve({
    ok: false,
    kind: "offline",
    message: "abandoned failure",
  });
  const answer = await retry;

  assert.equal(answer.ok, true);
  assert.equal(calls.length, 2);
  assert.deepEqual(cache.reservations[1].policy, {
    saveToDisk: true,
    keepMs: 500,
    dailyLimit: 5,
  });

  const savedEntries = Object.values(JSON.parse(file.getText()).results);
  assert.equal(savedEntries.length, 1);
  assert.equal(savedEntries[0].keepMs, 500);

  // A fresh adapter with matching policy serves from cache within keepMs.
  const reader = createCachedSourceSearch(connector, cache, {
    saveToDisk: true,
    keepMs: 500,
  });
  now = 2400;
  const cached = await reader.search({ text: "save query" });
  assert.equal(cached.ok, true);
  assert.equal(calls.length, 2);

  // The edited adapter sees its new dailyLimit: 0 on a later call.
  const later = await retrySource.search({ text: "another query" });
  assert.equal(later.ok, false);
  assert.equal(later.kind, "limit-reached");
  assert.equal(calls.length, 2);
});

test("cancelling one waiter leaves another waiter and distinct queries isolated", async () => {
  const file = memoryFile();
  const cache = createRecordingCache(file, () => 3000);
  const calls = [];
  const firstRelease = deferred();
  const retryRelease = deferred();

  const connector = {
    source: "isolated-waiters",
    search(input, signal) {
      calls.push({ input: { ...input }, signal });
      if (input.text === "same" && calls.length === 1) {
        return firstRelease.promise;
      }
      if (input.text === "same" && input.page === 1) {
        return retryRelease.promise;
      }
      return Promise.resolve({
        ok: true,
        results: [listing("isolated-waiters", `${input.text}-${input.page}`)],
        more: false,
        dropped: 0,
      });
    },
  };

  const initialSource = createCachedSourceSearch(connector, cache, {
    saveToDisk: false,
    keepMs: 10,
  });
  const cancellingPolicy = { saveToDisk: false, keepMs: 50, dailyLimit: 2 };
  const continuingPolicy = { saveToDisk: true, keepMs: 500, dailyLimit: 5 };
  const cancellingSource = createCachedSourceSearch(
    connector,
    cache,
    cancellingPolicy,
  );
  const continuingSource = createCachedSourceSearch(
    connector,
    cache,
    continuingPolicy,
  );

  const firstController = new AbortController();
  const first = initialSource.search({ text: "same" }, firstController.signal);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 1);

  firstController.abort(new Error("abandoned"));
  await assert.rejects(first, /abandoned/);

  const cancellingController = new AbortController();
  const continuingController = new AbortController();
  const cancellingWaiter = cancellingSource.search(
    { text: "same", limit: 10, page: 1 },
    cancellingController.signal,
  );
  const continuingWaiter = continuingSource.search(
    { text: "same" },
    continuingController.signal,
  );
  // A distinct page must not wait on the abandoned request.
  const distinctPage = await continuingSource.search({
    text: "same",
    page: 2,
  });
  assert.equal(distinctPage.ok, true);
  assert.equal(distinctPage.results[0].name, "same-2");
  assert.equal(calls.length, 2);

  cancellingPolicy.saveToDisk = true;
  cancellingPolicy.dailyLimit = 0;
  continuingPolicy.saveToDisk = false;
  continuingPolicy.keepMs = 1;
  continuingPolicy.dailyLimit = 0;

  cancellingController.abort(new Error("waiter cancelled"));
  await assert.rejects(cancellingWaiter, /waiter cancelled/);
  assert.equal(calls.length, 2);

  firstRelease.resolve({
    ok: false,
    kind: "offline",
    message: "abandoned failure",
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 3);
  assert.equal(continuingController.signal.aborted, false);
  assert.equal(calls[2].signal.aborted, false);

  retryRelease.resolve({
    ok: true,
    results: [listing("isolated-waiters", "same-1")],
    more: false,
    dropped: 0,
  });
  const continued = await continuingWaiter;

  assert.equal(continued.ok, true);
  assert.equal(continued.results[0].name, "same-1");
  assert.equal(calls.length, 3);

  // Only initial, distinct page, and continuing waiter recorded reservations.
  assert.deepEqual(
    cache.reservations.map((entry) => [entry.input.page, entry.policy]),
    [
      [1, { saveToDisk: false, keepMs: 10 }],
      [2, { saveToDisk: true, keepMs: 500, dailyLimit: 5 }],
      [1, { saveToDisk: true, keepMs: 500, dailyLimit: 5 }],
    ],
  );

  // The cancelled waiter never reached the cache, so the continuing waiter's
  // result stays eligible for disk storage.
  assert.equal(Object.keys(JSON.parse(file.getText()).results).length, 2);
});
