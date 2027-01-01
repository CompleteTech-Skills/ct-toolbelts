import test from "node:test";
import assert from "node:assert/strict";
import { startSearchPageLifecycle } from "../packages/core/src/search-page-lifecycle.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createClock() {
  const timers = [];
  return {
    timers,
    startTimer(callback, ms) {
      const entry = {
        callback,
        ms,
        cleared: false,
        fired: false,
        fire() {
          if (this.cleared || this.fired) return;
          this.fired = true;
          this.callback();
        },
      };
      timers.push(entry);
      return () => {
        entry.cleared = true;
      };
    },
  };
}

test("holds original source names, bound methods, and default timers across mutations while page 1 is pending and before page 3", async () => {
  const originalClock = createClock();
  const mutatedClock = createClock();
  const newRosterClock = createClock();

  const originalCalls = [];
  const replacementCalls = [];
  const page1 = {
    alpha: deferred(),
    beta: deferred(),
    gamma: deferred(),
    delta: deferred(),
  };
  const page2 = {
    alpha: deferred(),
    beta: deferred(),
  };
  const page3 = {
    alpha: deferred(),
  };

  function makeOriginalSearch(key, byPage) {
    return function originalSearch(input, signal) {
      originalCalls.push({
        key,
        receiver: this,
        text: input.text,
        page: input.page,
        signal,
      });
      const pending = byPage[input.page];
      assert.ok(pending, `unexpected call to ${key} page ${input.page}`);
      return pending.promise;
    };
  }

  const alpha = {
    source: "alpha",
    search: makeOriginalSearch("alpha", {
      1: page1.alpha,
      2: page2.alpha,
      3: page3.alpha,
    }),
  };
  const beta = {
    source: "beta",
    search: makeOriginalSearch("beta", { 1: page1.beta, 2: page2.beta }),
  };
  const gamma = {
    source: "gamma",
    search: makeOriginalSearch("gamma", { 1: page1.gamma }),
  };
  const delta = {
    source: "delta",
    search: makeOriginalSearch("delta", { 1: page1.delta }),
  };

  const sources = [alpha, beta, gamma, delta];
  const input = { text: "original-query", page: 99 };
  const options = {
    timeLimitMs: 50,
    startTimer: originalClock.startTimer,
  };

  const lifecyclePromise = startSearchPageLifecycle(sources, input, options);

  assert.equal(originalCalls.length, 4);
  assert.deepEqual(
    originalCalls.map(({ key, page }) => [key, page]),
    [
      ["alpha", 1],
      ["beta", 1],
      ["gamma", 1],
      ["delta", 1],
    ],
  );
  assert.equal(originalClock.timers.length, 1);
  assert.equal(originalClock.timers[0].ms, 50);

  // Mutate input, options, source names, methods, and array order while page 1 is pending.
  input.text = "mutated-query";
  options.timeLimitMs = 999;
  options.startTimer = mutatedClock.startTimer;

  alpha.source = "alpha-v2";
  beta.source = "beta-v2";
  gamma.source = "gamma-v2";
  delta.source = "delta-v2";

  for (const [label, obj] of [
    ["alpha-v2", alpha],
    ["beta-v2", beta],
    ["gamma-v2", gamma],
    ["delta-v2", delta],
  ]) {
    obj.search = async function replacedV2(req) {
      replacementCalls.push({ label, page: req.page, text: req.text });
      return { ok: true, results: [`${label}-p${req.page}`], more: false };
    };
  }
  sources.reverse();

  page1.alpha.resolve({ ok: true, results: ["a1"], more: true });
  page1.beta.resolve({ ok: true, results: ["b1"], more: true });
  page1.gamma.resolve({ ok: true, results: ["g1"], more: false });
  page1.delta.resolve({ ok: false, kind: "offline", message: "down" });

  const lifecycle = await lifecyclePromise;
  const snap1 = lifecycle.snapshot();
  assert.equal(snap1.round, 1);
  assert.equal(snap1.hasMore, true);
  assert.deepEqual(snap1.found, [
    { source: "alpha", results: ["a1"], more: true },
    { source: "beta", results: ["b1"], more: true },
    { source: "gamma", results: ["g1"], more: false },
  ]);
  assert.deepEqual(snap1.skipped, [
    { source: "delta", reason: "offline", message: "Source is offline." },
  ]);

  // Page 2: only eligible original methods (alpha, beta) should be called with original names and timer defaults.
  const round2Promise = lifecycle.next();
  assert.equal(replacementCalls.length, 0);
  assert.equal(mutatedClock.timers.length, 0);
  assert.equal(originalClock.timers.length, 2);
  assert.equal(originalClock.timers[1].ms, 50);

  const page2Calls = originalCalls.slice(4);
  assert.deepEqual(
    page2Calls.map(({ key, page, text }) => [key, page, text]),
    [
      ["alpha", 2, "original-query"],
      ["beta", 2, "original-query"],
    ],
  );
  assert.equal(page2Calls[0].receiver, alpha);
  assert.equal(page2Calls[1].receiver, beta);

  page2.alpha.resolve({ ok: true, results: ["a2"], more: true });
  await new Promise((resolve) => setImmediate(resolve));
  originalClock.timers[1].fire();

  // Late result for beta must not replace the timeout.
  page2.beta.resolve({ ok: true, results: ["b2-late"], more: true });
  assert.equal(page2Calls[1].signal.aborted, true);

  const snap2 = await round2Promise;
  assert.equal(snap2.round, 2);
  assert.equal(snap2.hasMore, true);
  assert.deepEqual(snap2.found, [
    { source: "alpha", results: ["a1", "a2"], more: true },
    { source: "beta", results: ["b1"], more: false },
    { source: "gamma", results: ["g1"], more: false },
  ]);
  assert.deepEqual(snap2.skipped, [
    { source: "delta", reason: "offline", message: "Source is offline." },
    { source: "beta", reason: "timeout", message: "Source search timed out." },
  ]);
  assert.deepEqual(lifecycle.lastSuccessfulMoreBySource(), { beta: true });

  // Mutate names, methods, array order, and options again before page 3.
  options.timeLimitMs = 1234;
  options.startTimer = newRosterClock.startTimer;
  alpha.source = "alpha-v3";
  beta.source = "beta-v3";
  gamma.source = "gamma-v3";
  delta.source = "delta-v3";
  for (const [label, obj] of [
    ["alpha-v3", alpha],
    ["beta-v3", beta],
    ["gamma-v3", gamma],
    ["delta-v3", delta],
  ]) {
    obj.search = async function replacedV3(req) {
      replacementCalls.push({ label, page: req.page, text: req.text });
      return { ok: true, results: [`${label}-p${req.page}`], more: false };
    };
  }
  sources.splice(0, sources.length, gamma, alpha, delta, beta);

  const round3Promise = lifecycle.next();
  assert.equal(replacementCalls.length, 0);
  assert.equal(newRosterClock.timers.length, 0);
  assert.equal(originalClock.timers.length, 3);
  assert.equal(originalClock.timers[2].ms, 50);

  const page3Calls = originalCalls.slice(6);
  assert.deepEqual(
    page3Calls.map(({ key, page, text }) => [key, page, text]),
    [["alpha", 3, "original-query"]],
  );
  assert.equal(page3Calls[0].receiver, alpha);

  page3.alpha.resolve({ ok: true, results: ["a3"], more: false });
  const snap3 = await round3Promise;
  assert.equal(snap3.round, 3);
  assert.equal(snap3.hasMore, false);
  assert.deepEqual(snap3.found, [
    { source: "alpha", results: ["a1", "a2", "a3"], more: false },
    { source: "beta", results: ["b1"], more: false },
    { source: "gamma", results: ["g1"], more: false },
  ]);
  assert.deepEqual(snap3.skipped, [
    { source: "delta", reason: "offline", message: "Source is offline." },
    { source: "beta", reason: "timeout", message: "Source search timed out." },
  ]);

  // A new lifecycle started with the refreshed array uses the new roster and new options.
  const freshLifecycle = await startSearchPageLifecycle(
    sources,
    { text: "fresh-query" },
    options,
  );
  assert.equal(newRosterClock.timers.length, 1);
  assert.equal(newRosterClock.timers[0].ms, 1234);
  assert.deepEqual(
    replacementCalls.map(({ label, page, text }) => [label, page, text]),
    [
      ["gamma-v3", 1, "fresh-query"],
      ["alpha-v3", 1, "fresh-query"],
      ["delta-v3", 1, "fresh-query"],
      ["beta-v3", 1, "fresh-query"],
    ],
  );
  assert.deepEqual(
    freshLifecycle
      .snapshot()
      .found.map(({ source, results }) => [source, results]),
    [
      ["gamma-v3", ["gamma-v3-p1"]],
      ["alpha-v3", ["alpha-v3-p1"]],
      ["delta-v3", ["delta-v3-p1"]],
      ["beta-v3", ["beta-v3-p1"]],
    ],
  );
});

