import test from "node:test";
import assert from "node:assert/strict";
import { createSearchCache } from "../packages/core/src/search-cache.ts";
import { explainCacheRepeatCostByExpiry } from "../packages/core/src/cache-repeat-cost-by-expiry.ts";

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

test("explains partially warm paged result across a daily reset", async () => {
  // Day 1: 23:50 UTC. Page 1 fetched with keepMs 2h, page 2 fetched with keepMs 15m,
  // page 3 blocked by dailyLimit = 2.
  const day1Start = Date.UTC(2026, 5, 1, 23, 50, 0);
  const day2Start = Date.UTC(2026, 5, 2, 0, 10, 0);
  let now = day1Start;
  const cache = createSearchCache({ file: memoryFile(), now: () => now });
  let callbacks = 0;

  const page1Policy = {
    saveToDisk: false,
    keepMs: 2 * 60 * 60 * 1000,
    dailyLimit: 2,
  };
  const page2Policy = {
    saveToDisk: false,
    keepMs: 15 * 60 * 1000,
    dailyLimit: 2,
  };
  const page3Policy = {
    saveToDisk: false,
    keepMs: 2 * 60 * 60 * 1000,
    dailyLimit: 2,
  };

  const report = await explainCacheRepeatCostByExpiry({
    cache,
    now: () => now,
    setNow: (ms) => {
      now = ms;
    },
    steps: [
      {
        source: "alpha",
        input: { text: "private query text", page: 1 },
        policy: page1Policy,
        at: day1Start,
        ask: async () => {
          callbacks++;
          return { ok: true, results: [{ id: "p1" }] };
        },
      },
      {
        source: "alpha",
        input: { text: "private query text", page: 2 },
        policy: page2Policy,
        at: day1Start,
        ask: async () => {
          callbacks++;
          return { ok: true, results: [{ id: "p2" }] };
        },
      },
      {
        source: "alpha",
        input: { text: "private query text", page: 3 },
        policy: page3Policy,
        at: day1Start,
        ask: async () => {
          callbacks++;
          return { ok: true, results: [{ id: "p3-never" }] };
        },
      },
      // Day 2 repeat after midnight UTC: page 1 still warm, page 2 expired, page 3 still absent.
      {
        source: "alpha",
        input: { text: "private query text", page: 1 },
        policy: page1Policy,
        at: day2Start,
        ask: async () => {
          callbacks++;
          return { ok: true, results: [{ id: "p1-never" }] };
        },
      },
      {
        source: "alpha",
        input: { text: "private query text", page: 2 },
        policy: page2Policy,
        at: day2Start,
        ask: async () => {
          callbacks++;
          return { ok: true, results: [{ id: "p2-refreshed" }] };
        },
      },
      {
        source: "alpha",
        input: { text: "private query text", page: 3 },
        policy: page3Policy,
        at: day2Start,
        ask: async () => {
          callbacks++;
          return { ok: true, results: [{ id: "p3-fetched" }] };
        },
      },
    ],
  });

  assert.equal(callbacks, 4);
  assert.equal(report.steps.length, 6);
  assert.equal(report.allReconciled, true);

  assert.equal(report.steps[0].outcome, "request");
  assert.equal(report.steps[0].requestReason, "absent-page");
  assert.equal(report.steps[1].outcome, "request");
  assert.equal(report.steps[1].requestReason, "absent-page");
  assert.equal(report.steps[2].outcome, "blocked");
  assert.equal(report.steps[2].invoked, false);
  assert.equal(report.steps[2].requestReason, null);
  assert.equal(report.steps[3].outcome, "cache-hit");
  assert.equal(report.steps[3].invoked, false);
  assert.equal(report.steps[4].outcome, "request");
  assert.equal(report.steps[4].requestReason, "expired-copy");
  assert.equal(report.steps[4].limitingPolicy, "same");
  assert.equal(report.steps[5].outcome, "request");
  assert.equal(report.steps[5].requestReason, "absent-page");

  const alpha = report.sources.find((s) => s.source === "alpha");
  assert.ok(alpha);
  assert.deepEqual(alpha, {
    source: "alpha",
    totalSteps: 6,
    askInvocations: 4,
    absentPageRequests: 3,
    expiredCopyRequests: 1,
    otherInvokedRequests: 0,
    expiredByPolicyShortening: 0,
    succeededInvocations: 4,
    failedInvocations: 0,
    cacheHits: 1,
    sharedAnswers: 0,
    blockedAnswers: 1,
    ambiguousOutcomes: 0,
    reconciled: true,
  });

  // Never leak query text or result payloads into the report.
  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes("private query text"), false);
  assert.equal(serialized.includes("p2-refreshed"), false);
});

