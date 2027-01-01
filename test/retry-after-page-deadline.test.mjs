import assert from "node:assert/strict";
import test from "node:test";
import { compareLostSourcePages } from "../packages/core/src/parallel-deadline-lost-pages.ts";
import { selectParallelPageRetries } from "../packages/core/src/parallel-page-retry-selection.ts";
import { retrySkippedSources } from "../packages/core/src/parallel-search-progressive-retry.ts";
import { startSearchPageLifecycle } from "../packages/core/src/search-page-lifecycle.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function fakeTimer() {
  const timers = [];
  return {
    timers,
    startTimer(callback) {
      const timer = { callback, cleared: false };
      timers.push(timer);
      return () => {
        timer.cleared = true;
      };
    },
    expire(index) {
      timers[index].callback();
    },
  };
}

async function flushMicrotasks() {
  for (let turn = 0; turn < 6; turn += 1) await Promise.resolve();
}

test("retries only the timed out page and ignores its late completion", async () => {
  const oldBetaPage = deferred();
  const timer = fakeTimer();
  const calls = [];
  let betaPageTwoCalls = 0;
  const sources = ["alpha", "beta", "gamma"].map((source) => ({
    source,
    search(input) {
      calls.push(`${source}:${input.page}`);
      if (input.page === 1) {
        return Promise.resolve({
          ok: true,
          results: [`${source}-1`],
          more: true,
        });
      }
      if (source === "alpha" && input.page === 2) {
        return Promise.resolve({
          ok: true,
          results: ["alpha-2"],
          more: true,
        });
      }
      if (source === "beta" && input.page === 2) {
        betaPageTwoCalls += 1;
        if (betaPageTwoCalls === 1) return oldBetaPage.promise;
        return Promise.resolve({
          ok: true,
          results: ["beta-retry-2"],
          more: false,
        });
      }
      if (source === "gamma" && input.page === 2) {
        return Promise.resolve({ ok: true, results: [], more: false });
      }
      assert.fail(`unexpected request ${source}:${input.page}`);
    },
  }));

  const lifecycle = await startSearchPageLifecycle(
    sources,
    { text: "query" },
    { timeLimitMs: 25, startTimer: timer.startTimer },
  );
  const before = lifecycle.snapshot();
  assert.deepEqual(
    before.progress.map(({ source, page }) => [source, page]),
    [
      ["alpha", 1],
      ["beta", 1],
      ["gamma", 1],
    ],
  );

  const pending = lifecycle.next();
  await flushMicrotasks();
  timer.expire(1);
  const after = await pending;
  const report = compareLostSourcePages(before, after);

  assert.deepEqual(report.skipped, [
    {
      source: "beta",
      reason: "timeout",
      lastSuccessfulPage: 1,
      availableRows: 1,
      moreAdvertised: true,
      answered: true,
    },
  ]);
  assert.deepEqual(report.successfulPeers, [
    { source: "alpha", page: 2, availableRows: 2, more: true },
  ]);
  assert.deepEqual(report.completedSources, [
    { source: "gamma", page: 2, availableRows: 1 },
  ]);
  assert.deepEqual(after.progress, [
    { source: "alpha", page: 2, results: ["alpha-1", "alpha-2"], more: true },
    { source: "beta", page: 1, results: ["beta-1"], more: false },
    { source: "gamma", page: 2, results: ["gamma-1"], more: false },
  ]);

  // Selection sees outcomes from this page only. The lifecycle snapshot keeps
  // the earlier rows for the timed out source, which must not mark it succeeded.
  const pageOutcome = {
    found: [
      { source: "alpha", results: ["alpha-2"], more: true },
      { source: "gamma", results: [], more: false },
    ],
    skipped: after.skipped,
  };
  const requests = [
    { source: "alpha", input: { text: "query", page: 2 } },
    { source: "beta", input: { text: "query", page: 2 } },
    { source: "gamma", input: { text: "query", page: 2 } },
  ];
  const selection = selectParallelPageRetries(
    sources,
    requests,
    pageOutcome,
    100,
  );
  assert.deepEqual(
    selection.requests.map(({ source, input }) => [source.source, input.page]),
    [["beta", 2]],
  );
  assert.deepEqual(selection.unavailable, []);

  // The old continuation and retry both target page 2; only the retry is
  // allowed to contribute after the deadline has settled.
  const retried = await retrySkippedSources(
    sources,
    { text: "query", page: 2 },
    pageOutcome,
    selection.requests.map(({ source }) => source.source),
    { timeLimitMs: 25 },
  );
  assert.deepEqual(retried, {
    found: [
      { source: "alpha", results: ["alpha-2"], more: true },
      { source: "beta", results: ["beta-retry-2"], more: false },
      { source: "gamma", results: [], more: false },
    ],
    skipped: [],
  });
  assert.deepEqual(after.progress[1].results, ["beta-1"]);

  oldBetaPage.resolve({ ok: true, results: ["late-beta-2"], more: true });
  await flushMicrotasks();
  assert.deepEqual(lifecycle.snapshot().progress, after.progress);
  assert.deepEqual(retried.found[1].results, ["beta-retry-2"]);
  assert.deepEqual(calls, [
    "alpha:1",
    "beta:1",
    "gamma:1",
    "alpha:2",
    "beta:2",
    "gamma:2",
    "beta:2",
  ]);
});
