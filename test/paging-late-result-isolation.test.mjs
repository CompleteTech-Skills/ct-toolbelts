import assert from "node:assert/strict";
import test from "node:test";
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

async function flushCompletions() {
  await new Promise((resolve) => setImmediate(resolve));
}

function createTimerHarness(expectedMs) {
  const callbacks = [];
  let cleared = 0;
  return {
    startTimer(callback, ms) {
      assert.equal(ms, expectedMs);
      callbacks.push(callback);
      return () => {
        cleared += 1;
      };
    },
    fireLatest() {
      const callback = callbacks.at(-1);
      assert.equal(typeof callback, "function");
      callback();
    },
    get started() {
      return callbacks.length;
    },
    get cleared() {
      return cleared;
    },
  };
}

for (const mode of ["late-resolve", "late-reject"]) {
  test(`isolates overdue page two on ${mode} while another source keeps paging`, async () => {
    const calls = [];
    const overduePage2 = deferred();
    const healthyPage2 = deferred();
    const healthyPage3 = deferred();
    const finishingPage2 = deferred();
    let overduePage2Signal;
    const timers = createTimerHarness(40);

    const sources = [
      {
        source: "healthy",
        search(input) {
          calls.push(["healthy", input.page]);
          if (input.page === 1) {
            return Promise.resolve({
              ok: true,
              results: ["h1"],
              more: true,
            });
          }
          if (input.page === 2) return healthyPage2.promise;
          if (input.page === 3) return healthyPage3.promise;
          return Promise.resolve({
            ok: true,
            results: ["h4"],
            more: false,
          });
        },
      },
      {
        source: "overdue",
        search(input, signal) {
          calls.push(["overdue", input.page]);
          if (input.page === 1) {
            return Promise.resolve({
              ok: true,
              results: ["o1"],
              more: true,
            });
          }
          overduePage2Signal = signal;
          return overduePage2.promise;
        },
      },
      {
        source: "finishing",
        search(input) {
          calls.push(["finishing", input.page]);
          if (input.page === 1) {
            return Promise.resolve({
              ok: true,
              results: ["f1"],
              more: true,
            });
          }
          return finishingPage2.promise;
        },
      },
    ];

    const lifecycle = await startSearchPageLifecycle(
      sources,
      { text: "synthetic query" },
      {
        timeLimitMs: 40,
        startTimer: timers.startTimer,
      },
    );

    const round1 = lifecycle.snapshot();
    assert.equal(round1.round, 1);
    assert.equal(round1.hasMore, true);
    assert.deepEqual(round1.found, [
      { source: "healthy", results: ["h1"], more: true },
      { source: "overdue", results: ["o1"], more: true },
      { source: "finishing", results: ["f1"], more: true },
    ]);
    assert.deepEqual(round1.skipped, []);
    assert.equal(timers.cleared, 1);

    // Round 2: healthy completes page 2 with more results, finishing ends
    // normally, and overdue exceeds its deadline.
    const round2Promise = lifecycle.next();
    assert.equal(lifecycle.snapshot().round, 1);

    healthyPage2.resolve({ ok: true, results: ["h2"], more: true });
    finishingPage2.resolve({ ok: true, results: ["f2"], more: false });
    await flushCompletions();

    assert.equal(overduePage2Signal.aborted, false);
    timers.fireLatest();
    const round2 = await round2Promise;

    assert.equal(overduePage2Signal.aborted, true);
    assert.equal(timers.cleared, 2);
    assert.equal(round2.round, 2);
    assert.equal(round2.hasMore, true);
    assert.equal(lifecycle.hasMore, true);
    assert.deepEqual(round2.found, [
      { source: "healthy", results: ["h1", "h2"], more: true },
      { source: "overdue", results: ["o1"], more: false },
      { source: "finishing", results: ["f1", "f2"], more: false },
    ]);
    assert.deepEqual(round2.skipped, [
      {
        source: "overdue",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ]);
    assert.deepEqual(round2.progress, [
      { source: "healthy", page: 2, results: ["h1", "h2"], more: true },
      { source: "overdue", page: 1, results: ["o1"], more: false },
      { source: "finishing", page: 2, results: ["f1", "f2"], more: false },
    ]);

    // Round 3: advance the healthy source again BEFORE settling overdue.
    const round3Promise = lifecycle.next();
    healthyPage3.resolve({ ok: true, results: ["h3"], more: true });
    const round3 = await round3Promise;

    assert.equal(timers.cleared, 3);
    assert.equal(round3.round, 3);
    assert.equal(round3.hasMore, true);
    assert.equal(lifecycle.hasMore, true);
    assert.deepEqual(round3.found, [
      { source: "healthy", results: ["h1", "h2", "h3"], more: true },
      { source: "overdue", results: ["o1"], more: false },
      { source: "finishing", results: ["f1", "f2"], more: false },
    ]);
    assert.deepEqual(round3.skipped, [
      {
        source: "overdue",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ]);
    assert.deepEqual(round3.progress, [
      { source: "healthy", page: 3, results: ["h1", "h2", "h3"], more: true },
      { source: "overdue", page: 1, results: ["o1"], more: false },
      { source: "finishing", page: 2, results: ["f1", "f2"], more: false },
    ]);

    const beforeLate = lifecycle.snapshot();
    assert.deepEqual(beforeLate, round3);

    // Now settle the overdue page 2 promise after healthy has moved on.
    if (mode === "late-resolve") {
      overduePage2.resolve({
        ok: true,
        results: ["overdue-late-hit"],
        more: true,
      });
    } else {
      overduePage2.reject(new Error("overdue late failure"));
    }
    await flushCompletions();

    const afterLate = lifecycle.snapshot();
    assert.deepEqual(afterLate, beforeLate);
    assert.deepEqual(afterLate.found, beforeLate.found);
    assert.deepEqual(afterLate.skipped, beforeLate.skipped);
    assert.deepEqual(afterLate.progress, beforeLate.progress);
    assert.equal(afterLate.round, beforeLate.round);
    assert.equal(afterLate.hasMore, beforeLate.hasMore);
    assert.equal(lifecycle.hasMore, true);

    // Advancing one final time calls only healthy and leaves overdue untouched.
    const round4 = await lifecycle.next();
    assert.equal(round4.round, 4);
    assert.equal(round4.hasMore, false);
    assert.equal(lifecycle.hasMore, false);
    assert.deepEqual(round4.found, [
      { source: "healthy", results: ["h1", "h2", "h3", "h4"], more: false },
      { source: "overdue", results: ["o1"], more: false },
      { source: "finishing", results: ["f1", "f2"], more: false },
    ]);
    assert.deepEqual(round4.skipped, beforeLate.skipped);
    assert.deepEqual(round4.progress, [
      {
        source: "healthy",
        page: 4,
        results: ["h1", "h2", "h3", "h4"],
        more: false,
      },
      { source: "overdue", page: 1, results: ["o1"], more: false },
      { source: "finishing", page: 2, results: ["f1", "f2"], more: false },
    ]);

    const exhausted = await lifecycle.next();
    assert.deepEqual(exhausted, round4);

    assert.deepEqual(calls, [
      ["healthy", 1],
      ["overdue", 1],
      ["finishing", 1],
      ["healthy", 2],
      ["overdue", 2],
      ["finishing", 2],
      ["healthy", 3],
      ["healthy", 4],
    ]);
    assert.equal(calls.filter(([source]) => source === "overdue").length, 2);
    assert.equal(timers.started, 4);
    assert.equal(timers.cleared, 4);
  });
}
