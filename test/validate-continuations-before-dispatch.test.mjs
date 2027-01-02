import test from "node:test";
import assert from "node:assert/strict";
import { continueSourcePages } from "../packages/core/src/source-page-continuation.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("rejects duplicate source names with zero dispatch and succeeds after correcting the roster", async () => {
  const calls = [];
  let timersStarted = 0;

  const alphaFirst = {
    source: "alpha",
    async search(input) {
      calls.push(["alpha-1", input.text, input.page]);
      return { ok: true, results: ["a2"], more: false };
    },
  };
  const alphaDuplicate = {
    source: "alpha",
    async search(input) {
      calls.push(["alpha-2", input.text, input.page]);
      return { ok: true, results: ["wrong-a2"], more: false };
    },
  };
  const beta = {
    source: "beta",
    async search(input) {
      calls.push(["beta", input.text, input.page]);
      return { ok: true, results: ["b3"], more: true };
    },
  };

  const state = {
    progress: [
      { source: "alpha", page: 1, results: ["a1"], more: true },
      { source: "beta", page: 2, results: ["b1", "b2"], more: true },
    ],
    skipped: [],
  };

  await assert.rejects(
    continueSourcePages(
      [alphaFirst, beta, alphaDuplicate],
      { text: "tools" },
      state,
      {
        timeLimitMs: 100,
        startTimer() {
          timersStarted += 1;
          return () => {};
        },
      },
    ),
    (error) => error instanceof RangeError && /unique/i.test(error.message),
  );

  assert.deepEqual(calls, []);
  assert.equal(timersStarted, 0);
  assert.deepEqual(state.progress, [
    { source: "alpha", page: 1, results: ["a1"], more: true },
    { source: "beta", page: 2, results: ["b1", "b2"], more: true },
  ]);
  assert.deepEqual(state.skipped, []);

  // Retry after correcting the roster: no duplicate entry.
  const result = await continueSourcePages(
    [alphaFirst, beta],
    { text: "tools" },
    state,
    {
      timeLimitMs: 100,
      startTimer() {
        timersStarted += 1;
        return () => {};
      },
    },
  );

  assert.equal(timersStarted, 1);
  assert.deepEqual(calls, [
    ["alpha-1", "tools", 2],
    ["beta", "tools", 3],
  ]);
  assert.deepEqual(
    result.progress.map(({ source, page, more }) => [source, page, more]),
    [
      ["alpha", 2, false],
      ["beta", 3, true],
    ],
  );
  assert.deepEqual(result.found, [
    { source: "alpha", results: ["a1", "a2"], more: false },
    { source: "beta", results: ["b1", "b2", "b3"], more: true },
  ]);
  assert.deepEqual(result.skipped, []);
});

test("rejects duplicate source names even when duplicate is exhausted or already skipped", async () => {
  const calls = [];
  const makeSource = (source, id) => ({
    source,
    async search(input) {
      calls.push([id, input.page]);
      return { ok: true, results: [id], more: false };
    },
  });

  await assert.rejects(
    continueSourcePages(
      [
        makeSource("alpha", "a-1"),
        makeSource("done", "d-1"),
        makeSource("done", "d-2"),
      ],
      { text: "q" },
      {
        progress: [
          { source: "alpha", page: 1, results: ["a0"], more: true },
          { source: "done", page: 4, results: ["d0"], more: false },
        ],
        skipped: [],
      },
      { timeLimitMs: 50 },
    ),
    (error) => error instanceof RangeError && /unique/i.test(error.message),
  );
  assert.deepEqual(calls, []);

  await assert.rejects(
    continueSourcePages(
      [
        makeSource("alpha", "a-1"),
        makeSource("offline", "o-1"),
        makeSource("offline", "o-2"),
      ],
      { text: "q" },
      {
        progress: [
          { source: "alpha", page: 1, results: ["a0"], more: true },
          { source: "offline", page: 2, results: ["o0"], more: true },
        ],
        skipped: [
          {
            source: "offline",
            reason: "offline",
            message: "Source is offline.",
          },
        ],
      },
      { timeLimitMs: 50 },
    ),
    (error) => error instanceof RangeError && /unique/i.test(error.message),
  );
  assert.deepEqual(calls, []);
});

test("rejects next page beyond safe integer range before dispatching any sibling", async () => {
  const calls = [];
  let timersStarted = 0;

  const sources = [
    {
      source: "valid",
      async search(input) {
        calls.push(["valid", input.page]);
        return { ok: true, results: ["v2"], more: false };
      },
    },
    {
      source: "overflow",
      async search(input) {
        calls.push(["overflow", input.page]);
        return { ok: true, results: ["o-next"], more: false };
      },
    },
  ];

  await assert.rejects(
    continueSourcePages(
      sources,
      { text: "q" },
      {
        progress: [
          { source: "valid", page: 1, results: ["v1"], more: true },
          {
            source: "overflow",
            page: Number.MAX_SAFE_INTEGER,
            results: ["o-last"],
            more: true,
          },
        ],
        skipped: [],
      },
      {
        timeLimitMs: 100,
        startTimer() {
          timersStarted += 1;
          return () => {};
        },
      },
    ),
    (error) =>
      error instanceof RangeError && /safe integer/i.test(error.message),
  );

  assert.deepEqual(calls, []);
  assert.equal(timersStarted, 0);
});

