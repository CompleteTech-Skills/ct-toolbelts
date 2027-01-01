import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const SOURCE = "fixture-source";
const QUERY_TEXT = "toolbelt synthetic query";

function makeListing(limit, page, index) {
  return {
    source: SOURCE,
    name: `size-${limit}-page-${page}-item-${index}`,
    listingUrl: `https://fixture.example/${SOURCE}/limit-${limit}/page-${page}/${index}`,
    scores: [],
  };
}

function pageFixture(limit, page) {
  const totalBySize = { 2: 3, 3: 4, 4: 1 };
  const total = totalBySize[limit] ?? 0;
  const start = (page - 1) * limit;
  const count = Math.max(0, Math.min(limit, total - start));
  const results = Array.from({ length: count }, (_, index) =>
    makeListing(limit, page, start + index),
  );
  return { results, more: start + count < total };
}

function createHarness(cachePath, policy, getNow, requests) {
  const connector = {
    source: SOURCE,
    async search(input) {
      const limit = input.limit ?? 10;
      const page = input.page ?? 1;
      const { results, more } = pageFixture(limit, page);
      requests.push({
        text: input.text,
        limit,
        page,
        at: getNow(),
        count: results.length,
        more,
      });
      return {
        ok: true,
        results,
        more,
        dropped: 0,
      };
    },
  };
  const open = () =>
    createCachedSourceSearch(
      connector,
      createSearchCache({ file: nodeCacheFile(cachePath), now: getNow }),
      policy,
    );
  return { open };
}

async function readCacheState(cachePath) {
  return JSON.parse(await readFile(cachePath, "utf8"));
}

