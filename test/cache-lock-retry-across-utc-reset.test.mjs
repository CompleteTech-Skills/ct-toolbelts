import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const SOURCE = "fixture-source";
const DAY_1 = "2027-01-01";
const DAY_2 = "2027-01-02";
const MIDNIGHT = Date.UTC(2027, 0, 2, 0, 0, 0);
const NEXT_MIDNIGHT = Date.UTC(2027, 0, 3, 0, 0, 0);
const KEEP_MS = 60_000;

function errno(code, message = code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function fakeHandle() {
  return {
    closed: false,
    async close() {
      this.closed = true;
    },
  };
}

async function temporaryCachePath(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "ct-cache-lock-utc-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return join(root, "cache.json");
}

function countKey(source, day) {
  return JSON.stringify([source, day]);
}

async function readStoredCounts(cachePath) {
  return JSON.parse(await readFile(cachePath, "utf8")).counts;
}

test("win32 waiting writer across UTC midnight sees exhausted new-day budget from second writer", async (t) => {
  const cachePath = await temporaryCachePath(t);
  const policy = { saveToDisk: true, keepMs: KEEP_MS, dailyLimit: 1 };
  let now = MIDNIGHT - 500;

  // Exhaust the old day's single slot before the contention begins.
  const seed = createSearchCache({
    file: nodeCacheFile(cachePath, {
      platform: "win32",
      delay: async () => assert.fail("seed should not wait"),
    }),
    now: () => now,
  });
  let seedCalls = 0;
  const oldDayResult = await seed.search(
    SOURCE,
    { text: "day-1-query" },
    policy,
    async () => {
      seedCalls += 1;
      return { ok: true, results: ["day-1-slot-1"] };
    },
  );
  assert.equal(oldDayResult.ok, true);
  assert.equal(seedCalls, 1);

  const oldDayRefused = await seed.search(
    SOURCE,
    { text: "day-1-extra" },
    policy,
    async () => assert.fail("exhausted old day must not send a request"),
  );
  assert.deepEqual(oldDayRefused, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${SOURCE}`,
    retryAt: MIDNIGHT,
  });

  const writerB = createSearchCache({
    file: nodeCacheFile(cachePath, {
      platform: "win32",
      delay: async () => assert.fail("writerB should acquire without waiting"),
      open: async (path, flags, mode) => {
        assert.equal(path, `${cachePath}.lock`);
        assert.equal(flags, "wx");
        assert.equal(mode, 0o600);
        return fakeHandle();
      },
    }),
    now: () => now,
  });

  const transientErrors = [
    errno("EPERM", "deleting lock"),
    errno("EBUSY", "lock busy"),
    errno("EACCES", "lock closing"),
  ];
  const writerAHandle = fakeHandle();
  const waits = [];
  let writerAOpenCalls = 0;
  let writerBAskCalls = 0;
  let writerAAskCalls = 0;

  const writerA = createSearchCache({
    file: nodeCacheFile(cachePath, {
      platform: "win32",
      delayMs: 12,
      maxTransientAttempts: 5,
      delay: async (ms) => {
        waits.push(ms);
        if (waits.length === 2) {
          // Cross UTC midnight and let the second cache instance reserve the only new-day slot.
          now = MIDNIGHT + 50;
          const winner = await writerB.search(
            SOURCE,
            { text: "day-2-query-b" },
            policy,
            async () => {
              writerBAskCalls += 1;
              return { ok: true, results: ["day-2-slot-1"] };
            },
          );
          assert.equal(winner.ok, true);
          assert.deepEqual(winner.results, ["day-2-slot-1"]);
          assert.equal(winner.fetchedAt, MIDNIGHT + 50);
        }
      },
      open: async (path, flags, mode) => {
        assert.equal(path, `${cachePath}.lock`);
        assert.equal(flags, "wx");
        assert.equal(mode, 0o600);
        const failure = transientErrors[writerAOpenCalls];
        writerAOpenCalls += 1;
        if (failure) throw failure;
        return writerAHandle;
      },
    }),
    now: () => now,
  });

  const waitingResult = await writerA.search(
    SOURCE,
    { text: "day-2-query-a" },
    policy,
    async () => {
      writerAAskCalls += 1;
      return { ok: true, results: ["unexpected-extra-request"] };
    },
  );

  assert.equal(writerAOpenCalls, 4);
  assert.equal(writerAHandle.closed, true);
  assert.deepEqual(waits, [12, 12, 12]);
  assert.equal(writerBAskCalls, 1);
  assert.equal(writerAAskCalls, 0);
  assert.deepEqual(waitingResult, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${SOURCE}`,
    retryAt: NEXT_MIDNIGHT,
  });

  // Reopen the cache to confirm both the cached entry and daily counts persisted.
  const reopened = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: () => now,
  });
  const cachedHit = await reopened.search(
    SOURCE,
    { text: "day-2-query-b" },
    policy,
    async () => assert.fail("persisted day-2 entry should be a cache hit"),
  );
  assert.equal(cachedHit.ok, true);
  assert.equal(cachedHit.fromCache, true);
  assert.equal(cachedHit.fetchedAt, MIDNIGHT + 50);
  assert.deepEqual(cachedHit.results, ["day-2-slot-1"]);

  const reopenedRefused = await reopened.search(
    SOURCE,
    { text: "day-2-query-c" },
    policy,
    async () =>
      assert.fail("reopened cache must respect persisted daily limit"),
  );
  assert.deepEqual(reopenedRefused, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${SOURCE}`,
    retryAt: NEXT_MIDNIGHT,
  });

  assert.deepEqual(await readStoredCounts(cachePath), {
    [countKey(SOURCE, DAY_1)]: 1,
    [countKey(SOURCE, DAY_2)]: 1,
  });
});

test("win32 waiting writer across UTC midnight consumes remaining new-day budget without overspending", async (t) => {
  const cachePath = await temporaryCachePath(t);
  const policy = { saveToDisk: true, keepMs: KEEP_MS, dailyLimit: 2 };
  let now = MIDNIGHT - 250;

  // Exhaust both old-day slots.
  const seed = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: () => now,
  });
  for (const label of ["day-1-a", "day-1-b"]) {
    const res = await seed.search(
      SOURCE,
      { text: label },
      policy,
      async () => ({
        ok: true,
        results: [label],
      }),
    );
    assert.equal(res.ok, true);
  }
  const day1Exhausted = await seed.search(
    SOURCE,
    { text: "day-1-c" },
    policy,
    async () => assert.fail("day 1 budget should be exhausted"),
  );
  assert.equal(day1Exhausted.ok, false);
  assert.equal(day1Exhausted.kind, "limit-reached");
  assert.equal(day1Exhausted.retryAt, MIDNIGHT);

  const writerB = createSearchCache({
    file: nodeCacheFile(cachePath, {
      platform: "win32",
      delay: async () => assert.fail("writerB should not wait"),
      open: async () => fakeHandle(),
    }),
    now: () => now,
  });

  const waits = [];
  let writerAOpenCalls = 0;
  let writerAAskCalls = 0;
  let writerBAskCalls = 0;
  const writerAHandle = fakeHandle();

  const writerA = createSearchCache({
    file: nodeCacheFile(cachePath, {
      platform: "win32",
      delayMs: 7,
      maxTransientAttempts: 4,
      delay: async (ms) => {
        waits.push(ms);
        if (waits.length === 1) {
          now = MIDNIGHT + 20;
          const first = await writerB.search(
            SOURCE,
            { text: "day-2-slot-1" },
            policy,
            async () => {
              writerBAskCalls += 1;
              return { ok: true, results: ["first-new-day"] };
            },
          );
          assert.equal(first.ok, true);
        }
      },
      open: async () => {
        writerAOpenCalls += 1;
        if (writerAOpenCalls === 1) throw errno("EPERM");
        if (writerAOpenCalls === 2) throw errno("EBUSY");
        return writerAHandle;
      },
    }),
    now: () => now,
  });

  const second = await writerA.search(
    SOURCE,
    { text: "day-2-slot-2" },
    policy,
    async () => {
      writerAAskCalls += 1;
      return { ok: true, results: ["second-new-day"] };
    },
  );
  assert.equal(second.ok, true);
  assert.deepEqual(second.results, ["second-new-day"]);
  assert.equal(writerAHandle.closed, true);
  // 3 calls for reserve (EPERM, EBUSY, ok) + 1 call for recordSuccess.
  assert.equal(writerAOpenCalls, 4);
  assert.deepEqual(waits, [7, 7]);
  assert.equal(writerBAskCalls, 1);
  assert.equal(writerAAskCalls, 1);

  // Third new-day request must be refused once the reopened cache reads disk.
  const reopened = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: () => now,
  });
  for (const [text, expected] of [
    ["day-2-slot-1", ["first-new-day"]],
    ["day-2-slot-2", ["second-new-day"]],
  ]) {
    const hit = await reopened.search(SOURCE, { text }, policy, async () =>
      assert.fail(`${text} should be served from cache`),
    );
    assert.equal(hit.ok, true);
    assert.equal(hit.fromCache, true);
    assert.deepEqual(hit.results, expected);
  }

  const refused = await reopened.search(
    SOURCE,
    { text: "day-2-slot-3" },
    policy,
    async () => assert.fail("remaining budget should now be zero"),
  );
  assert.deepEqual(refused, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${SOURCE}`,
    retryAt: NEXT_MIDNIGHT,
  });

  assert.deepEqual(await readStoredCounts(cachePath), {
    [countKey(SOURCE, DAY_1)]: 2,
    [countKey(SOURCE, DAY_2)]: 2,
  });
});

