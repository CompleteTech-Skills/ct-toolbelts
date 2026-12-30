import test from "node:test";
import assert from "node:assert/strict";
import { startSearchPageLifecycle } from "../packages/core/src/search-page-lifecycle.ts";
import { summarizePagedSearchProgress } from "../packages/core/src/paged-search-progress-summary.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function countReturnedRecords(snapshot) {
  return snapshot.found.reduce((sum, entry) => sum + entry.results.length, 0);
}

test("summarizes four sources with uneven pages, a late failure with retryAt, and a cancelled advance", async () => {
  const retryAt = 1790000123;
  const cancelledAttempt = deferred();
  let page2Signal;
  let alphaPage2Attempts = 0;

  const sources = [
    {
      source: "alpha",
      search(input, signal) {
        if (input.page === 1) {
          return Promise.resolve({
            ok: true,
            results: [{ id: "a1" }, { id: "a2" }],
            more: true,
          });
        }
        if (input.page === 2) {
          alphaPage2Attempts += 1;
          if (alphaPage2Attempts === 1) {
            page2Signal = signal;
            return cancelledAttempt.promise;
          }
          return Promise.resolve({
            ok: true,
            results: [{ id: "a3" }],
            more: true,
          });
        }
        return Promise.resolve({
          ok: true,
          results: [{ id: "a4" }],
          more: false,
        });
      },
    },
    {
      source: "beta",
      async search(input) {
        if (input.page === 1) {
          return { ok: true, results: [{ id: "b1" }], more: true };
        }
        return {
          ok: false,
          kind: "limit-reached",
          message: "slow down",
          retryAt,
        };
      },
    },
    {
      source: "gamma",
      async search(input) {
        if (input.page === 1) {
          return { ok: true, results: [{ id: "g1" }], more: true };
        }
        return { ok: true, results: [{ id: "g2" }], more: false };
      },
    },
    {
      source: "delta",
      async search() {
        return {
          ok: false,
          kind: "offline",
          message: "unreachable",
        };
      },
    },
  ];

  const lifecycle = await startSearchPageLifecycle(
    sources,
    { text: "tools" },
    { timeLimitMs: 100 },
  );

  // Round 1 summary before any advance.
  const snap1 = lifecycle.snapshot();
  const sum1 = summarizePagedSearchProgress(snap1);
  assert.equal(sum1.round, 1);
  assert.equal(sum1.hasMore, true);
  assert.equal(sum1.totalResults, countReturnedRecords(snap1));
  assert.equal(sum1.totalResults, 4);
  assert.equal(sum1.sourceCount, 4);
  assert.equal(sum1.answeredCount, 3);
  assert.equal(sum1.failedBeforeAnswerCount, 1);
  assert.equal(sum1.partialFailureCount, 0);
  assert.deepEqual(sum1.sources, [
    {
      source: "alpha",
      status: "more-available",
      answered: true,
      empty: false,
      lastSuccessfulPage: 1,
      resultCount: 2,
      more: true,
    },
    {
      source: "beta",
      status: "more-available",
      answered: true,
      empty: false,
      lastSuccessfulPage: 1,
      resultCount: 1,
      more: true,
    },
    {
      source: "delta",
      status: "failed-before-answer",
      answered: false,
      empty: false,
      lastSuccessfulPage: null,
      resultCount: 0,
      more: false,
      skipReason: "offline",
      skipMessage: "Source is offline.",
    },
    {
      source: "gamma",
      status: "more-available",
      answered: true,
      empty: false,
      lastSuccessfulPage: 1,
      resultCount: 1,
      more: true,
    },
  ]);

  // Capture a deep copy of round 1 summary to verify stability after further pages.
  const sum1FrozenCopy = structuredClone(sum1);

  // Cancel the first attempt to advance to page 2.
  const controller = new AbortController();
  const reason = new Error("caller cancelled");
  const pendingCancelled = lifecycle.next({ signal: controller.signal });
  controller.abort(reason);
  await assert.rejects(pendingCancelled, (err) => err === reason);
  assert.equal(page2Signal.aborted, true);

  // Summary after cancelled advance must remain identical to round 1.
  const snapAfterCancel = lifecycle.snapshot();
  const sumAfterCancel = summarizePagedSearchProgress(snapAfterCancel);
  assert.deepEqual(sumAfterCancel, sum1FrozenCopy);

  // Late resolution of the cancelled attempt must not affect the summary.
  cancelledAttempt.resolve({
    ok: true,
    results: [{ id: "stale" }],
    more: false,
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(summarizePagedSearchProgress(lifecycle.snapshot()), sum1);

  // Retry page 2: beta fails late with retryAt, gamma finishes, alpha continues.
  const snap2 = await lifecycle.next();
  const sum2 = summarizePagedSearchProgress(snap2);
  assert.equal(sum2.round, 2);
  assert.equal(sum2.hasMore, true);
  assert.equal(sum2.totalResults, countReturnedRecords(snap2));
  assert.equal(sum2.totalResults, 6);
  assert.equal(sum2.answeredCount, 3);
  assert.equal(sum2.failedBeforeAnswerCount, 1);
  assert.equal(sum2.partialFailureCount, 1);
  assert.deepEqual(sum2.sources, [
    {
      source: "alpha",
      status: "more-available",
      answered: true,
      empty: false,
      lastSuccessfulPage: 2,
      resultCount: 3,
      more: true,
    },
    {
      source: "beta",
      status: "partial-failure",
      answered: true,
      empty: false,
      lastSuccessfulPage: 1,
      resultCount: 1,
      more: false,
      skipReason: "limit-reached",
      skipMessage: "Source rate limit reached.",
      retryAt,
    },
    {
      source: "delta",
      status: "failed-before-answer",
      answered: false,
      empty: false,
      lastSuccessfulPage: null,
      resultCount: 0,
      more: false,
      skipReason: "offline",
      skipMessage: "Source is offline.",
    },
    {
      source: "gamma",
      status: "complete",
      answered: true,
      empty: false,
      lastSuccessfulPage: 2,
      resultCount: 2,
      more: false,
    },
  ]);

  // Round 1 summary must remain unchanged after round 2.
  assert.deepEqual(sum1, sum1FrozenCopy);
  const sum2FrozenCopy = structuredClone(sum2);

  // Advance to round 3: only alpha answers and finishes.
  const snap3 = await lifecycle.next();
  const sum3 = summarizePagedSearchProgress(snap3);
  assert.equal(sum3.round, 3);
  assert.equal(sum3.hasMore, false);
  assert.equal(sum3.totalResults, countReturnedRecords(snap3));
  assert.equal(sum3.totalResults, 7);
  assert.equal(sum3.answeredCount, 3);
  assert.equal(sum3.failedBeforeAnswerCount, 1);
  assert.equal(sum3.partialFailureCount, 1);
  assert.deepEqual(
    sum3.sources.map((s) => [
      s.source,
      s.status,
      s.lastSuccessfulPage,
      s.resultCount,
      s.more,
    ]),
    [
      ["alpha", "complete", 3, 4, false],
      ["beta", "partial-failure", 1, 1, false],
      ["delta", "failed-before-answer", null, 0, false],
      ["gamma", "complete", 2, 2, false],
    ],
  );
  assert.equal(sum3.sources[1].retryAt, retryAt);
  assert.equal(sum3.sources[1].skipReason, "limit-reached");
  assert.equal(sum3.sources[2].skipReason, "offline");
  assert.equal(Object.hasOwn(sum3.sources[2], "retryAt"), false);

  // Earlier summaries remain completely stable.
  assert.deepEqual(sum1, sum1FrozenCopy);
  assert.deepEqual(sum2, sum2FrozenCopy);

  // Calling next() once exhausted produces an identical summary.
  const snapExhausted = await lifecycle.next();
  assert.deepEqual(summarizePagedSearchProgress(snapExhausted), sum3);
});

test("keeps an empty successful page distinct from a timeout", async () => {
  const stalled = deferred();
  let triggerTimeout;

  const lifecyclePromise = startSearchPageLifecycle(
    [
      {
        source: "empty-ok",
        async search() {
          return { ok: true, results: [], more: false };
        },
      },
      {
        source: "empty-more",
        async search(input) {
          if (input.page === 1) {
            return { ok: true, results: [], more: true };
          }
          return { ok: true, results: [{ id: "m1" }], more: false };
        },
      },
      {
        source: "timed-out",
        search() {
          return stalled.promise;
        },
      },
    ],
    { text: "empty-vs-timeout" },
    {
      timeLimitMs: 25,
      startTimer(callback) {
        triggerTimeout = callback;
        return () => {};
      },
    },
  );

  // Let initial synchronous microtasks run, then fire timeout.
  await Promise.resolve();
  triggerTimeout();
  const settled = await lifecyclePromise;
  const snap1 = settled.snapshot();
  const sum1 = summarizePagedSearchProgress(snap1);

  assert.equal(sum1.hasMore, true);
  assert.equal(sum1.totalResults, 0);
  assert.equal(sum1.answeredCount, 2);
  assert.equal(sum1.failedBeforeAnswerCount, 1);
  assert.equal(sum1.partialFailureCount, 0);
  assert.deepEqual(sum1.sources, [
    {
      source: "empty-more",
      status: "more-available",
      answered: true,
      empty: true,
      lastSuccessfulPage: 1,
      resultCount: 0,
      more: true,
    },
    {
      source: "empty-ok",
      status: "complete",
      answered: true,
      empty: true,
      lastSuccessfulPage: 1,
      resultCount: 0,
      more: false,
    },
    {
      source: "timed-out",
      status: "failed-before-answer",
      answered: false,
      empty: false,
      lastSuccessfulPage: null,
      resultCount: 0,
      more: false,
      skipReason: "timeout",
      skipMessage: "Source search timed out.",
    },
  ]);

  // Late answer from timed-out source must not change the summary.
  stalled.resolve({ ok: true, results: [{ id: "late" }], more: true });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(summarizePagedSearchProgress(settled.snapshot()), sum1);

  // Advance round 2: empty-more returns a record.
  const snap2 = await settled.next();
  const sum2 = summarizePagedSearchProgress(snap2);
  assert.equal(sum2.hasMore, false);
  assert.equal(sum2.totalResults, 1);
  assert.equal(sum2.sources[0].empty, false);
  assert.equal(sum2.sources[0].resultCount, 1);
  assert.equal(sum2.sources[0].lastSuccessfulPage, 2);
  assert.equal(sum2.sources[0].status, "complete");
});

test("returns frozen read-only summary independent of input snapshot mutations", async () => {
  const lifecycle = await startSearchPageLifecycle(
    [
      {
        source: "alpha",
        async search() {
          return { ok: true, results: [{ id: "1" }], more: true };
        },
      },
      {
        source: "beta",
        async search() {
          return {
            ok: false,
            kind: "limit-reached",
            message: "wait",
            retryAt: 500,
          };
        },
      },
    ],
    { text: "q" },
    { timeLimitMs: 100 },
  );

  const snapshot = lifecycle.snapshot();
  const summary = summarizePagedSearchProgress(snapshot);

  assert.equal(Object.isFrozen(summary), true);
  assert.equal(Object.isFrozen(summary.sources), true);
  assert.equal(Object.isFrozen(summary.skipped), true);
  assert.equal(Object.isFrozen(summary.sources[0]), true);
  assert.equal(Object.isFrozen(summary.skipped[0]), true);

  // Mutating the snapshot after summarizing does not affect the summary.
  snapshot.progress[0].results.push({ id: "2" });
  snapshot.skipped[0].message = "mutated";
  assert.equal(summary.sources[0].resultCount, 1);
  assert.equal(summary.skipped[0].message, "Source rate limit reached.");
});

test("handles empty snapshot and rejects invalid snapshots or duplicate entries", async () => {
  const empty = await startSearchPageLifecycle(
    [],
    { text: "q" },
    { timeLimitMs: 50 },
  );
  assert.deepEqual(summarizePagedSearchProgress(empty.snapshot()), {
    round: 1,
    hasMore: false,
    totalResults: 0,
    sourceCount: 0,
    answeredCount: 0,
    failedBeforeAnswerCount: 0,
    partialFailureCount: 0,
    sources: [],
    skipped: [],
  });

  assert.throws(() => summarizePagedSearchProgress(null), TypeError);
  assert.throws(
    () =>
      summarizePagedSearchProgress({
        round: 0,
        hasMore: false,
        found: [],
        progress: [],
        skipped: [],
      }),
    RangeError,
  );
  assert.throws(
    () =>
      summarizePagedSearchProgress({
        round: 1,
        hasMore: false,
        found: [],
        progress: [
          { source: "dup", page: 1, results: [], more: false },
          { source: "dup", page: 2, results: [], more: false },
        ],
        skipped: [],
      }),
    RangeError,
  );
  assert.throws(
    () =>
      summarizePagedSearchProgress({
        round: 1,
        hasMore: false,
        found: [],
        progress: [],
        skipped: [
          { source: "dup", reason: "offline", message: "off" },
          { source: "dup", reason: "timeout", message: "slow" },
        ],
      }),
    RangeError,
  );
});
