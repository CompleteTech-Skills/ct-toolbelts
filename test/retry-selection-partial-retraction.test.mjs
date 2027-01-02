import assert from "node:assert/strict";
import test from "node:test";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { retrySkippedSources } from "../packages/core/src/parallel-search-progressive-retry.ts";
import { selectParallelPageRetries } from "../packages/core/src/parallel-page-retry-selection.ts";
import { explainParallelRetryResultRetractions } from "../packages/core/src/parallel-retry-result-retractions.ts";

const byId = (item) => item.id;

function createClock(startMs) {
  let current = startMs;
  return {
    now() {
      return current;
    },
    advanceTo(targetMs) {
      assert.ok(targetMs >= current, "clock must not move backwards");
      current = targetMs;
    },
  };
}

function createManualTimer() {
  const timers = [];
  return {
    startTimer(callback, ms) {
      const entry = { callback, ms, cleared: false };
      timers.push(entry);
      return () => {
        entry.cleared = true;
      };
    },
    fireAll() {
      for (const entry of timers) {
        if (!entry.cleared) entry.callback();
      }
    },
  };
}

function createPendingAnswer(signal) {
  return new Promise((_resolve, reject) => {
    signal?.addEventListener(
      "abort",
      () => reject(new Error("aborted by timer")),
      { once: true },
    );
  });
}

function makeConnector(name, phases, calls) {
  let phaseIndex = 0;
  return {
    source: name,
    async search(input, signal) {
      const phase = phases[phaseIndex] ?? phases.at(-1);
      phaseIndex += 1;
      calls.push({
        source: name,
        phase: phase.label,
        input: { text: input.text, page: input.page },
      });
      return phase.run(input, signal);
    },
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
    unresolvedSources: row.unresolvedSources.map((entry) => ({
      source: entry.source,
      reason: entry.reason,
      ...(entry.retryAt === undefined ? {} : { retryAt: entry.retryAt }),
    })),
  }));
}

function summarizeSkipped(entries) {
  return entries.map((entry) => ({
    source: entry.source,
    reason: entry.reason,
    ...(entry.retryAt === undefined ? {} : { retryAt: entry.retryAt }),
  }));
}

