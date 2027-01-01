import assert from "node:assert/strict";
import test from "node:test";
import { compareLostSourcePages } from "../packages/core/src/parallel-deadline-lost-pages.ts";
import { startSearchPageLifecycle } from "../packages/core/src/search-page-lifecycle.ts";
import { compareSearchPageSnapshots } from "../packages/core/src/source-page-stall-report.ts";

const byId = ({ id }) => id;

function answer(ids, more = false) {
  return { ok: true, results: ids.map((id) => ({ id })), more };
}

function foundIds(snapshot) {
  return snapshot.found.map(({ source, results }) => [
    source,
    results.map(byId),
  ]);
}

function checkReports(before, after, lastMore) {
  const lost = compareLostSourcePages(before, after, lastMore);
  const stalls = compareSearchPageSnapshots(before, after, byId);
  const entries = Object.fromEntries(
    stalls.sources.map((row) => [row.source, row]),
  );

  assert.deepEqual(after.skipped, [
    { source: "slow", reason: "timeout", message: "Source search timed out." },
  ]);
  assert.deepEqual(stalls.skipped, after.skipped);
  assert.equal(stalls.skippedCount, 1);
  assert.equal(stalls.sourceCount, 4);
  assert.deepEqual(lost.skipped, [
    {
      source: "slow",
      reason: "timeout",
      lastSuccessfulPage: 1,
      availableRows: 3,
      moreAdvertised: true,
      answered: true,
    },
  ]);

  const [miss] = lost.skipped;
  assert.partialDeepStrictEqual(entries.slow, {
    skipReason: miss.reason,
    answered: miss.answered,
    hadResultsBeforeFailure: true,
    previousPage: miss.lastSuccessfulPage,
    currentPage: miss.lastSuccessfulPage,
    previousResultCount: miss.availableRows,
    currentResultCount: miss.availableRows,
    pageResultCount: 0,
    advanced: false,
    repeatedPage: false,
    emptyPage: false,
    more: false,
    exhausted: false,
  });
  assert.deepEqual(entries.slow.repeatedIdentities, []);
  assert.deepEqual(entries.slow.newIdentities, []);

  for (const peer of [...lost.successfulPeers, ...lost.completedSources]) {
    const entry = entries[peer.source];
    const prior = before.progress.find(({ source }) => source === peer.source);
    assert.equal(entry.skipReason, undefined);
    assert.partialDeepStrictEqual(entry, {
      answered: true,
      previousPage: prior.page,
      previousResultCount: prior.results.length,
      currentPage: peer.page,
      currentResultCount: peer.availableRows,
      more: peer.more ?? false,
      exhausted: !peer.more,
    });
  }
  return { lost, stalls, entries };
}

