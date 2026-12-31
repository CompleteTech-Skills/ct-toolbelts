import assert from "node:assert/strict";
import test from "node:test";
import { startSearchPageLifecycle } from "../packages/core/src/search-page-lifecycle.ts";

function deferred() {
  let resolve;
  const promise = new Promise((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

async function flushMicrotasks(turns = 6) {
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

test("parallel paging keeps source progress independent across skewed depths", async () => {
  const requested = [];
  const timedOutPage = deferred();
  const sources = [
    {
      source: "immediate",
      search(input) {
        requested.push(["immediate", input.page]);
        assert.equal(input.page, 1);
        return Promise.resolve({
          ok: true,
          results: [{ id: "immediate-1" }],
          more: false,
        });
      },
    },
    {
      source: "shallow",
      search(input) {
        requested.push(["shallow", input.page]);
        if (input.page === 1) {
          return Promise.resolve({
            ok: true,
            results: [{ id: "shallow-1" }],
            more: true,
          });
        }
        assert.equal(input.page, 2);
        return Promise.resolve({
          ok: true,
          results: [{ id: "shallow-2" }],
          more: false,
        });
      },
    },
    {
      source: "timeout",
      search(input) {
        requested.push(["timeout", input.page]);
        if (input.page === 1) {
          return Promise.resolve({
            ok: true,
            results: [{ id: "timeout-1" }],
            more: true,
          });
        }
        assert.equal(input.page, 2);
        return timedOutPage.promise;
      },
    },
    {
      source: "deep",
      search(input) {
        requested.push(["deep", input.page]);
        return Promise.resolve({
          ok: true,
          results: [{ id: `deep-${input.page}` }],
          more: input.page < 4,
        });
      },
    },
  ];

  const timer = createTimer();
  const lifecycle = await startSearchPageLifecycle(
    sources,
    { text: "synthetic" },
    { timeLimitMs: 100, startTimer: timer.startTimer },
  );
  const page1 = lifecycle.snapshot();

  assert.equal(page1.round, 1);
  assert.equal(page1.hasMore, true);
  assert.deepEqual(page1.found, [
    { source: "immediate", results: [{ id: "immediate-1" }], more: false },
    { source: "shallow", results: [{ id: "shallow-1" }], more: true },
    { source: "timeout", results: [{ id: "timeout-1" }], more: true },
    { source: "deep", results: [{ id: "deep-1" }], more: true },
  ]);

  const page2Promise = lifecycle.next();
  assert.deepEqual(requested, [
    ["immediate", 1],
    ["shallow", 1],
    ["timeout", 1],
    ["deep", 1],
    ["shallow", 2],
    ["timeout", 2],
    ["deep", 2],
  ]);
  await flushMicrotasks();
  timer.fire(1);
  const page2 = await page2Promise;

  assert.equal(page2.round, 2);
  assert.equal(page2.hasMore, true);
  assert.deepEqual(page2.found, [
    { source: "immediate", results: [{ id: "immediate-1" }], more: false },
    {
      source: "shallow",
      results: [{ id: "shallow-1" }, { id: "shallow-2" }],
      more: false,
    },
    { source: "timeout", results: [{ id: "timeout-1" }], more: false },
    {
      source: "deep",
      results: [{ id: "deep-1" }, { id: "deep-2" }],
      more: true,
    },
  ]);
  assert.deepEqual(page2.skipped, [
    {
      source: "timeout",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assert.deepEqual(
    page2.progress.map(({ source, page, more }) => ({ source, page, more })),
    [
      { source: "immediate", page: 1, more: false },
      { source: "shallow", page: 2, more: false },
      { source: "timeout", page: 1, more: false },
      { source: "deep", page: 2, more: true },
    ],
  );

  const beforeLateReply = lifecycle.snapshot();
  timedOutPage.resolve({
    ok: true,
    results: [{ id: "timeout-late-2" }],
    more: true,
  });
  await flushMicrotasks();
  assert.deepEqual(lifecycle.snapshot(), beforeLateReply);

  const page3 = await lifecycle.next();
  assert.equal(page3.round, 3);
  assert.equal(page3.hasMore, true);
  assert.deepEqual(page3.found, [
    { source: "immediate", results: [{ id: "immediate-1" }], more: false },
    {
      source: "shallow",
      results: [{ id: "shallow-1" }, { id: "shallow-2" }],
      more: false,
    },
    { source: "timeout", results: [{ id: "timeout-1" }], more: false },
    {
      source: "deep",
      results: [{ id: "deep-1" }, { id: "deep-2" }, { id: "deep-3" }],
      more: true,
    },
  ]);

  const page4 = await lifecycle.next();
  assert.equal(page4.round, 4);
  assert.equal(page4.hasMore, false);
  assert.equal(lifecycle.hasMore, false);
  assert.deepEqual(page4.found, [
    { source: "immediate", results: [{ id: "immediate-1" }], more: false },
    {
      source: "shallow",
      results: [{ id: "shallow-1" }, { id: "shallow-2" }],
      more: false,
    },
    { source: "timeout", results: [{ id: "timeout-1" }], more: false },
    {
      source: "deep",
      results: [
        { id: "deep-1" },
        { id: "deep-2" },
        { id: "deep-3" },
        { id: "deep-4" },
      ],
      more: false,
    },
  ]);
  assert.deepEqual(requested, [
    ["immediate", 1],
    ["shallow", 1],
    ["timeout", 1],
    ["deep", 1],
    ["shallow", 2],
    ["timeout", 2],
    ["deep", 2],
    ["deep", 3],
    ["deep", 4],
  ]);

  const snapshots = [page1, page2, page3, page4];
  const expectedSnapshots = structuredClone(snapshots);
  assert.deepEqual(snapshots, expectedSnapshots);
  snapshots[0].found[0].results[0].id = "mutated-page-1";
  snapshots[1].progress[1].results[0].id = "mutated-page-2";
  snapshots[2].found[3].results.push({ id: "mutated-page-3" });
  snapshots[3].found[3].results[0].id = "mutated-page-4";
  assert.deepEqual(lifecycle.snapshot(), expectedSnapshots[3]);
  assert.deepEqual(
    timer.timers.map(({ ms, cleared, fired }) => ({ ms, cleared, fired })),
    [
      { ms: 100, cleared: 1, fired: 0 },
      { ms: 100, cleared: 1, fired: 1 },
      { ms: 100, cleared: 1, fired: 0 },
      { ms: 100, cleared: 1, fired: 0 },
    ],
  );
});
