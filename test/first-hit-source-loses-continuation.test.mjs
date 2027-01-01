import assert from "node:assert/strict";
import test from "node:test";
import { compareLostSourcePages } from "../packages/core/src/parallel-deadline-lost-pages.ts";
import { summarizeParallelFirstResultDelay } from "../packages/core/src/parallel-first-result-delay.ts";
import { startSearchPageLifecycle } from "../packages/core/src/search-page-lifecycle.ts";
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

function createControlledClock() {
  let now = 0;
  let nextId = 1;
  const timers = new Map();

  return {
    now() {
      return now;
    },
    startTimer(callback, ms) {
      const id = nextId++;
      timers.set(id, { callback, at: now + ms });
      return () => {
        timers.delete(id);
      };
    },
    advanceTo(targetMs) {
      if (targetMs < now) {
        throw new RangeError("Controlled clock cannot move backwards.");
      }
      while (true) {
        let earliestId;
        let earliest;
        for (const [id, timer] of timers) {
          if (
            timer.at <= targetMs &&
            (earliest === undefined || timer.at < earliest.at)
          ) {
            earliestId = id;
            earliest = timer;
          }
        }
        if (earliest === undefined) break;
        timers.delete(earliestId);
        now = earliest.at;
        earliest.callback();
      }
      now = targetMs;
    },
    pendingCount() {
      return timers.size;
    },
  };
}

