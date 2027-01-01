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

async function sandbox(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "cache-staggered-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

const query = {
  text: "shared query",
  owner: "example-org",
  limit: 10,
  page: 1,
};

function listing(source, version) {
  return {
    source,
    name: `${source}-item-v${version}`,
    listingUrl: `https://example.test/${source}/v${version}`,
    scores: [],
  };
}

function makeRecorder(getNow) {
  const requests = [];
  const counts = new Map();
  const ask = (source) => async () => {
    const version = (counts.get(source) ?? 0) + 1;
    counts.set(source, version);
    const at = getNow();
    requests.push({ source, at, version });
    return {
      ok: true,
      results: [listing(source, version)],
    };
  };
  return { requests, ask };
}

test("reopened cache enforces staggered expiries and named limits per source", async (t) => {
  const dir = await sandbox(t);
  const cachePath = join(dir, "search-cache.json");
  const base = Date.UTC(2026, 11, 30, 10, 0, 0);
  const utcReset = Date.UTC(2026, 11, 31, 0, 0, 0);
  let now = base;

  const policies = {
    "source-short": { saveToDisk: true, keepMs: 30_000, dailyLimit: 1 },
    "source-medium": { saveToDisk: true, keepMs: 60_000, dailyLimit: 3 },
    "source-long": { saveToDisk: true, keepMs: 90_000, dailyLimit: 2 },
  };
  const { requests, ask } = makeRecorder(() => now);

  // Populate three sources at staggered fake times.
  const initial = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: () => now,
  });

  const tShort = base;
  const firstShort = await initial.search(
    "source-short",
    query,
    policies["source-short"],
    ask("source-short"),
  );
  assert.deepEqual(firstShort, {
    ok: true,
    results: [listing("source-short", 1)],
    fetchedAt: tShort,
  });

  now = base + 10_000;
  const tMedium = now;
  const firstMedium = await initial.search(
    "source-medium",
    query,
    policies["source-medium"],
    ask("source-medium"),
  );
  assert.deepEqual(firstMedium, {
    ok: true,
    results: [listing("source-medium", 1)],
    fetchedAt: tMedium,
  });

  now = base + 20_000;
  const tLong = now;
  const firstLong = await initial.search(
    "source-long",
    query,
    policies["source-long"],
    ask("source-long"),
  );
  assert.deepEqual(firstLong, {
    ok: true,
    results: [listing("source-long", 1)],
    fetchedAt: tLong,
  });

  assert.deepEqual(requests, [
    { source: "source-short", at: tShort, version: 1 },
    { source: "source-medium", at: tMedium, version: 1 },
    { source: "source-long", at: tLong, version: 1 },
  ]);

  // Reopen the temporary cache while all three entries are still fresh.
  // source-short's daily budget is already exhausted, yet its cached entry is served.
  now = base + 25_000;
  const reopened = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: () => now,
  });
  const warmShort = await reopened.search(
    "source-short",
    query,
    policies["source-short"],
    ask("source-short"),
  );
  const warmMedium = await reopened.search(
    "source-medium",
    query,
    policies["source-medium"],
    ask("source-medium"),
  );
  const warmLong = await reopened.search(
    "source-long",
    query,
    policies["source-long"],
    ask("source-long"),
  );

  assert.deepEqual(warmShort, {
    ok: true,
    results: [listing("source-short", 1)],
    fetchedAt: tShort,
    fromCache: true,
  });
  assert.deepEqual(warmMedium, {
    ok: true,
    results: [listing("source-medium", 1)],
    fetchedAt: tMedium,
    fromCache: true,
  });
  assert.deepEqual(warmLong, {
    ok: true,
    results: [listing("source-long", 1)],
    fetchedAt: tLong,
    fromCache: true,
  });
  assert.equal(requests.length, 3);

  // Step 1: source-short expires at tShort + 30_000 while budget is exhausted.
  now = tShort + policies["source-short"].keepMs;
  const expiredShort = await reopened.search(
    "source-short",
    query,
    policies["source-short"],
    ask("source-short"),
  );
  const stillMedium1 = await reopened.search(
    "source-medium",
    query,
    policies["source-medium"],
    ask("source-medium"),
  );
  const stillLong1 = await reopened.search(
    "source-long",
    query,
    policies["source-long"],
    ask("source-long"),
  );

  assert.deepEqual(expiredShort, {
    ok: false,
    kind: "limit-reached",
    message: "Daily search limit reached for source-short",
    retryAt: utcReset,
  });
  assert.deepEqual(stillMedium1, warmMedium);
  assert.deepEqual(stillLong1, warmLong);
  assert.equal(requests.length, 3);

  // Step 2: source-medium expires at tMedium + 60_000 and refreshes.
  now = tMedium + policies["source-medium"].keepMs;
  const tMediumV2 = now;
  const blockedShort2 = await reopened.search(
    "source-short",
    query,
    policies["source-short"],
    ask("source-short"),
  );
  const refreshedMedium = await reopened.search(
    "source-medium",
    query,
    policies["source-medium"],
    ask("source-medium"),
  );
  const stillLong2 = await reopened.search(
    "source-long",
    query,
    policies["source-long"],
    ask("source-long"),
  );

  assert.deepEqual(blockedShort2, {
    ok: false,
    kind: "limit-reached",
    message: "Daily search limit reached for source-short",
    retryAt: utcReset,
  });
  assert.deepEqual(refreshedMedium, {
    ok: true,
    results: [listing("source-medium", 2)],
    fetchedAt: tMediumV2,
  });
  assert.deepEqual(stillLong2, warmLong);
  assert.deepEqual(requests.slice(3), [
    { source: "source-medium", at: tMediumV2, version: 2 },
  ]);

  // Step 3: source-long expires at tLong + 90_000 and refreshes.
  now = tLong + policies["source-long"].keepMs;
  const tLongV2 = now;
  const blockedShort3 = await reopened.search(
    "source-short",
    query,
    policies["source-short"],
    ask("source-short"),
  );
  const stillMedium2 = await reopened.search(
    "source-medium",
    query,
    policies["source-medium"],
    ask("source-medium"),
  );
  const refreshedLong = await reopened.search(
    "source-long",
    query,
    policies["source-long"],
    ask("source-long"),
  );

  assert.deepEqual(blockedShort3, {
    ok: false,
    kind: "limit-reached",
    message: "Daily search limit reached for source-short",
    retryAt: utcReset,
  });
  assert.deepEqual(stillMedium2, {
    ok: true,
    results: [listing("source-medium", 2)],
    fetchedAt: tMediumV2,
    fromCache: true,
  });
  assert.deepEqual(refreshedLong, {
    ok: true,
    results: [listing("source-long", 2)],
    fetchedAt: tLongV2,
  });
  assert.deepEqual(requests, [
    { source: "source-short", at: tShort, version: 1 },
    { source: "source-medium", at: tMedium, version: 1 },
    { source: "source-long", at: tLong, version: 1 },
    { source: "source-medium", at: tMediumV2, version: 2 },
    { source: "source-long", at: tLongV2, version: 2 },
  ]);

  // Persisted state holds only the two refreshed entries and exact daily counts.
  const persisted = JSON.parse(await readFile(cachePath, "utf8"));
  assert.equal(Object.keys(persisted.results).length, 2);
  const storedBySource = new Map(
    Object.values(persisted.results).map((entry) => [
      entry.answer.results[0].source,
      entry,
    ]),
  );
  assert.equal(storedBySource.has("source-short"), false);
  assert.equal(storedBySource.get("source-medium")?.fetchedAt, tMediumV2);
  assert.equal(storedBySource.get("source-long")?.fetchedAt, tLongV2);
  assert.deepEqual(persisted.counts, {
    [JSON.stringify(["source-short", "2026-12-30"])]: 1,
    [JSON.stringify(["source-medium", "2026-12-30"])]: 2,
    [JSON.stringify(["source-long", "2026-12-30"])]: 2,
  });
});

