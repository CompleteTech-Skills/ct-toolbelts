import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import {
  nodeCacheFile,
  createSearchCache,
} from "../packages/core/src/search-cache.ts";

function listing(name) {
  return {
    source: "fixture",
    name,
    listingUrl: `https://example.test/${name}`,
    scores: [],
  };
}

test("empty first and final pages survive disk cache reuse within the daily budget", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "cached-empty-final-page-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const directory = await realpath(temporary);
  const file = nodeCacheFile(join(directory, "search-cache.json"));
  const utcDay = Date.UTC(2026, 11, 30, 12);
  let now = utcDay;
  const calls = [];
  const connector = {
    source: "fixture",
    async search(input) {
      calls.push([input.text, input.page]);
      if (input.text === "failed") {
        return {
          ok: false,
          kind: "offline",
          message: "fixture is offline",
        };
      }
      if (input.text === "empty-first") {
        return { ok: true, results: [], more: false, dropped: 0 };
      }
      return input.page === 1
        ? {
            ok: true,
            results: [listing("first-page")],
            more: true,
            dropped: 0,
          }
        : { ok: true, results: [], more: false, dropped: 0 };
    },
  };
  const policy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 6 };
  const input = (text, page) => ({ text, limit: 10, page });
  const firstCache = createSearchCache({ file, now: () => now });
  const firstSource = createCachedSourceSearch(connector, firstCache, policy);

  const emptyFirst = await firstSource.search(input("empty-first", 1));
  const firstPage = await firstSource.search(input("paged", 1));
  const emptyLast = await firstSource.search(input("paged", 2));
  const failed = await firstSource.search(input("failed", 1));
  assert.deepEqual(emptyFirst, {
    ok: true,
    results: [],
    more: false,
  });
  assert.equal(firstPage.ok, true);
  assert.equal(firstPage.more, true);
  assert.deepEqual(emptyLast, { ok: true, results: [], more: false });
  assert.deepEqual(failed, {
    ok: false,
    kind: "offline",
    message: "fixture is offline",
  });
  assert.equal(calls.length, 4);

  const reopenedCache = createSearchCache({ file, now: () => now });
  const reopenedSource = createCachedSourceSearch(
    connector,
    reopenedCache,
    policy,
  );
  assert.deepEqual(await reopenedSource.search(input("empty-first", 1)), {
    ok: true,
    results: [],
    more: false,
  });
  assert.deepEqual(await reopenedSource.search(input("paged", 1)), {
    ok: true,
    results: [listing("first-page")],
    more: true,
  });
  assert.deepEqual(await reopenedSource.search(input("paged", 2)), {
    ok: true,
    results: [],
    more: false,
  });
  assert.equal(calls.length, 4, "successful cache hits spend no requests");

  const retriedFailure = await reopenedSource.search(input("failed", 1));
  assert.deepEqual(retriedFailure, failed);
  assert.equal(calls.length, 5, "a failure is retried instead of cached");

  now = utcDay + policy.keepMs + 1;
  const refreshed = await reopenedSource.search(input("empty-first", 1));
  assert.deepEqual(refreshed, { ok: true, results: [], more: false });
  assert.equal(
    calls.length,
    6,
    "expiry allows fresh data at the remaining limit",
  );
});
