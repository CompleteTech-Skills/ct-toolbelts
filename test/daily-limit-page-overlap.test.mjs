import test from "node:test";
import assert from "node:assert/strict";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";
import { summarizeCacheResultAges } from "../packages/core/src/cache-result-age-summary.ts";
import { summarizeMixedAgePageOverlaps } from "../packages/core/src/cache-mixed-age-page-overlap.ts";

const DAY_ONE = "2026-12-30";
const DAY_TWO_DATE = "2026-12-31";
const DAY_TWO = Date.UTC(2026, 11, 31, 0, 0, 0);
const DAY_THREE = Date.UTC(2027, 0, 1, 0, 0, 0);
const KEEP_MS = 60_000;

function countKey(source, day) {
  return JSON.stringify([source, day]);
}

function makeListing(source, name) {
  return {
    source,
    name,
    listingUrl: `https://example.test/${source}/${name}`,
    scores: [],
  };
}

function createClock(start) {
  let current = start;
  return {
    now: () => current,
    set(next) {
      assert.ok(next >= current, "clock must not move backward");
      current = next;
    },
  };
}

function createObservedMemoryCache(getNow) {
  let storedText;
  let writes = 0;
  let chain = Promise.resolve();
  const file = {
    withLock(operation) {
      const next = chain.then(operation);
      chain = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    },
    async read() {
      return storedText;
    },
    async replace(text) {
      writes++;
      storedText = text;
    },
  };

  const inner = createSearchCache({ file, now: getNow });
  let lastObserved;
  const cache = {
    async search(source, input, policy, ask) {
      const answer = await inner.search(source, input, policy, ask);
      lastObserved = {
        source,
        page: input.page ?? 1,
        answer: structuredClone(answer),
      };
      return answer;
    },
    clear() {
      return inner.clear();
    },
  };

  return {
    cache,
    writes: () => writes,
    snapshot() {
      return storedText === undefined ? undefined : JSON.parse(storedText);
    },
    async searchPage(sourceAdapter, input) {
      lastObserved = undefined;
      const answer = await sourceAdapter.search(input);
      assert.ok(
        lastObserved,
        "createCachedSourceSearch must delegate through SearchCache",
      );
      assert.equal(lastObserved.source, sourceAdapter.source);
      assert.equal(lastObserved.page, input.page ?? 1);
      assert.equal(answer.ok, lastObserved.answer.ok);
      if (answer.ok) {
        assert.deepEqual(
          answer.results.map((item) => item.name),
          lastObserved.answer.results.map((item) => item.name),
        );
      } else {
        assert.equal(answer.kind, lastObserved.answer.kind);
        assert.equal(answer.message, lastObserved.answer.message);
        assert.equal(answer.retryAt, lastObserved.answer.retryAt);
      }
      return {
        source: sourceAdapter.source,
        page: lastObserved.page,
        answer,
        cacheAnswer: lastObserved.answer,
        identities: answer.ok ? answer.results.map((item) => item.name) : [],
      };
    },
  };
}

function createCountingConnector(source, pagesByNumber, getNow) {
  const calls = [];
  let pages = new Map(pagesByNumber);
  return {
    calls,
    setPages(nextPages) {
      pages = new Map(nextPages);
    },
    connector: {
      source,
      async search(input) {
        const page = input.page ?? 1;
        calls.push({ source, text: input.text, page, at: getNow() });
        const names = pages.get(page) ?? [];
        return {
          ok: true,
          results: names.map((name) => makeListing(source, name)),
          more: pages.has(page + 1),
          dropped: 0,
        };
      },
    },
  };
}

function summarizeObserved(observations, now) {
  const ages = summarizeCacheResultAges(
    observations.map(({ source, page, cacheAnswer }) => ({
      source,
      page,
      answer: cacheAnswer,
    })),
    now,
  );
  const overlaps = summarizeMixedAgePageOverlaps(
    ages,
    observations.map(({ source, page, identities }) => ({
      source,
      page,
      identities,
    })),
  );
  return { ages, overlaps };
}