test("alternating page sizes share daily quota, keep fresh hits after reopen, and handle expiry separately from reset", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "quota-page-size-switchback-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const cachePath = join(root, "search-cache.json");
  const dayOne = Date.UTC(2026, 11, 30, 23, 50, 0);
  const resetAt = Date.UTC(2026, 11, 31, 0, 0, 0);
  const nextResetAt = Date.UTC(2027, 0, 1, 0, 0, 0);
  const keepMs = 60_000;
  const policy = { saveToDisk: true, keepMs, dailyLimit: 3 };
  let now = dayOne;
  const requests = [];
  const { open } = createHarness(cachePath, policy, () => now, requests);

  let source = open();

  // First size, page 1: miss #1 (1/3).
  const size2Page1First = await source.search({
    text: QUERY_TEXT,
    limit: 2,
    page: 1,
  });
  assert.deepEqual(size2Page1First, {
    ok: true,
    ...pageFixture(2, 1),
  });
  assert.equal(size2Page1First.results.length, 2);
  assert.equal(size2Page1First.more, true);

  // Switch to size 3, page 1: miss #2 (2/3). Overlapping row positions must not hit.
  now = dayOne + 10_000;
  const size3Page1First = await source.search({
    text: QUERY_TEXT,
    limit: 3,
    page: 1,
  });
  assert.deepEqual(size3Page1First, {
    ok: true,
    ...pageFixture(3, 1),
  });
  assert.equal(size3Page1First.results.length, 3);
  assert.equal(size3Page1First.more, true);

  // Switch back to size 2, page 1: fresh exact repeat consumes no allowance.
  now = dayOne + 15_000;
  const size2Page1Repeat = await source.search({
    text: QUERY_TEXT,
    limit: 2,
    page: 1,
  });
  assert.deepEqual(size2Page1Repeat, {
    ok: true,
    ...pageFixture(2, 1),
  });
  assert.equal(requests.length, 2);

  // Shorter last page for size 2, page 2: miss #3 (3/3, budget exhausted).
  now = dayOne + 20_000;
  const size2Page2First = await source.search({
    text: QUERY_TEXT,
    limit: 2,
    page: 2,
  });
  assert.deepEqual(size2Page2First, {
    ok: true,
    ...pageFixture(2, 2),
  });
  assert.equal(size2Page2First.results.length, 1);
  assert.equal(size2Page2First.more, false);

  // Reopen the cache from disk.
  now = dayOne + 25_000;
  source = open();

  // Different uncached page size is blocked by the shared daily budget.
  const size3Page2Blocked = await source.search({
    text: QUERY_TEXT,
    limit: 3,
    page: 2,
  });
  assert.equal(size3Page2Blocked.ok, false);
  assert.equal(size3Page2Blocked.kind, "limit-reached");
  assert.equal(size3Page2Blocked.retryAt, resetAt);
  assert.equal(requests.length, 3);

  // Fresh saved pages across both sizes remain usable after exhaustion and reopen.
  const size2Page1AfterExhaust = await source.search({
    text: QUERY_TEXT,
    limit: 2,
    page: 1,
  });
  assert.deepEqual(size2Page1AfterExhaust, {
    ok: true,
    ...pageFixture(2, 1),
  });
  const size3Page1AfterExhaust = await source.search({
    text: QUERY_TEXT,
    limit: 3,
    page: 1,
  });
  assert.deepEqual(size3Page1AfterExhaust, {
    ok: true,
    ...pageFixture(3, 1),
  });
  const size2Page2AfterExhaust = await source.search({
    text: QUERY_TEXT,
    limit: 2,
    page: 2,
  });
  assert.deepEqual(size2Page2AfterExhaust, {
    ok: true,
    ...pageFixture(2, 2),
  });
  assert.equal(size2Page2AfterExhaust.results.length, 1);
  assert.equal(size2Page2AfterExhaust.more, false);
  assert.equal(requests.length, 3);

  // Advance through expiry only (still well before UTC midnight reset).
  now = dayOne + keepMs;
  source = open();
  const size2Page1Expired = await source.search({
    text: QUERY_TEXT,
    limit: 2,
    page: 1,
  });
  assert.equal(size2Page1Expired.ok, false);
  assert.equal(size2Page1Expired.kind, "limit-reached");
  assert.equal(size2Page1Expired.retryAt, resetAt);

  // Newer entries fetched at +10s and +20s are still fresh and usable.
  assert.deepEqual(
    await source.search({ text: QUERY_TEXT, limit: 3, page: 1 }),
    { ok: true, ...pageFixture(3, 1) },
  );
  assert.deepEqual(
    await source.search({ text: QUERY_TEXT, limit: 2, page: 2 }),
    { ok: true, ...pageFixture(2, 2) },
  );
  assert.equal(requests.length, 3);

  // Expire size 3, page 1 while size 2, page 2 (shorter last page) stays fresh.
  now = dayOne + 10_000 + keepMs;
  source = open();
  const size3Page1Expired = await source.search({
    text: QUERY_TEXT,
    limit: 3,
    page: 1,
  });
  assert.equal(size3Page1Expired.ok, false);
  assert.equal(size3Page1Expired.kind, "limit-reached");
  assert.equal(size3Page1Expired.retryAt, resetAt);
  assert.deepEqual(
    await source.search({ text: QUERY_TEXT, limit: 2, page: 2 }),
    { ok: true, ...pageFixture(2, 2) },
  );
  assert.equal(requests.length, 3);

  // Expire the shorter last page before daily reset.
  now = dayOne + 20_000 + keepMs;
  source = open();
  const size2Page2Expired = await source.search({
    text: QUERY_TEXT,
    limit: 2,
    page: 2,
  });
  assert.equal(size2Page2Expired.ok, false);
  assert.equal(size2Page2Expired.kind, "limit-reached");
  assert.equal(size2Page2Expired.retryAt, resetAt);
  assert.equal(requests.length, 3);

  // Advance separately to UTC midnight daily reset and reopen.
  now = resetAt;
  source = open();
  assert.deepEqual(
    await source.search({ text: QUERY_TEXT, limit: 2, page: 1 }),
    { ok: true, ...pageFixture(2, 1) },
  );
  assert.deepEqual(
    await source.search({ text: QUERY_TEXT, limit: 3, page: 2 }),
    { ok: true, ...pageFixture(3, 2) },
  );
  assert.deepEqual(
    await source.search({ text: QUERY_TEXT, limit: 2, page: 2 }),
    { ok: true, ...pageFixture(2, 2) },
  );
  // Repeating a fresh page after reset consumes no allowance.
  assert.deepEqual(
    await source.search({ text: QUERY_TEXT, limit: 2, page: 1 }),
    { ok: true, ...pageFixture(2, 1) },
  );
  const nextDayBlocked = await source.search({
    text: QUERY_TEXT,
    limit: 4,
    page: 1,
  });
  assert.equal(nextDayBlocked.ok, false);
  assert.equal(nextDayBlocked.kind, "limit-reached");
  assert.equal(nextDayBlocked.retryAt, nextResetAt);

  assert.deepEqual(requests, [
    { text: QUERY_TEXT, limit: 2, page: 1, at: dayOne, count: 2, more: true },
    {
      text: QUERY_TEXT,
      limit: 3,
      page: 1,
      at: dayOne + 10_000,
      count: 3,
      more: true,
    },
    {
      text: QUERY_TEXT,
      limit: 2,
      page: 2,
      at: dayOne + 20_000,
      count: 1,
      more: false,
    },
    { text: QUERY_TEXT, limit: 2, page: 1, at: resetAt, count: 2, more: true },
    {
      text: QUERY_TEXT,
      limit: 3,
      page: 2,
      at: resetAt,
      count: 1,
      more: false,
    },
    {
      text: QUERY_TEXT,
      limit: 2,
      page: 2,
      at: resetAt,
      count: 1,
      more: false,
    },
  ]);

  const state = await readCacheState(cachePath);
  assert.deepEqual(state.counts, {
    '["fixture-source","2026-12-30"]': 3,
    '["fixture-source","2026-12-31"]': 3,
  });
});