test("win32 permanently denied open preserves error identity with bounded attempts and no reservation", async (t) => {
  const cachePath = await temporaryCachePath(t);
  const policy = { saveToDisk: true, keepMs: KEEP_MS, dailyLimit: 1 };
  let now = MIDNIGHT - 100;

  const seed = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: () => now,
  });
  await seed.search(SOURCE, { text: "day-1-query" }, policy, async () => ({
    ok: true,
    results: ["day-1"],
  }));

  const persistent = errno("EPERM", "permanently denied");
  const waits = [];
  let openCalls = 0;
  let askCalls = 0;

  const denied = createSearchCache({
    file: nodeCacheFile(cachePath, {
      platform: "win32",
      delayMs: 10,
      maxTransientAttempts: 3,
      delay: async (ms) => {
        waits.push(ms);
        if (waits.length === 1) now = MIDNIGHT + 10;
      },
      open: async () => {
        openCalls += 1;
        throw persistent;
      },
    }),
    now: () => now,
  });

  await assert.rejects(
    denied.search(SOURCE, { text: "day-2-denied" }, policy, async () => {
      askCalls += 1;
      return { ok: true, results: ["should-never-run"] };
    }),
    (error) => error === persistent,
  );

  assert.equal(openCalls, 4);
  assert.deepEqual(waits, [10, 10, 10]);
  assert.equal(askCalls, 0);

  // State on disk must be untouched, leaving the new-day slot available on reopen.
  assert.deepEqual(await readStoredCounts(cachePath), {
    [countKey(SOURCE, DAY_1)]: 1,
  });

  const reopened = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: () => now,
  });
  const afterReopen = await reopened.search(
    SOURCE,
    { text: "day-2-after-denied" },
    policy,
    async () => ({ ok: true, results: ["day-2-available"] }),
  );
  assert.equal(afterReopen.ok, true);
  assert.deepEqual(afterReopen.results, ["day-2-available"]);
  assert.deepEqual(await readStoredCounts(cachePath), {
    [countKey(SOURCE, DAY_1)]: 1,
    [countKey(SOURCE, DAY_2)]: 1,
  });
});

