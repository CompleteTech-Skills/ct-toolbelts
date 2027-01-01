import assert from "node:assert/strict";
import test from "node:test";
import { buildSearchSourcePageReceipts } from "../packages/core/src/search-source-page-receipts.ts";
import { summarizeParallelFirstResultDelay } from "../packages/core/src/parallel-first-result-delay.ts";
import { startSearchPageLifecycle } from "../packages/core/src/search-page-lifecycle.ts";
import { compareSearchPageSnapshots } from "../packages/core/src/source-page-stall-report.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function item(id) {
  return { id };
}

function byId(result) {
  return result.id;
}

function controlledTimer() {
  let callback;
  return {
    startTimer(run, ms) {
      assert.equal(ms, 40);
      callback = run;
      return () => {};
    },
    fire() {
      assert.equal(typeof callback, "function");
      callback();
    },
  };
}

test("first useful page timing reconciles repeated listings, independent progress, exhaustion, and timeout", async () => {
  const arrivals = [];
  const page2 = {
    alpha: deferred(),
    beta: deferred(),
    gamma: deferred(),
    delta: deferred(),
  };
  const page3 = { alpha: deferred(), beta: deferred() };
  const sources = ["alpha", "beta", "gamma", "delta"].map((source) => ({
    source,
    search({ page }) {
      if (page === 1) {
        arrivals.push({ source, page, at: 1 });
        return Promise.resolve({ ok: true, results: [], more: true });
      }
      if (page === 2) return page2[source].promise;
      return page3[source].promise;
    },
  }));
  const timer = controlledTimer();
  const lifecycle = await startSearchPageLifecycle(
    sources,
    { text: "fixture" },
    { timeLimitMs: 40, startTimer: timer.startTimer },
  );
  const first = lifecycle.snapshot();

  const nextPromise = lifecycle.next();
  page2.alpha.resolve({
    ok: true,
    results: [item("alpha-one"), item("alpha-one"), item("alpha-one")],
    more: true,
  });
  arrivals.push({ source: "alpha", page: 2, at: 12 });
  page2.beta.resolve({ ok: true, results: [item("beta-one")], more: true });
  arrivals.push({ source: "beta", page: 2, at: 10 });
  page2.gamma.resolve({ ok: true, results: [], more: false });
  arrivals.push({ source: "gamma", page: 2, at: 20 });
  await Promise.resolve();
  await Promise.resolve();
  timer.fire();
  const second = await nextPromise;
  arrivals.push({
    source: "delta",
    terminalAt: 40,
    terminalStatus: "timed-out",
  });

  const nextAgain = lifecycle.next();
  page3.alpha.resolve({ ok: true, results: [item("alpha-two")], more: false });
  arrivals.push({ source: "alpha", page: 3, at: 26 });
  page3.beta.resolve({ ok: true, results: [item("beta-two")], more: false });
  arrivals.push({ source: "beta", page: 3, at: 24 });
  const third = await nextAgain;

  const stalls = [
    compareSearchPageSnapshots(first, second, byId),
    compareSearchPageSnapshots(second, third, byId),
  ];
  const alphaFirstRound = stalls[0].sources.find(
    ({ source }) => source === "alpha",
  );
  assert.equal(alphaFirstRound.status, "progressed");
  assert.equal(alphaFirstRound.pageResultCount, 3);
  assert.deepEqual(alphaFirstRound.newIdentities, ["alpha-one"]);
  assert.deepEqual(alphaFirstRound.repeatedWithinPageIdentities, ["alpha-one"]);
  assert.equal(alphaFirstRound.repeatedPage, false);
  assert.deepEqual(
    stalls[0].sources.find(({ source }) => source === "beta").newIdentities,
    ["beta-one"],
  );
  assert.equal(
    stalls[0].sources.find(({ source }) => source === "gamma").exhausted,
    true,
  );
  assert.equal(
    stalls[0].sources.find(({ source }) => source === "delta").skipReason,
    "timeout",
  );
  assert.equal(
    stalls[0].sources.find(({ source }) => source === "delta").skipMessage,
    "Source search timed out.",
  );
  assert.deepEqual(
    stalls[1].sources
      .filter(({ source }) => source === "alpha" || source === "beta")
      .map(({ source, newIdentities }) => [source, newIdentities]),
    [
      ["alpha", ["alpha-two"]],
      ["beta", ["beta-two"]],
    ],
  );

  const receipts = buildSearchSourcePageReceipts([first, second, third]);
  const timings = [
    {
      source: "alpha",
      arrivals: [
        { page: 1, at: 1 },
        { page: 2, at: 12 },
        { page: 3, at: 26 },
      ],
      terminalAt: 28,
      terminalStatus: "completed",
    },
    {
      source: "beta",
      arrivals: [
        { page: 1, at: 1 },
        { page: 2, at: 10 },
        { page: 3, at: 24 },
      ],
      terminalAt: 30,
      terminalStatus: "completed",
    },
    {
      source: "gamma",
      arrivals: [
        { page: 1, at: 1 },
        { page: 2, at: 20 },
      ],
      terminalAt: 20,
      terminalStatus: "completed",
    },
    {
      source: "delta",
      arrivals: [{ page: 1, at: 1 }],
      terminalAt: 40,
      terminalStatus: "timed-out",
    },
  ];
  assert.equal(arrivals.length, 10);
  const delay = summarizeParallelFirstResultDelay(receipts, timings);
  assert.deepEqual(delay.firstNonemptySuccess, {
    source: "beta",
    page: 2,
    at: 10,
  });
  assert.deepEqual(delay.sourcesOutstandingAtFirstSuccess, [
    "alpha",
    "beta",
    "delta",
    "gamma",
  ]);
  assert.equal(delay.interveningUsablePageCount, 3);
  assert.equal(delay.finalCompletionAt, 40);
  assert.equal(delay.waitingAfterFirstResultMs, 30);
  assert.deepEqual(
    delay.sourceTerminals.find(({ source }) => source === "delta"),
    {
      source: "delta",
      status: "timed-out",
      at: 40,
    },
  );
  assert.deepEqual(
    receipts.sources.find(({ source }) => source === "alpha").steps,
    [
      { page: 1, newResultCount: 0 },
      { page: 2, newResultCount: 3 },
      { page: 3, newResultCount: 1 },
    ],
  );

  const missingTiming = summarizeParallelFirstResultDelay(receipts, [
    ...timings.filter(({ source }) => source !== "alpha"),
  ]);
  assert.equal(missingTiming.firstNonemptySuccess, null);
  assert.equal(missingTiming.waitingAfterFirstResultMs, null);
  assert.equal(missingTiming.noHits, false);
  assert.deepEqual(missingTiming.missingTimingSources, ["alpha"]);

  const noHitReceipts = buildSearchSourcePageReceipts([first]);
  const noHits = summarizeParallelFirstResultDelay(noHitReceipts, [
    {
      source: "alpha",
      arrivals: [{ page: 1, at: 1 }],
      terminalAt: 2,
      terminalStatus: "completed",
    },
    {
      source: "beta",
      arrivals: [{ page: 1, at: 1 }],
      terminalAt: 2,
      terminalStatus: "completed",
    },
    {
      source: "gamma",
      arrivals: [{ page: 1, at: 1 }],
      terminalAt: 2,
      terminalStatus: "completed",
    },
    {
      source: "delta",
      arrivals: [{ page: 1, at: 1 }],
      terminalAt: 2,
      terminalStatus: "completed",
    },
  ]);
  assert.equal(noHits.noHits, true);
  assert.equal(noHits.firstNonemptySuccess, null);
  assert.equal(noHits.waitingAfterFirstResultMs, null);
});
