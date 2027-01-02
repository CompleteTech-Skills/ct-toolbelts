import test from "node:test";
import assert from "node:assert/strict";
import { createSearchCache } from "../packages/core/src/search-cache.ts";
import { startSearchPageLifecycle } from "../packages/core/src/search-page-lifecycle.ts";

const QUERY_TEXT = "toolbelt-page-deadline-cache";
const POLICY = { saveToDisk: true, keepMs: 60_000 };
const TIME_LIMIT_MS = 100;

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function flushMicrotasks(turns = 6) {
  let chain = Promise.resolve();
  for (let i = 0; i < turns; i += 1) {
    chain = chain.then(() => undefined);
  }
  return chain;
}

function createClock(startMs = Date.UTC(2027, 0, 1, 10, 0, 0)) {
  let current = startMs;
  return {
    now: () => current,
    advanceBy(ms) {
      assert.ok(ms >= 0, "clock must move forward");
      current += ms;
      return current;
    },
  };
}

function createControlledTimer() {
  let now = 0;
  let nextId = 1;
  const entries = [];

  function startTimer(callback, ms) {
    const entry = {
      id: nextId++,
      deadline: now + ms,
      ms,
      callback,
      cancelled: false,
      fired: false,
    };
    entries.push(entry);
    return () => {
      entry.cancelled = true;
    };
  }

  return {
    startTimer,
    now: () => now,
    activeCount: () =>
      entries.filter((entry) => !entry.cancelled && !entry.fired).length,
    disposedCount: () => entries.filter((entry) => entry.cancelled).length,
    advanceTo(targetMs) {
      assert.ok(targetMs >= now, "timer must not move backward");
      now = targetMs;
      let fired = 0;
      for (const entry of entries) {
        if (!entry.cancelled && !entry.fired && entry.deadline <= now) {
          entry.fired = true;
          fired += 1;
          entry.callback();
        }
      }
      return fired;
    },
  };
}