test("staggered expiry, daily limit skip, and cross-day refresh report mixed-age page overlaps accurately", async () => {
  const sourceName = "catalog-alpha";
  const pageOneInitialAt = DAY_TWO - 75_000;
  const pageTwoInitialAt = DAY_TWO - 30_000;
  const clock = createClock(pageOneInitialAt);
  const observed = createObservedMemoryCache(clock.now);
  const policy = { saveToDisk: true, keepMs: KEEP_MS, dailyLimit: 2 };
  const query = (page) => ({ text: "code review", limit: 10, page });

  const fake = createCountingConnector(
    sourceName,
    [
      [1, ["page-one-anchor", "moved-down"]],
      [2, ["moved-up", "page-two-anchor"]],
    ],
    clock.now,
  );
  const source = createCachedSourceSearch(
    fake.connector,
    observed.cache,
    policy,
  );

  // Stagger initial page fetches on Day 1 so page 1 expires before midnight
  // while page 2 stays reusable across the UTC day boundary.
  const initialPage1 = await observed.searchPage(source, query(1));
  assert.equal(initialPage1.answer.ok, true);
  assert.equal(initialPage1.answer.more, true);
  assert.deepEqual(initialPage1.identities, ["page-one-anchor", "moved-down"]);
  assert.equal(initialPage1.cacheAnswer.fetchedAt, pageOneInitialAt);
  assert.equal(initialPage1.cacheAnswer.fromCache, undefined);

  clock.set(pageTwoInitialAt);
  const initialPage2 = await observed.searchPage(source, query(2));
  assert.equal(initialPage2.answer.ok, true);
  assert.equal(initialPage2.answer.more, false);
  assert.deepEqual(initialPage2.identities, ["moved-up", "page-two-anchor"]);
  assert.equal(initialPage2.cacheAnswer.fetchedAt, pageTwoInitialAt);
  assert.equal(initialPage2.cacheAnswer.fromCache, undefined);
  assert.equal(fake.calls.length, 2);

  // Repeating both pages before expiry reuses cached entries without new requests.
  clock.set(DAY_TWO - 20_000);
  const warmPage1 = await observed.searchPage(source, query(1));
  const warmPage2 = await observed.searchPage(source, query(2));
  assert.equal(warmPage1.cacheAnswer.fromCache, true);
  assert.equal(warmPage1.cacheAnswer.fetchedAt, pageOneInitialAt);
  assert.equal(warmPage2.cacheAnswer.fromCache, true);
  assert.equal(warmPage2.cacheAnswer.fetchedAt, pageTwoInitialAt);
  assert.equal(fake.calls.length, 2);

  // Move listings between pages upstream while the Day 1 allowance is exhausted.
  fake.setPages([
    [1, ["page-one-anchor", "moved-up"]],
    [2, ["moved-down", "page-two-anchor"]],
    [3, ["page-three-extra"]],
  ]);

  // At page 1's exact expiry before midnight, page 1 is skipped due to the daily
  // limit while page 2 is still reusable from cache without spending a request.
  const exhaustedAt = pageOneInitialAt + KEEP_MS;
  assert.equal(exhaustedAt, DAY_TWO - 15_000);
  clock.set(exhaustedAt);
  const skippedPage1 = await observed.searchPage(source, query(1));
  const reusedPage2BeforeReset = await observed.searchPage(source, query(2));

  assert.deepEqual(skippedPage1.answer, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${sourceName}`,
    retryAt: DAY_TWO,
  });
  assert.deepEqual(skippedPage1.identities, []);
  assert.equal(reusedPage2BeforeReset.answer.ok, true);
  assert.deepEqual(reusedPage2BeforeReset.identities, [
    "moved-up",
    "page-two-anchor",
  ]);
  assert.equal(reusedPage2BeforeReset.cacheAnswer.fromCache, true);
  assert.equal(reusedPage2BeforeReset.cacheAnswer.fetchedAt, pageTwoInitialAt);
  assert.equal(fake.calls.length, 2);

  const writesBeforeSummary = observed.writes();
  const beforeReset = summarizeObserved(
    [skippedPage1, reusedPage2BeforeReset],
    clock.now(),
  );
  assert.deepEqual(beforeReset.overlaps.pages, [
    {
      source: sourceName,
      page: 1,
      outcome: "skipped",
      fetchedAt: null,
      fromCache: false,
      identityCount: 0,
      retryAt: DAY_TWO,
    },
    {
      source: sourceName,
      page: 2,
      outcome: "success",
      fetchedAt: pageTwoInitialAt,
      fromCache: true,
      identityCount: 2,
    },
  ]);
  assert.deepEqual(beforeReset.overlaps.overlaps, []);
  assert.equal(observed.writes(), writesBeforeSummary);
  assert.equal(fake.calls.length, 2);

  // Cross the UTC day boundary: the daily allowance resets, page 1 fetches the
  // updated listing order, and page 2 is still served from its Day 1 cache entry.
  clock.set(DAY_TWO);
  const refreshedPage1 = await observed.searchPage(source, query(1));
  const reusedPage2AfterReset = await observed.searchPage(source, query(2));

  assert.equal(refreshedPage1.answer.ok, true);
  assert.deepEqual(refreshedPage1.identities, ["page-one-anchor", "moved-up"]);
  assert.equal(refreshedPage1.cacheAnswer.fromCache, undefined);
  assert.equal(refreshedPage1.cacheAnswer.fetchedAt, DAY_TWO);

  assert.equal(reusedPage2AfterReset.answer.ok, true);
  assert.deepEqual(reusedPage2AfterReset.identities, [
    "moved-up",
    "page-two-anchor",
  ]);
  assert.equal(reusedPage2AfterReset.cacheAnswer.fromCache, true);
  assert.equal(reusedPage2AfterReset.cacheAnswer.fetchedAt, pageTwoInitialAt);

  // Only page 1 spent a request on Day 2; reused page 2 spent nothing.
  assert.deepEqual(fake.calls, [
    { source: sourceName, text: "code review", page: 1, at: pageOneInitialAt },
    { source: sourceName, text: "code review", page: 2, at: pageTwoInitialAt },
    { source: sourceName, text: "code review", page: 1, at: DAY_TWO },
  ]);
  assert.deepEqual(observed.snapshot().counts, {
    [countKey(sourceName, DAY_ONE)]: 2,
    [countKey(sourceName, DAY_TWO_DATE)]: 1,
  });

  const acrossReset = summarizeObserved(
    [refreshedPage1, reusedPage2AfterReset],
    clock.now(),
  );
  assert.deepEqual(acrossReset.overlaps.pages, [
    {
      source: sourceName,
      page: 1,
      outcome: "success",
      fetchedAt: DAY_TWO,
      fromCache: false,
      identityCount: 2,
    },
    {
      source: sourceName,
      page: 2,
      outcome: "success",
      fetchedAt: pageTwoInitialAt,
      fromCache: true,
      identityCount: 2,
    },
  ]);
  assert.deepEqual(acrossReset.overlaps.overlaps, [
    {
      source: sourceName,
      identity: "moved-up",
      kind: "fresh-and-reused-pages",
      withinResponse: false,
      sameAge: false,
      occurrences: [
        {
          source: sourceName,
          page: 1,
          fetchedAt: DAY_TWO,
          fromCache: false,
          count: 1,
        },
        {
          source: sourceName,
          page: 2,
          fetchedAt: pageTwoInitialAt,
          fromCache: true,
          count: 1,
        },
      ],
    },
  ]);

  // Repeating both pages before page 2 expires reuses both without spending quota
  // and classifies the repeated listing as spanning different-age cached pages.
  clock.set(DAY_TWO + 10_000);
  const bothCachedPage1 = await observed.searchPage(source, query(1));
  const bothCachedPage2 = await observed.searchPage(source, query(2));
  assert.equal(fake.calls.length, 3);
  const bothCachedSummary = summarizeObserved(
    [bothCachedPage1, bothCachedPage2],
    clock.now(),
  );
  assert.deepEqual(bothCachedSummary.overlaps.overlaps, [
    {
      source: sourceName,
      identity: "moved-up",
      kind: "different-age-pages",
      withinResponse: false,
      sameAge: false,
      occurrences: [
        {
          source: sourceName,
          page: 1,
          fetchedAt: DAY_TWO,
          fromCache: true,
          count: 1,
        },
        {
          source: sourceName,
          page: 2,
          fetchedAt: pageTwoInitialAt,
          fromCache: true,
          count: 1,
        },
      ],
    },
  ]);

  // Once page 2 expires on Day 2, page 2 refreshes (spending Day 2 slot 2/2),
  // page 1 remains cached, the overlap clears, and an uncached page 3 is skipped.
  const pageTwoExpiredAt = pageTwoInitialAt + KEEP_MS;
  assert.equal(pageTwoExpiredAt, DAY_TWO + 30_000);
  clock.set(pageTwoExpiredAt);
  const cachedPage1Later = await observed.searchPage(source, query(1));
  const refreshedPage2 = await observed.searchPage(source, query(2));
  const skippedPage3 = await observed.searchPage(source, query(3));

  assert.equal(cachedPage1Later.cacheAnswer.fromCache, true);
  assert.equal(refreshedPage2.cacheAnswer.fromCache, undefined);
  assert.deepEqual(refreshedPage2.identities, [
    "moved-down",
    "page-two-anchor",
  ]);
  assert.deepEqual(skippedPage3.answer, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${sourceName}`,
    retryAt: DAY_THREE,
  });
  assert.equal(fake.calls.length, 4);
  assert.deepEqual(observed.snapshot().counts, {
    [countKey(sourceName, DAY_ONE)]: 2,
    [countKey(sourceName, DAY_TWO_DATE)]: 2,
  });

  const converged = summarizeObserved(
    [cachedPage1Later, refreshedPage2, skippedPage3],
    clock.now(),
  );
  assert.deepEqual(converged.overlaps.pages, [
    {
      source: sourceName,
      page: 1,
      outcome: "success",
      fetchedAt: DAY_TWO,
      fromCache: true,
      identityCount: 2,
    },
    {
      source: sourceName,
      page: 2,
      outcome: "success",
      fetchedAt: pageTwoExpiredAt,
      fromCache: false,
      identityCount: 2,
    },
    {
      source: sourceName,
      page: 3,
      outcome: "skipped",
      fetchedAt: null,
      fromCache: false,
      identityCount: 0,
      retryAt: DAY_THREE,
    },
  ]);
  assert.deepEqual(converged.overlaps.overlaps, []);
});

