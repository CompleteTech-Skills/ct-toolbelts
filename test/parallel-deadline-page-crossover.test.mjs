import assert from "node:assert/strict";
import test from "node:test";
import { startSearchPageLifecycle } from "../packages/core/src/search-page-lifecycle.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(turns = 5) {
  for (let index = 0; index < turns; index += 1) {
    await Promise.resolve();
  }
}

function createTimer() {
  const timers = [];
  return {
    timers,
    startTimer(callback, ms) {
      const timer = { callback, ms, cleared: 0, fired: 0 };
      timers.push(timer);
      return () => {
        timer.cleared += 1;
      };
    },
    fire(index) {
      const timer = timers[index];
      assert.ok(timer, `expected timer ${index}`);
      timer.fired += 1;
      timer.callback();
    },
  };
}

function createSearches() {
  const calls = [];
  const handlers = new Map();
  const sources = ["shared", "backup"].map((source) => ({
    source,
    search(input, signal) {
      const key = `${input.text}:${source}:${input.page}`;
      const call = { key, input, signal, abortEvents: 0 };
      calls.push(call);
      call.signal.addEventListener("abort", () => {
        call.abortEvents += 1;
      });
      const handler = handlers.get(key);
      assert.ok(handler, `unexpected search ${key}`);
      return handler();
    },
  }));
  return {
    sources,
    calls,
    set(query, source, page, handler) {
      handlers.set(`${query}:${source}:${page}`, handler);
    },
    call(query, source, page) {
      return calls.find((entry) => entry.key === `${query}:${source}:${page}`);
    },
  };
}

function page(results, more = false) {
  return Promise.resolve({ ok: true, results, more });
}

