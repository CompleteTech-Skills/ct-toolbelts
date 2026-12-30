import test from "node:test";
import assert from "node:assert/strict";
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

function createTimerController() {
  const timers = [];
  return {
    timers,
    startTimer(callback, ms) {
      const entry = {
        callback,
        ms,
        cleared: false,
        fire() {
          if (!entry.cleared) {
            callback();
          }
        },
      };
      timers.push(entry);
      return () => {
        entry.cleared = true;
      };
    },
  };
}

async function flushMicrotasks(turns = 5) {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

test("cancelled continuation publishes nothing, immediate retry requests exact missing pages, and late answer is ignored", async () => {
  const calls = [];
  const timerController = createTimerController();

  const alphaAttempt1 = deferred();
  const betaAttempt1 = deferred();
  const alphaRetry = deferred();
  const betaRetry = deferred();
  const alphaPage3 = deferred();

  const attemptsBySource = new Map();
  const signalsByAttempt = new Map();

  const sources = [
    {
      source: "alpha",
      search(input, signal) {
        const count = (attemptsBySource.get("alpha") ?? 0) + 1;
        attemptsBySource.set("alpha", count);
        calls.push(["alpha", input.page]);
        if (input.page === 1) {
          return Promise.resolve({
            ok: true,
            results: [{ id: "a1", rank: 1 }],
            more: true,
          });
        }
        if (input.page === 2 && count === 2) {
          signalsByAttempt.set("alpha-cancelled", signal);
          return alphaAttempt1.promise;
        }
        if (input.page === 2 && count === 3) {
          signalsByAttempt.set("alpha-retry", signal);
          return alphaRetry.promise;
        }
        if (input.page === 3) {
          signalsByAttempt.set("alpha-page3", signal);
          return alphaPage3.promise;
        }
        throw new Error(
          `unexpected alpha call: page=${input.page} count=${count}`,
        );
      },
    },
    {
      source: "beta",
      search(input, signal) {
        const count = (attemptsBySource.get("beta") ?? 0) + 1;
        attemptsBySource.set("beta", count);
        calls.push(["beta", input.page]);
        if (input.page === 1) {
          return Promise.resolve({
            ok: true,
            results: [{ id: "b1", rank: 1 }],
            more: true,
          });
        }
        if (input.page === 2 && count === 2) {
          signalsByAttempt.set("beta-cancelled", signal);
          return betaAttempt1.promise;
        }
        if (input.page === 2 && count === 3) {
          signalsByAttempt.set("beta-retry", signal);
          return betaRetry.promise;
        }
        throw new Error(
          `unexpected beta call: page=${input.page} count=${count}`,
        );
      },
    },
    {
      source: "gamma",
      search(input) {
        calls.push(["gamma", input.page]);
        return Promise.resolve({
          ok: true,
          results: [{ id: "g1", rank: 1 }],
          more: false,
        });
      },
    },
    {
      source: "delta",
      search(input) {
        calls.push(["delta", input.page]);
        return Promise.resolve({
          ok: false,
          kind: "offline",
          message: "raw connector error",
        });
      },
    },
  ];

  const lifecycle = await startSearchPageLifecycle(
    sources,
    { text: "toolbelts", page: 7 },
    { timeLimitMs: 50, startTimer: timerController.startTimer },
  );

  assert.equal(timerController.timers.length, 1);
  assert.equal(timerController.timers[0].ms, 50);
  assert.equal(timerController.timers[0].cleared, true);

  const initialSnapshot = lifecycle.snapshot();
  assert.equal(initialSnapshot.round, 1);
  assert.equal(initialSnapshot.hasMore, true);
  assert.equal(lifecycle.hasMore, true);
  assert.deepEqual(initialSnapshot.found, [
    { source: "alpha", results: [{ id: "a1", rank: 1 }], more: true },
    { source: "beta", results: [{ id: "b1", rank: 1 }], more: true },
    { source: "gamma", results: [{ id: "g1", rank: 1 }], more: false },
  ]);
  assert.deepEqual(initialSnapshot.skipped, [
    {
      source: "delta",
      reason: "offline",
      message: "Source is offline.",
    },
  ]);
  assert.deepEqual(
    initialSnapshot.progress.map(({ source, page, more }) => [
      source,
      page,
      more,
    ]),
    [
      ["alpha", 1, true],
      ["beta", 1, true],
      ["gamma", 1, false],
    ],
  );
  assert.deepEqual(calls, [
    ["alpha", 1],
    ["beta", 1],
    ["gamma", 1],
    ["delta", 1],
  ]);

  // Round 2 attempt 1: alpha finishes BEFORE cancellation, beta stays pending.
  const callsBeforeCancelledAttempt = calls.length;
  const cancelController = new AbortController();
  const cancelReason = new Error("caller cancelled page 2");
  const cancelledRound = lifecycle.next({ signal: cancelController.signal });

  assert.equal(timerController.timers.length, 2);
  assert.equal(timerController.timers[1].ms, 50);
  assert.equal(timerController.timers[1].cleared, false);
  assert.deepEqual(calls.slice(callsBeforeCancelledAttempt), [
    ["alpha", 2],
    ["beta", 2],
  ]);

  alphaAttempt1.resolve({
    ok: true,
    results: [{ id: "a2-cancelled", rank: 99 }],
    more: true,
  });
  await flushMicrotasks();

  // While pending, alpha's early response must not be published yet.
  assert.deepEqual(lifecycle.snapshot(), initialSnapshot);
  assert.equal(signalsByAttempt.get("alpha-cancelled").aborted, false);
  assert.equal(signalsByAttempt.get("beta-cancelled").aborted, false);

  // Cancel while beta is still pending.
  cancelController.abort(cancelReason);
  await assert.rejects(cancelledRound, (error) => error === cancelReason);

  assert.equal(timerController.timers[1].cleared, true);
  assert.equal(signalsByAttempt.get("beta-cancelled").aborted, true);
  assert.equal(signalsByAttempt.get("beta-cancelled").reason, cancelReason);
  assert.deepEqual(lifecycle.snapshot(), initialSnapshot);
  assert.equal(lifecycle.hasMore, true);

  // Immediate retry on the same instance before beta's cancelled call answers.
  const callsBeforeRetry = calls.length;
  const retryRound = lifecycle.next({ timeLimitMs: 75 });

  assert.equal(timerController.timers.length, 3);
  assert.equal(timerController.timers[2].ms, 75);
  assert.equal(timerController.timers[2].cleared, false);
  assert.deepEqual(calls.slice(callsBeforeRetry), [
    ["alpha", 2],
    ["beta", 2],
  ]);

  alphaRetry.resolve({
    ok: true,
    results: [{ id: "a2", rank: 2 }],
    more: true,
  });
  betaRetry.resolve({
    ok: true,
    results: [{ id: "b2", rank: 2 }],
    more: false,
  });
  const afterRetry = await retryRound;

  assert.equal(timerController.timers[2].cleared, true);
  assert.equal(afterRetry.round, 2);
  assert.equal(afterRetry.hasMore, true);
  assert.equal(lifecycle.hasMore, true);
  assert.deepEqual(afterRetry.found, [
    {
      source: "alpha",
      results: [
        { id: "a1", rank: 1 },
        { id: "a2", rank: 2 },
      ],
      more: true,
    },
    {
      source: "beta",
      results: [
        { id: "b1", rank: 1 },
        { id: "b2", rank: 2 },
      ],
      more: false,
    },
    { source: "gamma", results: [{ id: "g1", rank: 1 }], more: false },
  ]);
  assert.deepEqual(afterRetry.skipped, [
    {
      source: "delta",
      reason: "offline",
      message: "Source is offline.",
    },
  ]);
  assert.deepEqual(afterRetry.progress, [
    {
      source: "alpha",
      page: 2,
      results: [
        { id: "a1", rank: 1 },
        { id: "a2", rank: 2 },
      ],
      more: true,
    },
    {
      source: "beta",
      page: 2,
      results: [
        { id: "b1", rank: 1 },
        { id: "b2", rank: 2 },
      ],
      more: false,
    },
    {
      source: "gamma",
      page: 1,
      results: [{ id: "g1", rank: 1 }],
      more: false,
    },
  ]);
  assert.deepEqual(lifecycle.snapshot(), afterRetry);

  // Now the late answer from the cancelled attempt arrives; it must not alter state.
  betaAttempt1.resolve({
    ok: true,
    results: [{ id: "b2-late", rank: 999 }],
    more: true,
  });
  await flushMicrotasks();
  assert.deepEqual(lifecycle.snapshot(), afterRetry);

  // Remaining pagination state advances only alpha to page 3.
  const callsBeforePage3 = calls.length;
  const round3Promise = lifecycle.next();
  assert.deepEqual(calls.slice(callsBeforePage3), [["alpha", 3]]);

  alphaPage3.resolve({
    ok: true,
    results: [{ id: "a3", rank: 3 }],
    more: false,
  });
  const finalSnapshot = await round3Promise;

  assert.equal(finalSnapshot.round, 3);
  assert.equal(finalSnapshot.hasMore, false);
  assert.equal(lifecycle.hasMore, false);
  assert.deepEqual(finalSnapshot.found, [
    {
      source: "alpha",
      results: [
        { id: "a1", rank: 1 },
        { id: "a2", rank: 2 },
        { id: "a3", rank: 3 },
      ],
      more: false,
    },
    {
      source: "beta",
      results: [
        { id: "b1", rank: 1 },
        { id: "b2", rank: 2 },
      ],
      more: false,
    },
    { source: "gamma", results: [{ id: "g1", rank: 1 }], more: false },
  ]);
  assert.deepEqual(finalSnapshot.skipped, [
    {
      source: "delta",
      reason: "offline",
      message: "Source is offline.",
    },
  ]);
  assert.deepEqual(
    finalSnapshot.progress.map(({ source, page, more }) => [
      source,
      page,
      more,
    ]),
    [
      ["alpha", 3, false],
      ["beta", 2, false],
      ["gamma", 1, false],
    ],
  );
  assert.deepEqual(calls, [
    ["alpha", 1],
    ["beta", 1],
    ["gamma", 1],
    ["delta", 1],
    ["alpha", 2],
    ["beta", 2],
    ["alpha", 2],
    ["beta", 2],
    ["alpha", 3],
  ]);
});

test("late rejection after retry timeout does not replace retry snapshot or reasons", async () => {
  const calls = [];
  const timerController = createTimerController();
  const betaCancelled = deferred();
  const betaRetry = deferred();

  const betaAttempts = { count: 0 };
  const sources = [
    {
      source: "alpha",
      search(input) {
        calls.push(["alpha", input.page]);
        if (input.page === 1) {
          return Promise.resolve({ ok: true, results: ["a1"], more: true });
        }
        return Promise.resolve({ ok: true, results: ["a2"], more: false });
      },
    },
    {
      source: "beta",
      search(input) {
        betaAttempts.count += 1;
        calls.push(["beta", input.page]);
        if (input.page === 1) {
          return Promise.resolve({ ok: true, results: ["b1"], more: true });
        }
        if (betaAttempts.count === 2) {
          return betaCancelled.promise;
        }
        return betaRetry.promise;
      },
    },
    {
      source: "exhausted",
      search(input) {
        calls.push(["exhausted", input.page]);
        return Promise.resolve({ ok: true, results: ["e1"], more: false });
      },
    },
    {
      source: "skipped",
      search(input) {
        calls.push(["skipped", input.page]);
        return Promise.resolve({
          ok: false,
          kind: "limit-reached",
          message: "raw rate limit",
          retryAt: 9000,
        });
      },
    },
  ];

  const lifecycle = await startSearchPageLifecycle(
    sources,
    { text: "q" },
    { timeLimitMs: 30, startTimer: timerController.startTimer },
  );
  const initialSnapshot = lifecycle.snapshot();

  const cancelController = new AbortController();
  const cancelledRound = lifecycle.next({ signal: cancelController.signal });
  await flushMicrotasks();
  cancelController.abort(new Error("stop"));
  await assert.rejects(cancelledRound);
  assert.deepEqual(lifecycle.snapshot(), initialSnapshot);
  assert.equal(timerController.timers[1].cleared, true);

  const retryRound = lifecycle.next();
  await flushMicrotasks();
  // Fire the controlled retry timer so beta times out while alpha succeeded.
  timerController.timers[2].fire();
  const afterRetry = await retryRound;

  assert.equal(timerController.timers[2].cleared, true);
  assert.equal(afterRetry.round, 2);
  assert.equal(afterRetry.hasMore, false);
  assert.equal(lifecycle.hasMore, false);
  assert.deepEqual(afterRetry.found, [
    { source: "alpha", results: ["a1", "a2"], more: false },
    { source: "beta", results: ["b1"], more: false },
    { source: "exhausted", results: ["e1"], more: false },
  ]);
  assert.deepEqual(afterRetry.skipped, [
    {
      source: "skipped",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 9000,
    },
    {
      source: "beta",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);

  // Late rejection from cancelled round and late resolution from timed-out retry.
  betaCancelled.reject(new Error("late failure"));
  betaRetry.resolve({ ok: true, results: ["b2-late"], more: true });
  await flushMicrotasks();

  assert.deepEqual(lifecycle.snapshot(), afterRetry);
  assert.deepEqual(calls, [
    ["alpha", 1],
    ["beta", 1],
    ["exhausted", 1],
    ["skipped", 1],
    ["alpha", 2],
    ["beta", 2],
    ["alpha", 2],
    ["beta", 2],
  ]);
});
