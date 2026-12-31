import assert from "node:assert/strict";
import test from "node:test";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { startSearchPageLifecycle } from "../packages/core/src/search-page-lifecycle.ts";
import { buildSearchSourcePageReceipts } from "../packages/core/src/search-source-page-receipts.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(turns = 8) {
  for (let index = 0; index < turns; index += 1) {
    await Promise.resolve();
  }
}

function createTimer() {
  const timers = [];
  return {
    timers,
    startTimer(callback, ms) {
      const timer = { callback, ms, cleared: 0 };
      timers.push(timer);
      return () => {
        timer.cleared += 1;
      };
    },
    fire(index) {
      assert.ok(timers[index], `expected timer ${index}`);
      timers[index].callback();
    },
  };
}

function sourceSet(pageTwo) {
  return [
    {
      source: "empty",
      async search(input) {
        assert.equal(input.page, 1);
        return { ok: true, results: [], more: false };
      },
    },
    {
      source: "failed",
      async search(input) {
        assert.equal(input.page, 1);
        return { ok: false, kind: "offline", message: "synthetic failure" };
      },
    },
    {
      source: "alpha",
      search(input) {
        if (input.page === 1) {
          return Promise.resolve({
            ok: true,
            results: ["shared", "alpha-only"],
            more: true,
          });
        }
        assert.equal(input.page, 2);
        return pageTwo.promise;
      },
    },
    {
      source: "beta",
      async search(input) {
        if (input.page === 1) {
          return {
            ok: true,
            results: ["shared", "beta-only"],
            more: true,
          };
        }
        assert.equal(input.page, 2);
        return { ok: true, results: ["beta-page-two"], more: false };
      },
    },
  ];
}

async function runOrder(successOrder) {
  const firstReplies = new Map([
    ["empty", deferred()],
    ["failed", deferred()],
    ["alpha", deferred()],
    ["beta", deferred()],
  ]);
  const firstSources = [...firstReplies].map(([source, reply]) => ({
    source,
    search: () => reply.promise,
  }));
  const firstEvents = [];
  const firstSearch = searchAllSources(
    firstSources,
    { text: "synthetic" },
    {
      timeLimitMs: 40,
      onSource(outcome) {
        firstEvents.push(outcome.source);
      },
    },
  );

  firstReplies.get("empty").resolve({ ok: true, results: [] });
  firstReplies.get("failed").resolve({
    ok: false,
    kind: "offline",
    message: "synthetic failure",
  });
  for (const source of successOrder) {
    firstReplies.get(source).resolve({
      ok: true,
      results: [source],
      more: true,
    });
    await flushMicrotasks();
  }
  const firstResult = await firstSearch;
  assert.deepEqual(firstEvents, ["empty", "failed", ...successOrder]);
  assert.deepEqual(firstResult.found, [
    { source: "empty", results: [], more: false },
    { source: "alpha", results: ["alpha"], more: true },
    { source: "beta", results: ["beta"], more: true },
  ]);

  const pageTwo = deferred();
  const timer = createTimer();
  const lifecycle = await startSearchPageLifecycle(
    sourceSet(pageTwo),
    { text: "synthetic" },
    { timeLimitMs: 50, startTimer: timer.startTimer },
  );
  const firstSnapshot = lifecycle.snapshot();
  assert.deepEqual(firstSnapshot.skipped, [
    {
      source: "failed",
      reason: "offline",
      message: "Source is offline.",
    },
  ]);

  const nextPromise = lifecycle.next({
    timeLimitMs: 17,
    startTimer: timer.startTimer,
  });
  await flushMicrotasks();
  timer.fire(1);
  const deadlineSnapshot = await nextPromise;
  assert.deepEqual(deadlineSnapshot.found, [
    { source: "empty", results: [], more: false },
    { source: "alpha", results: ["shared", "alpha-only"], more: false },
    {
      source: "beta",
      results: ["shared", "beta-only", "beta-page-two"],
      more: false,
    },
  ]);
  assert.deepEqual(deadlineSnapshot.skipped, [
    {
      source: "failed",
      reason: "offline",
      message: "Source is offline.",
    },
    {
      source: "alpha",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);

  const receipts = buildSearchSourcePageReceipts([
    firstSnapshot,
    deadlineSnapshot,
  ]);
  assert.deepEqual(receipts.sources, [
    {
      source: "alpha",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 1,
      steps: [{ page: 1, newResultCount: 2 }],
      skipReason: "timeout",
      skipMessage: "Source search timed out.",
    },
    {
      source: "beta",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 2,
      steps: [
        { page: 1, newResultCount: 2 },
        { page: 2, newResultCount: 1 },
      ],
    },
    {
      source: "empty",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 1,
      steps: [{ page: 1, newResultCount: 0 }],
    },
    {
      source: "failed",
      firstSuccessfulPage: null,
      lastSuccessfulPage: null,
      steps: [],
      skipReason: "offline",
      skipMessage: "Source is offline.",
    },
  ]);

  pageTwo.resolve({ ok: true, results: ["late-alpha-page-two"], more: true });
  await flushMicrotasks();
  assert.deepEqual(lifecycle.snapshot(), deadlineSnapshot);
  assert.deepEqual(
    buildSearchSourcePageReceipts([firstSnapshot, deadlineSnapshot]),
    receipts,
  );
  assert.equal(timer.timers[1].cleared, 1);
}

test("keeps first hits and successful page receipts when a continuation times out", async (t) => {
  await t.test("alpha replies before beta", async () => {
    await runOrder(["alpha", "beta"]);
  });
  await t.test("beta replies before alpha", async () => {
    await runOrder(["beta", "alpha"]);
  });
});