test("parallel continuations isolate an older query that times out before a newer query advances", async () => {
  const pool = createSearches();
  const oldPending = deferred();
  const newPage2 = deferred();
  const newPage3 = deferred();
  for (const query of ["older", "newer"]) {
    pool.set(query, "shared", 1, () => page([`${query}-shared-1`], true));
    pool.set(query, "backup", 1, () => page([`${query}-backup-1`], true));
  }
  pool.set("older", "shared", 2, () => oldPending.promise);
  pool.set("older", "backup", 2, () => page(["older-backup-2"], false));
  pool.set("newer", "shared", 2, () => newPage2.promise);
  pool.set("newer", "backup", 2, () => page(["newer-backup-2"], true));
  pool.set("newer", "shared", 3, () => newPage3.promise);
  pool.set("newer", "backup", 3, () => page(["newer-backup-3"], false));

  const timer = createTimer();
  const older = await startSearchPageLifecycle(
    pool.sources,
    { text: "older" },
    { timeLimitMs: 70, startTimer: timer.startTimer },
  );
  const newer = await startSearchPageLifecycle(
    pool.sources,
    { text: "newer" },
    { timeLimitMs: 80, startTimer: timer.startTimer },
  );
  const olderNext = older.next({
    timeLimitMs: 31,
    startTimer: timer.startTimer,
  });
  const newerNext = newer.next({
    timeLimitMs: 47,
    startTimer: timer.startTimer,
  });

  newPage2.resolve({ ok: true, results: ["newer-shared-2"], more: true });
  await flushMicrotasks();
  timer.fire(2);
  const olderResult = await olderNext;
  const newerPage2Result = await newerNext;

  assert.deepEqual(olderResult.found, [
    { source: "shared", results: ["older-shared-1"], more: false },
    {
      source: "backup",
      results: ["older-backup-1", "older-backup-2"],
      more: false,
    },
  ]);
  assert.deepEqual(olderResult.skipped, [
    {
      source: "shared",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assert.deepEqual(olderResult.progress, [
    { source: "shared", page: 1, results: ["older-shared-1"], more: false },
    {
      source: "backup",
      page: 2,
      results: ["older-backup-1", "older-backup-2"],
      more: false,
    },
  ]);
  assert.equal(olderResult.round, 2);
  assert.equal(olderResult.hasMore, false);

  assert.deepEqual(newerPage2Result.found, [
    {
      source: "shared",
      results: ["newer-shared-1", "newer-shared-2"],
      more: true,
    },
    {
      source: "backup",
      results: ["newer-backup-1", "newer-backup-2"],
      more: true,
    },
  ]);
  assert.deepEqual(newerPage2Result.skipped, []);
  assert.deepEqual(newerPage2Result.progress, [
    {
      source: "shared",
      page: 2,
      results: ["newer-shared-1", "newer-shared-2"],
      more: true,
    },
    {
      source: "backup",
      page: 2,
      results: ["newer-backup-1", "newer-backup-2"],
      more: true,
    },
  ]);

  const newerPage3Promise = newer.next({
    timeLimitMs: 53,
    startTimer: timer.startTimer,
  });
  newPage3.resolve({ ok: true, results: ["newer-shared-3"], more: false });
  const newerPage3Result = await newerPage3Promise;
  assert.deepEqual(newerPage3Result.found, [
    {
      source: "shared",
      results: ["newer-shared-1", "newer-shared-2", "newer-shared-3"],
      more: false,
    },
    {
      source: "backup",
      results: ["newer-backup-1", "newer-backup-2", "newer-backup-3"],
      more: false,
    },
  ]);
  assert.deepEqual(newerPage3Result.skipped, []);
  assert.deepEqual(
    newerPage3Result.progress.map(({ page: number }) => number),
    [3, 3],
  );

  oldPending.resolve({
    ok: true,
    results: ["late-older-shared-2"],
    more: true,
  });
  await flushMicrotasks();
  assert.deepEqual(older.snapshot(), olderResult);
  assert.deepEqual(newer.snapshot(), newerPage3Result);

  assert.equal(pool.call("older", "shared", 2).signal.aborted, true);
  assert.equal(pool.call("older", "shared", 2).abortEvents, 1);
  assert.equal(pool.call("older", "backup", 2).signal.aborted, false);
  assert.equal(pool.call("newer", "shared", 2).signal.aborted, false);
  assert.equal(pool.call("newer", "shared", 3).signal.aborted, false);
  assert.deepEqual(
    timer.timers.map(({ ms, cleared }) => ({ ms, cleared })),
    [
      { ms: 70, cleared: 1 },
      { ms: 80, cleared: 1 },
      { ms: 31, cleared: 1 },
      { ms: 47, cleared: 1 },
      { ms: 53, cleared: 1 },
    ],
  );
  assert.equal(timer.timers[2].fired, 1);
  assert.equal(timer.timers[3].fired, 0);
});

test("parallel continuations isolate a newer query timeout and keep empty continuing pages", async () => {
  const pool = createSearches();
  const newPending = deferred();
  const oldPage3 = deferred();
  for (const query of ["older", "newer"]) {
    pool.set(query, "shared", 1, () => page([`${query}-shared-1`], true));
    pool.set(query, "backup", 1, () => page([`${query}-backup-1`], true));
  }
  pool.set("older", "shared", 2, () => page([], true));
  pool.set("older", "backup", 2, () => page(["older-backup-2"], true));
  pool.set("newer", "shared", 2, () => newPending.promise);
  pool.set("newer", "backup", 2, () => page(["newer-backup-2"], false));
  pool.set("older", "shared", 3, () => oldPage3.promise);
  pool.set("older", "backup", 3, () => page(["older-backup-3"], false));

  const timer = createTimer();
  const older = await startSearchPageLifecycle(
    pool.sources,
    { text: "older" },
    { timeLimitMs: 70, startTimer: timer.startTimer },
  );
  const newer = await startSearchPageLifecycle(
    pool.sources,
    { text: "newer" },
    { timeLimitMs: 80, startTimer: timer.startTimer },
  );
  const olderPage2 = await older.next({
    timeLimitMs: 31,
    startTimer: timer.startTimer,
  });
  assert.deepEqual(olderPage2.progress, [
    { source: "shared", page: 2, results: ["older-shared-1"], more: true },
    {
      source: "backup",
      page: 2,
      results: ["older-backup-1", "older-backup-2"],
      more: true,
    },
  ]);
  assert.deepEqual(olderPage2.found[0].results, ["older-shared-1"]);
  assert.equal(olderPage2.found[0].more, true);
  assert.equal(olderPage2.hasMore, true);

  const olderPage3Promise = older.next({
    timeLimitMs: 37,
    startTimer: timer.startTimer,
  });
  const newerPage2Promise = newer.next({
    timeLimitMs: 47,
    startTimer: timer.startTimer,
  });
  oldPage3.resolve({ ok: true, results: ["older-shared-3"], more: false });
  await flushMicrotasks();
  timer.fire(4);
  const newerPage2 = await newerPage2Promise;
  const olderPage3 = await olderPage3Promise;

  assert.deepEqual(newerPage2.found, [
    { source: "shared", results: ["newer-shared-1"], more: false },
    {
      source: "backup",
      results: ["newer-backup-1", "newer-backup-2"],
      more: false,
    },
  ]);
  assert.deepEqual(newerPage2.skipped, [
    {
      source: "shared",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assert.deepEqual(newerPage2.progress, [
    { source: "shared", page: 1, results: ["newer-shared-1"], more: false },
    {
      source: "backup",
      page: 2,
      results: ["newer-backup-1", "newer-backup-2"],
      more: false,
    },
  ]);
  assert.equal(newerPage2.hasMore, false);

  assert.deepEqual(olderPage3.found, [
    {
      source: "shared",
      results: ["older-shared-1", "older-shared-3"],
      more: false,
    },
    {
      source: "backup",
      results: ["older-backup-1", "older-backup-2", "older-backup-3"],
      more: false,
    },
  ]);
  assert.deepEqual(olderPage3.skipped, []);
  assert.deepEqual(
    olderPage3.progress.map(({ page: number }) => number),
    [3, 3],
  );

  newPending.resolve({
    ok: true,
    results: ["late-newer-shared-2"],
    more: true,
  });
  await flushMicrotasks();
  assert.deepEqual(older.snapshot(), olderPage3);
  assert.deepEqual(newer.snapshot(), newerPage2);
  assert.equal(pool.call("newer", "shared", 2).signal.aborted, true);
  assert.equal(pool.call("newer", "shared", 2).abortEvents, 1);
  assert.equal(pool.call("newer", "backup", 2).signal.aborted, false);
  assert.equal(pool.call("older", "shared", 2).signal.aborted, false);
  assert.equal(pool.call("older", "shared", 3).signal.aborted, false);
  assert.deepEqual(
    timer.timers.map(({ ms, cleared }) => ({ ms, cleared })),
    [
      { ms: 70, cleared: 1 },
      { ms: 80, cleared: 1 },
      { ms: 31, cleared: 1 },
      { ms: 37, cleared: 1 },
      { ms: 47, cleared: 1 },
    ],
  );
  assert.equal(timer.timers[3].fired, 0);
  assert.equal(timer.timers[4].fired, 1);
});