test("retains unreadable method handling and duplicate name checks at start", async () => {
  const clock = createClock();
  const broken = {
    source: "unreadable",
    get search() {
      throw new Error("cannot read method");
    },
  };
  const calls = [];
  const healthy = {
    source: "healthy",
    async search(input) {
      calls.push([this, input.page]);
      return input.page === 1
        ? { ok: true, results: ["h1"], more: true }
        : { ok: true, results: ["h2"], more: false };
    },
  };

  const lifecycle = await startSearchPageLifecycle(
    [broken, healthy],
    { text: "q" },
    { timeLimitMs: 100, startTimer: clock.startTimer },
  );

  // Replacing the broken source afterwards does not revive it in the existing lifecycle.
  Object.defineProperty(broken, "search", {
    configurable: true,
    value: async () => ({ ok: true, results: ["revived"], more: false }),
  });
  broken.source = "renamed";

  const snap1 = lifecycle.snapshot();
  assert.deepEqual(snap1.found, [
    { source: "healthy", results: ["h1"], more: true },
  ]);
  assert.deepEqual(snap1.skipped, [
    { source: "unreadable", reason: "error", message: "Source search failed." },
  ]);

  const snap2 = await lifecycle.next();
  assert.deepEqual(snap2.found, [
    { source: "healthy", results: ["h1", "h2"], more: false },
  ]);
  assert.deepEqual(snap2.skipped, [
    { source: "unreadable", reason: "error", message: "Source search failed." },
  ]);
  assert.deepEqual(calls, [
    [healthy, 1],
    [healthy, 2],
  ]);

  await assert.rejects(
    () =>
      startSearchPageLifecycle(
        [
          {
            source: "dup",
            async search() {
              return { ok: true, results: [], more: false };
            },
          },
          {
            source: "dup",
            async search() {
              return { ok: true, results: [], more: false };
            },
          },
        ],
        { text: "q" },
        { timeLimitMs: 100, startTimer: clock.startTimer },
      ),
    { name: "RangeError", message: "source names must be unique" },
  );
});

