import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { explainCacheHitRefreshDue } from "../packages/core/src/cache-hit-refresh-due.ts";
import { summarizeCacheResultAges } from "../packages/core/src/cache-result-age-summary.ts";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

test("a shared original policy keeps the existing report shape", () => {
  const entries = [
    {
      source: "catalog",
      page: 1,
      answer: { ok: true, results: [], fetchedAt: 5, fromCache: true },
    },
  ];
  const report = explainCacheHitRefreshDue({
    entries,
    originalPolicy: { keepMs: 10 },
    currentPolicy: { keepMs: 20 },
    now: () => 12,
  });
  const summary = summarizeCacheResultAges(entries, 12);
  const page = {
    ...summary.pages[0],
    status: "cached-fresh",
    expiresAt: 15,
    remainingMs: 3,
    wouldReuse: true,
    limitingPolicy: "original",
  };
  assert.deepEqual(report, {
    now: 12,
    originalKeepMs: 10,
    currentKeepMs: 20,
    effectiveKeepMs: 10,
    summary,
    pages: [page],
    nextExpiry: { expiresAt: 15, remainingMs: 3, pages: [page] },
  });
});

test("one clock reading covers repeated page labels, unknown times and skips", () => {
  const cached = {
    ok: true,
    results: ["fixture"],
    fetchedAt: 10,
    fromCache: true,
  };
  const entries = [
    { source: "a", page: 1, answer: cached, originalPolicy: { keepMs: 0 } },
    { source: "a", page: 1, answer: cached, originalPolicy: { keepMs: 10 } },
    {
      source: "b",
      page: 2,
      answer: { ok: true, results: [] },
      originalPolicy: { keepMs: 30 },
    },
    {
      source: "c",
      page: 1,
      answer: { ...cached, fetchedAt: 16 },
      originalPolicy: { keepMs: 5 },
    },
    {
      source: "d",
      page: 1,
      answer: {
        ok: false,
        kind: "limit-reached",
        message: "Wait",
        retryAt: 18,
      },
      originalPolicy: { keepMs: 5 },
    },
  ];
  let reads = 0;
  const report = explainCacheHitRefreshDue({
    entries,
    currentPolicy: { keepMs: 10 },
    now: () => 15 + reads++,
  });
  assert.equal(reads, 1);
  assert.deepEqual(report.summary, summarizeCacheResultAges(entries, 15));
  assert.equal(report.currentKeepMs, 10);
  assert.ok(!("originalKeepMs" in report));
  assert.ok(!("effectiveKeepMs" in report));
  assert.deepEqual(
    report.pages.map((p) => [
      p.status,
      p.limitingPolicy,
      p.expiresAt,
      p.remainingMs,
      p.wouldReuse,
    ]),
    [
      ["cached-expired", "original", 10, 0, false],
      ["cached-fresh", "same", 20, 5, true],
      ["missing-timestamp", null, null, null, null],
      ["missing-timestamp", null, null, null, null],
      ["skipped", null, null, null, false],
    ],
  );
  assert.equal(report.pages[2].empty, true);
  assert.equal(report.pages[4].empty, false);
  assert.equal(report.pages[4].retryAt, 18);
  assert.deepEqual(report.nextExpiry.pages, [report.pages[1]]);
  assert.ok(Object.isFrozen(report));
  assert.ok(Object.isFrozen(report.pages));
  assert.ok(report.pages.every(Object.isFrozen));
  assert.ok(Object.isFrozen(report.nextExpiry.pages));
  assert.doesNotMatch(JSON.stringify(report), /fixture/);
});

test("per-page policies must be unambiguous, finite and non-negative", () => {
  const entry = {
    source: "a",
    page: 1,
    answer: { ok: true, results: [], fetchedAt: 0 },
  };
  const forecast = (originalPolicy, shared = {}) =>
    explainCacheHitRefreshDue({
      ...shared,
      entries: [
        { ...entry, originalPolicy: { keepMs: 20 } },
        { ...entry, page: 2, originalPolicy },
      ],
      currentPolicy: { keepMs: 10 },
      now: () => 5,
    });
  assert.throws(
    () => forecast({ keepMs: 1 }, { originalPolicy: { keepMs: 30 } }),
    /either.*each entry/i,
  );
  assert.throws(() => forecast(undefined), TypeError);
  assert.throws(() => forecast(null), TypeError);
  for (const keepMs of [-1, NaN, Infinity, "5"]) {
    assert.throws(() => forecast({ keepMs }), RangeError);
  }
});

