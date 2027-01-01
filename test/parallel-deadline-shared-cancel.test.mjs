import assert from "node:assert/strict";
import test from "node:test";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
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

async function flushMicrotasks(turns = 4) {
  for (let index = 0; index < turns; index += 1) {
    await Promise.resolve();
  }
}

function createControlledTimer() {
  const timers = [];
  return {
    timers,
    startTimer(callback, ms) {
      const entry = {
        ms,
        callback,
        cleared: 0,
        fired: 0,
      };
      timers.push(entry);
      return () => {
        entry.cleared += 1;
      };
    },
    fire(index = timers.length - 1) {
      const entry = timers[index];
      assert.ok(entry, `expected timer at index ${index}`);
      entry.fired += 1;
      entry.callback();
    },
    totalCleared() {
      return timers.reduce((sum, entry) => sum + entry.cleared, 0);
    },
  };
}

function trackAbortController() {
  const controller = new AbortController();
  let added = 0;
  let removed = 0;
  const add = controller.signal.addEventListener.bind(controller.signal);
  const remove = controller.signal.removeEventListener.bind(controller.signal);
  controller.signal.addEventListener = (...args) => {
    if (args[0] === "abort") added += 1;
    return add(...args);
  };
  controller.signal.removeEventListener = (...args) => {
    if (args[0] === "abort") removed += 1;
    return remove(...args);
  };
  return {
    controller,
    get added() {
      return added;
    },
    get removed() {
      return removed;
    },
  };
}

function createQueuedSources(names) {
  const queues = new Map(names.map((name) => [name, []]));
  const records = new Map(names.map((name) => [name, []]));

  const sources = names.map((name) => ({
    source: name,
    search(input, signal) {
      const queue = queues.get(name);
      assert.ok(queue.length > 0, `unexpected call to source ${name}`);
      const next = queue.shift();
      const record = { input, signal, abortEvents: 0 };
      if (signal) {
        signal.addEventListener("abort", () => {
          record.abortEvents += 1;
        });
      }
      records.get(name).push(record);
      return next();
    },
  }));

  return {
    sources,
    enqueue(name, handler) {
      queues.get(name).push(handler);
    },
    callsFor(name) {
      return records.get(name);
    },
  };
}

