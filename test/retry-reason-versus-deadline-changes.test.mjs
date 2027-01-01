import assert from "node:assert/strict";
import test from "node:test";
import { compareParallelRetryAt } from "../packages/core/src/parallel-backoff-coverage.ts";
import { summarizeParallelRetryFailureRuns } from "../packages/core/src/parallel-retry-failure-runs.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";

function createManualTimerHarness() {
  const scheduled = [];
  const startTimer = (callback, ms) => {
    const timer = { callback, ms, cancelled: false, fired: false };
    scheduled.push(timer);
    return () => {
      timer.cancelled = true;
    };
  };
  const fireNext = () => {
    const timer = scheduled.find((entry) => !entry.cancelled && !entry.fired);
    assert.ok(timer, "expected an active manual timer to fire");
    timer.fired = true;
    timer.callback();
  };
  return { scheduled, startTimer, fireNext };
}

async function flushMicrotasks(turns = 12) {
  for (let index = 0; index < turns; index += 1) {
    await Promise.resolve();
  }
}

async function runScriptedAttempt(sources, input, timeLimitMs = 50) {
  const harness = createManualTimerHarness();
  const observed = [];
  const promise = searchAllSources(sources, input, {
    timeLimitMs,
    startTimer: harness.startTimer,
    onSource: (outcome) => observed.push(outcome),
  });
  return { harness, observed, promise };
}

const okSource = (source, results, more = false) => ({
  source,
  async search() {
    return { ok: true, results, more };
  },
});

const failSource = (source, kind, message, retryAt) => ({
  source,
  async search() {
    return {
      ok: false,
      kind,
      message,
      ...(retryAt === undefined ? {} : { retryAt }),
    };
  },
});

const hangingSource = (source, signalLog) => ({
  source,
  search(_input, signal) {
    signalLog.push(signal);
    return new Promise(() => {});
  },
});

