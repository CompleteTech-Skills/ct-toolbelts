import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { retrySkippedSources } from "../packages/core/src/parallel-search-progressive-retry.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const DAY_ONE = "2026-12-30";
const DAY_TWO = "2026-12-31";
const DAY_ONE_START = Date.UTC(2026, 11, 30, 23, 59, 0);
const DAY_TWO_MIDNIGHT = Date.UTC(2026, 11, 31, 0, 0, 0);
const DAY_THREE_MIDNIGHT = Date.UTC(2027, 0, 1, 0, 0, 0);
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

function createClock(startMs) {
  let current = startMs;
  return {
    now: () => current,
    advanceTo(nextMs) {
      assert.equal(
        nextMs > current,
        true,
        `expected clock to advance strictly past ${current}, got ${nextMs}`,
      );
      current = nextMs;
      return current;
    },
  };
}

async function sandbox(t) {
  const raw = await mkdtemp(join(tmpdir(), "quota-retry-day-boundary-"));
  const root = await realpath(raw);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function countKey(source, utcDay) {
  return JSON.stringify([source, utcDay]);
}

function cacheKey(source, input) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        source,
        input.text.trim(),
        input.owner,
        input.limit ?? 10,
        input.page ?? 1,
      ]),
    )
    .digest("hex");
}

function listing(source, name) {
  return {
    source,
    name,
    listingUrl: `https://example.test/${source}/${name}`,
    scores: [],
  };
}

function createFixtureConnector(source, calls, more = false) {
  return {
    source,
    async search(input) {
      calls.push({ source, input: { ...input } });
      return {
        ok: true,
        results: [listing(source, `${input.text}-${calls.length}`)],
        more,
        dropped: 0,
      };
    },
  };
}

async function readState(cachePath) {
  const raw = await readFile(cachePath, "utf8");
  return JSON.parse(raw);
}

function openSources(cachePath, clock, calls) {
  const cache = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: () => clock.now(),
  });
  const alphaPolicy = {
    saveToDisk: true,
    keepMs: ONE_DAY_MS,
    dailyLimit: 1,
  };
  const betaPolicy = {
    saveToDisk: true,
    keepMs: ONE_DAY_MS,
    dailyLimit: 5,
  };
  const alpha = createCachedSourceSearch(
    createFixtureConnector("alpha", calls.alpha, false),
    cache,
    alphaPolicy,
  );
  const beta = createCachedSourceSearch(
    createFixtureConnector("beta", calls.beta, true),
    cache,
    betaPolicy,
  );
  return { cache, sources: [alpha, beta] };
}