test("reopened searches match each forecast through a policy increase, reduction and exhausted budget", async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "page-expiry-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "cache.json");
  const source = "sample-catalog";
  const short = { saveToDisk: true, dailyLimit: 4, keepMs: 100 };
  const long = { ...short, keepMs: 500 };
  const reduced = { ...short, keepMs: 150 };
  const calls = [];
  let time = 0;
  const now = () => time;
  function reopen(policy) {
    const cache = createSearchCache({ file: nodeCacheFile(path), now });
    return (page) =>
      cache.search(source, { text: "sample", page }, policy, async () => {
        calls.push([page, time]);
        return { ok: true, results: page === 3 ? [] : [time] };
      });
  }

  await reopen(short)(1);
  time = 20;
  const longer = reopen(long);
  const second = await longer(2);
  const first = await longer(1);
  assert.equal(first.fromCache, true);
  const increased = explainCacheHitRefreshDue({
    entries: [
      { source, page: 1, answer: first, originalPolicy: short },
      { source, page: 2, answer: second, originalPolicy: long },
    ],
    currentPolicy: long,
    now,
  });
  assert.deepEqual(
    increased.pages.map((p) => [p.status, p.limitingPolicy, p.expiresAt]),
    [
      ["cached-fresh", "original", 100],
      ["fresh-noncached", "same", 520],
    ],
  );
  assert.deepEqual(calls, [
    [1, 0],
    [2, 20],
  ]);

  // The empty third page expires with page two despite being fetched later.
  time = 70;
  await reopen(short)(3);
  time = 99;
  const reader = reopen(reduced);
  const entries = [
    { source, page: 3, answer: await reader(3), originalPolicy: short },
    { source, page: 1, answer: await reader(1), originalPolicy: short },
    { source, page: 2, answer: await reader(2), originalPolicy: long },
  ];
  const forecast = (entries) =>
    explainCacheHitRefreshDue({ entries, currentPolicy: reduced, now });
  const before = forecast(entries);
  assert.ok(
    before.pages.every((p) => p.status === "cached-fresh" && p.wouldReuse),
  );
  assert.equal(before.pages[0].empty, true);
  assert.deepEqual(
    before.pages.map((p) => [
      p.originalKeepMs,
      p.effectiveKeepMs,
      p.limitingPolicy,
      p.expiresAt,
      p.remainingMs,
    ]),
    [
      [100, 100, "original", 170, 71],
      [100, 100, "original", 100, 1],
      [500, 150, "current", 170, 71],
    ],
  );
  assert.deepEqual(before.nextExpiry, {
    expiresAt: 100,
    remainingMs: 1,
    pages: [before.pages[1]],
  });
  assert.deepEqual(calls, [
    [1, 0],
    [2, 20],
    [3, 70],
  ]);

  time = 100;
  const boundary = forecast(entries);
  assert.equal(boundary.pages[1].status, "cached-expired");
  assert.equal(boundary.pages[1].remainingMs, 0);
  assert.deepEqual(boundary.nextExpiry, {
    expiresAt: 170,
    remainingMs: 70,
    pages: [boundary.pages[0], boundary.pages[2]],
  });
  const refreshed = await reopen(reduced)(1);
  assert.equal(refreshed.fetchedAt, 100);
  assert.equal(refreshed.fromCache, undefined);
  assert.deepEqual(calls, [
    [1, 0],
    [2, 20],
    [3, 70],
    [1, 100],
  ]);

  // The refresh spent the last request. Both tied pages still hit until 170.
  time = 169;
  const exhausted = reopen(reduced);
  const updated = [
    entries[0],
    { source, page: 1, answer: refreshed, originalPolicy: reduced },
    entries[2],
  ];
  assert.equal(forecast(updated).nextExpiry.remainingMs, 1);
  assert.equal((await exhausted(2)).fromCache, true);
  const empty = await exhausted(3);
  assert.equal(empty.fromCache, true);
  assert.deepEqual(empty.results, []);

  time = 170;
  assert.equal(forecast(entries).nextExpiry, null);
  const expired = forecast(updated);
  assert.deepEqual(
    expired.pages.map((p) => [p.page, p.wouldReuse, p.remainingMs]),
    [
      [3, false, 0],
      [1, true, 80],
      [2, false, 0],
    ],
  );
  assert.deepEqual(expired.nextExpiry, {
    expiresAt: 250,
    remainingMs: 80,
    pages: [expired.pages[1]],
  });
  const replay = reopen(reduced);
  const skipped = [await replay(2), await replay(3)];
  for (const answer of skipped) {
    assert.deepEqual(answer, {
      ok: false,
      kind: "limit-reached",
      message: `Daily search limit reached for ${source}`,
      retryAt: Date.UTC(1970, 0, 2),
    });
  }
  const hit = await replay(1);
  assert.equal(hit.fromCache, true);
  assert.equal(hit.fetchedAt, 100);
  const after = forecast([
    { source, page: 2, answer: skipped[0], originalPolicy: long },
    { source, page: 3, answer: skipped[1], originalPolicy: short },
    { source, page: 1, answer: hit, originalPolicy: reduced },
  ]);
  assert.deepEqual(
    after.pages
      .filter((p) => p.status === "skipped")
      .map((p) => [p.source, p.page]),
    [
      [source, 2],
      [source, 3],
    ],
  );
  assert.equal(after.nextExpiry.expiresAt, expired.nextExpiry.expiresAt);
  assert.equal(calls.length, 4);
});