test("attributes refresh caused by policy shortening between repeats", async () => {
  let now = Date.UTC(2026, 6, 1, 12, 0, 0);
  const cache = createSearchCache({ file: memoryFile(), now: () => now });
  let callbacks = 0;

  const longPolicy = { saveToDisk: false, keepMs: 1000 };
  const shortPolicy = { saveToDisk: false, keepMs: 400 };

  const report = await explainCacheRepeatCostByExpiry({
    cache,
    now: () => now,
    setNow: (ms) => {
      now = ms;
    },
    steps: [
      {
        source: "beta",
        input: { text: "shorten-test", page: 1 },
        policy: longPolicy,
        at: now,
        ask: async () => {
          callbacks++;
          return { ok: true, results: [{ id: "1" }] };
        },
      },
      {
        source: "beta",
        input: { text: "shorten-test", page: 2 },
        policy: longPolicy,
        at: now,
        ask: async () => {
          callbacks++;
          return { ok: true, results: [] };
        },
      },
      // At +500ms, original keepMs (1000) is still valid, but shortened keepMs (400) has expired.
      {
        source: "beta",
        input: { text: "shorten-test", page: 1 },
        policy: shortPolicy,
        at: now + 500,
        ask: async () => {
          callbacks++;
          return { ok: true, results: [{ id: "1-new" }] };
        },
      },
      {
        source: "beta",
        input: { text: "shorten-test", page: 2 },
        policy: shortPolicy,
        at: now + 500,
        ask: async () => {
          callbacks++;
          return { ok: true, results: [] };
        },
      },
    ],
  });

  assert.equal(callbacks, 4);
  assert.equal(report.allReconciled, true);
  assert.equal(report.steps[2].requestReason, "expired-copy");
  assert.equal(report.steps[2].limitingPolicy, "current");
  assert.equal(report.steps[2].wouldReuse, false);
  assert.equal(report.steps[3].requestReason, "expired-copy");
  assert.equal(report.steps[3].limitingPolicy, "current");
  assert.equal(report.steps[3].empty, true);

  const beta = report.sources[0];
  assert.equal(beta.askInvocations, 4);
  assert.equal(beta.absentPageRequests, 2);
  assert.equal(beta.expiredCopyRequests, 2);
  assert.equal(beta.expiredByPolicyShortening, 2);
  assert.equal(beta.reconciled, true);
});

test("tracks failed refresh followed by successful retry on an expired copy", async () => {
  let now = Date.UTC(2026, 7, 1, 10, 0, 0);
  const cache = createSearchCache({ file: memoryFile(), now: () => now });
  const policy = { saveToDisk: false, keepMs: 100 };
  let callbacks = 0;

  const report = await explainCacheRepeatCostByExpiry({
    cache,
    now: () => now,
    setNow: (ms) => {
      now = ms;
    },
    steps: [
      {
        source: "gamma",
        input: { text: "retry-test", page: 1 },
        policy,
        at: now,
        ask: async () => {
          callbacks++;
          return { ok: true, results: [{ v: 1 }] };
        },
      },
      // Expired: refresh fails (no retryAt block so next retry can proceed).
      {
        source: "gamma",
        input: { text: "retry-test", page: 1 },
        policy,
        at: now + 100,
        ask: async () => {
          callbacks++;
          return { ok: false, kind: "offline", message: "network down" };
        },
      },
      // Still expired: retry succeeds.
      {
        source: "gamma",
        input: { text: "retry-test", page: 1 },
        policy,
        at: now + 120,
        ask: async () => {
          callbacks++;
          return { ok: true, results: [{ v: 2 }] };
        },
      },
      // Fresh now: should be a cache hit.
      {
        source: "gamma",
        input: { text: "retry-test", page: 1 },
        policy,
        at: now + 150,
        ask: async () => {
          callbacks++;
          return { ok: true, results: [{ v: 3 }] };
        },
      },
    ],
  });

  assert.equal(callbacks, 3);
  assert.equal(report.allReconciled, true);

  assert.equal(report.steps[0].requestReason, "absent-page");
  assert.equal(report.steps[0].ok, true);
  assert.equal(report.steps[1].requestReason, "expired-copy");
  assert.equal(report.steps[1].ok, false);
  assert.equal(report.steps[1].kind, "offline");
  assert.equal(report.steps[2].requestReason, "expired-copy");
  assert.equal(report.steps[2].ok, true);
  assert.equal(report.steps[3].outcome, "cache-hit");
  assert.equal(report.steps[3].invoked, false);

  const gamma = report.sources[0];
  assert.deepEqual(gamma, {
    source: "gamma",
    totalSteps: 4,
    askInvocations: 3,
    absentPageRequests: 1,
    expiredCopyRequests: 2,
    otherInvokedRequests: 0,
    expiredByPolicyShortening: 0,
    succeededInvocations: 2,
    failedInvocations: 1,
    cacheHits: 1,
    sharedAnswers: 0,
    blockedAnswers: 0,
    ambiguousOutcomes: 0,
    reconciled: true,
  });
});

