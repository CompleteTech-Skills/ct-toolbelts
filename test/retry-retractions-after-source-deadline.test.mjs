import assert from "node:assert/strict";
import test from "node:test";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { explainParallelRetryResultRetractions } from "../packages/core/src/parallel-retry-result-retractions.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function manualTimers() {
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
    fire(index = 0) {
      timers[index].callback();
    },
  };
}

function flushMicrotasks() {
  return new Promise((resolve) => setImmediate(resolve));
}

const byId = (item) => item.id;

const SHARED_HIT = Object.freeze({ id: "shared", name: "Shared Tool" });

function makeInitialSources() {
  return [
    {
      source: "alpha",
      search: async () => ({
        ok: true,
        results: [SHARED_HIT, { id: "alpha-only", name: "Alpha Exclusive" }],
        more: false,
      }),
    },
    {
      source: "beta",
      search: async () => ({
        ok: true,
        results: [SHARED_HIT, { id: "beta-only", name: "Beta Exclusive" }],
        more: false,
      }),
    },
    {
      source: "gamma",
      search: async () => ({
        ok: true,
        results: [SHARED_HIT, { id: "gamma-only", name: "Gamma Exclusive" }],
        more: false,
      }),
    },
    {
      source: "delta",
      search: async () => ({
        ok: true,
        results: [SHARED_HIT, { id: "delta-only", name: "Delta Exclusive" }],
        more: false,
      }),
    },
  ];
}

