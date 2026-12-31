import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { summarizeCacheResultAges } from "../packages/core/src/cache-result-age-summary.ts";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

async function sandbox(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "cache-page-age-after-query-eviction-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("interleaved queries keep truthful page ages after clear and reopen under limited allowance", async (t) => {
  const cachePath = join(await sandbox(t), "cache.json");
  const source = "synthetic-source";
  const dayStart = Date.UTC(2026, 11, 30, 10, 0, 0);
  const nextMidnight = Date.UTC(2026, 11, 31, 0, 0, 0);
  const keepMs = 60 * 60 * 1000;
  // Synthetic daily limit: 4 initial fetches before clear, 2 remaining after reopen.
  const policy = { saveToDisk: true, keepMs, dailyLimit: 6 };

  let now = dayStart;
  const ledger = [];
  const openCache = () =>
    createSearchCache({ file: nodeCacheFile(cachePath), now: () => now });
  const ask = (query, page, results) => async () => {
    const entry = { id: ledger.length + 1, query, page, at: now };
    ledger.push(entry);
    return { ok: true, results };
  };

  const initial = openCache();

  // Interleave two queries with overlapping page numbers (1 and 2), including an empty answer.
  const alphaP1FirstAt = now;
  const alphaP1First = await initial.search(
    source,
    { text: "alpha", page: 1 },
    policy,
    ask("alpha", 1, ["alpha-1-v1"]),
  );

  now += 10_000;
  const betaP1FirstAt = now;
  const betaP1First = await initial.search(
    source,
    { text: "beta", page: 1 },
    policy,
    ask("beta", 1, ["beta-1-v1"]),
  );

  now += 10_000;
  const alphaP2FirstAt = now;
  const alphaP2First = await initial.search(
    source,
    { text: "alpha", page: 2 },
    policy,
    ask("alpha", 2, []),
  );

  now += 10_000;
  const betaP2FirstAt = now;
  const betaP2First = await initial.search(
    source,
    { text: "beta", page: 2 },
    policy,
    ask("beta", 2, ["beta-2-v1"]),
  );

  assert.equal(ledger.length, 4);
  assert.deepEqual(alphaP1First, {
    ok: true,
    results: ["alpha-1-v1"],
    fetchedAt: alphaP1FirstAt,
  });
  assert.deepEqual(betaP1First, {
    ok: true,
    results: ["beta-1-v1"],
    fetchedAt: betaP1FirstAt,
  });
  assert.deepEqual(alphaP2First, {
    ok: true,
    results: [],
    fetchedAt: alphaP2FirstAt,
  });
  assert.deepEqual(betaP2First, {
    ok: true,
    results: ["beta-2-v1"],
    fetchedAt: betaP2FirstAt,
  });

  // Confirm hits before clear retain their original fetch times without new requests.
  now += 15_000;
  const alphaP1Hit = await initial.search(
    source,
    { text: "alpha", page: 1 },
    policy,
    ask("alpha", 1, ["unexpected-hit"]),
  );
  const alphaP2Hit = await initial.search(
    source,
    { text: "alpha", page: 2 },
    policy,
    ask("alpha", 2, ["unexpected-hit"]),
  );
  const betaP1Hit = await initial.search(
    source,
    { text: "beta", page: 1 },
    policy,
    ask("beta", 1, ["unexpected-hit"]),
  );
  assert.equal(ledger.length, 4);

  const beforeClearSummary = summarizeCacheResultAges(
    [
      { source, page: 1, answer: alphaP1Hit },
      { source, page: 2, answer: alphaP2Hit },
      { source, page: 1, answer: betaP1Hit },
      { source, page: 2, answer: betaP2First },
    ],
    now,
  );
  assert.deepEqual(beforeClearSummary.pages, [
    {
      source,
      page: 1,
      outcome: "success",
      empty: false,
      fromCache: true,
      fetchedAt: ledger[0].at,
      ageMs: now - ledger[0].at,
    },
    {
      source,
      page: 2,
      outcome: "success",
      empty: true,
      fromCache: true,
      fetchedAt: ledger[2].at,
      ageMs: now - ledger[2].at,
    },
    {
      source,
      page: 1,
      outcome: "success",
      empty: false,
      fromCache: true,
      fetchedAt: ledger[1].at,
      ageMs: now - ledger[1].at,
    },
    {
      source,
      page: 2,
      outcome: "success",
      empty: false,
      fromCache: false,
      fetchedAt: ledger[3].at,
      ageMs: now - ledger[3].at,
    },
  ]);
  assert.deepEqual(beforeClearSummary.sources, [
    {
      source,
      pageCount: 4,
      successfulCount: 4,
      emptyCount: 1,
      skippedCount: 0,
      oldestFetchedAt: alphaP1FirstAt,
      newestFetchedAt: betaP2FirstAt,
      ageMs: now - alphaP1FirstAt,
    },
  ]);

  // Exercise the supported cache clear operation between reads, then reopen storage.
  now += 20_000;
  await initial.clear();
  const reopened = openCache();

  // Only 2 daily requests remain: alpha page 1 and alpha page 2 (empty) refetch;
  // beta pages 1 and 2 must be skipped without inheriting evicted timestamps.
  now += 5_000;
  const alphaP1RefetchAt = now;
  const alphaP1Refetch = await reopened.search(
    source,
    { text: "alpha", page: 1 },
    policy,
    ask("alpha", 1, ["alpha-1-v2"]),
  );

  now += 10_000;
  const alphaP2RefetchAt = now;
  const alphaP2Refetch = await reopened.search(
    source,
    { text: "alpha", page: 2 },
    policy,
    ask("alpha", 2, []),
  );

  now += 10_000;
  const betaP1Skipped = await reopened.search(
    source,
    { text: "beta", page: 1 },
    policy,
    ask("beta", 1, ["unexpected-beta-1"]),
  );
  const betaP2Skipped = await reopened.search(
    source,
    { text: "beta", page: 2 },
    policy,
    ask("beta", 2, ["unexpected-beta-2"]),
  );

  assert.equal(ledger.length, 6);
  assert.notEqual(alphaP1Refetch.fetchedAt, alphaP1FirstAt);
  assert.notEqual(alphaP2Refetch.fetchedAt, alphaP2FirstAt);
  assert.deepEqual(alphaP1Refetch, {
    ok: true,
    results: ["alpha-1-v2"],
    fetchedAt: alphaP1RefetchAt,
  });
  assert.deepEqual(alphaP2Refetch, {
    ok: true,
    results: [],
    fetchedAt: alphaP2RefetchAt,
  });
  assert.equal(betaP1Skipped.ok, false);
  assert.equal(betaP1Skipped.kind, "limit-reached");
  assert.equal(betaP1Skipped.retryAt, nextMidnight);
  assert.equal(betaP2Skipped.ok, false);
  assert.equal(betaP2Skipped.kind, "limit-reached");
  assert.equal(betaP2Skipped.retryAt, nextMidnight);

  const afterReopenSummary = summarizeCacheResultAges(
    [
      { source, page: 1, answer: alphaP1Refetch },
      { source, page: 2, answer: alphaP2Refetch },
      { source, page: 1, answer: betaP1Skipped },
      { source, page: 2, answer: betaP2Skipped },
    ],
    now,
  );
  assert.deepEqual(afterReopenSummary.pages, [
    {
      source,
      page: 1,
      outcome: "success",
      empty: false,
      fromCache: false,
      fetchedAt: ledger[4].at,
      ageMs: now - ledger[4].at,
    },
    {
      source,
      page: 2,
      outcome: "success",
      empty: true,
      fromCache: false,
      fetchedAt: ledger[5].at,
      ageMs: now - ledger[5].at,
    },
    {
      source,
      page: 1,
      outcome: "skipped",
      empty: false,
      fromCache: false,
      fetchedAt: null,
      ageMs: null,
      retryAt: nextMidnight,
    },
    {
      source,
      page: 2,
      outcome: "skipped",
      empty: false,
      fromCache: false,
      fetchedAt: null,
      ageMs: null,
      retryAt: nextMidnight,
    },
  ]);
  assert.deepEqual(afterReopenSummary.sources, [
    {
      source,
      pageCount: 4,
      successfulCount: 2,
      emptyCount: 1,
      skippedCount: 2,
      oldestFetchedAt: alphaP1RefetchAt,
      newestFetchedAt: alphaP2RefetchAt,
      ageMs: now - alphaP1RefetchAt,
    },
  ]);

  // Subsequent reads while daily limit is exhausted serve the new hits with their
  // new fetch times and keep the skipped pages timestamp-free.
  now += 30_000;
  const alphaP1NewHit = await reopened.search(
    source,
    { text: "alpha", page: 1 },
    policy,
    ask("alpha", 1, ["unexpected-again"]),
  );
  const alphaP2NewHit = await reopened.search(
    source,
    { text: "alpha", page: 2 },
    policy,
    ask("alpha", 2, ["unexpected-again"]),
  );
  const betaP1StillSkipped = await reopened.search(
    source,
    { text: "beta", page: 1 },
    policy,
    ask("beta", 1, ["unexpected-again"]),
  );
  assert.equal(ledger.length, 6);

  const followUpSummary = summarizeCacheResultAges(
    [
      { source, page: 1, answer: alphaP1NewHit },
      { source, page: 2, answer: alphaP2NewHit },
      { source, page: 1, answer: betaP1StillSkipped },
    ],
    now,
  );
  assert.deepEqual(followUpSummary.pages, [
    {
      source,
      page: 1,
      outcome: "success",
      empty: false,
      fromCache: true,
      fetchedAt: alphaP1RefetchAt,
      ageMs: now - alphaP1RefetchAt,
    },
    {
      source,
      page: 2,
      outcome: "success",
      empty: true,
      fromCache: true,
      fetchedAt: alphaP2RefetchAt,
      ageMs: now - alphaP2RefetchAt,
    },
    {
      source,
      page: 1,
      outcome: "skipped",
      empty: false,
      fromCache: false,
      fetchedAt: null,
      ageMs: null,
      retryAt: nextMidnight,
    },
  ]);
  assert.deepEqual(ledger, [
    { id: 1, query: "alpha", page: 1, at: alphaP1FirstAt },
    { id: 2, query: "beta", page: 1, at: betaP1FirstAt },
    { id: 3, query: "alpha", page: 2, at: alphaP2FirstAt },
    { id: 4, query: "beta", page: 2, at: betaP2FirstAt },
    { id: 5, query: "alpha", page: 1, at: alphaP1RefetchAt },
    { id: 6, query: "alpha", page: 2, at: alphaP2RefetchAt },
  ]);
});

