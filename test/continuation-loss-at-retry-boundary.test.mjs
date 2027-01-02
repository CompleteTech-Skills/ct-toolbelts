import assert from "node:assert/strict";
import test from "node:test";
import { compareParallelRetryAt } from "../packages/core/src/parallel-backoff-coverage.ts";
import { compareLostSourcePages } from "../packages/core/src/parallel-deadline-lost-pages.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { continueSourcePages } from "../packages/core/src/source-page-continuation.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function fakeDeadline() {
  let fire;
  let cleared = false;
  return {
    get cleared() {
      return cleared;
    },
    startTimer(callback) {
      fire = callback;
      return () => {
        cleared = true;
      };
    },
    expire() {
      if (fire) fire();
    },
  };
}

function manualClock(initialMs) {
  let nowMs = initialMs;
  return {
    now() {
      return nowMs;
    },
    advanceTo(targetMs) {
      assert.ok(targetMs >= nowMs, "manual clock only moves forward");
      nowMs = targetMs;
      return nowMs;
    },
  };
}

async function flushMicrotasks() {
  for (let turn = 0; turn < 6; turn += 1) await Promise.resolve();
}

function attemptOutcome(result) {
  const skippedNames = new Set(result.skipped.map(({ source }) => source));
  return {
    found: result.found
      .filter(({ source }) => !skippedNames.has(source))
      .map((entry) => ({ ...entry, results: [...entry.results] })),
    skipped: result.skipped.map((entry) => ({ ...entry })),
  };
}

