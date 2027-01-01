import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const beforeMidnight = Date.UTC(2026, 5, 1, 23, 59, 0);
const reset = Date.UTC(2026, 5, 2, 0, 0, 0);
const nextReset = Date.UTC(2026, 5, 3, 0, 0, 0);

function memoryFile() {
  let text;
  return {
    read: async () => text,
    replace: async (next) => {
      text = next;
    },
  };
}

function cacheKey(source, input) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        source,
        input.text.trim(),
        input.owner,
        input.limit,
        input.page,
      ]),
    )
    .digest("hex");
}

function listing(source, input) {
  return {
    source,
    name: `${input.owner}-page-${input.page}`,
    listingUrl: `https://fixture.example/${input.owner}/${input.page}`,
    scores: [],
  };
}

test("warm owner pages survive quota reset and expire independently after reopen", async () => {
  const file = memoryFile();
  let now = beforeMidnight;
  const calls = [];
  const policies = {
    alpha: { saveToDisk: true, keepMs: 60_000, dailyLimit: 4 },
    beta: { saveToDisk: true, keepMs: 60_000, dailyLimit: 1 },
  };
  const openSources = () => {
    const cache = createSearchCache({ file, now: () => now });
    return Object.keys(policies).map((source) =>
      createCachedSourceSearch(
        {
          source,
          async search(input) {
            calls.push({
              source,
              owner: input.owner,
              page: input.page,
              at: now,
            });
            return {
              ok: true,
              results: [listing(source, input)],
              more: false,
              dropped: 0,
            };
          },
        },
        cache,
        policies[source],
      ),
    );
  };
  const query = async (sources, source, owner, page = 1) =>
    combineSearchResults(
      await searchAllSources(
        sources.filter((candidate) => candidate.source === source),
        { text: "fixture lookup", owner, limit: 5, page },
        { timeLimitMs: 1_000 },
      ),
    );
  const assertCalls = (expected) =>
    assert.deepEqual(
      calls.map(({ source, owner, page, at }) => [source, owner, page, at]),
      expected,
    );

  let sources = openSources();
  const initialPages = [
    ["red", 1, 0],
    ["red", 2, 30_000],
    ["blue", 1, 35_000],
    ["blue", 2, 40_000],
  ];
  for (const [owner, page, elapsed] of initialPages) {
    now = beforeMidnight + elapsed;
    const result = await query(sources, "alpha", owner, page);
    assert.equal(result.skipped.length, 0);
    assert.deepEqual(
      result.results.map(({ name }) => name),
      [`${owner}-page-${page}`],
    );
  }
  now = beforeMidnight + 45_000;
  const betaFirst = await query(sources, "beta", "red", 1);
  assert.equal(betaFirst.skipped.length, 0);

  const alphaDayOneBlocked = await query(sources, "alpha", "green", 1);
  assert.deepEqual(alphaDayOneBlocked.skipped, [
    {
      source: "alpha",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: reset,
    },
  ]);
  assert.deepEqual(
    calls.map(({ source }) => source),
    ["alpha", "alpha", "alpha", "alpha", "beta"],
  );

  now = reset;
  sources = openSources();
  for (const [owner, page] of [
    ["red", 2],
    ["blue", 1],
    ["blue", 2],
  ]) {
    const result = await query(sources, "alpha", owner, page);
    assert.equal(result.skipped.length, 0);
    assert.deepEqual(
      result.results.map(({ name }) => name),
      [`${owner}-page-${page}`],
    );
  }
  const betaCacheHit = await query(sources, "beta", "red", 1);
  assert.equal(betaCacheHit.skipped.length, 0);

  // The entries were fetched at different times, so page one expires before page two.
  now = reset + 15_000;
  sources = openSources();
  const expiredRedPageOne = await query(sources, "alpha", "red", 1);
  assert.equal(expiredRedPageOne.skipped.length, 0);
  assert.equal(expiredRedPageOne.results[0].name, "red-page-1");
  const newOwner = await query(sources, "alpha", "green", 1);
  assert.equal(newOwner.skipped.length, 0);
  assert.equal(newOwner.results[0].name, "green-page-1");
  const newOwnerPageTwo = await query(sources, "alpha", "green", 2);
  assert.equal(newOwnerPageTwo.skipped.length, 0);
  assert.equal(newOwnerPageTwo.results[0].name, "green-page-2");
  const anotherNewOwner = await query(sources, "alpha", "yellow", 1);
  assert.equal(anotherNewOwner.skipped.length, 0);
  assert.equal(anotherNewOwner.results[0].name, "yellow-page-1");
  const betaNewDay = await query(sources, "beta", "green", 1);
  assert.equal(betaNewDay.skipped.length, 0);
  assert.equal(betaNewDay.results[0].name, "green-page-1");

  now = reset + 30_000;
  sources = openSources();
  const expiredRedPageTwo = await query(sources, "alpha", "red", 2);
  assert.deepEqual(expiredRedPageTwo.skipped, [
    {
      source: "alpha",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: nextReset,
    },
  ]);
  const alphaCachedPage = await query(sources, "alpha", "blue", 1);
  assert.equal(alphaCachedPage.skipped.length, 0);
  const betaBlocked = await query(sources, "beta", "blue", 1);
  assert.deepEqual(betaBlocked.skipped, [
    {
      source: "beta",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: nextReset,
    },
  ]);

  assertCalls([
    ["alpha", "red", 1, beforeMidnight],
    ["alpha", "red", 2, beforeMidnight + 30_000],
    ["alpha", "blue", 1, beforeMidnight + 35_000],
    ["alpha", "blue", 2, beforeMidnight + 40_000],
    ["beta", "red", 1, beforeMidnight + 45_000],
    ["alpha", "red", 1, reset + 15_000],
    ["alpha", "green", 1, reset + 15_000],
    ["alpha", "green", 2, reset + 15_000],
    ["alpha", "yellow", 1, reset + 15_000],
    ["beta", "green", 1, reset + 15_000],
  ]);

  const state = JSON.parse(await file.read());
  assert.deepEqual(state.counts, {
    '["alpha","2026-06-01"]': 4,
    '["beta","2026-06-01"]': 1,
    '["alpha","2026-06-02"]': 4,
    '["beta","2026-06-02"]': 1,
  });
  assert.equal(
    state.results[
      cacheKey("alpha", {
        text: "fixture lookup",
        owner: "green",
        limit: 5,
        page: 1,
      })
    ].fetchedAt,
    reset + 15_000,
  );
});
