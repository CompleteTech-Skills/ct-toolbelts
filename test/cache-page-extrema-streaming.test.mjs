import test from "node:test";
import assert from "node:assert/strict";
import { summarizeCacheResultAges } from "../packages/core/src/cache-result-age-summary.ts";
import { explainCacheHitRefreshDue } from "../packages/core/src/cache-hit-refresh-due.ts";

const success = (fetchedAt, results = ["payload"], fromCache = true) => ({
  ok: true,
  results,
  fetchedAt,
  fromCache,
});

test("streams source extrema and preserves page classifications", () => {
  const payload = new Proxy([], {
    get(target, property, receiver) {
      if (property !== "length") throw new Error("payload content was read");
      return Reflect.get(target, property, receiver);
    },
  });
  const entries = [
    { source: "zeta", page: 1, answer: success(90, payload) },
    { source: "alpha", page: 1, answer: { ok: false, retryAt: 120 } },
    { source: "zeta", page: 2, answer: success(40, [], false) },
    { source: "alpha", page: 2, answer: success(undefined, []) },
    { source: "zeta", page: 3, answer: success(40) },
    { source: "alpha", page: 3, answer: success(150) },
    { source: "gamma", page: 1, answer: success(0) },
  ];

  const summary = summarizeCacheResultAges(entries, 100);
  assert.deepEqual(
    summary.sources.map(
      ({
        source,
        pageCount,
        successfulCount,
        emptyCount,
        skippedCount,
        oldestFetchedAt,
        newestFetchedAt,
        ageMs,
      }) => ({
        source,
        pageCount,
        successfulCount,
        emptyCount,
        skippedCount,
        oldestFetchedAt,
        newestFetchedAt,
        ageMs,
      }),
    ),
    [
      {
        source: "alpha",
        pageCount: 3,
        successfulCount: 2,
        emptyCount: 1,
        skippedCount: 1,
        oldestFetchedAt: null,
        newestFetchedAt: null,
        ageMs: null,
      },
      {
        source: "gamma",
        pageCount: 1,
        successfulCount: 1,
        emptyCount: 0,
        skippedCount: 0,
        oldestFetchedAt: 0,
        newestFetchedAt: 0,
        ageMs: 100,
      },
      {
        source: "zeta",
        pageCount: 3,
        successfulCount: 3,
        emptyCount: 2,
        skippedCount: 0,
        oldestFetchedAt: 40,
        newestFetchedAt: 90,
        ageMs: 60,
      },
    ],
  );
  assert.deepEqual(
    summary.pages.map(({ source, page, outcome, empty, fetchedAt }) => ({
      source,
      page,
      outcome,
      empty,
      fetchedAt,
    })),
    [
      {
        source: "zeta",
        page: 1,
        outcome: "success",
        empty: true,
        fetchedAt: 90,
      },
      {
        source: "alpha",
        page: 1,
        outcome: "skipped",
        empty: false,
        fetchedAt: null,
      },
      {
        source: "zeta",
        page: 2,
        outcome: "success",
        empty: true,
        fetchedAt: 40,
      },
      {
        source: "alpha",
        page: 2,
        outcome: "success",
        empty: true,
        fetchedAt: null,
      },
      {
        source: "zeta",
        page: 3,
        outcome: "success",
        empty: false,
        fetchedAt: 40,
      },
      {
        source: "alpha",
        page: 3,
        outcome: "success",
        empty: false,
        fetchedAt: null,
      },
      {
        source: "gamma",
        page: 1,
        outcome: "success",
        empty: false,
        fetchedAt: 0,
      },
    ],
  );

  const report = explainCacheHitRefreshDue({
    entries,
    originalPolicy: { keepMs: 100 },
    currentPolicy: { keepMs: 100 },
    now: () => 100,
  });
  assert.deepEqual(
    report.nextExpiry.pages.map(({ source, page }) => ({ source, page })),
    [
      { source: "zeta", page: 2 },
      { source: "zeta", page: 3 },
    ],
  );
  assert.equal(report.nextExpiry.expiresAt, 140);
  assert.equal(report.pages[1].status, "skipped");
  assert.equal(report.pages[3].status, "missing-timestamp");
  assert.equal(report.pages[6].status, "cached-expired");
  assert.equal(report.pages[6].wouldReuse, false);
});

test("handles a generated history beyond ordinary Math argument limits", () => {
  const count = 150_000;
  const entries = Array.from({ length: count }, (_, index) => ({
    source: index % 2 === 0 ? "beta" : "alpha",
    page: index + 1,
    answer: success(index % 2 === 0 ? 10 + index : 20 + index),
  }));
  const summary = summarizeCacheResultAges(entries, 200_000);
  assert.deepEqual(
    summary.sources.map(
      ({
        source,
        pageCount,
        successfulCount,
        oldestFetchedAt,
        newestFetchedAt,
      }) => ({
        source,
        pageCount,
        successfulCount,
        oldestFetchedAt,
        newestFetchedAt,
      }),
    ),
    [
      {
        source: "alpha",
        pageCount: 75_000,
        successfulCount: 75_000,
        oldestFetchedAt: 21,
        newestFetchedAt: 150_019,
      },
      {
        source: "beta",
        pageCount: 75_000,
        successfulCount: 75_000,
        oldestFetchedAt: 10,
        newestFetchedAt: 150_008,
      },
    ],
  );

  const report = explainCacheHitRefreshDue({
    entries,
    originalPolicy: { keepMs: 200_000 },
    currentPolicy: { keepMs: 200_000 },
    now: () => 200_000,
  });
  assert.equal(report.pages.length, count);
  assert.equal(report.nextExpiry.expiresAt, 200_010);
  assert.deepEqual(
    report.nextExpiry.pages.map(({ source, page }) => ({ source, page })),
    [{ source: "beta", page: 1 }],
  );
});
