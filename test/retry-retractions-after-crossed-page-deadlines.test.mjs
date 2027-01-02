import assert from "node:assert/strict";
import test from "node:test";
import { compareLostSourcePages } from "../packages/core/src/parallel-deadline-lost-pages.ts";
import { explainParallelRetryResultRetractions } from "../packages/core/src/parallel-retry-result-retractions.ts";
import { retrySkippedSources } from "../packages/core/src/parallel-search-progressive-retry.ts";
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

function fakeTimer() {
  const timers = [];
  return {
    timers,
    startTimer(callback, ms) {
      const timer = { callback, ms, cleared: 0, fired: 0 };
      timers.push(timer);
      return () => {
        timer.cleared += 1;
      };
    },
    fire(index) {
      const timer = timers[index];
      assert.ok(timer, `expected timer ${index}`);
      timer.fired += 1;
      timer.callback();
    },
  };
}

async function flushMicrotasks(turns = 6) {
  for (let index = 0; index < turns; index += 1) {
    await Promise.resolve();
  }
}

const byId = (item) => item.id;

/**
 * Build a cumulative per-source SearchAllResult suitable for
 * explainParallelRetryResultRetractions by keeping skipped sources out of
 * `found` (lifecycle snapshots retain prior rows for skipped sources in
 * `progress`, while retraction reports disallow duplicate source names).
 */
function cumulativeSnapshot(lifecycleSnapshot) {
  const skippedNames = new Set(
    lifecycleSnapshot.skipped.map((entry) => entry.source),
  );
  return {
    found: lifecycleSnapshot.progress
      .filter((entry) => !skippedNames.has(entry.source))
      .map((entry) => ({
        source: entry.source,
        results: structuredClone([...entry.results]),
        more: entry.more,
      })),
    skipped: lifecycleSnapshot.skipped.map((entry) => ({ ...entry })),
  };
}

function summarizeRows(rows) {
  return rows.map((row) => ({
    id: row.id,
    status: row.status,
    previousSources: row.previousSources,
    supportingSources: row.supportingSources,
    withdrawnSources: row.withdrawnSources,
    unattemptedSources: row.unattemptedSources,
    unresolvedSources: row.unresolvedSources.map(({ source, reason }) => ({
      source,
      reason,
    })),
  }));
}

function cloneReport(report) {
  return structuredClone({
    supported: report.supported,
    confirmedRemovals: report.confirmedRemovals,
    unresolved: report.unresolved,
    skipped: report.skipped,
    unattemptedSources: report.unattemptedSources,
  });
}

