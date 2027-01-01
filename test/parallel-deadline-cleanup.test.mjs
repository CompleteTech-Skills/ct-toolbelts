import test from "node:test";
import assert from "node:assert/strict";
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

function flushMicrotasks(turns = 4) {
  return (async () => {
    for (let index = 0; index < turns; index += 1) {
      await Promise.resolve();
    }
  })();
}

function countingScheduler(options = {}) {
  const { onStart } = options;
  let registrations = 0;
  let cleanups = 0;
  let callback;
  const delays = [];

  return {
    startTimer(cb, ms) {
      registrations += 1;
      callback = cb;
      delays.push(ms);
      if (onStart) onStart(cb, ms);
      return () => {
        cleanups += 1;
      };
    },
    fire() {
      assert.equal(typeof callback, "function");
      callback();
    },
    get registrations() {
      return registrations;
    },
    get cleanups() {
      return cleanups;
    },
    get delays() {
      return delays;
    },
  };
}

function trackedCaller() {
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

function recordingSources(specs) {
  const started = [];
  const signals = new Map();
  const sources = specs.map(({ name, handler }) => ({
    source: name,
    search(input, signal) {
      started.push(name);
      signals.set(name, signal);
      return handler(input, signal);
    },
  }));
  return { sources, started, signals };
}

test("synchronous deadline inside startTimer cleans up once and starts no source", async () => {
  const caller = trackedCaller();
  const scheduler = countingScheduler({
    onStart(cb) {
      cb();
    },
  });
  const pool = recordingSources([
    {
      name: "alpha",
      handler: () => Promise.resolve({ ok: true, results: ["a"] }),
    },
    {
      name: "beta",
      handler: () => Promise.resolve({ ok: true, results: ["b"] }),
    },
  ]);

  const result = await searchAllSources(pool.sources, "query", {
    timeLimitMs: 125,
    startTimer: scheduler.startTimer,
    signal: caller.controller.signal,
  });

  assert.deepEqual(result, {
    found: [],
    skipped: [
      {
        source: "alpha",
        reason: "timeout",
        message: "Source search timed out.",
      },
      {
        source: "beta",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ],
  });
  assert.deepEqual(pool.started, []);
  assert.equal(scheduler.registrations, 1);
  assert.deepEqual(scheduler.delays, [125]);
  assert.equal(scheduler.cleanups, 1);
  assert.equal(caller.added, 1);
  assert.equal(caller.removed, 1);

  caller.controller.abort(new Error("late caller abort"));
  scheduler.fire();
  assert.equal(scheduler.cleanups, 1);
});

test("synchronous caller cancellation inside startTimer rejects cleanly, cleans up once, and starts no source", async () => {
  const caller = trackedCaller();
  const cancelReason = new Error("cancelled during timer registration");
  const scheduler = countingScheduler({
    onStart(cb) {
      caller.controller.abort(cancelReason);
      cb();
    },
  });
  const pool = recordingSources([
    {
      name: "first",
      handler: () => Promise.resolve({ ok: true, results: [1] }),
    },
    {
      name: "second",
      handler: () => Promise.resolve({ ok: true, results: [2] }),
    },
  ]);

  await assert.rejects(
    searchAllSources(pool.sources, "query", {
      timeLimitMs: 250,
      startTimer: scheduler.startTimer,
      signal: caller.controller.signal,
    }),
    (error) => error === cancelReason,
  );

  assert.deepEqual(pool.started, []);
  assert.equal(scheduler.registrations, 1);
  assert.deepEqual(scheduler.delays, [250]);
  assert.equal(scheduler.cleanups, 1);
  assert.equal(caller.added, 1);
  assert.equal(caller.removed, 1);

  scheduler.fire();
  assert.equal(scheduler.cleanups, 1);
});

test("synchronous deadline winning over synchronous caller cancellation inside startTimer resolves with timeouts and cleans up once", async () => {
  const caller = trackedCaller();
  const cancelReason = new Error("caller lost synchronous race");
  const scheduler = countingScheduler({
    onStart(cb) {
      cb();
      caller.controller.abort(cancelReason);
    },
  });
  const pool = recordingSources([
    {
      name: "one",
      handler: () => Promise.resolve({ ok: true, results: [1] }),
    },
    {
      name: "two",
      handler: () => Promise.resolve({ ok: true, results: [2] }),
    },
  ]);

  const result = await searchAllSources(pool.sources, "query", {
    timeLimitMs: 90,
    startTimer: scheduler.startTimer,
    signal: caller.controller.signal,
  });

  assert.deepEqual(result, {
    found: [],
    skipped: [
      {
        source: "one",
        reason: "timeout",
        message: "Source search timed out.",
      },
      {
        source: "two",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ],
  });
  assert.deepEqual(pool.started, []);
  assert.equal(scheduler.registrations, 1);
  assert.deepEqual(scheduler.delays, [90]);
  assert.equal(scheduler.cleanups, 1);
  assert.equal(caller.added, 1);
  assert.equal(caller.removed, 1);
});

test("control: normal completion preserves result ordering and cleans up once", async () => {
  const caller = trackedCaller();
  const scheduler = countingScheduler();
  const slow = deferred();
  const fast = deferred();
  const pool = recordingSources([
    { name: "slow", handler: () => slow.promise },
    { name: "fast", handler: () => fast.promise },
    {
      name: "reported-failure",
      handler: () =>
        Promise.resolve({
          ok: false,
          kind: "offline",
          message: "raw offline detail",
        }),
    },
  ]);

  const promise = searchAllSources(pool.sources, "query", {
    timeLimitMs: 500,
    startTimer: scheduler.startTimer,
    signal: caller.controller.signal,
  });

  fast.resolve({ ok: true, results: ["f"], more: true });
  slow.resolve({ ok: true, results: ["s"], more: false });

  const result = await promise;
  assert.deepEqual(result, {
    found: [
      { source: "slow", results: ["s"], more: false },
      { source: "fast", results: ["f"], more: true },
    ],
    skipped: [
      {
        source: "reported-failure",
        reason: "offline",
        message: "Source is offline.",
      },
    ],
  });
  assert.deepEqual(pool.started, ["slow", "fast", "reported-failure"]);
  assert.equal(pool.signals.get("slow").aborted, false);
  assert.equal(pool.signals.get("fast").aborted, false);
  assert.equal(pool.signals.get("reported-failure").aborted, false);
  assert.equal(scheduler.registrations, 1);
  assert.deepEqual(scheduler.delays, [500]);
  assert.equal(scheduler.cleanups, 1);
  assert.equal(caller.added, 1);
  assert.equal(caller.removed, 1);
});

test("control: partial timeout and late completion keep ordering, timeout reason, and single cleanup", async () => {
  const caller = trackedCaller();
  const callerReason = new Error("caller did not trigger timeout");
  const scheduler = countingScheduler();
  const lateOk = deferred();
  const lateErr = deferred();
  const pool = recordingSources([
    { name: "late-ok", handler: () => lateOk.promise },
    {
      name: "ready-first",
      handler: () => Promise.resolve({ ok: true, results: ["r1"] }),
    },
    { name: "late-err", handler: () => lateErr.promise },
    {
      name: "ready-second",
      handler: () => Promise.resolve({ ok: true, results: ["r2"] }),
    },
  ]);

  const promise = searchAllSources(pool.sources, "query", {
    timeLimitMs: 300,
    startTimer: scheduler.startTimer,
    signal: caller.controller.signal,
  });

  await flushMicrotasks();
  scheduler.fire();

  const result = await promise;
  assert.deepEqual(result, {
    found: [
      { source: "ready-first", results: ["r1"], more: false },
      { source: "ready-second", results: ["r2"], more: false },
    ],
    skipped: [
      {
        source: "late-ok",
        reason: "timeout",
        message: "Source search timed out.",
      },
      {
        source: "late-err",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ],
  });
  assert.equal(pool.signals.get("ready-first").aborted, false);
  assert.equal(pool.signals.get("ready-second").aborted, false);
  assert.equal(pool.signals.get("late-ok").aborted, true);
  assert.equal(pool.signals.get("late-err").aborted, true);
  assert.notEqual(pool.signals.get("late-ok").reason, callerReason);
  assert.notEqual(pool.signals.get("late-err").reason, callerReason);
  assert.equal(scheduler.registrations, 1);
  assert.deepEqual(scheduler.delays, [300]);
  assert.equal(scheduler.cleanups, 1);
  assert.equal(caller.added, 1);
  assert.equal(caller.removed, 1);

  const snapshot = structuredClone(result);
  lateOk.resolve({ ok: true, results: ["too-late"] });
  lateErr.reject(new Error("late failure"));
  caller.controller.abort(callerReason);
  await flushMicrotasks();

  assert.deepEqual(result, snapshot);
  assert.equal(scheduler.cleanups, 1);
});