test("searchAllSources: shared deadline winning over caller abort resolves with timeout skips and reuses sources", async () => {
  const pool = createQueuedSources(["fast", "slow", "stalled"]);
  const fast1 = deferred();
  const slow1 = deferred();
  const stalled1 = deferred();
  pool.enqueue("fast", () => fast1.promise);
  pool.enqueue("slow", () => slow1.promise);
  pool.enqueue("stalled", () => stalled1.promise);

  const timer = createControlledTimer();
  const caller = trackAbortController();
  const callerReason = new Error("caller abandoned after deadline");

  const searchPromise = searchAllSources(pool.sources, "alpha", {
    timeLimitMs: 100,
    startTimer: timer.startTimer,
    signal: caller.controller.signal,
  });

  fast1.resolve({ ok: true, results: ["fast-1"], more: false });
  await flushMicrotasks();

  // Race: shared deadline fires first, caller cancels immediately after.
  timer.fire(0);
  caller.controller.abort(callerReason);

  const result = await searchPromise;
  assert.deepEqual(result, {
    found: [{ source: "fast", results: ["fast-1"], more: false }],
    skipped: [
      {
        source: "slow",
        reason: "timeout",
        message: "Source search timed out.",
      },
      {
        source: "stalled",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ],
  });

  const fastCall1 = pool.callsFor("fast")[0];
  const slowCall1 = pool.callsFor("slow")[0];
  const stalledCall1 = pool.callsFor("stalled")[0];
  assert.equal(fastCall1.signal.aborted, false);
  assert.equal(fastCall1.abortEvents, 0);
  assert.equal(slowCall1.signal.aborted, true);
  assert.equal(slowCall1.abortEvents, 1);
  assert.notEqual(slowCall1.signal.reason, callerReason);
  assert.equal(stalledCall1.signal.aborted, true);
  assert.equal(stalledCall1.abortEvents, 1);
  assert.notEqual(stalledCall1.signal.reason, callerReason);

  assert.equal(timer.timers.length, 1);
  assert.equal(timer.timers[0].ms, 100);
  assert.equal(timer.timers[0].cleared, 1);
  assert.equal(caller.added, 1);
  assert.equal(caller.removed, 1);

  const snapshot = structuredClone(result);
  const fast2 = deferred();
  const slow2 = deferred();
  const stalled2 = deferred();
  pool.enqueue("fast", () => fast2.promise);
  pool.enqueue("slow", () => slow2.promise);
  pool.enqueue("stalled", () => stalled2.promise);

  const freshCaller = trackAbortController();
  const freshPromise = searchAllSources(pool.sources, "beta", {
    timeLimitMs: 120,
    startTimer: timer.startTimer,
    signal: freshCaller.controller.signal,
  });

  // Old deferreds settle while the fresh query is running.
  slow1.resolve({ ok: true, results: ["old-slow"] });
  stalled1.reject(new Error("old stalled failure"));
  await flushMicrotasks();

  assert.deepEqual(result, snapshot);

  fast2.resolve({ ok: true, results: ["fast-2"] });
  slow2.resolve({ ok: true, results: ["slow-2"] });
  stalled2.resolve({ ok: true, results: ["stalled-2"] });

  const freshResult = await freshPromise;
  assert.deepEqual(freshResult, {
    found: [
      { source: "fast", results: ["fast-2"], more: false },
      { source: "slow", results: ["slow-2"], more: false },
      { source: "stalled", results: ["stalled-2"], more: false },
    ],
    skipped: [],
  });
  assert.equal(pool.callsFor("fast")[1].signal.aborted, false);
  assert.equal(pool.callsFor("slow")[1].signal.aborted, false);
  assert.equal(pool.callsFor("stalled")[1].signal.aborted, false);
  assert.equal(timer.timers.length, 2);
  assert.equal(timer.timers[1].ms, 120);
  assert.equal(timer.timers[1].cleared, 1);
  assert.equal(freshCaller.added, 1);
  assert.equal(freshCaller.removed, 1);
});

test("searchAllSources: caller cancellation winning over shared deadline rejects with caller reason and reuses sources", async () => {
  const pool = createQueuedSources(["fast", "slow", "stalled"]);
  const fast1 = deferred();
  const slow1 = deferred();
  const stalled1 = deferred();
  pool.enqueue("fast", () => fast1.promise);
  pool.enqueue("slow", () => slow1.promise);
  pool.enqueue("stalled", () => stalled1.promise);

  const timer = createControlledTimer();
  const caller = trackAbortController();
  const callerReason = new Error("caller abandoned before deadline");

  const searchPromise = searchAllSources(pool.sources, "alpha", {
    timeLimitMs: 100,
    startTimer: timer.startTimer,
    signal: caller.controller.signal,
  });

  fast1.resolve({ ok: true, results: ["fast-1"], more: false });
  await flushMicrotasks();

  // Race: caller cancels first, shared deadline fires immediately after.
  caller.controller.abort(callerReason);
  timer.fire(0);

  await assert.rejects(searchPromise, (error) => error === callerReason);

  const fastCall1 = pool.callsFor("fast")[0];
  const slowCall1 = pool.callsFor("slow")[0];
  const stalledCall1 = pool.callsFor("stalled")[0];
  assert.equal(fastCall1.signal.aborted, false);
  assert.equal(fastCall1.abortEvents, 0);
  assert.equal(slowCall1.signal.aborted, true);
  assert.equal(slowCall1.abortEvents, 1);
  assert.equal(slowCall1.signal.reason, callerReason);
  assert.equal(stalledCall1.signal.aborted, true);
  assert.equal(stalledCall1.abortEvents, 1);
  assert.equal(stalledCall1.signal.reason, callerReason);

  assert.equal(timer.timers.length, 1);
  assert.equal(timer.timers[0].cleared, 1);
  assert.equal(caller.added, 1);
  assert.equal(caller.removed, 1);

  const fast2 = deferred();
  const slow2 = deferred();
  const stalled2 = deferred();
  pool.enqueue("fast", () => fast2.promise);
  pool.enqueue("slow", () => slow2.promise);
  pool.enqueue("stalled", () => stalled2.promise);

  const freshCaller = trackAbortController();
  const freshPromise = searchAllSources(pool.sources, "beta", {
    timeLimitMs: 120,
    startTimer: timer.startTimer,
    signal: freshCaller.controller.signal,
  });

  // Old deferreds settle while the fresh query is running.
  slow1.resolve({ ok: true, results: ["old-slow"] });
  stalled1.reject(new Error("old stalled failure"));
  await flushMicrotasks();

  fast2.resolve({ ok: true, results: ["fast-2"] });
  slow2.resolve({ ok: true, results: ["slow-2"] });
  stalled2.resolve({ ok: true, results: ["stalled-2"] });

  const freshResult = await freshPromise;
  assert.deepEqual(freshResult, {
    found: [
      { source: "fast", results: ["fast-2"], more: false },
      { source: "slow", results: ["slow-2"], more: false },
      { source: "stalled", results: ["stalled-2"], more: false },
    ],
    skipped: [],
  });
  assert.equal(pool.callsFor("fast")[1].signal.aborted, false);
  assert.equal(pool.callsFor("slow")[1].signal.aborted, false);
  assert.equal(pool.callsFor("stalled")[1].signal.aborted, false);
  assert.equal(timer.timers.length, 2);
  assert.equal(timer.timers[1].cleared, 1);
  assert.equal(freshCaller.added, 1);
  assert.equal(freshCaller.removed, 1);
});

test("searchAllSources: pre-aborted caller signal starts no timer and skips source invocation", async () => {
  const pool = createQueuedSources(["one"]);
  const timer = createControlledTimer();
  const caller = trackAbortController();
  const callerReason = new Error("already cancelled");
  caller.controller.abort(callerReason);

  await assert.rejects(
    searchAllSources(pool.sources, "q", {
      timeLimitMs: 50,
      startTimer: timer.startTimer,
      signal: caller.controller.signal,
    }),
    (error) => error === callerReason,
  );
  assert.equal(timer.timers.length, 0);
  assert.equal(pool.callsFor("one").length, 0);
  assert.equal(caller.added, 0);
  assert.equal(caller.removed, 1);

  pool.enqueue("one", () => Promise.resolve({ ok: true, results: ["ok"] }));
  const nextResult = await searchAllSources(pool.sources, "q2", {
    timeLimitMs: 50,
    startTimer: timer.startTimer,
  });
  assert.deepEqual(nextResult, {
    found: [{ source: "one", results: ["ok"], more: false }],
    skipped: [],
  });
  assert.equal(timer.timers.length, 1);
  assert.equal(timer.timers[0].cleared, 1);
});

test("search-page-lifecycle: deadline winning on page 2 preserves completed page when old promises settle during a fresh query", async () => {
  const pool = createQueuedSources(["done-first", "advances", "stalls"]);

  // Query 1, page 1
  pool.enqueue("done-first", () =>
    Promise.resolve({ ok: true, results: ["d-1"], more: false }),
  );
  pool.enqueue("advances", () =>
    Promise.resolve({ ok: true, results: ["a-1"], more: true }),
  );
  pool.enqueue("stalls", () =>
    Promise.resolve({ ok: true, results: ["s-1"], more: true }),
  );

  // Query 1, page 2
  const advancesPage2 = deferred();
  const stalledPage2 = deferred();
  pool.enqueue("advances", () => advancesPage2.promise);
  pool.enqueue("stalls", () => stalledPage2.promise);

  const timer = createControlledTimer();
  const lifecycle1 = await startSearchPageLifecycle(
    pool.sources,
    { text: "query-1" },
    { timeLimitMs: 80, startTimer: timer.startTimer },
  );

  assert.equal(timer.timers.length, 1);
  assert.equal(timer.timers[0].cleared, 1);
  assert.equal(lifecycle1.hasMore, true);

  const caller2 = trackAbortController();
  const callerReason = new Error("caller cancel after page 2 deadline");
  const page2Promise = lifecycle1.next({
    timeLimitMs: 90,
    startTimer: timer.startTimer,
    signal: caller2.controller.signal,
  });

  advancesPage2.resolve({ ok: true, results: ["a-2"], more: false });
  await flushMicrotasks();

  // Race: deadline fires before caller abort.
  timer.fire(1);
  caller2.controller.abort(callerReason);

  const page2 = await page2Promise;
  const expectedCompleted = {
    found: [
      { source: "done-first", results: ["d-1"], more: false },
      { source: "advances", results: ["a-1", "a-2"], more: false },
      { source: "stalls", results: ["s-1"], more: false },
    ],
    skipped: [
      {
        source: "stalls",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ],
    progress: [
      { source: "done-first", page: 1, results: ["d-1"], more: false },
      { source: "advances", page: 2, results: ["a-1", "a-2"], more: false },
      { source: "stalls", page: 1, results: ["s-1"], more: false },
    ],
    hasMore: false,
    round: 2,
  };
  assert.deepEqual(page2, expectedCompleted);
  assert.equal(lifecycle1.hasMore, false);
  assert.equal(pool.callsFor("advances")[1].signal.aborted, false);
  assert.equal(pool.callsFor("stalls")[1].signal.aborted, true);
  assert.notEqual(pool.callsFor("stalls")[1].signal.reason, callerReason);
  assert.equal(timer.timers[1].ms, 90);
  assert.equal(timer.timers[1].cleared, 1);
  assert.equal(caller2.added, 1);
  assert.equal(caller2.removed, 1);

  // Fresh query starts with the same source objects.
  const freshDone = deferred();
  const freshAdvances = deferred();
  const freshStalls = deferred();
  pool.enqueue("done-first", () => freshDone.promise);
  pool.enqueue("advances", () => freshAdvances.promise);
  pool.enqueue("stalls", () => freshStalls.promise);

  const lifecycle2Promise = startSearchPageLifecycle(
    pool.sources,
    { text: "query-2" },
    { timeLimitMs: 110, startTimer: timer.startTimer },
  );

  // Old deferred settles while the fresh query is active.
  stalledPage2.resolve({ ok: true, results: ["stale-page-2"], more: true });
  await flushMicrotasks();

  assert.deepEqual(lifecycle1.snapshot(), expectedCompleted);

  freshDone.resolve({ ok: true, results: ["fresh-d-1"], more: false });
  freshAdvances.resolve({ ok: true, results: ["fresh-a-1"], more: false });
  freshStalls.resolve({ ok: true, results: ["fresh-s-1"], more: false });

  const lifecycle2 = await lifecycle2Promise;
  assert.deepEqual(lifecycle2.snapshot(), {
    found: [
      { source: "done-first", results: ["fresh-d-1"], more: false },
      { source: "advances", results: ["fresh-a-1"], more: false },
      { source: "stalls", results: ["fresh-s-1"], more: false },
    ],
    skipped: [],
    progress: [
      { source: "done-first", page: 1, results: ["fresh-d-1"], more: false },
      { source: "advances", page: 1, results: ["fresh-a-1"], more: false },
      { source: "stalls", page: 1, results: ["fresh-s-1"], more: false },
    ],
    hasMore: false,
    round: 1,
  });
  assert.deepEqual(lifecycle1.snapshot(), expectedCompleted);
  assert.equal(pool.callsFor("stalls")[2].signal.aborted, false);
  assert.equal(timer.timers.length, 3);
  assert.equal(timer.timers[2].ms, 110);
  assert.equal(timer.timers[2].cleared, 1);
});

test("search-page-lifecycle: caller cancellation winning on page 2 preserves page 1 snapshot and isolates a fresh query", async () => {
  const pool = createQueuedSources(["done-first", "advances", "stalls"]);

  // Query 1, page 1
  pool.enqueue("done-first", () =>
    Promise.resolve({ ok: true, results: ["d-1"], more: false }),
  );
  pool.enqueue("advances", () =>
    Promise.resolve({ ok: true, results: ["a-1"], more: true }),
  );
  pool.enqueue("stalls", () =>
    Promise.resolve({ ok: true, results: ["s-1"], more: true }),
  );

  // Query 1, page 2
  const advancesPage2 = deferred();
  const stalledPage2 = deferred();
  pool.enqueue("advances", () => advancesPage2.promise);
  pool.enqueue("stalls", () => stalledPage2.promise);

  const timer = createControlledTimer();
  const lifecycle1 = await startSearchPageLifecycle(
    pool.sources,
    { text: "query-1" },
    { timeLimitMs: 80, startTimer: timer.startTimer },
  );
  const page1Snapshot = lifecycle1.snapshot();

  const caller2 = trackAbortController();
  const callerReason = new Error("caller cancel before page 2 deadline");
  const page2Promise = lifecycle1.next({
    timeLimitMs: 90,
    startTimer: timer.startTimer,
    signal: caller2.controller.signal,
  });

  advancesPage2.resolve({ ok: true, results: ["a-2"], more: false });
  await flushMicrotasks();

  // Race: caller abort happens before deadline timer fires.
  caller2.controller.abort(callerReason);
  timer.fire(1);

  await assert.rejects(page2Promise, (error) => error === callerReason);
  assert.deepEqual(lifecycle1.snapshot(), page1Snapshot);
  assert.equal(lifecycle1.hasMore, true);
  assert.equal(pool.callsFor("advances")[1].signal.aborted, false);
  assert.equal(pool.callsFor("stalls")[1].signal.aborted, true);
  assert.equal(pool.callsFor("stalls")[1].signal.reason, callerReason);
  assert.equal(timer.timers[1].cleared, 1);
  assert.equal(caller2.added, 1);
  assert.equal(caller2.removed, 1);

  // Fresh query starts with the same source objects while old page-2 promise settles.
  const freshDone = deferred();
  const freshAdvances = deferred();
  const freshStalls = deferred();
  pool.enqueue("done-first", () => freshDone.promise);
  pool.enqueue("advances", () => freshAdvances.promise);
  pool.enqueue("stalls", () => freshStalls.promise);

  const lifecycle2Promise = startSearchPageLifecycle(
    pool.sources,
    { text: "query-2" },
    { timeLimitMs: 110, startTimer: timer.startTimer },
  );

  stalledPage2.reject(new Error("late cancelled page 2 failure"));
  await flushMicrotasks();

  assert.deepEqual(lifecycle1.snapshot(), page1Snapshot);

  freshDone.resolve({ ok: true, results: ["fresh-d-1"], more: false });
  freshAdvances.resolve({ ok: true, results: ["fresh-a-1"], more: false });
  freshStalls.resolve({ ok: true, results: ["fresh-s-1"], more: false });

  const lifecycle2 = await lifecycle2Promise;
  assert.deepEqual(lifecycle2.snapshot().found, [
    { source: "done-first", results: ["fresh-d-1"], more: false },
    { source: "advances", results: ["fresh-a-1"], more: false },
    { source: "stalls", results: ["fresh-s-1"], more: false },
  ]);
  assert.deepEqual(lifecycle2.snapshot().skipped, []);
  assert.deepEqual(lifecycle1.snapshot(), page1Snapshot);
  assert.equal(pool.callsFor("stalls")[2].signal.aborted, false);
  assert.equal(timer.timers.length, 3);
  assert.equal(timer.timers[2].cleared, 1);
});

test("search-page-lifecycle: pre-aborted next() preserves completed page without starting a timer", async () => {
  const pool = createQueuedSources(["paged"]);
  pool.enqueue("paged", () =>
    Promise.resolve({ ok: true, results: ["p-1"], more: true }),
  );
  const timer = createControlledTimer();
  const lifecycle = await startSearchPageLifecycle(
    pool.sources,
    { text: "paged" },
    { timeLimitMs: 50, startTimer: timer.startTimer },
  );
  const before = lifecycle.snapshot();

  const preAborted = new AbortController();
  const reason = new Error("next pre-aborted");
  preAborted.abort(reason);

  await assert.rejects(
    lifecycle.next({ startTimer: timer.startTimer, signal: preAborted.signal }),
    (error) => error === reason,
  );
  assert.equal(timer.timers.length, 1);
  assert.equal(pool.callsFor("paged").length, 1);
  assert.deepEqual(lifecycle.snapshot(), before);

  pool.enqueue("paged", () =>
    Promise.resolve({ ok: true, results: ["p-2"], more: false }),
  );
  const after = await lifecycle.next({ startTimer: timer.startTimer });
  assert.equal(after.round, 2);
  assert.equal(after.hasMore, false);
  assert.deepEqual(after.found, [
    { source: "paged", results: ["p-1", "p-2"], more: false },
  ]);
  assert.equal(timer.timers.length, 2);
  assert.equal(timer.timers[1].cleared, 1);
});