test("tracks retractions across two crossed continuation deadlines and a third source supplying a shared hit later", async () => {
  const alphaPage2 = deferred();
  const betaPage3 = deferred();
  const timer = fakeTimer();
  const calls = [];
  const signals = new Map();

  let alphaPage2Attempts = 0;
  let betaPage3Attempts = 0;

  const sources = ["alpha", "beta", "gamma"].map((source) => ({
    source,
    search(input, signal) {
      const attempt =
        source === "alpha" && input.page === 2
          ? (alphaPage2Attempts += 1)
          : source === "beta" && input.page === 3
            ? (betaPage3Attempts += 1)
            : 1;
      const key = `${source}:${input.page}#${attempt}`;
      calls.push(key);
      const record = { signal, abortEvents: 0 };
      signal.addEventListener("abort", () => {
        record.abortEvents += 1;
      });
      signals.set(key, record);

      if (input.page === 1) {
        if (source === "alpha") {
          return Promise.resolve({
            ok: true,
            results: [
              { id: "shared", name: "Shared Hit" },
              { id: "alpha-1", name: "Alpha Page 1" },
            ],
            more: true,
          });
        }
        if (source === "beta") {
          return Promise.resolve({
            ok: true,
            results: [
              { id: "shared", name: "Shared Hit" },
              { id: "beta-1", name: "Beta Page 1" },
            ],
            more: true,
          });
        }
        return Promise.resolve({
          ok: true,
          results: [{ id: "gamma-1", name: "Gamma Page 1" }],
          more: true,
        });
      }

      if (source === "alpha" && input.page === 2) {
        if (attempt === 1) return alphaPage2.promise;
        // Retry succeeds with alpha-1 preserved cumulatively by caller,
        // and omits "shared" from the retried response.
        return Promise.resolve({
          ok: true,
          results: [{ id: "alpha-retry-2", name: "Alpha Retry Page 2" }],
          more: false,
        });
      }

      if (source === "beta" && input.page === 2) {
        return Promise.resolve({
          ok: true,
          results: [{ id: "beta-2", name: "Beta Page 2" }],
          more: true,
        });
      }

      if (source === "gamma" && input.page === 2) {
        // Third source supplies the shared result only on a later page.
        return Promise.resolve({
          ok: true,
          results: [
            { id: "shared", name: "Shared Hit" },
            { id: "gamma-2", name: "Gamma Page 2" },
          ],
          more: true,
        });
      }

      if (source === "beta" && input.page === 3) {
        if (attempt === 1) return betaPage3.promise;
        return Promise.resolve({
          ok: true,
          results: [{ id: "beta-retry-3", name: "Beta Retry Page 3" }],
          more: false,
        });
      }

      if (source === "gamma" && input.page === 3) {
        return Promise.resolve({
          ok: true,
          results: [{ id: "gamma-3", name: "Gamma Page 3" }],
          more: false,
        });
      }

      assert.fail(`unexpected request ${key}`);
    },
  }));

  // Page 1: all three sources succeed and advertise more pages.
  const lifecycle = await startSearchPageLifecycle(
    sources,
    { text: "tool-query" },
    { timeLimitMs: 100, startTimer: timer.startTimer },
  );
  const page1 = lifecycle.snapshot();
  assert.equal(page1.round, 1);
  assert.equal(page1.hasMore, true);
  assert.deepEqual(page1.skipped, []);

  // Page 2: alpha misses deadline #1 (31ms); beta and gamma advance;
  // gamma introduces "shared" on page 2.
  const page2Pending = lifecycle.next({
    timeLimitMs: 31,
    startTimer: timer.startTimer,
  });
  await flushMicrotasks();
  timer.fire(1);
  const afterPage2 = await page2Pending;
  const afterPage2More = lifecycle.lastSuccessfulMoreBySource();
  const afterPage2Copy = structuredClone(afterPage2);

  const lostPage2 = compareLostSourcePages(page1, afterPage2);
  assert.deepEqual(lostPage2.skipped, [
    {
      source: "alpha",
      reason: "timeout",
      lastSuccessfulPage: 1,
      availableRows: 2,
      moreAdvertised: true,
      answered: true,
    },
  ]);
  assert.deepEqual(lostPage2.successfulPeers, [
    { source: "beta", page: 2, availableRows: 3, more: true },
    { source: "gamma", page: 2, availableRows: 3, more: true },
  ]);
  assert.deepEqual(lostPage2.completedSources, []);

  const retractionAfterPage2 = explainParallelRetryResultRetractions(
    cumulativeSnapshot(page1),
    cumulativeSnapshot(afterPage2),
    byId,
  );
  const retractionAfterPage2Copy = cloneReport(retractionAfterPage2);

  assert.deepEqual(
    retractionAfterPage2.skipped.map(({ source, reason }) => ({
      source,
      reason,
    })),
    lostPage2.skipped.map(({ source, reason }) => ({ source, reason })),
  );
  assert.deepEqual(retractionAfterPage2.unattemptedSources, []);
  assert.deepEqual(retractionAfterPage2.confirmedRemovals, []);
  assert.deepEqual(summarizeRows(retractionAfterPage2.unresolved), [
    {
      id: "alpha-1",
      status: "unresolved",
      previousSources: ["alpha"],
      supportingSources: [],
      withdrawnSources: [],
      unattemptedSources: [],
      unresolvedSources: [{ source: "alpha", reason: "timeout" }],
    },
  ]);
  assert.deepEqual(summarizeRows(retractionAfterPage2.supported), [
    {
      id: "beta-1",
      status: "supported",
      previousSources: ["beta"],
      supportingSources: ["beta"],
      withdrawnSources: [],
      unattemptedSources: [],
      unresolvedSources: [],
    },
    {
      id: "gamma-1",
      status: "supported",
      previousSources: ["gamma"],
      supportingSources: ["gamma"],
      withdrawnSources: [],
      unattemptedSources: [],
      unresolvedSources: [],
    },
    {
      id: "shared",
      status: "supported",
      previousSources: ["alpha", "beta"],
      supportingSources: ["beta", "gamma"],
      withdrawnSources: [],
      unattemptedSources: [],
      unresolvedSources: [{ source: "alpha", reason: "timeout" }],
    },
  ]);

  // Page 3: alpha is already skipped; beta misses a different deadline (47ms);
  // gamma completes with page 3.
  const page3Pending = lifecycle.next({
    timeLimitMs: 47,
    startTimer: timer.startTimer,
  });
  await flushMicrotasks();
  timer.fire(2);
  const afterPage3 = await page3Pending;
  const afterPage3Copy = structuredClone(afterPage3);

  const lostPage3 = compareLostSourcePages(
    afterPage2,
    afterPage3,
    afterPage2More,
  );
  assert.deepEqual(lostPage3.skipped, [
    {
      source: "alpha",
      reason: "timeout",
      lastSuccessfulPage: 1,
      availableRows: 2,
      moreAdvertised: true,
      answered: true,
    },
    {
      source: "beta",
      reason: "timeout",
      lastSuccessfulPage: 2,
      availableRows: 3,
      moreAdvertised: true,
      answered: true,
    },
  ]);
  assert.deepEqual(lostPage3.successfulPeers, []);
  assert.deepEqual(lostPage3.completedSources, [
    { source: "gamma", page: 3, availableRows: 4 },
  ]);

  const retractionAfterPage3 = explainParallelRetryResultRetractions(
    cumulativeSnapshot(afterPage2),
    cumulativeSnapshot(afterPage3),
    byId,
  );
  const retractionAfterPage3Copy = cloneReport(retractionAfterPage3);

  assert.deepEqual(
    retractionAfterPage3.skipped.map(({ source, reason }) => ({
      source,
      reason,
    })),
    lostPage3.skipped.map(({ source, reason }) => ({ source, reason })),
  );
  assert.deepEqual(retractionAfterPage3.unattemptedSources, []);
  assert.deepEqual(retractionAfterPage3.confirmedRemovals, []);
  assert.deepEqual(summarizeRows(retractionAfterPage3.unresolved), [
    {
      id: "beta-1",
      status: "unresolved",
      previousSources: ["beta"],
      supportingSources: [],
      withdrawnSources: [],
      unattemptedSources: [],
      unresolvedSources: [{ source: "beta", reason: "timeout" }],
    },
    {
      id: "beta-2",
      status: "unresolved",
      previousSources: ["beta"],
      supportingSources: [],
      withdrawnSources: [],
      unattemptedSources: [],
      unresolvedSources: [{ source: "beta", reason: "timeout" }],
    },
  ]);
  // Earlier gamma pages remain supported when page 3 completes, and "shared"
  // stays supported solely through gamma even though alpha and beta timed out.
  assert.deepEqual(summarizeRows(retractionAfterPage3.supported), [
    {
      id: "gamma-1",
      status: "supported",
      previousSources: ["gamma"],
      supportingSources: ["gamma"],
      withdrawnSources: [],
      unattemptedSources: [],
      unresolvedSources: [],
    },
    {
      id: "gamma-2",
      status: "supported",
      previousSources: ["gamma"],
      supportingSources: ["gamma"],
      withdrawnSources: [],
      unattemptedSources: [],
      unresolvedSources: [],
    },
    {
      id: "shared",
      status: "supported",
      previousSources: ["beta", "gamma"],
      supportingSources: ["gamma"],
      withdrawnSources: [],
      unattemptedSources: [],
      unresolvedSources: [{ source: "beta", reason: "timeout" }],
    },
  ]);

  // Retry 1: retry only alpha page 2 while leaving beta skipped.
  const alphaRetryInput = {
    found: [
      {
        source: "gamma",
        results: [...afterPage3.progress[2].results],
        more: false,
      },
    ],
    skipped: afterPage3.skipped.map((entry) => ({ ...entry })),
  };
  const afterAlphaRetry = await retrySkippedSources(
    sources,
    { text: "tool-query", page: 2 },
    alphaRetryInput,
    ["alpha"],
    { timeLimitMs: 50 },
  );
  // Build cumulative snapshot by prepending alpha's earlier page 1 rows
  // (excluding "shared" from alpha's retried response to exercise omission).
  const alphaPriorRows = afterPage2.progress
    .find((entry) => entry.source === "alpha")
    .results.filter((item) => item.id !== "shared");
  const afterAlphaRetryCumulative = {
    found: [
      {
        source: "alpha",
        results: [
          ...alphaPriorRows,
          ...afterAlphaRetry.found.find((entry) => entry.source === "alpha")
            .results,
        ],
        more: false,
      },
      {
        source: "gamma",
        results: [...afterPage3.progress[2].results],
        more: false,
      },
    ],
    skipped: afterAlphaRetry.skipped,
  };

  // Compare page 1 -> retry 1 where beta is absent (unattempted) so one report
  // verifies skipped vs unattempted vs successful response omitting a row.
  const partialRetryWithoutBeta = {
    found: afterAlphaRetryCumulative.found,
    skipped: [],
  };
  const partialReport = explainParallelRetryResultRetractions(
    cumulativeSnapshot(page1),
    partialRetryWithoutBeta,
    byId,
  );
  assert.deepEqual(partialReport.unattemptedSources, ["beta"]);
  assert.deepEqual(partialReport.skipped, []);
  assert.deepEqual(partialReport.confirmedRemovals, []);
  assert.deepEqual(partialReport.unresolved, []);
  assert.deepEqual(summarizeRows(partialReport.supported), [
    {
      id: "alpha-1",
      status: "supported",
      previousSources: ["alpha"],
      supportingSources: ["alpha"],
      withdrawnSources: [],
      unattemptedSources: [],
      unresolvedSources: [],
    },
    {
      id: "beta-1",
      status: "supported",
      previousSources: ["beta"],
      supportingSources: ["beta"],
      withdrawnSources: [],
      unattemptedSources: ["beta"],
      unresolvedSources: [],
    },
    {
      id: "gamma-1",
      status: "supported",
      previousSources: ["gamma"],
      supportingSources: ["gamma"],
      withdrawnSources: [],
      unattemptedSources: [],
      unresolvedSources: [],
    },
    {
      id: "shared",
      status: "supported",
      previousSources: ["alpha", "beta"],
      supportingSources: ["beta", "gamma"],
      withdrawnSources: ["alpha"],
      unattemptedSources: ["beta"],
      unresolvedSources: [],
    },
  ]);

  // Retry 2: retry beta page 3 while keeping beta-1 (earlier page) and omitting
  // beta-2 and "shared" on the cumulative result.
  const afterBetaRetry = await retrySkippedSources(
    sources,
    { text: "tool-query", page: 3 },
    afterAlphaRetry,
    ["beta"],
    { timeLimitMs: 50 },
  );
  assert.deepEqual(afterBetaRetry.skipped, []);
  const betaPage1Only = afterPage2.progress
    .find((entry) => entry.source === "beta")
    .results.filter((item) => item.id === "beta-1");
  const afterBetaRetryCumulative = {
    found: [
      afterAlphaRetryCumulative.found[0],
      {
        source: "beta",
        results: [
          ...betaPage1Only,
          ...afterBetaRetry.found.find((entry) => entry.source === "beta")
            .results,
        ],
        more: false,
      },
      afterAlphaRetryCumulative.found[1],
    ],
    skipped: [],
  };

  // Comparing cumulative page 2 (all three prior sources) against retry 2:
  // beta-1 remains supported, beta-2 is a confirmed removal, and "shared"
  // stays supported through gamma with alpha and beta both withdrawn.
  const finalReport = explainParallelRetryResultRetractions(
    {
      found: afterPage2.progress.map((entry) => ({
        source: entry.source,
        results: [...entry.results],
        more: entry.more,
      })),
      skipped: [],
    },
    afterBetaRetryCumulative,
    byId,
  );
  assert.deepEqual(finalReport.skipped, []);
  assert.deepEqual(finalReport.unattemptedSources, []);
  assert.deepEqual(finalReport.unresolved, []);
  assert.deepEqual(summarizeRows(finalReport.confirmedRemovals), [
    {
      id: "beta-2",
      status: "confirmed-removal",
      previousSources: ["beta"],
      supportingSources: [],
      withdrawnSources: ["beta"],
      unattemptedSources: [],
      unresolvedSources: [],
    },
  ]);
  assert.deepEqual(summarizeRows(finalReport.supported), [
    {
      id: "alpha-1",
      status: "supported",
      previousSources: ["alpha"],
      supportingSources: ["alpha"],
      withdrawnSources: [],
      unattemptedSources: [],
      unresolvedSources: [],
    },
    {
      id: "beta-1",
      status: "supported",
      previousSources: ["beta"],
      supportingSources: ["beta"],
      withdrawnSources: [],
      unattemptedSources: [],
      unresolvedSources: [],
    },
    {
      id: "gamma-1",
      status: "supported",
      previousSources: ["gamma"],
      supportingSources: ["gamma"],
      withdrawnSources: [],
      unattemptedSources: [],
      unresolvedSources: [],
    },
    {
      id: "gamma-2",
      status: "supported",
      previousSources: ["gamma"],
      supportingSources: ["gamma"],
      withdrawnSources: [],
      unattemptedSources: [],
      unresolvedSources: [],
    },
    {
      id: "shared",
      status: "supported",
      previousSources: ["alpha", "beta", "gamma"],
      supportingSources: ["gamma"],
      withdrawnSources: ["alpha", "beta"],
      unattemptedSources: [],
      unresolvedSources: [],
    },
  ]);

  // Late settlement of both timed-out continuations must not alter any
  // previously emitted lifecycle snapshot or retraction report.
  alphaPage2.resolve({
    ok: true,
    results: [{ id: "late-alpha", name: "Late Alpha" }],
    more: true,
  });
  betaPage3.resolve({
    ok: true,
    results: [{ id: "late-beta", name: "Late Beta" }],
    more: true,
  });
  await flushMicrotasks();

  assert.deepEqual(lifecycle.snapshot(), afterPage3Copy);
  assert.deepEqual(afterPage2, afterPage2Copy);
  assert.deepEqual(afterPage3, afterPage3Copy);
  assert.deepEqual(cloneReport(retractionAfterPage2), retractionAfterPage2Copy);
  assert.deepEqual(cloneReport(retractionAfterPage3), retractionAfterPage3Copy);

  assert.equal(signals.get("alpha:2#1").signal.aborted, true);
  assert.equal(signals.get("alpha:2#1").abortEvents, 1);
  assert.equal(signals.get("beta:3#1").signal.aborted, true);
  assert.equal(signals.get("beta:3#1").abortEvents, 1);
  assert.equal(signals.get("beta:2#1").signal.aborted, false);
  assert.equal(signals.get("gamma:2#1").signal.aborted, false);
  assert.equal(signals.get("gamma:3#1").signal.aborted, false);
  assert.equal(signals.get("alpha:2#2").signal.aborted, false);
  assert.equal(signals.get("beta:3#2").signal.aborted, false);

  assert.deepEqual(
    timer.timers.map(({ ms, cleared, fired }) => ({ ms, cleared, fired })),
    [
      { ms: 100, cleared: 1, fired: 0 },
      { ms: 31, cleared: 1, fired: 1 },
      { ms: 47, cleared: 1, fired: 1 },
    ],
  );
  assert.deepEqual(calls, [
    "alpha:1#1",
    "beta:1#1",
    "gamma:1#1",
    "alpha:2#1",
    "beta:2#1",
    "gamma:2#1",
    "beta:3#1",
    "gamma:3#1",
    "alpha:2#2",
    "beta:3#2",
  ]);
});

