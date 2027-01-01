import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

function listing(page, version) {
  return {
    source: "fixture",
    name: `page-${page}-version-${version}`,
    listingUrl: `https://example.test/page/${page}/version/${version}`,
    scores: [],
  };
}

test("pages expire independently across reopen and daily request reset", async (t) => {
  const temporary = await mkdtemp(
    join(tmpdir(), "cache-independent-page-expiry-"),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const directory = await realpath(temporary);
  const cachePath = join(directory, "search-cache.json");
  const firstDay = Date.UTC(2026, 11, 30, 12);
  const nextDay = Date.UTC(2026, 11, 31, 12);
  let now = firstDay;
  const calls = [];
  const versions = new Map();
  const connector = {
    source: "fixture",
    async search(input) {
      const version = (versions.get(input.page) ?? 0) + 1;
      versions.set(input.page, version);
      calls.push({ text: input.text, page: input.page, at: now, version });
      return {
        ok: true,
        results: [listing(input.page, version)],
        more: input.page === 1,
        dropped: 0,
      };
    },
  };
  const policy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 2 };
  const input = (page) => ({ text: "same query", limit: 10, page });
  const initial = createCachedSourceSearch(
    connector,
    createSearchCache({ file: nodeCacheFile(cachePath), now: () => now }),
    policy,
  );

  assert.deepEqual(await initial.search(input(1)), {
    ok: true,
    results: [listing(1, 1)],
    more: true,
  });
  now = firstDay + 30_000;
  assert.deepEqual(await initial.search(input(2)), {
    ok: true,
    results: [listing(2, 1)],
    more: false,
  });
  assert.deepEqual(calls, [
    { text: "same query", page: 1, at: firstDay, version: 1 },
    { text: "same query", page: 2, at: firstDay + 30_000, version: 1 },
  ]);

  now = firstDay + policy.keepMs;
  const reopened = createCachedSourceSearch(
    connector,
    createSearchCache({ file: nodeCacheFile(cachePath), now: () => now }),
    policy,
  );
  assert.deepEqual(await reopened.search(input(2)), {
    ok: true,
    results: [listing(2, 1)],
    more: false,
  });
  const expiredFirstPage = await reopened.search(input(1));
  assert.deepEqual(expiredFirstPage, {
    ok: false,
    kind: "limit-reached",
    message: "Daily search limit reached for fixture",
    retryAt: Date.UTC(2026, 11, 31),
  });
  assert.deepEqual(
    calls,
    [
      { text: "same query", page: 1, at: firstDay, version: 1 },
      { text: "same query", page: 2, at: firstDay + 30_000, version: 1 },
    ],
    "fresh hits cost nothing and the limited miss makes no request",
  );

  now = nextDay;
  const nextDayCache = createCachedSourceSearch(
    connector,
    createSearchCache({ file: nodeCacheFile(cachePath), now: () => now }),
    policy,
  );
  assert.deepEqual(await nextDayCache.search(input(1)), {
    ok: true,
    results: [listing(1, 2)],
    more: true,
  });
  assert.deepEqual(calls, [
    { text: "same query", page: 1, at: firstDay, version: 1 },
    { text: "same query", page: 2, at: firstDay + 30_000, version: 1 },
    { text: "same query", page: 1, at: nextDay, version: 2 },
  ]);

  const saved = JSON.parse(await readFile(cachePath, "utf8"));
  assert.deepEqual(
    saved.counts,
    {
      [JSON.stringify(["fixture", "2026-12-30"])]: 2,
      [JSON.stringify(["fixture", "2026-12-31"])]: 1,
    },
    "the cache hit and refused request do not double charge either day",
  );
});
