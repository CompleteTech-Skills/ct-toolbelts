import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const EMPTY_SOURCE = "fixture-empty";
const FAILED_SOURCE = "fixture-failed";
const NONEMPTY_SOURCE = "fixture-nonempty";

const DAY_ONE_KEY = "2027-01-01";
const DAY_TWO_KEY = "2027-01-02";
const DAY_ONE_START = Date.UTC(2027, 0, 1, 23, 59, 0);
const DAY_TWO_START = Date.UTC(2027, 0, 2);

const EMPTY_POLICY = { saveToDisk: true, keepMs: 120_000, dailyLimit: 2 };
const FAILED_POLICY = { saveToDisk: true, keepMs: 120_000, dailyLimit: 2 };
const NONEMPTY_POLICY = { saveToDisk: true, keepMs: 120_000, dailyLimit: 1 };

function countKey(source, day) {
  return JSON.stringify([source, day]);
}

function listing(source, name) {
  return {
    source,
    name,
    listingUrl: `https://example.test/${source}/${name}`,
    scores: [],
  };
}

async function createTempCachePath(t, prefix) {
  const root = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  t.after(() => rm(root, { recursive: true, force: true }));
  return join(root, "search-cache.json");
}

async function readSavedState(cachePath) {
  return JSON.parse(await readFile(cachePath, "utf8"));
}

