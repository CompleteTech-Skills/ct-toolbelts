import assert from "node:assert/strict";
import test from "node:test";
import { summarizeSearchFailureRecoveryStreaks } from "../packages/core/src/search-failure-recovery-streaks.ts";
import { startSearchPageLifecycle } from "../packages/core/src/search-page-lifecycle.ts";
import { buildSearchSourcePageReceipts } from "../packages/core/src/search-source-page-receipts.ts";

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
    startTimer(callback, ms) {
      const timer = { callback, ms, cleared: false };
      timers.push(timer);
      return () => {
        timer.cleared = true;
      };
    },
    fireActive() {
      const timer = timers.find((entry) => !entry.cleared);
      assert.ok(timer, "expected an active search deadline");
      timer.cleared = true;
      timer.callback();
    },
  };
}

test("page receipts and failure streaks preserve each search outcome across a late recovery", async () => {
  const clock = createManualClock();
  const stalledContinuation = deferred();
  const missedFirstDeadline = deferred();
  const retryRecovery = deferred();
  let continuationStarted = false;
  const sources = [
    {
      source: "paged",
      search(input) {
        if (input.query === "first" && input.page === 1) {
          return Promise.resolve({
            ok: true,
            results: [{ id: "useful-page-one" }],
            more: true,
          });
        }
        if (input.query === "first") {
          continuationStarted = true;
          return stalledContinuation.promise;
        }
        return Promise.resolve({
          ok: true,
          results: [{ id: "paged-retry" }],
          more: false,
        });
      },
    },
    {
      source: "empty",
      async search() {
        return { ok: true, results: [], more: false };
      },
    },
    {
      source: "recovering",
      search(input) {
        if (input.query === "first") return missedFirstDeadline.promise;
        return retryRecovery.promise;
      },
    },
  ];

  const firstPromise = startSearchPageLifecycle(
    sources,
    { query: "first" },
    { timeLimitMs: 25, startTimer: clock.startTimer },
  );
  await Promise.resolve();
  clock.fireActive();
  const firstLifecycle = await firstPromise;
  const firstPage = firstLifecycle.snapshot();
  assert.deepEqual(firstPage.found, [
    { source: "paged", results: [{ id: "useful-page-one" }], more: true },
    { source: "empty", results: [], more: false },
  ]);
  assert.deepEqual(firstPage.skipped, [
    {
      source: "recovering",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);

  const continuationPromise = firstLifecycle.next();
  assert.equal(continuationStarted, true);
  await Promise.resolve();
  clock.fireActive();
  const firstFinal = await continuationPromise;
  assert.deepEqual(firstFinal.found, [
    { source: "paged", results: [{ id: "useful-page-one" }], more: false },
    { source: "empty", results: [], more: false },
  ]);
  assert.deepEqual(firstFinal.skipped, [
    {
      source: "recovering",
      reason: "timeout",
      message: "Source search timed out.",
    },
    {
      source: "paged",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);

  const receipts = buildSearchSourcePageReceipts([firstPage, firstFinal]);
  assert.equal(receipts.summary.totalResults, 1);
  assert.equal(receipts.summary.partialFailureCount, 1);
  assert.equal(receipts.summary.failedBeforeAnswerCount, 1);
  assert.deepEqual(receipts.sources, [
    {
      source: "empty",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 1,
      steps: [{ page: 1, newResultCount: 0 }],
    },
    {
      source: "paged",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 1,
      steps: [{ page: 1, newResultCount: 1 }],
      skipReason: "timeout",
      skipMessage: "Source search timed out.",
    },
    {
      source: "recovering",
      firstSuccessfulPage: null,
      lastSuccessfulPage: null,
      steps: [],
      skipReason: "timeout",
      skipMessage: "Source search timed out.",
    },
  ]);

  const retryPromise = startSearchPageLifecycle(
    sources,
    { query: "retry" },
    { timeLimitMs: 25, startTimer: clock.startTimer },
  );
  await Promise.resolve();
  // Resolve stale first-search work while the retry's recovery is still pending.
  stalledContinuation.resolve({
    ok: true,
    results: [{ id: "late-page-two" }],
    more: false,
  });
  missedFirstDeadline.resolve({
    ok: true,
    results: [{ id: "late-first-search" }],
    more: false,
  });
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(firstLifecycle.snapshot(), firstFinal);

  retryRecovery.resolve({
    ok: true,
    results: [{ id: "recovered" }],
    more: false,
  });
  const retryLifecycle = await retryPromise;
  const retrySnapshot = retryLifecycle.snapshot();
  assert.deepEqual(retrySnapshot.skipped, []);
  assert.deepEqual(retryLifecycle.snapshot(), retrySnapshot);

  const histories = summarizeSearchFailureRecoveryStreaks([
    [firstFinal, retrySnapshot],
  ]);
  assert.deepEqual(histories, [
    {
      sources: [
        {
          source: "paged",
          latestOutcome: {
            kind: "answered",
            resultCount: 1,
            more: false,
          },
          consecutiveFailures: 0,
          failureReasons: [],
        },
        {
          source: "empty",
          latestOutcome: {
            kind: "answered",
            resultCount: 0,
            more: false,
          },
          consecutiveFailures: 0,
          failureReasons: [],
        },
        {
          source: "recovering",
          latestOutcome: {
            kind: "answered",
            resultCount: 1,
            more: false,
          },
          consecutiveFailures: 0,
          failureReasons: [],
        },
      ],
    },
  ]);
});