test("staggered retry waves distinguish empty success, deferred retries, repeated timeout, and missing requests", async () => {
  const queryInput = { text: "offline tool belts", page: 2 };
  const clock = createClock(500);
  const calls = [];

  const sharedHit = { id: "shared-hit", title: "Shared Belt" };
  const alphaOnly = { id: "alpha-only", title: "Alpha Belt" };
  const betaOnly = { id: "beta-only", title: "Beta Belt" };
  const gammaOnly = { id: "gamma-only", title: "Gamma Belt" };
  const deltaOnly = { id: "delta-only", title: "Delta Belt" };

  const sources = [
    makeConnector(
      "alpha",
      [
        {
          label: "baseline",
          run: async () => ({
            ok: true,
            results: [sharedHit, alphaOnly],
            more: false,
          }),
        },
        {
          label: "refresh",
          run: async () => ({
            ok: false,
            kind: "limit-reached",
            message: "rate limited until 1000",
            retryAt: 1000,
          }),
        },
        {
          label: "wave-1",
          run: async () => ({ ok: true, results: [], more: false }),
        },
      ],
      calls,
    ),
    makeConnector(
      "beta",
      [
        {
          label: "baseline",
          run: async () => ({
            ok: true,
            results: [sharedHit, betaOnly],
            more: false,
          }),
        },
        {
          label: "refresh",
          run: async () => ({
            ok: false,
            kind: "limit-reached",
            message: "rate limited until 2000",
            retryAt: 2000,
          }),
        },
        {
          label: "wave-2",
          run: async () => ({
            ok: true,
            results: [sharedHit],
            more: false,
          }),
        },
      ],
      calls,
    ),
    makeConnector(
      "gamma",
      [
        {
          label: "baseline",
          run: async () => ({ ok: true, results: [gammaOnly], more: false }),
        },
        {
          label: "refresh",
          run: async (_input, signal) => createPendingAnswer(signal),
        },
        {
          label: "wave-1",
          run: async (_input, signal) => createPendingAnswer(signal),
        },
        {
          label: "wave-2",
          run: async (_input, signal) => createPendingAnswer(signal),
        },
      ],
      calls,
    ),
    makeConnector(
      "delta",
      [
        {
          label: "baseline",
          run: async () => ({ ok: true, results: [deltaOnly], more: false }),
        },
        {
          label: "refresh",
          run: async () => ({
            ok: false,
            kind: "offline",
            message: "offline",
          }),
        },
      ],
      calls,
    ),
  ];

  // Saved original requests intentionally omit delta to model an unavailable request.
  const savedRequests = [
    { source: "alpha", input: queryInput },
    { source: "beta", input: queryInput },
    { source: "gamma", input: queryInput },
  ];

  // 1. Successful baseline.
  const baselineTimer = createManualTimer();
  const baseline = await searchAllSources(sources, queryInput, {
    timeLimitMs: 100,
    startTimer: baselineTimer.startTimer,
  });
  assert.equal(baseline.skipped.length, 0);
  assert.equal(baseline.found.length, 4);

  // 2. Failed refresh where gamma times out via the controlled timer.
  const refreshTimer = createManualTimer();
  const refreshPromise = searchAllSources(sources, queryInput, {
    timeLimitMs: 100,
    startTimer: refreshTimer.startTimer,
  });
  await new Promise((resolve) => setImmediate(resolve));
  refreshTimer.fireAll();
  const refresh = await refreshPromise;

  assert.equal(refresh.found.length, 0);
  assert.deepEqual(summarizeSkipped(refresh.skipped), [
    { source: "alpha", reason: "limit-reached", retryAt: 1000 },
    { source: "beta", reason: "limit-reached", retryAt: 2000 },
    { source: "gamma", reason: "timeout" },
    { source: "delta", reason: "offline" },
  ]);

  const refreshReport = explainParallelRetryResultRetractions(
    baseline,
    refresh,
    byId,
  );
  assert.deepEqual(refreshReport.supported, []);
  assert.deepEqual(refreshReport.confirmedRemovals, []);
  assert.equal(refreshReport.unresolved.length, 5);
  assert.deepEqual(refreshReport.unattemptedSources, []);

  // 3. Wave 1 at t = 1000: alpha and gamma are due; beta is deferred; delta has no saved request.
  clock.advanceTo(1000);
  const wave1CallsBefore = calls.length;
  const wave1Selection = selectParallelPageRetries(
    sources,
    savedRequests,
    refresh,
    clock.now(),
  );

  assert.deepEqual(
    wave1Selection.requests.map((entry) => ({
      source: entry.source.source,
      input: entry.input,
    })),
    [
      { source: "alpha", input: queryInput },
      { source: "gamma", input: queryInput },
    ],
  );
  assert.deepEqual(wave1Selection.unavailable, [
    { source: "beta", reason: "retry-not-due", retryAt: 2000 },
    { source: "delta", reason: "request-unavailable" },
  ]);

  const wave1Timer = createManualTimer();
  const wave1Promise = retrySkippedSources(
    sources,
    queryInput,
    refresh,
    wave1Selection.requests.map((entry) => entry.source.source),
    { timeLimitMs: 100, startTimer: wave1Timer.startTimer },
  );
  await new Promise((resolve) => setImmediate(resolve));
  wave1Timer.fireAll();
  const wave1Result = await wave1Promise;

  assert.deepEqual(calls.slice(wave1CallsBefore), [
    { source: "alpha", phase: "wave-1", input: queryInput },
    { source: "gamma", phase: "wave-1", input: queryInput },
  ]);

  const wave1Report = explainParallelRetryResultRetractions(
    baseline,
    wave1Result,
    byId,
  );
  assert.deepEqual(wave1Report.supported, []);
  assert.deepEqual(summarizeRows(wave1Report.confirmedRemovals), [
    {
      id: "alpha-only",
      status: "confirmed-removal",
      previousSources: ["alpha"],
      supportingSources: [],
      withdrawnSources: ["alpha"],
      unattemptedSources: [],
      unresolvedSources: [],
    },
  ]);
  assert.deepEqual(summarizeRows(wave1Report.unresolved), [
    {
      id: "beta-only",
      status: "unresolved",
      previousSources: ["beta"],
      supportingSources: [],
      withdrawnSources: [],
      unattemptedSources: [],
      unresolvedSources: [
        { source: "beta", reason: "limit-reached", retryAt: 2000 },
      ],
    },
    {
      id: "delta-only",
      status: "unresolved",
      previousSources: ["delta"],
      supportingSources: [],
      withdrawnSources: [],
      unattemptedSources: [],
      unresolvedSources: [{ source: "delta", reason: "offline" }],
    },
    {
      id: "gamma-only",
      status: "unresolved",
      previousSources: ["gamma"],
      supportingSources: [],
      withdrawnSources: [],
      unattemptedSources: [],
      unresolvedSources: [{ source: "gamma", reason: "timeout" }],
    },
    {
      id: "shared-hit",
      status: "unresolved",
      previousSources: ["alpha", "beta"],
      supportingSources: [],
      withdrawnSources: ["alpha"],
      unattemptedSources: [],
      unresolvedSources: [
        { source: "beta", reason: "limit-reached", retryAt: 2000 },
      ],
    },
  ]);
  assert.deepEqual(summarizeSkipped(wave1Report.skipped), [
    { source: "beta", reason: "limit-reached", retryAt: 2000 },
    { source: "delta", reason: "offline" },
    { source: "gamma", reason: "timeout" },
  ]);
  assert.deepEqual(wave1Report.unattemptedSources, []);

  // Before t = 2000, beta is still deferred and must not be selected.
  clock.advanceTo(1999);
  const prematureSelection = selectParallelPageRetries(
    sources,
    savedRequests,
    wave1Result,
    clock.now(),
  );
  assert.deepEqual(
    prematureSelection.requests.map((entry) => entry.source.source),
    ["gamma"],
  );
  assert.deepEqual(prematureSelection.unavailable, [
    { source: "beta", reason: "retry-not-due", retryAt: 2000 },
    { source: "delta", reason: "request-unavailable" },
  ]);

  // 4. Wave 2 at t = 2000: beta and gamma are due; delta still lacks its original request.
  clock.advanceTo(2000);
  const wave2CallsBefore = calls.length;
  const wave2Selection = selectParallelPageRetries(
    sources,
    savedRequests,
    wave1Result,
    clock.now(),
  );

  assert.deepEqual(
    wave2Selection.requests.map((entry) => ({
      source: entry.source.source,
      input: entry.input,
    })),
    [
      { source: "beta", input: queryInput },
      { source: "gamma", input: queryInput },
    ],
  );
  assert.deepEqual(wave2Selection.unavailable, [
    { source: "delta", reason: "request-unavailable" },
  ]);

  const wave2Timer = createManualTimer();
  const wave2Promise = retrySkippedSources(
    sources,
    queryInput,
    wave1Result,
    wave2Selection.requests.map((entry) => entry.source.source),
    { timeLimitMs: 100, startTimer: wave2Timer.startTimer },
  );
  await new Promise((resolve) => setImmediate(resolve));
  wave2Timer.fireAll();
  const wave2Result = await wave2Promise;

  assert.deepEqual(calls.slice(wave2CallsBefore), [
    { source: "beta", phase: "wave-2", input: queryInput },
    { source: "gamma", phase: "wave-2", input: queryInput },
  ]);

  const wave2Report = explainParallelRetryResultRetractions(
    baseline,
    wave2Result,
    byId,
  );
  assert.deepEqual(summarizeRows(wave2Report.supported), [
    {
      id: "shared-hit",
      status: "supported",
      previousSources: ["alpha", "beta"],
      supportingSources: ["beta"],
      withdrawnSources: ["alpha"],
      unattemptedSources: [],
      unresolvedSources: [],
    },
  ]);
  assert.deepEqual(summarizeRows(wave2Report.confirmedRemovals), [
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
  ]);
  assert.deepEqual(summarizeRows(wave2Report.unresolved), [
    {
      id: "delta-only",
      status: "unresolved",
      previousSources: ["delta"],
      supportingSources: [],
      withdrawnSources: [],
      unattemptedSources: [],
      unresolvedSources: [{ source: "delta", reason: "offline" }],
    },
    {
      id: "gamma-only",
      status: "unresolved",
      previousSources: ["gamma"],
      supportingSources: [],
      withdrawnSources: [],
      unattemptedSources: [],
      unresolvedSources: [{ source: "gamma", reason: "timeout" }],
    },
  ]);
  assert.deepEqual(summarizeSkipped(wave2Report.skipped), [
    { source: "delta", reason: "offline" },
    { source: "gamma", reason: "timeout" },
  ]);
  assert.deepEqual(wave2Report.unattemptedSources, []);
});