test("retains per-call timing overrides and cancellation after default options mutate", async () => {
  const defaultClock = createClock();
  const mutatedClock = createClock();
  const overrideClock = createClock();

  const page2Override = deferred();
  const page2Retry = deferred();
  let callCount = 0;

  const source = {
    source: "alpha",
    search(input, signal) {
      callCount += 1;
      if (input.page === 1) {
        return Promise.resolve({ ok: true, results: ["a1"], more: true });
      }
      if (callCount === 2) {
        signal.addEventListener(
          "abort",
          () => page2Override.reject(signal.reason),
          {
            once: true,
          },
        );
        return page2Override.promise;
      }
      return page2Retry.promise;
    },
  };

  const options = { timeLimitMs: 40, startTimer: defaultClock.startTimer };
  const lifecycle = await startSearchPageLifecycle(
    [source],
    { text: "q" },
    options,
  );

  // Mutate original options after start.
  options.timeLimitMs = 500;
  options.startTimer = mutatedClock.startTimer;

  // Pre-aborted per-call signal rejects without calling source or starting any timer.
  const preAborted = new AbortController();
  const preReason = new Error("stop before start");
  preAborted.abort(preReason);
  await assert.rejects(
    () => lifecycle.next({ signal: preAborted.signal }),
    (err) => err === preReason,
  );
  assert.equal(callCount, 1);
  assert.equal(defaultClock.timers.length, 1);
  assert.equal(mutatedClock.timers.length, 0);

  // Per-call timing overrides take precedence and cancellation leaves snapshot at round 1.
  const liveAbort = new AbortController();
  const cancelReason = new Error("caller cancelled");
  const abortedNext = lifecycle.next({
    timeLimitMs: 75,
    startTimer: overrideClock.startTimer,
    signal: liveAbort.signal,
  });
  assert.equal(overrideClock.timers.length, 1);
  assert.equal(overrideClock.timers[0].ms, 75);
  assert.equal(defaultClock.timers.length, 1);
  assert.equal(mutatedClock.timers.length, 0);

  liveAbort.abort(cancelReason);
  await assert.rejects(
    () => abortedNext,
    (err) => err === cancelReason,
  );
  assert.equal(lifecycle.snapshot().round, 1);

  // Subsequent next() without overrides uses captured defaults, not mutated options.
  const retryNext = lifecycle.next();
  assert.equal(mutatedClock.timers.length, 0);
  assert.equal(defaultClock.timers.length, 2);
  assert.equal(defaultClock.timers[1].ms, 40);

  page2Retry.resolve({ ok: true, results: ["a2"], more: false });
  const snap2 = await retryNext;
  assert.equal(snap2.round, 2);
  assert.deepEqual(snap2.found, [
    { source: "alpha", results: ["a1", "a2"], more: false },
  ]);
});
