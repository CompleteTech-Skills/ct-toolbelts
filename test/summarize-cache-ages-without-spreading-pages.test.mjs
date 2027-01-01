import test from "node:test";
import assert from "node:assert/strict";
import { summarizeCacheResultAges } from "../packages/core/src/cache-result-age-summary.ts";

function referenceSummarize(entries, now) {
  const bySource = new Map();
  const pages = [];
  for (const entry of entries) {
    let page;
    if (entry.answer.ok) {
      const fetchedAt = entry.answer.fetchedAt;
      const validTime =
        typeof fetchedAt === "number" &&
        Number.isFinite(fetchedAt) &&
        fetchedAt <= now;
      page = Object.freeze({
        source: entry.source,
        page: entry.page,
        outcome: "success",
        empty: entry.answer.results.length === 0,
        fromCache: entry.answer.fromCache === true,
        fetchedAt: validTime ? fetchedAt : null,
        ageMs: validTime ? now - fetchedAt : null,
      });
    } else {
      page = Object.freeze({
        source: entry.source,
        page: entry.page,
        outcome: "skipped",
        empty: false,
        fromCache: false,
        fetchedAt: null,
        ageMs: null,
        ...(entry.answer.retryAt === undefined
          ? {}
          : { retryAt: entry.answer.retryAt }),
      });
    }
    pages.push(page);
    const list = bySource.get(entry.source) ?? [];
    list.push(page);
    bySource.set(entry.source, list);
  }
  const sources = [...bySource]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([source, sourcePages]) => {
      const successful = sourcePages.filter((p) => p.outcome === "success");
      const times = successful.map((p) => p.fetchedAt);
      const consistent = times.every((t) => t !== null);
      const oldest = consistent && times.length ? Math.min(...times) : null;
      const newest = consistent && times.length ? Math.max(...times) : null;
      return Object.freeze({
        source,
        pageCount: sourcePages.length,
        successfulCount: successful.length,
        emptyCount: successful.filter((p) => p.empty).length,
        skippedCount: sourcePages.length - successful.length,
        oldestFetchedAt: oldest,
        newestFetchedAt: newest,
        ageMs: oldest === null ? null : now - oldest,
      });
    });
  return Object.freeze({
    pages: Object.freeze(pages),
    sources: Object.freeze(sources),
  });
}

function makeUnreadableResults(length) {
  const results = new Array(length);
  for (let i = 0; i < length; i++) {
    Object.defineProperty(results, i, {
      enumerable: true,
      get() {
        throw new Error("result content must not be read");
      },
    });
  }
  return results;
}

test("summarizes a single-source history larger than the argument spread limit", () => {
  const count = 200_000;
  const now = 500_000;
  const entries = new Array(count);
  for (let i = 0; i < count; i++) {
    const isSkipped = i % 10 === 0;
    const isEmpty = !isSkipped && i % 4 === 0;
    entries[i] = {
      source: "alpha",
      page: i + 1,
      answer: isSkipped
        ? { ok: false, retryAt: now + 60_000 + i }
        : {
            ok: true,
            results: isEmpty ? [] : [null],
            fetchedAt: 100_000 + i,
            fromCache: i % 2 === 0,
          },
    };
  }

  const summary = summarizeCacheResultAges(entries, now);
  assert.equal(summary.pages.length, count);
  assert.equal(summary.sources.length, 1);

  const source = summary.sources[0];
  assert.equal(source.source, "alpha");
  assert.equal(source.pageCount, count);
  assert.equal(source.skippedCount, 20_000);
  assert.equal(source.successfulCount, 180_000);
  assert.equal(source.emptyCount, 40_000);
  assert.equal(source.oldestFetchedAt, 100_001);
  assert.equal(source.newestFetchedAt, 100_000 + count - 1);
  assert.equal(source.ageMs, now - 100_001);

  assert.equal(Object.isFrozen(summary), true);
  assert.equal(Object.isFrozen(summary.pages), true);
  assert.equal(Object.isFrozen(summary.sources), true);
  assert.equal(Object.isFrozen(source), true);
  assert.equal(Object.isFrozen(summary.pages[0]), true);
  assert.equal(Object.isFrozen(summary.pages[count - 1]), true);
});