test("counts shared waiting callers distinctly without double-counting invocations", async () => {
  let now = 5000;
  const cache = createSearchCache({ file: memoryFile(), now: () => now });
  const policy = { saveToDisk: false, keepMs: 1000 };
  let callbacks = 0;

  const report = await explainCacheRepeatCostByExpiry({
    cache,
    now: () => now,
    steps: [
      {
        source: "delta",
        input: { text: "concurrent-page", page: 1 },
        policy,
        batch: "b1",
        ask: async () => {
          callbacks++;
          await new Promise((resolve) => setImmediate(resolve));
          return { ok: true, results: [{ v: "shared" }] };
        },
      },
      {
        source: "delta",
        input: { text: "concurrent-page", page: 1 },
        policy,
        batch: "b1",
        ask: async () => {
          callbacks++;
          return { ok: true, results: [{ v: "should-not-run" }] };
        },
      },
      {
        source: "delta",
        input: { text: "concurrent-page", page: 1 },
        policy,
        batch: "b1",
        ask: async () => {
          callbacks++;
          return { ok: true, results: [{ v: "should-not-run" }] };
        },
      },
    ],
  });

  assert.equal(callbacks, 1);
  assert.equal(report.allReconciled, true);

  assert.equal(report.steps[0].outcome, "request");
  assert.equal(report.steps[0].invoked, true);
  assert.equal(report.steps[0].requestReason, "absent-page");
  assert.equal(report.steps[1].outcome, "shared");
  assert.equal(report.steps[1].invoked, false);
  assert.equal(report.steps[1].requestReason, null);
  assert.equal(report.steps[2].outcome, "shared");
  assert.equal(report.steps[2].invoked, false);
  assert.equal(report.steps[2].requestReason, null);

  const delta = report.sources[0];
  assert.equal(delta.askInvocations, 1);
  assert.equal(delta.absentPageRequests, 1);
  assert.equal(delta.sharedAnswers, 2);
  assert.equal(delta.cacheHits, 0);
  assert.equal(delta.blockedAnswers, 0);
  assert.equal(delta.ambiguousOutcomes, 0);
  assert.equal(delta.reconciled, true);
});

test("keeps unmarked ambiguous outcomes distinct from blocked, shared, and hits", async () => {
  const stubCache = {
    async search() {
      return { ok: false, kind: "offline", message: "unmarked" };
    },
    async clear() {},
  };
  let callbacks = 0;

  const report = await explainCacheRepeatCostByExpiry({
    cache: stubCache,
    now: () => 1000,
    steps: [
      {
        source: "epsilon",
        input: { text: "unmarked-query", page: 1 },
        policy: { saveToDisk: false, keepMs: 100 },
        ask: async () => {
          callbacks++;
          return { ok: true, results: [] };
        },
      },
    ],
  });

  assert.equal(callbacks, 0);
  assert.equal(report.allReconciled, true);
  assert.equal(report.steps[0].outcome, "ambiguous");
  assert.equal(report.steps[0].invoked, false);
  assert.equal(report.steps[0].requestReason, null);
  assert.equal(report.steps[0].kind, "offline");

  const epsilon = report.sources[0];
  assert.equal(epsilon.askInvocations, 0);
  assert.equal(epsilon.ambiguousOutcomes, 1);
  assert.equal(epsilon.blockedAnswers, 0);
  assert.equal(epsilon.sharedAnswers, 0);
  assert.equal(epsilon.cacheHits, 0);
  assert.equal(epsilon.reconciled, true);
});

test("rejects invalid options and step definitions", async () => {
  const cache = createSearchCache({ file: memoryFile(), now: () => 0 });

  await assert.rejects(() => explainCacheRepeatCostByExpiry(null), TypeError);
  await assert.rejects(
    () =>
      explainCacheRepeatCostByExpiry({
        cache,
        now: "bad",
        steps: [],
      }),
    TypeError,
  );
  await assert.rejects(
    () =>
      explainCacheRepeatCostByExpiry({
        cache,
        now: () => 0,
        steps: [
          {
            source: "",
            input: { text: "x" },
            policy: { saveToDisk: false, keepMs: 10 },
            ask: async () => ({ ok: true, results: [] }),
          },
        ],
      }),
    RangeError,
  );
  await assert.rejects(
    () =>
      explainCacheRepeatCostByExpiry({
        cache,
        now: () => 0,
        steps: [
          {
            source: "alpha",
            input: { text: "x", page: 0 },
            policy: { saveToDisk: false, keepMs: 10 },
            ask: async () => ({ ok: true, results: [] }),
          },
        ],
      }),
    RangeError,
  );
  await assert.rejects(
    () =>
      explainCacheRepeatCostByExpiry({
        cache,
        now: () => 0,
        steps: [
          {
            source: "alpha",
            input: { text: "x" },
            policy: { saveToDisk: false, keepMs: -1 },
            ask: async () => ({ ok: true, results: [] }),
          },
        ],
      }),
    RangeError,
  );
});
