import test from "node:test";
import assert from "node:assert/strict";
import { startSearchPageLifecycle } from "../packages/core/src/search-page-lifecycle.ts";
import { compareLostSourcePages } from "../packages/core/src/parallel-deadline-lost-pages.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("initializes from page 1, advances uneven source lengths only, and stops when exhausted", async () => {
  const calls = [];
  const pages = {
    alpha: [
      { ok: true, results: ["a1"], more: true },
      { ok: true, results: ["a2"], more: true },
      { ok: true, results: ["a3"], more: false },
    ],
    beta: [{ ok: true, results: ["b1"], more: false }],
    gamma: [
      { ok: true, results: ["g1"], more: true },
      { ok: true, results: ["g2"], more: false },
    ],
  };
  const sources = Object.entries(pages).map(([source, answers]) => ({
    source,
    async search(input) {
      calls.push([source, input.text, input.page]);
      return (
        answers[input.page - 1] ?? {
          ok: false,
          kind: "bad-response",
          message: "unexpected extra page",
        }
      );
    },
  }));

  const input = { text: "query", page: 99 };
  const lifecycle = await startSearchPageLifecycle(sources, input, {
    timeLimitMs: 100,
  });
  input.text = "mutated";

  const first = lifecycle.snapshot();
  assert.equal(first.round, 1);
  assert.equal(first.hasMore, true);
  assert.equal(lifecycle.hasMore, true);
  assert.deepEqual(first.found, [
    { source: "alpha", results: ["a1"], more: true },
    { source: "beta", results: ["b1"], more: false },
    { source: "gamma", results: ["g1"], more: true },
  ]);
  assert.deepEqual(first.skipped, []);
  assert.deepEqual(
    first.progress.map(({ source, page, more }) => [source, page, more]),
    [
      ["alpha", 1, true],
      ["beta", 1, false],
      ["gamma", 1, true],
    ],
  );

  // Mutating the returned snapshot must not affect internal state.
  first.found[0].results.push("mutated");
  assert.deepEqual(lifecycle.snapshot().found[0].results, ["a1"]);

  const second = await lifecycle.next();
  assert.equal(second.round, 2);
  assert.equal(second.hasMore, true);
  assert.deepEqual(second.found, [
    { source: "alpha", results: ["a1", "a2"], more: true },
    { source: "beta", results: ["b1"], more: false },
    { source: "gamma", results: ["g1", "g2"], more: false },
  ]);

  const third = await lifecycle.next();
  assert.equal(third.round, 3);
  assert.equal(third.hasMore, false);
  assert.equal(lifecycle.hasMore, false);
  assert.deepEqual(third.found, [
    { source: "alpha", results: ["a1", "a2", "a3"], more: false },
    { source: "beta", results: ["b1"], more: false },
    { source: "gamma", results: ["g1", "g2"], more: false },
  ]);

  // Exhausted next() makes no further source calls and keeps round stable.
  const exhausted = await lifecycle.next();
  assert.equal(exhausted.round, 3);
  assert.equal(exhausted.hasMore, false);
  assert.deepEqual(exhausted.found, third.found);

  assert.deepEqual(calls, [
    ["alpha", "query", 1],
    ["beta", "query", 1],
    ["gamma", "query", 1],
    ["alpha", "query", 2],
    ["gamma", "query", 2],
    ["alpha", "query", 3],
  ]);
});

