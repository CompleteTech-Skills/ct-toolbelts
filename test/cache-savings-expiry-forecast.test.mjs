import test from "node:test";
import assert from "node:assert/strict";
import { createCacheRepeatSavings } from "../packages/core/src/cache-repeat-savings.ts";
import { explainCacheHitRefreshDue } from "../packages/core/src/cache-hit-refresh-due.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const START = Date.UTC(2026, 5, 10, 12);
const ORIGINAL_KEEP_MS = 1_000;
const CURRENT_KEEP_MS = 800;
const SOURCE = "synthetic-source";
const TEXT = "synthetic two-page query";

function memoryFile() {
  let contents;
  return {
    async read() {
      return contents;
    },
    async replace(next) {
      contents = next;
    },
  };
}

function fixtureReader(calls) {
  return async (page, at) => {
    calls.push({ page, at });
    return {
      ok: true,
      results: [`synthetic-page-${page}-request-${calls.length}`],
    };
  };
}

async function seededTrial({ at, targetPage, dailyLimit = 3 }) {
  let now = START;
  const calls = [];
  const cache = createSearchCache({ file: memoryFile(), now: () => now });
  const observed = createCacheRepeatSavings(cache);
  const read = fixtureReader(calls);
  const policy = {
    saveToDisk: true,
    keepMs: ORIGINAL_KEEP_MS,
    dailyLimit,
  };
  for (const [page, fetchedAt] of [
    [1, START],
    [2, START + 100],
  ]) {
    now = fetchedAt;
    await observed.search(SOURCE, { text: TEXT, page }, policy, () =>
      read(page, now),
    );
  }

  now = START + 200;
  const cachedEntries = [];
  for (const page of [1, 2]) {
    cachedEntries.push(
      await observed.search(
        SOURCE,
        { text: TEXT, page },
        { ...policy, keepMs: CURRENT_KEEP_MS },
        () => read(page, now),
      ),
    );
  }

  now = at;
  const forecast = explainCacheHitRefreshDue({
    entries: cachedEntries.map((answer, index) => ({
      source: SOURCE,
      page: index + 1,
      answer,
    })),
    originalPolicy: { keepMs: ORIGINAL_KEEP_MS },
    currentPolicy: { keepMs: CURRENT_KEEP_MS },
    now: () => now,
  });
  const result = await observed.search(
    SOURCE,
    { text: TEXT, page: targetPage },
    { ...policy, keepMs: CURRENT_KEEP_MS },
    () => read(targetPage, now),
  );
  return {
    result,
    forecast,
    calls,
    counts: observed.snapshot().bySource[SOURCE],
  };
}

test("repeat savings agree with per-page expiry forecasts after retention changes", async (t) => {
  const boundaries = [
    { page: 1, expiry: START + CURRENT_KEEP_MS },
    { page: 2, expiry: START + 100 + CURRENT_KEEP_MS },
  ];

  for (const { page, expiry } of boundaries) {
    await t.test(`page ${page} immediately before expiry`, async () => {
      const run = await seededTrial({ at: expiry - 1, targetPage: page });
      assert.equal(run.forecast.pages[page - 1].expiresAt, expiry);
      assert.equal(run.forecast.pages[page - 1].status, "cached-fresh");
      assert.equal(run.forecast.pages[page - 1].wouldReuse, true);
      assert.equal(run.result.fromCache, true);
      assert.equal(
        run.calls.length,
        2,
        "only the two seed reads reach the fixture",
      );
      assert.deepEqual(run.counts, {
        askInvocations: 2,
        cacheHits: 3,
        limitResponses: 0,
        sharedAnswers: 0,
        ambiguousOutcomes: 0,
      });
    });

    for (const [label, at] of [
      ["at", expiry],
      ["after", expiry + 1],
    ]) {
      await t.test(`page ${page} ${label} expiry`, async () => {
        const run = await seededTrial({ at, targetPage: page });
        assert.equal(run.forecast.pages[page - 1].expiresAt, expiry);
        assert.equal(run.forecast.pages[page - 1].status, "cached-expired");
        assert.equal(run.forecast.pages[page - 1].wouldReuse, false);
        assert.equal(run.result.fromCache, undefined);
        assert.equal(run.result.fetchedAt, at);
        assert.equal(
          run.calls.length,
          3,
          "the expired page starts one source request",
        );
        assert.deepEqual(run.calls[2], { page, at });
        assert.deepEqual(run.counts, {
          askInvocations: 3,
          cacheHits: 2,
          limitResponses: 0,
          sharedAnswers: 0,
          ambiguousOutcomes: 0,
        });
      });
    }
  }

  await t.test(
    "an exhausted allowance skips an expired page while a fresh page hits cache",
    async () => {
      const at = START + CURRENT_KEEP_MS;
      let now = START;
      const calls = [];
      const cache = createSearchCache({ file: memoryFile(), now: () => now });
      const observed = createCacheRepeatSavings(cache);
      const read = fixtureReader(calls);
      const policy = {
        saveToDisk: true,
        keepMs: ORIGINAL_KEEP_MS,
        dailyLimit: 2,
      };

      for (const [page, fetchedAt] of [
        [1, START],
        [2, START + 100],
      ]) {
        now = fetchedAt;
        await observed.search(SOURCE, { text: TEXT, page }, policy, () =>
          read(page, now),
        );
      }

      now = at;
      const expired = await observed.search(
        SOURCE,
        { text: TEXT, page: 1 },
        { ...policy, keepMs: CURRENT_KEEP_MS },
        () => read(1, now),
      );
      const fresh = await observed.search(
        SOURCE,
        { text: TEXT, page: 2 },
        { ...policy, keepMs: CURRENT_KEEP_MS },
        () => read(2, now),
      );

      assert.equal(expired.kind, "limit-reached");
      assert.equal(expired.fromCache, undefined);
      assert.equal(fresh.fromCache, true);
      assert.equal(fresh.fetchedAt, START + 100);
      assert.equal(
        calls.length,
        2,
        "the skipped request and cache hit call no reader",
      );
      assert.deepEqual(observed.snapshot().bySource[SOURCE], {
        askInvocations: 2,
        cacheHits: 1,
        limitResponses: 1,
        sharedAnswers: 0,
        ambiguousOutcomes: 0,
      });
    },
  );
});
