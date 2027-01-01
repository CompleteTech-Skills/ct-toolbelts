import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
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

const queryText = "shared skill";
const pageOneInput = { text: queryText, limit: 10, page: 1 };
const pageTwoInput = { text: queryText, limit: 10, page: 2 };

const startTime = Date.UTC(2026, 5, 1, 23, 30, 0);
const resetTime = Date.UTC(2026, 5, 2, 0, 0, 0);
const nextResetTime = Date.UTC(2026, 5, 3, 0, 0, 0);
const firstDay = "2026-06-01";
const secondDay = "2026-06-02";

const alphaPageOne = {
  source: "alpha",
  name: "shared-tool",
  listingUrl: "https://alpha.example/skills/shared-tool",
  repo: "github.com/example/skills",
  path: "skills/shared-tool",
  scores: [{ label: "stars", value: 12 }],
};

const betaPageOne = {
  source: "beta",
  name: "shared-tool",
  listingUrl: "https://beta.example/skills/shared-tool",
  repo: "github.com/example/skills",
  path: "skills/shared-tool",
  scores: [{ label: "stars", value: 12 }],
};

const alphaPageTwo = {
  source: "alpha",
  name: "alpha-only-tool",
  listingUrl: "https://alpha.example/skills/alpha-only-tool",
  repo: "github.com/example/skills",
  path: "skills/alpha-only-tool",
  scores: [{ label: "stars", value: 5 }],
};

const betaPageTwo = {
  source: "beta",
  name: "beta-only-tool",
  listingUrl: "https://beta.example/skills/beta-only-tool",
  repo: "github.com/example/skills",
  path: "skills/beta-only-tool",
  scores: [{ label: "stars", value: 9 }],
};

const dayKey = (source, day) => JSON.stringify([source, day]);

async function createTempCachePath(t) {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "quota-merged-page-reopen-")),
  );
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, "search-cache.json");
}

function makeSources(cache, policies, calls) {
  const pages = {
    alpha: {
      1: { results: [alphaPageOne], more: true },
      2: { results: [alphaPageTwo], more: false },
    },
    beta: {
      1: { results: [betaPageOne], more: true },
      2: { results: [betaPageTwo], more: false },
    },
  };

  return ["alpha", "beta"].map((source) =>
    createCachedSourceSearch(
      {
        source,
        async search(input) {
          const page = input.page ?? 1;
          calls[source].push(page);
          const reply = pages[source][page];
          return {
            ok: true,
            results: structuredClone(reply.results),
            more: reply.more,
            dropped: 0,
          };
        },
      },
      cache,
      policies[source],
    ),
  );
}

async function runCombined(sources, input) {
  return combineSearchResults(
    await searchAllSources(sources, input, { timeLimitMs: 30_000 }),
  );
}

async function readState(cachePath) {
  return JSON.parse(await readFile(cachePath, "utf8"));
}

