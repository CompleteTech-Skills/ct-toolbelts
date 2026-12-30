import assert from "node:assert/strict";
import test from "node:test";
import { startSearchPageLifecycle } from "../packages/core/src/search-page-lifecycle.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function flushCompletions() {
  await new Promise((resolve) => setImmediate(resolve));
}

test("mixed source endings stop paging after the remaining source stalls", async () => {
  const calls = [];
  const stalledPage = deferred();
  const timers = [];
  let stalledSignal;
  let clearedTimers = 0;

  const sources = [
    {
      source: "short",
      search(input) {
        calls.push(["short", input.page]);
        return Promise.resolve({
          ok: true,
          results: ["short-1"],
          more: false,
        });
      },
    },
    {
      source: "two-pages",
      search(input) {
        calls.push(["two-pages", input.page]);
        return Promise.resolve({
          ok: true,
          results: [`two-${input.page}`],
          more: input.page === 1,
        });
      },
    },
    {
      source: "limited",
      search(input) {
        calls.push(["limited", input.page]);
        return Promise.resolve(
          input.page === 1
            ? { ok: true, results: ["limited-1"], more: true }
            : {
                ok: false,
                kind: "limit-reached",
                message: "synthetic limit detail",
                retryAt: 9000,
              },
        );
      },
    },
    {
      source: "keeps-advertising",
      search(input, signal) {
        calls.push(["keeps-advertising", input.page]);
        if (input.page === 1) {
          return Promise.resolve({
            ok: true,
            results: ["keeps-1"],
            more: true,
          });
        }
        if (input.page === 2) {
          return Promise.resolve({
            ok: true,
            results: ["keeps-2"],
            more: true,
          });
        }
        stalledSignal = signal;
        return stalledPage.promise;
      },
    },
  ];

  const lifecycle = await startSearchPageLifecycle(
    sources,
    { text: "synthetic query" },
    {
      timeLimitMs: 40,
      startTimer(callback, ms) {
        assert.equal(ms, 40);
        const timer = { callback, cleared: false };
        timers.push(timer);
        return () => {
          timer.cleared = true;
          clearedTimers += 1;
        };
      },
    },
  );

  const first = lifecycle.snapshot();
  assert.equal(first.round, 1);
  assert.equal(first.hasMore, true);
  assert.deepEqual(first.found, [
    { source: "short", results: ["short-1"], more: false },
    { source: "two-pages", results: ["two-1"], more: true },
    { source: "limited", results: ["limited-1"], more: true },
    { source: "keeps-advertising", results: ["keeps-1"], more: true },
  ]);
  assert.deepEqual(first.skipped, []);

  const second = await lifecycle.next();
  assert.equal(second.round, 2);
  assert.equal(second.hasMore, true);
  assert.deepEqual(second.found, [
    { source: "short", results: ["short-1"], more: false },
    { source: "two-pages", results: ["two-1", "two-2"], more: false },
    { source: "limited", results: ["limited-1"], more: false },
    {
      source: "keeps-advertising",
      results: ["keeps-1", "keeps-2"],
      more: true,
    },
  ]);
  assert.deepEqual(second.skipped, [
    {
      source: "limited",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 9000,
    },
  ]);

  const beforeDelayedCompletion = lifecycle.snapshot();
  const thirdPending = lifecycle.next();
  assert.deepEqual(lifecycle.snapshot(), beforeDelayedCompletion);
  assert.deepEqual(calls, [
    ["short", 1],
    ["two-pages", 1],
    ["limited", 1],
    ["keeps-advertising", 1],
    ["two-pages", 2],
    ["limited", 2],
    ["keeps-advertising", 2],
    ["keeps-advertising", 3],
  ]);

  await flushCompletions();
  assert.equal(timers.length, 3);
  assert.equal(timers[2].cleared, false);
  timers[2].callback();
  const third = await thirdPending;

  assert.equal(stalledSignal.aborted, true);
  assert.equal(timers[2].cleared, true);
  assert.deepEqual(third, {
    found: [
      { source: "short", results: ["short-1"], more: false },
      { source: "two-pages", results: ["two-1", "two-2"], more: false },
      { source: "limited", results: ["limited-1"], more: false },
      {
        source: "keeps-advertising",
        results: ["keeps-1", "keeps-2"],
        more: false,
      },
    ],
    skipped: [
      {
        source: "limited",
        reason: "limit-reached",
        message: "Source rate limit reached.",
        retryAt: 9000,
      },
      {
        source: "keeps-advertising",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ],
    progress: [
      {
        source: "short",
        page: 1,
        results: ["short-1"],
        more: false,
      },
      {
        source: "two-pages",
        page: 2,
        results: ["two-1", "two-2"],
        more: false,
      },
      {
        source: "limited",
        page: 1,
        results: ["limited-1"],
        more: false,
      },
      {
        source: "keeps-advertising",
        page: 2,
        results: ["keeps-1", "keeps-2"],
        more: false,
      },
    ],
    hasMore: false,
    round: 3,
  });
  assert.notDeepEqual(third, beforeDelayedCompletion);
  assert.equal(lifecycle.hasMore, false);

  assert.deepEqual(await lifecycle.next(), third);
  assert.deepEqual(calls, [
    ["short", 1],
    ["two-pages", 1],
    ["limited", 1],
    ["keeps-advertising", 1],
    ["two-pages", 2],
    ["limited", 2],
    ["keeps-advertising", 2],
    ["keeps-advertising", 3],
  ]);

  stalledPage.resolve({ ok: true, results: ["too-late"], more: true });
  await flushCompletions();
  assert.deepEqual(lifecycle.snapshot(), third);
  assert.equal(clearedTimers, 3);
});