test("copies result objects and nested fields out of snapshots and into later pages", async () => {
  const sources = [
    {
      source: "alpha",
      async search(input) {
        return {
          ok: true,
          results: [
            {
              name: input.page === 1 ? "a1" : "a2",
              scores: [input.page],
              tags: { values: ["original"] },
            },
          ],
          more: input.page === 1,
        };
      },
    },
  ];
  const lifecycle = await startSearchPageLifecycle(
    sources,
    { text: "q" },
    { timeLimitMs: 100 },
  );

  const first = lifecycle.snapshot();
  first.found[0].results[0].name = "changed";
  first.found[0].results[0].scores.push(99);
  first.found[0].results[0].tags.values[0] = "changed";
  first.progress[0].results[0].name = "also changed";
  first.progress[0].results[0].scores.push(100);

  assert.deepEqual(lifecycle.snapshot().found, [
    {
      source: "alpha",
      results: [{ name: "a1", scores: [1], tags: { values: ["original"] } }],
      more: true,
    },
  ]);

  const second = await lifecycle.next();
  assert.deepEqual(second.found, [
    {
      source: "alpha",
      results: [
        { name: "a1", scores: [1], tags: { values: ["original"] } },
        { name: "a2", scores: [2], tags: { values: ["original"] } },
      ],
      more: false,
    },
  ]);
});

test("preserves named initial failures and never requests them on next pages", async () => {
  const calls = [];
  const sources = [
    {
      source: "working",
      async search(input) {
        calls.push(["working", input.page]);
        return input.page === 1
          ? { ok: true, results: ["w1"], more: true }
          : { ok: true, results: ["w2"], more: false };
      },
    },
    {
      source: "offline-src",
      async search(input) {
        calls.push(["offline-src", input.page]);
        return {
          ok: false,
          kind: "offline",
          message: "raw connector error",
        };
      },
    },
    {
      source: "limited-src",
      async search(input) {
        calls.push(["limited-src", input.page]);
        return {
          ok: false,
          kind: "limit-reached",
          message: "slow down",
          retryAt: 4200,
        };
      },
    },
    {
      source: "throwing-src",
      search(input) {
        calls.push(["throwing-src", input.page]);
        throw new Error("boom");
      },
    },
  ];

  const lifecycle = await startSearchPageLifecycle(
    sources,
    { text: "tools" },
    { timeLimitMs: 100 },
  );
  const first = lifecycle.snapshot();
  assert.deepEqual(first.found, [
    { source: "working", results: ["w1"], more: true },
  ]);
  assert.deepEqual(first.skipped, [
    {
      source: "offline-src",
      reason: "offline",
      message: "Source is offline.",
    },
    {
      source: "limited-src",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 4200,
    },
    {
      source: "throwing-src",
      reason: "error",
      message: "Source search failed.",
    },
  ]);

  const second = await lifecycle.next();
  assert.deepEqual(second.found, [
    { source: "working", results: ["w1", "w2"], more: false },
  ]);
  assert.deepEqual(second.skipped, first.skipped);
  assert.equal(second.hasMore, false);
  assert.deepEqual(calls, [
    ["working", 1],
    ["offline-src", 1],
    ["limited-src", 1],
    ["throwing-src", 1],
    ["working", 2],
  ]);
});

test("keeps a stable snapshot while pending and coalesces concurrent next calls", async () => {
  const page2 = deferred();
  const pageCalls = [];
  const sources = [
    {
      source: "alpha",
      search(input) {
        pageCalls.push(input.page);
        if (input.page === 1) {
          return Promise.resolve({ ok: true, results: ["a1"], more: true });
        }
        if (input.page === 2) {
          return page2.promise;
        }
        return Promise.resolve({ ok: true, results: ["a3"], more: false });
      },
    },
  ];

  const lifecycle = await startSearchPageLifecycle(
    sources,
    { text: "q" },
    { timeLimitMs: 100 },
  );
  const before = lifecycle.snapshot();

  const reqA = lifecycle.next();
  const reqB = lifecycle.next();

  // While pending, snapshot must remain at round 1.
  assert.deepEqual(lifecycle.snapshot(), before);
  assert.deepEqual(pageCalls, [1, 2]);

  page2.resolve({ ok: true, results: ["a2"], more: true });
  const [resA, resB] = await Promise.all([reqA, reqB]);

  assert.equal(resA.round, 2);
  assert.deepEqual(resA, resB);
  assert.deepEqual(lifecycle.snapshot(), resA);
  assert.deepEqual(pageCalls, [1, 2]);

  const res3 = await lifecycle.next();
  assert.equal(res3.round, 3);
  assert.equal(res3.hasMore, false);
  assert.deepEqual(res3.found, [
    { source: "alpha", results: ["a1", "a2", "a3"], more: false },
  ]);
  assert.deepEqual(pageCalls, [1, 2, 3]);
});

