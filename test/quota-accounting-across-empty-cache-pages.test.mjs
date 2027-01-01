import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const day1 = "2026-12-30";
const day2 = "2026-12-31";
const midnight = Date.UTC(2026, 11, 31);
const keepMs = 60_000;

const primaryPolicy = { saveToDisk: true, keepMs, dailyLimit: 3 };
const secondaryPolicy = { saveToDisk: true, keepMs, dailyLimit: 4 };

const nonemptyPage1 = { text: "lint config", limit: 2, page: 1 };
const continuationPage2 = { text: "lint config", limit: 2, page: 2 };
const emptyPage3 = { text: "lint config", limit: 1, page: 3 };

function listing(source, name) {
  return {
    source,
    name,
    listingUrl: `https://example.test/${source}/${name}`,
    scores: [],
  };
}

function cacheKey(source, input) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        source,
        input.text.trim(),
        input.owner,
        input.limit ?? 10,
        input.page ?? 1,
      ]),
    )
    .digest("hex");
}

function countKey(source, day) {
  return JSON.stringify([source, day]);
}

async function readCacheState(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

test("daily request ledger tracks alternating cached empty pages and expired nonempty pages across reopen and UTC boundary", async (t) => {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), "quota-empty-cache-pages-")),
  );
  t.after(() => rm(directory, { recursive: true, force: true }));
  const cachePath = join(directory, "search.json");

  let now = midnight - 75_000;
  const calls = [];
  const ledger = [];

  function recordCall(source, input, at, results, more) {
    ledger.push({
      source,
      text: input.text,
      owner: input.owner,
      limit: input.limit,
      page: input.page,
      at,
      resultCount: results.length,
      more,
    });
  }

  function openSources() {
    const cache = createSearchCache({
      file: nodeCacheFile(cachePath),
      now: () => now,
    });
    function wrap(source, policy) {
      return createCachedSourceSearch(
        {
          source,
          async search(input) {
            const isEmpty = input.page === 3;
            const more = input.page === 1;
            const results = isEmpty
              ? []
              : [
                  listing(
                    source,
                    `p${input.page}-l${input.limit}-c${calls.length + 1}`,
                  ),
                ];
            calls.push({
              source,
              text: input.text,
              owner: input.owner,
              limit: input.limit,
              page: input.page,
              at: now,
              resultCount: results.length,
              more,
            });
            return {
              ok: true,
              results,
              more,
              dropped: 0,
            };
          },
        },
        cache,
        policy,
      );
    }
    return {
      primary: wrap("primary", primaryPolicy),
      secondary: wrap("secondary", secondaryPolicy),
    };
  }

  const t1 = midnight - 75_000;
  const t2 = midnight - 40_000;
  const t3 = midnight - 15_000;
  const t4 = midnight;
  const t5 = midnight + 19_999;
  const t6 = midnight + 20_000;

  // Step 1 (Day 1, t1): Fetch nonempty page 1 (more: true) on both sources.
  now = t1;
  const initial = openSources();
  const initialPage1 = await searchAllSources(
    [initial.primary, initial.secondary],
    nonemptyPage1,
    { timeLimitMs: 10_000 },
  );
  recordCall(
    "primary",
    nonemptyPage1,
    t1,
    [listing("primary", "p1-l2-c1")],
    true,
  );
  recordCall(
    "secondary",
    nonemptyPage1,
    t1,
    [listing("secondary", "p1-l2-c2")],
    true,
  );
  assert.deepEqual(initialPage1, {
    found: [
      {
        source: "primary",
        results: [listing("primary", "p1-l2-c1")],
        more: true,
      },
      {
        source: "secondary",
        results: [listing("secondary", "p1-l2-c2")],
        more: true,
      },
    ],
    skipped: [],
  });

  // Step 2 (Day 1, t2): Fetch empty page 3 with identical words, different paging.
  // This entry stays fresh past midnight (expires at midnight + 20_000).
  now = t2;
  const initialEmpty = await searchAllSources(
    [initial.primary, initial.secondary],
    emptyPage3,
    { timeLimitMs: 10_000 },
  );
  recordCall("primary", emptyPage3, t2, [], false);
  recordCall("secondary", emptyPage3, t2, [], false);
  assert.deepEqual(initialEmpty, {
    found: [
      { source: "primary", results: [], more: false },
      { source: "secondary", results: [], more: false },
    ],
    skipped: [],
  });

  let state = await readCacheState(cachePath);
  assert.deepEqual(state.counts, {
    [countKey("primary", day1)]: 2,
    [countKey("secondary", day1)]: 2,
  });
  assert.equal(state.results[cacheKey("primary", nonemptyPage1)].fetchedAt, t1);
  assert.equal(
    state.results[cacheKey("secondary", nonemptyPage1)].fetchedAt,
    t1,
  );
  assert.equal(state.results[cacheKey("primary", emptyPage3)].fetchedAt, t2);
  assert.equal(state.results[cacheKey("secondary", emptyPage3)].fetchedAt, t2);

  // Step 3 (Day 1, t3): Reopen cache midway through the scenario.
  // Revisit still-fresh empty page 3 before spending the last primary request.
  now = t3;
  const reopened = openSources();
  const cachedEmptyBeforeLimit = await searchAllSources(
    [reopened.primary, reopened.secondary],
    emptyPage3,
    { timeLimitMs: 10_000 },
  );
  assert.deepEqual(cachedEmptyBeforeLimit, {
    found: [
      { source: "primary", results: [], more: false },
      { source: "secondary", results: [], more: false },
    ],
    skipped: [],
  });

  // Spend primary's last Day 1 request (3/3) on continuation page 2.
  const continuation = await searchAllSources(
    [reopened.primary, reopened.secondary],
    continuationPage2,
    { timeLimitMs: 10_000 },
  );
  recordCall(
    "primary",
    continuationPage2,
    t3,
    [listing("primary", "p2-l2-c5")],
    false,
  );
  recordCall(
    "secondary",
    continuationPage2,
    t3,
    [listing("secondary", "p2-l2-c6")],
    false,
  );
  assert.deepEqual(continuation, {
    found: [
      {
        source: "primary",
        results: [listing("primary", "p2-l2-c5")],
        more: false,
      },
      {
        source: "secondary",
        results: [listing("secondary", "p2-l2-c6")],
        more: false,
      },
    ],
    skipped: [],
  });

  // Expired nonempty page 1: primary is skipped (3/3 spent), secondary fetches (4/4).
  const expiredPage1 = await searchAllSources(
    [reopened.primary, reopened.secondary],
    nonemptyPage1,
    { timeLimitMs: 10_000 },
  );
  recordCall(
    "secondary",
    nonemptyPage1,
    t3,
    [listing("secondary", "p1-l2-c7")],
    true,
  );
  assert.deepEqual(expiredPage1, {
    found: [
      {
        source: "secondary",
        results: [listing("secondary", "p1-l2-c7")],
        more: true,
      },
    ],
    skipped: [
      {
        source: "primary",
        reason: "limit-reached",
        message: "Source rate limit reached.",
        retryAt: midnight,
      },
    ],
  });

  // Direct adapter call confirms the exact limit-reached payload without calling connector.
  assert.deepEqual(await reopened.primary.search(nonemptyPage1), {
    ok: false,
    kind: "limit-reached",
    message: "Daily search limit reached for primary",
    retryAt: midnight,
  });

  // Revisit still-fresh empty page 3 while both sources are exhausted for Day 1.
  const cachedEmptyAtLimit = await searchAllSources(
    [reopened.primary, reopened.secondary],
    emptyPage3,
    { timeLimitMs: 10_000 },
  );
  assert.deepEqual(cachedEmptyAtLimit, {
    found: [
      { source: "primary", results: [], more: false },
      { source: "secondary", results: [], more: false },
    ],
    skipped: [],
  });

  // Continuation page 2 is also still served from cache while exhausted.
  const cachedContinuationAtLimit = await searchAllSources(
    [reopened.primary, reopened.secondary],
    continuationPage2,
    { timeLimitMs: 10_000 },
  );
  assert.deepEqual(cachedContinuationAtLimit, {
    found: [
      {
        source: "primary",
        results: [listing("primary", "p2-l2-c5")],
        more: false,
      },
      {
        source: "secondary",
        results: [listing("secondary", "p2-l2-c6")],
        more: false,
      },
    ],
    skipped: [],
  });

  state = await readCacheState(cachePath);
  assert.deepEqual(state.counts, {
    [countKey("primary", day1)]: 3,
    [countKey("secondary", day1)]: 4,
  });
  assert.equal(state.results[cacheKey("primary", nonemptyPage1)], undefined);
  assert.equal(
    state.results[cacheKey("secondary", nonemptyPage1)].fetchedAt,
    t3,
  );
  assert.equal(
    state.results[cacheKey("primary", continuationPage2)].fetchedAt,
    t3,
  );
  assert.equal(
    state.results[cacheKey("secondary", continuationPage2)].fetchedAt,
    t3,
  );
  assert.equal(state.results[cacheKey("primary", emptyPage3)].fetchedAt, t2);
  assert.equal(state.results[cacheKey("secondary", emptyPage3)].fetchedAt, t2);

  // Step 4 (Day 2, t4 = midnight): Repeat empty page 3 after the daily boundary while still fresh.
  now = t4;
  const cachedEmptyAfterBoundary = await searchAllSources(
    [reopened.primary, reopened.secondary],
    emptyPage3,
    { timeLimitMs: 10_000 },
  );
  assert.deepEqual(cachedEmptyAfterBoundary, {
    found: [
      { source: "primary", results: [], more: false },
      { source: "secondary", results: [], more: false },
    ],
    skipped: [],
  });

  // Nonempty page 1 on Day 2: primary refetches (expired), secondary hits cache (fetched at t3).
  const day2Page1 = await searchAllSources(
    [reopened.primary, reopened.secondary],
    nonemptyPage1,
    { timeLimitMs: 10_000 },
  );
  recordCall(
    "primary",
    nonemptyPage1,
    t4,
    [listing("primary", "p1-l2-c8")],
    true,
  );
  assert.deepEqual(day2Page1, {
    found: [
      {
        source: "primary",
        results: [listing("primary", "p1-l2-c8")],
        more: true,
      },
      {
        source: "secondary",
        results: [listing("secondary", "p1-l2-c7")],
        more: true,
      },
    ],
    skipped: [],
  });

  state = await readCacheState(cachePath);
  assert.deepEqual(state.counts, {
    [countKey("primary", day1)]: 3,
    [countKey("secondary", day1)]: 4,
    [countKey("primary", day2)]: 1,
  });
  assert.equal(state.results[cacheKey("primary", nonemptyPage1)].fetchedAt, t4);
  assert.equal(
    state.results[cacheKey("secondary", nonemptyPage1)].fetchedAt,
    t3,
  );
  assert.equal(state.results[cacheKey("primary", emptyPage3)].fetchedAt, t2);
  assert.equal(state.results[cacheKey("secondary", emptyPage3)].fetchedAt, t2);

  // Step 5 (Day 2, t5): Empty page 3 is still fresh 1ms before expiry.
  now = t5;
  const stillFreshBeforeExpiry = await searchAllSources(
    [reopened.primary, reopened.secondary],
    emptyPage3,
    { timeLimitMs: 10_000 },
  );
  assert.deepEqual(stillFreshBeforeExpiry, {
    found: [
      { source: "primary", results: [], more: false },
      { source: "secondary", results: [], more: false },
    ],
    skipped: [],
  });

  // Step 6 (Day 2, t6): Empty page 3 expires and charges Day 2 on both sources.
  now = t6;
  const refetchedEmpty = await searchAllSources(
    [reopened.primary, reopened.secondary],
    emptyPage3,
    { timeLimitMs: 10_000 },
  );
  recordCall("primary", emptyPage3, t6, [], false);
  recordCall("secondary", emptyPage3, t6, [], false);
  assert.deepEqual(refetchedEmpty, {
    found: [
      { source: "primary", results: [], more: false },
      { source: "secondary", results: [], more: false },
    ],
    skipped: [],
  });

  state = await readCacheState(cachePath);
  assert.deepEqual(state.counts, {
    [countKey("primary", day1)]: 3,
    [countKey("secondary", day1)]: 4,
    [countKey("primary", day2)]: 2,
    [countKey("secondary", day2)]: 1,
  });
  assert.equal(state.results[cacheKey("primary", emptyPage3)].fetchedAt, t6);
  assert.equal(state.results[cacheKey("secondary", emptyPage3)].fetchedAt, t6);
  assert.equal(state.results[cacheKey("primary", nonemptyPage1)].fetchedAt, t4);
  assert.equal(
    state.results[cacheKey("secondary", nonemptyPage1)].fetchedAt,
    t3,
  );

  // Every connector call matches the explicit request ledger in exact order.
  assert.deepEqual(calls, ledger);
});
