import test from "node:test";
import assert from "node:assert/strict";
import { createSearchCache } from "../packages/core/src/search-cache.ts";
import { explainCacheHitRefreshDue } from "../packages/core/src/cache-hit-refresh-due.ts";

function memoryFile() {
  let text;
  let reads = 0;
  let writes = 0;
  return {
    get reads() {
      return reads;
    },
    get writes() {
      return writes;
    },
    async read() {
      reads++;
      return text;
    },
    async replace(next) {
      writes++;
      text = next;
    },
  };
}

test("matches actual cache hits immediately before, at, and after expiry including empty results", async () => {
  let now = Date.UTC(2026, 5, 1, 12, 0, 0);
  let asks = 0;
  const file = memoryFile();
  const cache = createSearchCache({ file, now: () => now });
  const policy = { saveToDisk: false, keepMs: 1000 };

  const initialEmpty = await cache.search(
    "alpha",
    { text: "secret empty query", page: 1 },
    policy,
    async () => {
      asks++;
      return { ok: true, results: [] };
    },
  );
  assert.equal(initialEmpty.ok, true);
  assert.equal(initialEmpty.fromCache, undefined);
  assert.equal(asks, 1);

  const fetchedAt = initialEmpty.fetchedAt;
  const expiresAt = fetchedAt + policy.keepMs;

  // Immediately before expiry (expiresAt - 1): projection says reusable, cache hits.
  now = expiresAt - 1;
  const beforeReads = file.reads;
  const beforeWrites = file.writes;
  const beforeAsks = asks;
  const freshHit = await cache.search(
    "alpha",
    { text: "secret empty query", page: 1 },
    policy,
    async () => {
      asks++;
      return { ok: true, results: ["should-not-run"] };
    },
  );
  assert.equal(asks, beforeAsks);
  assert.equal(freshHit.fromCache, true);
  assert.deepEqual(freshHit.results, []);

  const beforeReport = explainCacheHitRefreshDue({
    entries: [{ source: "alpha", page: 1, answer: freshHit }],
    originalPolicy: policy,
    currentPolicy: policy,
    now: () => now,
  });
  assert.equal(beforeReport.effectiveKeepMs, 1000);
  assert.equal(beforeReport.pages[0].status, "cached-fresh");
  assert.equal(beforeReport.pages[0].empty, true);
  assert.equal(beforeReport.pages[0].wouldReuse, true);
  assert.equal(beforeReport.pages[0].expiresAt, expiresAt);
  assert.equal(beforeReport.pages[0].remainingMs, 1);
  assert.equal(beforeReport.pages[0].limitingPolicy, "same");
  assert.equal(beforeReport.nextExpiry.expiresAt, expiresAt);
  assert.equal(beforeReport.nextExpiry.remainingMs, 1);
  assert.equal(beforeReport.nextExpiry.pages.length, 1);

  // Verify the projection itself never touched the cache file.
  assert.equal(file.reads, beforeReads + 1);
  assert.equal(file.writes, beforeWrites);
  assert.doesNotMatch(JSON.stringify(beforeReport), /secret empty query/);

  // At expiry (expiresAt): projection says expired, cache issues a fresh request.
  now = expiresAt;
  const atReport = explainCacheHitRefreshDue({
    entries: [{ source: "alpha", page: 1, answer: freshHit }],
    originalPolicy: policy,
    currentPolicy: policy,
    now: () => now,
  });
  assert.equal(atReport.pages[0].status, "cached-expired");
  assert.equal(atReport.pages[0].wouldReuse, false);
  assert.equal(atReport.pages[0].remainingMs, 0);
  assert.equal(atReport.pages[0].expiresAt, expiresAt);
  assert.equal(atReport.nextExpiry, null);

  const atAnswer = await cache.search(
    "alpha",
    { text: "secret empty query", page: 1 },
    policy,
    async () => {
      asks++;
      return { ok: true, results: ["refreshed"] };
    },
  );
  assert.equal(asks, 2);
  assert.equal(atAnswer.fromCache, undefined);
  assert.deepEqual(atAnswer.results, ["refreshed"]);

  // After expiry (expiresAt + 1) evaluated against the old cached answer.
  now = expiresAt + 1;
  const afterReport = explainCacheHitRefreshDue({
    entries: [{ source: "alpha", page: 1, answer: freshHit }],
    originalPolicy: policy,
    currentPolicy: policy,
    now: () => now,
  });
  assert.equal(afterReport.pages[0].status, "cached-expired");
  assert.equal(afterReport.pages[0].wouldReuse, false);
  assert.equal(afterReport.pages[0].remainingMs, 0);
  assert.equal(afterReport.nextExpiry, null);
});