test("unmerged partial wave never treats deferred or request-unavailable sources as empty responses", async () => {
  const queryInput = { text: "shared query", page: 3 };
  const calls = [];
  const shared = { id: "shared", title: "Shared Hit" };
  const alphaOnly = { id: "alpha-only", title: "Alpha Only" };
  const betaOnly = { id: "beta-only", title: "Beta Only" };
  const deltaOnly = { id: "delta-only", title: "Delta Only" };

  const baseline = {
    found: [
      { source: "alpha", results: [shared, alphaOnly], more: false },
      { source: "beta", results: [shared, betaOnly], more: false },
      { source: "delta", results: [deltaOnly], more: false },
    ],
    skipped: [],
  };

  const refresh = {
    found: [],
    skipped: [
      {
        source: "alpha",
        reason: "limit-reached",
        message: "Source rate limit reached.",
        retryAt: 1000,
      },
      {
        source: "beta",
        reason: "limit-reached",
        message: "Source rate limit reached.",
        retryAt: 2000,
      },
      { source: "delta", reason: "offline", message: "Source is offline." },
    ],
  };

  const sources = [
    makeConnector(
      "alpha",
      [
        {
          label: "wave-1",
          run: async () => ({ ok: true, results: [], more: false }),
        },
      ],
      calls,
    ),
    makeConnector(
      "beta",
      [
        {
          label: "unexpected-early-call",
          run: async () => ({ ok: true, results: [], more: false }),
        },
      ],
      calls,
    ),
    makeConnector(
      "delta",
      [
        {
          label: "unexpected-missing-request-call",
          run: async () => ({ ok: true, results: [], more: false }),
        },
      ],
      calls,
    ),
  ];

  const selection = selectParallelPageRetries(
    sources,
    [
      { source: "alpha", input: queryInput },
      { source: "beta", input: queryInput },
    ],
    refresh,
    1000,
  );
  assert.deepEqual(
    selection.requests.map((entry) => entry.source.source),
    ["alpha"],
  );
  assert.deepEqual(selection.unavailable, [
    { source: "beta", reason: "retry-not-due", retryAt: 2000 },
    { source: "delta", reason: "request-unavailable" },
  ]);

  const partialWave = await searchAllSources(
    selection.requests.map((entry) => entry.source),
    queryInput,
    { timeLimitMs: 100, startTimer: createManualTimer().startTimer },
  );
  assert.deepEqual(calls, [
    { source: "alpha", phase: "wave-1", input: queryInput },
  ]);

  const report = explainParallelRetryResultRetractions(
    baseline,
    partialWave,
    byId,
  );
  assert.deepEqual(
    report.confirmedRemovals.map((row) => row.id),
    ["alpha-only"],
  );
  assert.deepEqual(
    report.supported.map((row) => ({
      id: row.id,
      supportingSources: row.supportingSources,
      withdrawnSources: row.withdrawnSources,
      unattemptedSources: row.unattemptedSources,
    })),
    [
      {
        id: "beta-only",
        supportingSources: ["beta"],
        withdrawnSources: [],
        unattemptedSources: ["beta"],
      },
      {
        id: "delta-only",
        supportingSources: ["delta"],
        withdrawnSources: [],
        unattemptedSources: ["delta"],
      },
      {
        id: "shared",
        supportingSources: ["beta"],
        withdrawnSources: ["alpha"],
        unattemptedSources: ["beta"],
      },
    ],
  );
  assert.deepEqual(report.unresolved, []);
  assert.deepEqual(report.unattemptedSources, ["beta", "delta"]);
});
