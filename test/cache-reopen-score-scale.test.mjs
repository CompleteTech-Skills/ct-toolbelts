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

const DAY = Date.UTC(2026, 11, 30, 12);
const NEXT_DAY = Date.UTC(2026, 11, 31, 12);
const NEXT_MIDNIGHT = Date.UTC(2026, 11, 31);
const ORIGINAL = { text: "shared listing", limit: 10, page: 1 };

function listing(source, scores) {
  return {
    source,
    name: "Same listing",
    listingUrl: "https://example.test/same-listing",
    scores,
  };
}

test("reopened cache preserves source score scales across hits, expiry, and day reset", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "cq-score-"));
  const directory = await realpath(temporary);
  t.after(() => rm(directory, { recursive: true, force: true }));
  const cachePath = join(directory, "search-cache.json");
  let now = DAY;
  let revised = false;
  const calls = { alpha: [], beta: [] };
  const cache = () =>
    createSearchCache({ file: nodeCacheFile(cachePath), now: () => now });
  const connector = (source) => ({
    source,
    async search(input) {
      calls[source].push(input.text);
      const max = revised ? (source === "alpha" ? 20 : 200) : 100;
      return {
        ok: true,
        results: [
          listing(source, [
            { label: "Rating", value: source === "alpha" ? 7 : 70, max },
            {
              label: "Grade",
              value: source === "alpha" ? "Gold" : "Silver",
            },
          ]),
        ],
        more: false,
        dropped: 0,
      };
    },
  });
  const makeSources = (handle) => [
    createCachedSourceSearch(connector("alpha"), handle, {
      saveToDisk: true,
      keepMs: 1_000,
      dailyLimit: 2,
    }),
    createCachedSourceSearch(connector("beta"), handle, {
      saveToDisk: true,
      keepMs: 10_000,
      dailyLimit: 2,
    }),
  ];
  // Allow for serialized file locks and writes on slower Windows runners.
  const search = (sources, input) =>
    searchAllSources(sources, input, { timeLimitMs: 30_000 });
  const expectScores = (result, expected) => {
    assert.deepEqual(
      Object.fromEntries(
        result.found.map(({ source, results }) => [source, results[0].scores]),
      ),
      expected,
    );
  };
  const initialScores = {
    alpha: [
      { label: "Rating", value: 7, max: 100 },
      { label: "Grade", value: "Gold" },
    ],
    beta: [
      { label: "Rating", value: 70, max: 100 },
      { label: "Grade", value: "Silver" },
    ],
  };

  const firstSources = makeSources(cache());
  const first = await search(firstSources, ORIGINAL);
  expectScores(first, initialScores);
  assert.deepEqual(first.skipped, []);

  now += 10;
  const unrelated = await search([firstSources[0]], {
    ...ORIGINAL,
    text: "unrelated query",
  });
  assert.equal(unrelated.found[0].source, "alpha");
  assert.deepEqual(calls, {
    alpha: ["shared listing", "unrelated query"],
    beta: ["shared listing"],
  });

  const reopenedSources = makeSources(cache());
  // Simulate a slow disk read without advancing the cache's UTC clock.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pendingHit = search(reopenedSources, ORIGINAL);
  t.mock.timers.tick(1_001);
  const reopenedHit = await pendingHit;
  t.mock.timers.reset();
  assert.deepEqual(reopenedHit.skipped, []);
  expectScores(reopenedHit, initialScores);
  assert.deepEqual(calls.alpha, ["shared listing", "unrelated query"]);
  assert.deepEqual(calls.beta, ["shared listing"]);

  now = DAY + 1_001;
  const partial = await search(makeSources(cache()), ORIGINAL);
  assert.deepEqual(partial.skipped, [
    {
      source: "alpha",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: NEXT_MIDNIGHT,
    },
  ]);
  expectScores(partial, { beta: initialScores.beta });
  assert.deepEqual(calls.alpha, ["shared listing", "unrelated query"]);
  assert.deepEqual(calls.beta, ["shared listing"]);

  now = NEXT_DAY;
  revised = true;
  const nextDay = await search(makeSources(cache()), ORIGINAL);
  expectScores(nextDay, {
    alpha: [
      { label: "Rating", value: 7, max: 20 },
      { label: "Grade", value: "Gold" },
    ],
    beta: [
      { label: "Rating", value: 70, max: 200 },
      { label: "Grade", value: "Silver" },
    ],
  });
  assert.deepEqual(nextDay.skipped, []);
  assert.deepEqual(calls, {
    alpha: ["shared listing", "unrelated query", "shared listing"],
    beta: ["shared listing", "shared listing"],
  });
});
