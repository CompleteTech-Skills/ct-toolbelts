import test from "node:test";
import assert from "node:assert/strict";
import { createSearchCache } from "../packages/core/src/search-cache.ts";
import { summarizeCacheResultAges } from "../packages/core/src/cache-result-age-summary.ts";
import { summarizeMixedAgePageOverlaps } from "../packages/core/src/cache-mixed-age-page-overlap.ts";

function memoryFile() {
  let text;
  let writes = 0;
  return {
    async read() {
      return text;
    },
    async replace(value) {
      writes++;
      text = value;
    },
    snapshot() {
      return text;
    },
    writes() {
      return writes;
    },
  };
}

function identitiesOf(answer) {
  return answer.ok ? answer.results.map((item) => item.id) : [];
}

test("carries duplicate listings across a daily quota reset with mixed page expiry", async () => {
  const file = memoryFile();
  const reset = Date.UTC(2026, 11, 31);
  const keepMs = 2 * 60 * 60 * 1000;
  const page1FetchedAt = reset - keepMs - 1_000;
  const page2FetchedAt = reset - 1_000;
  const beforeReset = reset - 500;
  const afterReset = reset;
  const policy = { saveToDisk: true, keepMs, dailyLimit: 2 };
  const query = (page) => ({ text: "local fixture", page });

  let now = page1FetchedAt;
  const calls = [];
  const counted = (source, page, results) => async () => {
    calls.push({ source, page, at: now });
    return { ok: true, results };
  };
  const openCache = () => createSearchCache({ file, now: () => now });

  const initial = openCache();
  const firstPageOne = await initial.search(
    "fixture-primary",
    query(1),
    policy,
    counted("fixture-primary", 1, [{ id: "shared-id" }, { id: "old-only" }]),
  );
  const firstOtherPageOne = await initial.search(
    "fixture-other",
    query(1),
    policy,
    counted("fixture-other", 1, [{ id: "shared-id" }]),
  );
  assert.equal(firstPageOne.fetchedAt, page1FetchedAt);
  assert.equal(firstOtherPageOne.fetchedAt, page1FetchedAt);

  now = page2FetchedAt;
  const firstPageTwo = await initial.search(
    "fixture-primary",
    query(2),
    policy,
    counted("fixture-primary", 2, [{ id: "shared-id" }, { id: "page-two" }]),
  );
  assert.equal(firstPageTwo.fetchedAt, page2FetchedAt);
  assert.equal(calls.length, 3);

  now = beforeReset;
  const reopenedBeforeReset = openCache();
  const skippedPageOne = await reopenedBeforeReset.search(
    "fixture-primary",
    query(1),
    policy,
    counted("fixture-primary", 1, [{ id: "unexpected" }]),
  );
  const reusedPageTwoBeforeReset = await reopenedBeforeReset.search(
    "fixture-primary",
    query(2),
    policy,
    counted("fixture-primary", 2, [{ id: "unexpected" }]),
  );
  assert.deepEqual(skippedPageOne, {
    ok: false,
    kind: "limit-reached",
    message: "Daily search limit reached for fixture-primary",
    retryAt: reset,
  });
  assert.deepEqual(reusedPageTwoBeforeReset, {
    ok: true,
    results: [{ id: "shared-id" }, { id: "page-two" }],
    fetchedAt: page2FetchedAt,
    fromCache: true,
  });
  assert.equal(calls.length, 3);

  const beforeEntries = [
    { source: "fixture-primary", page: 1, answer: skippedPageOne },
    { source: "fixture-primary", page: 2, answer: reusedPageTwoBeforeReset },
  ];
  const beforeAges = summarizeCacheResultAges(beforeEntries, now);
  const beforeOverlaps = summarizeMixedAgePageOverlaps(
    beforeAges,
    beforeEntries.map(({ source, page, answer }) => ({
      source,
      page,
      identities: identitiesOf(answer),
    })),
  );
  assert.deepEqual(beforeOverlaps.pages, [
    {
      source: "fixture-primary",
      page: 1,
      outcome: "skipped",
      fetchedAt: null,
      fromCache: false,
      identityCount: 0,
      retryAt: reset,
    },
    {
      source: "fixture-primary",
      page: 2,
      outcome: "success",
      fetchedAt: page2FetchedAt,
      fromCache: true,
      identityCount: 2,
    },
  ]);
  assert.deepEqual(beforeOverlaps.overlaps, []);

  now = afterReset;
  const reopenedAfterReset = openCache();
  const refreshedPageOne = await reopenedAfterReset.search(
    "fixture-primary",
    query(1),
    policy,
    counted("fixture-primary", 1, [
      { id: "shared-id" },
      { id: "shared-id" },
      { id: "new-only" },
    ]),
  );
  const reusedPageTwoAfterReset = await reopenedAfterReset.search(
    "fixture-primary",
    query(2),
    policy,
    counted("fixture-primary", 2, [{ id: "unexpected" }]),
  );
  const refreshedOtherPageOne = await reopenedAfterReset.search(
    "fixture-other",
    query(1),
    policy,
    counted("fixture-other", 1, [{ id: "shared-id" }]),
  );
  assert.equal(refreshedPageOne.fetchedAt, afterReset);
  assert.equal(refreshedPageOne.fromCache, undefined);
  assert.equal(reusedPageTwoAfterReset.fetchedAt, page2FetchedAt);
  assert.equal(reusedPageTwoAfterReset.fromCache, true);
  assert.equal(refreshedOtherPageOne.fetchedAt, afterReset);
  assert.equal(calls.length, 5);

  const snapshotBeforeSummary = {
    calls: calls.length,
    writes: file.writes(),
    stored: file.snapshot(),
  };
  const afterEntries = [
    { source: "fixture-primary", page: 1, answer: refreshedPageOne },
    { source: "fixture-primary", page: 2, answer: reusedPageTwoAfterReset },
    { source: "fixture-other", page: 1, answer: refreshedOtherPageOne },
  ];
  const afterAges = summarizeCacheResultAges(afterEntries, now);
  const afterOverlaps = summarizeMixedAgePageOverlaps(
    afterAges,
    afterEntries.map(({ source, page, answer }) => ({
      source,
      page,
      identities: identitiesOf(answer),
    })),
  );
  assert.deepEqual(afterOverlaps.pages, [
    {
      source: "fixture-other",
      page: 1,
      outcome: "success",
      fetchedAt: afterReset,
      fromCache: false,
      identityCount: 1,
    },
    {
      source: "fixture-primary",
      page: 1,
      outcome: "success",
      fetchedAt: afterReset,
      fromCache: false,
      identityCount: 3,
    },
    {
      source: "fixture-primary",
      page: 2,
      outcome: "success",
      fetchedAt: page2FetchedAt,
      fromCache: true,
      identityCount: 2,
    },
  ]);
  assert.deepEqual(afterOverlaps.overlaps, [
    {
      source: "fixture-primary",
      identity: "shared-id",
      kind: "fresh-and-reused-pages",
      withinResponse: true,
      sameAge: false,
      occurrences: [
        {
          source: "fixture-primary",
          page: 1,
          fetchedAt: afterReset,
          fromCache: false,
          count: 2,
        },
        {
          source: "fixture-primary",
          page: 2,
          fetchedAt: page2FetchedAt,
          fromCache: true,
          count: 1,
        },
      ],
    },
  ]);
  assert.deepEqual(
    {
      calls: calls.length,
      writes: file.writes(),
      stored: file.snapshot(),
    },
    snapshotBeforeSummary,
  );

  const writesAfterRefresh = file.writes();
  const secondPageOne = await reopenedAfterReset.search(
    "fixture-primary",
    query(1),
    policy,
    counted("fixture-primary", 1, [{ id: "unexpected" }]),
  );
  const secondPageTwo = await reopenedAfterReset.search(
    "fixture-primary",
    query(2),
    policy,
    counted("fixture-primary", 2, [{ id: "unexpected" }]),
  );
  const secondOtherPageOne = await reopenedAfterReset.search(
    "fixture-other",
    query(1),
    policy,
    counted("fixture-other", 1, [{ id: "unexpected" }]),
  );
  assert.equal(calls.length, 5);
  assert.equal(file.writes(), writesAfterRefresh);
  assert.equal(secondPageOne.fromCache, true);
  assert.equal(secondPageOne.fetchedAt, afterReset);
  assert.equal(secondPageTwo.fromCache, true);
  assert.equal(secondPageTwo.fetchedAt, page2FetchedAt);
  assert.equal(secondOtherPageOne.fromCache, true);
  assert.equal(secondOtherPageOne.fetchedAt, afterReset);

  const saved = JSON.parse(file.snapshot());
  assert.deepEqual(saved.counts, {
    [JSON.stringify(["fixture-primary", "2026-12-30"])]: 2,
    [JSON.stringify(["fixture-other", "2026-12-30"])]: 1,
    [JSON.stringify(["fixture-primary", "2026-12-31"])]: 1,
    [JSON.stringify(["fixture-other", "2026-12-31"])]: 1,
  });

  const repeatEntries = [
    { source: "fixture-primary", page: 1, answer: secondPageOne },
    { source: "fixture-primary", page: 2, answer: secondPageTwo },
    { source: "fixture-other", page: 1, answer: secondOtherPageOne },
  ];
  const repeatAges = summarizeCacheResultAges(repeatEntries, now);
  const repeatOverlaps = summarizeMixedAgePageOverlaps(
    repeatAges,
    repeatEntries.map(({ source, page, answer }) => ({
      source,
      page,
      identities: identitiesOf(answer),
    })),
  );
  assert.deepEqual(repeatOverlaps.overlaps, [
    {
      source: "fixture-primary",
      identity: "shared-id",
      kind: "different-age-pages",
      withinResponse: true,
      sameAge: false,
      occurrences: [
        {
          source: "fixture-primary",
          page: 1,
          fetchedAt: afterReset,
          fromCache: true,
          count: 2,
        },
        {
          source: "fixture-primary",
          page: 2,
          fetchedAt: page2FetchedAt,
          fromCache: true,
          count: 1,
        },
      ],
    },
  ]);

  assert.deepEqual(calls, [
    { source: "fixture-primary", page: 1, at: page1FetchedAt },
    { source: "fixture-other", page: 1, at: page1FetchedAt },
    { source: "fixture-primary", page: 2, at: page2FetchedAt },
    { source: "fixture-primary", page: 1, at: afterReset },
    { source: "fixture-other", page: 1, at: afterReset },
  ]);
});