test("reason runs split only on reason changes while backoff coverage tracks the latest retry deadlines", async () => {
  const stalledSignals = [];

  const attemptDefs = [
    {
      label: "attempt-1",
      sources: [
        okSource("healthy", [{ id: "h1" }]),
        failSource("shifting", "limit-reached", "rate limited", 5000),
        failSource("fixed", "offline", "offline", 4000),
        hangingSource("stalled", stalledSignals),
      ],
    },
    {
      label: "attempt-2",
      sources: [
        okSource("healthy", [{ id: "h2" }]),
        failSource("shifting", "limit-reached", "rate limited", 3000),
        failSource("fixed", "limit-reached", "rate limited", 4000),
        hangingSource("stalled", stalledSignals),
      ],
    },
    {
      label: "attempt-3",
      sources: [
        okSource("healthy", [{ id: "h3" }]),
        failSource("shifting", "limit-reached", "rate limited", 6500),
        failSource("fixed", "sign-in-needed", "sign in required", 4000),
        hangingSource("stalled", stalledSignals),
      ],
    },
    {
      label: "attempt-4",
      sources: [
        okSource("healthy", [{ id: "h4" }]),
        okSource("shifting", []),
        failSource("fixed", "offline", "offline again", 4000),
        hangingSource("stalled", stalledSignals),
      ],
    },
    {
      label: "attempt-5",
      sources: [
        okSource("healthy", [{ id: "h5" }]),
        okSource("shifting", [{ id: "s5" }]),
        okSource("fixed", [{ id: "f5" }]),
        hangingSource("stalled", stalledSignals),
      ],
    },
  ];

  const results = [];
  for (const def of attemptDefs) {
    const run = await runScriptedAttempt(def.sources, { q: def.label }, 50);
    await flushMicrotasks();

    // Healthy peer and scripted responses finish before the manual timeout fires.
    assert.ok(
      run.observed.some(
        (entry) => entry.status === "found" && entry.source === "healthy",
      ),
      `${def.label}: healthy peer should be reported before timeout`,
    );
    assert.equal(run.harness.scheduled.length, 1);
    assert.equal(run.harness.scheduled[0].ms, 50);
    assert.equal(stalledSignals.at(-1).aborted, false);

    run.harness.fireNext();
    const result = await run.promise;
    assert.equal(stalledSignals.at(-1).aborted, true);
    results.push(result);

    // Healthy peer remains available with results in every completed search.
    const healthyFound = result.found.find(
      (entry) => entry.source === "healthy",
    );
    assert.ok(healthyFound, `${def.label}: healthy peer missing from found`);
    assert.equal(healthyFound.results.length, 1);
    assert.equal(
      result.skipped.some((entry) => entry.source === "healthy"),
      false,
    );

    // Timeout carries no retryAt information.
    const stalledSkipped = result.skipped.find(
      (entry) => entry.source === "stalled",
    );
    assert.deepEqual(stalledSkipped, {
      source: "stalled",
      reason: "timeout",
      message: "Source search timed out.",
    });
    assert.equal("retryAt" in stalledSkipped, false);
  }

  // Compare consecutive results with compareParallelRetryAt at manual nowMs = 1000.
  const coverage1to2 = compareParallelRetryAt(results[0], results[1], 1000);
  assert.deepEqual(coverage1to2.movedEarlier, [
    { source: "shifting", previousRetryAt: 5000, retryAt: 3000 },
  ]);
  assert.deepEqual(coverage1to2.movedLater, []);
  assert.deepEqual(coverage1to2.unchanged, [
    {
      source: "fixed",
      retryAt: 4000,
      previousStatus: "waiting",
      status: "waiting",
      waitMs: 3000,
    },
  ]);
  assert.deepEqual(coverage1to2.succeeded, []);
  assert.deepEqual(coverage1to2.lostRetryTime, []);
  assert.deepEqual(coverage1to2.futureDeadlines, [
    { retryAt: 3000, sources: ["shifting"], elapsedWaitCount: 1 },
    { retryAt: 4000, sources: ["fixed"], elapsedWaitCount: 2 },
  ]);
  assert.equal(coverage1to2.current.nextRetryAt, 3000);
  assert.equal(coverage1to2.current.grantsPermission, false);
  assert.equal(coverage1to2.current.schedulesTimers, false);
  assert.equal(coverage1to2.current.sendsRequests, false);
  assert.deepEqual(
    coverage1to2.current.noRetryTime.map((entry) => ({
      source: entry.source,
      reason: entry.reason,
      status: entry.status,
      delayKnown: entry.delayKnown,
      permissionToSend: entry.permissionToSend,
    })),
    [
      {
        source: "stalled",
        reason: "timeout",
        status: "no-retry-time",
        delayKnown: false,
        permissionToSend: false,
      },
    ],
  );

  const coverage2to3 = compareParallelRetryAt(results[1], results[2], 1000);
  assert.deepEqual(coverage2to3.movedEarlier, []);
  assert.deepEqual(coverage2to3.movedLater, [
    { source: "shifting", previousRetryAt: 3000, retryAt: 6500 },
  ]);
  assert.deepEqual(coverage2to3.unchanged, [
    {
      source: "fixed",
      retryAt: 4000,
      previousStatus: "waiting",
      status: "waiting",
      waitMs: 3000,
    },
  ]);
  assert.deepEqual(coverage2to3.futureDeadlines, [
    { retryAt: 4000, sources: ["fixed"], elapsedWaitCount: 1 },
    { retryAt: 6500, sources: ["shifting"], elapsedWaitCount: 2 },
  ]);
  assert.equal(coverage2to3.current.nextRetryAt, 4000);

  // Attempt 4 ends shifting's streak with an empty successful response.
  const coverage3to4 = compareParallelRetryAt(results[2], results[3], 1000);
  assert.deepEqual(coverage3to4.succeeded, ["shifting"]);
  assert.deepEqual(coverage3to4.unchanged, [
    {
      source: "fixed",
      retryAt: 4000,
      previousStatus: "waiting",
      status: "waiting",
      waitMs: 3000,
    },
  ]);
  assert.deepEqual(coverage3to4.futureDeadlines, [
    { retryAt: 4000, sources: ["fixed"], elapsedWaitCount: 1 },
  ]);
  assert.deepEqual(
    results[3].found.find((entry) => entry.source === "shifting"),
    { source: "shifting", results: [], more: false },
  );

  // Attempt 5 ends fixed's streak with a populated page.
  const coverage4to5 = compareParallelRetryAt(results[3], results[4], 1000);
  assert.deepEqual(coverage4to5.succeeded, ["fixed"]);
  assert.deepEqual(coverage4to5.movedEarlier, []);
  assert.deepEqual(coverage4to5.movedLater, []);
  assert.deepEqual(coverage4to5.unchanged, []);
  assert.deepEqual(coverage4to5.futureDeadlines, []);
  assert.equal(coverage4to5.current.nextRetryAt, null);
  assert.deepEqual(
    results[4].found.find((entry) => entry.source === "fixed"),
    { source: "fixed", results: [{ id: "f5" }], more: false },
  );

  // summarizeParallelRetryFailureRuns splits only on reason changes, never on retryAt shifts.
  const failureRuns = summarizeParallelRetryFailureRuns(results);
  assert.deepEqual(failureRuns, [
    {
      source: "shifting",
      stretches: [
        {
          firstAttempt: 1,
          lastAttempt: 3,
          endedBySuccess: true,
          reasonRuns: [
            { reason: "limit-reached", firstAttempt: 1, lastAttempt: 3 },
          ],
        },
      ],
    },
    {
      source: "fixed",
      stretches: [
        {
          firstAttempt: 1,
          lastAttempt: 4,
          endedBySuccess: true,
          reasonRuns: [
            { reason: "offline", firstAttempt: 1, lastAttempt: 1 },
            { reason: "limit-reached", firstAttempt: 2, lastAttempt: 2 },
            { reason: "sign-in-needed", firstAttempt: 3, lastAttempt: 3 },
            { reason: "offline", firstAttempt: 4, lastAttempt: 4 },
          ],
        },
      ],
    },
    {
      source: "stalled",
      stretches: [
        {
          firstAttempt: 1,
          lastAttempt: 5,
          endedBySuccess: false,
          reasonRuns: [{ reason: "timeout", firstAttempt: 1, lastAttempt: 5 }],
        },
      ],
    },
  ]);

  // Healthy peer has no failure stretches.
  assert.equal(
    failureRuns.some((entry) => entry.source === "healthy"),
    false,
  );
});

