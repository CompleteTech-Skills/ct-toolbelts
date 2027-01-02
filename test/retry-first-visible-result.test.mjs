import assert from "node:assert/strict";
import test from "node:test";
import { recoverFirstPage } from "../packages/core/src/parallel-first-page-recovery.ts";
import { summarizeParallelFirstResultDelay } from "../packages/core/src/parallel-first-result-delay.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { buildSearchSourcePageReceipts } from "../packages/core/src/search-source-page-receipts.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function manualTimer(expectedMs) {
  let callback;
  let cleared = false;
  return {
    get cleared() {
      return cleared;
    },
    startTimer(next, ms) {
      assert.equal(ms, expectedMs);
      callback = next;
      return () => {
        cleared = true;
      };
    },
    fire() {
      assert.equal(typeof callback, "function");
      callback();
    },
  };
}

async function flush() {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

function toFirstPageSnapshot(result, round = 1) {
  return {
    found: result.found.map((entry) => ({
      source: entry.source,
      results: [...entry.results],
      more: entry.more,
    })),
    skipped: result.skipped.map((entry) => ({ ...entry })),
    progress: result.found.map((entry) => ({
      source: entry.source,
      page: 1,
      results: [...entry.results],
      more: entry.more,
    })),
    hasMore: result.found.some((entry) => entry.more),
    round,
  };
}

function rowIds(result) {
  return result.found.flatMap((entry) =>
    entry.results.map((row) => ({ source: entry.source, id: row.id })),
  );
}

function diffNewRows(previousResult, nextResult) {
  const seen = new Set(
    rowIds(previousResult).map(({ source, id }) => `${source}:${id}`),
  );
  return rowIds(nextResult).filter(
    ({ source, id }) => !seen.has(`${source}:${id}`),
  );
}

test("traces empty fast source, row-bearing second source, timed-out third source, failed retry, and recovery", async () => {
  const alphaDef = deferred();
  const betaDef = deferred();
  const gammaAttempt1 = deferred();
  const gammaAttempt2 = deferred();
  const gammaAttempt3 = deferred();
  const calls = [];
  let gammaCalls = 0;

  const sources = [
    {
      source: "alpha",
      search() {
        calls.push("alpha");
        return alphaDef.promise;
      },
    },
    {
      source: "beta",
      search() {
        calls.push("beta");
        return betaDef.promise;
      },
    },
    {
      source: "gamma",
      search(_request, signal) {
        gammaCalls += 1;
        calls.push(`gamma-${gammaCalls}`);
        signal?.addEventListener("abort", () => {});
        if (gammaCalls === 1) return gammaAttempt1.promise;
        if (gammaCalls === 2) return gammaAttempt2.promise;
        return gammaAttempt3.promise;
      },
    },
  ];

  const request = { text: "parallel retry", limit: 5, page: 1 };
  const attempt1Timer = manualTimer(30);
  const attempt1Observed = [];
  const attempt1Promise = searchAllSources(sources, request, {
    timeLimitMs: 30,
    startTimer: attempt1Timer.startTimer,
    onSource(outcome) {
      attempt1Observed.push(outcome.source);
    },
  });

  // Fastest source returns an empty page at t=5; second returns rows at t=12.
  alphaDef.resolve({ ok: true, results: [], more: false });
  await flush();
  betaDef.resolve({
    ok: true,
    results: [{ id: "b1" }, { id: "b2" }],
    more: true,
  });
  await flush();
  // Third source misses the deadline at t=30.
  attempt1Timer.fire();
  const attempt1Result = await attempt1Promise;

  assert.deepEqual(attempt1Observed, ["alpha", "beta", "gamma"]);
  assert.deepEqual(calls, ["alpha", "beta", "gamma-1"]);
  assert.deepEqual(attempt1Result.found, [
    { source: "alpha", results: [], more: false },
    { source: "beta", results: [{ id: "b1" }, { id: "b2" }], more: true },
  ]);
  assert.deepEqual(attempt1Result.skipped, [
    {
      source: "gamma",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);

  const attempt1Receipts = buildSearchSourcePageReceipts([
    toFirstPageSnapshot(attempt1Result, 1),
  ]);
  assert.deepEqual(attempt1Receipts.sources, [
    {
      source: "alpha",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 1,
      steps: [{ page: 1, newResultCount: 0 }],
    },
    {
      source: "beta",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 1,
      steps: [{ page: 1, newResultCount: 2 }],
    },
    {
      source: "gamma",
      firstSuccessfulPage: null,
      lastSuccessfulPage: null,
      steps: [],
      skipReason: "timeout",
      skipMessage: "Source search timed out.",
    },
  ]);

  const attempt1Delay = summarizeParallelFirstResultDelay(attempt1Receipts, [
    {
      source: "alpha",
      arrivals: [{ page: 1, at: 5 }],
      terminalAt: 5,
      terminalStatus: "completed",
    },
    {
      source: "beta",
      arrivals: [{ page: 1, at: 12 }],
      terminalAt: 12,
      terminalStatus: "completed",
    },
    {
      source: "gamma",
      arrivals: [],
      terminalAt: 30,
      terminalStatus: "timed-out",
    },
  ]);
  assert.deepEqual(attempt1Delay, {
    firstNonemptySuccess: { source: "beta", page: 1, at: 12 },
    finalCompletionAt: 30,
    waitingAfterFirstResultMs: 18,
    interveningUsablePageCount: 0,
    sourcesOutstandingAtFirstSuccess: ["gamma"],
    sourceTerminals: [
      { source: "alpha", status: "completed", at: 5 },
      { source: "beta", status: "completed", at: 12 },
      { source: "gamma", status: "timed-out", at: 30 },
    ],
    missingTimingSources: [],
    noHits: false,
  });

  // Rows already visible before any retry starts.
  const visibleAfterAttempt1 = rowIds(attempt1Result);
  assert.deepEqual(visibleAfterAttempt1, [
    { source: "beta", id: "b1" },
    { source: "beta", id: "b2" },
  ]);

  // Attempt 2: retry gamma, but it fails again with "offline".
  const attempt2Timer = manualTimer(25);
  const attempt2Promise = recoverFirstPage(
    sources,
    request,
    { request, result: attempt1Result },
    ["gamma"],
    { timeLimitMs: 25, startTimer: attempt2Timer.startTimer },
  );
  gammaAttempt2.resolve({
    ok: false,
    kind: "offline",
    message: "still unreachable",
  });
  const attempt2Snapshot = await attempt2Promise;

  assert.equal(attempt2Timer.cleared, true);
  assert.deepEqual(calls, ["alpha", "beta", "gamma-1", "gamma-2"]);
  // Earlier successes are preserved and skip reason stays while unrecovered.
  assert.deepEqual(attempt2Snapshot.result.found, attempt1Result.found);
  assert.deepEqual(attempt2Snapshot.result.skipped, [
    {
      source: "gamma",
      reason: "offline",
      message: "Source is offline.",
    },
  ]);
  assert.deepEqual(diffNewRows(attempt1Result, attempt2Snapshot.result), []);

  // Retry-only receipt for attempt 2 records only the retried source.
  const attempt2RetryReceipts = buildSearchSourcePageReceipts([
    toFirstPageSnapshot(
      { found: [], skipped: attempt2Snapshot.result.skipped },
      1,
    ),
  ]);
  const attempt2RetryDelay = summarizeParallelFirstResultDelay(
    attempt2RetryReceipts,
    [
      {
        source: "gamma",
        arrivals: [],
        terminalAt: 9,
        terminalStatus: "skipped",
      },
    ],
  );
  assert.deepEqual(attempt2RetryDelay, {
    firstNonemptySuccess: null,
    finalCompletionAt: 9,
    waitingAfterFirstResultMs: null,
    interveningUsablePageCount: 0,
    sourcesOutstandingAtFirstSuccess: [],
    sourceTerminals: [{ source: "gamma", status: "skipped", at: 9 }],
    missingTimingSources: [],
    noHits: true,
  });

  // Attempt 3: retry gamma and recover with rows; stale attempt-1 answer arrives later.
  const attempt3Timer = manualTimer(25);
  const attempt3Promise = recoverFirstPage(
    sources,
    request,
    attempt2Snapshot,
    ["gamma"],
    { timeLimitMs: 25, startTimer: attempt3Timer.startTimer },
  );
  gammaAttempt3.resolve({
    ok: true,
    results: [{ id: "g1" }, { id: "g2" }],
    more: false,
  });
  const attempt3Snapshot = await attempt3Promise;

  gammaAttempt1.resolve({
    ok: true,
    results: [{ id: "stale-gamma" }],
    more: false,
  });
  await flush();

  assert.equal(attempt3Timer.cleared, true);
  assert.deepEqual(calls, ["alpha", "beta", "gamma-1", "gamma-2", "gamma-3"]);
  // Skip reason disappears only after recovery succeeds; earlier successes remain.
  assert.deepEqual(attempt3Snapshot.result.skipped, []);
  assert.deepEqual(attempt3Snapshot.result.found, [
    { source: "alpha", results: [], more: false },
    { source: "beta", results: [{ id: "b1" }, { id: "b2" }], more: true },
    { source: "gamma", results: [{ id: "g1" }, { id: "g2" }], more: false },
  ]);

  // Distinguish already-visible rows from the first newly returned row.
  const newlyReturned = diffNewRows(attempt1Result, attempt3Snapshot.result);
  assert.deepEqual(newlyReturned, [
    { source: "gamma", id: "g1" },
    { source: "gamma", id: "g2" },
  ]);
  assert.deepEqual(newlyReturned[0], { source: "gamma", id: "g1" });

  // Retry-only receipt for attempt 3 isolates gamma's recovery delay.
  const attempt3RetryReceipts = buildSearchSourcePageReceipts([
    toFirstPageSnapshot(
      {
        found: attempt3Snapshot.result.found.filter(
          (entry) => entry.source === "gamma",
        ),
        skipped: [],
      },
      1,
    ),
  ]);
  const attempt3RetryDelay = summarizeParallelFirstResultDelay(
    attempt3RetryReceipts,
    [
      {
        source: "gamma",
        arrivals: [{ page: 1, at: 7 }],
        terminalAt: 7,
        terminalStatus: "completed",
      },
    ],
  );
  assert.deepEqual(attempt3RetryDelay, {
    firstNonemptySuccess: { source: "gamma", page: 1, at: 7 },
    finalCompletionAt: 7,
    waitingAfterFirstResultMs: 0,
    interveningUsablePageCount: 0,
    sourcesOutstandingAtFirstSuccess: [],
    sourceTerminals: [{ source: "gamma", status: "completed", at: 7 }],
    missingTimingSources: [],
    noHits: false,
  });

  // Cumulative receipts across attempt 1 and recovered snapshot keep beta as overall first hit.
  const combinedReceipts = buildSearchSourcePageReceipts([
    toFirstPageSnapshot(attempt1Result, 1),
    toFirstPageSnapshot(attempt3Snapshot.result, 2),
  ]);
  assert.deepEqual(combinedReceipts.sources, [
    {
      source: "alpha",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 1,
      steps: [{ page: 1, newResultCount: 0 }],
    },
    {
      source: "beta",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 1,
      steps: [{ page: 1, newResultCount: 2 }],
    },
    {
      source: "gamma",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 1,
      steps: [{ page: 1, newResultCount: 2 }],
    },
  ]);
  const combinedDelay = summarizeParallelFirstResultDelay(combinedReceipts, [
    {
      source: "alpha",
      arrivals: [{ page: 1, at: 5 }],
      terminalAt: 5,
      terminalStatus: "completed",
    },
    {
      source: "beta",
      arrivals: [{ page: 1, at: 12 }],
      terminalAt: 12,
      terminalStatus: "completed",
    },
    {
      source: "gamma",
      arrivals: [{ page: 1, at: 37 }],
      terminalAt: 37,
      terminalStatus: "completed",
    },
  ]);
  assert.deepEqual(combinedDelay.firstNonemptySuccess, {
    source: "beta",
    page: 1,
    at: 12,
  });
  assert.equal(combinedDelay.interveningUsablePageCount, 1);
  assert.equal(combinedDelay.waitingAfterFirstResultMs, 25);
  assert.deepEqual(combinedDelay.sourcesOutstandingAtFirstSuccess, ["gamma"]);
});

test("empty page recovery clears the skip reason without inventing a newly visible row", async () => {
  const retryDef = deferred();
  const sources = [
    {
      source: "alpha",
      search: async () => ({ ok: true, results: [], more: false }),
    },
    {
      source: "beta",
      search: async () => ({ ok: true, results: [{ id: "b1" }], more: false }),
    },
    {
      source: "gamma",
      search: () => retryDef.promise,
    },
  ];
  const request = { text: "empty recovery", page: 1 };
  const initialResult = {
    found: [
      { source: "alpha", results: [], more: false },
      { source: "beta", results: [{ id: "b1" }], more: false },
    ],
    skipped: [
      {
        source: "gamma",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ],
  };

  const timer = manualTimer(20);
  const recoveryPromise = recoverFirstPage(
    sources,
    request,
    { request, result: initialResult },
    ["gamma"],
    { timeLimitMs: 20, startTimer: timer.startTimer },
  );
  retryDef.resolve({ ok: true, results: [], more: false });
  const recovered = await recoveryPromise;

  assert.deepEqual(recovered.result.skipped, []);
  assert.deepEqual(recovered.result.found, [
    { source: "alpha", results: [], more: false },
    { source: "beta", results: [{ id: "b1" }], more: false },
    { source: "gamma", results: [], more: false },
  ]);
  assert.deepEqual(diffNewRows(initialResult, recovered.result), []);

  const retryReceipts = buildSearchSourcePageReceipts([
    toFirstPageSnapshot(
      {
        found: recovered.result.found.filter(
          (entry) => entry.source === "gamma",
        ),
        skipped: [],
      },
      1,
    ),
  ]);
  const retryDelay = summarizeParallelFirstResultDelay(retryReceipts, [
    {
      source: "gamma",
      arrivals: [{ page: 1, at: 6 }],
      terminalAt: 6,
      terminalStatus: "completed",
    },
  ]);
  assert.equal(retryDelay.firstNonemptySuccess, null);
  assert.equal(retryDelay.noHits, true);
  assert.equal(retryDelay.finalCompletionAt, 6);
  assert.equal(retryDelay.waitingAfterFirstResultMs, null);
});

test("aborted retry preserves the skip reason and earlier visible rows", async () => {
  const retryDef = deferred();
  const calls = [];
  const sources = [
    {
      source: "alpha",
      search: async () => {
        calls.push("alpha");
        return { ok: true, results: [], more: false };
      },
    },
    {
      source: "beta",
      search: async () => {
        calls.push("beta");
        return { ok: true, results: [{ id: "b1" }], more: false };
      },
    },
    {
      source: "gamma",
      search(_request, signal) {
        calls.push("gamma");
        signal?.addEventListener("abort", () => {});
        return retryDef.promise;
      },
    },
  ];
  const request = { text: "abort retry", page: 1 };
  const initialResult = {
    found: [
      { source: "alpha", results: [], more: false },
      { source: "beta", results: [{ id: "b1" }], more: false },
    ],
    skipped: [
      {
        source: "gamma",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ],
  };

  const controller = new AbortController();
  const timer = manualTimer(20);
  const pending = recoverFirstPage(
    sources,
    request,
    { request, result: initialResult },
    ["gamma"],
    {
      timeLimitMs: 20,
      signal: controller.signal,
      startTimer: timer.startTimer,
    },
  );
  controller.abort(new Error("user cancelled"));
  await assert.rejects(pending, /user cancelled/);
  retryDef.resolve({ ok: true, results: [{ id: "late-g1" }], more: false });
  await flush();

  assert.deepEqual(calls, ["gamma"]);
  assert.deepEqual(initialResult.skipped, [
    {
      source: "gamma",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assert.deepEqual(rowIds(initialResult), [{ source: "beta", id: "b1" }]);
});
