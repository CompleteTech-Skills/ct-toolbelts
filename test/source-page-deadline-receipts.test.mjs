import assert from "node:assert/strict";
import test from "node:test";
import { buildSearchSourcePageReceipts } from "../packages/core/src/search-source-page-receipts.ts";
import { startSearchPageLifecycle } from "../packages/core/src/search-page-lifecycle.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function createFakeClock() {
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
    fireActive() {
      const active = timers.find((timer) => !timer.cleared);
      assert.ok(active, "expected an active timer");
      active.cleared = true;
      active.callback();
    },
    activeCount() {
      return timers.filter((timer) => !timer.cleared).length;
    },
  };
}

function flushMicrotasks() {
  return Promise.resolve().then(() => Promise.resolve());
}

function collectIds(snapshot) {
  return snapshot.found.flatMap((entry) =>
    entry.results.map((item) => item.id),
  );
}

test("explains a page-2 deadline while keeping earlier results exactly once", async () => {
  const clock = createFakeClock();
  const page1 = {
    stalled: deferred(),
    exhausted: deferred(),
    continuing: deferred(),
  };
  const page2 = {
    stalled: deferred(),
    exhausted: deferred(),
    continuing: deferred(),
  };
  const page3 = deferred();
  const calls = [];
  let stalledPage2Aborted = false;

  const sources = [
    {
      source: "stalled",
      search(input, signal) {
        calls.push({ source: "stalled", page: input.page });
        if (input.page === 1) return page1.stalled.promise;
        if (input.page === 2) {
          signal?.addEventListener("abort", () => {
            stalledPage2Aborted = true;
          });
          return page2.stalled.promise;
        }
        assert.fail("timed-out source must not be called for page 3");
      },
    },
    {
      source: "exhausted",
      search(input) {
        calls.push({ source: "exhausted", page: input.page });
        if (input.page === 1) return page1.exhausted.promise;
        if (input.page === 2) return page2.exhausted.promise;
        assert.fail("exhausted source must not be called for page 3");
      },
    },
    {
      source: "continuing",
      search(input) {
        calls.push({ source: "continuing", page: input.page });
        if (input.page === 1) return page1.continuing.promise;
        if (input.page === 2) return page2.continuing.promise;
        if (input.page === 3) return page3.promise;
        assert.fail(`unexpected page ${input.page} for continuing`);
      },
    },
  ];

  const lifecyclePromise = startSearchPageLifecycle(
    sources,
    { text: "offline deadline fixture" },
    { timeLimitMs: 50, startTimer: clock.startTimer },
  );

  page1.stalled.resolve({
    ok: true,
    results: [{ id: "stalled-1a" }, { id: "stalled-1b" }],
    more: true,
  });
  page1.exhausted.resolve({
    ok: true,
    results: [{ id: "exhausted-1" }],
    more: true,
  });
  page1.continuing.resolve({
    ok: true,
    results: [{ id: "continuing-1" }],
    more: true,
  });

  const lifecycle = await lifecyclePromise;
  const round1 = lifecycle.snapshot();
  assert.equal(round1.round, 1);
  assert.equal(round1.hasMore, true);
  assert.equal(clock.activeCount(), 0);

  const round2Promise = lifecycle.next();
  page2.exhausted.resolve({
    ok: true,
    results: [{ id: "exhausted-2" }],
    more: false,
  });
  page2.continuing.resolve({
    ok: true,
    results: [{ id: "continuing-2" }],
    more: true,
  });
  await flushMicrotasks();
  assert.equal(clock.activeCount(), 1);
  clock.fireActive();

  const round2 = await round2Promise;
  assert.equal(round2.round, 2);
  assert.equal(round2.hasMore, true);
  assert.equal(stalledPage2Aborted, true);
  assert.equal(clock.activeCount(), 0);

  const round3Promise = lifecycle.next();
  page3.resolve({
    ok: true,
    results: [{ id: "continuing-3" }],
    more: false,
  });
  const round3 = await round3Promise;
  assert.equal(round3.round, 3);
  assert.equal(round3.hasMore, false);
  assert.equal(clock.activeCount(), 0);

  assert.deepEqual(calls, [
    { source: "stalled", page: 1 },
    { source: "exhausted", page: 1 },
    { source: "continuing", page: 1 },
    { source: "stalled", page: 2 },
    { source: "exhausted", page: 2 },
    { source: "continuing", page: 2 },
    { source: "continuing", page: 3 },
  ]);

  const receipts = buildSearchSourcePageReceipts([round1, round2, round3]);
  const receiptsBeforeLateResolve = structuredClone(receipts);

  // Late resolution after building receipts must not mutate receipts or state.
  page2.stalled.resolve({
    ok: true,
    results: [{ id: "late-stalled-2" }],
    more: true,
  });
  await flushMicrotasks();

  const afterLate = lifecycle.snapshot();
  assert.deepEqual(afterLate, round3);
  assert.deepEqual(receipts, receiptsBeforeLateResolve);
  assert.equal(Object.isFrozen(receipts), true);
  assert.equal(Object.isFrozen(receipts.sources), true);

  assert.deepEqual(receipts.sources, [
    {
      source: "continuing",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 3,
      steps: [
        { page: 1, newResultCount: 1 },
        { page: 2, newResultCount: 1 },
        { page: 3, newResultCount: 1 },
      ],
    },
    {
      source: "exhausted",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 2,
      steps: [
        { page: 1, newResultCount: 1 },
        { page: 2, newResultCount: 1 },
      ],
    },
    {
      source: "stalled",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 1,
      steps: [{ page: 1, newResultCount: 2 }],
      skipReason: "timeout",
      skipMessage: "Source search timed out.",
    },
  ]);
  assert.equal(receipts.summary.totalResults, 7);
  assert.equal(receipts.summary.partialFailureCount, 1);

  assert.deepEqual(collectIds(round3), [
    "stalled-1a",
    "stalled-1b",
    "exhausted-1",
    "exhausted-2",
    "continuing-1",
    "continuing-2",
    "continuing-3",
  ]);
  assert.equal(collectIds(afterLate).includes("late-stalled-2"), false);

  const rebuiltWithLate = buildSearchSourcePageReceipts([
    round1,
    round2,
    round3,
    afterLate,
    round2,
  ]);
  assert.deepEqual(rebuiltWithLate, receiptsBeforeLateResolve);
});

