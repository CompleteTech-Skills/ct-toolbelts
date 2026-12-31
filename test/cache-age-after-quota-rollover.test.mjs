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
    await mkdtemp(join(tmpdir(), "cache-age-after-quota-rollover-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("cache ages retain fetched times across quota rollover and refresh", async (t) => {
  const path = join(await sandbox(t), "cache.json");
  const dayOne = Date.UTC(2026, 11, 30);
  const rollover = Date.UTC(2026, 11, 31);
  const policy = {
    saveToDisk: true,
    keepMs: 2 * 60 * 60 * 1000,
    dailyLimit: 3,
  };
  let now = dayOne + 21 * 60 * 60 * 1000 + 59 * 60 * 1000 + 59_000;
  const calls = [];
  const ask = (page, results) => async () => {
    calls.push({ page, at: now });
    return { ok: true, results };
  };
  const input = (page) => ({ text: `page ${page}`, page });
  const openCache = () =>
    createSearchCache({ file: nodeCacheFile(path), now: () => now });

  const initial = openCache();
  const pageTwoFetchedAt = now;
  const firstPageTwo = await initial.search(
    "fixture-source",
    input(2),
    policy,
    ask(2, ["older result"]),
  );
  assert.equal(firstPageTwo.fetchedAt, pageTwoFetchedAt);

  now = dayOne + 23 * 60 * 60 * 1000 + 59 * 60 * 1000 + 58_000;
  const pageOneFetchedAt = now;
  const firstPageOne = await initial.search(
    "fixture-source",
    input(1),
    policy,
    ask(1, []),
  );
  assert.equal(firstPageOne.fetchedAt, pageOneFetchedAt);
  assert.deepEqual(firstPageOne.results, []);

  const budgetUse = await initial.search(
    "fixture-source",
    input(3),
    policy,
    ask(3, ["budget use"]),
  );
  assert.equal(budgetUse.fetchedAt, now);
  assert.equal(calls.length, 3);

  now = rollover - 1;
  const reopenedBeforeReset = openCache();
  const pageOneBeforeReset = await reopenedBeforeReset.search(
    "fixture-source",
    input(1),
    policy,
    ask(1, ["unexpected replacement"]),
  );
  const expiredPageTwoBeforeReset = await reopenedBeforeReset.search(
    "fixture-source",
    input(2),
    policy,
    ask(2, ["unexpected replacement"]),
  );
  assert.deepEqual(pageOneBeforeReset, {
    ok: true,
    results: [],
    fetchedAt: pageOneFetchedAt,
    fromCache: true,
  });
  assert.equal(expiredPageTwoBeforeReset.ok, false);
  assert.equal(expiredPageTwoBeforeReset.kind, "limit-reached");
  assert.equal(expiredPageTwoBeforeReset.retryAt, rollover);
  const beforeSummary = summarizeCacheResultAges(
    [
      { source: "fixture-source", page: 1, answer: pageOneBeforeReset },
      { source: "fixture-source", page: 2, answer: expiredPageTwoBeforeReset },
    ],
    now,
  );
  assert.deepEqual(beforeSummary.pages, [
    {
      source: "fixture-source",
      page: 1,
      outcome: "success",
      empty: true,
      fromCache: true,
      fetchedAt: pageOneFetchedAt,
      ageMs: now - pageOneFetchedAt,
    },
    {
      source: "fixture-source",
      page: 2,
      outcome: "skipped",
      empty: false,
      fromCache: false,
      fetchedAt: null,
      ageMs: null,
      retryAt: rollover,
    },
  ]);
  assert.equal(beforeSummary.sources[0].oldestFetchedAt, pageOneFetchedAt);
  assert.equal(beforeSummary.sources[0].newestFetchedAt, pageOneFetchedAt);
  assert.equal(beforeSummary.sources[0].ageMs, now - pageOneFetchedAt);
  assert.equal(calls.length, 3);

  now = rollover;
  const reopenedAfterReset = openCache();
  const pageOneAfterReset = await reopenedAfterReset.search(
    "fixture-source",
    input(1),
    policy,
    ask(1, ["unexpected replacement"]),
  );
  assert.deepEqual(pageOneAfterReset, {
    ok: true,
    results: [],
    fetchedAt: pageOneFetchedAt,
    fromCache: true,
  });
  assert.equal(calls.length, 3);

  const pageTwoFetchedAtAfterReset = now;
  const refreshedPageTwo = await reopenedAfterReset.search(
    "fixture-source",
    input(2),
    policy,
    ask(2, ["new result"]),
  );
  assert.deepEqual(refreshedPageTwo, {
    ok: true,
    results: ["new result"],
    fetchedAt: pageTwoFetchedAtAfterReset,
  });
  assert.deepEqual(calls, [
    { page: 2, at: pageTwoFetchedAt },
    { page: 1, at: pageOneFetchedAt },
    { page: 3, at: pageOneFetchedAt },
    { page: 2, at: pageTwoFetchedAtAfterReset },
  ]);

  const afterSummary = summarizeCacheResultAges(
    [
      { source: "fixture-source", page: 1, answer: pageOneAfterReset },
      { source: "fixture-source", page: 2, answer: refreshedPageTwo },
    ],
    now,
  );
  assert.deepEqual(
    afterSummary.pages.map(
      ({ page, outcome, empty, fromCache, fetchedAt }) => ({
        page,
        outcome,
        empty,
        fromCache,
        fetchedAt,
      }),
    ),
    [
      {
        page: 1,
        outcome: "success",
        empty: true,
        fromCache: true,
        fetchedAt: pageOneFetchedAt,
      },
      {
        page: 2,
        outcome: "success",
        empty: false,
        fromCache: false,
        fetchedAt: pageTwoFetchedAtAfterReset,
      },
    ],
  );
  assert.equal(afterSummary.sources[0].oldestFetchedAt, pageOneFetchedAt);
  assert.equal(
    afterSummary.sources[0].newestFetchedAt,
    pageTwoFetchedAtAfterReset,
  );
  assert.equal(afterSummary.sources[0].ageMs, now - pageOneFetchedAt);
  assert.equal(calls.length, 4);
});
