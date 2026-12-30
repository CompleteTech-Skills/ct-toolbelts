import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const input = { text: "fixture query", limit: 20, page: 1 };

const compareCodeUnit = (left, right) =>
  left < right ? -1 : left > right ? 1 : 0;

const fixtures = {
  alpha: [
    {
      source: "alpha",
      name: "shared",
      listingUrl: "https://alpha.example/shared",
      repo: "github.com/example/skills",
      path: "shared",
      contentHash: "hidden-origin-hash",
    },
    {
      source: "alpha",
      name: "ambiguous",
      listingUrl: "https://alpha.example/ambiguous",
      repo: "github.com/example/skills",
      path: "ambiguous-a",
      contentHash: "ambiguous-hash",
    },
    {
      source: "alpha",
      name: "same-name",
      listingUrl: "https://alpha.example/same-name",
      repo: "github.com/example/skills",
      path: "folder-one",
    },
    {
      source: "alpha",
      name: "locale-z",
      listingUrl: "https://alpha.example/z",
    },
    {
      source: "alpha",
      name: "locale-umlaut",
      listingUrl: "https://alpha.example/ä",
    },
  ],
  beta: [
    {
      source: "beta",
      name: "shared",
      listingUrl: "https://beta.example/shared",
      contentHash: "hidden-origin-hash",
    },
    {
      source: "beta",
      name: "ambiguous",
      listingUrl: "https://beta.example/ambiguous",
      repo: "github.com/example/skills",
      path: "ambiguous-b",
      contentHash: "ambiguous-hash",
    },
    {
      source: "beta",
      name: "same-name",
      listingUrl: "https://beta.example/same-name",
      repo: "github.com/example/skills",
      path: "folder-two",
    },
  ],
  gamma: [
    {
      source: "gamma",
      name: "ambiguous",
      listingUrl: "https://gamma.example/ambiguous",
      contentHash: "ambiguous-hash",
    },
  ],
};

const policies = {
  alpha: { saveToDisk: true, keepMs: 10 },
  beta: { saveToDisk: true, keepMs: 10_000 },
  gamma: { saveToDisk: true, keepMs: 10_000 },
};

function sources(cache, calls) {
  return Object.entries(fixtures).map(([source, results]) =>
    createCachedSourceSearch(
      {
        source,
        async search() {
          calls[source]++;
          return { ok: true, results, more: false, dropped: 0 };
        },
      },
      cache,
      policies[source],
    ),
  );
}

async function combined(sourcesToSearch) {
  return combineSearchResults(
    await searchAllSources(sourcesToSearch, input, { timeLimitMs: 1_000 }),
  );
}

test("duplicate resolution is stable after reopening a mixed search cache", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "merge-after-cache-replay-"));
  const cachePath = join(await realpath(temporary), "search-cache.json");
  t.after(() => rm(temporary, { recursive: true, force: true }));

  let now = 1_000;
  const firstCalls = { alpha: 0, beta: 0, gamma: 0 };
  const firstCache = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: () => now,
  });
  const first = await combined(sources(firstCache, firstCalls));
  assert.deepEqual(firstCalls, { alpha: 1, beta: 1, gamma: 1 });

  now = 2_000;
  const replayCalls = { alpha: 0, beta: 0, gamma: 0 };
  const reopenedCache = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: () => now,
  });
  const replay = await combined(sources(reopenedCache, replayCalls));

  assert.deepEqual(replay, first);
  assert.deepEqual(replayCalls, { alpha: 1, beta: 0, gamma: 0 });
  assert.equal(first.results.length, 8);

  const membership = first.results.map(({ id, origin, foundOn, listings }) => ({
    id,
    origin,
    foundOn,
    listings,
  }));
  assert.deepEqual(
    membership,
    replay.results.map(({ id, origin, foundOn, listings }) => ({
      id,
      origin,
      foundOn,
      listings,
    })),
  );

  const hiddenOrigin = first.results.find(
    (group) =>
      group.foundOn.includes("beta") &&
      group.foundOn.includes("alpha") &&
      group.listings.some(
        (listing) =>
          listing.contentHash === "hidden-origin-hash" && !listing.repo,
      ),
  );
  assert.deepEqual(hiddenOrigin?.origin, {
    repo: "github.com/example/skills",
    path: "shared",
  });

  const hiddenAmbiguous = first.results.find((group) =>
    group.listings.some((listing) => listing.source === "gamma"),
  );
  assert.equal(hiddenAmbiguous?.origin, null);
  assert.deepEqual(hiddenAmbiguous?.foundOn, ["gamma"]);

  const sameNameFolders = first.results.filter(
    (group) => group.name === "same-name",
  );
  assert.equal(sameNameFolders.length, 2);
  assert.deepEqual(sameNameFolders.map((group) => group.origin?.path).sort(), [
    "folder-one",
    "folder-two",
  ]);

  const originals = Object.values(fixtures).flat();
  const preserved = first.results.flatMap((group) => group.listings);
  assert.equal(preserved.length, originals.length);
  const preservedKeys = [...preserved]
    .map((listing) => `${listing.source}/${listing.listingUrl}`)
    .sort(compareCodeUnit);
  assert.ok(
    preservedKeys.indexOf("alpha/https://alpha.example/z") <
      preservedKeys.indexOf("alpha/https://alpha.example/ä"),
  );
  assert.deepEqual(
    [...preserved].sort((a, b) =>
      compareCodeUnit(
        `${a.source}/${a.listingUrl}`,
        `${b.source}/${b.listingUrl}`,
      ),
    ),
    [...originals].sort((a, b) =>
      compareCodeUnit(
        `${a.source}/${a.listingUrl}`,
        `${b.source}/${b.listingUrl}`,
      ),
    ),
  );
  assert.equal(
    new Set(
      preserved.map((listing) => `${listing.source}/${listing.listingUrl}`),
    ).size,
    originals.length,
  );
});
