import test from "node:test";
import assert from "node:assert/strict";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const DAY = "2026-12-30";
const BASE = Date.UTC(2026, 11, 30, 12, 0, 0);
const UTC_RESET = Date.UTC(2026, 11, 31, 0, 0, 0);
const KEEP_MS = 60_000;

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

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function memoryStore() {
  let contents;
  let chain = Promise.resolve();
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
      contents = text;
    },
  };
  return {
    file,
    snapshot() {
      assert.equal(typeof contents, "string", "store should be initialized");
      return JSON.parse(contents);
    },
    counts() {
      return this.snapshot().counts;
    },
    storedFetchedAts() {
      const results = Object.values(this.snapshot().results);
      return new Map(
        results.map((entry) => [
          entry.answer.results[0].variant,
          entry.fetchedAt,
        ]),
      );
    },
  };
}

function countKey(source, day = DAY) {
  return JSON.stringify([source, day]);
}

function listing(source, variant, version) {
  return {
    source,
    name: `${source}-${variant}-v${version}`,
    variant,
    listingUrl: `https://example.test/${source}/${variant}/v${version}`,
    scores: [],
  };
}

function queryFor(owner, page) {
  return {
    text: "overlapping refresh",
    owner,
    limit: 10,
    page,
  };
}

test("slow overlapping query cannot extend older entry when daily budget is exhausted", async () => {
  const store = memoryStore();
  const clock = controlledClock(BASE);
  const source = "overlap-exhausted";
  const policy = { saveToDisk: true, keepMs: KEEP_MS, dailyLimit: 2 };
  const olderQuery = queryFor("owner-alpha", 1);
  const slowQuery = queryFor("owner-beta", 2);
  const requests = [];
  const started = deferred();
  const heldResponse = deferred();

  const initial = createSearchCache({ file: store.file, now: clock.now });
  const olderFirst = await initial.search(
    source,
    olderQuery,
    policy,
    async () => {
      requests.push({ source, variant: "alpha-p1", at: clock.now() });
      return { ok: true, results: [listing(source, "alpha-p1", 1)] };
    },
  );
  assert.deepEqual(olderFirst, {
    ok: true,
    results: [listing(source, "alpha-p1", 1)],
    fetchedAt: BASE,
  });

  // Start the slow owner/page variant shortly after the older entry was cached.
  const slowStartedAt = BASE + 5_000;
  clock.set(slowStartedAt);
  const slowPromise = initial.search(source, slowQuery, policy, async () => {
    requests.push({ source, variant: "beta-p2", at: clock.now() });
    started.resolve();
    return heldResponse.promise;
  });
  await started.promise;

  // Both requests reserve daily quota before the slow response arrives.
  assert.deepEqual(store.counts(), { [countKey(source)]: 2 });
  assert.equal(requests.length, 2);

  // Repeatedly read the older entry while the slow query is still suspended.
  clock.set(BASE + 20_000);
  const hit1 = await initial.search(source, olderQuery, policy, async () => {
    requests.push({ source, variant: "unexpected-hit1", at: clock.now() });
    return { ok: true, results: [] };
  });
  assert.deepEqual(hit1, {
    ok: true,
    results: [listing(source, "alpha-p1", 1)],
    fetchedAt: BASE,
    fromCache: true,
  });

  // Reopen the shared fixture store while the slow request is still in flight.
  const midFlightReopened = createSearchCache({
    file: store.file,
    now: clock.now,
  });
  clock.set(BASE + 40_000);
  const hit2 = await midFlightReopened.search(
    source,
    olderQuery,
    policy,
    async () => {
      requests.push({ source, variant: "unexpected-hit2", at: clock.now() });
      return { ok: true, results: [] };
    },
  );
  assert.deepEqual(hit2, {
    ok: true,
    results: [listing(source, "alpha-p1", 1)],
    fetchedAt: BASE,
    fromCache: true,
  });

  // Resolve the slow request near the end of the older entry's lifetime.
  const slowFinishedAt = BASE + 55_000;
  clock.set(slowFinishedAt);
  heldResponse.resolve({ ok: true, results: [listing(source, "beta-p2", 1)] });
  const slowResult = await slowPromise;
  assert.deepEqual(slowResult, {
    ok: true,
    results: [listing(source, "beta-p2", 1)],
    fetchedAt: slowFinishedAt,
  });

  // Reopen again after completion and verify each entry kept its own fetchedAt.
  const reopened = createSearchCache({ file: store.file, now: clock.now });
  assert.deepEqual(
    store.storedFetchedAts(),
    new Map([
      ["alpha-p1", BASE],
      ["beta-p2", slowFinishedAt],
    ]),
  );

  // One millisecond before the older entry's original expiry it is still valid.
  clock.set(BASE + KEEP_MS - 1);
  const lastHit = await reopened.search(
    source,
    olderQuery,
    policy,
    async () => {
      requests.push({
        source,
        variant: "unexpected-last-hit",
        at: clock.now(),
      });
      return { ok: true, results: [] };
    },
  );
  assert.deepEqual(lastHit, {
    ok: true,
    results: [listing(source, "alpha-p1", 1)],
    fetchedAt: BASE,
    fromCache: true,
  });

  // At the exact original expiry, the slow completion did not renew alpha-p1.
  clock.set(BASE + KEEP_MS);
  const expired = await reopened.search(
    source,
    olderQuery,
    policy,
    async () => {
      requests.push({ source, variant: "unexpected-expired", at: clock.now() });
      return { ok: true, results: [] };
    },
  );
  assert.deepEqual(expired, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${source}`,
    retryAt: UTC_RESET,
  });

  // The slow owner/page variant stays fresh with its own fetchedAt.
  const slowHit = await reopened.search(source, slowQuery, policy, async () => {
    requests.push({ source, variant: "unexpected-slow-hit", at: clock.now() });
    return { ok: true, results: [] };
  });
  assert.deepEqual(slowHit, {
    ok: true,
    results: [listing(source, "beta-p2", 1)],
    fetchedAt: slowFinishedAt,
    fromCache: true,
  });

  // Exact fake requests and persisted daily counts never grow from hits or skips.
  assert.deepEqual(requests, [
    { source, variant: "alpha-p1", at: BASE },
    { source, variant: "beta-p2", at: slowStartedAt },
  ]);
  assert.deepEqual(store.counts(), { [countKey(source)]: 2 });
  assert.deepEqual(
    store.storedFetchedAts(),
    new Map([["beta-p2", slowFinishedAt]]),
  );
});

test("slow overlapping query refreshes older entry on expiry only when budget remains", async () => {
  const store = memoryStore();
  const clock = controlledClock(BASE);
  const source = "overlap-remaining";
  const policy = { saveToDisk: true, keepMs: KEEP_MS, dailyLimit: 3 };
  const olderQuery = queryFor("owner-one", 1);
  const slowQuery = queryFor("owner-two", 3);
  const requests = [];
  const started = deferred();
  const heldResponse = deferred();

  const initial = createSearchCache({ file: store.file, now: clock.now });
  const olderFirst = await initial.search(
    source,
    olderQuery,
    policy,
    async () => {
      requests.push({ source, variant: "one-p1", version: 1, at: clock.now() });
      return { ok: true, results: [listing(source, "one-p1", 1)] };
    },
  );
  assert.equal(olderFirst.fetchedAt, BASE);

  const slowStartedAt = BASE + 4_000;
  clock.set(slowStartedAt);
  const slowPromise = initial.search(source, slowQuery, policy, async () => {
    requests.push({ source, variant: "two-p3", version: 1, at: clock.now() });
    started.resolve();
    return heldResponse.promise;
  });
  await started.promise;

  // Read older entry before and after reopening while slow request is suspended.
  clock.set(BASE + 30_000);
  const warmHit = await initial.search(source, olderQuery, policy, async () => {
    requests.push({ source, variant: "unexpected-warm", at: clock.now() });
    return { ok: true, results: [] };
  });
  assert.equal(warmHit.fromCache, true);
  assert.equal(warmHit.fetchedAt, BASE);

  const midReopened = createSearchCache({ file: store.file, now: clock.now });
  const midHit = await midReopened.search(
    source,
    olderQuery,
    policy,
    async () => {
      requests.push({ source, variant: "unexpected-mid", at: clock.now() });
      return { ok: true, results: [] };
    },
  );
  assert.equal(midHit.fromCache, true);
  assert.equal(midHit.fetchedAt, BASE);

  const slowFinishedAt = BASE + 56_000;
  clock.set(slowFinishedAt);
  heldResponse.resolve({ ok: true, results: [listing(source, "two-p3", 1)] });
  const slowResult = await slowPromise;
  assert.equal(slowResult.fetchedAt, slowFinishedAt);

  // Reopen after completion and check both variants right before expiry.
  const reopened = createSearchCache({ file: store.file, now: clock.now });
  clock.set(BASE + KEEP_MS - 1);
  const stillOlder = await reopened.search(
    source,
    olderQuery,
    policy,
    async () => {
      requests.push({ source, variant: "unexpected-before", at: clock.now() });
      return { ok: true, results: [] };
    },
  );
  assert.equal(stillOlder.fromCache, true);
  assert.equal(stillOlder.fetchedAt, BASE);

  // At original expiry, remaining daily budget allows a fresh request for one-p1.
  const refreshedAt = BASE + KEEP_MS;
  clock.set(refreshedAt);
  const refreshed = await reopened.search(
    source,
    olderQuery,
    policy,
    async () => {
      requests.push({ source, variant: "one-p1", version: 2, at: clock.now() });
      return { ok: true, results: [listing(source, "one-p1", 2)] };
    },
  );
  assert.deepEqual(refreshed, {
    ok: true,
    results: [listing(source, "one-p1", 2)],
    fetchedAt: refreshedAt,
  });

  // Slow query's entry is still cached with its own fetchedAt.
  const slowHit = await reopened.search(source, slowQuery, policy, async () => {
    requests.push({ source, variant: "unexpected-slow", at: clock.now() });
    return { ok: true, results: [] };
  });
  assert.deepEqual(slowHit, {
    ok: true,
    results: [listing(source, "two-p3", 1)],
    fetchedAt: slowFinishedAt,
    fromCache: true,
  });

  // Once the refreshed entry expires, all 3 daily requests are now spent.
  clock.set(refreshedAt + KEEP_MS);
  const exhaustedAfterRefresh = await reopened.search(
    source,
    olderQuery,
    policy,
    async () => {
      requests.push({
        source,
        variant: "unexpected-exhausted",
        at: clock.now(),
      });
      return { ok: true, results: [] };
    },
  );
  assert.deepEqual(exhaustedAfterRefresh, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${source}`,
    retryAt: UTC_RESET,
  });

  assert.deepEqual(requests, [
    { source, variant: "one-p1", version: 1, at: BASE },
    { source, variant: "two-p3", version: 1, at: slowStartedAt },
    { source, variant: "one-p1", version: 2, at: refreshedAt },
  ]);
  assert.deepEqual(store.counts(), { [countKey(source)]: 3 });
});

