import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const START = Date.UTC(2026, 11, 30, 23, 59, 20);
const MIDNIGHT = Date.UTC(2026, 11, 31);

test("reopened page retracing respects per-source daily budgets", async (t) => {
  const temporary = await mkdtemp(
    join(tmpdir(), "cache-page-budget-rehearsal-"),
  );
  const directory = await realpath(temporary);
  t.after(() => rm(directory, { recursive: true, force: true }));
  const cachePath = join(directory, "search-cache.json");
  let now = START;
  const calls = [];
  const cache = () =>
    createSearchCache({ file: nodeCacheFile(cachePath), now: () => now });
  const connector = (source) => ({
    source,
    async search(input) {
      calls.push({
        source,
        text: input.text,
        owner: input.owner,
        page: input.page,
        at: now,
      });
      return {
        ok: true,
        results: [
          `${source}:${input.owner ?? "public"}:${input.text}:${input.page}`,
        ],
        more: input.page < 3,
      };
    },
  });
  const sourceA = (handle) =>
    createCachedSourceSearch(connector("source-a"), handle, {
      saveToDisk: true,
      keepMs: 25_000,
      dailyLimit: 4,
    });
  const sourceB = (handle) =>
    createCachedSourceSearch(connector("source-b"), handle, {
      saveToDisk: true,
      keepMs: 60_000,
      dailyLimit: 2,
    });
  const input = (text, page, owner) => ({ text, limit: 10, page, owner });
  const onePage = async (source, query, page, owner) =>
    searchAllSources([source], input(query, page, owner), {
      timeLimitMs: 10_000,
    });

  const initial = cache();
  const original = sourceA(initial);
  for (const [page, offset] of [
    [1, 0],
    [2, 10_000],
    [3, 20_000],
  ]) {
    now = START + offset;
    const result = await onePage(original, "wide search", page);
    assert.equal(result.skipped.length, 0);
    assert.equal(
      result.found[0].results[0],
      `source-a:public:wide search:${page}`,
    );
  }
  now = START + 30_000;
  const narrow = await onePage(original, "wide search focused", 1);
  assert.equal(narrow.skipped.length, 0);
  assert.equal(
    calls.length,
    4,
    "the narrower query consumes the fourth request",
  );

  // A second source has its own allowance, and owner is part of each cache key.
  const independent = sourceB(initial);
  const alice = await onePage(independent, "owner search", 1, "alice");
  const bob = await onePage(independent, "owner search", 1, "bob");
  assert.equal(alice.found[0].results[0], "source-b:alice:owner search:1");
  assert.equal(bob.found[0].results[0], "source-b:bob:owner search:1");
  assert.equal(calls.filter((call) => call.source === "source-b").length, 2);

  now = START + 35_000;
  const reopened = cache();
  const returned = sourceA(reopened);
  const replayedPage3 = await reopened.search(
    "source-a",
    input("wide search", 3),
    { saveToDisk: true, keepMs: 25_000, dailyLimit: 4 },
    async () => assert.fail("fresh page 3 should be served from cache"),
  );
  assert.equal(replayedPage3.fromCache, true);
  assert.equal(replayedPage3.fetchedAt, START + 20_000);
  const cachedPage3 = await onePage(returned, "wide search", 3);
  assert.deepEqual(cachedPage3.found[0].results, [
    "source-a:public:wide search:3",
  ]);
  assert.deepEqual(cachedPage3.skipped, []);
  assert.equal(calls[2].at, START + 20_000);

  // Page 1 expired at +25s; page 2 expires at +35s. Both misses encounter
  // the exhausted source budget and become named skips without an upstream call.
  for (const page of [1, 2]) {
    const returnedPage = await onePage(returned, "wide search", page);
    assert.deepEqual(returnedPage.found, []);
    assert.deepEqual(returnedPage.skipped, [
      {
        source: "source-a",
        reason: "limit-reached",
        message: "Source rate limit reached.",
        retryAt: MIDNIGHT,
      },
    ]);
  }
  assert.equal(
    calls.length,
    6,
    "cache hits and refused requests do not call sources",
  );

  // The daily window has reset. The first fresh page request is allowed and
  // records the new fetch time; owner scoped source B still uses its own budget.
  now = MIDNIGHT;
  const resetPage = await onePage(returned, "wide search", 2);
  assert.deepEqual(resetPage.skipped, []);
  assert.equal(resetPage.found[0].results[0], "source-a:public:wide search:2");
  assert.equal(calls.at(-1).at, MIDNIGHT);
  const resetB = await onePage(independent, "another owner query", 1, "carol");
  assert.deepEqual(resetB.skipped, []);
  assert.equal(
    resetB.found[0].results[0],
    "source-b:carol:another owner query:1",
  );
  assert.equal(calls.length, 8);
});
