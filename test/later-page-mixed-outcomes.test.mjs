import assert from "node:assert/strict";
import test from "node:test";
import { startSearchPageLifecycle } from "../packages/core/src/search-page-lifecycle.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function flushCompletions() {
  await new Promise((resolve) => setImmediate(resolve));
}

test("retains hits through mixed page-two failures and advances only the survivor", async () => {
  const calls = [];
  const limitedPage = deferred();
  const survivorPage = deferred();
  const timeoutPage = deferred();
  let timerCallback;
  let timerCleared = 0;

  const sources = [
    {
      source: "limited",
      search(input) {
        calls.push(["limited", input.page]);
        return input.page === 1
          ? Promise.resolve({ ok: true, results: ["l1"], more: true })
          : limitedPage.promise;
      },
    },
    {
      source: "throwing",
      search(input) {
        calls.push(["throwing", input.page]);
        if (input.page === 1) {
          return Promise.resolve({ ok: true, results: ["t1"], more: true });
        }
        throw new Error("synthetic page failure");
      },
    },
    {
      source: "timed-out",
      search(input) {
        calls.push(["timed-out", input.page]);
        return input.page === 1
          ? Promise.resolve({ ok: true, results: ["x1"], more: true })
          : timeoutPage.promise;
      },
    },
    {
      source: "survivor",
      search(input) {
        calls.push(["survivor", input.page]);
        if (input.page === 1) {
          return Promise.resolve({ ok: true, results: ["s1"], more: true });
        }
        if (input.page === 2) return survivorPage.promise;
        return Promise.resolve({ ok: true, results: ["s3"], more: false });
      },
    },
  ];

  const lifecycle = await startSearchPageLifecycle(
    sources,
    { text: "synthetic query" },
    {
      timeLimitMs: 50,
      startTimer(callback, ms) {
        assert.equal(ms, 50);
        timerCallback = callback;
        return () => {
          timerCleared += 1;
        };
      },
    },
  );

  const first = lifecycle.snapshot();
  assert.equal(first.round, 1);
  assert.equal(first.hasMore, true);
  assert.deepEqual(first.found, [
    { source: "limited", results: ["l1"], more: true },
    { source: "throwing", results: ["t1"], more: true },
    { source: "timed-out", results: ["x1"], more: true },
    { source: "survivor", results: ["s1"], more: true },
  ]);
  assert.deepEqual(first.skipped, []);

  const pageTwo = lifecycle.next();
  const pendingSnapshot = lifecycle.snapshot();
  assert.equal(pendingSnapshot.round, 1);
  assert.deepEqual(pendingSnapshot.found, first.found);
  assert.deepEqual(calls, [
    ["limited", 1],
    ["throwing", 1],
    ["timed-out", 1],
    ["survivor", 1],
    ["limited", 2],
    ["throwing", 2],
    ["timed-out", 2],
    ["survivor", 2],
  ]);

  // Complete a later source first, then the limit response; the sync throw has
  // already been recorded, leaving only timed-out pending when the timer fires.
  survivorPage.resolve({ ok: true, results: ["s2"], more: true });
  await flushCompletions();
  limitedPage.resolve({
    ok: false,
    kind: "limit-reached",
    message: "private connector detail",
    retryAt: 9000,
  });
  await flushCompletions();
  assert.equal(typeof timerCallback, "function");
  timerCallback();

  const second = await pageTwo;
  assert.equal(second.round, 2);
  assert.equal(second.hasMore, true);
  assert.deepEqual(second.found, [
    { source: "limited", results: ["l1"], more: false },
    { source: "throwing", results: ["t1"], more: false },
    { source: "timed-out", results: ["x1"], more: false },
    { source: "survivor", results: ["s1", "s2"], more: true },
  ]);
  assert.deepEqual(second.skipped, [
    {
      source: "limited",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 9000,
    },
    {
      source: "throwing",
      reason: "error",
      message: "Source search failed.",
    },
    {
      source: "timed-out",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assert.deepEqual(
    second.progress.map(({ source, page, more }) => [source, page, more]),
    [
      ["limited", 1, false],
      ["throwing", 1, false],
      ["timed-out", 1, false],
      ["survivor", 2, true],
    ],
  );
  assert.equal(timerCleared, 2);

  const third = await lifecycle.next();
  assert.equal(third.round, 3);
  assert.equal(third.hasMore, false);
  assert.deepEqual(third.found, [
    { source: "limited", results: ["l1"], more: false },
    { source: "throwing", results: ["t1"], more: false },
    { source: "timed-out", results: ["x1"], more: false },
    { source: "survivor", results: ["s1", "s2", "s3"], more: false },
  ]);
  assert.deepEqual(third.skipped, second.skipped);
  assert.deepEqual(
    third.progress.map(({ source, page, more }) => [source, page, more]),
    [
      ["limited", 1, false],
      ["throwing", 1, false],
      ["timed-out", 1, false],
      ["survivor", 3, false],
    ],
  );

  const exhausted = await lifecycle.next();
  assert.deepEqual(exhausted, third);
  assert.deepEqual(calls, [
    ["limited", 1],
    ["throwing", 1],
    ["timed-out", 1],
    ["survivor", 1],
    ["limited", 2],
    ["throwing", 2],
    ["timed-out", 2],
    ["survivor", 2],
    ["survivor", 3],
  ]);
  timeoutPage.resolve({ ok: true, results: ["late"], more: true });
  await flushCompletions();
  assert.deepEqual(lifecycle.snapshot(), third);
});