test("cached empty search on the last daily slot stays a hit across reset and refreshes after expiry", async (t) => {
  const cachePath = await createTempCachePath(
    t,
    "daily-limit-after-negative-result-",
  );
  let now = DAY_ONE_START;
  const openCache = () =>
    createSearchCache({ file: nodeCacheFile(cachePath), now: () => now });

  const calls = [];
  let emptyReply = () => ({ ok: true, results: [], more: false });

  const emptyConnector = {
    source: EMPTY_SOURCE,
    async search(input) {
      calls.push({ source: EMPTY_SOURCE, text: input.text, at: now });
      if (input.text === "warm-up") {
        return {
          ok: true,
          results: [listing(EMPTY_SOURCE, "warm-listing")],
          more: false,
        };
      }
      if (input.text === "uncached-probe") {
        return {
          ok: true,
          results: [listing(EMPTY_SOURCE, "next-day-probe")],
          more: false,
        };
      }
      return emptyReply();
    },
  };

  const nonemptyConnector = {
    source: NONEMPTY_SOURCE,
    async search(input) {
      calls.push({ source: NONEMPTY_SOURCE, text: input.text, at: now });
      return {
        ok: true,
        results: [listing(NONEMPTY_SOURCE, "available-listing")],
        more: false,
      };
    },
  };

  const callsFor = (source) =>
    calls.filter((entry) => entry.source === source).length;

  const warmQuery = { text: "warm-up", limit: 10, page: 1 };
  const emptyQuery = { text: "no-match", limit: 10, page: 1 };
  const uncachedQuery = { text: "uncached-probe", limit: 10, page: 1 };

  // Slot 1 of 2 on day 1 warms the empty source.
  let cache = openCache();
  const warmResult = await cache.search(
    EMPTY_SOURCE,
    warmQuery,
    EMPTY_POLICY,
    () => emptyConnector.search(warmQuery),
  );
  assert.equal(warmResult.ok, true);
  assert.equal(warmResult.fetchedAt, DAY_ONE_START);
  assert.equal(warmResult.fromCache, undefined);
  assert.equal(callsFor(EMPTY_SOURCE), 1);
  assert.equal(
    (await readSavedState(cachePath)).counts[
      countKey(EMPTY_SOURCE, DAY_ONE_KEY)
    ],
    1,
  );

  // Slot 2 of 2 (last allowed request of day 1) returns zero listings.
  const emptyFetchedAt = DAY_ONE_START + 10_000;
  now = emptyFetchedAt;
  const initialEmpty = await cache.search(
    EMPTY_SOURCE,
    emptyQuery,
    EMPTY_POLICY,
    () => emptyConnector.search(emptyQuery),
  );
  assert.equal(initialEmpty.ok, true);
  assert.deepEqual(initialEmpty.results, []);
  assert.equal(initialEmpty.fetchedAt, emptyFetchedAt);
  assert.equal(initialEmpty.fromCache, undefined);
  assert.equal(callsFor(EMPTY_SOURCE), 2);

  const afterExhaustState = await readSavedState(cachePath);
  assert.equal(
    afterExhaustState.counts[countKey(EMPTY_SOURCE, DAY_ONE_KEY)],
    2,
  );
  const storedEmptyEntries = Object.values(afterExhaustState.results).filter(
    (entry) =>
      entry.fetchedAt === emptyFetchedAt &&
      entry.answer.ok === true &&
      entry.answer.results.length === 0,
  );
  assert.equal(storedEmptyEntries.length, 1);

  // Direct uncached request on exhausted empty source fails with a source-specific message.
  now = DAY_ONE_START + 15_000;
  const blockedDirect = await cache.search(
    EMPTY_SOURCE,
    uncachedQuery,
    EMPTY_POLICY,
    () => emptyConnector.search(uncachedQuery),
  );
  assert.deepEqual(blockedDirect, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${EMPTY_SOURCE}`,
    retryAt: DAY_TWO_START,
  });
  assert.equal(callsFor(EMPTY_SOURCE), 2);

  // Parallel search skips exhausted empty source while nonempty source answers.
  const contrastBeforeReset = await searchAllSources(
    [
      createCachedSourceSearch(emptyConnector, cache, EMPTY_POLICY),
      createCachedSourceSearch(nonemptyConnector, cache, NONEMPTY_POLICY),
    ],
    uncachedQuery,
    { timeLimitMs: 1_000 },
  );
  assert.deepEqual(contrastBeforeReset.found, [
    {
      source: NONEMPTY_SOURCE,
      results: [listing(NONEMPTY_SOURCE, "available-listing")],
      more: false,
    },
  ]);
  assert.deepEqual(
    contrastBeforeReset.skipped.map(({ source, reason, retryAt }) => ({
      source,
      reason,
      retryAt,
    })),
    [
      {
        source: EMPTY_SOURCE,
        reason: "limit-reached",
        retryAt: DAY_TWO_START,
      },
    ],
  );
  assert.equal(callsFor(EMPTY_SOURCE), 2);
  assert.equal(callsFor(NONEMPTY_SOURCE), 1);

  const afterContrastState = await readSavedState(cachePath);
  assert.equal(
    afterContrastState.counts[countKey(EMPTY_SOURCE, DAY_ONE_KEY)],
    2,
  );
  assert.equal(
    afterContrastState.counts[countKey(NONEMPTY_SOURCE, DAY_ONE_KEY)],
    1,
  );

  // Reopen BEFORE daily reset while budget is exhausted: fresh empty result is still a hit.
  now = DAY_ONE_START + 20_000;
  cache = openCache();
  const hitBeforeReset = await cache.search(
    EMPTY_SOURCE,
    emptyQuery,
    EMPTY_POLICY,
    () => emptyConnector.search(emptyQuery),
  );
  assert.equal(hitBeforeReset.ok, true);
  assert.deepEqual(hitBeforeReset.results, []);
  assert.equal(hitBeforeReset.fromCache, true);
  assert.equal(hitBeforeReset.fetchedAt, emptyFetchedAt);
  assert.equal(callsFor(EMPTY_SOURCE), 2);

  // In parallel search with both budgets exhausted, emptyQuery hits cache for empty source
  // and skips the uncached nonempty source with its source-specific reason.
  const parallelHitBeforeReset = await searchAllSources(
    [
      createCachedSourceSearch(emptyConnector, cache, EMPTY_POLICY),
      createCachedSourceSearch(nonemptyConnector, cache, NONEMPTY_POLICY),
    ],
    emptyQuery,
    { timeLimitMs: 1_000 },
  );
  assert.deepEqual(parallelHitBeforeReset.found, [
    { source: EMPTY_SOURCE, results: [], more: false },
  ]);
  assert.deepEqual(
    parallelHitBeforeReset.skipped.map(({ source, reason, retryAt }) => ({
      source,
      reason,
      retryAt,
    })),
    [
      {
        source: NONEMPTY_SOURCE,
        reason: "limit-reached",
        retryAt: DAY_TWO_START,
      },
    ],
  );
  assert.equal(callsFor(EMPTY_SOURCE), 2);
  assert.equal(callsFor(NONEMPTY_SOURCE), 1);

  // Reopen AFTER daily reset while the empty page is still fresh.
  now = DAY_TWO_START + 5_000;
  cache = openCache();
  const hitAfterReset = await cache.search(
    EMPTY_SOURCE,
    emptyQuery,
    EMPTY_POLICY,
    () => emptyConnector.search(emptyQuery),
  );
  assert.equal(hitAfterReset.ok, true);
  assert.deepEqual(hitAfterReset.results, []);
  assert.equal(hitAfterReset.fromCache, true);
  assert.equal(hitAfterReset.fetchedAt, emptyFetchedAt);
  assert.equal(callsFor(EMPTY_SOURCE), 2);
  assert.equal(
    (await readSavedState(cachePath)).counts[
      countKey(EMPTY_SOURCE, DAY_TWO_KEY)
    ],
    undefined,
  );

  // Uncached query on day 2 spends slot 1 of 2 without disturbing the cached empty page.
  const dayTwoProbe = await cache.search(
    EMPTY_SOURCE,
    uncachedQuery,
    EMPTY_POLICY,
    () => emptyConnector.search(uncachedQuery),
  );
  assert.equal(dayTwoProbe.ok, true);
  assert.deepEqual(dayTwoProbe.results, [
    listing(EMPTY_SOURCE, "next-day-probe"),
  ]);
  assert.equal(dayTwoProbe.fromCache, undefined);
  assert.equal(callsFor(EMPTY_SOURCE), 3);
  assert.equal(
    (await readSavedState(cachePath)).counts[
      countKey(EMPTY_SOURCE, DAY_TWO_KEY)
    ],
    1,
  );

  // Advance clock past expiry and reopen: empty page refreshes and spends slot 2 of 2 on day 2.
  const expiredAt = emptyFetchedAt + EMPTY_POLICY.keepMs;
  now = expiredAt;
  cache = openCache();
  emptyReply = () => ({
    ok: true,
    results: [listing(EMPTY_SOURCE, "recovered-after-expiry")],
    more: false,
  });
  const refreshed = await cache.search(
    EMPTY_SOURCE,
    emptyQuery,
    EMPTY_POLICY,
    () => emptyConnector.search(emptyQuery),
  );
  assert.equal(refreshed.ok, true);
  assert.deepEqual(refreshed.results, [
    listing(EMPTY_SOURCE, "recovered-after-expiry"),
  ]);
  assert.equal(refreshed.fromCache, undefined);
  assert.equal(refreshed.fetchedAt, expiredAt);
  assert.equal(callsFor(EMPTY_SOURCE), 4);
  assert.equal(
    (await readSavedState(cachePath)).counts[
      countKey(EMPTY_SOURCE, DAY_TWO_KEY)
    ],
    2,
  );
});

test("failed request on the last daily slot is never cached as an empty result", async (t) => {
  const cachePath = await createTempCachePath(
    t,
    "daily-limit-after-failed-result-",
  );
  let now = DAY_ONE_START;
  const openCache = () =>
    createSearchCache({ file: nodeCacheFile(cachePath), now: () => now });

  const calls = [];
  let failTarget = true;

  const failedConnector = {
    source: FAILED_SOURCE,
    async search(input) {
      calls.push({ source: FAILED_SOURCE, text: input.text, at: now });
      if (input.text === "warm-up") {
        return {
          ok: true,
          results: [listing(FAILED_SOURCE, "warm-listing")],
          more: false,
        };
      }
      if (failTarget) {
        return {
          ok: false,
          kind: "offline",
          message: "synthetic outage",
        };
      }
      return {
        ok: true,
        results: [listing(FAILED_SOURCE, "recovered-next-day")],
        more: false,
      };
    },
  };

  const nonemptyConnector = {
    source: NONEMPTY_SOURCE,
    async search(input) {
      calls.push({ source: NONEMPTY_SOURCE, text: input.text, at: now });
      return {
        ok: true,
        results: [listing(NONEMPTY_SOURCE, "other-source-listing")],
        more: false,
      };
    },
  };

  const callsFor = (source) =>
    calls.filter((entry) => entry.source === source).length;

  const warmQuery = { text: "warm-up", limit: 10, page: 1 };
  const targetQuery = { text: "target-query", limit: 10, page: 1 };

  // Slot 1 of 2 on day 1 succeeds.
  let cache = openCache();
  const warmResult = await cache.search(
    FAILED_SOURCE,
    warmQuery,
    FAILED_POLICY,
    () => failedConnector.search(warmQuery),
  );
  assert.equal(warmResult.ok, true);
  assert.equal(callsFor(FAILED_SOURCE), 1);

  // Slot 2 of 2 (last allowed request of day 1) fails with offline.
  now = DAY_ONE_START + 10_000;
  const failedLastSlot = await cache.search(
    FAILED_SOURCE,
    targetQuery,
    FAILED_POLICY,
    () => failedConnector.search(targetQuery),
  );
  assert.equal(failedLastSlot.ok, false);
  assert.equal(failedLastSlot.kind, "offline");
  assert.equal(failedLastSlot.message, "synthetic outage");
  assert.equal(failedLastSlot.fromCache, undefined);
  assert.equal(callsFor(FAILED_SOURCE), 2);

  // Quota reservation was consumed, and no empty cache entry was persisted.
  const stateAfterFailure = await readSavedState(cachePath);
  assert.equal(
    stateAfterFailure.counts[countKey(FAILED_SOURCE, DAY_ONE_KEY)],
    2,
  );
  const storedEmptyResults = Object.values(stateAfterFailure.results).filter(
    (entry) => entry.answer.results.length === 0,
  );
  assert.deepEqual(storedEmptyResults, []);

  // Reopen before daily reset: repeating targetQuery is skipped with limit-reached,
  // while the nonempty source succeeds on its own budget.
  now = DAY_ONE_START + 20_000;
  cache = openCache();
  const directSkip = await cache.search(
    FAILED_SOURCE,
    targetQuery,
    FAILED_POLICY,
    () => failedConnector.search(targetQuery),
  );
  assert.deepEqual(directSkip, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${FAILED_SOURCE}`,
    retryAt: DAY_TWO_START,
  });

  const parallelContrast = await searchAllSources(
    [
      createCachedSourceSearch(failedConnector, cache, FAILED_POLICY),
      createCachedSourceSearch(nonemptyConnector, cache, NONEMPTY_POLICY),
    ],
    targetQuery,
    { timeLimitMs: 1_000 },
  );
  assert.deepEqual(parallelContrast.found, [
    {
      source: NONEMPTY_SOURCE,
      results: [listing(NONEMPTY_SOURCE, "other-source-listing")],
      more: false,
    },
  ]);
  assert.deepEqual(
    parallelContrast.skipped.map(({ source, reason, retryAt }) => ({
      source,
      reason,
      retryAt,
    })),
    [
      {
        source: FAILED_SOURCE,
        reason: "limit-reached",
        retryAt: DAY_TWO_START,
      },
    ],
  );
  assert.equal(callsFor(FAILED_SOURCE), 2);
  assert.equal(callsFor(NONEMPTY_SOURCE), 1);

  // Reopen after daily reset (still inside keepMs window): because the failure was not cached,
  // the connector is called immediately and recovers with listings.
  now = DAY_TWO_START + 5_000;
  cache = openCache();
  failTarget = false;
  const recovered = await cache.search(
    FAILED_SOURCE,
    targetQuery,
    FAILED_POLICY,
    () => failedConnector.search(targetQuery),
  );
  assert.equal(recovered.ok, true);
  assert.deepEqual(recovered.results, [
    listing(FAILED_SOURCE, "recovered-next-day"),
  ]);
  assert.equal(recovered.fromCache, undefined);
  assert.equal(recovered.fetchedAt, now);
  assert.equal(callsFor(FAILED_SOURCE), 3);
  assert.equal(
    (await readSavedState(cachePath)).counts[
      countKey(FAILED_SOURCE, DAY_TWO_KEY)
    ],
    1,
  );
});
