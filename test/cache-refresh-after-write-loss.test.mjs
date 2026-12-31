import test from "node:test";
import assert from "node:assert/strict";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const DAY = "2026-12-30";
const BASE = Date.UTC(2026, 11, 30, 12, 0, 0);
const UTC_RESET = Date.UTC(2026, 11, 31, 0, 0, 0);
const LONG_KEEP_MS = 60_000;
const SHORT_KEEP_MS = 10_000;

function controlledClock(start) {
  let current = start;
  return {
    now: () => current,
    set(next) {
      assert.ok(next >= current, "clock must not move backward");
      current = next;
    },
  };
}

function sharedFakeFile() {
  let contents;
  let chain = Promise.resolve();
  let failNextReplace = false;
  let failReplacePredicate;
  let replaceCalls = 0;

  const file = {
    withLock(operation) {
      const next = chain.then(operation);
      chain = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    },
    async read() {
      return contents;
    },
    async replace(text) {
      replaceCalls++;
      if (failNextReplace) {
        failNextReplace = false;
        throw new Error("targeted replace failure");
      }
      if (failReplacePredicate && failReplacePredicate(text)) {
        failReplacePredicate = undefined;
        throw new Error("targeted replace failure");
      }
      contents = text;
    },
  };

  return {
    file,
    failNextReplace() {
      failNextReplace = true;
    },
    failWhen(predicate) {
      failReplacePredicate = predicate;
    },
    replaceCalls: () => replaceCalls,
    snapshot() {
      assert.equal(typeof contents, "string", "store should be initialized");
      return JSON.parse(contents);
    },
    raw: () => contents,
  };
}

function countKey(source, day = DAY) {
  return JSON.stringify([source, day]);
}

function answer(label) {
  return { ok: true, results: [label] };
}

