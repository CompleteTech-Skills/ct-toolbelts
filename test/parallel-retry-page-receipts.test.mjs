import assert from "node:assert/strict";
import test from "node:test";
import { reconcileParallelRetryPageReceipts } from "../packages/core/src/parallel-retry-page-receipts.ts";
import { retrySkippedSources } from "../packages/core/src/parallel-search-progressive-retry.ts";
import { startSearchPageLifecycle } from "../packages/core/src/search-page-lifecycle.ts";

function manualClock() {
  const timers = [];
  return {
    startTimer(callback, ms) {
      const timer = { callback, ms, cleared: false };
      timers.push(timer);
      return () => {
        timer.cleared = true;
      };
    },
    fire() {
      const timer = timers.find(({ cleared }) => !cleared);
      assert.ok(timer, "an active timer exists");
      timer.cleared = true;
      timer.callback();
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

test("reconciles page receipts across partial retries without replaying retained sources", async () => {
  const late = deferred();
  const calls = [];
  let betaPageTwoCalls = 0;
  let emptyPageTwoCalls = 0;
  let alphaPageThreeCalls = 0;
  const sources = [
    {
      source: "alpha",
      search({ page }) {
        calls.push(["alpha", page]);
        if (page === 1)
          return Promise.resolve({
            ok: true,
            results: [{ id: "a1" }],
            more: true,
          });
        if (page === 2)
          return Promise.resolve({
            ok: true,
            results: [{ id: "a2" }],
            more: true,
          });
        if (page === 3) {
          alphaPageThreeCalls += 1;
          return Promise.resolve(
            alphaPageThreeCalls === 1
              ? { ok: false, kind: "offline", message: "hidden" }
              : { ok: true, results: [{ id: "a3" }], more: false },
          );
        }
        return Promise.resolve({
          ok: true,
          results: [{ id: "a3" }],
          more: false,
        });
      },
    },
    {
      source: "beta",
      search({ page }) {
        calls.push(["beta", page]);
        if (page === 1)
          return Promise.resolve({
            ok: true,
            results: [{ id: "b1" }],
            more: true,
          });
        if (page === 2) {
          betaPageTwoCalls += 1;
          return Promise.resolve(
            betaPageTwoCalls === 1
              ? {
                  ok: false,
                  kind: "limit-reached",
                  message: "hidden",
                  retryAt: 90,
                }
              : { ok: false, kind: "offline", message: "hidden" },
          );
        }
        return Promise.resolve({
          ok: true,
          results: [{ id: "b2" }],
          more: false,
        });
      },
    },
    {
      source: "empty",
      search({ page }) {
        calls.push(["empty", page]);
        if (page === 1)
          return Promise.resolve({ ok: true, results: [], more: true });
        emptyPageTwoCalls += 1;
        return Promise.resolve(
          emptyPageTwoCalls === 1
            ? { ok: false, kind: "offline", message: "hidden" }
            : { ok: true, results: [], more: false },
        );
      },
    },
    {
      source: "late",
      search({ page }) {
        calls.push(["late", page]);
        return page === 1
          ? Promise.resolve({ ok: true, results: [{ id: "l1" }], more: true })
          : late.promise;
      },
    },
    {
      source: "kept",
      search({ page }) {
        calls.push(["kept", page]);
        return Promise.resolve({
          ok: true,
          results: [{ id: "k1" }],
          more: false,
        });
      },
    },
  ];
  const clock = manualClock();
  const lifecycle = await startSearchPageLifecycle(
    sources,
    { text: "fixture" },
    {
      timeLimitMs: 25,
      startTimer: clock.startTimer,
    },
  );
  const snapshots = [lifecycle.snapshot()];
  const secondPending = lifecycle.next();
  await Promise.resolve();
  clock.fire();
  const second = await secondPending;
  snapshots.push(second);
  const pending = lifecycle.next();
  await Promise.resolve();
  snapshots.push(await pending);

  assert.deepEqual(
    snapshots.at(-1).skipped.map(({ source, reason }) => [source, reason]),
    [
      ["beta", "limit-reached"],
      ["empty", "offline"],
      ["late", "timeout"],
      ["alpha", "offline"],
    ],
  );
  const retryAttempts = [];
  const latest = snapshots.at(-1);
  const failed = new Set(latest.skipped.map(({ source }) => source));
  let current = {
    found: latest.found.filter(({ source }) => !failed.has(source)),
    skipped: latest.skipped,
  };
  for (const [source, page] of [
    ["alpha", 3],
    ["beta", 2],
    ["empty", 2],
  ]) {
    current = await retrySkippedSources(
      sources,
      { text: "fixture", page },
      current,
      [source],
      {
        timeLimitMs: 25,
        startTimer: clock.startTimer,
      },
    );
    retryAttempts.push({ selectedSources: [source], result: current });
  }
  const lateRetry = retrySkippedSources(
    sources,
    { text: "fixture", page: 2 },
    current,
    ["late"],
    {
      timeLimitMs: 25,
      startTimer: clock.startTimer,
    },
  );
  await Promise.resolve();
  clock.fire();
  current = await lateRetry;
  retryAttempts.push({ selectedSources: ["late"], result: current });
  assert.deepEqual(
    current.skipped.map(({ source, reason }) => [source, reason]),
    [
      ["beta", "offline"],
      ["late", "timeout"],
    ],
  );
  const reconciled = reconcileParallelRetryPageReceipts(snapshots, [
    ...retryAttempts,
  ]);

  assert.deepEqual(
    reconciled.sources.map(({ source }) => source),
    ["alpha", "beta", "empty", "kept", "late"],
  );
  assert.deepEqual(
    reconciled.sources.find(({ source }) => source === "alpha"),
    {
      source: "alpha",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 3,
      steps: [
        { page: 1, newResultCount: 1 },
        { page: 2, newResultCount: 1 },
        { page: 3, newResultCount: 1 },
      ],
      failureHistory: [
        { attempt: 3, reason: "offline", message: "Source is offline." },
      ],
    },
  );
  assert.deepEqual(
    reconciled.sources.find(({ source }) => source === "beta"),
    {
      source: "beta",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 1,
      steps: [{ page: 1, newResultCount: 1 }],
      failureHistory: [
        {
          attempt: 2,
          reason: "limit-reached",
          message: "Source rate limit reached.",
          retryAt: 90,
        },
        { attempt: 5, reason: "offline", message: "Source is offline." },
      ],
      skipReason: "offline",
      skipMessage: "Source is offline.",
    },
  );
  assert.deepEqual(
    reconciled.sources.find(({ source }) => source === "empty"),
    {
      source: "empty",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 2,
      steps: [
        { page: 1, newResultCount: 0 },
        { page: 2, newResultCount: 0 },
      ],
      failureHistory: [
        { attempt: 2, reason: "offline", message: "Source is offline." },
      ],
    },
  );
  assert.deepEqual(
    reconciled.sources.find(({ source }) => source === "late"),
    {
      source: "late",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 1,
      steps: [{ page: 1, newResultCount: 1 }],
      failureHistory: [
        { attempt: 2, reason: "timeout", message: "Source search timed out." },
        { attempt: 7, reason: "timeout", message: "Source search timed out." },
      ],
      skipReason: "timeout",
      skipMessage: "Source search timed out.",
    },
  );
  assert.equal(reconciled.summary.totalResults, 6);
  assert.equal(reconciled.summary.partialFailureCount, 2);
  assert.deepEqual(
    reconciled.summary.skipped.map(({ source, reason }) => [source, reason]),
    [
      ["beta", "offline"],
      ["late", "timeout"],
    ],
  );
  assert.deepEqual(
    calls.filter(([source]) => source === "kept"),
    [["kept", 1]],
  );
  assert.equal(
    current.found
      .flatMap(({ results }) => results)
      .filter(({ id }) => id === "k1").length,
    1,
  );
  late.resolve({ ok: true, results: [{ id: "too-late" }], more: false });
  await late.promise;
  assert.equal(
    current.found
      .flatMap(({ results }) => results)
      .some(({ id }) => id === "too-late"),
    false,
  );
});
