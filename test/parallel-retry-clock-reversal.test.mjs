import assert from "node:assert/strict";
import test from "node:test";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { evaluateParallelRetryReadiness } from "../packages/core/src/parallel-retry-readiness.ts";
import { planParallelRetryAt } from "../packages/core/src/parallel-retry-at-plan.ts";
import { selectParallelPageRetries } from "../packages/core/src/parallel-page-retry-selection.ts";
import { retrySkippedSources } from "../packages/core/src/parallel-search-progressive-retry.ts";
import { startSearchPageLifecycle } from "../packages/core/src/search-page-lifecycle.ts";

function makeClock(initialMs) {
  let current = initialMs;
  return {
    now: () => current,
    set(nextMs) {
      current = nextMs;
      return current;
    },
    shift(deltaMs) {
      current += deltaMs;
      return current;
    },
  };
}

function makeFakeTimer() {
  const scheduled = [];
  return {
    scheduled,
    startTimer(callback, ms) {
      const entry = { callback, ms, cleared: false };
      scheduled.push(entry);
      return () => {
        entry.cleared = true;
      };
    },
    fire(index = 0) {
      const entry = scheduled[index];
      assert.ok(entry, `expected fake timer at index ${index}`);
      entry.callback();
    },
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function flushMicrotasks(turns = 5) {
  for (let i = 0; i < turns; i += 1) await Promise.resolve();
}

function buildPartialSearchFixtures({
  retryAt,
  onLimited,
  onOffline,
  onCompleted,
  onPaged,
}) {
  return [
    {
      source: "completed",
      search: (input, signal) =>
        onCompleted
          ? onCompleted(input, signal)
          : Promise.resolve({
              ok: true,
              results: [{ id: "done-1", page: input.page ?? 1 }],
              more: false,
            }),
    },
    {
      source: "paged",
      search: (input, signal) =>
        onPaged
          ? onPaged(input, signal)
          : Promise.resolve(
              (input.page ?? 1) === 1
                ? {
                    ok: true,
                    results: [{ id: "paged-1", page: 1 }],
                    more: true,
                  }
                : {
                    ok: true,
                    results: [{ id: "paged-2", page: input.page }],
                    more: false,
                  },
            ),
    },
    {
      source: "limited",
      search: (input, signal) =>
        onLimited
          ? onLimited(input, signal)
          : Promise.resolve({
              ok: false,
              kind: "limit-reached",
              message: "provider retry hint",
              retryAt,
            }),
    },
    {
      source: "offline",
      search: (input, signal) =>
        onOffline
          ? onOffline(input, signal)
          : Promise.resolve({
              ok: false,
              kind: "offline",
              message: "network unavailable",
            }),
    },
  ];
}

test("clock correction across before, at, after, and backward jump updates readiness and plan from actual skipped entries", async () => {
  const base = 1_767_120_000_000;
  const retryAt = base + 30_000;
  const clock = makeClock(base);
  const timer = makeFakeTimer();
  const sources = buildPartialSearchFixtures({ retryAt });

  const partial = await searchAllSources(
    sources,
    { query: "fixtures", page: 1 },
    { timeLimitMs: 1_000, startTimer: timer.startTimer },
  );
  const snapshotBeforeEval = structuredClone(partial);

  assert.equal(timer.scheduled.length, 1);
  assert.equal(timer.scheduled[0].cleared, true);
  assert.deepEqual(partial.found, [
    {
      source: "completed",
      results: [{ id: "done-1", page: 1 }],
      more: false,
    },
    {
      source: "paged",
      results: [{ id: "paged-1", page: 1 }],
      more: true,
    },
  ]);
  assert.deepEqual(partial.skipped, [
    {
      source: "limited",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt,
    },
    {
      source: "offline",
      reason: "offline",
      message: "Source is offline.",
    },
  ]);

  // 1. Before retryAt.
  clock.set(retryAt - 5_000);
  const readyBefore = evaluateParallelRetryReadiness(
    partial.skipped,
    clock.now(),
  );
  const planBefore = planParallelRetryAt(partial, clock.now());

  assert.equal(readyBefore.now, retryAt - 5_000);
  assert.equal(readyBefore.nextRetryAt, retryAt);
  assert.deepEqual(readyBefore.ready, []);
  assert.deepEqual(readyBefore.waiting, [
    {
      source: "limited",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      status: "waiting",
      retryAt,
      remainingMs: 5_000,
    },
  ]);
  assert.deepEqual(readyBefore.unspecified, [
    {
      source: "offline",
      reason: "offline",
      message: "Source is offline.",
      status: "unspecified",
    },
  ]);
  assert.equal(Object.hasOwn(readyBefore.unspecified[0], "retryAt"), false);
  assert.equal(Object.hasOwn(readyBefore.unspecified[0], "remainingMs"), false);

  assert.deepEqual(planBefore.elapsed, []);
  assert.equal(planBefore.nextRetryAt, retryAt);
  assert.equal(planBefore.grantsPermission, false);
  assert.equal(planBefore.schedulesTimers, false);
  assert.equal(planBefore.sendsRequests, false);
  assert.deepEqual(planBefore.waiting, [
    {
      source: "limited",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt,
      status: "waiting",
      waitMs: 5_000,
      delayKnown: true,
      deadlineElapsed: false,
      permissionToSend: false,
    },
  ]);
  assert.deepEqual(planBefore.noRetryTime, [
    {
      source: "offline",
      reason: "offline",
      message: "Source is offline.",
      status: "no-retry-time",
      delayKnown: false,
      deadlineElapsed: false,
      permissionToSend: false,
    },
  ]);

  // 2. Exactly at retryAt.
  clock.set(retryAt);
  const readyAt = evaluateParallelRetryReadiness(partial.skipped, clock.now());
  const planAt = planParallelRetryAt(partial, clock.now());

  assert.equal(readyAt.nextRetryAt, null);
  assert.deepEqual(readyAt.waiting, []);
  assert.deepEqual(readyAt.ready, [
    {
      source: "limited",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      status: "ready",
      retryAt,
      remainingMs: 0,
    },
  ]);
  assert.deepEqual(readyAt.unspecified, readyBefore.unspecified);

  assert.equal(planAt.nextRetryAt, null);
  assert.deepEqual(planAt.waiting, []);
  assert.deepEqual(planAt.elapsed, [
    {
      source: "limited",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt,
      status: "elapsed",
      overdueMs: 0,
      delayKnown: true,
      deadlineElapsed: true,
      permissionToSend: false,
    },
  ]);
  assert.deepEqual(planAt.noRetryTime, planBefore.noRetryTime);

  // 3. After retryAt.
  clock.shift(4_000);
  const readyAfter = evaluateParallelRetryReadiness(
    partial.skipped,
    clock.now(),
  );
  const planAfter = planParallelRetryAt(partial, clock.now());

  assert.equal(readyAfter.nextRetryAt, null);
  assert.deepEqual(readyAfter.ready, [
    {
      source: "limited",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      status: "ready",
      retryAt,
      remainingMs: 0,
    },
  ]);
  assert.deepEqual(planAfter.elapsed, [
    {
      source: "limited",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt,
      status: "elapsed",
      overdueMs: 4_000,
      delayKnown: true,
      deadlineElapsed: true,
      permissionToSend: false,
    },
  ]);
  assert.deepEqual(planAfter.noRetryTime, planBefore.noRetryTime);

  // 4. Backward clock jump back before retryAt.
  clock.set(retryAt - 1);
  const readyReversed = evaluateParallelRetryReadiness(
    partial.skipped,
    clock.now(),
  );
  const planReversed = planParallelRetryAt(partial, clock.now());

  assert.equal(readyReversed.now, retryAt - 1);
  assert.equal(readyReversed.nextRetryAt, retryAt);
  assert.deepEqual(readyReversed.ready, []);
  assert.deepEqual(readyReversed.waiting, [
    {
      source: "limited",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      status: "waiting",
      retryAt,
      remainingMs: 1,
    },
  ]);
  assert.deepEqual(readyReversed.unspecified, readyBefore.unspecified);

  assert.equal(planReversed.nextRetryAt, retryAt);
  assert.deepEqual(planReversed.elapsed, []);
  assert.deepEqual(planReversed.waiting, [
    {
      source: "limited",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt,
      status: "waiting",
      waitMs: 1,
      delayKnown: true,
      deadlineElapsed: false,
      permissionToSend: false,
    },
  ]);
  assert.deepEqual(planReversed.noRetryTime, planBefore.noRetryTime);
  assert.equal(planReversed.grantsPermission, false);
  assert.equal(planReversed.schedulesTimers, false);
  assert.equal(planReversed.sendsRequests, false);

  // Successful pages and original partial snapshot remain untouched.
  assert.deepEqual(partial, snapshotBeforeEval);
});

test("backward clock jump moves the dated limit back to not-due in page retry selection and keeps successful pages excluded", async () => {
  const base = 1_767_120_000_000;
  const retryAt = base + 20_000;
  const clock = makeClock(base + 25_000);
  const timer = makeFakeTimer();
  const input = { query: "clock-reversal", page: 1 };
  const sources = buildPartialSearchFixtures({ retryAt });
  const requests = sources.map(({ source }) => ({ source, input }));

  const partial = await searchAllSources(sources, input, {
    timeLimitMs: 1_000,
    startTimer: timer.startTimer,
  });

  // Initially past retryAt: both limited and offline can be selected.
  const dueSelection = selectParallelPageRetries(
    sources,
    requests,
    partial,
    clock.now(),
  );
  assert.deepEqual(
    dueSelection.requests.map(({ source }) => source.source),
    ["limited", "offline"],
  );
  assert.deepEqual(dueSelection.unavailable, []);

  // Clock jumps backward before retryAt: limited is no longer due; offline remains distinct and selectable.
  clock.set(retryAt - 2_000);
  const reversedSelection = selectParallelPageRetries(
    sources,
    requests,
    partial,
    clock.now(),
  );
  assert.deepEqual(
    reversedSelection.requests.map(({ source }) => source.source),
    ["offline"],
  );
  assert.deepEqual(reversedSelection.unavailable, [
    { source: "limited", reason: "retry-not-due", retryAt },
  ]);

  // Successful sources remain available on the partial result and are not re-selected.
  assert.deepEqual(
    partial.found.map((entry) => [entry.source, entry.more]),
    [
      ["completed", false],
      ["paged", true],
    ],
  );
});

test("explicit retry after clock correction preserves successful pages and ignores a late response from an earlier attempt", async () => {
  const base = 1_767_120_000_000;
  const retryAt = base + 10_000;
  const clock = makeClock(base);
  const initialTimer = makeFakeTimer();
  const retryTimer = makeFakeTimer();

  const lateOldLimited = deferred();
  const oldSignals = [];
  let limitedCalls = 0;
  let offlineCalls = 0;
  let completedCalls = 0;
  let pagedCalls = 0;

  const sources = buildPartialSearchFixtures({
    retryAt,
    onCompleted: async (input) => {
      completedCalls += 1;
      return {
        ok: true,
        results: [{ id: "done-1", page: input.page ?? 1 }],
        more: false,
      };
    },
    onPaged: async (input) => {
      pagedCalls += 1;
      return {
        ok: true,
        results: [{ id: "paged-1", page: input.page ?? 1 }],
        more: true,
      };
    },
    onLimited: (_input, signal) => {
      limitedCalls += 1;
      if (limitedCalls === 1) {
        oldSignals.push(signal);
        return lateOldLimited.promise;
      }
      return Promise.resolve({
        ok: true,
        results: [{ id: "limited-fresh", attempt: 2 }],
        more: false,
      });
    },
    onOffline: async () => {
      offlineCalls += 1;
      return {
        ok: false,
        kind: "offline",
        message: "still offline",
      };
    },
  });

  const initialPending = searchAllSources(
    sources,
    { query: "late-check", page: 1 },
    { timeLimitMs: 500, startTimer: initialTimer.startTimer },
  );
  await flushMicrotasks();
  assert.equal(oldSignals.length, 1);
  assert.equal(oldSignals[0].aborted, false);

  // Timeout marks the hung limited source as skipped without waiting for it.
  initialTimer.fire(0);
  const initialResult = await initialPending;
  assert.equal(oldSignals[0].aborted, true);
  assert.equal(initialTimer.scheduled[0].cleared, true);
  assert.deepEqual(
    initialResult.found.map(({ source, more }) => [source, more]),
    [
      ["completed", false],
      ["paged", true],
    ],
  );
  assert.deepEqual(initialResult.skipped, [
    {
      source: "limited",
      reason: "timeout",
      message: "Source search timed out.",
    },
    {
      source: "offline",
      reason: "offline",
      message: "Source is offline.",
    },
  ]);

  // Simulate clock moving backward before the explicit retry is issued.
  clock.set(base - 1_000);
  const preRetryReadiness = evaluateParallelRetryReadiness(
    initialResult.skipped,
    clock.now(),
  );
  assert.equal(preRetryReadiness.nextRetryAt, null);
  assert.deepEqual(
    preRetryReadiness.unspecified.map(({ source, reason }) => [source, reason]),
    [
      ["limited", "timeout"],
      ["offline", "offline"],
    ],
  );

  // Explicit retry targets only "limited"; successful sources are not re-called.
  const retriedResult = await retrySkippedSources(
    sources,
    { query: "late-check", page: 1 },
    initialResult,
    ["limited"],
    { timeLimitMs: 500, startTimer: retryTimer.startTimer },
  );
  assert.equal(completedCalls, 1);
  assert.equal(pagedCalls, 1);
  assert.equal(offlineCalls, 1);
  assert.equal(limitedCalls, 2);
  assert.equal(retryTimer.scheduled[0].cleared, true);

  const retriedSnapshot = structuredClone(retriedResult);

  // Now the stale first response finally resolves with an obsolete payload.
  lateOldLimited.resolve({
    ok: true,
    results: [{ id: "limited-stale", attempt: 1 }],
    more: false,
  });
  await flushMicrotasks();

  // Neither the initial timed-out result nor the newer retry result is replaced.
  assert.deepEqual(initialResult.skipped, [
    {
      source: "limited",
      reason: "timeout",
      message: "Source search timed out.",
    },
    {
      source: "offline",
      reason: "offline",
      message: "Source is offline.",
    },
  ]);
  assert.deepEqual(retriedResult, retriedSnapshot);
  assert.deepEqual(retriedResult.found, [
    {
      source: "completed",
      results: [{ id: "done-1", page: 1 }],
      more: false,
    },
    {
      source: "paged",
      results: [{ id: "paged-1", page: 1 }],
      more: true,
    },
    {
      source: "limited",
      results: [{ id: "limited-fresh", attempt: 2 }],
      more: false,
    },
  ]);
  assert.deepEqual(retriedResult.skipped, [
    {
      source: "offline",
      reason: "offline",
      message: "Source is offline.",
    },
  ]);
});

test("paged lifecycle keeps page 1 results available across clock reversal and advances only the unfinished source on explicit next()", async () => {
  const base = 1_767_120_000_000;
  const retryAt = base + 15_000;
  const clock = makeClock(retryAt + 1_000);
  const page1Timer = makeFakeTimer();
  const page2Timer = makeFakeTimer();
  const calls = [];

  const sources = buildPartialSearchFixtures({
    retryAt,
    onCompleted: async (input) => {
      calls.push(["completed", input.page]);
      return {
        ok: true,
        results: [{ id: "done-1", page: input.page }],
        more: false,
      };
    },
    onPaged: async (input) => {
      calls.push(["paged", input.page]);
      return input.page === 1
        ? { ok: true, results: [{ id: "paged-1", page: 1 }], more: true }
        : { ok: true, results: [{ id: "paged-2", page: 2 }], more: false };
    },
    onLimited: async (input) => {
      calls.push(["limited", input.page]);
      return {
        ok: false,
        kind: "limit-reached",
        message: "limited",
        retryAt,
      };
    },
    onOffline: async (input) => {
      calls.push(["offline", input.page]);
      return {
        ok: false,
        kind: "offline",
        message: "offline",
      };
    },
  });

  const lifecycle = await startSearchPageLifecycle(
    sources,
    { query: "paged-reversal" },
    { timeLimitMs: 1_000, startTimer: page1Timer.startTimer },
  );
  const firstSnapshot = lifecycle.snapshot();
  assert.equal(firstSnapshot.hasMore, true);

  // Clock is corrected backward before retryAt while evaluating actual skipped entries.
  const readyAfterDue = evaluateParallelRetryReadiness(
    firstSnapshot.skipped,
    clock.now(),
  );
  assert.deepEqual(
    readyAfterDue.ready.map(({ source }) => source),
    ["limited"],
  );

  clock.set(retryAt - 3_000);
  const readyAfterCorrection = evaluateParallelRetryReadiness(
    firstSnapshot.skipped,
    clock.now(),
  );
  const planAfterCorrection = planParallelRetryAt(firstSnapshot, clock.now());

  assert.deepEqual(readyAfterCorrection.ready, []);
  assert.deepEqual(
    readyAfterCorrection.waiting.map(({ source, remainingMs }) => [
      source,
      remainingMs,
    ]),
    [["limited", 3_000]],
  );
  assert.deepEqual(
    readyAfterCorrection.unspecified.map(({ source, reason }) => [
      source,
      reason,
    ]),
    [["offline", "offline"]],
  );
  assert.equal(planAfterCorrection.nextRetryAt, retryAt);
  assert.equal(planAfterCorrection.grantsPermission, false);

  // Advancing page 2 explicitly fetches only the continuing source and keeps completed + page 1 results.
  const secondSnapshot = await lifecycle.next({
    startTimer: page2Timer.startTimer,
  });
  assert.equal(secondSnapshot.hasMore, false);
  assert.deepEqual(calls, [
    ["completed", 1],
    ["paged", 1],
    ["limited", 1],
    ["offline", 1],
    ["paged", 2],
  ]);
  assert.deepEqual(secondSnapshot.found, [
    {
      source: "completed",
      results: [{ id: "done-1", page: 1 }],
      more: false,
    },
    {
      source: "paged",
      results: [
        { id: "paged-1", page: 1 },
        { id: "paged-2", page: 2 },
      ],
      more: false,
    },
  ]);
  assert.deepEqual(secondSnapshot.skipped, firstSnapshot.skipped);
});
