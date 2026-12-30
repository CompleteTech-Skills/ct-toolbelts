import test from "node:test";
import assert from "node:assert/strict";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { continueSourcePages } from "../packages/core/src/source-page-continuation.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

function memoryFile() {
  let text;
  return {
    read: async () => text,
    replace: async (next) => {
      text = next;
    },
  };
}

function listing(source, page) {
  return {
    source,
    name: `${source}-page-${page}`,
    listingUrl: `https://example.test/${source}/${page}`,
    scores: [],
  };
}

test("continuation shares cached pages and preserves daily quota across cache recreation", async () => {
  const file = memoryFile();
  const utcDay = Date.UTC(2026, 11, 30, 23, 59, 58);
  let now = utcDay;
  const calls = { budget: [], healthy: [] };
  const connectors = [
    {
      source: "budget",
      async search(input) {
        calls.budget.push(input.page);
        return {
          ok: true,
          results: [listing("budget", input.page)],
          more: true,
          dropped: 0,
        };
      },
    },
    {
      source: "healthy",
      async search(input) {
        calls.healthy.push(input.page);
        return {
          ok: true,
          results: [listing("healthy", input.page)],
          more: true,
          dropped: 0,
        };
      },
    },
  ];
  const makeSources = (cache) =>
    connectors.map((connector) =>
      createCachedSourceSearch(
        connector,
        cache,
        connector.source === "budget"
          ? { saveToDisk: true, keepMs: 1000, dailyLimit: 2 }
          : { saveToDisk: true, keepMs: 1000 },
      ),
    );
  const cache = createSearchCache({ file, now: () => now });
  const sources = makeSources(cache);
  const input = { text: "query", limit: 5 };

  const pageOne = await Promise.all(
    sources.map((source) => source.search({ ...input, page: 1 })),
  );
  assert.deepEqual(
    pageOne.map((answer) => answer.ok),
    [true, true],
  );
  let state = await continueSourcePages(
    sources,
    input,
    {
      progress: [
        { source: "budget", page: 1, results: pageOne[0].results, more: true },
        { source: "healthy", page: 1, results: pageOne[1].results, more: true },
      ],
      skipped: [],
    },
    { timeLimitMs: 1000 },
  );
  assert.deepEqual(calls.budget, [1, 2]);
  assert.deepEqual(calls.healthy, [1, 2]);
  assert.equal(
    state.progress.find(({ source }) => source === "budget").page,
    2,
  );

  const repeatedPageOne = await sources[0].search({ ...input, page: 1 });
  const repeatedPageTwo = await sources[0].search({ ...input, page: 2 });
  assert.deepEqual(
    [repeatedPageOne.results[0].name, repeatedPageTwo.results[0].name],
    ["budget-page-1", "budget-page-2"],
  );
  assert.deepEqual(calls.budget, [1, 2]);

  const recreatedCache = createSearchCache({ file, now: () => now });
  const recreatedSources = makeSources(recreatedCache);
  assert.equal(
    (await recreatedSources[0].search({ ...input, page: 2 })).results[0].name,
    "budget-page-2",
  );
  state = await continueSourcePages(recreatedSources, input, state, {
    timeLimitMs: 1000,
  });
  assert.deepEqual(
    state.skipped.map(({ source, reason }) => [source, reason]),
    [["budget", "limit-reached"]],
  );
  assert.deepEqual(
    state.found.map(({ source, results }) => [
      source,
      results.map(({ name }) => name),
    ]),
    [
      ["budget", ["budget-page-1", "budget-page-2"]],
      ["healthy", ["healthy-page-1", "healthy-page-2", "healthy-page-3"]],
    ],
  );
  assert.deepEqual(calls.budget, [1, 2]);
  assert.deepEqual(calls.healthy, [1, 2, 3]);

  // Expiring saved pages does not restore the source's daily request budget.
  now += 1001;
  const expiredPage = await recreatedSources[0].search({ ...input, page: 1 });
  assert.equal(expiredPage.ok, false);
  assert.equal(expiredPage.kind, "limit-reached");
  assert.deepEqual(calls.budget, [1, 2]);

  // UTC midnight resets the budget even though the page cache has expired.
  now = Date.UTC(2026, 11, 31, 0, 0, 1);
  const retriedPage = await recreatedSources[0].search({ ...input, page: 3 });
  assert.equal(retriedPage.ok, true);
  assert.deepEqual(calls.budget, [1, 2, 3]);
});