test("refreshing a refreshable source never extends an exhausted source lifetime", async (t) => {
  const dir = await sandbox(t);
  const cachePath = join(dir, "lifetime-cache.json");
  const base = Date.UTC(2026, 11, 30, 12, 0, 0);
  const utcReset = Date.UTC(2026, 11, 31, 0, 0, 0);
  let now = base;

  const exhaustedPolicy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 1 };
  const refreshablePolicy = { saveToDisk: true, keepMs: 20_000, dailyLimit: 5 };
  const { requests, ask } = makeRecorder(() => now);

  const initial = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: () => now,
  });

  // Populate exhausted source first (expires at base + 60_000).
  await initial.search(
    "exhausted-source",
    query,
    exhaustedPolicy,
    ask("exhausted-source"),
  );
  now = base + 5_000;
  await initial.search(
    "refreshable-source",
    query,
    refreshablePolicy,
    ask("refreshable-source"),
  );

  // Reopen cache and trigger two refreshes of refreshable-source before
  // exhausted-source's original expiry at base + 60_000.
  const reopened = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: () => now,
  });

  now = base + 25_000;
  const r1 = await reopened.search(
    "refreshable-source",
    query,
    refreshablePolicy,
    ask("refreshable-source"),
  );
  assert.equal(r1.fetchedAt, base + 25_000);
  assert.equal(r1.fromCache, undefined);

  now = base + 45_000;
  const r2 = await reopened.search(
    "refreshable-source",
    query,
    refreshablePolicy,
    ask("refreshable-source"),
  );
  assert.equal(r2.fetchedAt, base + 45_000);
  assert.equal(r2.fromCache, undefined);

  // One millisecond before original expiry, exhausted-source still serves its
  // original answer with its unchanged fetchedAt timestamp.
  now = base + 59_999;
  const justBeforeExpiry = await reopened.search(
    "exhausted-source",
    query,
    exhaustedPolicy,
    ask("exhausted-source"),
  );
  assert.deepEqual(justBeforeExpiry, {
    ok: true,
    results: [listing("exhausted-source", 1)],
    fetchedAt: base,
    fromCache: true,
  });

  // At the exact original expiry, exhausted-source expires and fails with a
  // named limit error; refreshing refreshable-source never extended its window.
  now = base + 60_000;
  const atOriginalExpiry = await reopened.search(
    "exhausted-source",
    query,
    exhaustedPolicy,
    ask("exhausted-source"),
  );
  assert.deepEqual(atOriginalExpiry, {
    ok: false,
    kind: "limit-reached",
    message: "Daily search limit reached for exhausted-source",
    retryAt: utcReset,
  });

  // refreshable-source remains cached from its base + 45_000 refresh.
  const refreshableStillWarm = await reopened.search(
    "refreshable-source",
    query,
    refreshablePolicy,
    ask("refreshable-source"),
  );
  assert.deepEqual(refreshableStillWarm, {
    ok: true,
    results: [listing("refreshable-source", 3)],
    fetchedAt: base + 45_000,
    fromCache: true,
  });

  assert.deepEqual(requests, [
    { source: "exhausted-source", at: base, version: 1 },
    { source: "refreshable-source", at: base + 5_000, version: 1 },
    { source: "refreshable-source", at: base + 25_000, version: 2 },
    { source: "refreshable-source", at: base + 45_000, version: 3 },
  ]);
});