test("leaves exhausted and already skipped sources at MAX_SAFE_INTEGER alone", async () => {
  const calls = [];
  const sources = [
    {
      source: "active",
      async search(input) {
        calls.push(["active", input.page]);
        return { ok: true, results: ["a2"], more: false };
      },
    },
    {
      source: "exhausted",
      async search(input) {
        calls.push(["exhausted", input.page]);
        return { ok: true, results: ["unexpected"], more: false };
      },
    },
    {
      source: "skipped-before",
      async search(input) {
        calls.push(["skipped-before", input.page]);
        return { ok: true, results: ["unexpected"], more: false };
      },
    },
  ];

  const result = await continueSourcePages(
    sources,
    { text: "q" },
    {
      progress: [
        { source: "active", page: 2, results: ["a1"], more: true },
        {
          source: "exhausted",
          page: Number.MAX_SAFE_INTEGER,
          results: ["e1"],
          more: false,
        },
        {
          source: "skipped-before",
          page: Number.MAX_SAFE_INTEGER,
          results: ["s1"],
          more: true,
        },
      ],
      skipped: [
        {
          source: "skipped-before",
          reason: "sign-in-needed",
          message: "Source requires sign-in.",
        },
      ],
      lastSuccessfulMoreBySource: {
        "skipped-before": true,
      },
    },
    { timeLimitMs: 100 },
  );

  assert.deepEqual(calls, [["active", 3]]);
  assert.deepEqual(
    result.progress.map(({ source, page, more }) => [source, page, more]),
    [
      ["active", 3, false],
      ["exhausted", Number.MAX_SAFE_INTEGER, false],
      ["skipped-before", Number.MAX_SAFE_INTEGER, true],
    ],
  );
  assert.deepEqual(result.found, [
    { source: "active", results: ["a1", "a2"], more: false },
    { source: "exhausted", results: ["e1"], more: false },
    { source: "skipped-before", results: ["s1"], more: true },
  ]);
  assert.deepEqual(result.skipped, [
    {
      source: "skipped-before",
      reason: "sign-in-needed",
      message: "Source requires sign-in.",
    },
  ]);
  assert.deepEqual(result.lastSuccessfulMoreBySource, {
    "skipped-before": true,
  });
});

test("preserves earlier results, skip reasons, previous pagination flags, and order on timeout, late reply, and uneven pages", async () => {
  const fastPage = deferred();
  const slowPage = deferred();
  const calls = [];
  let slowSignal;
  let fireTimer;

  const sources = [
    {
      source: "fast",
      search(input) {
        calls.push(["fast", input.page]);
        return fastPage.promise;
      },
    },
    {
      source: "slow",
      search(input, signal) {
        calls.push(["slow", input.page]);
        slowSignal = signal;
        return slowPage.promise;
      },
    },
    {
      source: "done",
      async search(input) {
        calls.push(["done", input.page]);
        return { ok: true, results: ["should-not-run"], more: false };
      },
    },
  ];

  const state = {
    progress: [
      { source: "fast", page: 3, results: ["f1", "f2", "f3"], more: true },
      { source: "slow", page: 1, results: ["s1"], more: true },
      { source: "done", page: 5, results: ["d1"], more: false },
    ],
    skipped: [
      {
        source: "prior-offline",
        reason: "offline",
        message: "Source is offline.",
      },
    ],
    lastSuccessfulMoreBySource: {
      "prior-offline": true,
    },
  };

  const pending = continueSourcePages(sources, { text: "query" }, state, {
    timeLimitMs: 10,
    startTimer(callback) {
      fireTimer = callback;
      return () => {};
    },
  });

  fastPage.resolve({ ok: true, results: ["f4"], more: true });
  await new Promise((resolve) => setImmediate(resolve));
  fireTimer();

  const result = await pending;
  assert.equal(slowSignal.aborted, true);
  assert.deepEqual(calls, [
    ["fast", 4],
    ["slow", 2],
  ]);

  assert.deepEqual(
    result.progress.map(({ source, page, more }) => [source, page, more]),
    [
      ["fast", 4, true],
      ["slow", 1, false],
      ["done", 5, false],
    ],
  );
  assert.deepEqual(result.found, [
    { source: "fast", results: ["f1", "f2", "f3", "f4"], more: true },
    { source: "slow", results: ["s1"], more: false },
    { source: "done", results: ["d1"], more: false },
  ]);
  assert.deepEqual(result.skipped, [
    {
      source: "prior-offline",
      reason: "offline",
      message: "Source is offline.",
    },
    {
      source: "slow",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assert.deepEqual(result.lastSuccessfulMoreBySource, {
    "prior-offline": true,
    slow: true,
  });

  // Late reply for timed-out source must not mutate settled results.
  slowPage.resolve({ ok: true, results: ["late-s2"], more: true });
  await Promise.resolve();
  assert.deepEqual(result.found[1], {
    source: "slow",
    results: ["s1"],
    more: false,
  });
  assert.deepEqual(result.progress[1], {
    source: "slow",
    page: 1,
    results: ["s1"],
    more: false,
  });
});

test("caller cancellation aborts active requests and rejects", async () => {
  const controller = new AbortController();
  const pendingSearch = deferred();
  const cancelReason = new Error("caller cancelled");
  let sourceSignal;

  const pending = continueSourcePages(
    [
      {
        source: "active",
        search(_input, signal) {
          sourceSignal = signal;
          return pendingSearch.promise;
        },
      },
    ],
    { text: "query" },
    {
      progress: [{ source: "active", page: 2, results: ["a1"], more: true }],
      skipped: [],
    },
    {
      timeLimitMs: 50,
      signal: controller.signal,
      startTimer() {
        return () => {};
      },
    },
  );

  controller.abort(cancelReason);
  await assert.rejects(pending, (error) => error === cancelReason);
  assert.equal(sourceSignal.aborted, true);
  pendingSearch.resolve({ ok: true, results: ["late"], more: false });
});
