import test from "node:test";
import assert from "node:assert/strict";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

function memoryStore() {
  let contents;
  return {
    async read() {
      return contents;
    },
    async replace(text) {
      contents = text;
    },
    inspect() {
      return contents;
    },
  };
}

function listing(source, name) {
  return {
    source,
    name,
    listingUrl: `https://example.test/${source}/${name}`,
    scores: [],
  };
}

test("an empty successful page ages out into listings with accurate request accounting", async () => {
  const source = "fixture-source";
  const otherSource = "spare-source";
  const start = Date.UTC(2026, 0, 1, 23, 59, 45);
  const nextDay = Date.UTC(2026, 0, 2);
  let now = start;
  const calls = [];
  const store = memoryStore();
  const openCache = () => createSearchCache({ file: store, now: () => now });
  const pagePolicy = { saveToDisk: true, keepMs: 10_000, dailyLimit: 4 };
  const freshPolicy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 4 };
  const sparePolicy = { saveToDisk: true, keepMs: 10_000, dailyLimit: 2 };

  const pageOne = { text: "tools", owner: "alpha", limit: 5, page: 1 };
  const pageTwo = { ...pageOne, page: 2 };
  const otherOwner = { ...pageOne, owner: "beta", page: 1 };
  const uncached = { text: "uncached", owner: "alpha", limit: 5, page: 1 };
  const afterDayChange = {
    text: "next-day",
    owner: "alpha",
    limit: 5,
    page: 1,
  };

  let nextPageOneReply = () => ({ ok: true, results: [], more: false });
  const connector = {
    source,
    async search(input) {
      calls.push({ source, input: { ...input }, at: now });
      if (input.owner === "beta") {
        return {
          ok: true,
          results: [listing(source, "beta-owner")],
          more: false,
        };
      }
      if (input.page === 2) {
        return {
          ok: true,
          results: [listing(source, "page-two")],
          more: false,
        };
      }
      if (input.text === "next-day") {
        return {
          ok: true,
          results: [listing(source, "new-day")],
          more: false,
        };
      }
      return nextPageOneReply();
    },
  };

  const spareConnector = {
    source: otherSource,
    async search(input) {
      calls.push({ source: otherSource, input: { ...input }, at: now });
      return {
        ok: true,
        results: [listing(otherSource, "spare-result")],
        more: false,
      };
    },
  };

  const ask = (cache, input, policy) =>
    cache.search(source, input, policy, () => connector.search(input));

  let cache = openCache();
  const initialEmpty = await ask(cache, pageOne, pagePolicy);
  assert.deepEqual(initialEmpty.results, []);
  assert.equal(initialEmpty.fetchedAt, start);
  assert.equal(initialEmpty.fromCache, undefined);
  assert.ok(store.inspect().includes('"results":[]'));

  const initialPageTwo = await ask(cache, pageTwo, freshPolicy);
  const initialOtherOwner = await ask(cache, otherOwner, freshPolicy);
  assert.deepEqual(initialPageTwo.results, [listing(source, "page-two")]);
  assert.deepEqual(initialOtherOwner.results, [listing(source, "beta-owner")]);
  assert.equal(calls.length, 3);

  // Reopen before expiry: empty page and sibling owner/page all hit cache.
  now = start + 9_999;
  cache = openCache();
  const cachedEmpty = await ask(cache, pageOne, pagePolicy);
  assert.deepEqual(cachedEmpty.results, []);
  assert.equal(cachedEmpty.fromCache, true);
  assert.equal(cachedEmpty.fetchedAt, start);

  const cachedPageTwo = await ask(cache, pageTwo, freshPolicy);
  const cachedOtherOwner = await ask(cache, otherOwner, freshPolicy);
  assert.deepEqual(cachedPageTwo.results, [listing(source, "page-two")]);
  assert.equal(cachedPageTwo.fromCache, true);
  assert.deepEqual(cachedOtherOwner.results, [listing(source, "beta-owner")]);
  assert.equal(cachedOtherOwner.fromCache, true);

  const cachedAdapter = createCachedSourceSearch(connector, cache, pagePolicy);
  const adaptedEmptyHit = await cachedAdapter.search(pageOne);
  assert.deepEqual(adaptedEmptyHit, { ok: true, results: [], more: false });
  assert.equal(calls.length, 3);

  // Repeat at exact expiry: connector refreshes with listings and spends slot 4 of 4.
  now = start + pagePolicy.keepMs;
  const refreshedAt = now + 1_000;
  nextPageOneReply = () => {
    now = refreshedAt;
    return {
      ok: true,
      results: [listing(source, "refreshed-listing")],
      more: false,
    };
  };
  const refreshed = await ask(cache, pageOne, pagePolicy);
  assert.deepEqual(refreshed.results, [listing(source, "refreshed-listing")]);
  assert.equal(refreshed.fetchedAt, refreshedAt);
  assert.equal(refreshed.fromCache, undefined);
  assert.equal(calls.length, 4);

  // Daily allowance exhausted: uncached query is skipped with the affected source named.
  const exhausted = await ask(cache, uncached, pagePolicy);
  assert.equal(exhausted.ok, false);
  assert.equal(exhausted.kind, "limit-reached");
  assert.equal(exhausted.retryAt, nextDay);
  assert.ok(exhausted.message.includes(source));

  const parallel = await searchAllSources(
    [
      createCachedSourceSearch(connector, cache, pagePolicy),
      createCachedSourceSearch(spareConnector, cache, sparePolicy),
    ],
    uncached,
    { timeLimitMs: 1_000 },
  );
  assert.deepEqual(
    parallel.skipped.map(({ source: name, reason, retryAt }) => ({
      source: name,
      reason,
      retryAt,
    })),
    [{ source, reason: "limit-reached", retryAt: nextDay }],
  );
  assert.deepEqual(parallel.found, [
    {
      source: otherSource,
      results: [listing(otherSource, "spare-result")],
      more: false,
    },
  ]);
  assert.equal(calls.length, 5);

  // Fresh refreshed result remains served from cache even while daily allowance is full.
  const cachedAfterExhaust = await ask(cache, pageOne, pagePolicy);
  assert.deepEqual(cachedAfterExhaust.results, [
    listing(source, "refreshed-listing"),
  ]);
  assert.equal(cachedAfterExhaust.fromCache, true);
  assert.equal(cachedAfterExhaust.fetchedAt, refreshedAt);
  assert.equal(calls.length, 5);

  // Sibling page and owner remain isolated and fresh.
  const stillPageTwo = await ask(cache, pageTwo, freshPolicy);
  const stillOtherOwner = await ask(cache, otherOwner, freshPolicy);
  assert.deepEqual(stillPageTwo.results, [listing(source, "page-two")]);
  assert.deepEqual(stillOtherOwner.results, [listing(source, "beta-owner")]);
  assert.equal(calls.length, 5);

  // Day change: refreshed result survives reopen without a request; allowance resets.
  now = nextDay;
  cache = openCache();
  const carried = await ask(cache, pageOne, pagePolicy);
  assert.deepEqual(carried.results, [listing(source, "refreshed-listing")]);
  assert.equal(carried.fromCache, true);
  assert.equal(carried.fetchedAt, refreshedAt);
  assert.equal(calls.length, 5);

  const nextDaySearch = await ask(cache, afterDayChange, pagePolicy);
  assert.deepEqual(nextDaySearch.results, [listing(source, "new-day")]);
  assert.equal(nextDaySearch.fetchedAt, nextDay);
  assert.equal(calls.length, 6);

  // Once the refreshed entry reaches its own expiry on the new day, it refreshes again.
  now = refreshedAt + pagePolicy.keepMs;
  nextPageOneReply = () => ({
    ok: true,
    results: [listing(source, "second-refresh")],
    more: false,
  });
  const secondRefresh = await ask(cache, pageOne, pagePolicy);
  assert.deepEqual(secondRefresh.results, [listing(source, "second-refresh")]);
  assert.equal(secondRefresh.fetchedAt, now);
  assert.equal(calls.length, 7);
});

