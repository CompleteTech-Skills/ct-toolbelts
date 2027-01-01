import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { explainCacheHitRefreshDue } from "../packages/core/src/cache-hit-refresh-due.ts";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const SOURCE = "fixture-expiry-source";
const OTHER_SOURCE = "fixture-other-source";
const DAY_ONE = "2026-12-30";
const DAY_TWO = "2026-12-31";
const FETCHED_AT = Date.UTC(2026, 11, 30, 23, 58);
const EXPIRES_AT = Date.UTC(2026, 11, 30, 23, 59);
const RESET_AT = Date.UTC(2026, 11, 31);
const POLICY = { saveToDisk: true, keepMs: 60_000, dailyLimit: 4 };
const OTHER_POLICY = {
  saveToDisk: true,
  keepMs: 24 * 60 * 60 * 1_000,
  dailyLimit: 3,
};

async function sandbox(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "cache-expiry-versus-daily-budget-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function countKey(source, day) {
  return JSON.stringify([source, day]);
}

function input(page) {
  return { text: "fixture query", owner: "fixture-owner", limit: 10, page };
}

function listing(source, page, version) {
  return {
    source,
    name: `${source}-page-${page}-v${version}`,
    listingUrl: `https://example.test/${source}/${page}/v${version}`,
    scores: [],
  };
}

