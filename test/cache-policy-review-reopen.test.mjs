import assert from "node:assert/strict";
import test from "node:test";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";
import { summarizeSourceChanges } from "../packages/picker/src/source-change-view.ts";

function memoryFile() {
  let text;
  return {
    read: async () => text,
    replace: async (next) => {
      text = next;
    },
  };
}

function source(id, dailyLimit) {
  return {
    id,
    name: "Similar Catalog",
    connector: "skillsmp",
    baseUrl: `https://${id}.example`,
    enabled: true,
    saveResults: true,
    dailyLimit,
  };
}

test("reviewed daily limit applies to a populated cache after reopen", async () => {
  const now = { value: Date.UTC(2026, 11, 30, 12) };
  const file = memoryFile();
  const before = source("catalog-primary", 3);
  const independent = source("catalog-independent", 4);
  const proposed = source("catalog-primary", 1);
  const review = summarizeSourceChanges({
    list: { format: 1, revision: 2, sources: [before, independent] },
    waiting: [proposed],
  });

  assert.equal(review.changedSources.length, 1);
  assert.equal(review.changedSources[0].active.id, "catalog-primary");
  assert.equal(review.changedSources[0].proposed.id, "catalog-primary");
  assert.equal(review.changedSources[0].dailyLimitChanged, true);
  assert.equal(review.changedSources[0].proposed.dailyLimit, 1);

  const acceptedPolicies = new Map(
    review.changedSources.map(({ proposed: accepted }) => [
      accepted.id,
      { saveToDisk: true, keepMs: 60_000, dailyLimit: accepted.dailyLimit },
    ]),
  );
  for (const unchanged of review.unchangedSources) {
    acceptedPolicies.set(unchanged.id, {
      saveToDisk: true,
      keepMs: 60_000,
      dailyLimit: unchanged.dailyLimit,
    });
  }

  const calls = { "catalog-primary": 0, "catalog-independent": 0 };
  const connectors = [before, independent].map((entry) => ({
    source: entry.id,
    async search(input) {
      calls[entry.id]++;
      return {
        ok: true,
        results: [
          {
            source: entry.id,
            name: `${entry.name}: ${input.text}`,
            listingUrl: `https://${entry.id}.example/${input.text}`,
            scores: [],
          },
        ],
        more: false,
      };
    },
  }));
  const openSources = () =>
    connectors.map((connector) =>
      createCachedSourceSearch(
        connector,
        createSearchCache({ file, now: () => now.value }),
        acceptedPolicies.get(connector.source),
      ),
    );
  const search = (sources, text) =>
    searchAllSources(
      sources,
      { text, limit: 10, page: 1 },
      { timeLimitMs: 1_000 },
    );

  const initial = await search(openSources(), "seed");
  assert.deepEqual(
    initial.found.map((entry) => entry.source),
    ["catalog-primary", "catalog-independent"],
  );
  assert.deepEqual(calls, { "catalog-primary": 1, "catalog-independent": 1 });

  const reopened = openSources();
  const freshHit = await search(reopened, "seed");
  assert.equal(freshHit.found.length, 2);
  assert.deepEqual(
    freshHit.found.map((entry) => entry.results[0].source),
    ["catalog-primary", "catalog-independent"],
  );
  assert.deepEqual(calls, { "catalog-primary": 1, "catalog-independent": 1 });

  const exhausted = await search(reopened, "different query");
  assert.deepEqual(
    exhausted.skipped.map(({ source: id, reason }) => ({ id, reason })),
    [{ id: "catalog-primary", reason: "limit-reached" }],
  );
  assert.deepEqual(
    exhausted.found.map((entry) => entry.source),
    ["catalog-independent"],
  );
  assert.deepEqual(calls, { "catalog-primary": 1, "catalog-independent": 2 });

  now.value = Date.UTC(2026, 11, 31, 0);
  const afterReset = await search(openSources(), "different query");
  assert.deepEqual(
    afterReset.found.map((entry) => entry.source),
    ["catalog-primary", "catalog-independent"],
  );
  assert.deepEqual(calls, { "catalog-primary": 2, "catalog-independent": 3 });
});
