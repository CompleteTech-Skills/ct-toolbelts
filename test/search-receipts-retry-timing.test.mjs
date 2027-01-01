import assert from "node:assert/strict";
import test from "node:test";
import { planParallelRetryAt } from "../packages/core/src/parallel-retry-at-plan.ts";
import { buildSearchSourcePageReceipts } from "../packages/core/src/search-source-page-receipts.ts";
import { startSearchPageLifecycle } from "../packages/core/src/search-page-lifecycle.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function createManualClock() {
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
    fireActive() {
      const timer = timers.find((entry) => !entry.cleared);
      assert.ok(timer, "expected an active timer");
      timer.cleared = true;
      timer.callback();
    },
  };
}

test("retains skip retry times from paged search through receipts and retry plans", async () => {
  const clock = createManualClock();
  const earlyRetryAt = 100;
  const laterRetryAt = 200;
  const earlyFailure = deferred();
  const success = deferred();
  const laterFailure = deferred();
  const pageOneResult = { id: "paged-page-one" };
  const successfulResult = { id: "successful-source" };

  const lifecyclePromise = startSearchPageLifecycle(
    [
      {
        source: "paged",
        search(input) {
          if (input.page === 1) {
            return Promise.resolve({
              ok: true,
              results: [pageOneResult],
              more: true,
            });
          }
          return laterFailure.promise;
        },
      },
      {
        source: "early-retry",
        search() {
          return earlyFailure.promise;
        },
      },
      {
        source: "success",
        search() {
          return success.promise;
        },
      },
      {
        source: "timeout",
        search() {
          return new Promise(() => {});
        },
      },
    ],
    { text: "offline fixture" },
    { timeLimitMs: 50, startTimer: clock.startTimer },
  );

  // Resolve in the opposite order from the source list; the unresolved source
  // is then skipped by the controlled deadline.
  success.resolve({ ok: true, results: [successfulResult] });
  earlyFailure.resolve({
    ok: false,
    kind: "limit-reached",
    message: "private early detail",
    retryAt: earlyRetryAt,
  });
  await Promise.resolve();
  clock.fireActive();

  const lifecycle = await lifecyclePromise;
  const first = lifecycle.snapshot();
  assert.deepEqual(first.skipped, [
    {
      source: "early-retry",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: earlyRetryAt,
    },
    {
      source: "timeout",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assert.deepEqual(first.found, [
    { source: "paged", results: [pageOneResult], more: true },
    { source: "success", results: [successfulResult], more: false },
  ]);

  const nextPromise = lifecycle.next();
  laterFailure.resolve({
    ok: false,
    kind: "limit-reached",
    message: "private later detail",
    retryAt: laterRetryAt,
  });
  const final = await nextPromise;
  const repeatedFinal = lifecycle.snapshot();
  assert.deepEqual(repeatedFinal, final);
  assert.deepEqual(final.skipped, [
    ...first.skipped,
    {
      source: "paged",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: laterRetryAt,
    },
  ]);
  assert.deepEqual(final.found, [
    { source: "paged", results: [pageOneResult], more: false },
    { source: "success", results: [successfulResult], more: false },
  ]);

  const receipts = buildSearchSourcePageReceipts([
    first,
    final,
    repeatedFinal,
    lifecycle.snapshot(),
  ]);
  assert.deepEqual(
    receipts.sources.find((entry) => entry.source === "paged"),
    {
      source: "paged",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 1,
      steps: [{ page: 1, newResultCount: 1 }],
      skipReason: "limit-reached",
      skipMessage: "Source rate limit reached.",
      retryAt: laterRetryAt,
    },
  );
  assert.deepEqual(
    receipts.sources.find((entry) => entry.source === "early-retry"),
    {
      source: "early-retry",
      firstSuccessfulPage: null,
      lastSuccessfulPage: null,
      steps: [],
      skipReason: "limit-reached",
      skipMessage: "Source rate limit reached.",
      retryAt: earlyRetryAt,
    },
  );
  assert.deepEqual(
    receipts.sources.find((entry) => entry.source === "timeout"),
    {
      source: "timeout",
      firstSuccessfulPage: null,
      lastSuccessfulPage: null,
      steps: [],
      skipReason: "timeout",
      skipMessage: "Source search timed out.",
    },
  );
  assert.deepEqual(
    receipts.sources.find((entry) => entry.source === "success"),
    {
      source: "success",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 1,
      steps: [{ page: 1, newResultCount: 1 }],
    },
  );

  for (const [retryAt, source] of [
    [earlyRetryAt, "early-retry"],
    [laterRetryAt, "paged"],
  ]) {
    const skip = final.skipped.find((entry) => entry.source === source);
    const receipt = receipts.sources.find((entry) => entry.source === source);
    assert.ok(skip);
    assert.equal(receipt.retryAt, skip.retryAt);
    assert.equal(receipt.skipReason, skip.reason);
    assert.equal(receipt.skipMessage, skip.message);

    const before = planParallelRetryAt(final, retryAt - 1);
    assert.ok(before.waiting.some((entry) => entry.source === source));
    assert.equal(
      before.waiting.find((entry) => entry.source === source).waitMs,
      1,
    );
    const at = planParallelRetryAt(final, retryAt);
    assert.ok(at.elapsed.some((entry) => entry.source === source));
    assert.equal(
      at.elapsed.find((entry) => entry.source === source).overdueMs,
      0,
    );
    const after = planParallelRetryAt(final, retryAt + 1);
    assert.ok(after.elapsed.some((entry) => entry.source === source));
    assert.equal(
      after.elapsed.find((entry) => entry.source === source).overdueMs,
      1,
    );
  }

  for (const nowMs of [earlyRetryAt - 1, earlyRetryAt, earlyRetryAt + 1]) {
    assert.deepEqual(planParallelRetryAt(final, nowMs).noRetryTime, [
      {
        source: "timeout",
        reason: "timeout",
        message: "Source search timed out.",
        status: "no-retry-time",
        delayKnown: false,
        deadlineElapsed: false,
        permissionToSend: false,
      },
    ]);
  }
});