test("retains saved rows and completed peer when a rate-limit deadline moves later", async () => {
  const clock = manualClock(1000);
  const neverAnswer = deferred();
  const initialTimer = fakeDeadline();
  const initialCalls = [];

  // Initial round: peer-never times out before answering; limited and peer-done succeed.
  const initialPending = searchAllSources(
    [
      {
        source: "limited",
        async search(input) {
          initialCalls.push(["limited", input.page]);
          return { ok: true, results: ["l1", "l2"], more: true };
        },
      },
      {
        source: "peer-done",
        async search(input) {
          initialCalls.push(["peer-done", input.page]);
          return { ok: true, results: ["p1"], more: true };
        },
      },
      {
        source: "peer-never",
        search(input) {
          initialCalls.push(["peer-never", input.page]);
          return neverAnswer.promise;
        },
      },
    ],
    { text: "query", page: 1 },
    { timeLimitMs: 50, startTimer: initialTimer.startTimer },
  );
  await flushMicrotasks();
  initialTimer.expire();
  const initial = await initialPending;
  assert.equal(initialTimer.cleared, true);

  // Start continuation with limited already on page 2 advertising more rows,
  // peer-done on page 1 advertising more rows, and peer-never having timed out.
  const previous = {
    progress: [
      { source: "limited", page: 2, results: ["l1", "l2"], more: true },
      { source: "peer-done", page: 1, results: ["p1"], more: true },
    ],
    skipped: initial.skipped,
  };
  const continuationCalls = [];
  const next = await continueSourcePages(
    [
      {
        source: "limited",
        async search(input) {
          continuationCalls.push(["limited", input.page]);
          return {
            ok: false,
            kind: "limit-reached",
            message: "rate limited",
            retryAt: 3000,
          };
        },
      },
      {
        source: "peer-done",
        async search(input) {
          continuationCalls.push(["peer-done", input.page]);
          return { ok: true, results: ["p2"], more: false };
        },
      },
      {
        source: "peer-never",
        search() {
          assert.fail("already timed out source must not be requested again");
        },
      },
    ],
    { text: "query" },
    previous,
    { timeLimitMs: 50 },
  );

  // Late answer from the initial timeout must not mutate saved rows or reports.
  neverAnswer.resolve({ ok: true, results: ["too-late"], more: false });
  await flushMicrotasks();

  const lostReport = compareLostSourcePages(previous, next);
  assert.deepEqual(lostReport.skipped, [
    {
      source: "limited",
      reason: "limit-reached",
      lastSuccessfulPage: 2,
      availableRows: 2,
      moreAdvertised: true,
      answered: true,
    },
    {
      source: "peer-never",
      reason: "timeout",
      lastSuccessfulPage: null,
      availableRows: 0,
      moreAdvertised: false,
      answered: false,
    },
  ]);
  assert.deepEqual(lostReport.completedSources, [
    { source: "peer-done", page: 2, availableRows: 2 },
  ]);
  assert.deepEqual(lostReport.successfulPeers, []);
  assert.deepEqual(next.progress, [
    { source: "limited", page: 2, results: ["l1", "l2"], more: false },
    { source: "peer-done", page: 2, results: ["p1", "p2"], more: false },
  ]);

  // The combined continuation result retains prior rows for `limited` in found
  // alongside its skip entry, so passing it raw violates compareParallelRetryAt's
  // unique-source invariant. Project only non-skipped entries for retry coverage.
  assert.throws(
    () => compareParallelRetryAt(next, next, clock.now()),
    /source names must be unique: limited/,
  );

  // Later observation: limited's rate-limit retry deadline moves from 3000 to 5000.
  const originalOutcome = attemptOutcome(next);
  const shiftedResult = {
    found: originalOutcome.found.map((entry) => ({
      ...entry,
      results: [...entry.results],
    })),
    skipped: originalOutcome.skipped.map((entry) =>
      entry.source === "limited" ? { ...entry, retryAt: 5000 } : { ...entry },
    ),
  };

  // Advance manual clock to the original deadline (3000) after the limit moved.
  const atOriginal = compareParallelRetryAt(
    originalOutcome,
    shiftedResult,
    clock.advanceTo(3000),
  );
  assert.deepEqual(atOriginal.movedLater, [
    { source: "limited", previousRetryAt: 3000, retryAt: 5000 },
  ]);
  assert.deepEqual(atOriginal.movedEarlier, []);
  assert.deepEqual(atOriginal.unchanged, []);
  assert.deepEqual(atOriginal.lostRetryTime, []);
  assert.deepEqual(atOriginal.previous.elapsed, [
    {
      source: "limited",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 3000,
      status: "elapsed",
      overdueMs: 0,
      delayKnown: true,
      deadlineElapsed: true,
      permissionToSend: false,
    },
  ]);
  assert.deepEqual(atOriginal.current.waiting, [
    {
      source: "limited",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 5000,
      status: "waiting",
      waitMs: 2000,
      delayKnown: true,
      deadlineElapsed: false,
      permissionToSend: false,
    },
  ]);
  assert.deepEqual(atOriginal.current.elapsed, []);
  assert.deepEqual(atOriginal.current.noRetryTime, [
    {
      source: "peer-never",
      reason: "timeout",
      message: "Source search timed out.",
      status: "no-retry-time",
      delayKnown: false,
      deadlineElapsed: false,
      permissionToSend: false,
    },
  ]);
  assert.deepEqual(atOriginal.futureDeadlines, [
    { retryAt: 5000, sources: ["limited"], elapsedWaitCount: 1 },
  ]);
  assert.equal(atOriginal.current.nextRetryAt, 5000);
  assert.equal(atOriginal.current.grantsPermission, false);
  assert.equal(atOriginal.current.schedulesTimers, false);
  assert.equal(atOriginal.current.sendsRequests, false);

  // Advance manual clock to the new deadline (5000).
  const atNew = compareParallelRetryAt(
    originalOutcome,
    shiftedResult,
    clock.advanceTo(5000),
  );
  assert.deepEqual(atNew.movedLater, [
    { source: "limited", previousRetryAt: 3000, retryAt: 5000 },
  ]);
  assert.deepEqual(atNew.previous.elapsed, [
    {
      source: "limited",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 3000,
      status: "elapsed",
      overdueMs: 2000,
      delayKnown: true,
      deadlineElapsed: true,
      permissionToSend: false,
    },
  ]);
  assert.deepEqual(atNew.current.waiting, []);
  assert.deepEqual(atNew.current.elapsed, [
    {
      source: "limited",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 5000,
      status: "elapsed",
      overdueMs: 0,
      delayKnown: true,
      deadlineElapsed: true,
      permissionToSend: false,
    },
  ]);
  assert.deepEqual(atNew.futureDeadlines, []);
  assert.equal(atNew.current.nextRetryAt, null);
  assert.equal(atNew.current.grantsPermission, false);
  assert.equal(atNew.current.schedulesTimers, false);
  assert.equal(atNew.current.sendsRequests, false);

  // A repeated continuation skips all settled/failed sources and keeps prior rows intact.
  const repeated = await continueSourcePages(
    [
      { source: "limited", search: () => assert.fail("already rate-limited") },
      { source: "peer-done", search: () => assert.fail("already completed") },
      { source: "peer-never", search: () => assert.fail("already timed out") },
    ],
    { text: "query" },
    next,
    { timeLimitMs: 50 },
  );
  assert.deepEqual(compareLostSourcePages(next, repeated), {
    skipped: [
      {
        source: "limited",
        reason: "limit-reached",
        lastSuccessfulPage: 2,
        availableRows: 2,
        moreAdvertised: true,
        answered: true,
      },
      {
        source: "peer-never",
        reason: "timeout",
        lastSuccessfulPage: null,
        availableRows: 0,
        moreAdvertised: false,
        answered: false,
      },
    ],
    successfulPeers: [],
    completedSources: [{ source: "peer-done", page: 2, availableRows: 2 }],
  });
  assert.deepEqual(initialCalls, [
    ["limited", 1],
    ["peer-done", 1],
    ["peer-never", 1],
  ]);
  assert.deepEqual(continuationCalls, [
    ["limited", 3],
    ["peer-done", 2],
  ]);
});

