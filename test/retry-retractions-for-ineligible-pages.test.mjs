import assert from "node:assert/strict";
import test from "node:test";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { selectParallelPageRetries } from "../packages/core/src/parallel-page-retry-selection.ts";
import { explainParallelRetryResultRetractions } from "../packages/core/src/parallel-retry-result-retractions.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function manualTimer() {
  const timers = [];
  return {
    timers,
    startTimer(callback, ms) {
      const timer = { callback, ms, cleared: false, fired: false };
      timers.push(timer);
      return () => {
        timer.cleared = true;
      };
    },
    fire(index = 0) {
      const timer = timers[index];
      assert.ok(timer, `expected timer ${index} to exist`);
      timer.fired = true;
      timer.callback();
    },
  };
}

function byId(item) {
  return item.id;
}

function makeFixtureSources(handlers, calls) {
  return Object.entries(handlers).map(([source, handler]) => ({
    source,
    search(input, signal) {
      calls.push({ source, input, signal });
      return handler(input, signal);
    },
  }));
}

async function runInitialSnapshot(entries, completionOrder) {
  const timer = manualTimer();
  const gates = new Map(entries.map((entry) => [entry.source, deferred()]));
  const sources = entries.map((entry) => ({
    source: entry.source,
    search: () => gates.get(entry.source).promise,
  }));

  const pending = searchAllSources(sources, "page-query", {
    timeLimitMs: 100,
    startTimer: timer.startTimer,
  });

  for (const name of completionOrder) {
    const entry = entries.find((item) => item.source === name);
    assert.ok(entry, `missing fixture entry for ${name}`);
    gates.get(name).resolve(entry.answer);
  }

  const snapshot = await pending;
  assert.equal(timer.timers[0].cleared, true);
  return snapshot;
}

function makeRetryState({ completedResults, readyRetryAt, waitingRetryAt }) {
  return {
    found: [
      {
        source: "completed",
        results: completedResults,
        more: false,
      },
    ],
    skipped: [
      {
        source: "ready",
        reason: "limit-reached",
        message: "Source rate limit reached.",
        retryAt: readyRetryAt,
      },
      {
        source: "waiting",
        reason: "limit-reached",
        message: "Source rate limit reached.",
        retryAt: waitingRetryAt,
      },
    ],
  };
}

const FIXTURE_ENTRIES = [
  {
    source: "completed",
    answer: {
      ok: true,
      results: [
        { id: "shared-hit", title: "Shared hit (completed)" },
        { id: "completed-only", title: "Completed only" },
      ],
      more: false,
    },
  },
  {
    source: "ready",
    answer: {
      ok: true,
      results: [
        { id: "shared-hit", title: "Shared hit (ready)" },
        { id: "ready-unique", title: "Unique to retried page" },
      ],
      more: false,
    },
  },
  {
    source: "waiting",
    answer: {
      ok: true,
      results: [{ id: "waiting-unchanged", title: "Unchanged waiting hit" }],
      more: false,
    },
  },
];

const FIXTURE_REQUESTS = [
  { source: "completed", input: { text: "page-query", page: 2 } },
  { source: "ready", input: { text: "page-query", page: 2 } },
  { source: "waiting", input: { text: "page-query", page: 2 } },
];

