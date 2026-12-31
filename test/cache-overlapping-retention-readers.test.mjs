import test from "node:test";
import assert from "node:assert/strict";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const DAY = "2026-12-30";
const BASE = Date.UTC(2026, 11, 30, 12, 0, 0);
const UTC_RESET = Date.UTC(2026, 11, 31, 0, 0, 0);
const SOURCE = "retention-overlap";
const STORED_KEEP_MS = 60_000;
const SHORT_KEEP_MS = 20_000;
const LONG_KEEP_MS = 60_000;
const DAILY_LIMIT = 3;

const SHARED_QUERY = { text: "shared retention query", owner: "org", page: 1 };
const DISTINCT_QUERY = {
  text: "distinct allowance query",
  owner: "org",
  page: 1,
};

function countKey(source = SOURCE, day = DAY) {
  return JSON.stringify([source, day]);
}

function controlledClock(start) {
  let current = start;
  return {
    now: () => current,
    set(next) {
      assert.ok(next >= current, "fake clock must not move backward");
      current = next;
    },
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function lockedFakeFile(initialBytes) {
  let contents = initialBytes;
  let chain = Promise.resolve();

  const withLock = (operation) => {
    const next = chain.then(operation);
    chain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };

  const read = async () => contents;
  const replace = async (text) => {
    contents = text;
  };

  return {
    handle(beforeLock) {
      return {
        withLock: async (operation) => {
          if (beforeLock) await beforeLock();
          return withLock(operation);
        },
        read,
        replace,
      };
    },
    bytes() {
      assert.equal(typeof contents, "string", "store should be initialized");
      return contents;
    },
    snapshot() {
      return JSON.parse(this.bytes());
    },
    storedEntries() {
      return Object.values(this.snapshot().results);
    },
  };
}

function policy(keepMs, dailyLimit = DAILY_LIMIT) {
  return { saveToDisk: true, keepMs, dailyLimit };
}

function seedItem(label) {
  return {
    source: SOURCE,
    name: `skill-${label}`,
    listingUrl: `https://example.test/${SOURCE}/${label}`,
    scores: [],
  };
}

async function setupSeededStore() {
  const store = lockedFakeFile();
  const clock = controlledClock(BASE);
  const requests = [];
  const seedCache = createSearchCache({ file: store.handle(), now: clock.now });

  const seeded = await seedCache.search(
    SOURCE,
    SHARED_QUERY,
    policy(STORED_KEEP_MS),
    async () => {
      requests.push({ kind: "seed", at: clock.now() });
      return { ok: true, results: [seedItem("seed")] };
    },
  );
  assert.deepEqual(seeded, {
    ok: true,
    results: [seedItem("seed")],
    fetchedAt: BASE,
  });
  assert.deepEqual(store.snapshot().counts, { [countKey()]: 1 });
  return { store, clock, requests };
}

function reopenFromBytes(bytes, clock) {
  const reopenedStore = lockedFakeFile(bytes);
  const reopenedCache = createSearchCache({
    file: reopenedStore.handle(),
    now: clock.now,
  });
  return { reopenedStore, reopenedCache };
}

async function verifyLastAllowanceWithDistinctQuery(
  reopenedCache,
  reopenedStore,
  clock,
  requests,
  expectedAt,
) {
  const distinct = await reopenedCache.search(
    SOURCE,
    DISTINCT_QUERY,
    policy(LONG_KEEP_MS),
    async () => {
      requests.push({ kind: "distinct", at: clock.now() });
      return { ok: true, results: [seedItem("distinct")] };
    },
  );
  assert.deepEqual(distinct, {
    ok: true,
    results: [seedItem("distinct")],
    fetchedAt: expectedAt,
  });
  assert.deepEqual(reopenedStore.snapshot().counts, { [countKey()]: 3 });

  const exhausted = await reopenedCache.search(
    SOURCE,
    { text: "fourth query", owner: "org", page: 1 },
    policy(LONG_KEEP_MS),
    async () => {
      requests.push({ kind: "unexpected-fourth", at: clock.now() });
      return { ok: true, results: [] };
    },
  );
  assert.deepEqual(exhausted, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${SOURCE}`,
    retryAt: UTC_RESET,
  });
  assert.deepEqual(reopenedStore.snapshot().counts, { [countKey()]: 3 });
}

for (const order of ["long-first", "refresh-first"]) {
  test(`successful refresh (${order}): overlapping handles follow stored and current retention rules`, async () => {
    const { store, clock, requests } = await setupSeededStore();
    const shortCache = createSearchCache({
      file: store.handle(),
      now: clock.now,
    });
    const longGate = order === "refresh-first" ? deferred() : undefined;
    const longCache = createSearchCache({
      file: store.handle(longGate ? () => longGate.promise : undefined),
      now: clock.now,
    });

    const refreshStarted = deferred();
    const refreshRelease = deferred();
    const refreshStartedAt = BASE + 25_000;
    const refreshFinishedAt = BASE + 26_000;

    clock.set(refreshStartedAt);
    const refreshPromise = shortCache.search(
      SOURCE,
      SHARED_QUERY,
      policy(SHORT_KEEP_MS),
      async () => {
        requests.push({ kind: "refresh", at: clock.now() });
        refreshStarted.resolve();
        return refreshRelease.promise;
      },
    );
    await refreshStarted.promise;

    const longPromise = longCache.search(
      SOURCE,
      SHARED_QUERY,
      policy(LONG_KEEP_MS),
      async () => {
        requests.push({ kind: "unexpected-long", at: clock.now() });
        return { ok: true, results: [seedItem("unexpected")] };
      },
    );

    let longResult;
    let refreshResult;
    if (order === "long-first") {
      longResult = await longPromise;
      assert.deepEqual(longResult, {
        ok: true,
        results: [seedItem("seed")],
        fetchedAt: BASE,
        fromCache: true,
      });

      clock.set(refreshFinishedAt);
      refreshRelease.resolve({ ok: true, results: [seedItem("refreshed")] });
      refreshResult = await refreshPromise;
    } else {
      clock.set(refreshFinishedAt);
      refreshRelease.resolve({ ok: true, results: [seedItem("refreshed")] });
      refreshResult = await refreshPromise;

      longGate.resolve();
      longResult = await longPromise;
      assert.deepEqual(longResult, {
        ok: true,
        results: [seedItem("refreshed")],
        fetchedAt: refreshFinishedAt,
        fromCache: true,
      });
    }

    assert.deepEqual(refreshResult, {
      ok: true,
      results: [seedItem("refreshed")],
      fetchedAt: refreshFinishedAt,
    });

    const { reopenedStore, reopenedCache } = reopenFromBytes(
      store.bytes(),
      clock,
    );
    assert.deepEqual(reopenedStore.snapshot().counts, { [countKey()]: 2 });
    assert.equal(reopenedStore.storedEntries().length, 1);
    assert.equal(reopenedStore.storedEntries()[0].fetchedAt, refreshFinishedAt);
    assert.equal(reopenedStore.storedEntries()[0].keepMs, SHORT_KEEP_MS);

    // Before the replacement's stored keepMs expires, a longer-period lookup hits it.
    clock.set(refreshFinishedAt + SHORT_KEEP_MS - 1);
    const reopenedHit = await reopenedCache.search(
      SOURCE,
      SHARED_QUERY,
      policy(LONG_KEEP_MS),
      async () => {
        requests.push({ kind: "unexpected-reopen-hit", at: clock.now() });
        return { ok: true, results: [] };
      },
    );
    assert.deepEqual(reopenedHit, {
      ok: true,
      results: [seedItem("refreshed")],
      fetchedAt: refreshFinishedAt,
      fromCache: true,
    });

    await verifyLastAllowanceWithDistinctQuery(
      reopenedCache,
      reopenedStore,
      clock,
      requests,
      refreshFinishedAt + SHORT_KEEP_MS - 1,
    );

    // Once the replacement's stored keepMs expires, even a longer period misses.
    clock.set(refreshFinishedAt + SHORT_KEEP_MS);
    const expired = await reopenedCache.search(
      SOURCE,
      SHARED_QUERY,
      policy(LONG_KEEP_MS),
      async () => {
        requests.push({ kind: "unexpected-expired", at: clock.now() });
        return { ok: true, results: [] };
      },
    );
    assert.deepEqual(expired, {
      ok: false,
      kind: "limit-reached",
      message: `Daily search limit reached for ${SOURCE}`,
      retryAt: UTC_RESET,
    });

    assert.deepEqual(requests, [
      { kind: "seed", at: BASE },
      { kind: "refresh", at: refreshStartedAt },
      { kind: "distinct", at: refreshFinishedAt + SHORT_KEEP_MS - 1 },
    ]);
  });

  test(`failed refresh (${order}): keeps seeded entry and still spends quota`, async () => {
    const { store, clock, requests } = await setupSeededStore();
    const shortCache = createSearchCache({
      file: store.handle(),
      now: clock.now,
    });
    const longGate = order === "refresh-first" ? deferred() : undefined;
    const longCache = createSearchCache({
      file: store.handle(longGate ? () => longGate.promise : undefined),
      now: clock.now,
    });

    const refreshStarted = deferred();
    const refreshRelease = deferred();
    const refreshStartedAt = BASE + 25_000;
    const refreshFinishedAt = BASE + 26_000;
    const failure = {
      ok: false,
      kind: "source-down",
      message: "upstream unavailable",
    };

    clock.set(refreshStartedAt);
    const refreshPromise = shortCache.search(
      SOURCE,
      SHARED_QUERY,
      policy(SHORT_KEEP_MS),
      async () => {
        requests.push({ kind: "failed-refresh", at: clock.now() });
        refreshStarted.resolve();
        return refreshRelease.promise;
      },
    );
    await refreshStarted.promise;

    const longPromise = longCache.search(
      SOURCE,
      SHARED_QUERY,
      policy(LONG_KEEP_MS),
      async () => {
        requests.push({ kind: "unexpected-long", at: clock.now() });
        return { ok: true, results: [] };
      },
    );

    let longResult;
    let refreshResult;
    if (order === "long-first") {
      longResult = await longPromise;
      clock.set(refreshFinishedAt);
      refreshRelease.resolve(failure);
      refreshResult = await refreshPromise;
    } else {
      clock.set(refreshFinishedAt);
      refreshRelease.resolve(failure);
      refreshResult = await refreshPromise;

      longGate.resolve();
      longResult = await longPromise;
    }

    assert.deepEqual(longResult, {
      ok: true,
      results: [seedItem("seed")],
      fetchedAt: BASE,
      fromCache: true,
    });
    assert.deepEqual(refreshResult, failure);

    const { reopenedStore, reopenedCache } = reopenFromBytes(
      store.bytes(),
      clock,
    );
    assert.deepEqual(reopenedStore.snapshot().counts, { [countKey()]: 2 });
    assert.equal(reopenedStore.storedEntries().length, 1);
    assert.equal(reopenedStore.storedEntries()[0].fetchedAt, BASE);
    assert.equal(reopenedStore.storedEntries()[0].keepMs, STORED_KEEP_MS);

    const reopenedHit = await reopenedCache.search(
      SOURCE,
      SHARED_QUERY,
      policy(LONG_KEEP_MS),
      async () => {
        requests.push({ kind: "unexpected-reopen-hit", at: clock.now() });
        return { ok: true, results: [] };
      },
    );
    assert.deepEqual(reopenedHit, {
      ok: true,
      results: [seedItem("seed")],
      fetchedAt: BASE,
      fromCache: true,
    });

    await verifyLastAllowanceWithDistinctQuery(
      reopenedCache,
      reopenedStore,
      clock,
      requests,
      refreshFinishedAt,
    );

    assert.deepEqual(requests, [
      { kind: "seed", at: BASE },
      { kind: "failed-refresh", at: refreshStartedAt },
      { kind: "distinct", at: refreshFinishedAt },
    ]);
  });

  test(`empty replacement (${order}): replaces seeded entry with empty cached answer`, async () => {
    const { store, clock, requests } = await setupSeededStore();
    const shortCache = createSearchCache({
      file: store.handle(),
      now: clock.now,
    });
    const longGate = order === "refresh-first" ? deferred() : undefined;
    const longCache = createSearchCache({
      file: store.handle(longGate ? () => longGate.promise : undefined),
      now: clock.now,
    });

    const refreshStarted = deferred();
    const refreshRelease = deferred();
    const refreshStartedAt = BASE + 25_000;
    const refreshFinishedAt = BASE + 26_000;

    clock.set(refreshStartedAt);
    const refreshPromise = shortCache.search(
      SOURCE,
      SHARED_QUERY,
      policy(SHORT_KEEP_MS),
      async () => {
        requests.push({ kind: "empty-refresh", at: clock.now() });
        refreshStarted.resolve();
        return refreshRelease.promise;
      },
    );
    await refreshStarted.promise;

    const longPromise = longCache.search(
      SOURCE,
      SHARED_QUERY,
      policy(LONG_KEEP_MS),
      async () => {
        requests.push({ kind: "unexpected-long", at: clock.now() });
        return { ok: true, results: [seedItem("unexpected")] };
      },
    );

    let longResult;
    let refreshResult;
    if (order === "long-first") {
      longResult = await longPromise;
      assert.deepEqual(longResult, {
        ok: true,
        results: [seedItem("seed")],
        fetchedAt: BASE,
        fromCache: true,
      });

      clock.set(refreshFinishedAt);
      refreshRelease.resolve({ ok: true, results: [] });
      refreshResult = await refreshPromise;
    } else {
      clock.set(refreshFinishedAt);
      refreshRelease.resolve({ ok: true, results: [] });
      refreshResult = await refreshPromise;

      longGate.resolve();
      longResult = await longPromise;
      assert.deepEqual(longResult, {
        ok: true,
        results: [],
        fetchedAt: refreshFinishedAt,
        fromCache: true,
      });
    }

    assert.deepEqual(refreshResult, {
      ok: true,
      results: [],
      fetchedAt: refreshFinishedAt,
    });

    const { reopenedStore, reopenedCache } = reopenFromBytes(
      store.bytes(),
      clock,
    );
    assert.deepEqual(reopenedStore.snapshot().counts, { [countKey()]: 2 });
    assert.equal(reopenedStore.storedEntries().length, 1);
    assert.equal(reopenedStore.storedEntries()[0].fetchedAt, refreshFinishedAt);
    assert.equal(reopenedStore.storedEntries()[0].keepMs, SHORT_KEEP_MS);
    assert.deepEqual(reopenedStore.storedEntries()[0].answer, {
      ok: true,
      results: [],
    });

    const reopenedEmpty = await reopenedCache.search(
      SOURCE,
      SHARED_QUERY,
      policy(LONG_KEEP_MS),
      async () => {
        requests.push({ kind: "unexpected-reopen-empty", at: clock.now() });
        return { ok: true, results: [seedItem("unexpected")] };
      },
    );
    assert.deepEqual(reopenedEmpty, {
      ok: true,
      results: [],
      fetchedAt: refreshFinishedAt,
      fromCache: true,
    });

    await verifyLastAllowanceWithDistinctQuery(
      reopenedCache,
      reopenedStore,
      clock,
      requests,
      refreshFinishedAt,
    );

    // After the empty replacement's stored keepMs expires, it does not revive the seed.
    clock.set(refreshFinishedAt + SHORT_KEEP_MS);
    const expired = await reopenedCache.search(
      SOURCE,
      SHARED_QUERY,
      policy(LONG_KEEP_MS),
      async () => {
        requests.push({ kind: "unexpected-expired", at: clock.now() });
        return { ok: true, results: [] };
      },
    );
    assert.deepEqual(expired, {
      ok: false,
      kind: "limit-reached",
      message: `Daily search limit reached for ${SOURCE}`,
      retryAt: UTC_RESET,
    });

    assert.deepEqual(requests, [
      { kind: "seed", at: BASE },
      { kind: "empty-refresh", at: refreshStartedAt },
      { kind: "distinct", at: refreshFinishedAt },
    ]);
  });
}
