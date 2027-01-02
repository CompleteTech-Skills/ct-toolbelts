import test from "node:test";
import assert from "node:assert/strict";
import { compareRefreshOrderQuotaCost } from "../packages/core/src/cache-quota-cost-of-refresh-order.ts";

const NOW = Date.UTC(2026, 5, 10, 12, 0, 0);
const NEXT_UTC_MIDNIGHT = Date.UTC(2026, 5, 11, 0, 0, 0);

test("compares two refresh orders against the same partially warm cache and reports exclusive completeness", async () => {
  const report = await compareRefreshOrderQuotaCost({
    now: NOW,
    sources: {
      alpha: { keepMs: 60_000, dailyLimit: 2 },
    },
    startingCache: [
      // Partially warm: query "lint" already has page 1 in cache; page 2 is cold.
      {
        source: "alpha",
        text: "lint",
        page: 1,
        fetchedAt: NOW - 10_000,
        keepMs: 60_000,
        results: [{ id: "lint-1" }],
      },
    ],
    requiredQueries: [
      {
        id: "lint",
        pages: [
          { source: "alpha", text: "lint", page: 1 },
          { source: "alpha", text: "lint", page: 2 },
        ],
      },
      {
        id: "format",
        pages: [
          { source: "alpha", text: "format", page: 1 },
          { source: "alpha", text: "format", page: 2 },
        ],
      },
    ],
    first: {
      name: "finish-lint-first",
      steps: [
        { source: "alpha", text: "lint", page: 1 },
        {
          source: "alpha",
          text: "lint",
          page: 2,
          answer: { ok: true, results: [{ id: "lint-2" }] },
        },
        {
          source: "alpha",
          text: "format",
          page: 1,
          answer: { ok: true, results: [{ id: "fmt-1" }] },
        },
        {
          source: "alpha",
          text: "format",
          page: 2,
          answer: { ok: true, results: [{ id: "fmt-2" }] },
        },
      ],
    },
    second: {
      name: "format-first",
      steps: [
        {
          source: "alpha",
          text: "format",
          page: 1,
          answer: { ok: true, results: [{ id: "fmt-1" }] },
        },
        {
          source: "alpha",
          text: "format",
          page: 2,
          answer: { ok: true, results: [{ id: "fmt-2" }] },
        },
        { source: "alpha", text: "lint", page: 1 },
        {
          source: "alpha",
          text: "lint",
          page: 2,
          answer: { ok: true, results: [{ id: "lint-2" }] },
        },
      ],
    },
  });

  // First order hits warm lint page 1, fetches lint page 2 and format page 1, skips format page 2.
  assert.deepEqual(report.first.counts, {
    requests: 4,
    duplicateRequests: 0,
    fromCache: 1,
    fetched: 2,
    emptyOk: 0,
    skippedForQuota: 1,
    otherFailures: 0,
  });
  assert.deepEqual(
    report.first.steps.map((s) => s.outcome),
    ["from-cache", "fetched", "fetched", "skipped-for-quota"],
  );
  assert.equal(report.first.steps[3].retryAt, NEXT_UTC_MIDNIGHT);
  assert.deepEqual(report.first.completeQueryIds, ["lint"]);

  // Second order spends both calls on format, hits warm lint page 1, skips lint page 2.
  assert.deepEqual(report.second.counts, {
    requests: 4,
    duplicateRequests: 0,
    fromCache: 1,
    fetched: 2,
    emptyOk: 0,
    skippedForQuota: 1,
    otherFailures: 0,
  });
  assert.deepEqual(
    report.second.steps.map((s) => s.outcome),
    ["fetched", "fetched", "from-cache", "skipped-for-quota"],
  );
  assert.deepEqual(report.second.completeQueryIds, ["format"]);

  assert.deepEqual(report.completeOnlyInFirst, ["lint"]);
  assert.deepEqual(report.completeOnlyInSecond, ["format"]);
  assert.deepEqual(report.completeInBoth, []);
  assert.deepEqual(report.incompleteInBoth, []);
  assert.deepEqual(report.delta, {
    requests: 0,
    duplicateRequests: 0,
    fromCache: 0,
    fetched: 0,
    skippedForQuota: 0,
  });
});

