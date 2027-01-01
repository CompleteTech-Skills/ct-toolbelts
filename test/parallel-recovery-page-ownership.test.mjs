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

function createManualClock() {
  const timers = [];
  return {
    startTimer(callback, ms) {
      const timer = { callback, ms, cleared: false };
      timers.push(timer);
      return () => {
        timer.cleared = true;
      };
    },
    fireActive() {
      const timer = timers.find((entry) => !entry.cleared);
      assert.ok(timer, "expected an active page deadline");
      timer.cleared = true;
      timer.callback();
    },
  };
}

async function flushMicrotasks() {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

function collectIds(snapshot) {
  return snapshot.found.flatMap((entry) =>
    entry.results.map((result) => result.id),
  );
}

test("keeps page receipts with their source across staggered skip outcomes", async () => {
  const clock = createManualClock();
  const lateAlphaPage = deferred();
  const betaPage2 = deferred();
  const gammaPage2 = deferred();
  const gammaPage3 = deferred();
  const calls = [];
  const sources = [
    {
      source: "alpha",
      search(input) {
        calls.push(["alpha", input.page]);
        if (input.page === 1) {
          return Promise.resolve({
            ok: true,
            results: [{ id: "alpha-1" }],
            more: true,
          });
        }
        assert.equal(input.page, 2);
        return lateAlphaPage.promise;
      },
    },
    {
      source: "beta",
      search(input) {
        calls.push(["beta", input.page]);
        if (input.page === 1) {
          return Promise.resolve({
            ok: true,
            results: [{ id: "beta-1" }],
            more: true,
          });
        }
        assert.equal(input.page, 2);
        return betaPage2.promise;
      },
    },
    {
      source: "gamma",
      search(input) {
        calls.push(["gamma", input.page]);
        if (input.page === 1) {
          return Promise.resolve({
            ok: true,
            results: [{ id: "gamma-1" }],
            more: true,
          });
        }
        if (input.page === 2) return gammaPage2.promise;
        assert.equal(input.page, 3);
        return gammaPage3.promise;
      },
    },
  ];

  const lifecycle = await startSearchPageLifecycle(
    sources,
    { text: "deterministic ownership fixture" },
    { timeLimitMs: 40, startTimer: clock.startTimer },
  );
  const page1 = lifecycle.snapshot();

  const page2Pending = lifecycle.next();
  betaPage2.resolve({
    ok: true,
    results: [{ id: "beta-2" }],
    more: false,
  });
  gammaPage2.resolve({
    ok: true,
    results: [{ id: "gamma-2" }],
    more: true,
  });
  await flushMicrotasks();
  clock.fireActive();
  const page2 = await page2Pending;

  const page3Pending = lifecycle.next();
  gammaPage3.resolve({
    ok: false,
    kind: "offline",
    message: "fixture unavailable",
  });
  const page3 = await page3Pending;

  assert.deepEqual(calls, [
    ["alpha", 1],
    ["beta", 1],
    ["gamma", 1],
    ["alpha", 2],
    ["beta", 2],
    ["gamma", 2],
    ["gamma", 3],
  ]);
  assert.deepEqual(page2.skipped, [
    {
      source: "alpha",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assert.deepEqual(page3.skipped, [
    {
      source: "alpha",
      reason: "timeout",
      message: "Source search timed out.",
    },
    {
      source: "gamma",
      reason: "offline",
      message: "Source is offline.",
    },
  ]);

  const receipts = buildSearchSourcePageReceipts([page1, page2, page3]);
  const frozenReceipts = structuredClone(receipts);
  assert.deepEqual(
    receipts.sources.map(
      ({
        source,
        firstSuccessfulPage,
        lastSuccessfulPage,
        steps,
        skipReason,
      }) => ({
        source,
        firstSuccessfulPage,
        lastSuccessfulPage,
        steps,
        ...(skipReason === undefined ? {} : { skipReason }),
      }),
    ),
    [
      {
        source: "alpha",
        firstSuccessfulPage: 1,
        lastSuccessfulPage: 1,
        steps: [{ page: 1, newResultCount: 1 }],
        skipReason: "timeout",
      },
      {
        source: "beta",
        firstSuccessfulPage: 1,
        lastSuccessfulPage: 2,
        steps: [
          { page: 1, newResultCount: 1 },
          { page: 2, newResultCount: 1 },
        ],
      },
      {
        source: "gamma",
        firstSuccessfulPage: 1,
        lastSuccessfulPage: 2,
        steps: [
          { page: 1, newResultCount: 1 },
          { page: 2, newResultCount: 1 },
        ],
        skipReason: "offline",
      },
    ],
  );

  lateAlphaPage.resolve({
    ok: true,
    results: [{ id: "alpha-late-2" }],
    more: true,
  });
  await flushMicrotasks();
  assert.deepEqual(lifecycle.snapshot(), page3);
  assert.deepEqual(receipts, frozenReceipts);
  assert.deepEqual(collectIds(page3), [
    "alpha-1",
    "beta-1",
    "beta-2",
    "gamma-1",
    "gamma-2",
  ]);
  assert.equal(new Set(collectIds(page3)).size, collectIds(page3).length);
  assert.equal(collectIds(page3).includes("alpha-late-2"), false);
});