function createMemoryCacheFile() {
  let contents;
  let queue = Promise.resolve();
  return {
    withLock(operation) {
      const run = queue.then(operation);
      queue = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
    async read() {
      return contents;
    },
    async replace(text) {
      contents = text;
    },
  };
}

function createCachedSource({ source, cache, ledger, ask }) {
  return {
    source,
    async search(input, signal) {
      ledger.lookups.push({ source, page: input.page });
      const answer = await cache.search(source, input, POLICY, async () => {
        ledger.connectorCalls.push({ source, page: input.page });
        return ask(input, signal);
      });
      if (answer.fromCache) {
        ledger.cacheHits.push({ source, page: input.page });
      }
      return answer;
    },
  };
}

function summarizeLedger(ledger) {
  const countBySource = (entries) => {
    const counts = {};
    for (const entry of entries) {
      counts[entry.source] = (counts[entry.source] ?? 0) + 1;
    }
    return counts;
  };
  return {
    lookups: ledger.lookups,
    connectorCalls: ledger.connectorCalls,
    cacheHits: ledger.cacheHits,
    lookupCounts: countBySource(ledger.lookups),
    connectorCallCounts: countBySource(ledger.connectorCalls),
    cacheHitCounts: countBySource(ledger.cacheHits),
  };
}

test("combines lifecycle deadlines with primed cross-source cache hits and verifies late stall isolation against fixture ledger", async () => {
  const clock = createClock();
  const timer = createControlledTimer();
  const cache = createSearchCache({
    file: createMemoryCacheFile(),
    now: clock.now,
  });

  // Prime different pages for two sources before starting the lifecycle:
  // - alpha has page 1 and page 2 primed
  // - beta has page 3 primed (so page 2 misses and resolves just before timeout)
  const primeAnswers = [
    ["alpha", 1, { ok: true, results: ["alpha-p1-cached"], more: true }],
    ["alpha", 2, { ok: true, results: ["alpha-p2-cached"], more: true }],
    ["beta", 3, { ok: true, results: ["beta-p3-cached"], more: false }],
  ];
  for (const [source, page, answer] of primeAnswers) {
    const primed = await cache.search(
      source,
      { text: QUERY_TEXT, page },
      POLICY,
      async () => answer,
    );
    assert.equal(primed.ok, true);
    assert.equal(primed.fromCache, undefined);
  }

  const ledger = {
    lookups: [],
    connectorCalls: [],
    cacheHits: [],
  };

  const betaPage2 = deferred();
  const betaPage2Returned = deferred();
  const gammaPage2 = deferred();
  const gammaPage2Started = deferred();
  const abortedSignals = [];

  const sources = [
    createCachedSource({
      source: "alpha",
      cache,
      ledger,
      async ask(input) {
        if (input.page === 3) {
          return { ok: true, results: ["alpha-p3-live"], more: false };
        }
        throw new Error(`unexpected alpha page ${input.page}`);
      },
    }),
    createCachedSource({
      source: "beta",
      cache,
      ledger,
      async ask(input) {
        if (input.page === 1) {
          return { ok: true, results: ["beta-p1-live"], more: true };
        }
        if (input.page === 2) {
          const answer = await betaPage2.promise;
          queueMicrotask(() => betaPage2Returned.resolve());
          return answer;
        }
        throw new Error(`unexpected beta page ${input.page}`);
      },
    }),
    createCachedSource({
      source: "gamma",
      cache,
      ledger,
      async ask(input, signal) {
        if (input.page === 1) {
          return { ok: true, results: ["gamma-p1-live"], more: true };
        }
        if (input.page === 2) {
          signal?.addEventListener(
            "abort",
            () => abortedSignals.push(["gamma", input.page]),
            { once: true },
          );
          gammaPage2Started.resolve();
          return gammaPage2.promise;
        }
        throw new Error(`unexpected gamma page ${input.page}`);
      },
    }),
    createCachedSource({
      source: "delta",
      cache,
      ledger,
      async ask(input) {
        if (input.page === 1) {
          return { ok: true, results: ["delta-p1-only"], more: false };
        }
        throw new Error(`unexpected delta page ${input.page}`);
      },
    }),
  ];

  // Round 1: alpha hits cache, beta/gamma/delta fetch live; delta is exhausted.
  const lifecycle = await startSearchPageLifecycle(
    sources,
    { text: QUERY_TEXT },
    { timeLimitMs: TIME_LIMIT_MS, startTimer: timer.startTimer },
  );

  assert.equal(timer.activeCount(), 0);
  const round1 = lifecycle.snapshot();
  assert.equal(round1.round, 1);
  assert.equal(round1.hasMore, true);
  assert.deepEqual(round1.skipped, []);
  assert.deepEqual(round1.found, [
    { source: "alpha", results: ["alpha-p1-cached"], more: true },
    { source: "beta", results: ["beta-p1-live"], more: true },
    { source: "gamma", results: ["gamma-p1-live"], more: true },
    { source: "delta", results: ["delta-p1-only"], more: false },
  ]);
  assert.deepEqual(
    round1.progress.map(({ source, page, more }) => [source, page, more]),
    [
      ["alpha", 1, true],
      ["beta", 1, true],
      ["gamma", 1, true],
      ["delta", 1, false],
    ],
  );

  // Round 2: alpha page 2 is cached, beta page 2 resolves just before timeout,
  // gamma page 2 stalls until deadline, and exhausted delta is not called.
  clock.advanceBy(1_000);
  const round2Promise = lifecycle.next({
    timeLimitMs: TIME_LIMIT_MS,
    startTimer: timer.startTimer,
  });

  await gammaPage2Started.promise;
  assert.equal(timer.activeCount(), 1);

  // Advance to 1ms before deadline: timer must not fire yet.
  assert.equal(timer.advanceTo(TIME_LIMIT_MS - 1), 0);
  betaPage2.resolve({
    ok: true,
    results: ["beta-p2-just-in-time"],
    more: true,
  });
  await betaPage2Returned.promise;
  await flushMicrotasks(20);
  assert.equal(timer.activeCount(), 1);

  // Advance to deadline: gamma times out and is aborted.
  assert.equal(timer.advanceTo(TIME_LIMIT_MS), 1);
  const round2 = await round2Promise;
  const round2Copy = structuredClone(round2);

  assert.deepEqual(abortedSignals, [["gamma", 2]]);
  assert.equal(round2.round, 2);
  assert.equal(round2.hasMore, true);
  assert.deepEqual(round2.skipped, [
    {
      source: "gamma",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assert.deepEqual(round2.found, [
    {
      source: "alpha",
      results: ["alpha-p1-cached", "alpha-p2-cached"],
      more: true,
    },
    {
      source: "beta",
      results: ["beta-p1-live", "beta-p2-just-in-time"],
      more: true,
    },
    { source: "gamma", results: ["gamma-p1-live"], more: false },
    { source: "delta", results: ["delta-p1-only"], more: false },
  ]);
  assert.deepEqual(
    round2.progress.map(({ source, page, more }) => [source, page, more]),
    [
      ["alpha", 2, true],
      ["beta", 2, true],
      ["gamma", 1, false],
      ["delta", 1, false],
    ],
  );
  assert.deepEqual(lifecycle.lastSuccessfulMoreBySource(), { gamma: true });

  // Resolve stalled gamma page 2 after the deadline.
  clock.advanceBy(500);
  gammaPage2.resolve({ ok: true, results: ["gamma-p2-late"], more: true });
  await flushMicrotasks(12);

  // Previously returned snapshot and current lifecycle snapshot must stay unchanged.
  assert.deepEqual(round2, round2Copy);
  assert.deepEqual(lifecycle.snapshot(), round2Copy);

  // Round 3: alpha page 3 is live, beta page 3 hits the primed cache,
  // skipped gamma and exhausted delta are not queried again.
  clock.advanceBy(1_000);
  const round3 = await lifecycle.next({
    timeLimitMs: TIME_LIMIT_MS,
    startTimer: timer.startTimer,
  });

  assert.equal(round3.round, 3);
  assert.equal(round3.hasMore, false);
  assert.equal(lifecycle.hasMore, false);
  assert.deepEqual(round3.skipped, [
    {
      source: "gamma",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assert.deepEqual(round3.found, [
    {
      source: "alpha",
      results: ["alpha-p1-cached", "alpha-p2-cached", "alpha-p3-live"],
      more: false,
    },
    {
      source: "beta",
      results: ["beta-p1-live", "beta-p2-just-in-time", "beta-p3-cached"],
      more: false,
    },
    { source: "gamma", results: ["gamma-p1-live"], more: false },
    { source: "delta", results: ["delta-p1-only"], more: false },
  ]);
  assert.deepEqual(
    round3.progress.map(({ source, page, more }) => [source, page, more]),
    [
      ["alpha", 3, false],
      ["beta", 3, false],
      ["gamma", 1, false],
      ["delta", 1, false],
    ],
  );
  assert.deepEqual(round2, round2Copy);

  // Advancing once exhausted performs no additional lookups or connector calls.
  const round3Again = await lifecycle.next({
    timeLimitMs: TIME_LIMIT_MS,
    startTimer: timer.startTimer,
  });
  assert.equal(round3Again.round, 3);
  assert.equal(round3Again.hasMore, false);
  assert.deepEqual(round3Again.found, round3.found);
  assert.deepEqual(round3Again.skipped, round3.skipped);

  const fixtureLedger = {
    lookups: [
      { source: "alpha", page: 1 },
      { source: "beta", page: 1 },
      { source: "gamma", page: 1 },
      { source: "delta", page: 1 },
      { source: "alpha", page: 2 },
      { source: "beta", page: 2 },
      { source: "gamma", page: 2 },
      { source: "alpha", page: 3 },
      { source: "beta", page: 3 },
    ],
    connectorCalls: [
      { source: "beta", page: 1 },
      { source: "gamma", page: 1 },
      { source: "delta", page: 1 },
      { source: "beta", page: 2 },
      { source: "gamma", page: 2 },
      { source: "alpha", page: 3 },
    ],
    cacheHits: [
      { source: "alpha", page: 1 },
      { source: "alpha", page: 2 },
      { source: "beta", page: 3 },
    ],
    lookupCounts: {
      alpha: 3,
      beta: 3,
      gamma: 2,
      delta: 1,
    },
    connectorCallCounts: {
      alpha: 1,
      beta: 2,
      gamma: 2,
      delta: 1,
    },
    cacheHitCounts: {
      alpha: 2,
      beta: 1,
    },
  };

  assert.deepEqual(summarizeLedger(ledger), fixtureLedger);
  assert.equal(timer.activeCount(), 0);
  // Every round disposes its timer once settled (including after timeout fires).
  assert.equal(timer.disposedCount(), 3);
});

test("skips a stalled source on page 1 while keeping a cached hit and a pre-deadline response", async () => {
  const clock = createClock();
  const timer = createControlledTimer();
  const cache = createSearchCache({
    file: createMemoryCacheFile(),
    now: clock.now,
  });

  await cache.search(
    "cached",
    { text: QUERY_TEXT, page: 1 },
    POLICY,
    async () => ({ ok: true, results: ["c1-cached"], more: true }),
  );

  const ledger = {
    lookups: [],
    connectorCalls: [],
    cacheHits: [],
  };
  const nearDeadline = deferred();
  const nearDeadlineReturned = deferred();
  const stalled = deferred();
  const stalledStarted = deferred();

  const sources = [
    createCachedSource({
      source: "cached",
      cache,
      ledger,
      async ask(input) {
        if (input.page === 2) {
          return { ok: true, results: ["c2-live"], more: false };
        }
        throw new Error(`unexpected cached page ${input.page}`);
      },
    }),
    createCachedSource({
      source: "prompt",
      cache,
      ledger,
      async ask(input) {
        if (input.page === 1) {
          const answer = await nearDeadline.promise;
          queueMicrotask(() => nearDeadlineReturned.resolve());
          return answer;
        }
        return { ok: true, results: ["p2-live"], more: false };
      },
    }),
    createCachedSource({
      source: "stalled",
      cache,
      ledger,
      async ask() {
        stalledStarted.resolve();
        return stalled.promise;
      },
    }),
  ];

  const lifecyclePromise = startSearchPageLifecycle(
    sources,
    { text: QUERY_TEXT },
    { timeLimitMs: TIME_LIMIT_MS, startTimer: timer.startTimer },
  );

  await stalledStarted.promise;
  assert.equal(timer.advanceTo(TIME_LIMIT_MS - 1), 0);
  nearDeadline.resolve({ ok: true, results: ["p1-just-in-time"], more: true });
  await nearDeadlineReturned.promise;
  await flushMicrotasks(20);
  assert.equal(timer.advanceTo(TIME_LIMIT_MS), 1);

  const lifecycle = await lifecyclePromise;
  const round1 = lifecycle.snapshot();
  const round1Copy = structuredClone(round1);

  assert.deepEqual(round1.skipped, [
    {
      source: "stalled",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assert.deepEqual(round1.found, [
    { source: "cached", results: ["c1-cached"], more: true },
    { source: "prompt", results: ["p1-just-in-time"], more: true },
  ]);

  stalled.resolve({ ok: true, results: ["s1-late"], more: true });
  await flushMicrotasks(12);
  assert.deepEqual(lifecycle.snapshot(), round1Copy);

  const round2 = await lifecycle.next({
    timeLimitMs: TIME_LIMIT_MS,
    startTimer: timer.startTimer,
  });
  assert.equal(round2.round, 2);
  assert.equal(round2.hasMore, false);
  assert.deepEqual(round2.found, [
    { source: "cached", results: ["c1-cached", "c2-live"], more: false },
    { source: "prompt", results: ["p1-just-in-time", "p2-live"], more: false },
  ]);
  assert.deepEqual(round2.skipped, round1Copy.skipped);
  assert.deepEqual(summarizeLedger(ledger), {
    lookups: [
      { source: "cached", page: 1 },
      { source: "prompt", page: 1 },
      { source: "stalled", page: 1 },
      { source: "cached", page: 2 },
      { source: "prompt", page: 2 },
    ],
    connectorCalls: [
      { source: "prompt", page: 1 },
      { source: "stalled", page: 1 },
      { source: "cached", page: 2 },
      { source: "prompt", page: 2 },
    ],
    cacheHits: [{ source: "cached", page: 1 }],
    lookupCounts: { cached: 2, prompt: 2, stalled: 1 },
    connectorCallCounts: { cached: 1, prompt: 2, stalled: 1 },
    cacheHitCounts: { cached: 1 },
  });
  assert.equal(timer.activeCount(), 0);
  assert.equal(timer.disposedCount(), 2);
});