test("matches actual cache behaviour on policy shortening and policy lengthening", async () => {
  // Policy shortening: saved with 5000ms, repeated with 1000ms.
  {
    let now = Date.UTC(2026, 5, 2, 0, 0, 0);
    let asks = 0;
    const cache = createSearchCache({ file: memoryFile(), now: () => now });
    const originalPolicy = { saveToDisk: false, keepMs: 5000 };
    const shortenedPolicy = { saveToDisk: false, keepMs: 1000 };

    const saved = await cache.search(
      "beta",
      { text: "shorten", page: 1 },
      originalPolicy,
      async () => {
        asks++;
        return { ok: true, results: ["v1"] };
      },
    );
    const expiresAt = saved.fetchedAt + shortenedPolicy.keepMs;

    now = expiresAt - 1;
    const beforeShort = explainCacheHitRefreshDue({
      entries: [{ source: "beta", page: 1, answer: saved }],
      originalPolicy,
      currentPolicy: shortenedPolicy,
      now: () => now,
    });
    assert.equal(beforeShort.effectiveKeepMs, 1000);
    assert.equal(beforeShort.pages[0].limitingPolicy, "current");
    assert.equal(beforeShort.pages[0].status, "fresh-noncached");
    assert.equal(beforeShort.pages[0].wouldReuse, true);
    assert.equal(beforeShort.pages[0].expiresAt, expiresAt);

    const hitBefore = await cache.search(
      "beta",
      { text: "shorten", page: 1 },
      shortenedPolicy,
      async () => {
        asks++;
        return { ok: true, results: ["v2"] };
      },
    );
    assert.equal(asks, 1);
    assert.equal(hitBefore.fromCache, true);

    now = expiresAt;
    const atShort = explainCacheHitRefreshDue({
      entries: [{ source: "beta", page: 1, answer: hitBefore }],
      originalPolicy,
      currentPolicy: shortenedPolicy,
      now: () => now,
    });
    assert.equal(atShort.pages[0].status, "cached-expired");
    assert.equal(atShort.pages[0].wouldReuse, false);
    assert.equal(atShort.pages[0].limitingPolicy, "current");

    const missAt = await cache.search(
      "beta",
      { text: "shorten", page: 1 },
      shortenedPolicy,
      async () => {
        asks++;
        return { ok: true, results: ["v2"] };
      },
    );
    assert.equal(asks, 2);
    assert.equal(missAt.fromCache, undefined);
  }

  // Policy lengthening: saved with 1000ms, repeated with 5000ms.
  // The cache deletes entries once fetchedAt + original keepMs <= now.
  {
    let now = Date.UTC(2026, 5, 2, 1, 0, 0);
    let asks = 0;
    const cache = createSearchCache({ file: memoryFile(), now: () => now });
    const originalPolicy = { saveToDisk: false, keepMs: 1000 };
    const lengthenedPolicy = { saveToDisk: false, keepMs: 5000 };

    const saved = await cache.search(
      "gamma",
      { text: "lengthen", page: 1 },
      originalPolicy,
      async () => {
        asks++;
        return { ok: true, results: ["v1"] };
      },
    );
    const expiresAt = saved.fetchedAt + originalPolicy.keepMs;

    now = expiresAt - 1;
    const hitBefore = await cache.search(
      "gamma",
      { text: "lengthen", page: 1 },
      lengthenedPolicy,
      async () => {
        asks++;
        return { ok: true, results: ["v2"] };
      },
    );
    assert.equal(asks, 1);
    assert.equal(hitBefore.fromCache, true);

    now = expiresAt;
    const atLong = explainCacheHitRefreshDue({
      entries: [{ source: "gamma", page: 1, answer: hitBefore }],
      originalPolicy,
      currentPolicy: lengthenedPolicy,
      now: () => now,
    });
    assert.equal(atLong.effectiveKeepMs, 1000);
    assert.equal(atLong.pages[0].limitingPolicy, "original");
    assert.equal(atLong.pages[0].status, "cached-expired");
    assert.equal(atLong.pages[0].wouldReuse, false);

    const missAt = await cache.search(
      "gamma",
      { text: "lengthen", page: 1 },
      lengthenedPolicy,
      async () => {
        asks++;
        return { ok: true, results: ["v2"] };
      },
    );
    assert.equal(asks, 2);
    assert.equal(missAt.fromCache, undefined);
  }
});