test("a deadline loses only the pending page while repeated and empty pages succeed", async () => {
  const slow = Promise.withResolvers();
  const repeat = Promise.withResolvers();
  const empty = Promise.withResolvers();
  const steady = Promise.withResolvers();
  const pages = {
    slow: [answer(["s1", "s2", "s3"], true), slow.promise],
    repeat: [answer(["r1", "r2"], true), repeat.promise, answer(["r3"])],
    empty: [answer(["e1"], true), empty.promise],
    steady: [answer(["a1"], true), steady.promise, answer(["a3"])],
  };
  const calls = [];
  const aborted = [];
  const sources = Object.entries(pages).map(([source, replies]) => ({
    source,
    search({ page }, signal) {
      calls.push([source, page]);
      signal.addEventListener("abort", () => aborted.push([source, page]));
      return Promise.resolve(replies[page - 1]);
    },
  }));
  let expire;
  const lifecycle = await startSearchPageLifecycle(
    sources,
    { text: "fixture" },
    {
      timeLimitMs: 25,
      startTimer(callback, ms) {
        assert.equal(ms, 25);
        assert.equal(expire, undefined);
        expire = callback;
        return () => {
          expire = undefined;
        };
      },
    },
  );
  const first = lifecycle.snapshot();
  assert.deepEqual(first.skipped, []);
  assert.ok(first.progress.every(({ page, more }) => page === 1 && more));

  const pending = lifecycle.next();
  assert.equal(lifecycle.next(), pending);
  assert.deepEqual(calls, [
    ["slow", 1],
    ["repeat", 1],
    ["empty", 1],
    ["steady", 1],
    ["slow", 2],
    ["repeat", 2],
    ["empty", 2],
    ["steady", 2],
  ]);

  // Complete the other requests out of order while the slow page is pending.
  steady.resolve(answer(["a2"], true));
  empty.resolve(answer([]));
  repeat.resolve(answer(["r1", "r2"], true));
  await Promise.all([steady.promise, empty.promise, repeat.promise]);
  assert.deepEqual(lifecycle.snapshot(), first);
  assert.deepEqual(aborted, []);
  expire();
  const second = await pending;
  assert.equal(expire, undefined);
  assert.deepEqual(aborted, [["slow", 2]]);
  assert.equal(second.hasMore, true);
  assert.deepEqual(foundIds(second), [
    ["slow", ["s1", "s2", "s3"]],
    ["repeat", ["r1", "r2", "r1", "r2"]],
    ["empty", ["e1"]],
    ["steady", ["a1", "a2"]],
  ]);
  const lastMore = lifecycle.lastSuccessfulMoreBySource();
  assert.deepEqual(lastMore, { slow: true });

  const reports = checkReports(first, second);
  const { lost, stalls, entries } = reports;
  assert.deepEqual(lost.successfulPeers, [
    { source: "repeat", page: 2, availableRows: 4, more: true },
    { source: "steady", page: 2, availableRows: 2, more: true },
  ]);
  assert.deepEqual(lost.completedSources, [
    { source: "empty", page: 2, availableRows: 1 },
  ]);
  assert.partialDeepStrictEqual(stalls, {
    previousRound: 1,
    currentRound: 2,
    hasMore: true,
    advancedCount: 3,
    repeatedPageCount: 1,
    emptyPageCount: 1,
    firstFailureCount: 1,
  });
  assert.deepEqual(stalls.firstFailures, second.skipped);
  assert.deepEqual(stalls.repeatedSources, ["repeat"]);
  assert.equal(entries.slow.status, "first-failure");
  assert.equal(entries.slow.firstFailure, true);
  assert.partialDeepStrictEqual(entries.repeat, {
    status: "repeated-page",
    advanced: true,
    pageResultCount: 2,
    repeatedPage: true,
    newIdentityCount: 0,
  });
  assert.deepEqual(entries.repeat.newIdentities, []);
  assert.deepEqual(entries.repeat.repeatedIdentities, ["r1", "r2"]);
  assert.deepEqual(entries.repeat.repeatedFromPreviousIdentities, ["r1", "r2"]);
  assert.deepEqual(entries.repeat.repeatedWithinPageIdentities, []);
  assert.partialDeepStrictEqual(entries.empty, {
    status: "empty-page",
    advanced: true,
    pageResultCount: 0,
    emptyPage: true,
    repeatedPage: false,
  });
  assert.equal(entries.steady.status, "progressed");
  assert.deepEqual(entries.steady.newIdentities, ["a2"]);

  const completed = structuredClone({ second, reports });
  calls.length = 0;
  slow.resolve(answer(["late"], true));
  await slow.promise;
  assert.deepEqual({ second, reports }, completed);
  assert.deepEqual(lifecycle.snapshot(), completed.second);
  assert.deepEqual(
    checkReports(first, lifecycle.snapshot()),
    completed.reports,
  );
  assert.deepEqual(lifecycle.lastSuccessfulMoreBySource(), lastMore);

  const third = await lifecycle.next();
  assert.deepEqual(calls, [
    ["repeat", 3],
    ["steady", 3],
  ]);
  assert.equal(expire, undefined);
  assert.equal(third.hasMore, false);
  assert.deepEqual(foundIds(third), [
    ["slow", ["s1", "s2", "s3"]],
    ["repeat", ["r1", "r2", "r1", "r2", "r3"]],
    ["empty", ["e1"]],
    ["steady", ["a1", "a2", "a3"]],
  ]);
  assert.deepEqual(lifecycle.lastSuccessfulMoreBySource(), lastMore);
  const next = checkReports(second, third, lastMore);
  assert.deepEqual(next.lost.successfulPeers, []);
  assert.deepEqual(next.lost.completedSources, [
    { source: "repeat", page: 3, availableRows: 5 },
    { source: "empty", page: 2, availableRows: 1 },
    { source: "steady", page: 3, availableRows: 3 },
  ]);
  assert.partialDeepStrictEqual(next.stalls, {
    previousRound: 2,
    currentRound: 3,
    hasMore: false,
    advancedCount: 2,
    repeatedPageCount: 0,
    emptyPageCount: 0,
    firstFailureCount: 0,
  });
  assert.deepEqual(next.stalls.firstFailures, []);
  assert.deepEqual(next.stalls.repeatedSources, []);
  assert.equal(next.entries.slow.status, "skipped");
  assert.equal(next.entries.slow.firstFailure, false);
  assert.equal(next.entries.empty.status, "unchanged");
  assert.equal(next.entries.repeat.status, "progressed");
  assert.deepEqual(next.entries.repeat.newIdentities, ["r3"]);
  assert.equal(next.entries.steady.status, "progressed");
  assert.deepEqual(next.entries.steady.newIdentities, ["a3"]);
  assert.deepEqual({ second, reports }, completed);
});
