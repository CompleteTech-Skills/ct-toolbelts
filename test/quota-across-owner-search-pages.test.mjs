import assert from "node:assert/strict";
import test from "node:test";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const source = "fixture-catalog";
const queryText = "lint check";
const beforeReset = Date.UTC(2026, 7, 10, 23, 59, 0);
const reset = Date.UTC(2026, 7, 11, 0, 0, 0);
const nextReset = Date.UTC(2026, 7, 12, 0, 0, 0);

// Fixture-only policy values (not provider quotas).
const policy = {
  saveToDisk: true,
  keepMs: 60_000,
  dailyLimit: 4,
};

function memoryFile() {
  let text;
  return {
    read: async () => text,
    replace: async (next) => {
      text = next;
    },
  };
}

function variantId(input) {
  return `${input.owner ?? "unfiltered"}-l${input.limit}-p${input.page}`;
}

function listing(id) {
  return {
    source,
    name: id,
    listingUrl: `https://fixture.example/${source}/${id}`,
    scores: [],
  };
}

function fixtureResults(input) {
  const prefix = variantId(input);
  const more = input.page === 1 && input.owner !== "beta";
  const count = input.limit === 3 ? 3 : 2;
  const results = Array.from({ length: count }, (_, index) =>
    listing(`${prefix}-${index + 1}`),
  );
  return { results, more };
}

test("daily quota holds across unfiltered and owner search variants with different page sizes", async () => {
  const file = memoryFile();
  let now = beforeReset;
  const calls = [];

  const connector = {
    source,
    async search(input) {
      calls.push({
        text: input.text,
        owner: input.owner,
        limit: input.limit,
        page: input.page,
        at: now,
      });
      const { results, more } = fixtureResults(input);
      return { ok: true, results, more, dropped: 0 };
    },
  };

  const handleA = createCachedSourceSearch(
    connector,
    createSearchCache({ file, now: () => now }),
    policy,
  );
  const handleB = createCachedSourceSearch(
    connector,
    createSearchCache({ file, now: () => now }),
    policy,
  );

  const unfilteredL2P1 = { text: queryText, limit: 2, page: 1 };
  const alphaL3P1 = { text: queryText, owner: "alpha", limit: 3, page: 1 };
  const betaL5P1 = { text: queryText, owner: "beta", limit: 5, page: 1 };
  const unfilteredL2P2 = { text: queryText, limit: 2, page: 2 };
  const alphaL3P2 = { text: queryText, owner: "alpha", limit: 3, page: 2 };
  const betaL2P1 = { text: queryText, owner: "beta", limit: 2, page: 1 };
  const unfilteredL5P1 = { text: queryText, limit: 5, page: 1 };

  const expectHit = async (handle, input) => {
    const expected = fixtureResults(input);
    const answer = await handle.search(input);
    assert.equal(answer.ok, true);
    assert.equal(answer.more, expected.more);
    assert.deepEqual(
      answer.results.map((item) => item.name),
      expected.results.map((item) => item.name),
    );
  };

  const expectQuota = async (handle, input, retryAt) => {
    assert.deepEqual(await handle.search(input), {
      ok: false,
      kind: "limit-reached",
      message: `Daily search limit reached for ${source}`,
      retryAt,
    });
  };

  // Day 1: alternate between unfiltered and two owner filters with different page sizes.
  await expectHit(handleA, unfilteredL2P1);
  now = beforeReset + 5_000;
  await expectHit(handleB, alphaL3P1);
  now = beforeReset + 10_000;
  await expectHit(handleA, betaL5P1);
  now = beforeReset + 45_000;
  // Spend the last request of day 1 on an unfiltered second page.
  await expectHit(handleB, unfilteredL2P2);

  // Repeat cached variants across both handles without consuming calls.
  now = beforeReset + 50_000;
  await expectHit(handleB, unfilteredL2P1);
  await expectHit(handleA, alphaL3P1);
  await expectHit(handleB, betaL5P1);
  await expectHit(handleA, unfilteredL2P2);
  assert.equal(calls.length, 4);

  // Uncached pages and page sizes are blocked on both handles with exact retry time.
  await expectQuota(handleA, alphaL3P2, reset);
  await expectQuota(handleB, betaL2P1, reset);
  await expectQuota(handleA, unfilteredL5P1, reset);
  assert.equal(calls.length, 4);

  // Advance past the UTC daily reset while only unfilteredL2P2 remains fresh (age 30s < 60s).
  now = reset + 15_000;
  await expectHit(handleA, unfilteredL2P2);
  await expectHit(handleB, unfilteredL2P2);
  assert.equal(calls.length, 4);

  // Only expired or uncached misses consume the new day's allowance.
  await expectHit(handleA, unfilteredL2P1);
  await expectHit(handleB, unfilteredL2P1);
  assert.equal(calls.length, 5);

  await expectHit(handleB, alphaL3P1);
  await expectHit(handleA, betaL2P1);
  // The pre-reset fresh page still serves from cache without spending allowance.
  await expectHit(handleA, unfilteredL2P2);
  assert.equal(calls.length, 7);

  // Spend the last request of day 2 on alpha's second page.
  await expectHit(handleB, alphaL3P2);
  assert.equal(calls.length, 8);

  // Further misses on either handle are blocked until the next reset.
  await expectQuota(handleA, betaL5P1, nextReset);
  await expectQuota(handleB, unfilteredL5P1, nextReset);
  // Fresh entries from both day 1 and day 2 remain readable.
  await expectHit(handleA, alphaL3P1);
  await expectHit(handleB, unfilteredL2P2);

  assert.deepEqual(calls, [
    { text: queryText, owner: undefined, limit: 2, page: 1, at: beforeReset },
    {
      text: queryText,
      owner: "alpha",
      limit: 3,
      page: 1,
      at: beforeReset + 5_000,
    },
    {
      text: queryText,
      owner: "beta",
      limit: 5,
      page: 1,
      at: beforeReset + 10_000,
    },
    {
      text: queryText,
      owner: undefined,
      limit: 2,
      page: 2,
      at: beforeReset + 45_000,
    },
    {
      text: queryText,
      owner: undefined,
      limit: 2,
      page: 1,
      at: reset + 15_000,
    },
    {
      text: queryText,
      owner: "alpha",
      limit: 3,
      page: 1,
      at: reset + 15_000,
    },
    {
      text: queryText,
      owner: "beta",
      limit: 2,
      page: 1,
      at: reset + 15_000,
    },
    {
      text: queryText,
      owner: "alpha",
      limit: 3,
      page: 2,
      at: reset + 15_000,
    },
  ]);

  const saved = JSON.parse(await file.read());
  assert.deepEqual(saved.counts, {
    [`["${source}","2026-08-10"]`]: 4,
    [`["${source}","2026-08-11"]`]: 4,
  });
});