test("daily reset alone leaves warm pages from the prior day usable without spending new quota", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "quota-page-size-reset-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const cachePath = join(root, "search-cache.json");
  const beforeReset = Date.UTC(2026, 11, 30, 23, 59, 40);
  const resetAt = Date.UTC(2026, 11, 31, 0, 0, 0);
  const nextResetAt = Date.UTC(2027, 0, 1, 0, 0, 0);
  const policy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 2 };
  let now = beforeReset;
  const requests = [];
  const { open } = createHarness(cachePath, policy, () => now, requests);

  let source = open();
  assert.deepEqual(
    await source.search({ text: QUERY_TEXT, limit: 2, page: 1 }),
    { ok: true, ...pageFixture(2, 1) },
  );
  now = beforeReset + 10_000;
  assert.deepEqual(
    await source.search({ text: QUERY_TEXT, limit: 3, page: 1 }),
    { ok: true, ...pageFixture(3, 1) },
  );

  // Exhausted before midnight.
  const blockedBeforeReset = await source.search({
    text: QUERY_TEXT,
    limit: 2,
    page: 2,
  });
  assert.equal(blockedBeforeReset.ok, false);
  assert.equal(blockedBeforeReset.kind, "limit-reached");
  assert.equal(blockedBeforeReset.retryAt, resetAt);

  // Cross UTC midnight while both saved pages are still fresh, then reopen.
  now = resetAt;
  source = open();
  assert.deepEqual(
    await source.search({ text: QUERY_TEXT, limit: 2, page: 1 }),
    { ok: true, ...pageFixture(2, 1) },
  );
  assert.deepEqual(
    await source.search({ text: QUERY_TEXT, limit: 3, page: 1 }),
    { ok: true, ...pageFixture(3, 1) },
  );
  assert.equal(requests.length, 2);

  // Both new-day slots remain available for misses across sizes.
  assert.deepEqual(
    await source.search({ text: QUERY_TEXT, limit: 2, page: 2 }),
    { ok: true, ...pageFixture(2, 2) },
  );
  assert.deepEqual(
    await source.search({ text: QUERY_TEXT, limit: 3, page: 2 }),
    { ok: true, ...pageFixture(3, 2) },
  );

  const blockedAfterReset = await source.search({
    text: QUERY_TEXT,
    limit: 4,
    page: 1,
  });
  assert.equal(blockedAfterReset.ok, false);
  assert.equal(blockedAfterReset.kind, "limit-reached");
  assert.equal(blockedAfterReset.retryAt, nextResetAt);

  assert.deepEqual(requests, [
    {
      text: QUERY_TEXT,
      limit: 2,
      page: 1,
      at: beforeReset,
      count: 2,
      more: true,
    },
    {
      text: QUERY_TEXT,
      limit: 3,
      page: 1,
      at: beforeReset + 10_000,
      count: 3,
      more: true,
    },
    {
      text: QUERY_TEXT,
      limit: 2,
      page: 2,
      at: resetAt,
      count: 1,
      more: false,
    },
    {
      text: QUERY_TEXT,
      limit: 3,
      page: 2,
      at: resetAt,
      count: 1,
      more: false,
    },
  ]);

  const state = await readCacheState(cachePath);
  assert.deepEqual(state.counts, {
    '["fixture-source","2026-12-30"]': 2,
    '["fixture-source","2026-12-31"]': 2,
  });
});