test("reconciles stale memory entry with fresher shorter-retention stored entry", async () => {
  const store = sharedFakeFile();
  const clock = controlledClock(BASE);
  const source = "refresh-source";
  const query = { text: "shared query", owner: "alice", limit: 5, page: 1 };
  const unrelated = {
    text: "unrelated query",
    owner: "bob",
    limit: 5,
    page: 1,
  };
  const requests = [];

  const handle1 = createSearchCache({ file: store.file, now: clock.now });
  const handle2 = createSearchCache({ file: store.file, now: clock.now });

  // Cache an unrelated query first to verify it stays isolated.
  const unrelatedFirst = await handle2.search(
    source,
    unrelated,
    { saveToDisk: true, keepMs: LONG_KEEP_MS, dailyLimit: 3 },
    async () => {
      requests.push({ label: "unrelated", at: clock.now() });
      return answer("unrelated-v1");
    },
  );
  assert.deepEqual(unrelatedFirst, {
    ok: true,
    results: ["unrelated-v1"],
    fetchedAt: BASE,
  });

  // Handle 1 fetches older answer with longer retention; reservation write
  // succeeds, result write fails so only handle 1 memory keeps it.
  const oldAt = BASE + 1_000;
  clock.set(oldAt);
  store.failWhen((text) => text.includes("old-answer"));
  const firstOld = await handle1.search(
    source,
    query,
    { saveToDisk: true, keepMs: LONG_KEEP_MS, dailyLimit: 3 },
    async () => {
      requests.push({ label: "old", at: clock.now() });
      return answer("old-answer");
    },
  );
  assert.deepEqual(firstOld, {
    ok: true,
    results: ["old-answer"],
    fetchedAt: oldAt,
  });
  assert.equal(store.raw().includes("old-answer"), false);
  assert.deepEqual(store.snapshot().counts, { [countKey(source)]: 2 });

  // Handle 2 fetches a fresher answer with a shorter retention and saves it.
  const freshAt = BASE + 2_000;
  clock.set(freshAt);
  const savedFresh = await handle2.search(
    source,
    query,
    { saveToDisk: true, keepMs: SHORT_KEEP_MS, dailyLimit: 3 },
    async () => {
      requests.push({ label: "fresh", at: clock.now() });
      return answer("fresh-answer");
    },
  );
  assert.deepEqual(savedFresh, {
    ok: true,
    results: ["fresh-answer"],
    fetchedAt: freshAt,
  });
  assert.equal(store.raw().includes("fresh-answer"), true);
  assert.deepEqual(store.snapshot().counts, { [countKey(source)]: 3 });

  // Next hit on handle 1 (within both retention periods) must return the
  // fresher stored entry with its original fetchedAt and spend no request.
  clock.set(BASE + 5_000);
  const hitOnHandle1 = await handle1.search(
    source,
    query,
    { saveToDisk: true, keepMs: LONG_KEEP_MS, dailyLimit: 3 },
    async () => {
      requests.push({ label: "unexpected-handle1", at: clock.now() });
      return answer("unexpected");
    },
  );
  assert.deepEqual(hitOnHandle1, {
    ok: true,
    results: ["fresh-answer"],
    fetchedAt: freshAt,
    fromCache: true,
  });

  // Unrelated query still hits its own cached entry with its own timestamp.
  const unrelatedHit = await handle1.search(
    source,
    unrelated,
    { saveToDisk: true, keepMs: LONG_KEEP_MS, dailyLimit: 3 },
    async () => {
      requests.push({ label: "unexpected-unrelated", at: clock.now() });
      return answer("unexpected");
    },
  );
  assert.deepEqual(unrelatedHit, {
    ok: true,
    results: ["unrelated-v1"],
    fetchedAt: BASE,
    fromCache: true,
  });

  // Reopening a new handle returns the fresher answer with original timestamp.
  const reopened = createSearchCache({ file: store.file, now: clock.now });
  const reopenedHit = await reopened.search(
    source,
    query,
    { saveToDisk: true, keepMs: LONG_KEEP_MS, dailyLimit: 3 },
    async () => {
      requests.push({ label: "unexpected-reopen", at: clock.now() });
      return answer("unexpected");
    },
  );
  assert.deepEqual(reopenedHit, {
    ok: true,
    results: ["fresh-answer"],
    fetchedAt: freshAt,
    fromCache: true,
  });

  // One millisecond before the shorter retention expires, it is still a hit.
  clock.set(freshAt + SHORT_KEEP_MS - 1);
  const lastEligible = await handle1.search(
    source,
    query,
    { saveToDisk: true, keepMs: LONG_KEEP_MS, dailyLimit: 3 },
    async () => {
      requests.push({ label: "unexpected-last", at: clock.now() });
      return answer("unexpected");
    },
  );
  assert.deepEqual(lastEligible, {
    ok: true,
    results: ["fresh-answer"],
    fetchedAt: freshAt,
    fromCache: true,
  });

  // Once the shorter retention expires, handle 1 must NOT resurrect old-answer
  // even though oldAt + LONG_KEEP_MS is still in the future.
  clock.set(freshAt + SHORT_KEEP_MS);
  const afterExpiry = await handle1.search(
    source,
    query,
    { saveToDisk: true, keepMs: LONG_KEEP_MS, dailyLimit: 3 },
    async () => {
      requests.push({ label: "unexpected-after-expiry", at: clock.now() });
      return answer("unexpected");
    },
  );
  assert.deepEqual(afterExpiry, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${source}`,
    retryAt: UTC_RESET,
  });

  // Daily count and request list remain exact.
  assert.deepEqual(store.snapshot().counts, { [countKey(source)]: 3 });
  assert.deepEqual(requests, [
    { label: "unrelated", at: BASE },
    { label: "old", at: oldAt },
    { label: "fresh", at: freshAt },
  ]);
});

test("memory-only request replaces stale memory with fresher stored entry and removes it from disk", async () => {
  const store = sharedFakeFile();
  const clock = controlledClock(BASE);
  const source = "memory-only-source";
  const query = { text: "private query" };
  let asks = 0;

  const handle1 = createSearchCache({ file: store.file, now: clock.now });
  const handle2 = createSearchCache({ file: store.file, now: clock.now });

  // Handle 1 keeps older answer in memory after targeted result write failure.
  const oldAt = BASE + 1_000;
  clock.set(oldAt);
  store.failWhen((text) => text.includes("old-mem"));
  await handle1.search(
    source,
    query,
    { saveToDisk: true, keepMs: LONG_KEEP_MS, dailyLimit: 2 },
    async () => {
      asks++;
      return answer("old-mem");
    },
  );
  assert.equal(asks, 1);

  // Handle 2 saves fresher answer with shorter retention.
  const freshAt = BASE + 2_000;
  clock.set(freshAt);
  await handle2.search(
    source,
    query,
    { saveToDisk: true, keepMs: SHORT_KEEP_MS, dailyLimit: 2 },
    async () => {
      asks++;
      return answer("fresh-disk");
    },
  );
  assert.equal(asks, 2);
  assert.equal(store.raw().includes("fresh-disk"), true);

  // Handle 1 requests the same query as memory-only: it must return fresh-disk,
  // remove it from disk, and spend no extra request.
  clock.set(BASE + 5_000);
  const memoryHit = await handle1.search(
    source,
    query,
    { saveToDisk: false, keepMs: LONG_KEEP_MS, dailyLimit: 2 },
    async () => {
      asks++;
      return answer("unexpected");
    },
  );
  assert.deepEqual(memoryHit, {
    ok: true,
    results: ["fresh-disk"],
    fetchedAt: freshAt,
    fromCache: true,
  });
  assert.equal(store.raw().includes("fresh-disk"), false);
  assert.deepEqual(store.snapshot().results, {});
  assert.equal(asks, 2);

  // Reopening sees no stored entry and respects the exhausted daily budget.
  const reopened = createSearchCache({ file: store.file, now: clock.now });
  const afterReopen = await reopened.search(
    source,
    query,
    { saveToDisk: true, keepMs: LONG_KEEP_MS, dailyLimit: 2 },
    async () => {
      asks++;
      return answer("unexpected");
    },
  );
  assert.deepEqual(afterReopen, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${source}`,
    retryAt: UTC_RESET,
  });
  assert.equal(asks, 2);

  // Handle 1 still has fresh-disk in memory before its shorter expiry, then
  // expires cleanly without resurrecting old-mem.
  clock.set(freshAt + SHORT_KEEP_MS - 1);
  const stillFresh = await handle1.search(
    source,
    query,
    { saveToDisk: false, keepMs: LONG_KEEP_MS, dailyLimit: 2 },
    async () => {
      asks++;
      return answer("unexpected");
    },
  );
  assert.deepEqual(stillFresh, {
    ok: true,
    results: ["fresh-disk"],
    fetchedAt: freshAt,
    fromCache: true,
  });

  clock.set(freshAt + SHORT_KEEP_MS);
  const expired = await handle1.search(
    source,
    query,
    { saveToDisk: false, keepMs: LONG_KEEP_MS, dailyLimit: 2 },
    async () => {
      asks++;
      return answer("unexpected");
    },
  );
  assert.deepEqual(expired, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${source}`,
    retryAt: UTC_RESET,
  });
  assert.equal(asks, 2);
});

test("opposite ordering keeps fresher failed-write memory entry over older stored entry", async () => {
  const store = sharedFakeFile();
  const clock = controlledClock(BASE);
  const source = "opposite-order-source";
  const query = { text: "ordered query" };
  let asks = 0;

  const handle1 = createSearchCache({ file: store.file, now: clock.now });
  const handle2 = createSearchCache({ file: store.file, now: clock.now });

  // Handle 2 saves the older answer to disk with longer retention.
  const oldAt = BASE + 1_000;
  clock.set(oldAt);
  await handle2.search(
    source,
    query,
    { saveToDisk: true, keepMs: LONG_KEEP_MS, dailyLimit: 2 },
    async () => {
      asks++;
      return answer("older-disk");
    },
  );
  assert.equal(asks, 1);

  // Handle 1 misses with a shorter caller keepMs after clock advances, gets a
  // fresher answer, and its result write fails.
  const freshAt = BASE + 15_000;
  clock.set(freshAt);
  store.failWhen((text) => text.includes("fresher-mem"));
  const fresh = await handle1.search(
    source,
    query,
    { saveToDisk: true, keepMs: SHORT_KEEP_MS, dailyLimit: 2 },
    async () => {
      asks++;
      return answer("fresher-mem");
    },
  );
  assert.deepEqual(fresh, {
    ok: true,
    results: ["fresher-mem"],
    fetchedAt: freshAt,
  });
  assert.equal(asks, 2);
  assert.equal(store.raw().includes("older-disk"), true);
  assert.equal(store.raw().includes("fresher-mem"), false);

  // Handle 1 prefers its fresher memory entry with its original fetchedAt.
  clock.set(freshAt + 3_000);
  const hit = await handle1.search(
    source,
    query,
    { saveToDisk: true, keepMs: LONG_KEEP_MS, dailyLimit: 2 },
    async () => {
      asks++;
      return answer("unexpected");
    },
  );
  assert.deepEqual(hit, {
    ok: true,
    results: ["fresher-mem"],
    fetchedAt: freshAt,
    fromCache: true,
  });
  assert.equal(asks, 2);
  assert.deepEqual(store.snapshot().counts, { [countKey(source)]: 2 });
});

test("generation change clears stale memory and preserves daily limits and retry deadlines", async () => {
  const store = sharedFakeFile();
  const clock = controlledClock(BASE);
  const source = "generation-source";
  const query = { text: "cleared query" };
  let asks = 0;

  const handle1 = createSearchCache({ file: store.file, now: clock.now });
  const handle2 = createSearchCache({ file: store.file, now: clock.now });

  // Handle 1 keeps older answer in memory after targeted result write failure.
  const oldAt = BASE + 1_000;
  clock.set(oldAt);
  store.failWhen((text) => text.includes("stale-before-clear"));
  await handle1.search(
    source,
    query,
    { saveToDisk: true, keepMs: LONG_KEEP_MS, dailyLimit: 3 },
    async () => {
      asks++;
      return answer("stale-before-clear");
    },
  );

  // Handle 2 saves a fresher answer, then clears the cache (new generation).
  const freshAt = BASE + 2_000;
  clock.set(freshAt);
  await handle2.search(
    source,
    query,
    { saveToDisk: true, keepMs: SHORT_KEEP_MS, dailyLimit: 3 },
    async () => {
      asks++;
      return answer("fresh-before-clear");
    },
  );
  await handle2.clear();
  const firstGeneration = store.snapshot().generation;
  assert.equal(typeof firstGeneration, "string");
  assert.deepEqual(store.snapshot().results, {});

  // Handle 1 observes the generation change, drops its stale memory, and
  // fetches anew within remaining daily budget; this request returns retryAt.
  const retryAt = BASE + 30_000;
  clock.set(BASE + 3_000);
  const blockedResponse = await handle1.search(
    source,
    query,
    { saveToDisk: true, keepMs: LONG_KEEP_MS, dailyLimit: 3 },
    async () => {
      asks++;
      return {
        ok: false,
        kind: "slow-down",
        message: "wait",
        retryAt,
      };
    },
  );
  assert.deepEqual(blockedResponse, {
    ok: false,
    kind: "slow-down",
    message: "wait",
    retryAt,
  });
  assert.equal(asks, 3);
  assert.deepEqual(store.snapshot().counts, { [countKey(source)]: 3 });

  // Both handles respect the retry deadline even before the daily limit message.
  for (const handle of [handle1, handle2]) {
    const waiting = await handle.search(
      source,
      query,
      { saveToDisk: true, keepMs: LONG_KEEP_MS, dailyLimit: 5 },
      async () => {
        asks++;
        return answer("must-not-run");
      },
    );
    assert.deepEqual(waiting, {
      ok: false,
      kind: "limit-reached",
      message: `Search source ${source} asked to wait`,
      retryAt,
    });
  }
  assert.equal(asks, 3);

  // After the retry deadline, daily limit (3) is still enforced.
  clock.set(retryAt);
  const limited = await handle1.search(
    source,
    query,
    { saveToDisk: true, keepMs: LONG_KEEP_MS, dailyLimit: 3 },
    async () => {
      asks++;
      return answer("must-not-run");
    },
  );
  assert.deepEqual(limited, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${source}`,
    retryAt: UTC_RESET,
  });
  assert.equal(asks, 3);
});
