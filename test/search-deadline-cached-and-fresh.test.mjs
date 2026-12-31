import assert from "node:assert/strict";
import test from "node:test";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function memoryFile() {
  let contents;
  return {
    read: async () => contents,
    replace: async (next) => {
      contents = next;
    },
  };
}

function listing(source, name) {
  return {
    source,
    name,
    listingUrl: `https://${source}.example/${name}`,
    scores: [],
  };
}

test("cached and fresh sources keep their outcomes across the parallel deadline", async () => {
  const now = Date.UTC(2026, 11, 30, 12);
  const cache = createSearchCache({ file: memoryFile(), now: () => now });
  const input = { text: "offline fixture query" };
  const slow = deferred();
  const calls = { warm: 0, quota: 0, fresh: 0, slow: 0 };
  let slowSignal;

  const warm = createCachedSourceSearch(
    {
      source: "fixture-warm",
      async search() {
        calls.warm += 1;
        return {
          ok: true,
          results: [listing("fixture-warm", "cached-result")],
          more: false,
          dropped: 0,
        };
      },
    },
    cache,
    { saveToDisk: false, keepMs: 60_000 },
  );
  const quota = createCachedSourceSearch(
    {
      source: "fixture-quota",
      async search() {
        calls.quota += 1;
        return {
          ok: true,
          results: [listing("fixture-quota", "quota-primer")],
          more: false,
          dropped: 0,
        };
      },
    },
    cache,
    { saveToDisk: false, keepMs: 60_000, dailyLimit: 1 },
  );
  const fresh = createCachedSourceSearch(
    {
      source: "fixture-fresh",
      async search() {
        calls.fresh += 1;
        return {
          ok: true,
          results: [listing("fixture-fresh", "fresh-result")],
          more: true,
          dropped: 0,
        };
      },
    },
    cache,
    { saveToDisk: false, keepMs: 60_000 },
  );
  const pending = createCachedSourceSearch(
    {
      source: "fixture-pending",
      search(_input, signal) {
        calls.slow += 1;
        slowSignal = signal;
        return slow.promise;
      },
    },
    cache,
    { saveToDisk: false, keepMs: 60_000 },
  );

  assert.equal((await warm.search(input)).ok, true);
  assert.equal(
    (await quota.search({ text: "quota allowance primer" })).ok,
    true,
  );

  let fireDeadline;
  let timerCleared = false;
  const resultPromise = searchAllSources([warm, quota, fresh, pending], input, {
    timeLimitMs: 25,
    startTimer(callback, ms) {
      assert.equal(ms, 25);
      fireDeadline = callback;
      return () => {
        timerCleared = true;
      };
    },
  });

  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, { warm: 1, quota: 1, fresh: 1, slow: 1 });
  fireDeadline();
  const delivered = await resultPromise;

  assert.equal(timerCleared, true);
  assert.equal(slowSignal.aborted, true);
  assert.deepEqual(delivered, {
    found: [
      {
        source: "fixture-warm",
        results: [listing("fixture-warm", "cached-result")],
        more: false,
      },
      {
        source: "fixture-fresh",
        results: [listing("fixture-fresh", "fresh-result")],
        more: true,
      },
    ],
    skipped: [
      {
        source: "fixture-quota",
        reason: "limit-reached",
        message: "Source rate limit reached.",
        retryAt: Date.UTC(2026, 11, 31),
      },
      {
        source: "fixture-pending",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ],
  });

  const snapshot = structuredClone(delivered);
  slow.resolve({
    ok: true,
    results: [listing("fixture-pending", "late-result")],
    more: false,
    dropped: 0,
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(delivered, snapshot);
  assert.deepEqual(calls, { warm: 1, quota: 1, fresh: 1, slow: 1 });
});
