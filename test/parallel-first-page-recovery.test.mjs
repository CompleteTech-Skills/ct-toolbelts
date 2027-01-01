import assert from "node:assert/strict";
import test from "node:test";
import { recoverFirstPage } from "../packages/core/src/parallel-first-page-recovery.ts";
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

function manualTimer(expectedMs = 20) {
  let callback;
  return {
    startTimer(next, ms) {
      assert.equal(ms, expectedMs);
      callback = next;
      return () => {};
    },
    fire() {
      callback();
    },
  };
}

async function flush() {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

test("recovers only selected skips over successive requests in source order", async () => {
  const calls = [];
  const waiting = deferred();
  const sources = [
    {
      source: "alpha",
      search: async () => {
        calls.push("alpha");
        return { ok: true, results: [] };
      },
    },
    {
      source: "beta",
      search(_request, signal) {
        calls.push(["beta", signal]);
        return waiting.promise;
      },
    },
    {
      source: "gamma",
      search: async () => {
        calls.push("gamma");
        return { ok: false, kind: "offline", message: "down" };
      },
    },
    {
      source: "delta",
      search: async () => {
        calls.push("delta");
        return { ok: true, results: [{ id: "kept" }], more: true };
      },
    },
  ];
  const request = { text: "same query", limit: 4 };
  const first = {
    found: [
      { source: "alpha", results: [], more: false },
      { source: "delta", results: [{ id: "kept" }], more: true },
    ],
    skipped: [
      { source: "beta", reason: "timeout", message: "old timeout" },
      { source: "gamma", reason: "offline", message: "old offline" },
    ],
  };
  const timer = manualTimer();
  const recovery = recoverFirstPage(
    sources,
    request,
    { request, result: first },
    ["beta"],
    {
      timeLimitMs: 20,
      startTimer: timer.startTimer,
    },
  );
  assert.equal(calls.length, 1);
  timer.fire();
  const afterTimeout = await recovery;
  assert.deepEqual(afterTimeout.result.skipped, [
    { source: "beta", reason: "timeout", message: "Source search timed out." },
    { source: "gamma", reason: "offline", message: "old offline" },
  ]);
  assert.deepEqual(
    afterTimeout.result.found.map(({ source }) => source),
    ["alpha", "delta"],
  );

  sources[1].search = async (_request, signal) => {
    calls.push(["beta-again", signal]);
    return { ok: false, kind: "limit-reached", message: "limited" };
  };
  const afterFailure = await recoverFirstPage(
    sources,
    request,
    afterTimeout,
    ["beta"],
    {
      timeLimitMs: 20,
      startTimer: manualTimer().startTimer,
    },
  );
  assert.deepEqual(afterFailure.result.skipped, [
    {
      source: "beta",
      reason: "limit-reached",
      message: "Source rate limit reached.",
    },
    { source: "gamma", reason: "offline", message: "old offline" },
  ]);

  sources[1].search = async (_request, signal) => {
    calls.push(["beta-empty", signal]);
    return { ok: true, results: [] };
  };
  const final = await recoverFirstPage(
    sources,
    request,
    afterFailure,
    ["beta"],
    {
      timeLimitMs: 20,
      startTimer: manualTimer().startTimer,
    },
  );
  assert.deepEqual(
    final.result.found.map(({ source, results }) => [source, results.length]),
    [
      ["alpha", 0],
      ["beta", 0],
      ["delta", 1],
    ],
  );
  assert.deepEqual(final.result.skipped, [
    { source: "gamma", reason: "offline", message: "old offline" },
  ]);
  assert.deepEqual(
    calls.map((call) => (Array.isArray(call) ? call[0] : call)),
    ["beta", "beta-again", "beta-empty"],
  );
});

test("rejects a changed request and unknown or non-skipped selection before dispatch", async () => {
  let calls = 0;
  const sources = [
    {
      source: "alpha",
      search: async () => {
        calls += 1;
        return { ok: true, results: [] };
      },
    },
    {
      source: "beta",
      search: async () => {
        calls += 1;
        return { ok: true, results: [] };
      },
    },
  ];
  const request = { text: "original", limit: 3 };
  const snapshot = {
    request,
    result: {
      found: [{ source: "alpha", results: [], more: false }],
      skipped: [{ source: "beta", reason: "offline", message: "offline" }],
    },
  };
  for (const [nextRequest, selected, pattern] of [
    [{ text: "changed", limit: 3 }, ["beta"], /request/],
    [request, ["missing"], /selected source/],
    [request, ["alpha"], /skipped/],
  ]) {
    await assert.rejects(
      recoverFirstPage(sources, nextRequest, snapshot, selected, {
        timeLimitMs: 20,
      }),
      pattern,
    );
  }
  assert.equal(calls, 0);
});

test("cancellation rejects without touching prior data or invoking unselected sources", async () => {
  const original = deferred();
  const retry = deferred();
  let calls = 0;
  const sources = [
    {
      source: "alpha",
      search(_request, signal) {
        calls += 1;
        signal.addEventListener("abort", () => {});
        return calls === 1 ? original.promise : retry.promise;
      },
    },
  ];
  const request = { text: "query" };
  const initialTimer = manualTimer();
  // A completed initial search may still have a connector promise in flight.
  const timedOut = {
    found: [],
    skipped: [{ source: "alpha", reason: "timeout", message: "old" }],
  };
  const controller = new AbortController();
  const cancelTimer = manualTimer();
  const pending = recoverFirstPage(
    sources,
    request,
    { request, result: timedOut },
    ["alpha"],
    {
      timeLimitMs: 20,
      signal: controller.signal,
      startTimer: cancelTimer.startTimer,
    },
  );
  controller.abort(new Error("cancelled"));
  await assert.rejects(pending, /cancelled/);
  original.resolve({ ok: true, results: [{ id: "late" }] });
  retry.resolve({ ok: true, results: [{ id: "late-retry" }] });
  await flush();
  assert.equal(calls, 1);
  assert.deepEqual(timedOut, {
    found: [],
    skipped: [{ source: "alpha", reason: "timeout", message: "old" }],
  });
  assert.equal(initialTimer.startTimer instanceof Function, true);
});

test("late original responses do not alter a recovered outcome", async () => {
  const original = deferred();
  const calls = [];
  const source = {
    source: "alpha",
    search() {
      calls.push("alpha");
      return original.promise;
    },
  };
  const request = { text: "query" };
  const initialTimer = manualTimer();
  const initial = searchAllSources([source], request, {
    timeLimitMs: 20,
    startTimer: initialTimer.startTimer,
  });
  initialTimer.fire();
  const first = await initial;
  source.search = async () => {
    calls.push("alpha-recovery");
    return { ok: true, results: [{ id: "recovered" }] };
  };
  const recovered = await recoverFirstPage(
    [source],
    request,
    { request, result: first },
    ["alpha"],
    { timeLimitMs: 20, startTimer: manualTimer().startTimer },
  );
  original.resolve({ ok: true, results: [{ id: "late" }] });
  await flush();
  assert.deepEqual(recovered.result.found, [
    { source: "alpha", results: [{ id: "recovered" }], more: false },
  ]);
  assert.deepEqual(calls, ["alpha", "alpha-recovery"]);
});

test("an empty selection copies the result without invoking a source", async () => {
  let calls = 0;
  const request = { text: "query" };
  const result = {
    found: [{ source: "alpha", results: [], more: false }],
    skipped: [{ source: "beta", reason: "offline", message: "still down" }],
  };
  const snapshot = { request, result };
  const unchanged = await recoverFirstPage(
    [
      {
        source: "alpha",
        search: async () => {
          calls += 1;
          return { ok: true, results: [] };
        },
      },
      {
        source: "beta",
        search: async () => {
          calls += 1;
          return { ok: true, results: [] };
        },
      },
    ],
    request,
    snapshot,
    [],
    { timeLimitMs: 20 },
  );
  assert.deepEqual(unchanged.result, result);
  assert.notEqual(unchanged.result, result);
  assert.equal(calls, 0);
});
