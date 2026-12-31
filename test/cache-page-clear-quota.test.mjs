import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

async function sandbox(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "page-clear-quota-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function listing(source, page, request) {
  return {
    source,
    name: `${source}-page-${page}-request-${request}`,
    listingUrl: `https://example.test/${source}/${page}/${request}`,
    scores: [],
  };
}

test("clearing paginated results preserves source quotas across a reopened parallel search", async (t) => {
  const cachePath = join(await sandbox(t), "search-cache.json");
  const now = Date.UTC(2026, 11, 30, 15, 0, 0);
  const policies = {
    "paged-source": { saveToDisk: true, keepMs: 60_000, dailyLimit: 3 },
    "control-source": { saveToDisk: true, keepMs: 60_000, dailyLimit: 3 },
  };
  const calls = { "paged-source": [], "control-source": [] };
  const connectors = Object.keys(policies).map((source) => ({
    source,
    async search(input) {
      const request = calls[source].length + 1;
      calls[source].push(input.page);
      return {
        ok: true,
        results: [listing(source, input.page, request)],
        more: input.page < 2,
        dropped: 0,
      };
    },
  }));
  const makeSources = (cache) =>
    connectors.map((connector) =>
      createCachedSourceSearch(connector, cache, policies[connector.source]),
    );
  const query = { text: "fixture query", limit: 5 };
  const cache = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: () => now,
  });
  const sources = makeSources(cache);

  const firstPage = await sources[0].search({ ...query, page: 1 });
  const secondPage = await sources[0].search({ ...query, page: 2 });
  const controlPage = await sources[1].search({ ...query, page: 1 });
  assert.deepEqual(calls, { "paged-source": [1, 2], "control-source": [1] });

  for (const [source, page, expected] of [
    [sources[0], 1, firstPage],
    [sources[0], 2, secondPage],
    [sources[1], 1, controlPage],
  ]) {
    const hit = await source.search({ ...query, page });
    assert.deepEqual(hit.results, expected.results);
  }
  assert.deepEqual(calls, { "paged-source": [1, 2], "control-source": [1] });

  await cache.clear();
  const reopened = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: () => now,
  });
  const reopenedSources = makeSources(reopened);

  const refreshedFirstPage = await searchAllSources(
    reopenedSources,
    { ...query, page: 1 },
    { timeLimitMs: 10_000 },
  );
  assert.deepEqual(
    refreshedFirstPage.found.map(({ source, results }) => [
      source,
      results[0].name,
    ]),
    [
      ["paged-source", "paged-source-page-1-request-3"],
      ["control-source", "control-source-page-1-request-2"],
    ],
  );
  assert.deepEqual(refreshedFirstPage.skipped, []);
  assert.deepEqual(calls, {
    "paged-source": [1, 2, 1],
    "control-source": [1, 1],
  });

  const firstPageHit = await reopenedSources[0].search({ ...query, page: 1 });
  assert.equal(firstPageHit.results[0].name, "paged-source-page-1-request-3");
  assert.deepEqual(calls, {
    "paged-source": [1, 2, 1],
    "control-source": [1, 1],
  });

  const refreshedSecondPage = await searchAllSources(
    reopenedSources,
    { ...query, page: 2 },
    { timeLimitMs: 10_000 },
  );
  assert.deepEqual(
    refreshedSecondPage.found.map(({ source, results }) => [
      source,
      results[0].name,
    ]),
    [["control-source", "control-source-page-2-request-3"]],
  );
  assert.deepEqual(
    refreshedSecondPage.skipped.map(({ source, reason, message }) => [
      source,
      reason,
      message,
    ]),
    [["paged-source", "limit-reached", "Source rate limit reached."]],
  );
  assert.deepEqual(calls, {
    "paged-source": [1, 2, 1],
    "control-source": [1, 1, 2],
  });
});
