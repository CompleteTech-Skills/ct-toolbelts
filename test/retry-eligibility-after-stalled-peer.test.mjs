import assert from "node:assert/strict";
import test from "node:test";
import { selectParallelPageRetries } from "../packages/core/src/parallel-page-retry-selection.ts";
import { startSearchPageLifecycle } from "../packages/core/src/search-page-lifecycle.ts";
import { continueSourcePages } from "../packages/core/src/source-page-continuation.ts";
import { compareSearchPageSnapshots } from "../packages/core/src/source-page-stall-report.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks() {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

function controlledTimer() {
  const timers = [];
  return {
    timers,
    startTimer(callback, ms) {
      const timer = { callback, ms };
      timers.push(timer);
      return () => {};
    },
  };
}

async function exerciseRecovery(callbackOrder) {
  const query = { text: "synthetic partial search", page: 1 };
  const calls = [];
  const pageTwo = {
    advancing: deferred(),
    stalled: deferred(),
    failing: deferred(),
  };
  let failingPageTwoCalls = 0;
  const sources = ["advancing", "stalled", "failing"].map((source) => ({
    source,
    search(input) {
      calls.push({ source, input: { ...input } });
      if (input.page === 1) {
        return Promise.resolve({
          ok: true,
          results: [{ id: `${source}-page-1` }],
          more: true,
        });
      }
      if (input.page === 2 && source === "failing") {
        failingPageTwoCalls += 1;
        if (failingPageTwoCalls > 1) {
          return Promise.resolve({
            ok: true,
            results: [{ id: "failing-recovered-page-2" }],
            more: true,
          });
        }
      }
      if (input.page === 2) return pageTwo[source].promise;
      throw new Error(`unexpected page ${input.page} for ${source}`);
    },
  }));
  const timer = controlledTimer();
  const lifecycle = await startSearchPageLifecycle(sources, query, {
    timeLimitMs: 50,
    startTimer: timer.startTimer,
  });
  const before = lifecycle.snapshot();
  const pending = lifecycle.next();

  pageTwo.advancing.resolve({
    ok: true,
    results: [{ id: "advancing-page-2" }],
    more: true,
  });
  await flushMicrotasks();
  for (const event of callbackOrder) {
    if (event === "failure") {
      pageTwo.failing.resolve({
        ok: false,
        kind: "offline",
        message: "synthetic failure",
      });
    } else {
      pageTwo.stalled.resolve({ ok: true, results: [], more: true });
    }
    await flushMicrotasks();
  }

  const partial = await pending;
  assert.deepEqual(partial.skipped, [
    {
      source: "failing",
      reason: "offline",
      message: "Source is offline.",
    },
  ]);
  assert.equal(timer.timers.length, 2);
  assert.ok(timer.timers.every(({ ms }) => ms === 50));
  assert.deepEqual(calls, [
    { source: "advancing", input: { ...query, page: 1 } },
    { source: "stalled", input: { ...query, page: 1 } },
    { source: "failing", input: { ...query, page: 1 } },
    { source: "advancing", input: { ...query, page: 2 } },
    { source: "stalled", input: { ...query, page: 2 } },
    { source: "failing", input: { ...query, page: 2 } },
  ]);

  const comparison = compareSearchPageSnapshots(
    before,
    partial,
    ({ id }) => id,
  );
  assert.deepEqual(
    comparison.sources.map(({ source, status, previousPage, currentPage }) => ({
      source,
      status,
      previousPage,
      currentPage,
    })),
    [
      {
        source: "advancing",
        status: "progressed",
        previousPage: 1,
        currentPage: 2,
      },
      {
        source: "failing",
        status: "first-failure",
        previousPage: 1,
        currentPage: 1,
      },
      {
        source: "stalled",
        status: "empty-page",
        previousPage: 1,
        currentPage: 2,
      },
    ],
  );

  const failedNames = new Set(partial.skipped.map(({ source }) => source));
  const latestRequests = calls
    .slice(3)
    .map(({ source, input }) => ({ source, input }));
  const selection = selectParallelPageRetries(
    sources,
    latestRequests,
    {
      found: partial.found.filter(({ source }) => !failedNames.has(source)),
      skipped: partial.skipped,
    },
    0,
  );
  assert.deepEqual(
    selection.requests.map(({ source, input }) => ({
      source: source.source,
      input,
    })),
    [{ source: "failing", input: { ...query, page: 2 } }],
  );
  assert.deepEqual(selection.unavailable, []);

  const retryInput = selection.requests[0].input;
  const retryProgress = partial.progress
    .filter(({ source }) => source === "failing")
    .map((entry) => ({ ...entry, more: true }));
  const recoveredOnly = await continueSourcePages(
    sources.filter(({ source }) => source === "failing"),
    retryInput,
    { progress: retryProgress, skipped: [] },
    { timeLimitMs: 50, startTimer: timer.startTimer },
  );
  assert.deepEqual(calls.at(-1), {
    source: "failing",
    input: { ...query, page: 2 },
  });

  const recoveredProgress = new Map(
    recoveredOnly.progress.map((entry) => [entry.source, entry]),
  );
  const finalProgress = partial.progress.map(
    (entry) => recoveredProgress.get(entry.source) ?? entry,
  );
  const final = {
    found: finalProgress.map(({ source, results, more }) => ({
      source,
      results: [...results],
      more,
    })),
    progress: finalProgress,
    skipped: partial.skipped.filter(({ source }) => source !== "failing"),
    hasMore: true,
    round: partial.round + 1,
  };
  assert.deepEqual(final.skipped, []);
  assert.deepEqual(final.found, [
    {
      source: "advancing",
      results: [{ id: "advancing-page-1" }, { id: "advancing-page-2" }],
      more: true,
    },
    {
      source: "stalled",
      results: [{ id: "stalled-page-1" }],
      more: true,
    },
    {
      source: "failing",
      results: [{ id: "failing-page-1" }, { id: "failing-recovered-page-2" }],
      more: true,
    },
  ]);
  const recoveredComparison = compareSearchPageSnapshots(
    partial,
    final,
    ({ id }) => id,
  );
  assert.equal(recoveredComparison.skippedCount, 0);
  assert.equal(
    recoveredComparison.sources.find(({ source }) => source === "failing")
      .status,
    "progressed",
  );
  assert.deepEqual(calls.slice(-1), [
    { source: "failing", input: { ...query, page: 2 } },
  ]);
}

test("stalled success does not hide a failed page retry, failure callback first", async () => {
  await exerciseRecovery(["failure", "success"]);
});

test("stalled success does not hide a failed page retry, success callback first", async () => {
  await exerciseRecovery(["success", "failure"]);
});