test("daily limit persists across reopened handles and only missing page two is fetched after reset", async (t) => {
  const cachePath = await createTempCachePath(t);
  let now = startTime;
  const calls = { alpha: [], beta: [] };
  const policies = {
    alpha: { saveToDisk: true, keepMs: 3_600_000, dailyLimit: 1 },
    beta: { saveToDisk: true, keepMs: 3_600_000, dailyLimit: 5 },
  };
  const openCache = () =>
    createSearchCache({ file: nodeCacheFile(cachePath), now: () => now });

  // Initial pass: both sources answer page 1; alpha hits its daily limit on page 2.
  const firstSources = makeSources(openCache(), policies, calls);
  const firstPageOne = await runCombined(firstSources, pageOneInput);
  assert.deepEqual(calls, { alpha: [1], beta: [1] });
  assert.equal(firstPageOne.results.length, 1);
  assert.deepEqual(firstPageOne.results[0].foundOn, ["alpha", "beta"]);
  assert.deepEqual(firstPageOne.moreSources, ["alpha", "beta"]);
  assert.deepEqual(firstPageOne.skipped, []);

  const firstPageTwo = await runCombined(firstSources, pageTwoInput);
  assert.deepEqual(calls, { alpha: [1], beta: [1, 2] });
  assert.equal(firstPageTwo.results.length, 1);
  assert.deepEqual(firstPageTwo.results[0].foundOn, ["beta"]);
  assert.equal(firstPageTwo.results[0].name, "beta-only-tool");
  assert.deepEqual(firstPageTwo.moreSources, []);
  assert.deepEqual(firstPageTwo.skipped, [
    {
      source: "alpha",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: resetTime,
    },
  ]);

  const stateBeforeReopen = await readState(cachePath);
  assert.equal(stateBeforeReopen.counts[dayKey("alpha", firstDay)], 1);
  assert.equal(stateBeforeReopen.counts[dayKey("beta", firstDay)], 2);

  // Repeat both queries through fresh handles at the same fixed clock.
  const replayPageOneSources = makeSources(openCache(), policies, calls);
  const replayPageOne = await runCombined(replayPageOneSources, pageOneInput);
  assert.deepEqual(calls, { alpha: [1], beta: [1, 2] });
  assert.deepEqual(replayPageOne, firstPageOne);
  assert.deepEqual(replayPageOne.results[0].foundOn, ["alpha", "beta"]);

  const replayPageTwoSources = makeSources(openCache(), policies, calls);
  const replayPageTwo = await runCombined(replayPageTwoSources, pageTwoInput);
  assert.deepEqual(calls, { alpha: [1], beta: [1, 2] });
  assert.deepEqual(replayPageTwo, firstPageTwo);
  assert.deepEqual(replayPageTwo.results[0].foundOn, ["beta"]);
  assert.deepEqual(replayPageTwo.skipped, [
    {
      source: "alpha",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: resetTime,
    },
  ]);

  // Advance to the UTC midnight reset: cached page 1 and beta page 2 stay cached; only missing alpha page 2 is fetched.
  now = resetTime;
  const resetPageOne = await runCombined(
    makeSources(openCache(), policies, calls),
    pageOneInput,
  );
  assert.deepEqual(calls, { alpha: [1], beta: [1, 2] });
  assert.deepEqual(resetPageOne.results[0].foundOn, ["alpha", "beta"]);
  assert.deepEqual(resetPageOne.skipped, []);

  const resetPageTwo = await runCombined(
    makeSources(openCache(), policies, calls),
    pageTwoInput,
  );
  assert.deepEqual(calls, { alpha: [1, 2], beta: [1, 2] });
  assert.deepEqual(resetPageTwo.skipped, []);
  assert.deepEqual(
    resetPageTwo.results.map((entry) => ({
      name: entry.name,
      foundOn: entry.foundOn,
    })),
    [
      { name: "alpha-only-tool", foundOn: ["alpha"] },
      { name: "beta-only-tool", foundOn: ["beta"] },
    ],
  );

  const stateAfterReset = await readState(cachePath);
  assert.equal(stateAfterReset.counts[dayKey("alpha", secondDay)], 1);
  assert.equal(stateAfterReset.counts[dayKey("beta", secondDay)], undefined);
});

test("expired page one is refetched after reset while peer stays cached and new quota applies", async (t) => {
  const cachePath = await createTempCachePath(t);
  let now = startTime;
  const calls = { alpha: [], beta: [] };
  const policies = {
    alpha: { saveToDisk: true, keepMs: 1_800_000, dailyLimit: 1 },
    beta: { saveToDisk: true, keepMs: 3_600_000, dailyLimit: 5 },
  };
  const openCache = () =>
    createSearchCache({ file: nodeCacheFile(cachePath), now: () => now });

  const initialSources = makeSources(openCache(), policies, calls);
  const firstPageOne = await runCombined(initialSources, pageOneInput);
  assert.deepEqual(firstPageOne.skipped, []);
  assert.deepEqual(firstPageOne.results[0].foundOn, ["alpha", "beta"]);

  const firstPageTwo = await runCombined(initialSources, pageTwoInput);
  assert.deepEqual(firstPageTwo.results[0].foundOn, ["beta"]);
  assert.equal(firstPageTwo.skipped[0].retryAt, resetTime);
  assert.deepEqual(calls, { alpha: [1], beta: [1, 2] });

  // At reset, alpha's page 1 has expired (1_800_000 ms elapsed) while beta's pages remain fresh.
  now = resetTime;
  const resetSources = makeSources(openCache(), policies, calls);
  const resetPageOne = await runCombined(resetSources, pageOneInput);
  assert.deepEqual(calls, { alpha: [1, 1], beta: [1, 2] });
  assert.deepEqual(resetPageOne.skipped, []);
  assert.deepEqual(resetPageOne.results[0].foundOn, ["alpha", "beta"]);
  assert.deepEqual(resetPageOne.skipped, []);

  // Refetching alpha's expired page 1 consumed its new day allowance; beta page 2 is still cached.
  const resetPageTwo = await runCombined(resetSources, pageTwoInput);
  assert.deepEqual(calls, { alpha: [1, 1], beta: [1, 2] });
  assert.deepEqual(resetPageTwo.results[0].foundOn, ["beta"]);
  assert.deepEqual(resetPageTwo.skipped, [
    {
      source: "alpha",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: nextResetTime,
    },
  ]);

  const stateAfterReset = await readState(cachePath);
  assert.equal(stateAfterReset.counts[dayKey("alpha", firstDay)], 1);
  assert.equal(stateAfterReset.counts[dayKey("alpha", secondDay)], 1);
  assert.equal(stateAfterReset.counts[dayKey("beta", firstDay)], 2);
  assert.equal(stateAfterReset.counts[dayKey("beta", secondDay)], undefined);
});
