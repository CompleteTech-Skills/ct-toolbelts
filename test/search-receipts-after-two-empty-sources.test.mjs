import assert from "node:assert/strict";
import test from "node:test";
import { startSearchPageLifecycle } from "../packages/core/src/search-page-lifecycle.ts";
import { buildSearchSourcePageReceipts } from "../packages/core/src/search-source-page-receipts.ts";

const rowPages = [["row-1"], ["row-2", "row-3"], ["row-4"]];

function checkSnapshot(snapshot, round, timedOut) {
  const more = round < 3;
  assert.equal(snapshot.round, round);
  assert.equal(snapshot.hasMore, more);
  assert.deepEqual(snapshot.progress, [
    { source: "finished", page: 1, results: [], more: false },
    {
      source: "continuing",
      page: timedOut ? 2 : round,
      results: round === 3 && !timedOut ? ["first-hit"] : [],
      more,
    },
    {
      source: "rows",
      page: round,
      results: rowPages.slice(0, round).flat(),
      more,
    },
  ]);
  assert.deepEqual(
    snapshot.found,
    snapshot.progress.map(({ page, ...found }) => found),
  );
  const skip = {
    source: "continuing",
    reason: "timeout",
    message: "Source search timed out.",
  };
  assert.deepEqual(snapshot.skipped, timedOut ? [skip] : []);
}

function checkReceipts(history) {
  const snapshot = history.at(-1);
  const { sources, summary } = buildSearchSourcePageReceipts(history);
  const names = snapshot.progress.map(({ source }) => source).sort();
  assert.deepEqual(
    sources.map(({ source }) => source),
    names,
  );
  assert.deepEqual(
    summary.sources.map(({ source }) => source),
    names,
  );
  assert.equal(summary.round, snapshot.round);
  assert.equal(summary.hasMore, snapshot.hasMore);
  assert.deepEqual(summary.skipped, snapshot.skipped);
  assert.equal(summary.sourceCount, 3);
  assert.equal(summary.answeredCount, 3);
  assert.equal(summary.failedBeforeAnswerCount, 0);
  assert.equal(summary.partialFailureCount, snapshot.skipped.length);
  assert.equal(
    summary.totalResults,
    snapshot.progress.reduce((sum, entry) => sum + entry.results.length, 0),
  );

  for (const { source, page, results, more } of snapshot.progress) {
    const skip = snapshot.skipped.find((entry) => entry.source === source);
    const failure = skip
      ? { skipReason: skip.reason, skipMessage: skip.message }
      : {};

    // Each source starts on page one and advances every round until it stops.
    let previousCount = 0;
    const steps = history.slice(0, page).map(({ progress }) => {
      const entry = progress.find((item) => item.source === source);
      const newResultCount = entry.results.length - previousCount;
      previousCount = entry.results.length;
      return { page: entry.page, newResultCount };
    });
    assert.deepEqual(
      sources.find((item) => item.source === source),
      {
        source,
        firstSuccessfulPage: 1,
        lastSuccessfulPage: page,
        steps,
        ...failure,
      },
    );
    assert.deepEqual(
      summary.sources.find((item) => item.source === source),
      {
        source,
        status: skip ? "partial-failure" : more ? "more-available" : "complete",
        answered: true,
        empty: results.length === 0,
        lastSuccessfulPage: page,
        resultCount: results.length,
        more,
        ...failure,
      },
    );
  }
}

for (const timeout of [true, false]) {
  const ending = timeout
    ? "a page three timeout"
    : "success in reverse completion order";
  test(`two empty first pages keep distinct receipts after ${ending}`, async () => {
    const pages = {
      finished: [[]],
      continuing: [[], [], ["first-hit"]],
      rows: rowPages,
    };
    const calls = { finished: [], continuing: [], rows: [] };
    const sources = Object.keys(pages).map((source) => ({
      source,
      search({ page }, signal) {
        const { promise, resolve } = Promise.withResolvers();
        calls[source].push({ page, signal, resolve, promise });
        return promise;
      },
    }));

    function checkRequests(round) {
      for (const [source, requests] of Object.entries(calls)) {
        assert.deepEqual(
          requests.map(({ page }) => page),
          source === "finished" ? [1] : [1, 2, 3].slice(0, round),
          source,
        );
      }
    }

    async function answer(page, order) {
      // All eligible sources must be in flight before any answer is released.
      checkRequests(page);
      for (const source of timeout ? order : order.toReversed()) {
        const request = calls[source][page - 1];
        request.resolve({
          ok: true,
          results: [...pages[source][page - 1]],
          more: page < pages[source].length,
        });
        await request.promise;
      }
    }

    let deadline;
    const first = startSearchPageLifecycle(
      sources,
      { text: "fixture" },
      {
        timeLimitMs: 40,
        startTimer(callback, ms) {
          assert.equal(ms, 40);
          assert.equal(deadline, undefined);
          deadline = callback;
          return () => {
            deadline = undefined;
          };
        },
      },
    );
    await answer(1, ["finished", "continuing", "rows"]);
    const lifecycle = await first;
    const history = [];

    function record(snapshot, timedOut = false) {
      assert.equal(deadline, undefined);
      assert.equal(lifecycle.hasMore, snapshot.hasMore);
      checkSnapshot(snapshot, history.length + 1, timedOut);
      history.push(snapshot);
      checkReceipts(history);
    }

    record(lifecycle.snapshot());
    const second = lifecycle.next();
    await answer(2, ["continuing", "rows"]);
    record(await second);

    const third = lifecycle.next();
    assert.equal(typeof deadline, "function");
    if (timeout) {
      await answer(3, ["rows"]);
      assert.deepEqual(lifecycle.snapshot(), history.at(-1));
      deadline();
    } else {
      await answer(3, ["rows", "continuing"]);
    }
    record(await third, timeout);

    if (timeout) {
      const late = calls.continuing[2];
      late.resolve({ ok: true, results: ["too-late"], more: true });
      await late.promise;
    }
    assert.deepEqual(lifecycle.snapshot(), history.at(-1));
    const exhausted = lifecycle.next();
    checkRequests(3);
    assert.deepEqual(await exhausted, history.at(-1));
    assert.equal(deadline, undefined);
    for (const [source, requests] of Object.entries(calls)) {
      for (const { page, signal } of requests) {
        assert.equal(
          signal.aborted,
          timeout && source === "continuing" && page === 3,
        );
      }
    }
  });
}