test("retains the last successful pagination advertisement across lifecycle rounds", async () => {
  const sources = [
    {
      source: "failed",
      async search(input) {
        return input.page === 1
          ? { ok: true, results: ["f1"], more: true }
          : { ok: false, kind: "offline", message: "unavailable" };
      },
    },
    {
      source: "continuing",
      async search(input) {
        return {
          ok: true,
          results: [`c${input.page}`],
          more: input.page < 3,
        };
      },
    },
  ];
  const lifecycle = await startSearchPageLifecycle(
    sources,
    { text: "query" },
    { timeLimitMs: 100 },
  );
  const first = lifecycle.snapshot();
  const second = await lifecycle.next();
  const third = await lifecycle.next();

  assert.equal(
    compareLostSourcePages(
      second,
      third,
      lifecycle.lastSuccessfulMoreBySource(),
    ).skipped[0].moreAdvertised,
    true,
  );
  assert.deepEqual(second.progress[0], {
    source: "failed",
    page: 1,
    results: ["f1"],
    more: false,
  });
  assert.deepEqual(Object.keys(second).sort(), [
    "found",
    "hasMore",
    "progress",
    "round",
    "skipped",
  ]);
  assert.equal(lifecycle.lastSuccessfulMoreBySource().failed, true);
  assert.equal(
    compareLostSourcePages(
      first,
      second,
      lifecycle.lastSuccessfulMoreBySource(),
    ).skipped[0].moreAdvertised,
    true,
  );
});