test("expiry projection separates stale pages from the remaining daily request", async (t) => {
  const path = join(await sandbox(t), "cache.json");
  let now = FETCHED_AT;
  const calls = [];
  const versions = new Map();
  const connector = {
    source: SOURCE,
    async search(request) {
      const version = (versions.get(request.page) ?? 0) + 1;
      versions.set(request.page, version);
      calls.push({ source: SOURCE, page: request.page, at: now });
      return {
        ok: true,
        results: [listing(SOURCE, request.page, version)],
        more: request.page < 3,
      };
    },
  };
  const otherConnector = {
    source: OTHER_SOURCE,
    async search(request) {
      const version =
        (versions.get(`${OTHER_SOURCE}:${request.page}`) ?? 0) + 1;
      versions.set(`${OTHER_SOURCE}:${request.page}`, version);
      calls.push({ source: OTHER_SOURCE, page: request.page, at: now });
      return {
        ok: true,
        results: [listing(OTHER_SOURCE, request.page, version)],
        more: false,
      };
    },
  };
  const open = () =>
    createSearchCache({ file: nodeCacheFile(path), now: () => now });
  const source = (cache) => createCachedSourceSearch(connector, cache, POLICY);
  const other = (cache) =>
    createCachedSourceSearch(otherConnector, cache, OTHER_POLICY);

  const initial = source(open());
  const saved = [];
  for (const page of [1, 2, 3]) saved.push(await initial.search(input(page)));
  assert.deepEqual(
    saved.map((answer) => answer.results[0]),
    [listing(SOURCE, 1, 1), listing(SOURCE, 2, 1), listing(SOURCE, 3, 1)],
  );
  const independent = other(open());
  const otherSaved = await independent.search(input(1));
  assert.deepEqual(otherSaved, {
    ok: true,
    results: [listing(OTHER_SOURCE, 1, 1)],
    more: false,
  });

  now = EXPIRES_AT - 1;
  const beforeReset = source(open());
  const beforeEntries = [];
  for (const page of [1, 2, 3]) {
    const answer = await beforeReset.search(input(page));
    assert.deepEqual(answer, {
      ok: true,
      results: [listing(SOURCE, page, 1)],
      more: page < 3,
    });
    beforeEntries.push({
      source: SOURCE,
      page,
      answer: { ...answer, fromCache: true, fetchedAt: FETCHED_AT },
    });
  }
  const before = explainCacheHitRefreshDue({
    entries: beforeEntries,
    originalPolicy: POLICY,
    currentPolicy: POLICY,
    now: () => now,
  });
  assert.deepEqual(
    before.pages.map((page) => page.status),
    ["cached-fresh", "cached-fresh", "cached-fresh"],
  );
  assert.deepEqual(
    before.pages.map((page) => page.expiresAt),
    [EXPIRES_AT, EXPIRES_AT, EXPIRES_AT],
  );
  assert.deepEqual(
    before.nextExpiry.pages.map((page) => page.page),
    [1, 2, 3],
  );
  assert.equal(before.nextExpiry.remainingMs, 1);
  assert.deepEqual(calls, [
    { source: SOURCE, page: 1, at: FETCHED_AT },
    { source: SOURCE, page: 2, at: FETCHED_AT },
    { source: SOURCE, page: 3, at: FETCHED_AT },
    { source: OTHER_SOURCE, page: 1, at: FETCHED_AT },
  ]);

  now = EXPIRES_AT;
  const exactlyExpired = explainCacheHitRefreshDue({
    entries: beforeEntries,
    originalPolicy: POLICY,
    currentPolicy: POLICY,
    now: () => now,
  });
  assert.deepEqual(
    exactlyExpired.pages.map((page) => page.status),
    ["cached-expired", "cached-expired", "cached-expired"],
  );
  assert.deepEqual(
    exactlyExpired.pages.map((page) => page.wouldReuse),
    [false, false, false],
  );
  assert.equal(exactlyExpired.nextExpiry, null);

  const atExpiry = source(open());
  const refreshed = await atExpiry.search(input(1));
  assert.deepEqual(refreshed, {
    ok: true,
    results: [listing(SOURCE, 1, 2)],
    more: true,
  });
  const stalePageTwo = await atExpiry.search(input(2));
  const stalePageThree = await atExpiry.search(input(3));
  assert.deepEqual(stalePageTwo, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${SOURCE}`,
    retryAt: RESET_AT,
  });
  assert.deepEqual(stalePageThree, stalePageTwo);
  const at = explainCacheHitRefreshDue({
    entries: [
      {
        source: SOURCE,
        page: 1,
        answer: { ...refreshed, fetchedAt: EXPIRES_AT },
      },
      { source: SOURCE, page: 2, answer: stalePageTwo },
      { source: SOURCE, page: 3, answer: stalePageThree },
    ],
    originalPolicy: POLICY,
    currentPolicy: POLICY,
    now: () => now,
  });
  assert.deepEqual(
    at.pages.map((page) => page.status),
    ["fresh-noncached", "skipped", "skipped"],
  );
  assert.deepEqual(
    at.pages.map((page) => page.retryAt ?? null),
    [null, RESET_AT, RESET_AT],
  );
  assert.equal(at.pages[0].fetchedAt, EXPIRES_AT);
  assert.equal(at.pages[1].wouldReuse, false);
  assert.equal(at.pages[2].wouldReuse, false);

  const beforeResetState = JSON.parse(await readFile(path, "utf8"));
  assert.deepEqual(beforeResetState.counts, {
    [countKey(SOURCE, DAY_ONE)]: 4,
    [countKey(OTHER_SOURCE, DAY_ONE)]: 1,
  });
  assert.deepEqual(
    Object.values(beforeResetState.results)
      .map((entry) => entry.fetchedAt)
      .sort((a, b) => a - b),
    [FETCHED_AT, EXPIRES_AT],
  );

  // Reopen before daily reset: cached page one is reusable and skipped pages remain stale.
  now = EXPIRES_AT + 1;
  const reopenedBeforeReset = source(open());
  const reused = await reopenedBeforeReset.search(input(1));
  assert.deepEqual(reused, {
    ok: true,
    results: [listing(SOURCE, 1, 2)],
    more: true,
  });
  const stillSkipped = await reopenedBeforeReset.search(input(2));
  assert.deepEqual(stillSkipped, stalePageTwo);
  assert.equal(
    (await other(open()).search(input(1))).results[0].name,
    listing(OTHER_SOURCE, 1, 1).name,
  );
  assert.deepEqual(calls, [
    { source: SOURCE, page: 1, at: FETCHED_AT },
    { source: SOURCE, page: 2, at: FETCHED_AT },
    { source: SOURCE, page: 3, at: FETCHED_AT },
    { source: OTHER_SOURCE, page: 1, at: FETCHED_AT },
    { source: SOURCE, page: 1, at: EXPIRES_AT },
  ]);

  now = RESET_AT;
  const afterReset = source(open());
  const pageTwoAfterReset = await afterReset.search(input(2));
  const pageThreeAfterReset = await afterReset.search(input(3));
  assert.deepEqual(pageTwoAfterReset.results, [listing(SOURCE, 2, 2)]);
  assert.deepEqual(pageThreeAfterReset.results, [listing(SOURCE, 3, 2)]);
  assert.deepEqual(pageTwoAfterReset, {
    ok: true,
    results: [listing(SOURCE, 2, 2)],
    more: true,
  });
  assert.deepEqual(pageThreeAfterReset, {
    ok: true,
    results: [listing(SOURCE, 3, 2)],
    more: false,
  });
  const otherAfterReset = await other(open()).search(input(2));
  assert.deepEqual(otherAfterReset.results, [listing(OTHER_SOURCE, 2, 1)]);
  assert.deepEqual(calls.slice(-3), [
    { source: SOURCE, page: 2, at: RESET_AT },
    { source: SOURCE, page: 3, at: RESET_AT },
    { source: OTHER_SOURCE, page: 2, at: RESET_AT },
  ]);

  const finalState = JSON.parse(await readFile(path, "utf8"));
  assert.deepEqual(finalState.counts, {
    [countKey(SOURCE, DAY_ONE)]: 4,
    [countKey(OTHER_SOURCE, DAY_ONE)]: 1,
    [countKey(SOURCE, DAY_TWO)]: 2,
    [countKey(OTHER_SOURCE, DAY_TWO)]: 1,
  });
  assert.equal(Object.values(finalState.results).length, 4);
  assert.deepEqual(
    Object.values(finalState.results)
      .map((entry) => entry.fetchedAt)
      .sort((a, b) => a - b),
    [FETCHED_AT, RESET_AT, RESET_AT, RESET_AT],
  );
});