test("matches reference on short interleaved cases with skipped retries, empty cached pages, and timestamp zero", () => {
  const now = 10_000;
  const cases = [
    [],
    [
      {
        source: "beta",
        page: 1,
        answer: { ok: true, results: [], fetchedAt: 0, fromCache: true },
      },
      { source: "alpha", page: 2, answer: { ok: false, retryAt: 20_000 } },
      {
        source: "beta",
        page: 2,
        answer: {
          ok: true,
          results: makeUnreadableResults(1),
          fetchedAt: 5_000,
          fromCache: false,
        },
      },
      { source: "alpha", page: 1, answer: { ok: false } },
      {
        source: "gamma",
        page: 1,
        answer: {
          ok: true,
          results: makeUnreadableResults(2),
          fetchedAt: 2_000,
          fromCache: true,
        },
      },
      { source: "beta", page: 3, answer: { ok: false, retryAt: 30_000 } },
      {
        source: "gamma",
        page: 2,
        answer: { ok: true, results: [], fetchedAt: 1_000, fromCache: true },
      },
      {
        source: "delta",
        page: 1,
        answer: { ok: true, results: [], fetchedAt: 0, fromCache: true },
      },
      {
        source: "delta",
        page: 2,
        answer: {
          ok: true,
          results: makeUnreadableResults(1),
          fetchedAt: 10_000,
          fromCache: false,
        },
      },
    ],
    [
      // Undated success first, then valid successes
      {
        source: "u",
        page: 1,
        answer: { ok: true, results: [], fromCache: true },
      },
      {
        source: "u",
        page: 2,
        answer: { ok: true, results: [], fetchedAt: 0, fromCache: true },
      },
      // Valid success first, then future success
      {
        source: "f",
        page: 1,
        answer: { ok: true, results: [], fetchedAt: 100, fromCache: false },
      },
      {
        source: "f",
        page: 2,
        answer: { ok: true, results: [], fetchedAt: 10_001, fromCache: true },
      },
      // Valid success before and after NaN
      {
        source: "n",
        page: 1,
        answer: { ok: true, results: [], fetchedAt: 0, fromCache: false },
      },
      {
        source: "n",
        page: 2,
        answer: {
          ok: true,
          results: [],
          fetchedAt: Number.NaN,
          fromCache: true,
        },
      },
      {
        source: "n",
        page: 3,
        answer: { ok: true, results: [], fetchedAt: 500, fromCache: true },
      },
      // Only skipped rows
      { source: "s", page: 1, answer: { ok: false, retryAt: 12_000 } },
      { source: "s", page: 2, answer: { ok: false } },
    ],
  ];

  for (const entries of cases) {
    const actual = summarizeCacheResultAges(entries, now);
    const expected = referenceSummarize(entries, now);
    assert.deepEqual(actual, expected);
    assert.equal(Object.isFrozen(actual), true);
    assert.equal(Object.isFrozen(actual.pages), true);
    assert.equal(Object.isFrozen(actual.sources), true);
    for (const page of actual.pages) {
      assert.equal(Object.isFrozen(page), true);
    }
    for (const source of actual.sources) {
      assert.equal(Object.isFrozen(source), true);
    }
  }
});

test("timestamp zero is treated as valid and sets ageMs equal to now", () => {
  const now = 42_000;
  const summary = summarizeCacheResultAges(
    [
      {
        source: "z",
        page: 1,
        answer: { ok: true, results: [], fetchedAt: 0, fromCache: true },
      },
    ],
    now,
  );
  assert.deepEqual(summary.pages[0], {
    source: "z",
    page: 1,
    outcome: "success",
    empty: true,
    fromCache: true,
    fetchedAt: 0,
    ageMs: 42_000,
  });
  assert.deepEqual(summary.sources[0], {
    source: "z",
    pageCount: 1,
    successfulCount: 1,
    emptyCount: 1,
    skippedCount: 0,
    oldestFetchedAt: 0,
    newestFetchedAt: 0,
    ageMs: 42_000,
  });
});

test("single undated or future success in a long history makes source overall age unknown", () => {
  const count = 150_000;
  const now = 300_000;
  const entries = new Array(count);
  for (let i = 0; i < count; i++) {
    entries[i] = {
      source: "alpha",
      page: i + 1,
      answer: {
        ok: true,
        results: [],
        fetchedAt: i === 75_000 ? now + 1 : i,
        fromCache: true,
      },
    };
  }
  const summary = summarizeCacheResultAges(entries, now);
  assert.equal(summary.sources[0].pageCount, count);
  assert.equal(summary.sources[0].successfulCount, count);
  assert.equal(summary.sources[0].emptyCount, count);
  assert.equal(summary.sources[0].skippedCount, 0);
  assert.equal(summary.sources[0].oldestFetchedAt, null);
  assert.equal(summary.sources[0].newestFetchedAt, null);
  assert.equal(summary.sources[0].ageMs, null);
  assert.equal(summary.pages[0].fetchedAt, 0);
  assert.equal(summary.pages[75_000].fetchedAt, null);
  assert.equal(summary.pages[75_000].ageMs, null);
});