test("handles timeout followed by a late answer using controllable timers", async () => {
  const late = deferred();
  let nextTimer;
  let timerCleared = false;
  let page2Signal;

  const sources = [
    {
      source: "fast",
      async search(input) {
        return input.page === 1
          ? { ok: true, results: ["f1"], more: true }
          : { ok: true, results: ["f2"], more: false };
      },
    },
    {
      source: "slow",
      search(input, signal) {
        if (input.page === 1) {
          return Promise.resolve({ ok: true, results: ["s1"], more: true });
        }
        page2Signal = signal;
        return late.promise;
      },
    },
  ];

  const lifecycle = await startSearchPageLifecycle(
    sources,
    { text: "q" },
    {
      timeLimitMs: 25,
      startTimer(callback, ms) {
        assert.equal(ms, 25);
        nextTimer = callback;
        return () => {
          timerCleared = true;
        };
      },
    },
  );
  assert.equal(timerCleared, true);

  timerCleared = false;
  const pending = lifecycle.next();
  // Snapshot stays on round 1 while page 2 is pending.
  assert.equal(lifecycle.snapshot().round, 1);

  await Promise.resolve();
  nextTimer();
  const afterTimeout = await pending;

  assert.equal(page2Signal.aborted, true);
  assert.equal(timerCleared, true);
  assert.equal(afterTimeout.round, 2);
  assert.equal(afterTimeout.hasMore, false);
  assert.deepEqual(afterTimeout.found, [
    { source: "fast", results: ["f1", "f2"], more: false },
    { source: "slow", results: ["s1"], more: false },
  ]);
  assert.deepEqual(afterTimeout.skipped, [
    {
      source: "slow",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);

  // Late answer must be ignored and must not alter the snapshot.
  late.resolve({ ok: true, results: ["too-late"], more: true });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(lifecycle.snapshot(), afterTimeout);
});

test("cancelled next request aborts active work and does not replace the prior snapshot", async () => {
  const firstAttempt = deferred();
  let attempt = 0;
  let abortedSignal;

  const sources = [
    {
      source: "alpha",
      search(input, signal) {
        if (input.page === 1) {
          return Promise.resolve({ ok: true, results: ["a1"], more: true });
        }
        attempt += 1;
        if (attempt === 1) {
          abortedSignal = signal;
          return firstAttempt.promise;
        }
        return Promise.resolve({ ok: true, results: ["a2"], more: false });
      },
    },
  ];

  const lifecycle = await startSearchPageLifecycle(
    sources,
    { text: "q" },
    { timeLimitMs: 100 },
  );
  const prior = lifecycle.snapshot();

  const controller = new AbortController();
  const reason = new Error("user cancelled");
  const cancelled = lifecycle.next({ signal: controller.signal });
  controller.abort(reason);

  await assert.rejects(cancelled, (error) => error === reason);
  assert.equal(abortedSignal.aborted, true);
  assert.deepEqual(lifecycle.snapshot(), prior);
  assert.equal(lifecycle.hasMore, true);

  // Late resolution of the cancelled attempt must not overwrite the snapshot.
  firstAttempt.resolve({ ok: true, results: ["stale"], more: false });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(lifecycle.snapshot(), prior);

  // A subsequent retry succeeds from the prior position.
  const retried = await lifecycle.next();
  assert.equal(retried.round, 2);
  assert.equal(retried.hasMore, false);
  assert.deepEqual(retried.found, [
    { source: "alpha", results: ["a1", "a2"], more: false },
  ]);
});

test("already-aborted signal on next rejects without starting work or replacing snapshot", async () => {
  const calls = [];
  const lifecycle = await startSearchPageLifecycle(
    [
      {
        source: "alpha",
        async search(input) {
          calls.push(input.page);
          return { ok: true, results: ["a1"], more: true };
        },
      },
    ],
    { text: "q" },
    { timeLimitMs: 100 },
  );
  const prior = lifecycle.snapshot();
  const controller = new AbortController();
  const reason = new Error("already stopped");
  controller.abort(reason);

  await assert.rejects(
    lifecycle.next({ signal: controller.signal }),
    (error) => error === reason,
  );
  assert.deepEqual(calls, [1]);
  assert.deepEqual(lifecycle.snapshot(), prior);
});

test("preserves existing timeLimitMs validation semantics", async () => {
  for (const timeLimitMs of [0, -1, Infinity, NaN, 2147483648]) {
    await assert.rejects(
      startSearchPageLifecycle([], { text: "q" }, { timeLimitMs }),
      RangeError,
    );
  }

  const lifecycle = await startSearchPageLifecycle(
    [],
    { text: "q" },
    { timeLimitMs: 100 },
  );
  assert.equal(lifecycle.hasMore, false);
  for (const timeLimitMs of [0, -1, Infinity, NaN, 2147483648]) {
    assert.throws(() => lifecycle.next({ timeLimitMs }), RangeError);
  }
});

test("handles empty sources and all-failing initial search as exhausted", async () => {
  const empty = await startSearchPageLifecycle(
    [],
    { text: "q" },
    { timeLimitMs: 50 },
  );
  assert.deepEqual(empty.snapshot(), {
    found: [],
    skipped: [],
    progress: [],
    hasMore: false,
    round: 1,
  });

  const failed = await startSearchPageLifecycle(
    [
      {
        source: "broken",
        async search() {
          return {
            ok: false,
            kind: "not-installed",
            message: "missing",
          };
        },
      },
    ],
    { text: "q" },
    { timeLimitMs: 50 },
  );
  assert.equal(failed.hasMore, false);
  assert.deepEqual(failed.snapshot().found, []);
  assert.deepEqual(failed.snapshot().skipped, [
    {
      source: "broken",
      reason: "not-installed",
      message: "Source is not installed.",
    },
  ]);
});
