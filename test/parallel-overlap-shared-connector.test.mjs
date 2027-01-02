import assert from "node:assert/strict";
import test from "node:test";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(turns = 6) {
  for (let index = 0; index < turns; index += 1) {
    await Promise.resolve();
  }
}

function createManualTimer() {
  const timers = [];
  return {
    timers,
    startTimer(callback, ms) {
      const entry = { callback, ms, fired: 0, cleared: 0 };
      timers.push(entry);
      return () => {
        entry.cleared += 1;
      };
    },
    fire(index) {
      const entry = timers[index];
      assert.ok(entry, `expected timer ${index}`);
      entry.fired += 1;
      entry.callback();
    },
  };
}

function createSharedConnectors() {
  const calls = [];
  const handlers = new Map();
  const names = ["alpha", "beta", "gamma", "delta"];

  const sources = names.map((source) => ({
    source,
    search(input, signal) {
      const key = `${input.query}:${source}`;
      assert.ok(
        signal instanceof AbortSignal,
        `expected AbortSignal for ${key}`,
      );
      const record = {
        key,
        query: input.query,
        page: input.page,
        source,
        signal,
        abortEvents: 0,
        abortReason: undefined,
      };
      signal.addEventListener("abort", () => {
        record.abortEvents += 1;
        record.abortReason = signal.reason;
      });
      calls.push(record);
      const handler = handlers.get(key);
      assert.ok(handler, `unexpected call for ${key}`);
      return handler(input, signal);
    },
  }));

  return {
    names,
    sources,
    calls,
    set(query, source, handler) {
      handlers.set(`${query}:${source}`, handler);
    },
    call(query, source) {
      const match = calls.find(
        (entry) => entry.query === query && entry.source === source,
      );
      assert.ok(match, `expected call for ${query}:${source}`);
      return match;
    },
  };
}