test("non-Windows platforms fail immediately with exact error identity and no reservation", async (t) => {
  const cachePath = await temporaryCachePath(t);
  const policy = { saveToDisk: true, keepMs: KEEP_MS, dailyLimit: 1 };
  const now = MIDNIGHT + 100;

  for (const platform of ["linux", "darwin"]) {
    for (const code of ["EPERM", "EBUSY", "EACCES"]) {
      const original = errno(code, `${platform} ${code}`);
      let openCalls = 0;
      let askCalls = 0;
      const cache = createSearchCache({
        file: nodeCacheFile(cachePath, {
          platform,
          delayMs: 10,
          maxTransientAttempts: 5,
          delay: async () => {
            assert.fail(`must not retry ${code} on ${platform}`);
          },
          open: async () => {
            openCalls += 1;
            throw original;
          },
        }),
        now: () => now,
      });

      await assert.rejects(
        cache.search(
          SOURCE,
          { text: `${platform}-${code}` },
          policy,
          async () => {
            askCalls += 1;
            return { ok: true, results: ["unexpected"] };
          },
        ),
        (error) => error === original,
      );

      assert.equal(openCalls, 1);
      assert.equal(askCalls, 0);
    }
  }

  // Reopening confirms none of the immediate failures wrote or consumed the slot.
  await assert.rejects(
    readFile(cachePath, "utf8"),
    (error) => error.code === "ENOENT",
  );
});