async function flushMicrotasks(turns = 6) {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

test("first-hit source losing its continuation deadline reconciles delay summary and lost-page report", async () => {
  const clock = createControlledClock();
  const round1LimitMs = 30;
  const round2LimitMs = 25;

  const calls = [];
  const arrivalsBySource = new Map();
  const terminalsBySource = new Map();
  const signals = {};

  const recordArrival = (source, page) => {
    const entries = arrivalsBySource.get(source) ?? [];
    entries.push({ page, at: clock.now() });
    arrivalsBySource.set(source, entries);
  };

  const recordTerminal = (source, status) => {
    terminalsBySource.set(source, { status, at: clock.now() });
  };

  // Scripted responses controlled explicitly with deferred promises.
  const emptyPage1 = deferred();
  const emptyPage2 = deferred();
  const firstHitPage1 = deferred();
  const firstHitPage2 = deferred();
  const peerMidPage1 = deferred();
  const peerMidPage2 = deferred();
  const neverPage1 = deferred();

  const sources = [
    {
      source: "empty-peer",
      search(input) {
        calls.push([this.source, input.page]);
        return input.page === 1 ? emptyPage1.promise : emptyPage2.promise;
      },
    },
    {
      source: "first-hit",
      search(input, signal) {
        calls.push([this.source, input.page]);
        if (input.page === 2) signals.firstHitPage2 = signal;
        return input.page === 1 ? firstHitPage1.promise : firstHitPage2.promise;
      },
    },
    {
      source: "peer-mid",
      search(input) {
        calls.push([this.source, input.page]);
        return input.page === 1 ? peerMidPage1.promise : peerMidPage2.promise;
      },
    },
    {
      source: "never-answers",
      search(input, signal) {
        calls.push([this.source, input.page]);
        signals.neverPage1 = signal;
        return neverPage1.promise;
      },
    },
  ];

  // Round 1 starts at t = 0 with a 30 ms deadline.
  const round1Pending = startSearchPageLifecycle(
    sources,
    { text: "tool search" },
    { timeLimitMs: round1LimitMs, startTimer: clock.startTimer },
  );
  await flushMicrotasks();

  // t = 5: empty-peer answers first, but with zero rows.
  clock.advanceTo(5);
  recordArrival("empty-peer", 1);
  emptyPage1.resolve({ ok: true, results: [], more: true });
  await flushMicrotasks();

  // t = 10: first-hit is the first source to supply useful rows.
  clock.advanceTo(10);
  recordArrival("first-hit", 1);
  firstHitPage1.resolve({
    ok: true,
    results: [
      { id: "fh-1", source: "first-hit" },
      { id: "fh-2", source: "first-hit" },
    ],
    more: true,
  });
  await flushMicrotasks();

  // t = 18: peer-mid returns useful page 1 and advertises more.
  clock.advanceTo(18);
  recordArrival("peer-mid", 1);
  peerMidPage1.resolve({
    ok: true,
    results: [{ id: "pm-1", source: "peer-mid" }],
    more: true,
  });
  await flushMicrotasks();

  // t = 30: round 1 deadline expires while never-answers is still pending.
  clock.advanceTo(30);
  const lifecycle = await round1Pending;
  recordTerminal("never-answers", "timed-out");

  assert.equal(signals.neverPage1.aborted, true);
  assert.equal(clock.pendingCount(), 0);

  const round1 = lifecycle.snapshot();
  assert.equal(round1.round, 1);
  assert.equal(round1.hasMore, true);
  assert.deepEqual(round1.skipped, [
    {
      source: "never-answers",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);

  // Round 2 starts at t = 30 with a 25 ms deadline (expires at t = 55).
  const round2Pending = lifecycle.next({
    timeLimitMs: round2LimitMs,
    startTimer: clock.startTimer,
  });
  await flushMicrotasks();

  // t = 36: empty-peer finishes page 2 with no rows.
  clock.advanceTo(36);
  recordArrival("empty-peer", 2);
  recordTerminal("empty-peer", "completed");
  emptyPage2.resolve({ ok: true, results: [], more: false });
  await flushMicrotasks();

  // t = 40: peer-mid finishes between first-hit's first success (t = 10)
  // and first-hit's continuation timeout (t = 55).
  clock.advanceTo(40);
  recordArrival("peer-mid", 2);
  recordTerminal("peer-mid", "completed");
  peerMidPage2.resolve({
    ok: true,
    results: [{ id: "pm-2", source: "peer-mid" }],
    more: false,
  });
  await flushMicrotasks();

  // t = 55: round 2 deadline expires; first-hit loses its continuation.
  clock.advanceTo(55);
  const round2 = await round2Pending;
  recordTerminal("first-hit", "timed-out");

  assert.equal(signals.firstHitPage2.aborted, true);
  assert.equal(clock.pendingCount(), 0);
  assert.equal(round2.round, 2);
  assert.equal(round2.hasMore, false);

  // Build actual page receipts from the real lifecycle snapshots.
  const pageReceipts = buildSearchSourcePageReceipts([round1, round2]);
  const timings = pageReceipts.sources.map((entry) => {
    const terminal = terminalsBySource.get(entry.source);
    return {
      source: entry.source,
      arrivals: arrivalsBySource.get(entry.source) ?? [],
      terminalAt: terminal.at,
      terminalStatus: terminal.status,
    };
  });

  const delaySummary = summarizeParallelFirstResultDelay(pageReceipts, timings);
  const lostPages = compareLostSourcePages(
    round1,
    round2,
    lifecycle.lastSuccessfulMoreBySource(),
  );

  // Original useful rows from first-hit remain attributable across snapshots,
  // receipts, and the lost-page report.
  assert.deepEqual(round2.found, [
    { source: "empty-peer", results: [], more: false },
    {
      source: "first-hit",
      results: [
        { id: "fh-1", source: "first-hit" },
        { id: "fh-2", source: "first-hit" },
      ],
      more: false,
    },
    {
      source: "peer-mid",
      results: [
        { id: "pm-1", source: "peer-mid" },
        { id: "pm-2", source: "peer-mid" },
      ],
      more: false,
    },
  ]);

  assert.deepEqual(lostPages, {
    skipped: [
      {
        source: "first-hit",
        reason: "timeout",
        lastSuccessfulPage: 1,
        availableRows: 2,
        moreAdvertised: true,
        answered: true,
      },
      {
        source: "never-answers",
        reason: "timeout",
        lastSuccessfulPage: null,
        availableRows: 0,
        moreAdvertised: false,
        answered: false,
      },
    ],
    successfulPeers: [],
    completedSources: [
      { source: "empty-peer", page: 2, availableRows: 0 },
      { source: "peer-mid", page: 2, availableRows: 2 },
    ],
  });

  assert.deepEqual(delaySummary, {
    firstNonemptySuccess: { source: "first-hit", page: 1, at: 10 },
    finalCompletionAt: 55,
    waitingAfterFirstResultMs: 45,
    interveningUsablePageCount: 2,
    sourcesOutstandingAtFirstSuccess: [
      "empty-peer",
      "first-hit",
      "never-answers",
      "peer-mid",
    ],
    sourceTerminals: [
      { source: "empty-peer", status: "completed", at: 36 },
      { source: "first-hit", status: "timed-out", at: 55 },
      { source: "never-answers", status: "timed-out", at: 30 },
      { source: "peer-mid", status: "completed", at: 40 },
    ],
    missingTimingSources: [],
    noHits: false,
  });

  // Reconcile summarizeParallelFirstResultDelay with compareLostSourcePages.
  const timedOutFromDelay = delaySummary.sourceTerminals
    .filter(({ status }) => status === "timed-out")
    .map(({ source }) => source)
    .sort();
  const timedOutFromLostPages = lostPages.skipped
    .filter(({ reason }) => reason === "timeout")
    .map(({ source }) => source)
    .sort();
  assert.deepEqual(timedOutFromDelay, timedOutFromLostPages);

  const completedFromDelay = delaySummary.sourceTerminals
    .filter(({ status }) => status === "completed")
    .map(({ source }) => source)
    .sort();
  const completedFromLostPages = lostPages.completedSources
    .map(({ source }) => source)
    .sort();
  assert.deepEqual(completedFromDelay, completedFromLostPages);

  const firstHitTerminal = delaySummary.sourceTerminals.find(
    ({ source }) => source === delaySummary.firstNonemptySuccess?.source,
  );
  const peerMidTerminal = delaySummary.sourceTerminals.find(
    ({ source }) => source === "peer-mid",
  );
  assert.equal(firstHitTerminal.status, "timed-out");
  assert.ok(
    delaySummary.firstNonemptySuccess.at < peerMidTerminal.at &&
      peerMidTerminal.at < firstHitTerminal.at,
  );

  // Page receipts agree with both reports on rows and skip reasons.
  const receiptBySource = new Map(
    pageReceipts.sources.map((entry) => [entry.source, entry]),
  );
  assert.deepEqual(receiptBySource.get("first-hit"), {
    source: "first-hit",
    firstSuccessfulPage: 1,
    lastSuccessfulPage: 1,
    steps: [{ page: 1, newResultCount: 2 }],
    skipReason: "timeout",
    skipMessage: "Source search timed out.",
  });
  assert.deepEqual(receiptBySource.get("never-answers"), {
    source: "never-answers",
    firstSuccessfulPage: null,
    lastSuccessfulPage: null,
    steps: [],
    skipReason: "timeout",
    skipMessage: "Source search timed out.",
  });
  assert.deepEqual(receiptBySource.get("empty-peer"), {
    source: "empty-peer",
    firstSuccessfulPage: 1,
    lastSuccessfulPage: 2,
    steps: [
      { page: 1, newResultCount: 0 },
      { page: 2, newResultCount: 0 },
    ],
  });
  assert.deepEqual(receiptBySource.get("peer-mid"), {
    source: "peer-mid",
    firstSuccessfulPage: 1,
    lastSuccessfulPage: 2,
    steps: [
      { page: 1, newResultCount: 1 },
      { page: 2, newResultCount: 1 },
    ],
  });

  // Late responses must not revise the settled snapshot, receipts, or reports.
  clock.advanceTo(90);
  firstHitPage2.resolve({
    ok: true,
    results: [{ id: "fh-late", source: "first-hit" }],
    more: true,
  });
  neverPage1.resolve({
    ok: true,
    results: [{ id: "na-late", source: "never-answers" }],
    more: false,
  });
  await flushMicrotasks();

  assert.deepEqual(lifecycle.snapshot(), round2);
  assert.deepEqual(lifecycle.lastSuccessfulMoreBySource(), {
    "first-hit": true,
  });
  assert.deepEqual(
    buildSearchSourcePageReceipts([round1, lifecycle.snapshot()]),
    pageReceipts,
  );
  assert.deepEqual(
    compareLostSourcePages(
      round1,
      lifecycle.snapshot(),
      lifecycle.lastSuccessfulMoreBySource(),
    ),
    lostPages,
  );

  // Settled lifecycle does not re-request timed-out or completed sources.
  const settledAgain = await lifecycle.next({
    timeLimitMs: round2LimitMs,
    startTimer: clock.startTimer,
  });
  assert.deepEqual(settledAgain, round2);
  assert.deepEqual(calls, [
    ["empty-peer", 1],
    ["first-hit", 1],
    ["peer-mid", 1],
    ["never-answers", 1],
    ["empty-peer", 2],
    ["first-hit", 2],
    ["peer-mid", 2],
  ]);
});