test("timeout following a known deadline records lostRetryTime and splits the reason run while advancing manual time marks fixed deadlines elapsed", async () => {
  const stalledSignals = [];

  const firstRun = await runScriptedAttempt(
    [
      okSource("healthy", [{ id: "h1" }]),
      failSource("flaky", "limit-reached", "rate limited", 4000),
      failSource("steady", "offline", "offline", 4000),
    ],
    { q: "first" },
    50,
  );
  await flushMicrotasks();
  const firstResult = await firstRun.promise;
  // All sources settled before timeout, so the manual timer was cancelled.
  assert.equal(firstRun.harness.scheduled[0].cancelled, true);
  assert.equal(firstRun.harness.scheduled[0].fired, false);

  const secondRun = await runScriptedAttempt(
    [
      okSource("healthy", [{ id: "h2" }]),
      hangingSource("flaky", stalledSignals),
      failSource("steady", "limit-reached", "rate limited", 4000),
    ],
    { q: "second" },
    50,
  );
  await flushMicrotasks();
  assert.equal(stalledSignals[0].aborted, false);
  secondRun.harness.fireNext();
  const secondResult = await secondRun.promise;
  assert.equal(stalledSignals[0].aborted, true);

  // At manual nowMs = 4500, the unchanged deadline of 4000 has elapsed,
  // while flaky lost its retry time because the timeout carries none.
  const coverage = compareParallelRetryAt(firstResult, secondResult, 4500);
  assert.deepEqual(coverage.lostRetryTime, [
    { source: "flaky", previousRetryAt: 4000, reason: "timeout" },
  ]);
  assert.deepEqual(coverage.unchanged, [
    {
      source: "steady",
      retryAt: 4000,
      previousStatus: "elapsed",
      status: "elapsed",
      overdueMs: 500,
    },
  ]);
  assert.deepEqual(coverage.futureDeadlines, []);
  assert.equal(coverage.current.nextRetryAt, null);
  assert.equal(coverage.current.elapsed.length, 1);
  assert.equal(coverage.current.elapsed[0].permissionToSend, false);
  assert.equal(coverage.current.noRetryTime.length, 1);
  assert.equal(coverage.current.noRetryTime[0].source, "flaky");
  assert.equal(coverage.current.noRetryTime[0].reason, "timeout");
  assert.equal(coverage.current.noRetryTime[0].permissionToSend, false);

  assert.deepEqual(
    summarizeParallelRetryFailureRuns([firstResult, secondResult]),
    [
      {
        source: "flaky",
        stretches: [
          {
            firstAttempt: 1,
            lastAttempt: 2,
            endedBySuccess: false,
            reasonRuns: [
              { reason: "limit-reached", firstAttempt: 1, lastAttempt: 1 },
              { reason: "timeout", firstAttempt: 2, lastAttempt: 2 },
            ],
          },
        ],
      },
      {
        source: "steady",
        stretches: [
          {
            firstAttempt: 1,
            lastAttempt: 2,
            endedBySuccess: false,
            reasonRuns: [
              { reason: "offline", firstAttempt: 1, lastAttempt: 1 },
              { reason: "limit-reached", firstAttempt: 2, lastAttempt: 2 },
            ],
          },
        ],
      },
    ],
  );
});