test("caller distinguishes original empty fetch from post-clear empty fetch on an existing handle", async (t) => {
  const cachePath = join(await sandbox(t), "cache.json");
  const source = "synthetic-source";
  const policy = { saveToDisk: true, keepMs: 60 * 60 * 1000, dailyLimit: 3 };
  let now = Date.UTC(2026, 11, 30, 12, 0, 0);
  const ledger = [];
  const ask = (query, page, results) => async () => {
    ledger.push({ query, page, at: now });
    return { ok: true, results };
  };

  const writer = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: () => now,
  });
  const reader = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: () => now,
  });

  const firstAt = now;
  const firstEmpty = await writer.search(
    source,
    { text: "shared", page: 1 },
    policy,
    ask("shared", 1, []),
  );
  now += 5_000;
  const cachedEmpty = await reader.search(
    source,
    { text: "shared", page: 1 },
    policy,
    ask("shared", 1, ["unexpected"]),
  );

  await writer.clear();
  now += 15_000;
  const refetchedAt = now;
  const refetchedEmpty = await reader.search(
    source,
    { text: "shared", page: 1 },
    policy,
    ask("shared", 1, []),
  );

  now += 1_000;
  const comparison = summarizeCacheResultAges(
    [
      { source, page: 1, answer: firstEmpty },
      { source, page: 1, answer: cachedEmpty },
      { source, page: 1, answer: refetchedEmpty },
    ],
    now,
  );
  assert.deepEqual(ledger, [
    { query: "shared", page: 1, at: firstAt },
    { query: "shared", page: 1, at: refetchedAt },
  ]);
  assert.deepEqual(
    comparison.pages.map(({ empty, fromCache, fetchedAt, ageMs }) => ({
      empty,
      fromCache,
      fetchedAt,
      ageMs,
    })),
    [
      { empty: true, fromCache: false, fetchedAt: firstAt, ageMs: 21_000 },
      { empty: true, fromCache: true, fetchedAt: firstAt, ageMs: 21_000 },
      { empty: true, fromCache: false, fetchedAt: refetchedAt, ageMs: 1_000 },
    ],
  );
});
