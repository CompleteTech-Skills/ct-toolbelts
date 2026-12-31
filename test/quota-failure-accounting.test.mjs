import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

function listing(source, name) {
  return {
    source,
    name,
    listingUrl: `https://example.test/${name}`,
    scores: [],
  };
}

test("failed and successful requests consume daily allowance; cached success survives exhaustion", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "quota-failure-accounting-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = nodeCacheFile(join(directory, "search-cache.json"));
  let now = Date.UTC(2026, 11, 30, 12);
  const calls = { budget: 0, other: 0 };
  const responses = [
    {
      ok: false,
      kind: "offline",
      message: "network unavailable",
    },
    {
      ok: false,
      kind: "bad-response",
      message: "response was malformed",
    },
    {
      ok: true,
      results: [listing("budget", "fresh-success")],
      more: false,
      dropped: 0,
    },
  ];
  const budgetConnector = {
    source: "budget",
    async search() {
      calls.budget++;
      return responses.shift();
    },
  };
  const otherConnector = {
    source: "other",
    async search() {
      calls.other++;
      return {
        ok: true,
        results: [listing("other", "untouched-budget")],
        more: false,
        dropped: 0,
      };
    },
  };
  const policy = { saveToDisk: false, keepMs: 60_000, dailyLimit: 3 };
  const makeBudget = (cache) =>
    createCachedSourceSearch(budgetConnector, cache, policy);
  const cache = createSearchCache({ file, now: () => now });
  const source = makeBudget(cache);

  const offline = await source.search({ text: "offline" });
  assert.deepEqual(offline, {
    ok: false,
    kind: "offline",
    message: "network unavailable",
  });
  const badResponse = await source.search({ text: "bad" });
  assert.deepEqual(badResponse, {
    ok: false,
    kind: "bad-response",
    message: "response was malformed",
  });
  const success = await source.search({ text: "success" });
  assert.deepEqual(success, {
    ok: true,
    results: [listing("budget", "fresh-success")],
    more: false,
  });
  assert.equal(calls.budget, 3);

  assert.deepEqual(await source.search({ text: "success" }), success);
  assert.equal(calls.budget, 3, "a cached success uses no additional slot");

  now += 1;
  const reopenedCache = createSearchCache({ file, now: () => now });
  const reopenedBudget = makeBudget(reopenedCache);
  const directLimit = await reopenedBudget.search({ text: "after-exhaustion" });
  assert.deepEqual(directLimit, {
    ok: false,
    kind: "limit-reached",
    message: "Daily search limit reached for budget",
    retryAt: Date.UTC(2026, 11, 31),
  });
  assert.equal(calls.budget, 3);

  const other = createCachedSourceSearch(otherConnector, reopenedCache, {
    saveToDisk: false,
    keepMs: 60_000,
    dailyLimit: 1,
  });
  const combined = await searchAllSources(
    [reopenedBudget, other],
    { text: "after-exhaustion" },
    { timeLimitMs: 1_000 },
  );
  assert.deepEqual(combined.found, [
    {
      source: "other",
      results: [listing("other", "untouched-budget")],
      more: false,
    },
  ]);
  assert.deepEqual(combined.skipped, [
    {
      source: "budget",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: Date.UTC(2026, 11, 31),
    },
  ]);
  assert.equal(calls.budget, 3);
  assert.equal(calls.other, 1, "the second source keeps its own allowance");

  now = Date.UTC(2026, 11, 31, 0, 1);
  const nextDay = createCachedSourceSearch(
    otherConnector,
    createSearchCache({ file, now: () => now }),
    { saveToDisk: false, keepMs: 60_000, dailyLimit: 1 },
  );
  assert.equal((await nextDay.search({ text: "new-day" })).ok, true);
  assert.equal(calls.other, 2);
});