test("a failed refresh after expiry is never cached as a successful empty page", async () => {
  const source = "fixture-source";
  let now = Date.UTC(2026, 0, 1, 12);
  let calls = 0;
  let mode = "empty";
  const store = memoryStore();
  const openCache = () => createSearchCache({ file: store, now: () => now });
  const policy = { saveToDisk: true, keepMs: 10_000, dailyLimit: 5 };
  const input = { text: "failure-check", owner: "alpha", limit: 5, page: 1 };

  const connector = {
    source,
    async search() {
      calls++;
      if (mode === "empty") return { ok: true, results: [], more: false };
      if (mode === "offline") {
        return { ok: false, kind: "offline", message: "source unavailable" };
      }
      return {
        ok: true,
        results: [listing(source, "recovered-listing")],
        more: false,
      };
    },
  };

  let cache = openCache();
  const first = await cache.search(source, input, policy, () =>
    connector.search(),
  );
  assert.deepEqual(first.results, []);
  assert.equal(calls, 1);

  // Hit before expiry saves a request.
  now += policy.keepMs - 1;
  const hit = await cache.search(source, input, policy, () =>
    connector.search(),
  );
  assert.deepEqual(hit.results, []);
  assert.equal(hit.fromCache, true);
  assert.equal(calls, 1);

  // Expire the empty page and fail the refresh.
  now += 1;
  mode = "offline";
  const failed = await cache.search(source, input, policy, () =>
    connector.search(),
  );
  assert.equal(failed.ok, false);
  assert.equal(failed.kind, "offline");
  assert.equal(calls, 2);

  // Parallel search reports the skipped source and reason instead of an empty hit.
  const parallel = await searchAllSources(
    [createCachedSourceSearch(connector, cache, policy)],
    input,
    { timeLimitMs: 1_000 },
  );
  assert.deepEqual(parallel.found, []);
  assert.deepEqual(
    parallel.skipped.map(({ source: name, reason }) => ({
      source: name,
      reason,
    })),
    [{ source, reason: "offline" }],
  );
  assert.equal(calls, 3);

  // Reopen: the failed refresh was not persisted as a cached empty page.
  cache = openCache();
  const savedState = JSON.parse(store.inspect());
  assert.deepEqual(savedState.results, {});

  mode = "listings";
  const recovered = await cache.search(source, input, policy, () =>
    connector.search(),
  );
  assert.deepEqual(recovered.results, [listing(source, "recovered-listing")]);
  assert.equal(recovered.fetchedAt, now);
  assert.equal(recovered.fromCache, undefined);
  assert.equal(calls, 4);

  const cachedRecovered = await cache.search(source, input, policy, () =>
    connector.search(),
  );
  assert.deepEqual(cachedRecovered.results, [
    listing(source, "recovered-listing"),
  ]);
  assert.equal(cachedRecovered.fromCache, true);
  assert.equal(calls, 4);
});
