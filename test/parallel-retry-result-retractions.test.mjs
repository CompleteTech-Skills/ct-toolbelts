import assert from "node:assert/strict";
import test from "node:test";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { retrySkippedSources } from "../packages/core/src/parallel-search-progressive-retry.ts";
import { explainParallelRetryResultRetractions } from "../packages/core/src/parallel-retry-result-retractions.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function manualTimer() {
  const timers = [];
  return {
    startTimer(callback) {
      const timer = { callback, cleared: false };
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

const byId = (item) => item.id;

test("distinguishes authoritative empty success from timeout and preserves overlapping support", () => {
  const previous = {
    found: [
      {
        source: "alpha",
        results: [
          { id: "only-alpha", name: "Alpha Hit" },
          { id: "shared", name: "Shared Hit" },
          { id: "alpha-and-beta", name: "Cross Hit" },
        ],
        more: false,
      },
      {
        source: "beta",
        results: [
          { id: "only-beta", name: "Beta Hit" },
          { id: "alpha-and-beta", name: "Cross Hit" },
        ],
        more: false,
      },
      {
        source: "gamma",
        results: [{ id: "shared", name: "Shared Hit" }],
        more: false,
      },
    ],
    skipped: [],
  };

  const current = {
    found: [
      // Authoritative empty success: withdraws only-alpha, shared, alpha-and-beta.
      { source: "alpha", results: [], more: false },
      {
        source: "gamma",
        results: [{ id: "shared", name: "Shared Hit" }],
        more: false,
      },
    ],
    skipped: [
      {
        source: "beta",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ],
  };

  const report = explainParallelRetryResultRetractions(previous, current, byId);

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
        id: "only-alpha",
        status: "confirmed-removal",
        previousSources: ["alpha"],
        supportingSources: [],
        withdrawnSources: ["alpha"],
        unattemptedSources: [],
        unresolvedSources: [],
      },
    ],
  );

  assert.deepEqual(
    report.unresolved.map((row) => ({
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
        id: "alpha-and-beta",
        status: "unresolved",
        previousSources: ["alpha", "beta"],
        supportingSources: [],
        withdrawnSources: ["alpha"],
        unattemptedSources: [],
        unresolvedSources: [
          {
            source: "beta",
            reason: "timeout",
            message: "Source search timed out.",
          },
        ],
      },
      {
        id: "only-beta",
        status: "unresolved",
        previousSources: ["beta"],
        supportingSources: [],
        withdrawnSources: [],
        unattemptedSources: [],
        unresolvedSources: [
          {
            source: "beta",
            reason: "timeout",
            message: "Source search timed out.",
          },
        ],
      },
    ],
  );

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
        id: "shared",
        status: "supported",
        previousSources: ["alpha", "gamma"],
        supportingSources: ["gamma"],
        withdrawnSources: ["alpha"],
        unattemptedSources: [],
        unresolvedSources: [],
      },
    ],
  );

  assert.deepEqual(report.skipped, [
    {
      source: "beta",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assert.deepEqual(report.unattemptedSources, []);
});

test("uses caller-supplied stable result identities for identical names with different IDs", () => {
  const previous = {
    found: [
      {
        source: "alpha",
        results: [
          { id: "item-1", name: "Same Name" },
          { id: "item-2", name: "Same Name" },
        ],
        more: false,
      },
      {
        source: "beta",
        results: [{ id: "item-2", name: "Same Name" }],
        more: false,
      },
    ],
    skipped: [],
  };

  const current = {
    found: [
      {
        source: "alpha",
        results: [{ id: "item-2", name: "Same Name" }],
        more: false,
      },
    ],
    skipped: [
      {
        source: "beta",
        reason: "offline",
        message: "Source is offline.",
      },
    ],
  };

  const report = explainParallelRetryResultRetractions(previous, current, byId);

  assert.deepEqual(
    report.confirmedRemovals.map((row) => row.id),
    ["item-1"],
  );
  assert.deepEqual(
    report.supported.map((row) => row.id),
    ["item-2"],
  );
  assert.deepEqual(report.unresolved, []);
});

test("keeps unattempted sources intact during partial retries followed by recovery", async () => {
  const sources = [
    {
      source: "alpha",
      search: async () => ({
        ok: true,
        results: [
          { id: "a-only", name: "Alpha Only" },
          { id: "shared", name: "Shared" },
        ],
      }),
    },
    {
      source: "beta",
      search: async () => ({
        ok: true,
        results: [{ id: "shared", name: "Shared" }],
      }),
    },
    {
      source: "gamma",
      search: async () => ({
        ok: false,
        kind: "limit-reached",
        message: "rate limited",
        retryAt: 500,
      }),
    },
  ];

  const initial = await searchAllSources(sources, "q", {
    timeLimitMs: 50,
    startTimer: manualTimer().startTimer,
  });

  // Partial retry snapshot containing only alpha (withdrawn) and omitting beta/gamma.
  const partialRetry = {
    found: [{ source: "alpha", results: [], more: false }],
    skipped: [],
  };

  const afterPartial = explainParallelRetryResultRetractions(
    initial,
    partialRetry,
    byId,
  );
  assert.deepEqual(
    afterPartial.confirmedRemovals.map((row) => row.id),
    ["a-only"],
  );
  assert.deepEqual(
    afterPartial.supported.map((row) => ({
      id: row.id,
      supportingSources: row.supportingSources,
      unattemptedSources: row.unattemptedSources,
      withdrawnSources: row.withdrawnSources,
    })),
    [
      {
        id: "shared",
        supportingSources: ["beta"],
        unattemptedSources: ["beta"],
        withdrawnSources: ["alpha"],
      },
    ],
  );
  assert.deepEqual(afterPartial.unattemptedSources, ["beta", "gamma"]);
  assert.deepEqual(afterPartial.skipped, [
    {
      source: "gamma",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 500,
    },
  ]);

  // Now gamma recovers via retrySkippedSources and returns "a-only".
  sources[2].search = async () => ({
    ok: true,
    results: [{ id: "a-only", name: "Alpha Only" }],
  });
  const recovered = await retrySkippedSources(
    sources,
    "q",
    initial,
    ["gamma"],
    {
      timeLimitMs: 50,
      startTimer: manualTimer().startTimer,
    },
  );
  const afterRecovery = explainParallelRetryResultRetractions(
    initial,
    recovered,
    byId,
  );
  assert.deepEqual(afterRecovery.confirmedRemovals, []);
  assert.deepEqual(afterRecovery.unresolved, []);
  assert.deepEqual(
    afterRecovery.supported.map((row) => row.id),
    ["a-only", "shared"],
  );
  assert.deepEqual(afterRecovery.skipped, []);
});

test("handles repeated failures with changing skip reasons and retryAt", () => {
  const initial = {
    found: [
      {
        source: "alpha",
        results: [{ id: "hit-1", name: "Hit 1" }],
        more: false,
      },
    ],
    skipped: [],
  };

  const firstFailure = {
    found: [],
    skipped: [
      {
        source: "alpha",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ],
  };

  const secondFailure = {
    found: [],
    skipped: [
      {
        source: "alpha",
        reason: "limit-reached",
        message: "Source rate limit reached.",
        retryAt: 1200,
      },
    ],
  };

  const report1 = explainParallelRetryResultRetractions(
    initial,
    firstFailure,
    byId,
  );
  assert.deepEqual(report1.unresolved[0].unresolvedSources, [
    {
      source: "alpha",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assert.deepEqual(report1.skipped, [
    {
      source: "alpha",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);

  const report2 = explainParallelRetryResultRetractions(
    initial,
    secondFailure,
    byId,
  );
  assert.deepEqual(report2.unresolved[0].unresolvedSources, [
    {
      source: "alpha",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 1200,
    },
  ]);
  assert.deepEqual(report2.skipped, [
    {
      source: "alpha",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 1200,
    },
  ]);
});

test("produces identical output regardless of reversed response order from fake sources", async () => {
  const a1 = deferred();
  const b1 = deferred();
  const c1 = deferred();

  const forwardRun = searchAllSources(
    [
      { source: "alpha", search: () => a1.promise },
      { source: "beta", search: () => b1.promise },
      { source: "gamma", search: () => c1.promise },
    ],
    "q",
    { timeLimitMs: 50, startTimer: manualTimer().startTimer },
  );
  a1.resolve({
    ok: true,
    results: [
      { id: "hit-1", name: "Hit One", from: "alpha" },
      { id: "hit-2", name: "Hit Two", from: "alpha" },
    ],
  });
  b1.resolve({
    ok: true,
    results: [{ id: "hit-2", name: "Hit Two", from: "beta" }],
  });
  c1.resolve({ ok: true, results: [{ id: "hit-3", name: "Hit Three" }] });
  const prevForward = await forwardRun;

  const prevReversed = {
    found: [...prevForward.found].reverse(),
    skipped: [...prevForward.skipped].reverse(),
  };

  const currForward = {
    found: [
      { source: "alpha", results: [], more: false },
      {
        source: "beta",
        results: [{ id: "hit-2", name: "Hit Two", from: "beta" }],
        more: false,
      },
    ],
    skipped: [
      { source: "gamma", reason: "offline", message: "Source is offline." },
    ],
  };

  const currReversed = {
    found: [...currForward.found].reverse(),
    skipped: [...currForward.skipped].reverse(),
  };

  assert.deepEqual(
    explainParallelRetryResultRetractions(prevForward, currForward, byId),
    explainParallelRetryResultRetractions(prevReversed, currReversed, byId),
  );
});

test("rejects malformed inputs and duplicate source entries without mutating callers", () => {
  const valid = { found: [], skipped: [] };

  assert.throws(
    () => explainParallelRetryResultRetractions(valid, valid, "not-a-fn"),
    TypeError,
  );
  assert.throws(
    () => explainParallelRetryResultRetractions(null, valid, byId),
    TypeError,
  );
  assert.throws(
    () => explainParallelRetryResultRetractions(valid, {}, byId),
    TypeError,
  );
  assert.throws(
    () =>
      explainParallelRetryResultRetractions(
        {
          found: [{ source: "alpha", results: [], more: false }],
          skipped: [{ source: "alpha", reason: "offline", message: "offline" }],
        },
        valid,
        byId,
      ),
    RangeError,
  );
  assert.throws(
    () =>
      explainParallelRetryResultRetractions(
        {
          found: [
            {
              source: "alpha",
              results: [{ id: "" }],
              more: false,
            },
          ],
          skipped: [],
        },
        valid,
        byId,
      ),
    RangeError,
  );
});