test("retrySkippedSources retries only exhausted source after UTC day reset and preserves fresh cache across reopen", async (t) => {
  const cachePath = join(await sandbox(t), "search-cache.json");
  const clock = createClock(DAY_ONE_START);
  const calls = { alpha: [], beta: [] };

  const cachedQuery = { text: "saved-skill", limit: 10, page: 1 };
  const newQuery = { text: "fresh-skill", limit: 10, page: 1 };
  const thirdQuery = { text: "third-skill", limit: 10, page: 1 };

  // Open the store and seed a fresh cached answer for both sources, exhausting alpha's day-one quota.
  const firstSession = openSources(cachePath, clock, calls);
  const seeded = await searchAllSources(firstSession.sources, cachedQuery, {
    timeLimitMs: 1000,
  });
  assert.deepEqual(seeded.skipped, []);
  assert.deepEqual(
    seeded.found.map((entry) => entry.source),
    ["alpha", "beta"],
  );
  assert.equal(calls.alpha.length, 1);
  assert.equal(calls.beta.length, 1);

  // Querying a new term on day one skips alpha with limit-reached while beta still answers.
  const secondQueryTime = clock.advanceTo(DAY_ONE_START + 10_000);
  const partial = await searchAllSources(firstSession.sources, newQuery, {
    timeLimitMs: 1000,
  });
  assert.deepEqual(partial.skipped, [
    {
      source: "alpha",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: DAY_TWO_MIDNIGHT,
    },
  ]);
  assert.deepEqual(partial.found, [
    {
      source: "beta",
      results: [listing("beta", "fresh-skill-2")],
      more: true,
    },
  ]);
  assert.equal(calls.alpha.length, 1);
  assert.equal(calls.beta.length, 2);

  // Retrying before the day boundary still refuses alpha without calling its connector or touching beta.
  clock.advanceTo(DAY_TWO_MIDNIGHT - 1);
  const stillLimited = await retrySkippedSources(
    firstSession.sources,
    newQuery,
    partial,
    ["alpha"],
    { timeLimitMs: 1000 },
  );
  assert.deepEqual(stillLimited.skipped, [
    {
      source: "alpha",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: DAY_TWO_MIDNIGHT,
    },
  ]);
  assert.deepEqual(stillLimited.found, partial.found);
  assert.equal(calls.alpha.length, 1);
  assert.equal(calls.beta.length, 2);

  // Cross the UTC day boundary and retry only the skipped source.
  const dayTwoRetryTime = clock.advanceTo(DAY_TWO_MIDNIGHT);
  const retried = await retrySkippedSources(
    firstSession.sources,
    newQuery,
    stillLimited,
    ["alpha"],
    { timeLimitMs: 1000 },
  );
  assert.deepEqual(retried.skipped, []);
  assert.deepEqual(retried.found, [
    {
      source: "alpha",
      results: [listing("alpha", "fresh-skill-2")],
      more: false,
    },
    {
      source: "beta",
      results: [listing("beta", "fresh-skill-2")],
      more: true,
    },
  ]);
  assert.equal(calls.alpha.length, 2);
  assert.equal(calls.beta.length, 2);

  const beforeReopen = await readState(cachePath);
  assert.deepEqual(beforeReopen.counts, {
    [countKey("alpha", DAY_ONE)]: 1,
    [countKey("beta", DAY_ONE)]: 2,
    [countKey("alpha", DAY_TWO)]: 1,
  });
  assert.equal(
    beforeReopen.results[cacheKey("alpha", cachedQuery)].fetchedAt,
    DAY_ONE_START,
  );
  assert.equal(
    beforeReopen.results[cacheKey("beta", cachedQuery)].fetchedAt,
    DAY_ONE_START,
  );
  assert.equal(
    beforeReopen.results[cacheKey("alpha", newQuery)].fetchedAt,
    dayTwoRetryTime,
  );
  assert.equal(
    beforeReopen.results[cacheKey("beta", newQuery)].fetchedAt,
    secondQueryTime,
  );

  // Reopen the backing store with fresh cache and wrapper instances on day two.
  const reopenedCalls = { alpha: [], beta: [] };
  const reopened = openSources(cachePath, clock, reopenedCalls);
  clock.advanceTo(DAY_TWO_MIDNIGHT + 5_000);

  // Repeating the fresh day-one cached query costs nothing for either source.
  const repeatedCached = await searchAllSources(reopened.sources, cachedQuery, {
    timeLimitMs: 1000,
  });
  assert.deepEqual(repeatedCached.skipped, []);
  assert.deepEqual(repeatedCached.found, seeded.found);
  assert.equal(reopenedCalls.alpha.length, 0);
  assert.equal(reopenedCalls.beta.length, 0);

  // Repeating the retried query also serves both entries from disk with no new requests.
  const repeatedNew = await searchAllSources(reopened.sources, newQuery, {
    timeLimitMs: 1000,
  });
  assert.deepEqual(repeatedNew.skipped, []);
  assert.deepEqual(repeatedNew.found, retried.found);
  assert.equal(reopenedCalls.alpha.length, 0);
  assert.equal(reopenedCalls.beta.length, 0);

  const afterCacheHits = await readState(cachePath);
  assert.deepEqual(afterCacheHits.counts, beforeReopen.counts);
  assert.equal(
    afterCacheHits.results[cacheKey("alpha", cachedQuery)].fetchedAt,
    DAY_ONE_START,
  );
  assert.equal(
    afterCacheHits.results[cacheKey("beta", cachedQuery)].fetchedAt,
    DAY_ONE_START,
  );
  assert.equal(
    afterCacheHits.results[cacheKey("alpha", newQuery)].fetchedAt,
    dayTwoRetryTime,
  );
  assert.equal(
    afterCacheHits.results[cacheKey("beta", newQuery)].fetchedAt,
    secondQueryTime,
  );

  // The first new request on day two counts against day two while alpha respects its persisted day-two limit.
  const dayTwoBetaTime = clock.advanceTo(DAY_TWO_MIDNIGHT + 15_000);
  const third = await searchAllSources(reopened.sources, thirdQuery, {
    timeLimitMs: 1000,
  });
  assert.deepEqual(third.skipped, [
    {
      source: "alpha",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: DAY_THREE_MIDNIGHT,
    },
  ]);
  assert.deepEqual(third.found, [
    {
      source: "beta",
      results: [listing("beta", "third-skill-1")],
      more: true,
    },
  ]);
  assert.equal(reopenedCalls.alpha.length, 0);
  assert.equal(reopenedCalls.beta.length, 1);

  const afterThird = await readState(cachePath);
  assert.deepEqual(afterThird.counts, {
    [countKey("alpha", DAY_ONE)]: 1,
    [countKey("beta", DAY_ONE)]: 2,
    [countKey("alpha", DAY_TWO)]: 1,
    [countKey("beta", DAY_TWO)]: 1,
  });
  assert.equal(
    afterThird.results[cacheKey("beta", thirdQuery)].fetchedAt,
    dayTwoBetaTime,
  );
  assert.equal(afterThird.results[cacheKey("alpha", thirdQuery)], undefined);
});

test("retrySkippedSources refuses retrying a source that already succeeded without spending quota", async (t) => {
  const cachePath = join(await sandbox(t), "search-cache.json");
  const clock = createClock(DAY_ONE_START);
  const calls = { alpha: [], beta: [] };
  const session = openSources(cachePath, clock, calls);

  const query = { text: "quota-check", limit: 10, page: 1 };
  const initial = await searchAllSources(session.sources, query, {
    timeLimitMs: 1000,
  });
  assert.deepEqual(initial.skipped, []);
  const before = await readState(cachePath);

  await assert.rejects(
    () =>
      retrySkippedSources(session.sources, query, initial, ["beta"], {
        timeLimitMs: 1000,
      }),
    /selected source must be skipped in previous result/,
  );

  assert.equal(calls.alpha.length, 1);
  assert.equal(calls.beta.length, 1);
  const after = await readState(cachePath);
  assert.deepEqual(after, before);
});
