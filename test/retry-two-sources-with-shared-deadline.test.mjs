import assert from "node:assert/strict";
import test from "node:test";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function manualTimer() {
  let callback;
  let cleared = false;
  return {
    startTimer(next, ms) {
      assert.equal(ms, 40);
      callback = next;
      return () => {
        cleared = true;
      };
    },
    fire() {
      assert.equal(cleared, false);
      callback();
    },
    get cleared() {
      return cleared;
    },
  };
}

function mergeProgress(previous, events, sourceOrder) {
  const bySource = new Map(
    [...previous.found, ...previous.skipped].map((outcome) => [
      outcome.source,
      outcome,
    ]),
  );
  for (const event of events) {
    if (event.status === "found") {
      bySource.set(event.source, {
        source: event.source,
        results: [...event.results],
        more: event.more,
      });
    } else {
      bySource.set(event.source, {
        source: event.source,
        reason: event.reason,
        message: event.message,
        ...(event.retryAt === undefined ? {} : { retryAt: event.retryAt }),
      });
    }
  }
  const found = [];
  const skipped = [];
  for (const source of sourceOrder) {
    const outcome = bySource.get(source);
    if ("results" in outcome) found.push(outcome);
    else skipped.push(outcome);
  }
  return { found, skipped };
}

function assertProgressMatchesReport(progress, report) {
  assert.deepEqual(progress, report);
}

test("shared retry deadline isolates late source and preserves progressive reports", async () => {
  const latePage = deferred();
  const calls = { alpha: 0, beta: 0, gamma: 0 };
  const sources = [
    {
      source: "alpha",
      search() {
        calls.alpha += 1;
        if (calls.alpha === 1) {
          return Promise.resolve({
            ok: false,
            kind: "offline",
            message: "first attempt unavailable",
          });
        }
        return Promise.resolve({
          ok: true,
          results: [{ id: "alpha-retry" }],
          more: true,
        });
      },
    },
    {
      source: "beta",
      search() {
        calls.beta += 1;
        if (calls.beta === 1) {
          return Promise.resolve({
            ok: false,
            kind: "sign-in-needed",
            message: "first attempt needs sign-in",
          });
        }
        if (calls.beta === 2) return latePage.promise;
        return Promise.resolve({
          ok: true,
          results: [{ id: "beta-alone" }],
          more: false,
        });
      },
    },
    {
      source: "gamma",
      search() {
        calls.gamma += 1;
        return Promise.resolve({
          ok: true,
          results: [{ id: "gamma-original" }],
          more: false,
        });
      },
    },
  ];
  const sourceOrder = sources.map(({ source }) => source);
  const initialEvents = [];
  const initial = await searchAllSources(sources, "synthetic query", {
    timeLimitMs: 40,
    onSource: (event) => initialEvents.push(event),
  });
  assertProgressMatchesReport(
    mergeProgress({ found: [], skipped: [] }, initialEvents, sourceOrder),
    initial,
  );
  assert.deepEqual(initial.skipped, [
    { source: "alpha", reason: "offline", message: "Source is offline." },
    {
      source: "beta",
      reason: "sign-in-needed",
      message: "Source requires sign-in.",
    },
  ]);

  const timer = manualTimer();
  const retryEvents = [];
  const firstRetryPending = searchAllSources(
    sources.filter(({ source }) =>
      initial.skipped.some((skip) => skip.source === source),
    ),
    "synthetic query",
    {
      timeLimitMs: 40,
      startTimer: timer.startTimer,
      onSource: (event) => retryEvents.push(event),
    },
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(retryEvents, [
    {
      status: "found",
      source: "alpha",
      results: [{ id: "alpha-retry" }],
      more: true,
    },
  ]);
  timer.fire();
  const firstRetryAttempt = await firstRetryPending;
  assert.equal(timer.cleared, true);
  const firstRetryReport = mergeProgress(initial, retryEvents, sourceOrder);
  assertProgressMatchesReport(firstRetryReport, {
    found: [
      { source: "alpha", results: [{ id: "alpha-retry" }], more: true },
      { source: "gamma", results: [{ id: "gamma-original" }], more: false },
    ],
    skipped: [
      {
        source: "beta",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ],
  });
  assert.deepEqual(firstRetryAttempt, {
    found: [{ source: "alpha", results: [{ id: "alpha-retry" }], more: true }],
    skipped: [
      {
        source: "beta",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ],
  });

  const completedSnapshot = structuredClone(firstRetryReport);
  const eventsBeforeLate = structuredClone(retryEvents);
  latePage.resolve({
    ok: true,
    results: [{ id: "beta-late" }],
    more: true,
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(firstRetryReport, completedSnapshot);
  assert.deepEqual(retryEvents, eventsBeforeLate);
  assert.equal(
    firstRetryReport.found.some((entry) =>
      entry.results.some((row) => row.id === "beta-late"),
    ),
    false,
  );

  const betaTimer = manualTimer();
  const finalEvents = [];
  const secondRetryAttempt = await searchAllSources(
    sources.filter(({ source }) => source === "beta"),
    "synthetic query",
    {
      timeLimitMs: 40,
      startTimer: betaTimer.startTimer,
      onSource: (event) => finalEvents.push(event),
    },
  );
  const finalReport = mergeProgress(firstRetryReport, finalEvents, sourceOrder);
  assertProgressMatchesReport(finalReport, {
    found: [
      { source: "alpha", results: [{ id: "alpha-retry" }], more: true },
      { source: "beta", results: [{ id: "beta-alone" }], more: false },
      { source: "gamma", results: [{ id: "gamma-original" }], more: false },
    ],
    skipped: [],
  });
  assert.deepEqual(secondRetryAttempt, {
    found: [{ source: "beta", results: [{ id: "beta-alone" }], more: false }],
    skipped: [],
  });
  assert.deepEqual(calls, { alpha: 2, beta: 3, gamma: 1 });
});