test("keeps duplicate requests in call accounting while counting distinct required pages for completeness", async () => {
  const report = await compareRefreshOrderQuotaCost({
    now: NOW,
    sources: {
      alpha: { keepMs: 60_000, dailyLimit: 2 },
    },
    requiredQueries: [
      {
        id: "search",
        pages: [
          { source: "alpha", text: "deploy", page: 1 },
          { source: "alpha", text: " deploy ", page: 1 }, // duplicate after trim
          { source: "alpha", text: "deploy", page: 2 },
        ],
      },
    ],
    first: {
      name: "with-duplicates",
      steps: [
        {
          source: "alpha",
          text: "deploy",
          page: 1,
          answer: { ok: true, results: [{ id: "d1" }] },
        },
        {
          source: "alpha",
          text: " deploy ",
          page: 1,
          answer: { ok: true, results: [{ id: "d1-ignored" }] },
        },
        {
          source: "alpha",
          text: "deploy",
          page: 2,
          answer: { ok: true, results: [{ id: "d2" }] },
        },
      ],
    },
    second: {
      name: "unique-only",
      steps: [
        {
          source: "alpha",
          text: "deploy",
          page: 1,
          answer: { ok: true, results: [{ id: "d1" }] },
        },
        {
          source: "alpha",
          text: "deploy",
          page: 2,
          answer: { ok: true, results: [{ id: "d2" }] },
        },
      ],
    },
  });

  assert.deepEqual(report.first.counts, {
    requests: 3,
    duplicateRequests: 1,
    fromCache: 1,
    fetched: 2,
    emptyOk: 0,
    skippedForQuota: 0,
    otherFailures: 0,
  });
  assert.equal(report.first.steps[1].duplicate, true);
  assert.equal(report.first.steps[1].outcome, "from-cache");
  assert.deepEqual(report.first.queries, [
    {
      id: "search",
      requiredPages: 2,
      availablePages: 2,
      missingPages: [],
      complete: true,
    },
  ]);

  assert.deepEqual(report.second.counts, {
    requests: 2,
    duplicateRequests: 0,
    fromCache: 0,
    fetched: 2,
    emptyOk: 0,
    skippedForQuota: 0,
    otherFailures: 0,
  });
  assert.deepEqual(report.completeInBoth, ["search"]);
  assert.deepEqual(report.delta, {
    requests: -1,
    duplicateRequests: -1,
    fromCache: -1,
    fetched: 0,
    skippedForQuota: 0,
  });
});

test("caches and counts an empty successful answer as valid and complete", async () => {
  const report = await compareRefreshOrderQuotaCost({
    now: NOW,
    sources: {
      alpha: { keepMs: 60_000, dailyLimit: 1 },
    },
    requiredQueries: [
      {
        id: "empty-query",
        pages: [{ source: "alpha", text: "no-hits", page: 1 }],
      },
    ],
    first: {
      name: "fetch-and-repeat-empty",
      steps: [
        {
          source: "alpha",
          text: "no-hits",
          page: 1,
          answer: { ok: true, results: [] },
        },
        {
          source: "alpha",
          text: "no-hits",
          page: 1,
          answer: { ok: true, results: [{ id: "should-not-fetch" }] },
        },
      ],
    },
    second: {
      name: "single-empty",
      steps: [
        {
          source: "alpha",
          text: "no-hits",
          page: 1,
          answer: { ok: true, results: [] },
        },
      ],
    },
  });

  assert.equal(report.first.counts.fetched, 1);
  assert.equal(report.first.counts.fromCache, 1);
  assert.equal(report.first.counts.emptyOk, 2);
  assert.equal(report.first.counts.skippedForQuota, 0);
  assert.equal(report.first.steps[0].empty, true);
  assert.equal(report.first.steps[1].empty, true);
  assert.deepEqual(report.first.completeQueryIds, ["empty-query"]);
  assert.deepEqual(report.completeInBoth, ["empty-query"]);
});

