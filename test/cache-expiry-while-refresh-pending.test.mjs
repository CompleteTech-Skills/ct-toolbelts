import test from "node:test";
import assert from "node:assert/strict";
import { createCacheRepeatSavings } from "../packages/core/src/cache-repeat-savings.ts";
import { explainCacheHitRefreshDue } from "../packages/core/src/cache-hit-refresh-due.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

function memoryFile() {
  let text;
  return {
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
    },
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function exercise({ secondPageResults, dailyLimit, quotaSkip }) {
  const start = Date.UTC(2026, 11, 31, 23, 58, 0);
  const keepMs = 100;
  const pageOneExpiry = start + keepMs;
  const pageTwoFetchedAt = start + 40;
  const pageTwoExpiry = pageTwoFetchedAt + keepMs;
  const policy = { saveToDisk: false, keepMs, dailyLimit };
  let now = start;
  const observed = createCacheRepeatSavings(
    createSearchCache({ file: memoryFile(), now: () => now }),
  );
  const calls = { page1: 0, page2: 0 };
  const firstRefresh = deferred();
  const secondRefresh = deferred();
  const firstStarted = deferred();
  const secondStarted = deferred();

  const seedOne = await observed.search(
    "alpha",
    { text: "timeline", page: 1 },
    policy,
    async () => {
      calls.page1++;
      return { ok: true, results: ["page-one-seed"] };
    },
  );
  now = pageTwoFetchedAt;
  const seedTwo = await observed.search(
    "alpha",
    { text: "timeline", page: 2 },
    policy,
    async () => {
      calls.page2++;
      return { ok: true, results: secondPageResults };
    },
  );
  assert.equal(seedOne.fetchedAt, start);
  assert.equal(seedTwo.fetchedAt, pageTwoFetchedAt);
  assert.equal(
    dailyLimit - observed.snapshot().bySource.alpha.askInvocations,
    dailyLimit - 2,
  );

  const askOne = () => {
    calls.page1++;
    firstStarted.resolve();
    return firstRefresh.promise;
  };
  const askTwo = () => {
    calls.page2++;
    secondStarted.resolve();
    return secondRefresh.promise;
  };
  const pageOneRefresh = (now = pageOneExpiry) => {
    // The clock is supplied by the caller before the request starts.
    assert.equal(now, pageOneExpiry);
    return observed.search(
      "alpha",
      { text: "timeline", page: 1 },
      policy,
      askOne,
    );
  };

  now = pageOneExpiry;
  const firstPending = pageOneRefresh();
  await firstStarted.promise;
  assert.equal(
    dailyLimit - observed.snapshot().bySource.alpha.askInvocations,
    dailyLimit - 3,
  );

  now = pageTwoExpiry - 1;
  const cachedSeedOne = { ...seedOne, fromCache: true };
  const cachedSeedTwo = { ...seedTwo, fromCache: true };
  const beforeProjection = explainCacheHitRefreshDue({
    entries: [
      { source: "alpha", page: 1, answer: cachedSeedOne },
      { source: "alpha", page: 2, answer: cachedSeedTwo },
    ],
    originalPolicy: policy,
    currentPolicy: policy,
    now: () => now,
  });
  assert.deepEqual(
    beforeProjection.pages.map(({ status, wouldReuse, remainingMs }) => ({
      status,
      wouldReuse,
      remainingMs,
    })),
    [
      { status: "cached-expired", wouldReuse: false, remainingMs: 0 },
      { status: "cached-fresh", wouldReuse: true, remainingMs: 1 },
    ],
  );
  const pageOneBefore = observed.search(
    "alpha",
    { text: "timeline", page: 1 },
    policy,
    askOne,
  );
  const pageTwoBefore = await observed.search(
    "alpha",
    { text: "timeline", page: 2 },
    policy,
    askTwo,
  );
  assert.equal(pageTwoBefore.fromCache, true);
  assert.equal(pageTwoBefore.fetchedAt, pageTwoFetchedAt);
  assert.deepEqual(pageTwoBefore.results, secondPageResults);

  now = pageTwoExpiry;
  const atProjection = explainCacheHitRefreshDue({
    entries: [
      { source: "alpha", page: 1, answer: cachedSeedOne },
      { source: "alpha", page: 2, answer: cachedSeedTwo },
    ],
    originalPolicy: policy,
    currentPolicy: policy,
    now: () => now,
  });
  assert.deepEqual(
    atProjection.pages.map(({ status, wouldReuse, remainingMs }) => ({
      status,
      wouldReuse,
      remainingMs,
    })),
    [
      { status: "cached-expired", wouldReuse: false, remainingMs: 0 },
      { status: "cached-expired", wouldReuse: false, remainingMs: 0 },
    ],
  );
  const pageOneAt = observed.search(
    "alpha",
    { text: "timeline", page: 1 },
    policy,
    askOne,
  );
  const pageTwoAt = observed.search(
    "alpha",
    { text: "timeline", page: 2 },
    policy,
    askTwo,
  );

  if (!quotaSkip) await secondStarted.promise;
  const skipped = quotaSkip ? await pageTwoAt : undefined;
  if (quotaSkip) {
    assert.deepEqual(skipped, {
      ok: false,
      kind: "limit-reached",
      message: "Daily search limit reached for alpha",
      retryAt: Date.UTC(2027, 0, 1),
    });
    assert.equal(calls.page2, 1);
    const skippedProjection = explainCacheHitRefreshDue({
      entries: [{ source: "alpha", page: 2, answer: skipped }],
      originalPolicy: policy,
      currentPolicy: policy,
      now: () => now,
    });
    assert.deepEqual(
      {
        source: skippedProjection.pages[0].source,
        status: skippedProjection.pages[0].status,
        reason: skipped.kind,
        retryAt: skippedProjection.pages[0].retryAt,
      },
      {
        source: "alpha",
        status: "skipped",
        reason: "limit-reached",
        retryAt: Date.UTC(2027, 0, 1),
      },
    );
  } else {
    assert.equal(calls.page2, 2);
    now = pageTwoExpiry + 7;
    secondRefresh.resolve({ ok: true, results: ["page-two-refreshed"] });
    const refreshedTwo = await pageTwoAt;
    assert.deepEqual(refreshedTwo, {
      ok: true,
      results: ["page-two-refreshed"],
      fetchedAt: pageTwoExpiry + 7,
    });
  }

  now = pageTwoExpiry + 11;
  firstRefresh.resolve({ ok: true, results: ["page-one-refreshed"] });
  const firstRefreshAnswer = await firstPending;
  const beforeAnswer = await pageOneBefore;
  const atAnswer = await pageOneAt;
  assert.deepEqual(firstRefreshAnswer, {
    ok: true,
    results: ["page-one-refreshed"],
    fetchedAt: pageTwoExpiry + 11,
  });
  assert.deepEqual(beforeAnswer, firstRefreshAnswer);
  assert.deepEqual(atAnswer, firstRefreshAnswer);
  assert.equal(calls.page1, 2);

  const snapshot = observed.snapshot().bySource.alpha;
  assert.deepEqual(snapshot, {
    askInvocations: quotaSkip ? 3 : 4,
    cacheHits: 1,
    limitResponses: quotaSkip ? 1 : 0,
    sharedAnswers: 2,
    ambiguousOutcomes: 0,
  });
  assert.equal(dailyLimit - snapshot.askInvocations, 0);
  if (quotaSkip) {
    assert.equal(skipped.kind, "limit-reached");
    assert.match(skipped.message, /alpha/);
    assert.equal(skipped.retryAt, Date.UTC(2027, 0, 1));
  }
}

test("keeps expiry projections and repeat savings aligned across a pending refresh", async (t) => {
  await t.test("non-empty second page refreshes at its expiry", async () => {
    await exercise({ secondPageResults: ["page-two-seed"], dailyLimit: 4 });
  });
  await t.test("empty second page refreshes at its expiry", async () => {
    await exercise({ secondPageResults: [], dailyLimit: 4 });
  });
  await t.test(
    "spent final request preserves the quota skip provenance",
    async () => {
      await exercise({
        secondPageResults: ["page-two-seed"],
        dailyLimit: 3,
        quotaSkip: true,
      });
    },
  );
});
