import assert from "node:assert/strict";
import test from "node:test";
import { selectParallelPageRetries } from "../packages/core/src/parallel-page-retry-selection.ts";
import { retrySkippedSources } from "../packages/core/src/parallel-search-progressive-retry.ts";
import { startSearchPageLifecycle } from "../packages/core/src/search-page-lifecycle.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function manualClock() {
  const timers = [];
  return {
    timers,
    startTimer(callback, ms) {
      const timer = { callback, ms, cleared: false };
      timers.push(timer);
      return () => {
        timer.cleared = true;
      };
    },
    advance(index) {
      const timer = timers[index];
      assert.ok(timer);
      timer.callback();
    },
  };
}

async function flushMicrotasks() {
  for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
}

test("retry after an empty continuation timeout retains completed pages", async () => {
  const stalledOriginal = deferred();
  const clock = manualClock();
  const calls = [];
  let slowPageThreeCalls = 0;
  const sources = [
    {
      source: "empty",
      search(input) {
        calls.push(`empty:${input.page}`);
        if (input.page <= 2) {
          return Promise.resolve({ ok: true, results: [], more: true });
        }
        if (input.page === 3) {
          return Promise.resolve({ ok: true, results: [], more: false });
        }
        assert.fail(`unexpected empty page ${input.page}`);
      },
    },
    {
      source: "finished",
      search(input) {
        calls.push(`finished:${input.page}`);
        assert.equal(input.page, 1);
        return Promise.resolve({
          ok: true,
          results: ["finished-result"],
          more: false,
        });
      },
    },
    {
      source: "slow",
      search(input) {
        calls.push(`slow:${input.page}`);
        if (input.page === 1) {
          return Promise.resolve({
            ok: true,
            results: ["slow-one"],
            more: true,
          });
        }
        if (input.page === 2) {
          return Promise.resolve({
            ok: true,
            results: ["slow-two"],
            more: true,
          });
        }
        if (input.page === 3) {
          slowPageThreeCalls += 1;
          if (slowPageThreeCalls === 1) return stalledOriginal.promise;
          return Promise.resolve({
            ok: true,
            results: ["slow-retry-three"],
            more: false,
          });
        }
        assert.fail(`unexpected slow page ${input.page}`);
      },
    },
  ];

  const lifecycle = await startSearchPageLifecycle(
    sources,
    { text: "offline query" },
    { timeLimitMs: 40, startTimer: clock.startTimer },
  );
  assert.deepEqual(lifecycle.snapshot().progress, [
    { source: "empty", page: 1, results: [], more: true },
    { source: "finished", page: 1, results: ["finished-result"], more: false },
    { source: "slow", page: 1, results: ["slow-one"], more: true },
  ]);

  const secondPage = await lifecycle.next();
  assert.deepEqual(secondPage.progress, [
    { source: "empty", page: 2, results: [], more: true },
    { source: "finished", page: 1, results: ["finished-result"], more: false },
    { source: "slow", page: 2, results: ["slow-one", "slow-two"], more: true },
  ]);
  assert.deepEqual(secondPage.skipped, []);

  const pendingThirdPage = lifecycle.next();
  await flushMicrotasks();
  assert.equal(clock.timers[2].ms, 40);
  clock.advance(2);
  const timedOut = await pendingThirdPage;
  assert.deepEqual(timedOut.skipped, [
    {
      source: "slow",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assert.deepEqual(timedOut.progress, [
    { source: "empty", page: 3, results: [], more: false },
    { source: "finished", page: 1, results: ["finished-result"], more: false },
    { source: "slow", page: 2, results: ["slow-one", "slow-two"], more: false },
  ]);
  assert.equal(timedOut.hasMore, false);

  const selection = selectParallelPageRetries(
    sources,
    [{ source: "slow", input: { text: "offline query", page: 3 } }],
    {
      found: [{ source: "empty", results: [], more: false }],
      skipped: timedOut.skipped,
    },
    1234,
  );
  assert.deepEqual(
    selection.requests.map(({ source, input }) => [source.source, input.page]),
    [["slow", 3]],
  );
  assert.deepEqual(selection.unavailable, []);

  const retried = await retrySkippedSources(
    sources,
    { text: "offline query", page: 3 },
    {
      found: timedOut.found.filter(({ source }) => source !== "slow"),
      skipped: timedOut.skipped,
    },
    selection.requests.map(({ source }) => source.source),
    { timeLimitMs: 40, startTimer: clock.startTimer },
  );
  assert.deepEqual(retried, {
    found: [
      { source: "empty", results: [], more: false },
      { source: "finished", results: ["finished-result"], more: false },
      {
        source: "slow",
        results: ["slow-retry-three"],
        more: false,
      },
    ],
    skipped: [],
  });

  stalledOriginal.resolve({
    ok: true,
    results: ["late-original-three"],
    more: true,
  });
  await flushMicrotasks();
  assert.deepEqual(lifecycle.snapshot().progress, timedOut.progress);
  assert.deepEqual(retried.found[2].results, ["slow-retry-three"]);
  assert.deepEqual(calls, [
    "empty:1",
    "finished:1",
    "slow:1",
    "empty:2",
    "slow:2",
    "empty:3",
    "slow:3",
    "slow:3",
  ]);
  assert.equal(
    clock.timers.every(({ cleared }) => cleared),
    true,
  );
});
