import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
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

function createFakeTimers() {
  let nextId = 1;
  let now = 0;
  const active = new Map();

  const startTimer = (callback, ms) => {
    const id = nextId++;
    active.set(id, { callback, dueAt: now + ms });
    return () => {
      active.delete(id);
    };
  };

  const advanceBy = (ms) => {
    now += ms;
    const due = [...active.entries()]
      .filter(([, entry]) => entry.dueAt <= now)
      .sort((a, b) => a[1].dueAt - b[1].dueAt);
    for (const [id, entry] of due) {
      if (!active.delete(id)) continue;
      entry.callback();
    }
  };

  return {
    startTimer,
    advanceBy,
    activeCount: () => active.size,
  };
}

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

test("notifies completed sources in reverse order while slow source waits and preserves final order", async () => {
  const slow = deferred();
  const fast = deferred();
  const empty = deferred();
  const events = [];

  const resultPromise = searchAllSources(
    [
      { source: "slow", search: () => slow.promise },
      { source: "empty", search: () => empty.promise },
      { source: "fast", search: () => fast.promise },
    ],
    "query",
    {
      timeLimitMs: 1000,
      onSource(outcome) {
        events.push(outcome);
      },
    },
  );

  fast.resolve({ ok: true, results: ["fast-1"], more: true });
  await flush();
  assert.deepEqual(events, [
    { status: "found", source: "fast", results: ["fast-1"], more: true },
  ]);

  empty.resolve({ ok: true, results: [] });
  await flush();
  assert.deepEqual(events, [
    { status: "found", source: "fast", results: ["fast-1"], more: true },
    { status: "found", source: "empty", results: [], more: false },
  ]);

  slow.resolve({ ok: true, results: ["slow-1"] });
  const result = await resultPromise;
  assert.deepEqual(events, [
    { status: "found", source: "fast", results: ["fast-1"], more: true },
    { status: "found", source: "empty", results: [], more: false },
    { status: "found", source: "slow", results: ["slow-1"], more: false },
  ]);
  assert.deepEqual(result, {
    found: [
      { source: "slow", results: ["slow-1"], more: false },
      { source: "empty", results: [], more: false },
      { source: "fast", results: ["fast-1"], more: true },
    ],
    skipped: [],
  });
});

test("keeps existing final result and ordering when onSource is omitted", async () => {
  const first = deferred();
  const second = deferred();
  const resultPromise = searchAllSources(
    [
      { source: "first", search: () => first.promise },
      { source: "second", search: () => second.promise },
    ],
    "q",
    { timeLimitMs: 1000 },
  );

  second.resolve({ ok: true, results: ["two"] });
  first.resolve({ ok: true, results: [] });

  assert.deepEqual(await resultPromise, {
    found: [
      { source: "first", results: [], more: false },
      { source: "second", results: ["two"], more: false },
    ],
    skipped: [],
  });
});

test("notifies reported failures, malformed responses, source rejections, and sync throws once", async () => {
  const events = [];
  const rejected = deferred();
  const reported = deferred();

  const resultPromise = searchAllSources(
    [
      {
        source: "sync-throw",
        search() {
          throw new Error("private sync error");
        },
      },
      { source: "reject", search: () => rejected.promise },
      { source: "reported", search: () => reported.promise },
      {
        source: "bad",
        search: async () => ({ ok: true, results: "invalid" }),
      },
    ],
    "q",
    {
      timeLimitMs: 1000,
      onSource(outcome) {
        events.push(outcome);
      },
    },
  );

  reported.resolve({
    ok: false,
    kind: "limit-reached",
    message: "do not leak",
    retryAt: 456,
  });
  rejected.reject(new Error("private async error"));

  const result = await resultPromise;
  assert.equal(events.length, 4);
  const bySource = new Map(events.map((event) => [event.source, event]));
  assert.deepEqual(bySource.get("sync-throw"), {
    status: "skipped",
    source: "sync-throw",
    reason: "error",
    message: "Source search failed.",
  });
  assert.deepEqual(bySource.get("reject"), {
    status: "skipped",
    source: "reject",
    reason: "error",
    message: "Source search failed.",
  });
  assert.deepEqual(bySource.get("reported"), {
    status: "skipped",
    source: "reported",
    reason: "limit-reached",
    message: "Source rate limit reached.",
    retryAt: 456,
  });
  assert.deepEqual(bySource.get("bad"), {
    status: "skipped",
    source: "bad",
    reason: "bad-response",
    message: "Source returned an invalid response.",
  });
  assert.deepEqual(result.found, []);
  assert.deepEqual(result.skipped, [
    {
      source: "sync-throw",
      reason: "error",
      message: "Source search failed.",
    },
    {
      source: "reject",
      reason: "error",
      message: "Source search failed.",
    },
    {
      source: "reported",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 456,
    },
    {
      source: "bad",
      reason: "bad-response",
      message: "Source returned an invalid response.",
    },
  ]);
});