test("handles a rate-limit deadline moving earlier without losing prior rows or completed peers", async () => {
  const clock = manualClock(2000);
  const previous = {
    progress: [
      { source: "limited", page: 3, results: ["l1", "l2", "l3"], more: true },
      { source: "peer-done", page: 1, results: ["p1"], more: true },
    ],
    skipped: [
      {
        source: "peer-never",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ],
  };

  const original = await continueSourcePages(
    [
      {
        source: "limited",
        async search() {
          return {
            ok: false,
            kind: "limit-reached",
            message: "rate limited",
            retryAt: 5000,
          };
        },
      },
      {
        source: "peer-done",
        async search() {
          return { ok: true, results: ["p2", "p3"], more: false };
        },
      },
      {
        source: "peer-never",
        search() {
          assert.fail("already timed out");
        },
      },
    ],
    { text: "query" },
    previous,
    { timeLimitMs: 50 },
  );

  const originalOutcome = attemptOutcome(original);
  const movedEarlierResult = {
    found: originalOutcome.found.map((entry) => ({
      ...entry,
      results: [...entry.results],
    })),
    skipped: originalOutcome.skipped.map((entry) =>
      entry.source === "limited" ? { ...entry, retryAt: 3000 } : { ...entry },
    ),
  };

  // Check new earlier deadline (3000), then original later deadline (5000).
  const atNewEarlier = compareParallelRetryAt(
    originalOutcome,
    movedEarlierResult,
    clock.advanceTo(3000),
  );
  assert.deepEqual(atNewEarlier.movedEarlier, [
    { source: "limited", previousRetryAt: 5000, retryAt: 3000 },
  ]);
  assert.equal(atNewEarlier.previous.waiting[0].waitMs, 2000);
  assert.equal(atNewEarlier.current.elapsed[0].source, "limited");
  assert.equal(atNewEarlier.current.elapsed[0].overdueMs, 0);
  assert.equal(atNewEarlier.current.elapsed[0].permissionToSend, false);
  assert.deepEqual(atNewEarlier.futureDeadlines, []);
  assert.equal(atNewEarlier.current.grantsPermission, false);

  const atOriginalLater = compareParallelRetryAt(
    originalOutcome,
    movedEarlierResult,
    clock.advanceTo(5000),
  );
  assert.deepEqual(atOriginalLater.movedEarlier, [
    { source: "limited", previousRetryAt: 5000, retryAt: 3000 },
  ]);
  assert.equal(atOriginalLater.previous.elapsed[0].overdueMs, 0);
  assert.equal(atOriginalLater.current.elapsed[0].overdueMs, 2000);
  assert.equal(atOriginalLater.current.grantsPermission, false);

  // Saved rows, last successful page, skip reasons, and completed peer remain intact.
  const lost = compareLostSourcePages(previous, original);
  assert.deepEqual(lost.skipped, [
    {
      source: "limited",
      reason: "limit-reached",
      lastSuccessfulPage: 3,
      availableRows: 3,
      moreAdvertised: true,
      answered: true,
    },
    {
      source: "peer-never",
      reason: "timeout",
      lastSuccessfulPage: null,
      availableRows: 0,
      moreAdvertised: false,
      answered: false,
    },
  ]);
  assert.deepEqual(lost.completedSources, [
    { source: "peer-done", page: 2, availableRows: 3 },
  ]);
});

test("records a dropped retry time as unknown without erasing prior progress or peers", async () => {
  const previous = {
    progress: [
      { source: "limited", page: 2, results: ["l1"], more: true },
      { source: "peer-done", page: 1, results: ["p1"], more: true },
      { source: "peer-more", page: 1, results: ["m1"], more: true },
    ],
    skipped: [
      {
        source: "peer-never",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ],
  };

  const withRetryAt = await continueSourcePages(
    [
      {
        source: "limited",
        async search() {
          return {
            ok: false,
            kind: "limit-reached",
            message: "rate limited",
            retryAt: 3000,
          };
        },
      },
      {
        source: "peer-done",
        async search() {
          return { ok: true, results: ["p2"], more: false };
        },
      },
      {
        source: "peer-more",
        async search() {
          return { ok: true, results: ["m2"], more: true };
        },
      },
      {
        source: "peer-never",
        search() {
          assert.fail("already timed out");
        },
      },
    ],
    { text: "query" },
    previous,
    { timeLimitMs: 50 },
  );

  const withRetryAtOutcome = attemptOutcome(withRetryAt);
  const withoutRetryAt = {
    found: withRetryAtOutcome.found.map((entry) => ({
      ...entry,
      results: [...entry.results],
    })),
    skipped: withRetryAtOutcome.skipped.map((entry) =>
      entry.source === "limited"
        ? { source: entry.source, reason: entry.reason, message: entry.message }
        : { ...entry },
    ),
  };

  const coverage = compareParallelRetryAt(
    withRetryAtOutcome,
    withoutRetryAt,
    3000,
  );
  assert.deepEqual(coverage.lostRetryTime, [
    { source: "limited", previousRetryAt: 3000, reason: "limit-reached" },
  ]);
  assert.deepEqual(
    coverage.current.noRetryTime.map(({ source, reason, delayKnown }) => ({
      source,
      reason,
      delayKnown,
    })),
    [
      { source: "peer-never", reason: "timeout", delayKnown: false },
      { source: "limited", reason: "limit-reached", delayKnown: false },
    ],
  );
  assert.deepEqual(coverage.futureDeadlines, []);
  assert.equal(coverage.current.grantsPermission, false);

  const lost = compareLostSourcePages(previous, withRetryAt);
  assert.deepEqual(lost.skipped, [
    {
      source: "limited",
      reason: "limit-reached",
      lastSuccessfulPage: 2,
      availableRows: 1,
      moreAdvertised: true,
      answered: true,
    },
    {
      source: "peer-never",
      reason: "timeout",
      lastSuccessfulPage: null,
      availableRows: 0,
      moreAdvertised: false,
      answered: false,
    },
  ]);
  assert.deepEqual(lost.successfulPeers, [
    { source: "peer-more", page: 2, availableRows: 2, more: true },
  ]);
  assert.deepEqual(lost.completedSources, [
    { source: "peer-done", page: 2, availableRows: 2 },
  ]);
});
