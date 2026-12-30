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

function source(name, answer) {
  return { source: name, search: async () => answer };
}

test("runs every source and collects successes and a reported failure", async () => {
  let calls = 0;
  const sources = [
    ...Array.from({ length: 4 }, (_, index) =>
      source(`ok-${index}`, { ok: true, results: [index] }),
    ),
    source("limited", {
      ok: false,
      kind: "limit-reached",
      message: "Try later",
      retryAt: 123,
    }),
  ].map((item) => ({
    ...item,
    search: (...args) => {
      calls += 1;
      return item.search(...args);
    },
  }));

  const result = await searchAllSources(sources, "query", {
    timeLimitMs: 1000,
  });
  assert.equal(calls, 5);
  assert.deepEqual(result.found, [
    { source: "ok-0", results: [0], more: false },
    { source: "ok-1", results: [1], more: false },
    { source: "ok-2", results: [2], more: false },
    { source: "ok-3", results: [3], more: false },
  ]);
  assert.deepEqual(result.skipped, [
    {
      source: "limited",
      reason: "limit-reached",
      message: "Try later",
      retryAt: 123,
    },
  ]);
});

test("times out a stalled source, aborts it, and clears the shared timer", async () => {
  const stalled = deferred();
  let timerCallback;
  let timerCleared = false;
  let sourceSignal;
  const resultPromise = searchAllSources(
    [
      source("fast", { ok: true, results: ["ready"], more: true }),
      {
        source: "stalled",
        search(_input, signal) {
          sourceSignal = signal;
          return stalled.promise;
        },
      },
    ],
    null,
    {
      timeLimitMs: 10,
      startTimer(callback, ms) {
        assert.equal(ms, 10);
        timerCallback = callback;
        return () => {
          timerCleared = true;
        };
      },
    },
  );

  await Promise.resolve();
  timerCallback();
  assert.equal(sourceSignal.aborted, true);
  assert.deepEqual(await resultPromise, {
    found: [{ source: "fast", results: ["ready"], more: true }],
    skipped: [
      {
        source: "stalled",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ],
  });
  assert.equal(timerCleared, true);
});

test("ignores late answers and handles late rejections", async () => {
  const lateAnswer = deferred();
  const lateRejection = deferred();
  let callback;
  const resultPromise = searchAllSources(
    [
      { source: "answer", search: () => lateAnswer.promise },
      { source: "reject", search: () => lateRejection.promise },
    ],
    undefined,
    { timeLimitMs: 1, startTimer: (cb) => ((callback = cb), () => {}) },
  );
  callback();
  const result = await resultPromise;
  lateAnswer.resolve({ ok: true, results: ["late"] });
  lateRejection.reject(new Error("private thrown text"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(result.found, []);
  assert.deepEqual(
    result.skipped.map(({ source: name, reason }) => [name, reason]),
    [
      ["answer", "timeout"],
      ["reject", "timeout"],
    ],
  );
});

test("turns a synchronous throw into a fixed error result", async () => {
  const result = await searchAllSources(
    [
      {
        source: "throws",
        search() {
          throw new Error("do not expose this");
        },
      },
    ],
    "x",
    { timeLimitMs: 100 },
  );
  assert.deepEqual(result.skipped, [
    { source: "throws", reason: "error", message: "Source search failed." },
  ]);
});

test("keeps source order regardless of completion order and retains empty success", async () => {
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
  second.resolve({ ok: true, results: [] });
  first.resolve({ ok: true, results: ["one"] });
  const result = await resultPromise;
  assert.deepEqual(result.found, [
    { source: "first", results: ["one"], more: false },
    { source: "second", results: [], more: false },
  ]);
});

test("returns only failures and marks malformed responses", async () => {
  const result = await searchAllSources(
    [
      source("offline", {
        ok: false,
        kind: "offline",
        message: "Unavailable",
      }),
      source("malformed", { ok: true, results: "not an array" }),
    ],
    "q",
    { timeLimitMs: 1000 },
  );
  assert.deepEqual(result.found, []);
  assert.deepEqual(result.skipped, [
    { source: "offline", reason: "offline", message: "Unavailable" },
    {
      source: "malformed",
      reason: "bad-response",
      message: "Source returned an invalid response.",
    },
  ]);
});

test("caller abort aborts pending sources and rejects with the signal reason", async () => {
  const controller = new AbortController();
  const pending = deferred();
  let sourceSignal;
  const reason = new Error("cancelled by caller");
  const resultPromise = searchAllSources(
    [
      {
        source: "pending",
        search(_input, signal) {
          sourceSignal = signal;
          return pending.promise;
        },
      },
    ],
    null,
    { timeLimitMs: 1000, signal: controller.signal },
  );
  controller.abort(reason);
  await assert.rejects(resultPromise, (error) => error === reason);
  assert.equal(sourceSignal.aborted, true);
  pending.reject(new Error("late rejection"));
});

test("validates limits and duplicate source names, and accepts an empty source list", async () => {
  for (const timeLimitMs of [0, -1, Infinity, NaN]) {
    assert.throws(
      () => searchAllSources([], null, { timeLimitMs }),
      RangeError,
    );
  }
  assert.throws(
    () =>
      searchAllSources(
        [source("same", { ok: true, results: [] }), source("same", {})],
        null,
        { timeLimitMs: 1 },
      ),
    RangeError,
  );
  assert.deepEqual(await searchAllSources([], null, { timeLimitMs: 1 }), {
    found: [],
    skipped: [],
  });
});
