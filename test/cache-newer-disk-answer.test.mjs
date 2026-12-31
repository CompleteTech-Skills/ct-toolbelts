import test from "node:test";
import assert from "node:assert/strict";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const SOURCE = "fictional-source";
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

function lockedFakeFile() {
  let contents;
  let chain = Promise.resolve();
  let reads = 0;
  let replaces = 0;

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
      reads++;
      return contents;
    },
    async replace(text) {
      replaces++;
      contents = text;
    },
  };

  return {
    file,
    reads: () => reads,
    replaces: () => replaces,
    raw: () => contents,
    snapshot() {
      assert.equal(typeof contents, "string", "store should be initialized");
      return JSON.parse(contents);
    },
  };
}

function countKey(source = SOURCE, day = DAY) {
  return JSON.stringify([source, day]);
}

function answer(results) {
  return { ok: true, results };
}

test("disk-allowed read adopts newer disk answer over valid memory-only copy and respects expiry and budget", async () => {
  const store = lockedFakeFile();
  const clock = controlledClock(BASE);
  const query = { text: "shared query", owner: "alice", limit: 5, page: 1 };
  let asks = 0;

  const handle1 = createSearchCache({ file: store.file, now: clock.now });
  const handle2 = createSearchCache({ file: store.file, now: clock.now });

  // Handle 1 caches an older answer in memory only with a long retention.
  const oldAt = BASE;
  const first = await handle1.search(
    SOURCE,
    query,
    { saveToDisk: false, keepMs: LONG_KEEP_MS, dailyLimit: 2 },
    async () => {
      asks++;
      return answer(["old-memory"]);
    },
  );
  assert.deepEqual(first, {
    ok: true,
    results: ["old-memory"],
    fetchedAt: oldAt,
  });
  assert.equal(asks, 1);
  assert.deepEqual(store.snapshot().results, {});
  assert.deepEqual(store.snapshot().counts, { [countKey()]: 1 });

  // Handle 2 sees nothing on disk, refreshes with shorter retention, and
  // exhausts the daily budget.
  const freshAt = BASE + 5_000;
  clock.set(freshAt);
  const second = await handle2.search(
    SOURCE,
    query,
    { saveToDisk: true, keepMs: SHORT_KEEP_MS, dailyLimit: 2 },
    async () => {
      asks++;
      return answer(["new-disk"]);
    },
  );
  assert.deepEqual(second, {
    ok: true,
    results: ["new-disk"],
    fetchedAt: freshAt,
  });
  assert.equal(asks, 2);
  assert.equal(store.raw().includes("new-disk"), true);
  assert.deepEqual(store.snapshot().counts, { [countKey()]: 2 });

  // While the older memory copy is still valid, handle 1 requests with
  // saveToDisk: true and must return the newer disk entry with its fetch time.
  clock.set(freshAt + 1_000);
  const hit = await handle1.search(
    SOURCE,
    query,
    { saveToDisk: true, keepMs: LONG_KEEP_MS, dailyLimit: 2 },
    async () => {
      asks++;
      return answer(["must-not-run"]);
    },
  );
  assert.deepEqual(hit, {
    ok: true,
    results: ["new-disk"],
    fetchedAt: freshAt,
    fromCache: true,
  });
  assert.equal(asks, 2);
  assert.equal(store.raw().includes("new-disk"), true);

  // Reopening sees the newer disk answer and the exhausted budget.
  const reopened = createSearchCache({ file: store.file, now: clock.now });
  const reopenedHit = await reopened.search(
    SOURCE,
    query,
    { saveToDisk: true, keepMs: LONG_KEEP_MS, dailyLimit: 2 },
    async () => {
      asks++;
      return answer(["must-not-run"]);
    },
  );
  assert.deepEqual(reopenedHit, {
    ok: true,
    results: ["new-disk"],
    fetchedAt: freshAt,
    fromCache: true,
  });
  assert.equal(asks, 2);

  // One millisecond before the shorter retention expires, it is still a hit.
  clock.set(freshAt + SHORT_KEEP_MS - 1);
  const lastHit = await handle1.search(
    SOURCE,
    query,
    { saveToDisk: true, keepMs: LONG_KEEP_MS, dailyLimit: 2 },
    async () => {
      asks++;
      return answer(["must-not-run"]);
    },
  );
  assert.deepEqual(lastHit, {
    ok: true,
    results: ["new-disk"],
    fetchedAt: freshAt,
    fromCache: true,
  });
  assert.equal(asks, 2);

  // After the shorter retention expires (while oldAt + LONG_KEEP_MS is still in
  // the future), handle 1 must not resurrect old-memory.
  clock.set(freshAt + SHORT_KEEP_MS);
  const afterExpiry = await handle1.search(
    SOURCE,
    query,
    { saveToDisk: true, keepMs: LONG_KEEP_MS, dailyLimit: 2 },
    async () => {
      asks++;
      return answer(["must-not-run"]);
    },
  );
  assert.deepEqual(afterExpiry, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${SOURCE}`,
    retryAt: UTC_RESET,
  });
  assert.deepEqual(store.snapshot().results, {});
  assert.deepEqual(store.snapshot().counts, { [countKey()]: 2 });
  assert.equal(asks, 2);
});

test("memory-only read adopts newer disk answer, removes it from disk, and blocks reopen", async () => {
  const store = lockedFakeFile();
  const clock = controlledClock(BASE);
  const query = { text: "private query" };
  let asks = 0;

  const handle1 = createSearchCache({ file: store.file, now: clock.now });
  const handle2 = createSearchCache({ file: store.file, now: clock.now });

  // Handle 1 stores an older memory-only answer with long retention.
  await handle1.search(
    SOURCE,
    query,
    { saveToDisk: false, keepMs: LONG_KEEP_MS, dailyLimit: 2 },
    async () => {
      asks++;
      return answer(["old-private"]);
    },
  );
  assert.equal(asks, 1);

  // Handle 2 saves a newer disk answer with shorter retention, exhausting quota.
  const freshAt = BASE + 5_000;
  clock.set(freshAt);
  await handle2.search(
    SOURCE,
    query,
    { saveToDisk: true, keepMs: SHORT_KEEP_MS, dailyLimit: 2 },
    async () => {
      asks++;
      return answer(["new-shared"]);
    },
  );
  assert.equal(asks, 2);
  assert.equal(store.raw().includes("new-shared"), true);

  // Handle 1 reads with saveToDisk: false; it must adopt new-shared in memory
  // with its original fetch time and delete it from disk.
  clock.set(freshAt + 1_000);
  const memoryHit = await handle1.search(
    SOURCE,
    query,
    { saveToDisk: false, keepMs: LONG_KEEP_MS, dailyLimit: 2 },
    async () => {
      asks++;
      return answer(["must-not-run"]);
    },
  );
  assert.deepEqual(memoryHit, {
    ok: true,
    results: ["new-shared"],
    fetchedAt: freshAt,
    fromCache: true,
  });
  assert.equal(asks, 2);
  assert.deepEqual(store.snapshot().results, {});
  assert.equal(store.raw().includes("new-shared"), false);
  assert.deepEqual(store.snapshot().counts, { [countKey()]: 2 });

  // Reopening sees no stored result and respects the exhausted budget.
  const reopened = createSearchCache({ file: store.file, now: clock.now });
  const reopenedMiss = await reopened.search(
    SOURCE,
    query,
    { saveToDisk: true, keepMs: LONG_KEEP_MS, dailyLimit: 2 },
    async () => {
      asks++;
      return answer(["must-not-run"]);
    },
  );
  assert.deepEqual(reopenedMiss, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${SOURCE}`,
    retryAt: UTC_RESET,
  });
  assert.equal(asks, 2);

  // Handle 1 still serves new-shared until its shorter retention expires, then
  // does not resurrect old-private.
  clock.set(freshAt + SHORT_KEEP_MS - 1);
  const stillFresh = await handle1.search(
    SOURCE,
    query,
    { saveToDisk: false, keepMs: LONG_KEEP_MS, dailyLimit: 2 },
    async () => {
      asks++;
      return answer(["must-not-run"]);
    },
  );
  assert.deepEqual(stillFresh, {
    ok: true,
    results: ["new-shared"],
    fetchedAt: freshAt,
    fromCache: true,
  });

  clock.set(freshAt + SHORT_KEEP_MS);
  const expired = await handle1.search(
    SOURCE,
    query,
    { saveToDisk: false, keepMs: LONG_KEEP_MS, dailyLimit: 2 },
    async () => {
      asks++;
      return answer(["must-not-run"]);
    },
  );
  assert.deepEqual(expired, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${SOURCE}`,
    retryAt: UTC_RESET,
  });
  assert.equal(asks, 2);
});

test("newer empty disk answer supersedes older non-empty memory copy for both policies", async () => {
  for (const followUpSaveToDisk of [true, false]) {
    const store = lockedFakeFile();
    const clock = controlledClock(BASE);
    const query = { text: `empty-check-${followUpSaveToDisk}` };
    let asks = 0;

    const handle1 = createSearchCache({ file: store.file, now: clock.now });
    const handle2 = createSearchCache({ file: store.file, now: clock.now });

    await handle1.search(
      SOURCE,
      query,
      { saveToDisk: false, keepMs: LONG_KEEP_MS, dailyLimit: 2 },
      async () => {
        asks++;
        return answer(["non-empty-old"]);
      },
    );

    const emptyAt = BASE + 4_000;
    clock.set(emptyAt);
    await handle2.search(
      SOURCE,
      query,
      { saveToDisk: true, keepMs: SHORT_KEEP_MS, dailyLimit: 2 },
      async () => {
        asks++;
        return answer([]);
      },
    );

    clock.set(emptyAt + 1_000);
    const hit = await handle1.search(
      SOURCE,
      query,
      { saveToDisk: followUpSaveToDisk, keepMs: LONG_KEEP_MS, dailyLimit: 2 },
      async () => {
        asks++;
        return answer(["must-not-run"]);
      },
    );
    assert.deepEqual(hit, {
      ok: true,
      results: [],
      fetchedAt: emptyAt,
      fromCache: true,
    });
    assert.equal(asks, 2);

    const storedEntries = Object.values(store.snapshot().results);
    assert.equal(storedEntries.length, followUpSaveToDisk ? 1 : 0);
    assert.deepEqual(store.snapshot().counts, { [countKey()]: 2 });

    // Reopening confirms storage restriction and exhausted daily budget.
    const reopened = createSearchCache({ file: store.file, now: clock.now });
    const reopenedResult = await reopened.search(
      SOURCE,
      query,
      { saveToDisk: true, keepMs: LONG_KEEP_MS, dailyLimit: 2 },
      async () => {
        asks++;
        return answer(["must-not-run"]);
      },
    );
    if (followUpSaveToDisk) {
      assert.deepEqual(reopenedResult, {
        ok: true,
        results: [],
        fetchedAt: emptyAt,
        fromCache: true,
      });
    } else {
      assert.deepEqual(reopenedResult, {
        ok: false,
        kind: "limit-reached",
        message: `Daily search limit reached for ${SOURCE}`,
        retryAt: UTC_RESET,
      });
    }
    assert.equal(asks, 2);
  }
});

test("equal fetchedAt timestamps prefer the memory copy while enforcing saveToDisk removal", async () => {
  for (const followUpSaveToDisk of [true, false]) {
    const store = lockedFakeFile();
    const clock = controlledClock(BASE);
    const query = { text: `tie-check-${followUpSaveToDisk}` };
    let asks = 0;

    const handle1 = createSearchCache({ file: store.file, now: clock.now });
    const handle2 = createSearchCache({ file: store.file, now: clock.now });

    // Both handles fetch at the exact same timestamp BASE.
    await handle1.search(
      SOURCE,
      query,
      { saveToDisk: false, keepMs: LONG_KEEP_MS, dailyLimit: 2 },
      async () => {
        asks++;
        return answer(["memory-tie"]);
      },
    );
    await handle2.search(
      SOURCE,
      query,
      { saveToDisk: true, keepMs: SHORT_KEEP_MS, dailyLimit: 2 },
      async () => {
        asks++;
        return answer(["disk-tie"]);
      },
    );
    assert.equal(asks, 2);
    assert.equal(store.raw().includes("disk-tie"), true);

    clock.set(BASE + 1_000);
    const hit = await handle1.search(
      SOURCE,
      query,
      { saveToDisk: followUpSaveToDisk, keepMs: LONG_KEEP_MS, dailyLimit: 2 },
      async () => {
        asks++;
        return answer(["must-not-run"]);
      },
    );
    assert.deepEqual(hit, {
      ok: true,
      results: ["memory-tie"],
      fetchedAt: BASE,
      fromCache: true,
    });
    assert.equal(asks, 2);
    assert.equal(
      store.raw().includes("disk-tie"),
      followUpSaveToDisk,
      "saveToDisk: false must delete the disk entry even on a tie",
    );
    assert.deepEqual(store.snapshot().counts, { [countKey()]: 2 });

    // Reopening sees the disk entry only when saveToDisk was true.
    const reopened = createSearchCache({ file: store.file, now: clock.now });
    const reopenedResult = await reopened.search(
      SOURCE,
      query,
      { saveToDisk: true, keepMs: LONG_KEEP_MS, dailyLimit: 2 },
      async () => {
        asks++;
        return answer(["must-not-run"]);
      },
    );
    if (followUpSaveToDisk) {
      assert.deepEqual(reopenedResult, {
        ok: true,
        results: ["disk-tie"],
        fetchedAt: BASE,
        fromCache: true,
      });
    } else {
      assert.deepEqual(reopenedResult, {
        ok: false,
        kind: "limit-reached",
        message: `Daily search limit reached for ${SOURCE}`,
        retryAt: UTC_RESET,
      });
    }
    assert.equal(asks, 2);
  }
});