test("cumulative per-source snapshots prevent page-2 completion from withdrawing page-1 evidence", async () => {
  const timer = fakeTimer();
  const sources = ["alpha", "beta"].map((source) => ({
    source,
    search(input) {
      if (input.page === 1) {
        return Promise.resolve({
          ok: true,
          results: [{ id: `${source}-p1`, name: `${source} 1` }],
          more: true,
        });
      }
      if (input.page === 2) {
        return Promise.resolve({
          ok: true,
          results: [{ id: `${source}-p2`, name: `${source} 2` }],
          more: false,
        });
      }
      assert.fail(`unexpected request ${source}:${input.page}`);
    },
  }));

  const lifecycle = await startSearchPageLifecycle(
    sources,
    { text: "q" },
    { timeLimitMs: 40, startTimer: timer.startTimer },
  );
  const page1 = lifecycle.snapshot();
  const page2 = await lifecycle.next({
    timeLimitMs: 40,
    startTimer: timer.startTimer,
  });

  const lost = compareLostSourcePages(page1, page2);
  assert.deepEqual(lost.skipped, []);
  assert.deepEqual(lost.successfulPeers, []);
  assert.deepEqual(lost.completedSources, [
    { source: "alpha", page: 2, availableRows: 2 },
    { source: "beta", page: 2, availableRows: 2 },
  ]);

  const cumulativeReport = explainParallelRetryResultRetractions(
    cumulativeSnapshot(page1),
    cumulativeSnapshot(page2),
    byId,
  );
  assert.deepEqual(cumulativeReport.confirmedRemovals, []);
  assert.deepEqual(cumulativeReport.unresolved, []);
  assert.deepEqual(
    summarizeRows(cumulativeReport.supported).map((row) => ({
      id: row.id,
      status: row.status,
      withdrawnSources: row.withdrawnSources,
    })),
    [
      { id: "alpha-p1", status: "supported", withdrawnSources: [] },
      { id: "beta-p1", status: "supported", withdrawnSources: [] },
    ],
  );
});