test("only the due page runs and unattempted pages keep their prior evidence", async () => {
  const now = 1_000;
  const before = await runInitialSnapshot(FIXTURE_ENTRIES, [
    "completed",
    "ready",
    "waiting",
  ]);
  const priorSkipped = {
    source: "deferred",
    reason: "offline",
    message: "Source is offline.",
  };
  const beforeWithSkipped = {
    found: before.found,
    skipped: [priorSkipped],
  };

  const retryState = makeRetryState({
    completedResults: FIXTURE_ENTRIES[0].answer.results,
    readyRetryAt: now,
    waitingRetryAt: now + 500,
  });

  const calls = [];
  const sources = makeFixtureSources(
    {
      completed: () => {
        throw new Error("completed source must not be retried");
      },
      ready: () => Promise.resolve({ ok: true, results: [], more: false }),
      waiting: () => {
        throw new Error("waiting source must not be retried before retryAt");
      },
    },
    calls,
  );

  const selection = selectParallelPageRetries(
    sources,
    FIXTURE_REQUESTS,
    retryState,
    now,
  );

  assert.deepEqual(
    selection.requests.map((entry) => entry.source.source),
    ["ready"],
  );
  assert.deepEqual(selection.unavailable, [
    { source: "waiting", reason: "retry-not-due", retryAt: now + 500 },
  ]);

  const retryTimer = manualTimer();
  const readyRun = await searchAllSources(
    selection.requests.map((entry) => entry.source),
    selection.requests[0].input,
    {
      timeLimitMs: 100,
      startTimer: retryTimer.startTimer,
    },
  );
  assert.equal(retryTimer.timers[0].cleared, true);
  assert.deepEqual(
    calls.map((call) => ({ source: call.source, input: call.input })),
    [{ source: "ready", input: { text: "page-query", page: 2 } }],
  );

  // Only the retried page appears in the partial-retry snapshot; completed,
  // waiting, and deferred are unattempted and keep their prior state.
  const report = explainParallelRetryResultRetractions(
    beforeWithSkipped,
    readyRun,
    byId,
  );

  assert.deepEqual(report.unattemptedSources, [
    "completed",
    "deferred",
    "waiting",
  ]);
  assert.deepEqual(report.skipped, [priorSkipped]);

  assert.deepEqual(
    report.supported.map((row) => ({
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
        id: "completed-only",
        status: "supported",
        previousSources: ["completed"],
        supportingSources: ["completed"],
        withdrawnSources: [],
        unattemptedSources: ["completed"],
        unresolvedSources: [],
      },
      {
        id: "shared-hit",
        status: "supported",
        previousSources: ["completed", "ready"],
        supportingSources: ["completed"],
        withdrawnSources: ["ready"],
        unattemptedSources: ["completed"],
        unresolvedSources: [],
      },
      {
        id: "waiting-unchanged",
        status: "supported",
        previousSources: ["waiting"],
        supportingSources: ["waiting"],
        withdrawnSources: [],
        unattemptedSources: ["waiting"],
        unresolvedSources: [],
      },
    ],
  );

  assert.deepEqual(
    report.confirmedRemovals.map((row) => ({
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
        id: "ready-unique",
        status: "confirmed-removal",
        previousSources: ["ready"],
        supportingSources: [],
        withdrawnSources: ["ready"],
        unattemptedSources: [],
        unresolvedSources: [],
      },
    ],
  );
  assert.deepEqual(report.unresolved, []);
});

test("recovered empty result differs from timeout while skipped reasons stay attributable", async () => {
  const now = 2_000;
  const before = await runInitialSnapshot(FIXTURE_ENTRIES, [
    "completed",
    "ready",
    "waiting",
  ]);
  const retryState = makeRetryState({
    completedResults: FIXTURE_ENTRIES[0].answer.results,
    readyRetryAt: now - 10,
    waitingRetryAt: now + 250,
  });

  // Case A: ready page recovers with an authoritative empty result.
  const emptyCalls = [];
  const emptySelection = selectParallelPageRetries(
    makeFixtureSources(
      {
        completed: () => {
          throw new Error("completed source must not be retried");
        },
        ready: () => Promise.resolve({ ok: true, results: [], more: false }),
        waiting: () => {
          throw new Error("waiting source must not be retried");
        },
      },
      emptyCalls,
    ),
    FIXTURE_REQUESTS,
    retryState,
    now,
  );
  assert.deepEqual(
    emptySelection.requests.map((entry) => entry.source.source),
    ["ready"],
  );
  assert.deepEqual(emptySelection.unavailable, [
    { source: "waiting", reason: "retry-not-due", retryAt: now + 250 },
  ]);

  const emptyTimer = manualTimer();
  const emptyRun = await searchAllSources(
    emptySelection.requests.map((entry) => entry.source),
    emptySelection.requests[0].input,
    {
      timeLimitMs: 100,
      startTimer: emptyTimer.startTimer,
    },
  );
  const waitingSkipped = {
    source: "waiting",
    reason: "limit-reached",
    message: "Source rate limit reached.",
    retryAt: now + 250,
  };
  const afterEmpty = {
    found: [retryState.found[0], ...emptyRun.found],
    skipped: [...emptyRun.skipped, waitingSkipped],
  };

  const emptyReport = explainParallelRetryResultRetractions(
    before,
    afterEmpty,
    byId,
  );

  assert.deepEqual(
    emptyReport.confirmedRemovals.map((row) => ({
      id: row.id,
      withdrawnSources: row.withdrawnSources,
      unresolvedSources: row.unresolvedSources,
    })),
    [
      {
        id: "ready-unique",
        withdrawnSources: ["ready"],
        unresolvedSources: [],
      },
    ],
  );
  assert.deepEqual(
    emptyReport.unresolved.map((row) => ({
      id: row.id,
      withdrawnSources: row.withdrawnSources,
      unresolvedSources: row.unresolvedSources,
    })),
    [
      {
        id: "waiting-unchanged",
        withdrawnSources: [],
        unresolvedSources: [waitingSkipped],
      },
    ],
  );
  assert.deepEqual(emptyReport.skipped, [waitingSkipped]);

  // Case B: ready page times out on retry; its unique hit stays unresolved, not removed.
  const timeoutCalls = [];
  const neverSettles = deferred();
  const timeoutSelection = selectParallelPageRetries(
    makeFixtureSources(
      {
        completed: () => {
          throw new Error("completed source must not be retried");
        },
        ready: () => neverSettles.promise,
        waiting: () => {
          throw new Error("waiting source must not be retried");
        },
      },
      timeoutCalls,
    ),
    FIXTURE_REQUESTS,
    retryState,
    now,
  );
  assert.deepEqual(
    timeoutSelection.requests.map((entry) => entry.source.source),
    ["ready"],
  );

  const timeoutTimer = manualTimer();
  const timeoutPromise = searchAllSources(
    timeoutSelection.requests.map((entry) => entry.source),
    timeoutSelection.requests[0].input,
    {
      timeLimitMs: 100,
      startTimer: timeoutTimer.startTimer,
    },
  );
  assert.equal(timeoutCalls[0].signal.aborted, false);
  timeoutTimer.fire(0);
  const timeoutRun = await timeoutPromise;
  assert.equal(timeoutCalls[0].signal.aborted, true);

  const readyTimeout = {
    source: "ready",
    reason: "timeout",
    message: "Source search timed out.",
  };
  const afterTimeout = {
    found: [retryState.found[0], ...timeoutRun.found],
    skipped: [...timeoutRun.skipped, waitingSkipped],
  };

  const timeoutReport = explainParallelRetryResultRetractions(
    before,
    afterTimeout,
    byId,
  );

  assert.deepEqual(timeoutReport.confirmedRemovals, []);
  assert.deepEqual(
    timeoutReport.supported
      .filter((row) => row.id === "shared-hit")
      .map((row) => ({
        supportingSources: row.supportingSources,
        withdrawnSources: row.withdrawnSources,
        unresolvedSources: row.unresolvedSources,
      })),
    [
      {
        supportingSources: ["completed"],
        withdrawnSources: [],
        unresolvedSources: [readyTimeout],
      },
    ],
  );
  assert.deepEqual(
    timeoutReport.unresolved.map((row) => ({
      id: row.id,
      withdrawnSources: row.withdrawnSources,
      unresolvedSources: row.unresolvedSources,
    })),
    [
      {
        id: "ready-unique",
        withdrawnSources: [],
        unresolvedSources: [readyTimeout],
      },
      {
        id: "waiting-unchanged",
        withdrawnSources: [],
        unresolvedSources: [waitingSkipped],
      },
    ],
  );
  assert.deepEqual(timeoutReport.skipped, [readyTimeout, waitingSkipped]);
  assert.equal(emptyCalls.length, 1);
  assert.equal(timeoutCalls.length, 1);
});

test("retraction explanations match across forward and reversed completion order", async () => {
  const now = 3_000;
  const runScenario = async (order, readyOutcome) => {
    const before = await runInitialSnapshot(FIXTURE_ENTRIES, order);
    const waitingSkipped = {
      source: "waiting",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: now + 400,
    };
    const retryState = {
      found: [
        {
          source: "completed",
          results: FIXTURE_ENTRIES[0].answer.results,
          more: false,
        },
      ],
      skipped: [
        {
          source: "ready",
          reason: "limit-reached",
          message: "Source rate limit reached.",
          retryAt: now,
        },
        waitingSkipped,
      ],
    };

    const calls = [];
    const orderedSources = [...order].map((name) => ({
      source: name,
      search(input, signal) {
        calls.push({ source: name, input, signal });
        if (name !== "ready") {
          throw new Error(`unexpected retry for ${name}`);
        }
        return readyOutcome === "timeout"
          ? deferred().promise
          : Promise.resolve({ ok: true, results: [], more: false });
      },
    }));
    const orderedRequests = [...order].map((source) => ({
      source,
      input: { text: "page-query", page: 2 },
    }));

    const selection = selectParallelPageRetries(
      orderedSources,
      orderedRequests,
      retryState,
      now,
    );
    assert.deepEqual(
      selection.requests.map((entry) => entry.source.source),
      ["ready"],
    );
    assert.deepEqual(selection.unavailable, [
      { source: "waiting", reason: "retry-not-due", retryAt: now + 400 },
    ]);

    const retryTimer = manualTimer();
    const runPromise = searchAllSources(
      selection.requests.map((entry) => entry.source),
      selection.requests[0].input,
      {
        timeLimitMs: 100,
        startTimer: retryTimer.startTimer,
      },
    );
    if (readyOutcome === "timeout") {
      retryTimer.fire(0);
    }
    const readyRun = await runPromise;
    assert.deepEqual(
      calls.map((call) => call.source),
      ["ready"],
    );

    const after =
      order[0] === "completed"
        ? {
            found: [retryState.found[0], ...readyRun.found],
            skipped: [...readyRun.skipped, waitingSkipped],
          }
        : {
            found: [...readyRun.found, retryState.found[0]],
            skipped: [waitingSkipped, ...readyRun.skipped],
          };

    return explainParallelRetryResultRetractions(before, after, byId);
  };

  const forwardEmpty = await runScenario(
    ["completed", "ready", "waiting"],
    "empty",
  );
  const reversedEmpty = await runScenario(
    ["waiting", "ready", "completed"],
    "empty",
  );
  assert.deepEqual(reversedEmpty, forwardEmpty);

  const forwardTimeout = await runScenario(
    ["completed", "ready", "waiting"],
    "timeout",
  );
  const reversedTimeout = await runScenario(
    ["waiting", "ready", "completed"],
    "timeout",
  );
  assert.deepEqual(reversedTimeout, forwardTimeout);
});

test("selectParallelPageRetries reports already-succeeded and gates waiting pages strictly by retryAt", () => {
  const sources = FIXTURE_ENTRIES.map((entry) => ({
    source: entry.source,
    search: () => Promise.resolve({ ok: true, results: [], more: false }),
  }));
  const completed = {
    found: [
      {
        source: "completed",
        results: FIXTURE_ENTRIES[0].answer.results,
        more: false,
      },
    ],
    skipped: [
      {
        source: "completed",
        reason: "error",
        message: "Source search failed.",
      },
      {
        source: "waiting",
        reason: "limit-reached",
        message: "Source rate limit reached.",
        retryAt: 500,
      },
    ],
  };

  const beforeDue = selectParallelPageRetries(
    sources,
    FIXTURE_REQUESTS,
    completed,
    499,
  );
  assert.deepEqual(beforeDue.requests, []);
  assert.deepEqual(beforeDue.unavailable, [
    { source: "completed", reason: "already-succeeded" },
    { source: "waiting", reason: "retry-not-due", retryAt: 500 },
  ]);

  const atDue = selectParallelPageRetries(
    sources,
    FIXTURE_REQUESTS,
    completed,
    500,
  );
  assert.deepEqual(
    atDue.requests.map((entry) => entry.source.source),
    ["waiting"],
  );
  assert.deepEqual(atDue.unavailable, [
    { source: "completed", reason: "already-succeeded" },
  ]);
});
