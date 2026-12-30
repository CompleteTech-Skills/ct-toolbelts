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
      for (const timer of timers) {
        if (!timer.cleared) {
          timer.cleared = true;
          timer.callback();
          return;
        }
      }
      assert.fail("no active timer");
    },
  };
}

test("records each newly observed page once and preserves partial results on timeout", async () => {
  const clock = createManualClock();
  const timedPage = deferred();
  let timedPageStarted = false;
  const sources = [
    {
      source: "deep",
      async search(input) {
        return {
          ok: true,
          results: [
            { id: `deep-${input.page}` },
            { id: `deep-${input.page}-b` },
          ],
          more: input.page < 3,
        };
      },
    },
    {
      source: "early",
      async search(input) {
        return input.page === 1
          ? { ok: true, results: [{ id: "early-1" }], more: true }
          : { ok: true, results: [{ id: "early-2" }], more: false };
      },
    },
    {
      source: "empty",
      async search(input) {
        return input.page === 1
          ? { ok: true, results: [], more: true }
          : { ok: true, results: [{ id: "empty-2" }], more: false };
      },
    },
    {
      source: "timeout",
      search(input) {
        if (input.page === 1) {
          return Promise.resolve({
            ok: true,
            results: [{ id: "timeout-1" }],
            more: true,
          });
        }
        if (input.page === 2) {
          return Promise.resolve({
            ok: true,
            results: [{ id: "timeout-2" }],
            more: true,
          });
        }
        timedPageStarted = true;
        return timedPage.promise;
      },
    },
  ];

  const lifecycle = await startSearchPageLifecycle(
    sources,
    { text: "offline fixture" },
    { timeLimitMs: 50, startTimer: clock.startTimer },
  );
  const snapshots = [lifecycle.snapshot()];

  // The second page completes early and remains in the result while page 3 waits.
  snapshots.push(await lifecycle.next());
  const pending = lifecycle.next();
  assert.equal(timedPageStarted, true);
  await Promise.resolve();
  clock.fireActive();
  snapshots.push(await pending);
  const repeated = buildSearchSourcePageReceipts([
    ...snapshots,
    snapshots[1],
    snapshots[2],
  ]);
  const earlierSnapshotLast = buildSearchSourcePageReceipts([
    ...snapshots,
    snapshots[0],
  ]);

  assert.deepEqual(repeated.sources, [
    {
      source: "deep",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 3,
      steps: [
        { page: 1, newResultCount: 2 },
        { page: 2, newResultCount: 2 },
        { page: 3, newResultCount: 2 },
      ],
    },
    {
      source: "early",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 2,
      steps: [
        { page: 1, newResultCount: 1 },
        { page: 2, newResultCount: 1 },
      ],
    },
    {
      source: "empty",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 2,
      steps: [
        { page: 1, newResultCount: 0 },
        { page: 2, newResultCount: 1 },
      ],
    },
    {
      source: "timeout",
      firstSuccessfulPage: 1,
      lastSuccessfulPage: 2,
      steps: [
        { page: 1, newResultCount: 1 },
        { page: 2, newResultCount: 1 },
      ],
      skipReason: "timeout",
      skipMessage: "Source search timed out.",
    },
  ]);
  assert.equal(repeated.summary.totalResults, 11);
  assert.equal(
    repeated.summary.totalResults,
    snapshots
      .at(-1)
      .found.reduce((total, entry) => total + entry.results.length, 0),
  );
  assert.equal(repeated.summary.partialFailureCount, 1);
  assert.deepEqual(
    earlierSnapshotLast,
    buildSearchSourcePageReceipts(snapshots),
  );
  assert.equal(
    repeated.summary.sources.find((source) => source.source === "empty").empty,
    false,
  );
});

test("reports sources that fail before their first successful page", async () => {
  const snapshots = await startSearchPageLifecycle(
    [
      {
        source: "offline",
        async search() {
          return { ok: false, kind: "offline", message: "ignored detail" };
        },
      },
    ],
    { text: "offline fixture" },
    { timeLimitMs: 20 },
  );
  const receipts = buildSearchSourcePageReceipts([snapshots.snapshot()]);
  assert.deepEqual(receipts.sources, [
    {
      source: "offline",
      firstSuccessfulPage: null,
      lastSuccessfulPage: null,
      steps: [],
      skipReason: "offline",
      skipMessage: "Source is offline.",
    },
  ]);
  assert.equal(receipts.summary.totalResults, 0);
});

test("rejects histories that omit successful page boundaries", async () => {
  const lifecycle = await startSearchPageLifecycle(
    [
      {
        source: "growing",
        async search(input) {
          return {
            ok: true,
            results: Array.from({ length: input.page }, (_, index) => ({
              id: `${input.page}-${index}`,
            })),
            more: input.page < 3,
          };
        },
      },
    ],
    { text: "offline fixture" },
    { timeLimitMs: 20 },
  );
  const page1 = lifecycle.snapshot();
  const page2 = await lifecycle.next();
  const page3 = await lifecycle.next();

  assert.throws(
    () => buildSearchSourcePageReceipts([page1, page3]),
    RangeError,
  );
  assert.throws(() => buildSearchSourcePageReceipts([page3]), RangeError);
});
