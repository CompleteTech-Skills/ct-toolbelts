import assert from "node:assert/strict";
import test from "node:test";
import { compareLostSourcePages } from "../packages/core/src/parallel-deadline-lost-pages.ts";
import { compareParallelRetryAt } from "../packages/core/src/parallel-backoff-coverage.ts";
import { continueSourcePages } from "../packages/core/src/source-page-continuation.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function controlledTimer() {
  let fire;
  return {
    startTimer(callback) {
      fire = callback;
      return () => {};
    },
    expire() {
      fire();
    },
  };
}

async function flushMicrotasks() {
  for (let turn = 0; turn < 6; turn += 1) await Promise.resolve();
}

test("keeps useful pages when retry deadlines move or disappear during continuation", async () => {
  const lostPage = deferred();
  const timer = controlledTimer();
  const previous = {
    progress: [
      { source: "shift", page: 2, results: ["shift-1", "shift-2"], more: true },
      { source: "lost", page: 4, results: ["lost-1"], more: true },
      { source: "peer", page: 1, results: ["peer-1"], more: true },
      { source: "done", page: 3, results: ["done-1"], more: false },
    ],
    skipped: [],
  };
  const priorCoverage = {
    found: [
      { source: "peer", results: ["peer-1"], more: true },
      { source: "done", results: ["done-1"], more: false },
    ],
    skipped: [
      {
        source: "shift",
        reason: "limit-reached",
        message: "limited",
        retryAt: 5000,
      },
      {
        source: "lost",
        reason: "limit-reached",
        message: "limited",
        retryAt: 5000,
      },
      {
        source: "omitted",
        reason: "offline",
        message: "offline",
        retryAt: 7000,
      },
    ],
  };

  const pending = continueSourcePages(
    [
      {
        source: "shift",
        async search() {
          return {
            ok: false,
            kind: "limit-reached",
            message: "new deadline",
            retryAt: 8000,
          };
        },
      },
      { source: "lost", search: () => lostPage.promise },
      {
        source: "peer",
        async search() {
          return { ok: true, results: ["peer-2"], more: true };
        },
      },
      {
        source: "done",
        search() {
          assert.fail("completed source must not be requested");
        },
      },
    ],
    { text: "query" },
    previous,
    { timeLimitMs: 25, startTimer: timer.startTimer },
  );
  await flushMicrotasks();
  timer.expire();
  const next = await pending;

  const lostPages = compareLostSourcePages(previous, next);
  assert.deepEqual(lostPages.skipped, [
    {
      source: "lost",
      reason: "timeout",
      lastSuccessfulPage: 4,
      availableRows: 1,
      moreAdvertised: true,
      answered: true,
    },
    {
      source: "shift",
      reason: "limit-reached",
      lastSuccessfulPage: 2,
      availableRows: 2,
      moreAdvertised: true,
      answered: true,
    },
  ]);
  assert.deepEqual(lostPages.successfulPeers, [
    { source: "peer", page: 2, availableRows: 2, more: true },
  ]);
  assert.deepEqual(lostPages.completedSources, [
    { source: "done", page: 3, availableRows: 1 },
  ]);

  assert.deepEqual(next.progress, [
    { source: "shift", page: 2, results: ["shift-1", "shift-2"], more: false },
    { source: "lost", page: 4, results: ["lost-1"], more: false },
    { source: "peer", page: 2, results: ["peer-1", "peer-2"], more: true },
    { source: "done", page: 3, results: ["done-1"], more: false },
  ]);

  const currentCoverage = {
    found: next.found.filter(
      ({ source }) =>
        source !== "done" &&
        !next.skipped.some((failure) => failure.source === source),
    ),
    skipped: next.skipped,
  };
  const backoff = compareParallelRetryAt(priorCoverage, currentCoverage, 4000);
  assert.deepEqual(backoff.movedLater, [
    { source: "shift", previousRetryAt: 5000, retryAt: 8000 },
  ]);
  assert.deepEqual(backoff.lostRetryTime, [
    { source: "lost", previousRetryAt: 5000, reason: "timeout" },
  ]);
  assert.deepEqual(backoff.omitted, [
    { source: "done", previousStatus: "found" },
    { source: "omitted", previousStatus: "skipped", previousRetryAt: 7000 },
  ]);
  assert.deepEqual(backoff.newlySkipped, []);
  assert.deepEqual(backoff.futureDeadlines, [
    { retryAt: 8000, sources: ["shift"], elapsedWaitCount: 1 },
  ]);

  lostPage.resolve({ ok: true, results: ["too-late"], more: false });
  await flushMicrotasks();
  assert.deepEqual(compareLostSourcePages(previous, next), lostPages);
});
