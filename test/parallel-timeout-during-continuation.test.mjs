import assert from "node:assert/strict";
import test from "node:test";
import { startSearchPageLifecycle } from "../packages/core/src/search-page-lifecycle.ts";

function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function flushMicrotasks(turns = 4) {
  for (let index = 0; index < turns; index += 1) {
    await Promise.resolve();
  }
}

function createManualTimer() {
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
      timers[index].callback();
    },
  };
}

function createSources(pageTwoPaged, pageTwoStalled) {
  const calls = [];
  let pagedPageTwoCalls = 0;
  let stalledPageTwoCalls = 0;
  const sources = [
    {
      source: "finished",
      search(input) {
        calls.push(["finished", input.page]);
        return Promise.resolve({
          ok: true,
          results: ["finished-1"],
          more: false,
        });
      },
    },
    {
      source: "paged",
      search(input) {
        calls.push(["paged", input.page]);
        if (input.page === 1) {
          return Promise.resolve({
            ok: true,
            results: ["paged-1"],
            more: true,
          });
        }
        if (input.page === 2) {
          pagedPageTwoCalls += 1;
          if (pagedPageTwoCalls === 1) return pageTwoPaged.promise;
          return Promise.resolve({
            ok: true,
            results: ["retry-2"],
            more: true,
          });
        }
        return Promise.resolve({
          ok: true,
          results: ["paged-3"],
          more: false,
        });
      },
    },
    {
      source: "stalled",
      search(input) {
        calls.push(["stalled", input.page]);
        if (input.page === 1) {
          return Promise.resolve({
            ok: true,
            results: ["stalled-1"],
            more: true,
          });
        }
        stalledPageTwoCalls += 1;
        if (stalledPageTwoCalls === 1) return pageTwoStalled.promise;
        return Promise.resolve({
          ok: true,
          results: ["retry-stalled-2"],
          more: false,
        });
      },
    },
  ];
  return { sources, calls };
}

for (const firstEvent of ["cancel", "deadline"]) {
  test(`search-page-lifecycle: joined continuation keeps ${firstEvent} as the winner`, async () => {
    const pageTwoPaged = deferred();
    const pageTwoStalled = deferred();
    const { sources, calls } = createSources(pageTwoPaged, pageTwoStalled);
    const timer = createManualTimer();
    const lifecycle = await startSearchPageLifecycle(
      sources,
      { text: "query" },
      { timeLimitMs: 80, startTimer: timer.startTimer },
    );
    const before = lifecycle.snapshot();
    assert.equal(before.round, 1);
    assert.equal(before.hasMore, true);

    const cancellation = new AbortController();
    const cancellationReason = new Error("continuation cancelled");
    const firstConsumer = lifecycle.next({
      timeLimitMs: 90,
      startTimer: timer.startTimer,
      signal: cancellation.signal,
    });
    const secondConsumer = lifecycle.next({
      timeLimitMs: 120,
      startTimer: timer.startTimer,
    });
    assert.strictEqual(secondConsumer, firstConsumer);
    assert.deepEqual(calls, [
      ["finished", 1],
      ["paged", 1],
      ["stalled", 1],
      ["paged", 2],
      ["stalled", 2],
    ]);

    pageTwoPaged.resolve({
      ok: true,
      results: ["paged-2"],
      more: true,
    });
    await flushMicrotasks();

    if (firstEvent === "cancel") cancellation.abort(cancellationReason);
    else timer.fire(1);
    if (firstEvent === "cancel") timer.fire(1);
    else cancellation.abort(cancellationReason);

    if (firstEvent === "cancel") {
      const outcomes = await Promise.allSettled([
        firstConsumer,
        secondConsumer,
      ]);
      assert.deepEqual(
        outcomes.map(({ status, reason }) => [status, reason]),
        [
          ["rejected", cancellationReason],
          ["rejected", cancellationReason],
        ],
      );
      assert.deepEqual(lifecycle.snapshot(), before);
      assert.equal(lifecycle.hasMore, true);
      assert.equal(timer.timers[1].cleared, 1);

      pageTwoStalled.resolve({
        ok: true,
        results: ["late-stalled-2"],
        more: true,
      });
      await flushMicrotasks();
      assert.deepEqual(lifecycle.snapshot(), before);

      const retryResult = await lifecycle.next({
        startTimer: timer.startTimer,
      });
      assert.equal(retryResult.round, 2);
      assert.equal(retryResult.hasMore, true);
      assert.deepEqual(
        retryResult.progress.map(({ source, page }) => [source, page]),
        [
          ["finished", 1],
          ["paged", 2],
          ["stalled", 2],
        ],
      );
      const thirdPage = await lifecycle.next({ startTimer: timer.startTimer });
      assert.equal(thirdPage.round, 3);
      assert.equal(thirdPage.hasMore, false);
      assert.deepEqual(thirdPage.found[1], {
        source: "paged",
        results: ["paged-1", "retry-2", "paged-3"],
        more: false,
      });
      return;
    }

    const [deadlineResult1, deadlineResult2] = await Promise.all([
      firstConsumer,
      secondConsumer,
    ]);
    assert.strictEqual(deadlineResult2, deadlineResult1);
    assert.deepEqual(deadlineResult1, {
      found: [
        { source: "finished", results: ["finished-1"], more: false },
        { source: "paged", results: ["paged-1", "paged-2"], more: true },
        { source: "stalled", results: ["stalled-1"], more: false },
      ],
      skipped: [
        {
          source: "stalled",
          reason: "timeout",
          message: "Source search timed out.",
        },
      ],
      progress: [
        { source: "finished", page: 1, results: ["finished-1"], more: false },
        {
          source: "paged",
          page: 2,
          results: ["paged-1", "paged-2"],
          more: true,
        },
        { source: "stalled", page: 1, results: ["stalled-1"], more: false },
      ],
      hasMore: true,
      round: 2,
    });
    assert.equal(lifecycle.snapshot().round, 2);
    assert.deepEqual(lifecycle.snapshot(), deadlineResult1);
    assert.equal(timer.timers[1].cleared, 1);

    pageTwoStalled.resolve({
      ok: true,
      results: ["late-stalled-2"],
      more: true,
    });
    await flushMicrotasks();
    assert.deepEqual(lifecycle.snapshot(), deadlineResult1);

    const thirdPage = await lifecycle.next({ startTimer: timer.startTimer });
    assert.equal(thirdPage.round, 3);
    assert.equal(thirdPage.hasMore, false);
    assert.deepEqual(thirdPage.found, [
      { source: "finished", results: ["finished-1"], more: false },
      {
        source: "paged",
        results: ["paged-1", "paged-2", "paged-3"],
        more: false,
      },
      { source: "stalled", results: ["stalled-1"], more: false },
    ]);
    assert.deepEqual(thirdPage.skipped, deadlineResult1.skipped);
    assert.deepEqual(calls.slice(-1), [["paged", 3]]);
    assert.equal(timer.timers[2].cleared, 1);
  });
}