test("remains fresh across UTC day rollover and while quota is exhausted", async () => {
  let now = Date.UTC(2026, 0, 1, 23, 59, 59);
  let asks = 0;
  const cache = createSearchCache({ file: memoryFile(), now: () => now });
  const policy = { saveToDisk: false, keepMs: 3000, dailyLimit: 1 };

  const initial = await cache.search(
    "delta",
    { text: "midnight", page: 1 },
    policy,
    async () => {
      asks++;
      return { ok: true, results: ["saved"] };
    },
  );
  assert.equal(asks, 1);
  const expiresAt = initial.fetchedAt + policy.keepMs;

  // Quota is already exhausted (1 of 1 used), and we are still before midnight.
  now = Date.UTC(2026, 0, 1, 23, 59, 59, 500);
  const hitWhileExhausted = await cache.search(
    "delta",
    { text: "midnight", page: 1 },
    policy,
    async () => {
      asks++;
      return { ok: true, results: ["wrong"] };
    },
  );
  assert.equal(asks, 1);
  assert.equal(hitWhileExhausted.ok, true);
  assert.equal(hitWhileExhausted.fromCache, true);

  const otherWhileExhausted = await cache.search(
    "delta",
    { text: "other", page: 2 },
    policy,
    async () => {
      asks++;
      return { ok: true, results: ["wrong"] };
    },
  );
  assert.equal(asks, 1);
  assert.equal(otherWhileExhausted.ok, false);
  assert.equal(otherWhileExhausted.kind, "limit-reached");

  const reportBeforeMidnight = explainCacheHitRefreshDue({
    entries: [
      { source: "delta", page: 1, answer: hitWhileExhausted },
      { source: "delta", page: 2, answer: otherWhileExhausted },
    ],
    originalPolicy: policy,
    currentPolicy: policy,
    now: () => now,
  });
  assert.equal(reportBeforeMidnight.pages[0].status, "cached-fresh");
  assert.equal(reportBeforeMidnight.pages[0].wouldReuse, true);
  assert.equal(reportBeforeMidnight.pages[1].status, "skipped");
  assert.equal(reportBeforeMidnight.pages[1].wouldReuse, false);
  assert.equal(
    reportBeforeMidnight.pages[1].retryAt,
    Date.UTC(2026, 0, 2, 0, 0, 0),
  );

  // Move across UTC day rollover while the saved answer is still fresh.
  now = Date.UTC(2026, 0, 2, 0, 0, 0, 500);
  const reportAfterRollover = explainCacheHitRefreshDue({
    entries: [{ source: "delta", page: 1, answer: hitWhileExhausted }],
    originalPolicy: policy,
    currentPolicy: policy,
    now: () => now,
  });
  assert.equal(reportAfterRollover.pages[0].status, "cached-fresh");
  assert.equal(reportAfterRollover.pages[0].wouldReuse, true);
  assert.equal(reportAfterRollover.pages[0].expiresAt, expiresAt);
  assert.equal(reportAfterRollover.pages[0].remainingMs, expiresAt - now);

  const hitAfterRollover = await cache.search(
    "delta",
    { text: "midnight", page: 1 },
    policy,
    async () => {
      asks++;
      return { ok: true, results: ["wrong"] };
    },
  );
  assert.equal(asks, 1);
  assert.equal(hitAfterRollover.fromCache, true);
});