test("swapped completion order with a successful empty page keeps receipts unchanged", async () => {
  const clock = createFakeClock();
  const page1 = {
    stalled: deferred(),
    exhausted: deferred(),
    continuing: deferred(),
  };
  const page2 = {
    stalled: deferred(),
    exhausted: deferred(),
    continuing: deferred(),
  };
  const page3 = deferred();
  const calls = [];
  let stalledPage2Aborted = false;

  const sources = [
    {
      source: "stalled",
      search(input, signal) {
        calls.push({ source: "stalled", page: input.page });
        if (input.page === 1) return page1.stalled.promise;
        if (input.page === 2) {
          signal?.addEventListener("abort", () => {
            stalledPage2Aborted = true;
          });
          return page2.stalled.promise;
        }
        assert.fail("timed-out source must not be called for page 3");
      },
    },
    {
      source: "exhausted",
      search(input) {
        calls.push({ source: "exhausted", page: input.page });
        if (input.page === 1) return page1.exhausted.promise;
        if (input.page === 2) return page2.exhausted.promise;
        assert.fail("exhausted source must not be called for page 3");
      },
    },
    {
      source: "continuing",
      search(input) {
        calls.push({ source: "continuing", page: input.page });
        if (input.page === 1) return page1.continuing.promise;
        if (input.page === 2) return page2.continuing.promise;
        if (input.page === 3) return page3.promise;
        assert.fail(`unexpected page ${input.page} for continuing`);
      },
    },
  ];

  const lifecyclePromise = startSearchPageLifecycle(
    sources,
    { text: "offline swapped fixture" },
    { timeLimitMs: 50, startTimer: clock.startTimer },
  );

  // Swapped page-1 completion order compared to the first test.
  page1.continuing.resolve({
    ok: true,
    results: [{ id: "continuing-1" }],
    more: true,
  });
  page1.exhausted.resolve({
    ok: true,
    results: [{ id: "exhausted-1" }],
    more: true,
  });
  page1.stalled.resolve({
    ok: true,
    results: [{ id: "stalled-1" }],
    more: true,
  });

  const lifecycle = await lifecyclePromise;
  const round1 = lifecycle.snapshot();

  const round2Promise = lifecycle.next();
  // Swapped page-2 completion order, with a successful empty page.
  page2.continuing.resolve({
    ok: true,
    results: [],
    more: true,
  });
  page2.exhausted.resolve({
    ok: true,
    results: [],
    more: false,
  });
  await flushMicrotasks();
  assert.equal(clock.activeCount(), 1);
  clock.fireActive();

  const round2 = await round2Promise;
  assert.equal(stalledPage2Aborted, true);
  assert.equal(round2.hasMore, true);

  const round3Promise = lifecycle.next();
  page3.resolve({
    ok: true,
    results: [{ id: "continuing-3" }],
    more: false,
  });
  const round3 = await round3Promise;
  assert.equal(round3.hasMore, false);
  assert.equal(clock.activeCount(), 0);

  assert.deepEqual(calls, [
    { source: "stalled", page: 1 },
    { source: "exhausted", page: 1 },
    { source: "continuing", page: 1 },
    { source: "stalled", page: 2 },
    { source: "exhausted", page: 2 },
    { source: "continuing", page: 2 },
    { source: "continuing", page: 3 },
  ]);

  const receipts = buildSearchSourcePageReceipts([round1, round2, round3]);
  const receiptsBeforeLateResolve = structuredClone(receipts);

  page2.stalled.resolve({
    ok: true,
    results: [{ id: "late-stalled-2" }],
    more: false,
  });
  await flushMicrotasks();

  const afterLate = lifecycle.snapshot();
  assert.deepEqual(afterLate, round3);
  assert.deepEqual(receipts, receiptsBeforeLateResolve);

  assert.deepEqual(receipts.sources, [
    {
      source: "continuing",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 3,
      steps: [
        { page: 1, newResultCount: 1 },
        { page: 2, newResultCount: 0 },
        { page: 3, newResultCount: 1 },
      ],
    },
    {
      source: "exhausted",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 2,
      steps: [
        { page: 1, newResultCount: 1 },
        { page: 2, newResultCount: 0 },
      ],
    },
    {
      source: "stalled",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 1,
      steps: [{ page: 1, newResultCount: 1 }],
      skipReason: "timeout",
      skipMessage: "Source search timed out.",
    },
  ]);
  assert.equal(receipts.summary.totalResults, 4);
  assert.equal(receipts.summary.partialFailureCount, 1);
  assert.equal(
    receipts.summary.sources.find((entry) => entry.source === "exhausted")
      .empty,
    false,
  );
  assert.equal(
    receipts.summary.sources.find((entry) => entry.source === "continuing")
      .empty,
    false,
  );

  assert.deepEqual(collectIds(round3), [
    "stalled-1",
    "exhausted-1",
    "continuing-1",
    "continuing-3",
  ]);
  assert.equal(collectIds(afterLate).includes("late-stalled-2"), false);

  const rebuiltWithLate = buildSearchSourcePageReceipts([
    round1,
    round2,
    round3,
    afterLate,
    round1,
  ]);
  assert.deepEqual(rebuiltWithLate, receiptsBeforeLateResolve);
});
