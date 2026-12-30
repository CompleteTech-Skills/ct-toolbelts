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

function controlledTimer() {
  let callback;
  let disposed = 0;
  return {
    startTimer(next, ms) {
      assert.equal(ms, 50);
      callback = next;
      return () => {
        disposed += 1;
      };
    },
    fire() {
      assert.equal(typeof callback, "function");
      callback();
    },
    get disposed() {
      return disposed;
    },
  };
}

function sourcesFor(waiting, late, signals) {
  return [
    {
      source: "resolved",
      search(_input, signal) {
        signals.resolved = signal;
        return Promise.resolve({ ok: true, results: ["ready"] });
      },
    },
    {
      source: "waiting",
      search(_input, signal) {
        signals.waiting = signal;
        return waiting.promise;
      },
    },
    {
      source: "late",
      search(_input, signal) {
        signals.late = signal;
        return late.promise;
      },
    },
  ];
}

await test("caller cancellation before the deadline aborts pending connectors and disposes the timer", async () => {
  const caller = new AbortController();
  const timer = controlledTimer();
  const waiting = deferred();
  const late = deferred();
  const signals = {};
  const reason = new Error("caller stopped search");
  const result = searchAllSources(sourcesFor(waiting, late, signals), "q", {
    timeLimitMs: 50,
    startTimer: timer.startTimer,
    signal: caller.signal,
  });

  await Promise.resolve();
  caller.abort(reason);
  await assert.rejects(result, (error) => error === reason);
  assert.equal(signals.resolved.aborted, false);
  assert.equal(signals.waiting.aborted, true);
  assert.equal(signals.late.aborted, true);
  assert.equal(timer.disposed, 1);

  waiting.reject(new Error("late waiting rejection"));
  late.resolve({ ok: true, results: ["too late"] });
  await Promise.resolve();
  await Promise.resolve();
});

await test("deadline returns resolved results and timeout skips without later mutation", async () => {
  const caller = new AbortController();
  const timer = controlledTimer();
  const waiting = deferred();
  const late = deferred();
  const signals = {};
  const resultPromise = searchAllSources(
    sourcesFor(waiting, late, signals),
    "q",
    {
      timeLimitMs: 50,
      startTimer: timer.startTimer,
      signal: caller.signal,
    },
  );

  await Promise.resolve();
  timer.fire();
  const result = await resultPromise;
  assert.deepEqual(result, {
    found: [{ source: "resolved", results: ["ready"], more: false }],
    skipped: [
      {
        source: "waiting",
        reason: "timeout",
        message: "Source search timed out.",
      },
      {
        source: "late",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ],
  });
  assert.equal(signals.resolved.aborted, false);
  assert.equal(signals.waiting.aborted, true);
  assert.equal(signals.late.aborted, true);
  assert.equal(timer.disposed, 1);

  const snapshot = structuredClone(result);
  caller.abort(new Error("after deadline"));
  waiting.resolve({ ok: true, results: ["late waiting result"] });
  late.resolve({ ok: true, results: ["late result"] });
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(result, snapshot);
  assert.equal(timer.disposed, 1);
});

await test("normal completion disposes listeners and later caller cancellation has no effect", async () => {
  const caller = new AbortController();
  const timer = controlledTimer();
  let added = 0;
  let removed = 0;
  const add = caller.signal.addEventListener.bind(caller.signal);
  const remove = caller.signal.removeEventListener.bind(caller.signal);
  caller.signal.addEventListener = (...args) => {
    if (args[0] === "abort") added += 1;
    return add(...args);
  };
  caller.signal.removeEventListener = (...args) => {
    if (args[0] === "abort") removed += 1;
    return remove(...args);
  };

  for (let index = 0; index < 3; index += 1) {
    const signals = {};
    const waiting = deferred();
    const late = deferred();
    const resultPromise = searchAllSources(
      sourcesFor(waiting, late, signals),
      "q",
      {
        timeLimitMs: 50,
        startTimer: timer.startTimer,
        signal: caller.signal,
      },
    );
    waiting.resolve({ ok: true, results: [`done-${index}`] });
    late.resolve({ ok: true, results: [`also-done-${index}`] });
    const result = await resultPromise;
    assert.deepEqual(
      result.found.map(({ source }) => source),
      ["resolved", "waiting", "late"],
    );
    assert.deepEqual(result.skipped, []);
    assert.equal(signals.resolved.aborted, false);
    assert.equal(signals.waiting.aborted, false);
    assert.equal(signals.late.aborted, false);
    assert.equal(timer.disposed, index + 1);
  }

  assert.equal(added, 3);
  assert.equal(removed, 3);
  caller.abort(new Error("after all searches completed"));
  assert.equal(added, removed);
  assert.equal(timer.disposed, 3);
});