test("searchAllSources names exhausted source while returning cached and refreshed sources", async (t) => {
  const dir = await sandbox(t);
  const cachePath = join(dir, "parallel-cache.json");
  const base = Date.UTC(2026, 11, 30, 15, 0, 0);
  const utcReset = Date.UTC(2026, 11, 31, 0, 0, 0);
  let now = base;

  const policies = {
    "alpha-limited": { saveToDisk: true, keepMs: 30_000, dailyLimit: 1 },
    "beta-refresh": { saveToDisk: true, keepMs: 50_000, dailyLimit: 3 },
    "gamma-long": { saveToDisk: true, keepMs: 90_000, dailyLimit: 3 },
  };
  const { requests, ask } = makeRecorder(() => now);
  const makeConnector = (source) => ({
    source,
    search: async () => {
      const answer = await ask(source)();
      return { ...answer, more: false, dropped: 0 };
    },
  });

  const initialCache = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: () => now,
  });
  const initialSources = Object.entries(policies).map(([source, policy]) =>
    createCachedSourceSearch(makeConnector(source), initialCache, policy),
  );

  // Stagger initial fetches through each cached adapter.
  await initialSources[0].search(query);
  now = base + 10_000;
  await initialSources[1].search(query);
  now = base + 20_000;
  await initialSources[2].search(query);
  assert.equal(requests.length, 3);

  // Reopen cache after alpha-limited expires (base + 30_000) and beta-refresh
  // expires (base + 60_000), while gamma-long is still valid until base + 110_000.
  now = base + 60_000;
  const reopenedCache = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: () => now,
  });
  const reopenedSources = Object.entries(policies).map(([source, policy]) =>
    createCachedSourceSearch(makeConnector(source), reopenedCache, policy),
  );

  // Simulate slow serialized disk I/O without advancing the cache's UTC clock.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = searchAllSources(reopenedSources, query, {
    timeLimitMs: 30_000,
  });
  t.mock.timers.tick(1_001);
  const combined = await pending;
  t.mock.timers.reset();

  assert.deepEqual(
    combined.found.map(({ source, results }) => ({
      source,
      name: results[0].name,
    })),
    [
      { source: "beta-refresh", name: "beta-refresh-item-v2" },
      { source: "gamma-long", name: "gamma-long-item-v1" },
    ],
  );
  assert.deepEqual(combined.skipped, [
    {
      source: "alpha-limited",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: utcReset,
    },
  ]);
  assert.deepEqual(requests, [
    { source: "alpha-limited", at: base, version: 1 },
    { source: "beta-refresh", at: base + 10_000, version: 1 },
    { source: "gamma-long", at: base + 20_000, version: 1 },
    { source: "beta-refresh", at: base + 60_000, version: 2 },
  ]);
});
