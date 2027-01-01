import test from "node:test";
import assert from "node:assert/strict";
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

function createTimerController() {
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
  };
}

async function flushMicrotasks(turns = 5) {
  for (let i = 0; i < turns; i += 1) await Promise.resolve();
}

test("cancelling mixed continuation work leaves an immediate fresh search isolated", async () => {
  const calls = [];
  const timers = createTimerController();
  const abandonedPending = deferred();
  const freshPending = deferred();
  const signals = new Map();

  const sources = [
    {
      source: "complete",
      search(input) {
        calls.push(["complete", input.text, input.page]);
        return Promise.resolve({
          ok: true,
          results: ["complete-1"],
          more: false,
        });
      },
    },
    {
      source: "quick",
      search(input, signal) {
        calls.push(["quick", input.text, input.page]);
        if (input.page === 1) {
          return Promise.resolve({
            ok: true,
            results: ["quick-1"],
            more: true,
          });
        }
        if (signal === signals.get("abandoned")) {
          return Promise.resolve({
            ok: true,
            results: ["quick-2-old"],
            more: true,
          });
        }
        return Promise.resolve({
          ok: true,
          results: ["quick-2-new"],
          more: false,
        });
      },
    },
    {
      source: "pending",
      search(input, signal) {
        calls.push(["pending", input.text, input.page]);
        if (input.page === 1) {
          return Promise.resolve({
            ok: true,
            results: ["pending-1"],
            more: true,
          });
        }
        if (signal === signals.get("abandoned"))
          return abandonedPending.promise;
        return freshPending.promise;
      },
    },
    {
      source: "limited",
      search(input) {
        calls.push(["limited", input.text, input.page]);
        return input.page === 1
          ? Promise.resolve({ ok: true, results: ["limited-1"], more: true })
          : Promise.resolve({
              ok: false,
              kind: "limit-reached",
              message: "raw limit detail",
              retryAt: 7000,
            });
      },
    },
  ];

  const initialController = new AbortController();
  const abandoned = await startSearchPageLifecycle(
    sources,
    { text: "same words" },
    {
      timeLimitMs: 40,
      startTimer: timers.startTimer,
      signal: initialController.signal,
    },
  );
  assert.deepEqual(abandoned.snapshot().found, [
    { source: "complete", results: ["complete-1"], more: false },
    { source: "quick", results: ["quick-1"], more: true },
    { source: "pending", results: ["pending-1"], more: true },
    { source: "limited", results: ["limited-1"], more: true },
  ]);
  assert.deepEqual(calls, [
    ["complete", "same words", 1],
    ["quick", "same words", 1],
    ["pending", "same words", 1],
    ["limited", "same words", 1],
  ]);

  const abandonedController = new AbortController();
  signals.set("abandoned", abandonedController.signal);
  const beforeCancel = abandoned.snapshot();
  const abandonedNext = abandoned.next({ signal: abandonedController.signal });
  const abandonedTimer = timers.timers[1];
  assert.equal(abandonedTimer.ms, 40);
  assert.equal(abandonedTimer.cleared, false);
  await flushMicrotasks();
  assert.deepEqual(calls.slice(4), [
    ["quick", "same words", 2],
    ["pending", "same words", 2],
    ["limited", "same words", 2],
  ]);

  abandonedController.abort(new Error("cancel continuation"));
  await assert.rejects(abandonedNext, /cancel continuation/);
  assert.equal(abandonedTimer.cleared, true);
  assert.equal(signals.get("abandoned").aborted, true);
  assert.deepEqual(abandoned.snapshot(), beforeCancel);

  const freshController = new AbortController();
  signals.set("fresh", freshController.signal);
  const fresh = await startSearchPageLifecycle(
    sources,
    { text: "same words" },
    {
      timeLimitMs: 40,
      startTimer: timers.startTimer,
      signal: freshController.signal,
    },
  );
  assert.deepEqual(fresh.snapshot().found, beforeCancel.found);
  const freshNext = fresh.next({ signal: freshController.signal });
  const freshTimer = timers.timers[3];
  assert.equal(freshTimer.ms, 40);
  assert.equal(freshTimer.cleared, false);
  await flushMicrotasks();

  assert.deepEqual(calls.slice(7), [
    ["complete", "same words", 1],
    ["quick", "same words", 1],
    ["pending", "same words", 1],
    ["limited", "same words", 1],
    ["quick", "same words", 2],
    ["pending", "same words", 2],
    ["limited", "same words", 2],
  ]);

  // Even a callback invoked after cancellation belongs only to its old run.
  abandonedTimer.callback();
  assert.equal(freshTimer.cleared, false);
  assert.equal(fresh.snapshot().round, 1);
  freshPending.resolve({ ok: true, results: ["pending-2-new"], more: false });
  const freshSnapshot = await freshNext;
  assert.equal(freshTimer.cleared, true);
  assert.equal(freshSnapshot.round, 2);
  assert.equal(freshSnapshot.hasMore, false);
  assert.deepEqual(freshSnapshot.found, [
    { source: "complete", results: ["complete-1"], more: false },
    { source: "quick", results: ["quick-1", "quick-2-new"], more: false },
    {
      source: "pending",
      results: ["pending-1", "pending-2-new"],
      more: false,
    },
    { source: "limited", results: ["limited-1"], more: false },
  ]);
  assert.deepEqual(freshSnapshot.skipped, [
    {
      source: "limited",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 7000,
    },
  ]);
  assert.deepEqual(fresh.snapshot(), freshSnapshot);

  // Late answers from the cancelled run cannot affect either lifecycle.
  abandonedPending.resolve({
    ok: true,
    results: ["pending-2-old"],
    more: true,
  });
  await flushMicrotasks();
  assert.deepEqual(abandoned.snapshot(), beforeCancel);
  assert.deepEqual(fresh.snapshot(), freshSnapshot);
  assert.deepEqual(calls, [
    ["complete", "same words", 1],
    ["quick", "same words", 1],
    ["pending", "same words", 1],
    ["limited", "same words", 1],
    ["quick", "same words", 2],
    ["pending", "same words", 2],
    ["limited", "same words", 2],
    ["complete", "same words", 1],
    ["quick", "same words", 1],
    ["pending", "same words", 1],
    ["limited", "same words", 1],
    ["quick", "same words", 2],
    ["pending", "same words", 2],
    ["limited", "same words", 2],
  ]);
});