test("single-pass summary captures fresh, reused, and skipped pages together before day reset", async () => {
  const sourceName = "catalog-single-pass";
  const pageOneAt = DAY_TWO - 75_000;
  const pageTwoAt = DAY_TWO - 30_000;
  const clock = createClock(pageOneAt);
  const observed = createObservedMemoryCache(clock.now);
  const policy = { saveToDisk: true, keepMs: KEEP_MS, dailyLimit: 3 };
  const query = (page) => ({ text: "release checks", limit: 10, page });

  const fake = createCountingConnector(
    sourceName,
    [
      [1, ["steady-top", "shifted-out"]],
      [2, ["relocated-skill", "steady-mid"]],
      [3, ["third-page-skill"]],
    ],
    clock.now,
  );
  const source = createCachedSourceSearch(
    fake.connector,
    observed.cache,
    policy,
  );

  await observed.searchPage(source, query(1));
  clock.set(pageTwoAt);
  await observed.searchPage(source, query(2));
  assert.equal(fake.calls.length, 2);

  // Move a listing from page 2 to page 1.
  fake.setPages([
    [1, ["steady-top", "relocated-skill"]],
    [2, ["shifted-out", "steady-mid"]],
    [3, ["third-page-skill"]],
  ]);

  // Page 1 expires and spends the final Day 1 slot (3/3); page 2 is reused from
  // cache without spending a request; uncached page 3 is skipped due to quota.
  const refreshAt = pageOneAt + KEEP_MS;
  clock.set(refreshAt);
  const freshPage1 = await observed.searchPage(source, query(1));
  const cachedPage2 = await observed.searchPage(source, query(2));
  const skippedPage3 = await observed.searchPage(source, query(3));

  assert.equal(freshPage1.cacheAnswer.fromCache, undefined);
  assert.equal(freshPage1.cacheAnswer.fetchedAt, refreshAt);
  assert.equal(cachedPage2.cacheAnswer.fromCache, true);
  assert.equal(cachedPage2.cacheAnswer.fetchedAt, pageTwoAt);
  assert.deepEqual(skippedPage3.answer, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${sourceName}`,
    retryAt: DAY_TWO,
  });
  assert.equal(fake.calls.length, 3);

  const dayOneSummary = summarizeObserved(
    [freshPage1, cachedPage2, skippedPage3],
    clock.now(),
  );
  assert.deepEqual(dayOneSummary.overlaps.pages, [
    {
      source: sourceName,
      page: 1,
      outcome: "success",
      fetchedAt: refreshAt,
      fromCache: false,
      identityCount: 2,
    },
    {
      source: sourceName,
      page: 2,
      outcome: "success",
      fetchedAt: pageTwoAt,
      fromCache: true,
      identityCount: 2,
    },
    {
      source: sourceName,
      page: 3,
      outcome: "skipped",
      fetchedAt: null,
      fromCache: false,
      identityCount: 0,
      retryAt: DAY_TWO,
    },
  ]);
  assert.deepEqual(dayOneSummary.overlaps.overlaps, [
    {
      source: sourceName,
      identity: "relocated-skill",
      kind: "fresh-and-reused-pages",
      withinResponse: false,
      sameAge: false,
      occurrences: [
        {
          source: sourceName,
          page: 1,
          fetchedAt: refreshAt,
          fromCache: false,
          count: 1,
        },
        {
          source: sourceName,
          page: 2,
          fetchedAt: pageTwoAt,
          fromCache: true,
          count: 1,
        },
      ],
    },
  ]);

  // Across the day boundary, cached pages 1 and 2 still spend zero requests
  // while previously skipped page 3 fetches fresh on Day 2.
  clock.set(DAY_TWO);
  const reusedPage1 = await observed.searchPage(source, query(1));
  const reusedPage2 = await observed.searchPage(source, query(2));
  const fetchedPage3 = await observed.searchPage(source, query(3));

  assert.equal(reusedPage1.cacheAnswer.fromCache, true);
  assert.equal(reusedPage2.cacheAnswer.fromCache, true);
  assert.equal(fetchedPage3.cacheAnswer.fromCache, undefined);
  assert.deepEqual(fetchedPage3.identities, ["third-page-skill"]);
  assert.equal(fake.calls.length, 4);
  assert.deepEqual(observed.snapshot().counts, {
    [countKey(sourceName, DAY_ONE)]: 3,
    [countKey(sourceName, DAY_TWO_DATE)]: 1,
  });

  const dayTwoSummary = summarizeObserved(
    [reusedPage1, reusedPage2, fetchedPage3],
    clock.now(),
  );
  assert.deepEqual(dayTwoSummary.overlaps.overlaps, [
    {
      source: sourceName,
      identity: "relocated-skill",
      kind: "different-age-pages",
      withinResponse: false,
      sameAge: false,
      occurrences: [
        {
          source: sourceName,
          page: 1,
          fetchedAt: refreshAt,
          fromCache: true,
          count: 1,
        },
        {
          source: sourceName,
          page: 2,
          fetchedAt: pageTwoAt,
          fromCache: true,
          count: 1,
        },
      ],
    },
  ]);
});

test("an independent source with the same listing names keeps separate quotas, skips, and overlaps", async () => {
  const alphaName = "source-alpha";
  const betaName = "source-beta";
  const alphaPage1At = DAY_TWO - 75_000;
  const betaPage1At = DAY_TWO - 65_000;
  const alphaPage2At = DAY_TWO - 30_000;
  const betaPage2At = DAY_TWO - 20_000;

  const clock = createClock(alphaPage1At);
  const observed = createObservedMemoryCache(clock.now);
  const policy = { saveToDisk: true, keepMs: KEEP_MS, dailyLimit: 2 };
  const query = (page) => ({ text: "shared query", limit: 10, page });

  const initialPages = [
    [1, ["shared-anchor-one", "moving-down"]],
    [2, ["moving-up", "shared-anchor-two"]],
  ];
  const shiftedPages = [
    [1, ["shared-anchor-one", "moving-up"]],
    [2, ["moving-down", "shared-anchor-two"]],
    [3, ["shared-page-three"]],
  ];

  const alphaFake = createCountingConnector(alphaName, initialPages, clock.now);
  const betaFake = createCountingConnector(betaName, initialPages, clock.now);
  const alpha = createCachedSourceSearch(
    alphaFake.connector,
    observed.cache,
    policy,
  );
  const beta = createCachedSourceSearch(
    betaFake.connector,
    observed.cache,
    policy,
  );

  // Stagger fetches across both independent sources on Day 1.
  await observed.searchPage(alpha, query(1));
  clock.set(betaPage1At);
  await observed.searchPage(beta, query(1));
  clock.set(alphaPage2At);
  await observed.searchPage(alpha, query(2));
  clock.set(betaPage2At);
  await observed.searchPage(beta, query(2));
  assert.equal(alphaFake.calls.length, 2);
  assert.equal(betaFake.calls.length, 2);

  // Move the identically named listing on both sources.
  alphaFake.setPages(shiftedPages);
  betaFake.setPages(shiftedPages);

  // At alpha's page 1 expiry, alpha page 1 is skipped due to alpha's exhausted
  // daily allowance, while alpha page 2 and both beta pages remain cached.
  const alphaExpiryAt = alphaPage1At + KEEP_MS;
  clock.set(alphaExpiryAt);
  const alphaSkippedP1 = await observed.searchPage(alpha, query(1));
  const alphaCachedP2 = await observed.searchPage(alpha, query(2));
  const betaStillCachedP1 = await observed.searchPage(beta, query(1));
  const betaStillCachedP2 = await observed.searchPage(beta, query(2));

  assert.deepEqual(alphaSkippedP1.answer, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${alphaName}`,
    retryAt: DAY_TWO,
  });
  assert.equal(alphaCachedP2.cacheAnswer.fromCache, true);
  assert.equal(betaStillCachedP1.cacheAnswer.fromCache, true);
  assert.equal(betaStillCachedP2.cacheAnswer.fromCache, true);
  assert.equal(alphaFake.calls.length, 2);
  assert.equal(betaFake.calls.length, 2);

  // Identical listing names across alpha and beta must never produce a cross-source overlap.
  const midSummary = summarizeObserved(
    [alphaSkippedP1, alphaCachedP2, betaStillCachedP1, betaStillCachedP2],
    clock.now(),
  );
  assert.deepEqual(
    midSummary.overlaps.pages.map(
      ({ source, page, outcome, fromCache, fetchedAt, retryAt }) => ({
        source,
        page,
        outcome,
        fromCache,
        fetchedAt,
        ...(retryAt === undefined ? {} : { retryAt }),
      }),
    ),
    [
      {
        source: alphaName,
        page: 1,
        outcome: "skipped",
        fromCache: false,
        fetchedAt: null,
        retryAt: DAY_TWO,
      },
      {
        source: alphaName,
        page: 2,
        outcome: "success",
        fromCache: true,
        fetchedAt: alphaPage2At,
      },
      {
        source: betaName,
        page: 1,
        outcome: "success",
        fromCache: true,
        fetchedAt: betaPage1At,
      },
      {
        source: betaName,
        page: 2,
        outcome: "success",
        fromCache: true,
        fetchedAt: betaPage2At,
      },
    ],
  );
  assert.deepEqual(midSummary.overlaps.overlaps, []);

  // Ten seconds later, beta page 1 expires independently and is skipped on beta.
  clock.set(betaPage1At + KEEP_MS);
  const betaSkippedP1 = await observed.searchPage(beta, query(1));
  const betaReusedP2BeforeReset = await observed.searchPage(beta, query(2));
  assert.deepEqual(betaSkippedP1.answer, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${betaName}`,
    retryAt: DAY_TWO,
  });
  assert.equal(betaReusedP2BeforeReset.cacheAnswer.fromCache, true);
  assert.equal(betaFake.calls.length, 2);

  // Across the day boundary, refresh alpha at DAY_TWO and beta at DAY_TWO + 5_000
  // while both sources reuse their Day 1 page 2 entries without extra requests.
  const alphaDayTwoAt = DAY_TWO;
  const betaDayTwoAt = DAY_TWO + 5_000;
  clock.set(alphaDayTwoAt);
  const alphaFreshP1 = await observed.searchPage(alpha, query(1));
  const alphaReusedP2 = await observed.searchPage(alpha, query(2));

  clock.set(betaDayTwoAt);
  const betaFreshP1 = await observed.searchPage(beta, query(1));
  const betaReusedP2 = await observed.searchPage(beta, query(2));

  assert.equal(alphaFake.calls.length, 3);
  assert.equal(betaFake.calls.length, 3);
  assert.deepEqual(observed.snapshot().counts, {
    [countKey(alphaName, DAY_ONE)]: 2,
    [countKey(betaName, DAY_ONE)]: 2,
    [countKey(alphaName, DAY_TWO_DATE)]: 1,
    [countKey(betaName, DAY_TWO_DATE)]: 1,
  });

  const combinedReset = summarizeObserved(
    [alphaFreshP1, alphaReusedP2, betaFreshP1, betaReusedP2],
    clock.now(),
  );
  assert.deepEqual(combinedReset.overlaps.overlaps, [
    {
      source: alphaName,
      identity: "moving-up",
      kind: "fresh-and-reused-pages",
      withinResponse: false,
      sameAge: false,
      occurrences: [
        {
          source: alphaName,
          page: 1,
          fetchedAt: alphaDayTwoAt,
          fromCache: false,
          count: 1,
        },
        {
          source: alphaName,
          page: 2,
          fetchedAt: alphaPage2At,
          fromCache: true,
          count: 1,
        },
      ],
    },
    {
      source: betaName,
      identity: "moving-up",
      kind: "fresh-and-reused-pages",
      withinResponse: false,
      sameAge: false,
      occurrences: [
        {
          source: betaName,
          page: 1,
          fetchedAt: betaDayTwoAt,
          fromCache: false,
          count: 1,
        },
        {
          source: betaName,
          page: 2,
          fetchedAt: betaPage2At,
          fromCache: true,
          count: 1,
        },
      ],
    },
  ]);

  // Exhaust alpha's Day 2 allowance and verify beta's Day 2 allowance is unaffected.
  clock.set(DAY_TWO + 10_000);
  const alphaPage3 = await observed.searchPage(alpha, query(3));
  const alphaSkippedP4 = await observed.searchPage(alpha, query(4));
  const betaPage3 = await observed.searchPage(beta, query(3));

  assert.equal(alphaPage3.answer.ok, true);
  assert.deepEqual(alphaPage3.identities, ["shared-page-three"]);
  assert.deepEqual(alphaSkippedP4.answer, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${alphaName}`,
    retryAt: DAY_THREE,
  });
  assert.equal(betaPage3.answer.ok, true);
  assert.deepEqual(betaPage3.identities, ["shared-page-three"]);
  assert.equal(alphaFake.calls.length, 4);
  assert.equal(betaFake.calls.length, 4);
  assert.deepEqual(observed.snapshot().counts, {
    [countKey(alphaName, DAY_ONE)]: 2,
    [countKey(betaName, DAY_ONE)]: 2,
    [countKey(alphaName, DAY_TWO_DATE)]: 2,
    [countKey(betaName, DAY_TWO_DATE)]: 2,
  });
});
