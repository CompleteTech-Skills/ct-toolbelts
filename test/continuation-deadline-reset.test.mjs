import test from "node:test";
import assert from "node:assert/strict";
import { startSearchPageLifecycle } from "../packages/core/src/search-page-lifecycle.ts";

function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

test("each continuation uses its own time limit and restores the initial limit by default", async () => {
  const lateAlphaPage = deferred();
  const betaPageThree = deferred();
  const timers = [];
  const calls = [];
  let alphaPageTwoSignal;

  const sources = [
    {
      source: "alpha",
      search(input, signal) {
        calls.push(["alpha", input.page]);
        if (input.page === 1) {
          return Promise.resolve({ ok: true, results: ["a1"], more: true });
        }
        if (input.page === 2) {
          alphaPageTwoSignal = signal;
          return lateAlphaPage.promise;
        }
        return Promise.resolve({ ok: true, results: ["a3"], more: false });
      },
    },
    {
      source: "beta",
      search(input) {
        calls.push(["beta", input.page]);
        if (input.page === 1) {
          return Promise.resolve({ ok: true, results: ["b1"], more: true });
        }
        if (input.page === 2) {
          return Promise.resolve({ ok: true, results: ["b2"], more: true });
        }
        return betaPageThree.promise;
      },
    },
    {
      source: "gamma",
      search(input) {
        calls.push(["gamma", input.page]);
        return Promise.resolve(
          input.page === 1
            ? { ok: true, results: ["g1"], more: true }
            : { ok: true, results: ["g2"], more: false },
        );
      },
    },
  ];

  const startTimer = (callback, ms) => {
    const timer = { callback, ms, disposed: false };
    timers.push(timer);
    return () => {
      timer.disposed = true;
    };
  };

  const lifecycle = await startSearchPageLifecycle(
    sources,
    { text: "q" },
    { timeLimitMs: 1000, startTimer },
  );
  const first = lifecycle.snapshot();
  assert.deepEqual(first.found, [
    { source: "alpha", results: ["a1"], more: true },
    { source: "beta", results: ["b1"], more: true },
    { source: "gamma", results: ["g1"], more: true },
  ]);
  assert.deepEqual(first.skipped, []);
  assert.deepEqual(
    first.progress.map(({ source, page, results, more }) => [
      source,
      page,
      results,
      more,
    ]),
    [
      ["alpha", 1, ["a1"], true],
      ["beta", 1, ["b1"], true],
      ["gamma", 1, ["g1"], true],
    ],
  );
  assert.equal(first.hasMore, true);
  assert.deepEqual(
    timers.map(({ ms, disposed }) => [ms, disposed]),
    [[1000, true]],
  );

  const shortRound = lifecycle.next({ timeLimitMs: 25 });
  assert.deepEqual(calls, [
    ["alpha", 1],
    ["beta", 1],
    ["gamma", 1],
    ["alpha", 2],
    ["beta", 2],
    ["gamma", 2],
  ]);
  assert.equal(timers[1].ms, 25);
  assert.equal(lifecycle.snapshot().round, 1);
  await new Promise((resolve) => setImmediate(resolve));
  timers[1].callback();
  const second = await shortRound;

  assert.equal(alphaPageTwoSignal.aborted, true);
  assert.deepEqual(second.found, [
    { source: "alpha", results: ["a1"], more: false },
    { source: "beta", results: ["b1", "b2"], more: true },
    { source: "gamma", results: ["g1", "g2"], more: false },
  ]);
  assert.deepEqual(second.skipped, [
    {
      source: "alpha",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assert.deepEqual(
    second.progress.map(({ source, page, results, more }) => [
      source,
      page,
      results,
      more,
    ]),
    [
      ["alpha", 1, ["a1"], false],
      ["beta", 2, ["b1", "b2"], true],
      ["gamma", 2, ["g1", "g2"], false],
    ],
  );
  assert.equal(second.hasMore, true);
  assert.deepEqual(
    timers.map(({ ms, disposed }) => [ms, disposed]),
    [
      [1000, true],
      [25, true],
    ],
  );

  lateAlphaPage.resolve({ ok: true, results: ["too-late"], more: true });
  await Promise.resolve();
  assert.deepEqual(lifecycle.snapshot(), second);

  const restoredRound = lifecycle.next();
  assert.deepEqual(calls, [
    ["alpha", 1],
    ["beta", 1],
    ["gamma", 1],
    ["alpha", 2],
    ["beta", 2],
    ["gamma", 2],
    ["beta", 3],
  ]);
  assert.equal(timers[2].ms, 1000);
  assert.equal(timers[2].disposed, false);
  assert.deepEqual(lifecycle.snapshot(), second);

  betaPageThree.resolve({ ok: true, results: ["b3"], more: false });
  const third = await restoredRound;
  assert.deepEqual(third.found, [
    { source: "alpha", results: ["a1"], more: false },
    { source: "beta", results: ["b1", "b2", "b3"], more: false },
    { source: "gamma", results: ["g1", "g2"], more: false },
  ]);
  assert.deepEqual(third.skipped, second.skipped);
  assert.deepEqual(
    third.progress.map(({ source, page, results, more }) => [
      source,
      page,
      results,
      more,
    ]),
    [
      ["alpha", 1, ["a1"], false],
      ["beta", 3, ["b1", "b2", "b3"], false],
      ["gamma", 2, ["g1", "g2"], false],
    ],
  );
  assert.equal(third.hasMore, false);
  assert.deepEqual(
    timers.map(({ ms, disposed }) => [ms, disposed]),
    [
      [1000, true],
      [25, true],
      [1000, true],
    ],
  );
});