test("notifies timed out sources exactly once using fake timers and ignores late answers and rejections", async () => {
  const timers = createFakeTimers();
  const fast = deferred();
  const lateOk = deferred();
  const lateReject = deferred();
  const events = [];
  const signals = {};

  const resultPromise = searchAllSources(
    [
      { source: "fast", search: () => fast.promise },
      {
        source: "late-ok",
        search(_input, signal) {
          signals.lateOk = signal;
          return lateOk.promise;
        },
      },
      {
        source: "late-reject",
        search(_input, signal) {
          signals.lateReject = signal;
          return lateReject.promise;
        },
      },
    ],
    "q",
    {
      timeLimitMs: 50,
      startTimer: timers.startTimer,
      onSource(outcome) {
        events.push(outcome);
      },
    },
  );

  fast.resolve({ ok: true, results: ["hit"] });
  await flush();
  assert.deepEqual(events, [
    { status: "found", source: "fast", results: ["hit"], more: false },
  ]);
  assert.equal(timers.activeCount(), 1);

  timers.advanceBy(49);
  assert.equal(events.length, 1);
  assert.equal(signals.lateOk.aborted, false);
  assert.equal(signals.lateReject.aborted, false);

  timers.advanceBy(1);
  const result = await resultPromise;
  assert.equal(timers.activeCount(), 0);
  assert.equal(signals.lateOk.aborted, true);
  assert.equal(signals.lateReject.aborted, true);
  assert.deepEqual(events, [
    { status: "found", source: "fast", results: ["hit"], more: false },
    {
      status: "skipped",
      source: "late-ok",
      reason: "timeout",
      message: "Source search timed out.",
    },
    {
      status: "skipped",
      source: "late-reject",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);

  lateOk.resolve({ ok: true, results: ["too-late"] });
  lateReject.reject(new Error("late failure"));
  await flush();

  assert.equal(events.length, 3);
  assert.deepEqual(result, {
    found: [{ source: "fast", results: ["hit"], more: false }],
    skipped: [
      {
        source: "late-ok",
        reason: "timeout",
        message: "Source search timed out.",
      },
      {
        source: "late-reject",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ],
  });
});

test("handles pre-aborted and mid-search caller cancellation without notifying cancelled sources", async () => {
  const preAborted = new AbortController();
  const preReason = new Error("already aborted");
  preAborted.abort(preReason);
  let called = false;
  const preEvents = [];

  await assert.rejects(
    searchAllSources(
      [
        {
          source: "never",
          search() {
            called = true;
            return Promise.resolve({ ok: true, results: [] });
          },
        },
      ],
      "q",
      {
        timeLimitMs: 100,
        signal: preAborted.signal,
        onSource(outcome) {
          preEvents.push(outcome);
        },
      },
    ),
    (error) => error === preReason,
  );
  assert.equal(called, false);
  assert.deepEqual(preEvents, []);

  const timers = createFakeTimers();
  const controller = new AbortController();
  const cancelReason = new Error("caller cancelled");
  const done = deferred();
  const pending = deferred();
  let pendingSignal;
  const events = [];

  const resultPromise = searchAllSources(
    [
      { source: "done", search: () => done.promise },
      {
        source: "pending",
        search(_input, signal) {
          pendingSignal = signal;
          return pending.promise;
        },
      },
    ],
    "q",
    {
      timeLimitMs: 100,
      startTimer: timers.startTimer,
      signal: controller.signal,
      onSource(outcome) {
        events.push(outcome);
      },
    },
  );

  done.resolve({ ok: true, results: ["early"] });
  await flush();
  assert.deepEqual(events, [
    { status: "found", source: "done", results: ["early"], more: false },
  ]);

  controller.abort(cancelReason);
  await assert.rejects(resultPromise, (error) => error === cancelReason);
  assert.equal(pendingSignal.aborted, true);
  assert.equal(timers.activeCount(), 0);

  pending.resolve({ ok: true, results: ["late"] });
  await flush();
  assert.deepEqual(events, [
    { status: "found", source: "done", results: ["early"], more: false },
  ]);
});

test("gives the observer independent result arrays and skipped objects", async () => {
  const sourceResults = ["original"];
  const observed = [];

  const result = await searchAllSources(
    [
      {
        source: "ok",
        search: async () => ({ ok: true, results: sourceResults }),
      },
      {
        source: "skip",
        search: async () => ({
          ok: false,
          kind: "limit-reached",
          message: "raw",
          retryAt: 99,
        }),
      },
    ],
    "q",
    {
      timeLimitMs: 100,
      onSource(outcome) {
        observed.push(outcome);
        if (outcome.status === "found") {
          outcome.results.push("mutated-by-observer");
          outcome.more = true;
        } else {
          outcome.message = "tampered";
          outcome.retryAt = 1;
        }
      },
    },
  );

  sourceResults.push("mutated-by-source");
  result.found[0].results.push("mutated-by-caller");

  assert.deepEqual(result.found[0], {
    source: "ok",
    results: ["original", "mutated-by-caller"],
    more: false,
  });
  assert.deepEqual(result.skipped[0], {
    source: "skip",
    reason: "limit-reached",
    message: "Source rate limit reached.",
    retryAt: 99,
  });
  assert.deepEqual(observed[0].results, ["original", "mutated-by-observer"]);
});

test("leaves the deadline and remaining sources intact when the observer throws", async () => {
  const timers = createFakeTimers();
  const fast = deferred();
  const slowOk = deferred();
  const stalled = deferred();
  let stalledSignal;
  const seen = [];

  const resultPromise = searchAllSources(
    [
      {
        source: "sync-fail",
        search() {
          throw new Error("boom");
        },
      },
      { source: "fast", search: () => fast.promise },
      { source: "slow-ok", search: () => slowOk.promise },
      {
        source: "stalled-1",
        search(_input, signal) {
          stalledSignal = signal;
          return stalled.promise;
        },
      },
      {
        source: "stalled-2",
        search: () => deferred().promise,
      },
    ],
    "q",
    {
      timeLimitMs: 100,
      startTimer: timers.startTimer,
      onSource(outcome) {
        seen.push(outcome.source);
        if (
          outcome.source === "sync-fail" ||
          outcome.source === "fast" ||
          outcome.source === "stalled-1"
        ) {
          throw new Error(`observer failed for ${outcome.source}`);
        }
      },
    },
  );

  fast.resolve({ ok: true, results: ["a"] });
  await flush();
  assert.equal(timers.activeCount(), 1);

  slowOk.resolve({ ok: true, results: ["b"] });
  await flush();
  assert.equal(timers.activeCount(), 1);

  timers.advanceBy(100);
  const result = await resultPromise;
  assert.equal(stalledSignal.aborted, true);
  assert.equal(timers.activeCount(), 0);
  assert.deepEqual(seen, [
    "sync-fail",
    "fast",
    "slow-ok",
    "stalled-1",
    "stalled-2",
  ]);
  assert.deepEqual(result, {
    found: [
      { source: "fast", results: ["a"], more: false },
      { source: "slow-ok", results: ["b"], more: false },
    ],
    skipped: [
      {
        source: "sync-fail",
        reason: "error",
        message: "Source search failed.",
      },
      {
        source: "stalled-1",
        reason: "timeout",
        message: "Source search timed out.",
      },
      {
        source: "stalled-2",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ],
  });
});

test("catches rejected async observer promises and keeps remaining sources running", async () => {
  const timers = createFakeTimers();
  const fast = deferred();
  const pending = deferred();
  const events = [];
  let pendingSignal;

  const resultPromise = searchAllSources(
    [
      { source: "fast", search: () => fast.promise },
      {
        source: "pending",
        search(_input, signal) {
          pendingSignal = signal;
          return pending.promise;
        },
      },
    ],
    "q",
    {
      timeLimitMs: 100,
      startTimer: timers.startTimer,
      async onSource(outcome) {
        events.push(outcome.source);
        throw new Error(`observer rejected for ${outcome.source}`);
      },
    },
  );

  fast.resolve({ ok: true, results: ["a"] });
  await flush();
  assert.equal(timers.activeCount(), 1);
  assert.deepEqual(events, ["fast"]);

  timers.advanceBy(100);
  const result = await resultPromise;
  assert.equal(pendingSignal.aborted, true);
  assert.equal(timers.activeCount(), 0);
  assert.deepEqual(events, ["fast", "pending"]);
  assert.deepEqual(result, {
    found: [{ source: "fast", results: ["a"], more: false }],
    skipped: [
      {
        source: "pending",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ],
  });
});

test("catches rejected observer promises from another realm", async () => {
  const timers = createFakeTimers();
  const fast = deferred();
  const pending = deferred();
  const resultPromise = searchAllSources(
    [
      { source: "fast", search: () => fast.promise },
      { source: "pending", search: () => pending.promise },
    ],
    "q",
    {
      timeLimitMs: 100,
      startTimer: timers.startTimer,
      onSource() {
        return vm.runInNewContext(
          "Promise.reject(new Error('observer failed'))",
        );
      },
    },
  );

  fast.resolve({ ok: true, results: ["a"] });
  await flush();
  assert.equal(timers.activeCount(), 1);

  timers.advanceBy(100);
  assert.deepEqual(await resultPromise, {
    found: [{ source: "fast", results: ["a"], more: false }],
    skipped: [
      {
        source: "pending",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ],
  });
});

test("validates onSource and sends no notifications for an empty source list", async () => {
  assert.throws(
    () => searchAllSources([], "q", { timeLimitMs: 10, onSource: "bad" }),
    TypeError,
  );

  const events = [];
  const result = await searchAllSources([], "q", {
    timeLimitMs: 10,
    onSource(outcome) {
      events.push(outcome);
    },
  });
  assert.deepEqual(events, []);
  assert.deepEqual(result, { found: [], skipped: [] });
});