test("enforces asymmetric daily limits independently across sources", async () => {
  const report = await compareRefreshOrderQuotaCost({
    now: NOW,
    sources: {
      tight: { keepMs: 60_000, dailyLimit: 1 },
      roomy: { keepMs: 60_000, dailyLimit: 3 },
    },
    requiredQueries: [
      {
        id: "tight-pair",
        pages: [
          { source: "tight", text: "audit", page: 1 },
          { source: "tight", text: "audit", page: 2 },
        ],
      },
      {
        id: "roomy-pair",
        pages: [
          { source: "roomy", text: "audit", page: 1 },
          { source: "roomy", text: "audit", page: 2 },
        ],
      },
    ],
    first: {
      name: "interleaved",
      steps: [
        {
          source: "tight",
          text: "audit",
          page: 1,
          answer: { ok: true, results: [{ id: "t1" }] },
        },
        {
          source: "roomy",
          text: "audit",
          page: 1,
          answer: { ok: true, results: [{ id: "r1" }] },
        },
        {
          source: "tight",
          text: "audit",
          page: 2,
          answer: { ok: true, results: [{ id: "t2" }] },
        },
        {
          source: "roomy",
          text: "audit",
          page: 2,
          answer: { ok: true, results: [{ id: "r2" }] },
        },
      ],
    },
    second: {
      name: "roomy-only-first",
      steps: [
        {
          source: "roomy",
          text: "audit",
          page: 1,
          answer: { ok: true, results: [{ id: "r1" }] },
        },
        {
          source: "roomy",
          text: "audit",
          page: 2,
          answer: { ok: true, results: [{ id: "r2" }] },
        },
      ],
    },
  });

  const firstRoomy = report.first.bySource.find((s) => s.source === "roomy");
  const firstTight = report.first.bySource.find((s) => s.source === "tight");
  assert.deepEqual(firstRoomy, {
    source: "roomy",
    dailyLimit: 3,
    keepMs: 60_000,
    requests: 2,
    duplicateRequests: 0,
    fromCache: 0,
    fetched: 2,
    emptyOk: 0,
    skippedForQuota: 0,
    otherFailures: 0,
  });
  assert.deepEqual(firstTight, {
    source: "tight",
    dailyLimit: 1,
    keepMs: 60_000,
    requests: 2,
    duplicateRequests: 0,
    fromCache: 0,
    fetched: 1,
    emptyOk: 0,
    skippedForQuota: 1,
    otherFailures: 0,
  });
  assert.deepEqual(report.first.completeQueryIds, ["roomy-pair"]);
  assert.deepEqual(report.second.completeQueryIds, ["roomy-pair"]);
  assert.deepEqual(report.completeInBoth, ["roomy-pair"]);
  assert.deepEqual(report.incompleteInBoth, ["tight-pair"]);
});

test("re-fetches or skips on repeat after cache expiry without touching starting cache", async () => {
  const startingCache = [
    {
      source: "alpha",
      text: "check",
      page: 1,
      fetchedAt: NOW - 10_000,
      keepMs: 10_000, // already expired at NOW (fetchedAt + keepMs <= NOW)
      results: [{ id: "stale" }],
    },
    {
      source: "alpha",
      text: "check",
      page: 2,
      fetchedAt: NOW - 2_000,
      keepMs: 5_000, // fresh at NOW, expires at NOW + 3_000
      results: [{ id: "warm" }],
    },
  ];

  const report = await compareRefreshOrderQuotaCost({
    now: NOW,
    sources: {
      alpha: { keepMs: 5_000, dailyLimit: 1 },
    },
    startingCache,
    requiredQueries: [
      {
        id: "check",
        pages: [
          { source: "alpha", text: "check", page: 1 },
          { source: "alpha", text: "check", page: 2 },
        ],
      },
    ],
    first: {
      name: "repeat-before-expiry",
      steps: [
        {
          source: "alpha",
          text: "check",
          page: 1,
          at: NOW,
          answer: { ok: true, results: [{ id: "fresh-1" }] },
        },
        {
          source: "alpha",
          text: "check",
          page: 2,
          at: NOW + 2_999,
        },
      ],
    },
    second: {
      name: "repeat-after-expiry",
      steps: [
        {
          source: "alpha",
          text: "check",
          page: 1,
          at: NOW,
          answer: { ok: true, results: [{ id: "fresh-1" }] },
        },
        {
          source: "alpha",
          text: "check",
          page: 2,
          at: NOW + 3_000,
          answer: { ok: true, results: [{ id: "refetch-blocked" }] },
        },
      ],
    },
  });

  // First order: page 1 expired at NOW so it fetches (uses limit 1), page 2 still warm at +2999ms.
  assert.deepEqual(
    report.first.steps.map((s) => s.outcome),
    ["fetched", "from-cache"],
  );
  assert.deepEqual(report.first.completeQueryIds, ["check"]);

  // Second order: page 1 fetches (uses limit 1), page 2 expired at +3000ms so it is skipped for quota.
  assert.deepEqual(
    report.second.steps.map((s) => s.outcome),
    ["fetched", "skipped-for-quota"],
  );
  assert.deepEqual(report.second.completeQueryIds, []);
  assert.deepEqual(report.completeOnlyInFirst, ["check"]);
  assert.deepEqual(report.completeOnlyInSecond, []);
  assert.deepEqual(report.second.queries[0].missingPages, [
    { source: "alpha", text: "check", page: 2 },
  ]);

  // Starting cache fixture array is untouched.
  assert.equal(startingCache[0].results[0].id, "stale");
  assert.equal(startingCache[1].results[0].id, "warm");
});