test("first query times out at crossover site while second receives useful page and late cancelled work resolves", async () => {
  const pool = createSharedConnectors();
  const timer = createManualTimer();
  const firstCaller = new AbortController();
  const secondCaller = new AbortController();

  const firstAlpha = deferred();
  const firstBeta = deferred();
  const firstDelta = deferred();
  const secondAlpha = deferred();
  const secondBeta = deferred();
  const secondDelta = deferred();

  pool.set("query-one", "alpha", () => firstAlpha.promise);
  pool.set("query-one", "beta", () => firstBeta.promise);
  pool.set("query-one", "gamma", () =>
    Promise.resolve({
      ok: false,
      kind: "limit-reached",
      message: "raw rate limit detail",
      retryAt: 1700000001000,
    }),
  );
  pool.set("query-one", "delta", () => firstDelta.promise);

  pool.set("query-two", "alpha", () => secondAlpha.promise);
  pool.set("query-two", "beta", () => secondBeta.promise);
  pool.set("query-two", "gamma", () =>
    Promise.resolve({
      ok: true,
      results: ["q2-gamma-p2"],
      more: false,
    }),
  );
  pool.set("query-two", "delta", () => secondDelta.promise);

  const progressOne = [];
  const progressTwo = [];

  const searchOne = searchAllSources(
    pool.sources,
    { query: "query-one", page: 1 },
    {
      timeLimitMs: 120,
      startTimer: timer.startTimer,
      signal: firstCaller.signal,
      onSource(outcome) {
        progressOne.push(outcome);
      },
    },
  );
  const searchTwo = searchAllSources(
    pool.sources,
    { query: "query-two", page: 2 },
    {
      timeLimitMs: 360,
      startTimer: timer.startTimer,
      signal: secondCaller.signal,
      onSource(outcome) {
        progressTwo.push(outcome);
      },
    },
  );

  // Both searches hit the same four connector instances with distinct signals.
  assert.equal(pool.calls.length, 8);
  assert.equal(new Set(pool.calls.map((c) => c.signal)).size, 8);

  // Fast sites settle first with independent pagination and failure state.
  firstBeta.resolve({ ok: true, results: ["q1-beta-p1"], more: true });
  secondBeta.resolve({ ok: true, results: ["q2-beta-p2"], more: false });
  await flushMicrotasks();

  assert.deepEqual(progressOne, [
    {
      status: "skipped",
      source: "gamma",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 1700000001000,
    },
    {
      status: "found",
      source: "beta",
      results: ["q1-beta-p1"],
      more: true,
    },
  ]);
  assert.deepEqual(progressTwo, [
    {
      status: "found",
      source: "gamma",
      results: ["q2-gamma-p2"],
      more: false,
    },
    {
      status: "found",
      source: "beta",
      results: ["q2-beta-p2"],
      more: false,
    },
  ]);

  // First query times out at alpha and delta just as second query returns a useful page at alpha.
  secondAlpha.resolve({ ok: true, results: ["q2-alpha-p2"], more: true });
  timer.fire(0);
  await flushMicrotasks();

  const resultOne = await searchOne;
  assert.deepEqual(resultOne, {
    found: [{ source: "beta", results: ["q1-beta-p1"], more: true }],
    skipped: [
      {
        source: "alpha",
        reason: "timeout",
        message: "Source search timed out.",
      },
      {
        source: "gamma",
        reason: "limit-reached",
        message: "Source rate limit reached.",
        retryAt: 1700000001000,
      },
      {
        source: "delta",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ],
  });
  assert.deepEqual(progressOne, [
    {
      status: "skipped",
      source: "gamma",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 1700000001000,
    },
    {
      status: "found",
      source: "beta",
      results: ["q1-beta-p1"],
      more: true,
    },
    {
      status: "skipped",
      source: "alpha",
      reason: "timeout",
      message: "Source search timed out.",
    },
    {
      status: "skipped",
      source: "delta",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);

  // First query's timeout aborts only its own pending calls, never the second query's.
  assert.equal(pool.call("query-one", "alpha").signal.aborted, true);
  assert.equal(pool.call("query-one", "alpha").abortEvents, 1);
  assert.equal(pool.call("query-one", "delta").signal.aborted, true);
  assert.equal(pool.call("query-one", "delta").abortEvents, 1);
  assert.equal(pool.call("query-one", "beta").signal.aborted, false);
  assert.equal(pool.call("query-one", "gamma").signal.aborted, false);

  assert.equal(pool.call("query-two", "alpha").signal.aborted, false);
  assert.equal(pool.call("query-two", "beta").signal.aborted, false);
  assert.equal(pool.call("query-two", "gamma").signal.aborted, false);
  assert.equal(pool.call("query-two", "delta").signal.aborted, false);

  // Second query's timer is still active while delta is in flight.
  assert.deepEqual(
    timer.timers.map(({ ms, fired, cleared }) => ({ ms, fired, cleared })),
    [
      { ms: 120, fired: 1, cleared: 1 },
      { ms: 360, fired: 0, cleared: 0 },
    ],
  );

  // Second query completes delta with its own pagination state before its deadline.
  secondDelta.resolve({ ok: true, results: ["q2-delta-p2"], more: true });
  const resultTwo = await searchTwo;

  assert.deepEqual(resultTwo, {
    found: [
      { source: "alpha", results: ["q2-alpha-p2"], more: true },
      { source: "beta", results: ["q2-beta-p2"], more: false },
      { source: "gamma", results: ["q2-gamma-p2"], more: false },
      { source: "delta", results: ["q2-delta-p2"], more: true },
    ],
    skipped: [],
  });
  assert.deepEqual(progressTwo, [
    {
      status: "found",
      source: "gamma",
      results: ["q2-gamma-p2"],
      more: false,
    },
    {
      status: "found",
      source: "beta",
      results: ["q2-beta-p2"],
      more: false,
    },
    {
      status: "found",
      source: "alpha",
      results: ["q2-alpha-p2"],
      more: true,
    },
    {
      status: "found",
      source: "delta",
      results: ["q2-delta-p2"],
      more: true,
    },
  ]);

  // Cancelled connectors resolve late despite cancellation; neither result nor callbacks change.
  const snapshotOne = structuredClone(resultOne);
  const snapshotTwo = structuredClone(resultTwo);
  const progressOneCount = progressOne.length;
  const progressTwoCount = progressTwo.length;

  firstAlpha.resolve({ ok: true, results: ["late-q1-alpha"], more: true });
  firstDelta.resolve({ ok: true, results: ["late-q1-delta"], more: false });
  await flushMicrotasks();

  assert.deepEqual(resultOne, snapshotOne);
  assert.deepEqual(resultTwo, snapshotTwo);
  assert.equal(progressOne.length, progressOneCount);
  assert.equal(progressTwo.length, progressTwoCount);
  assert.equal(firstCaller.signal.aborted, false);
  assert.equal(secondCaller.signal.aborted, false);

  assert.deepEqual(
    timer.timers.map(({ ms, fired, cleared }) => ({ ms, fired, cleared })),
    [
      { ms: 120, fired: 1, cleared: 1 },
      { ms: 360, fired: 0, cleared: 1 },
    ],
  );
});

test("reversed order: second query times out at crossover site while first finishes cleanly and late cancelled work rejects", async () => {
  const pool = createSharedConnectors();
  const timer = createManualTimer();

  const firstAlpha = deferred();
  const firstBeta = deferred();
  const firstDelta = deferred();
  const secondAlpha = deferred();
  const secondBeta = deferred();
  const secondDelta = deferred();

  pool.set("query-one", "alpha", () => firstAlpha.promise);
  pool.set("query-one", "beta", () => firstBeta.promise);
  pool.set("query-one", "gamma", () =>
    Promise.resolve({
      ok: true,
      results: ["q1-gamma-p1"],
      more: true,
    }),
  );
  pool.set("query-one", "delta", () => firstDelta.promise);

  pool.set("query-two", "alpha", () => secondAlpha.promise);
  pool.set("query-two", "beta", () => secondBeta.promise);
  pool.set("query-two", "gamma", () =>
    Promise.resolve({
      ok: false,
      kind: "offline",
      message: "raw offline detail",
    }),
  );
  pool.set("query-two", "delta", () => secondDelta.promise);

  const progressOne = [];
  const progressTwo = [];

  const searchOne = searchAllSources(
    pool.sources,
    { query: "query-one", page: 1 },
    {
      timeLimitMs: 410,
      startTimer: timer.startTimer,
      onSource(outcome) {
        progressOne.push(outcome);
      },
    },
  );
  const searchTwo = searchAllSources(
    pool.sources,
    { query: "query-two", page: 3 },
    {
      timeLimitMs: 95,
      startTimer: timer.startTimer,
      onSource(outcome) {
        progressTwo.push(outcome);
      },
    },
  );

  assert.equal(pool.calls.length, 8);
  assert.equal(new Set(pool.calls.map((c) => c.signal)).size, 8);

  secondBeta.resolve({ ok: true, results: ["q2-beta-p3"], more: false });
  firstBeta.resolve({ ok: true, results: ["q1-beta-p1"], more: true });
  await flushMicrotasks();

  // Second query times out at alpha and delta just as first query returns a useful page at alpha.
  firstAlpha.resolve({ ok: true, results: ["q1-alpha-p1"], more: true });
  timer.fire(1);
  await flushMicrotasks();

  const resultTwo = await searchTwo;
  assert.deepEqual(resultTwo, {
    found: [{ source: "beta", results: ["q2-beta-p3"], more: false }],
    skipped: [
      {
        source: "alpha",
        reason: "timeout",
        message: "Source search timed out.",
      },
      {
        source: "gamma",
        reason: "offline",
        message: "Source is offline.",
      },
      {
        source: "delta",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ],
  });
  assert.deepEqual(progressTwo, [
    {
      status: "skipped",
      source: "gamma",
      reason: "offline",
      message: "Source is offline.",
    },
    {
      status: "found",
      source: "beta",
      results: ["q2-beta-p3"],
      more: false,
    },
    {
      status: "skipped",
      source: "alpha",
      reason: "timeout",
      message: "Source search timed out.",
    },
    {
      status: "skipped",
      source: "delta",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);

  assert.equal(pool.call("query-two", "alpha").signal.aborted, true);
  assert.equal(pool.call("query-two", "alpha").abortEvents, 1);
  assert.equal(pool.call("query-two", "delta").signal.aborted, true);
  assert.equal(pool.call("query-two", "delta").abortEvents, 1);
  assert.equal(pool.call("query-two", "beta").signal.aborted, false);
  assert.equal(pool.call("query-two", "gamma").signal.aborted, false);

  assert.equal(pool.call("query-one", "alpha").signal.aborted, false);
  assert.equal(pool.call("query-one", "beta").signal.aborted, false);
  assert.equal(pool.call("query-one", "gamma").signal.aborted, false);
  assert.equal(pool.call("query-one", "delta").signal.aborted, false);

  assert.deepEqual(
    timer.timers.map(({ ms, fired, cleared }) => ({ ms, fired, cleared })),
    [
      { ms: 410, fired: 0, cleared: 0 },
      { ms: 95, fired: 1, cleared: 1 },
    ],
  );

  // First query finishes its remaining delta connector with independent pagination.
  firstDelta.resolve({ ok: true, results: ["q1-delta-p1"], more: false });
  const resultOne = await searchOne;

  assert.deepEqual(resultOne, {
    found: [
      { source: "alpha", results: ["q1-alpha-p1"], more: true },
      { source: "beta", results: ["q1-beta-p1"], more: true },
      { source: "gamma", results: ["q1-gamma-p1"], more: true },
      { source: "delta", results: ["q1-delta-p1"], more: false },
    ],
    skipped: [],
  });
  assert.deepEqual(progressOne, [
    {
      status: "found",
      source: "gamma",
      results: ["q1-gamma-p1"],
      more: true,
    },
    {
      status: "found",
      source: "beta",
      results: ["q1-beta-p1"],
      more: true,
    },
    {
      status: "found",
      source: "alpha",
      results: ["q1-alpha-p1"],
      more: true,
    },
    {
      status: "found",
      source: "delta",
      results: ["q1-delta-p1"],
      more: false,
    },
  ]);

  // Late cancelled connectors settle (one resolves, one rejects) without altering either query.
  const snapshotOne = structuredClone(resultOne);
  const snapshotTwo = structuredClone(resultTwo);
  const progressOneCount = progressOne.length;
  const progressTwoCount = progressTwo.length;

  secondAlpha.resolve({ ok: true, results: ["late-q2-alpha"], more: true });
  secondDelta.reject(new Error("late delta failure after cancel"));
  await flushMicrotasks();

  assert.deepEqual(resultOne, snapshotOne);
  assert.deepEqual(resultTwo, snapshotTwo);
  assert.equal(progressOne.length, progressOneCount);
  assert.equal(progressTwo.length, progressTwoCount);

  assert.deepEqual(
    timer.timers.map(({ ms, fired, cleared }) => ({ ms, fired, cleared })),
    [
      { ms: 410, fired: 0, cleared: 1 },
      { ms: 95, fired: 1, cleared: 1 },
    ],
  );
});

test("caller abort on one overlapping query leaves the other query's signals, timers, callbacks, and pages intact", async () => {
  const pool = createSharedConnectors();
  const timer = createManualTimer();
  const firstCaller = new AbortController();
  const secondCaller = new AbortController();
  const cancelReason = new Error("user cancelled query-one");

  const firstAlpha = deferred();
  const firstDelta = deferred();
  const secondAlpha = deferred();
  const secondDelta = deferred();

  pool.set("query-one", "alpha", () => firstAlpha.promise);
  pool.set("query-one", "beta", () =>
    Promise.resolve({ ok: true, results: ["q1-beta-p1"], more: true }),
  );
  pool.set("query-one", "gamma", () =>
    Promise.resolve({
      ok: false,
      kind: "sign-in-needed",
      message: "raw sign-in detail",
    }),
  );
  pool.set("query-one", "delta", () => firstDelta.promise);

  pool.set("query-two", "alpha", () => secondAlpha.promise);
  pool.set("query-two", "beta", () =>
    Promise.resolve({ ok: true, results: ["q2-beta-p1"], more: false }),
  );
  pool.set("query-two", "gamma", () =>
    Promise.resolve({
      ok: false,
      kind: "not-installed",
      message: "raw missing detail",
    }),
  );
  pool.set("query-two", "delta", () => secondDelta.promise);

  const progressOne = [];
  const progressTwo = [];

  const searchOne = searchAllSources(
    pool.sources,
    { query: "query-one", page: 1 },
    {
      timeLimitMs: 250,
      startTimer: timer.startTimer,
      signal: firstCaller.signal,
      onSource(outcome) {
        progressOne.push(outcome);
      },
    },
  );
  const searchTwo = searchAllSources(
    pool.sources,
    { query: "query-two", page: 1 },
    {
      timeLimitMs: 500,
      startTimer: timer.startTimer,
      signal: secondCaller.signal,
      onSource(outcome) {
        progressTwo.push(outcome);
      },
    },
  );

  await flushMicrotasks();
  assert.equal(progressOne.length, 2);
  assert.equal(progressTwo.length, 2);

  firstCaller.abort(cancelReason);
  await assert.rejects(searchOne, (error) => error === cancelReason);

  assert.equal(pool.call("query-one", "alpha").signal.aborted, true);
  assert.equal(pool.call("query-one", "alpha").abortReason, cancelReason);
  assert.equal(pool.call("query-one", "delta").signal.aborted, true);
  assert.equal(pool.call("query-one", "delta").abortReason, cancelReason);
  assert.equal(pool.call("query-two", "alpha").signal.aborted, false);
  assert.equal(pool.call("query-two", "delta").signal.aborted, false);

  secondAlpha.resolve({ ok: true, results: ["q2-alpha-p1"], more: true });
  secondDelta.resolve({ ok: true, results: ["q2-delta-p1"], more: false });
  const resultTwo = await searchTwo;

  assert.deepEqual(resultTwo, {
    found: [
      { source: "alpha", results: ["q2-alpha-p1"], more: true },
      { source: "beta", results: ["q2-beta-p1"], more: false },
      { source: "delta", results: ["q2-delta-p1"], more: false },
    ],
    skipped: [
      {
        source: "gamma",
        reason: "not-installed",
        message: "Source is not installed.",
      },
    ],
  });

  // Resolve deferred cancelled work to leave nothing pending.
  firstAlpha.resolve({ ok: true, results: ["late-q1-alpha"], more: false });
  firstDelta.reject(new Error("late cancelled delta rejection"));
  await flushMicrotasks();

  assert.equal(progressOne.length, 2);
  assert.equal(progressTwo.length, 4);
  assert.deepEqual(
    timer.timers.map(({ ms, fired, cleared }) => ({ ms, fired, cleared })),
    [
      { ms: 250, fired: 0, cleared: 1 },
      { ms: 500, fired: 0, cleared: 1 },
    ],
  );
  assert.equal(secondCaller.signal.aborted, false);
});