test("late rejection of a timed-out continuation leaves prior snapshots and reports unchanged", async () => {
  const slowAlpha = deferred();
  const timer = fakeTimer();
  const sources = ["alpha", "beta"].map((source) => ({
    source,
    search(input) {
      if (input.page === 1) {
        return Promise.resolve({
          ok: true,
          results: [{ id: `${source}-p1`, name: `${source} 1` }],
          more: true,
        });
      }
      if (source === "alpha" && input.page === 2) return slowAlpha.promise;
      return Promise.resolve({
        ok: true,
        results: [{ id: "beta-p2", name: "beta 2" }],
        more: false,
      });
    },
  }));

  const lifecycle = await startSearchPageLifecycle(
    sources,
    { text: "q" },
    { timeLimitMs: 50, startTimer: timer.startTimer },
  );
  const page1 = lifecycle.snapshot();
  const pending = lifecycle.next({
    timeLimitMs: 29,
    startTimer: timer.startTimer,
  });
  await flushMicrotasks();
  timer.fire(1);
  const after = await pending;
  const afterCopy = structuredClone(after);

  const report = explainParallelRetryResultRetractions(
    cumulativeSnapshot(page1),
    cumulativeSnapshot(after),
    byId,
  );
  const reportCopy = cloneReport(report);

  slowAlpha.reject(new Error("late failure after deadline"));
  await flushMicrotasks();

  assert.deepEqual(lifecycle.snapshot(), afterCopy);
  assert.deepEqual(cloneReport(report), reportCopy);
});