test("counts non-quota failures as fetched failures and does not mark query complete", async () => {
  const report = await compareRefreshOrderQuotaCost({
    now: NOW,
    sources: {
      alpha: { keepMs: 60_000, dailyLimit: 2 },
    },
    requiredQueries: [
      {
        id: "broken",
        pages: [{ source: "alpha", text: "down", page: 1 }],
      },
    ],
    first: {
      name: "offline-error",
      steps: [
        {
          source: "alpha",
          text: "down",
          page: 1,
          answer: { ok: false, kind: "offline", message: "No network" },
        },
      ],
    },
    second: {
      name: "retry-succeeds",
      steps: [
        {
          source: "alpha",
          text: "down",
          page: 1,
          answer: { ok: false, kind: "offline", message: "No network" },
        },
        {
          source: "alpha",
          text: "down",
          page: 1,
          answer: { ok: true, results: [{ id: "ok" }] },
        },
      ],
    },
  });

  assert.equal(report.first.counts.fetched, 1);
  assert.equal(report.first.counts.otherFailures, 1);
  assert.equal(report.first.counts.skippedForQuota, 0);
  assert.equal(report.first.steps[0].outcome, "failed");
  assert.equal(report.first.steps[0].errorKind, "offline");
  assert.deepEqual(report.first.completeQueryIds, []);

  assert.equal(report.second.counts.fetched, 2);
  assert.equal(report.second.counts.otherFailures, 1);
  assert.deepEqual(report.second.completeQueryIds, ["broken"]);
  assert.deepEqual(report.completeOnlyInSecond, ["broken"]);
});

test("validates inputs strictly and returns frozen snapshots without mutating caller data", async () => {
  await assert.rejects(
    () =>
      compareRefreshOrderQuotaCost({
        now: Number.NaN,
        sources: { alpha: { keepMs: 100 } },
        requiredQueries: [],
        first: { name: "a", steps: [] },
        second: { name: "b", steps: [] },
      }),
    RangeError,
  );

  await assert.rejects(
    () =>
      compareRefreshOrderQuotaCost({
        now: NOW,
        sources: { alpha: { keepMs: 100, dailyLimit: 1 } },
        requiredQueries: [],
        first: {
          name: "unknown-source",
          steps: [{ source: "beta", text: "x" }],
        },
        second: { name: "ok", steps: [] },
      }),
    RangeError,
  );

  await assert.rejects(
    () =>
      compareRefreshOrderQuotaCost({
        now: NOW,
        sources: { alpha: { keepMs: 100 } },
        requiredQueries: [],
        first: {
          name: "backwards-clock",
          steps: [
            { source: "alpha", text: "a", at: NOW + 10 },
            { source: "alpha", text: "a", at: NOW + 5 },
          ],
        },
        second: { name: "ok", steps: [] },
      }),
    RangeError,
  );

  const syntheticAnswer = { ok: true, results: [{ id: "orig" }] };
  const report = await compareRefreshOrderQuotaCost({
    now: NOW,
    sources: { alpha: { keepMs: 100, dailyLimit: 1 } },
    requiredQueries: [
      { id: "q1", pages: [{ source: "alpha", text: "a", page: 1 }] },
    ],
    first: {
      name: "one",
      steps: [{ source: "alpha", text: "a", page: 1, answer: syntheticAnswer }],
    },
    second: {
      name: "two",
      steps: [],
    },
  });

  assert.deepEqual(syntheticAnswer, { ok: true, results: [{ id: "orig" }] });
  assert.equal(Object.isFrozen(report), true);
  assert.equal(Object.isFrozen(report.first), true);
  assert.equal(Object.isFrozen(report.second), true);
  assert.equal(Object.isFrozen(report.delta), true);
});