test("retains, removes, and marks unresolved results after a subset retry hits a source deadline", async () => {
  const timers = manualTimers();
  const initial = await searchAllSources(makeInitialSources(), "tool search", {
    timeLimitMs: 100,
    startTimer: timers.startTimer,
  });

  assert.equal(initial.found.length, 4);
  assert.deepEqual(initial.skipped, []);
  assert.equal(timers.timers[0].ms, 100);
  assert.equal(timers.timers[0].cleared, true);

  const lateGamma = deferred();
  const gammaStarted = deferred();
  let gammaSignal;
  let gammaCalls = 0;
  let alphaCalls = 0;
  let betaCalls = 0;
  const observedOutcomes = [];

  const subsetSources = [
    {
      source: "alpha",
      search: async () => {
        alphaCalls += 1;
        return { ok: true, results: [], more: false };
      },
    },
    {
      source: "beta",
      search: async () => {
        betaCalls += 1;
        return { ok: true, results: [SHARED_HIT], more: false };
      },
    },
    {
      source: "gamma",
      search: (_query, signal) => {
        gammaCalls += 1;
        gammaSignal = signal;
        gammaStarted.resolve();
        return lateGamma.promise;
      },
    },
  ];

  const retryPromise = searchAllSources(subsetSources, "tool search", {
    timeLimitMs: 120,
    startTimer: timers.startTimer,
    onSource(outcome) {
      observedOutcomes.push(outcome);
    },
  });

  await gammaStarted.promise;
  // Wait for alpha and beta to settle before firing the deterministic deadline.
  await flushMicrotasks();
  assert.equal(timers.timers[1].ms, 120);
  assert.equal(timers.timers[1].cleared, false);
  assert.equal(gammaSignal.aborted, false);

  timers.fire(1);
  const retryResult = await retryPromise;

  assert.equal(alphaCalls, 1);
  assert.equal(betaCalls, 1);
  assert.equal(gammaCalls, 1);
  assert.equal(timers.timers[1].cleared, true);
  assert.equal(gammaSignal.aborted, true);

  const expectedRetrySkipped = [
    {
      source: "gamma",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ];
  assert.deepEqual(retryResult.skipped, expectedRetrySkipped);
  assert.deepEqual(
    retryResult.found.map((entry) => entry.source),
    ["alpha", "beta"],
  );

  const afterDeadline = explainParallelRetryResultRetractions(
    initial,
    retryResult,
    byId,
  );

  assert.deepEqual(
    afterDeadline.supported.map((row) => ({
      id: row.id,
      status: row.status,
      previousSources: row.previousSources,
      supportingSources: row.supportingSources,
      withdrawnSources: row.withdrawnSources,
      unattemptedSources: row.unattemptedSources,
      unresolvedSources: row.unresolvedSources,
    })),
    [
      {
        id: "delta-only",
        status: "supported",
        previousSources: ["delta"],
        supportingSources: ["delta"],
        withdrawnSources: [],
        unattemptedSources: ["delta"],
        unresolvedSources: [],
      },
      {
        id: "shared",
        status: "supported",
        previousSources: ["alpha", "beta", "delta", "gamma"],
        supportingSources: ["beta", "delta"],
        withdrawnSources: ["alpha"],
        unattemptedSources: ["delta"],
        unresolvedSources: expectedRetrySkipped,
      },
    ],
  );

  assert.deepEqual(
    afterDeadline.confirmedRemovals.map((row) => ({
      id: row.id,
      status: row.status,
      previousSources: row.previousSources,
      supportingSources: row.supportingSources,
      withdrawnSources: row.withdrawnSources,
      unattemptedSources: row.unattemptedSources,
      unresolvedSources: row.unresolvedSources,
    })),
    [
      {
        id: "alpha-only",
        status: "confirmed-removal",
        previousSources: ["alpha"],
        supportingSources: [],
        withdrawnSources: ["alpha"],
        unattemptedSources: [],
        unresolvedSources: [],
      },
      {
        id: "beta-only",
        status: "confirmed-removal",
        previousSources: ["beta"],
        supportingSources: [],
        withdrawnSources: ["beta"],
        unattemptedSources: [],
        unresolvedSources: [],
      },
    ],
  );

  assert.deepEqual(
    afterDeadline.unresolved.map((row) => ({
      id: row.id,
      status: row.status,
      previousSources: row.previousSources,
      supportingSources: row.supportingSources,
      withdrawnSources: row.withdrawnSources,
      unattemptedSources: row.unattemptedSources,
      unresolvedSources: row.unresolvedSources,
    })),
    [
      {
        id: "gamma-only",
        status: "unresolved",
        previousSources: ["gamma"],
        supportingSources: [],
        withdrawnSources: [],
        unattemptedSources: [],
        unresolvedSources: expectedRetrySkipped,
      },
    ],
  );

  assert.deepEqual(afterDeadline.skipped, retryResult.skipped);
  assert.deepEqual(afterDeadline.unattemptedSources, ["delta"]);
  assert.ok(!afterDeadline.unattemptedSources.includes("gamma"));
  assert.ok(!afterDeadline.skipped.some((entry) => entry.source === "delta"));

  // Snapshot earlier results before releasing the late response.
  const retrySnapshot = structuredClone(retryResult);
  const reportSnapshot = structuredClone(afterDeadline);
  const outcomesSnapshot = structuredClone(observedOutcomes);

  lateGamma.resolve({
    ok: true,
    results: [
      SHARED_HIT,
      { id: "gamma-only", name: "Gamma Exclusive" },
      { id: "late-only", name: "Late Gamma Hit" },
    ],
    more: false,
  });
  await lateGamma.promise;
  await flushMicrotasks();

  assert.deepEqual(retryResult, retrySnapshot);
  assert.deepEqual(observedOutcomes, outcomesSnapshot);
  assert.deepEqual(
    explainParallelRetryResultRetractions(initial, retryResult, byId),
    reportSnapshot,
  );
  assert.deepEqual(afterDeadline, reportSnapshot);

  // Run a subsequent successful retry for the same subset where gamma responds on time.
  const successfulRetry = await searchAllSources(
    [
      {
        source: "alpha",
        search: async () => ({ ok: true, results: [], more: false }),
      },
      {
        source: "beta",
        search: async () => ({
          ok: true,
          results: [SHARED_HIT],
          more: false,
        }),
      },
      {
        source: "gamma",
        search: async () => ({
          ok: true,
          results: [SHARED_HIT, { id: "gamma-only", name: "Gamma Exclusive" }],
          more: false,
        }),
      },
    ],
    "tool search",
    {
      timeLimitMs: 120,
      startTimer: timers.startTimer,
    },
  );

  assert.deepEqual(successfulRetry.skipped, []);
  assert.equal(timers.timers[2].cleared, true);

  const afterSuccess = explainParallelRetryResultRetractions(
    initial,
    successfulRetry,
    byId,
  );

  assert.deepEqual(afterSuccess.skipped, []);
  assert.deepEqual(afterSuccess.unresolved, []);
  assert.deepEqual(afterSuccess.unattemptedSources, ["delta"]);
  assert.deepEqual(
    afterSuccess.confirmedRemovals.map((row) => row.id),
    ["alpha-only", "beta-only"],
  );
  assert.deepEqual(
    afterSuccess.supported.map((row) => ({
      id: row.id,
      supportingSources: row.supportingSources,
      withdrawnSources: row.withdrawnSources,
      unattemptedSources: row.unattemptedSources,
      unresolvedSources: row.unresolvedSources,
    })),
    [
      {
        id: "delta-only",
        supportingSources: ["delta"],
        withdrawnSources: [],
        unattemptedSources: ["delta"],
        unresolvedSources: [],
      },
      {
        id: "gamma-only",
        supportingSources: ["gamma"],
        withdrawnSources: [],
        unattemptedSources: [],
        unresolvedSources: [],
      },
      {
        id: "shared",
        supportingSources: ["beta", "delta", "gamma"],
        withdrawnSources: ["alpha"],
        unattemptedSources: ["delta"],
        unresolvedSources: [],
      },
    ],
  );
});

test("keeps a previously skipped unattempted source separate from a retried source deadline", async () => {
  const timers = manualTimers();
  const initial = await searchAllSources(
    [
      {
        source: "alpha",
        search: async () => ({
          ok: true,
          results: [SHARED_HIT, { id: "alpha-only", name: "Alpha Exclusive" }],
          more: false,
        }),
      },
      {
        source: "beta",
        search: async () => ({
          ok: true,
          results: [SHARED_HIT, { id: "beta-only", name: "Beta Exclusive" }],
          more: false,
        }),
      },
      {
        source: "gamma",
        search: async () => ({
          ok: true,
          results: [SHARED_HIT, { id: "gamma-only", name: "Gamma Exclusive" }],
          more: false,
        }),
      },
      {
        source: "delta",
        search: async () => ({
          ok: false,
          kind: "limit-reached",
          message: "rate limited",
          retryAt: 900,
        }),
      },
    ],
    "tool search",
    {
      timeLimitMs: 100,
      startTimer: timers.startTimer,
    },
  );

  const lateGamma = deferred();
  const gammaStarted = deferred();
  const retryPromise = searchAllSources(
    [
      {
        source: "alpha",
        search: async () => ({ ok: true, results: [], more: false }),
      },
      {
        source: "beta",
        search: async () => ({
          ok: true,
          results: [SHARED_HIT],
          more: false,
        }),
      },
      {
        source: "gamma",
        search: () => {
          gammaStarted.resolve();
          return lateGamma.promise;
        },
      },
    ],
    "tool search",
    {
      timeLimitMs: 100,
      startTimer: timers.startTimer,
    },
  );

  await gammaStarted.promise;
  await flushMicrotasks();
  timers.fire(1);
  const retryResult = await retryPromise;

  const report = explainParallelRetryResultRetractions(
    initial,
    retryResult,
    byId,
  );

  assert.deepEqual(retryResult.skipped, [
    {
      source: "gamma",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assert.deepEqual(report.unattemptedSources, ["delta"]);
  assert.deepEqual(report.skipped, [
    {
      source: "delta",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 900,
    },
    {
      source: "gamma",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assert.deepEqual(
    report.unresolved.map((row) => row.id),
    ["gamma-only"],
  );
  assert.deepEqual(
    report.confirmedRemovals.map((row) => row.id),
    ["alpha-only", "beta-only"],
  );
  assert.deepEqual(
    report.supported.map((row) => row.id),
    ["shared"],
  );

  // Late response after timeout does not change the retry result or report.
  const snapshot = structuredClone(report);
  lateGamma.resolve({
    ok: true,
    results: [SHARED_HIT, { id: "gamma-only", name: "Gamma Exclusive" }],
    more: false,
  });
  await lateGamma.promise;
  await flushMicrotasks();

  assert.deepEqual(
    explainParallelRetryResultRetractions(initial, retryResult, byId),
    snapshot,
  );
});