test("searchAllSources reports source-specific skip details when expired entry is out of budget", async () => {
  const store = memoryStore();
  const clock = controlledClock(BASE);
  const limitedSource = "overlap-limited";
  const controlSource = "control-source";
  const limitedPolicy = { saveToDisk: true, keepMs: KEEP_MS, dailyLimit: 2 };
  const controlPolicy = { saveToDisk: true, keepMs: KEEP_MS, dailyLimit: 2 };
  const olderQuery = queryFor("owner-a", 1);
  const slowQuery = queryFor("owner-b", 2);
  const requests = [];
  const started = deferred();
  const heldResponse = deferred();

  const makeConnector = (source) => ({
    source,
    async search(input) {
      const variant = `${input.owner}-p${input.page}`;
      requests.push({ source, variant, at: clock.now() });
      if (source === limitedSource && variant === "owner-b-p2") {
        started.resolve();
        return heldResponse.promise;
      }
      return {
        ok: true,
        results: [listing(source, variant, 1)],
        more: false,
        dropped: 0,
      };
    },
  });

  const initialCache = createSearchCache({ file: store.file, now: clock.now });
  const initialLimited = createCachedSourceSearch(
    makeConnector(limitedSource),
    initialCache,
    limitedPolicy,
  );

  await initialLimited.search(olderQuery);
  clock.set(BASE + 5_000);
  const slowPromise = initialLimited.search(slowQuery);
  await started.promise;

  // Finish slow query late in the older entry's window.
  const slowFinishedAt = BASE + 55_000;
  clock.set(slowFinishedAt);
  heldResponse.resolve({
    ok: true,
    results: [listing(limitedSource, "owner-b-p2", 1)],
    more: false,
    dropped: 0,
  });
  await slowPromise;

  // Reopen the shared store at the older entry's exact expiry.
  clock.set(BASE + KEEP_MS);
  const reopenedCache = createSearchCache({ file: store.file, now: clock.now });
  const reopenedLimited = createCachedSourceSearch(
    makeConnector(limitedSource),
    reopenedCache,
    limitedPolicy,
  );
  const reopenedControl = createCachedSourceSearch(
    makeConnector(controlSource),
    reopenedCache,
    controlPolicy,
  );

  // Older variant is skipped with source-specific details while control succeeds.
  const olderCombined = await searchAllSources(
    [reopenedLimited, reopenedControl],
    olderQuery,
    { timeLimitMs: 1_000 },
  );
  assert.deepEqual(olderCombined.found, [
    {
      source: controlSource,
      results: [listing(controlSource, "owner-a-p1", 1)],
      more: false,
    },
  ]);
  assert.deepEqual(olderCombined.skipped, [
    {
      source: limitedSource,
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: UTC_RESET,
    },
  ]);

  // The slow owner/page variant for the same source is still served from cache.
  const slowCombined = await searchAllSources([reopenedLimited], slowQuery, {
    timeLimitMs: 1_000,
  });
  assert.deepEqual(slowCombined, {
    found: [
      {
        source: limitedSource,
        results: [listing(limitedSource, "owner-b-p2", 1)],
        more: false,
      },
    ],
    skipped: [],
  });

  assert.deepEqual(requests, [
    { source: limitedSource, variant: "owner-a-p1", at: BASE },
    { source: limitedSource, variant: "owner-b-p2", at: BASE + 5_000 },
    { source: controlSource, variant: "owner-a-p1", at: BASE + KEEP_MS },
  ]);
  assert.deepEqual(store.counts(), {
    [countKey(limitedSource)]: 2,
    [countKey(controlSource)]: 1,
  });
});
