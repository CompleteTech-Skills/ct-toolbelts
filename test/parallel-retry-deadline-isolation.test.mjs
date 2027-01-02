import assert from "node:assert/strict";
import test from "node:test";
import { retrySkippedSources } from "../packages/core/src/parallel-search-progressive-retry.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";

function deferred() {
  let resolve;
  const promise = new Promise((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function controlledClock() {
  let now = 0;
  let nextId = 0;
  const timers = new Map();

  return {
    startTimer(callback, delay) {
      const id = ++nextId;
      timers.set(id, { callback, deadline: now + delay });
      return () => timers.delete(id);
    },
    advanceTo(next) {
      assert.ok(next >= now);
      now = next;
      for (const [id, timer] of timers) {
        if (timer.deadline > now) continue;
        timers.delete(id);
        timer.callback();
      }
    },
    get now() {
      return now;
    },
  };
}

async function flushReactions() {
  await Promise.resolve();
  await Promise.resolve();
}

function sourceNames(result) {
  return [
    ...result.found.map(({ source }) => source),
    ...result.skipped.map(({ source }) => source),
  ].sort();
}

test("overlapping retries keep their own deadlines and source outcomes", async () => {
  const clock = controlledClock();
  const lateRetryTimeout = deferred();
  const laterRetryFailure = deferred();
  let timeoutCalls = 0;
  let emptyCalls = 0;
  let failureCalls = 0;
  const sources = [
    {
      source: "original-success",
      search: async () => ({ ok: true, results: ["kept"] }),
    },
    {
      source: "timeout-source",
      search: () => {
        timeoutCalls += 1;
        return timeoutCalls === 1
          ? new Promise(() => {})
          : lateRetryTimeout.promise;
      },
    },
    {
      source: "empty-on-retry",
      search: () => {
        emptyCalls += 1;
        return emptyCalls === 1
          ? Promise.resolve({
              ok: false,
              kind: "offline",
              message: "initial offline detail",
            })
          : Promise.resolve({ ok: true, results: [] });
      },
    },
    {
      source: "failure-on-retry",
      search: () => {
        failureCalls += 1;
        return failureCalls === 1
          ? Promise.resolve({
              ok: false,
              kind: "limit-reached",
              message: "initial limit detail",
              retryAt: 900,
            })
          : laterRetryFailure.promise;
      },
    },
  ];

  const originalPromise = searchAllSources(sources, "query", {
    timeLimitMs: 10,
    startTimer: clock.startTimer,
  });
  await flushReactions();
  clock.advanceTo(10);
  const original = await originalPromise;

  assert.deepEqual(sourceNames(original), [
    "empty-on-retry",
    "failure-on-retry",
    "original-success",
    "timeout-source",
  ]);
  assert.deepEqual(original.found, [
    { source: "original-success", results: ["kept"], more: false },
  ]);
  assert.deepEqual(original.skipped, [
    {
      source: "timeout-source",
      reason: "timeout",
      message: "Source search timed out.",
    },
    {
      source: "empty-on-retry",
      reason: "offline",
      message: "Source is offline.",
    },
    {
      source: "failure-on-retry",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 900,
    },
  ]);

  const olderRetryPromise = retrySkippedSources(
    sources,
    "query",
    original,
    ["timeout-source"],
    { timeLimitMs: 10, startTimer: clock.startTimer },
  );
  clock.advanceTo(15);
  const newerRetryPromise = retrySkippedSources(
    sources,
    "query",
    original,
    ["empty-on-retry", "failure-on-retry"],
    { timeLimitMs: 20, startTimer: clock.startTimer },
  );
  await flushReactions();

  clock.advanceTo(20);
  const olderRetry = await olderRetryPromise;

  laterRetryFailure.resolve({
    ok: false,
    kind: "sign-in-needed",
    message: "retry sign-in detail",
  });
  await flushReactions();
  lateRetryTimeout.resolve({ ok: true, results: ["too late"] });
  await flushReactions();
  const newerRetry = await newerRetryPromise;

  assert.deepEqual(sourceNames(olderRetry), sourceNames(original));
  assert.deepEqual(olderRetry.found, original.found);
  assert.deepEqual(olderRetry.skipped, [
    {
      source: "timeout-source",
      reason: "timeout",
      message: "Source search timed out.",
    },
    {
      source: "empty-on-retry",
      reason: "offline",
      message: "Source is offline.",
    },
    {
      source: "failure-on-retry",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 900,
    },
  ]);

  assert.deepEqual(sourceNames(newerRetry), sourceNames(original));
  assert.deepEqual(newerRetry.found, [
    { source: "original-success", results: ["kept"], more: false },
    { source: "empty-on-retry", results: [], more: false },
  ]);
  assert.deepEqual(newerRetry.skipped, [
    {
      source: "timeout-source",
      reason: "timeout",
      message: "Source search timed out.",
    },
    {
      source: "failure-on-retry",
      reason: "sign-in-needed",
      message: "Source requires sign-in.",
    },
  ]);
});
