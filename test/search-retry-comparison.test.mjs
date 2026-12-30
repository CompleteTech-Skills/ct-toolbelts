import test from "node:test";
import assert from "node:assert/strict";
import { compareSearchRetries } from "../packages/core/src/search-retry-comparison.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";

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
    timers,
    startTimer(callback, ms) {
      const timer = { callback, ms, cleared: false };
      timers.push(timer);
      return () => {
        timer.cleared = true;
      };
    },
    fire(index) {
      timers[index].callback();
    },
  };
}

test("compares retries by source name across reordered results and a removed source", async () => {
  const timer = manualTimer();
  const oldGamma = deferred();
  const previousPromise = searchAllSources(
    [
      { source: "alpha", search: async () => ({ ok: true, results: [] }) },
      {
        source: "beta",
        search: async () => ({
          ok: false,
          kind: "offline",
          message: "old offline reason",
          retryAt: 100,
        }),
      },
      { source: "gamma", search: () => oldGamma.promise },
      {
        source: "delta",
        search: async () => ({ ok: true, results: [{ id: "delta" }] }),
      },
    ],
    "same query",
    { timeLimitMs: 50, startTimer: timer.startTimer },
  );
  assert.equal(timer.timers[0].ms, 50);
  await new Promise((resolve) => setImmediate(resolve));
  timer.fire(0);
  const previous = await previousPromise;
  assert.equal(timer.timers[0].cleared, true);
  oldGamma.resolve({ ok: true, results: [{ id: "late" }] });

  const nextTimer = manualTimer();
  const alphaAnswer = deferred();
  const betaAnswer = deferred();
  const gammaAnswer = deferred();
  const currentPromise = searchAllSources(
    [
      { source: "gamma", search: () => gammaAnswer.promise },
      { source: "beta", search: () => betaAnswer.promise },
      { source: "alpha", search: () => alphaAnswer.promise },
    ],
    "same query",
    { timeLimitMs: 75, startTimer: nextTimer.startTimer },
  );
  gammaAnswer.resolve({ ok: true, results: [] });
  betaAnswer.resolve({
    ok: false,
    kind: "limit-reached",
    message: "new rate limit reason",
    retryAt: 250,
  });
  alphaAnswer.resolve({
    ok: false,
    kind: "offline",
    message: "new offline reason",
  });
  const current = await currentPromise;
  assert.equal(nextTimer.timers[0].ms, 75);
  assert.equal(nextTimer.timers[0].cleared, true);

  assert.deepEqual(compareSearchRetries(previous, current), {
    newlyResponding: ["gamma"],
    continuedFailures: [
      {
        source: "beta",
        previous: {
          source: "beta",
          reason: "offline",
          message: "Source is offline.",
          retryAt: 100,
        },
        current: {
          source: "beta",
          reason: "limit-reached",
          message: "Source rate limit reached.",
          retryAt: 250,
        },
      },
    ],
    newlySkipped: [
      {
        source: "alpha",
        reason: "offline",
        message: "Source is offline.",
      },
    ],
    absent: ["delta"],
  });
});

test("treats an available empty result as responding and never carries an old retry time", () => {
  const comparison = compareSearchRetries(
    {
      found: [],
      skipped: [
        { source: "source", reason: "offline", message: "old", retryAt: 500 },
      ],
    },
    {
      found: [{ source: "source", results: [], more: false }],
      skipped: [],
    },
  );

  assert.deepEqual(comparison, {
    newlyResponding: ["source"],
    continuedFailures: [],
    newlySkipped: [],
    absent: [],
  });
});