test("keeps absent timestamps, fresh noncached, and skipped sources distinct and groups earliest expiry", () => {
  const now = 5000;
  const report = explainCacheHitRefreshDue({
    entries: [
      {
        source: "src-a",
        page: 1,
        answer: { ok: true, results: ["r1"], fetchedAt: 4200, fromCache: true },
      },
      {
        source: "src-b",
        page: 2,
        answer: { ok: true, results: [], fetchedAt: 4200, fromCache: true },
      },
      {
        source: "src-a",
        page: 3,
        answer: {
          ok: true,
          results: ["later"],
          fetchedAt: 4500,
          fromCache: true,
        },
      },
      {
        source: "src-c",
        page: 1,
        answer: { ok: true, results: ["fresh"], fetchedAt: 4900 },
      },
      {
        source: "src-d",
        page: 1,
        answer: { ok: true, results: ["no-time"], fromCache: true },
      },
      {
        source: "src-e",
        page: 1,
        answer: {
          ok: true,
          results: ["future"],
          fetchedAt: 6000,
          fromCache: true,
        },
      },
      {
        source: "src-f",
        page: 1,
        answer: {
          ok: false,
          kind: "limit-reached",
          message: "Daily search limit reached for src-f",
          retryAt: 9000,
        },
      },
    ],
    originalPolicy: { keepMs: 1000 },
    currentPolicy: { keepMs: 1000 },
    now: () => now,
  });

  const byKey = new Map(report.pages.map((p) => [`${p.source}:${p.page}`, p]));
  assert.equal(byKey.get("src-a:1").status, "cached-fresh");
  assert.equal(byKey.get("src-b:2").status, "cached-fresh");
  assert.equal(byKey.get("src-b:2").empty, true);
  assert.equal(byKey.get("src-a:3").status, "cached-fresh");
  assert.equal(byKey.get("src-c:1").status, "fresh-noncached");
  assert.equal(byKey.get("src-c:1").fromCache, false);
  assert.equal(byKey.get("src-c:1").expiresAt, 5900);
  assert.equal(byKey.get("src-d:1").status, "missing-timestamp");
  assert.equal(byKey.get("src-d:1").expiresAt, null);
  assert.equal(byKey.get("src-d:1").remainingMs, null);
  assert.equal(byKey.get("src-d:1").wouldReuse, null);
  assert.equal(byKey.get("src-e:1").status, "missing-timestamp");
  assert.equal(byKey.get("src-e:1").wouldReuse, null);
  assert.equal(byKey.get("src-f:1").status, "skipped");
  assert.equal(byKey.get("src-f:1").wouldReuse, false);
  assert.equal(byKey.get("src-f:1").retryAt, 9000);

  // Earliest group contains both src-a:1 and src-b:2 (both expire at 5200).
  assert.ok(report.nextExpiry);
  assert.equal(report.nextExpiry.expiresAt, 5200);
  assert.equal(report.nextExpiry.remainingMs, 200);
  assert.deepEqual(
    report.nextExpiry.pages.map((p) => `${p.source}:${p.page}`),
    ["src-a:1", "src-b:2"],
  );
  assert.equal(Object.isFrozen(report), true);
  assert.equal(Object.isFrozen(report.pages), true);
  assert.equal(Object.isFrozen(report.nextExpiry), true);
});

test("rejects invalid options, clocks, and retention policies", () => {
  assert.throws(() => explainCacheHitRefreshDue(null), TypeError);
  assert.throws(
    () =>
      explainCacheHitRefreshDue({
        entries: [],
        originalPolicy: { keepMs: 1000 },
        currentPolicy: { keepMs: 1000 },
        now: 100,
      }),
    TypeError,
  );
  assert.throws(
    () =>
      explainCacheHitRefreshDue({
        entries: [],
        originalPolicy: { keepMs: -1 },
        currentPolicy: { keepMs: 1000 },
        now: () => 100,
      }),
    RangeError,
  );
  assert.throws(
    () =>
      explainCacheHitRefreshDue({
        entries: [],
        originalPolicy: { keepMs: 1000 },
        currentPolicy: { keepMs: Number.NaN },
        now: () => 100,
      }),
    RangeError,
  );
  assert.throws(
    () =>
      explainCacheHitRefreshDue({
        entries: [],
        originalPolicy: { keepMs: 1000 },
        currentPolicy: { keepMs: 1000 },
        now: () => Number.POSITIVE_INFINITY,
      }),
    RangeError,
  );
});
