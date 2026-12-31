import assert from "node:assert/strict";
import test from "node:test";
import { startSearchPageLifecycle } from "../packages/core/src/search-page-lifecycle.ts";
import { compareSearchPageSnapshots } from "../packages/core/src/source-page-stall-report.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function controlledTimer() {
  let fire;
  let cleared = false;
  return {
    startTimer(callback, ms) {
      assert.equal(ms, 25);
      fire = callback;
      return () => {
        cleared = true;
      };
    },
    fire() {
      assert.equal(typeof fire, "function");
      fire();
    },
    get cleared() {
      return cleared;
    },
  };
}

const item = (id) => ({ id });

test("a repeated page remains usable before timeout while other sources advance", async () => {
  const latePage = deferred();
  const initialTimer = controlledTimer();
  const pageTwoTimer = controlledTimer();
  const pageThreeTimer = controlledTimer();
  const calls = [];
  const sources = [
    {
      source: "repeat-then-timeout",
      search({ page }) {
        calls.push(["repeat-then-timeout", page]);
        if (page === 1)
          return Promise.resolve({
            ok: true,
            results: [item("kept")],
            more: true,
          });
        if (page === 2)
          return Promise.resolve({
            ok: true,
            results: [item("kept")],
            more: true,
          });
        return latePage.promise;
      },
    },
    {
      source: "empty-then-new",
      search({ page }) {
        calls.push(["empty-then-new", page]);
        return Promise.resolve(
          page === 1 || page === 2
            ? {
                ok: true,
                results: page === 1 ? [item("seed")] : [],
                more: true,
              }
            : { ok: true, results: [item("arrived")], more: false },
        );
      },
    },
    {
      source: "normal-finish",
      search({ page }) {
        calls.push(["normal-finish", page]);
        return Promise.resolve({
          ok: true,
          results: [item("normal")],
          more: false,
        });
      },
    },
    {
      source: "another-normal-finish",
      search({ page }) {
        calls.push(["another-normal-finish", page]);
        return Promise.resolve({
          ok: true,
          results: [item("also-normal")],
          more: false,
        });
      },
    },
  ];

  const lifecycle = await startSearchPageLifecycle(
    sources,
    { text: "synthetic" },
    { timeLimitMs: 25, startTimer: initialTimer.startTimer },
  );
  const first = lifecycle.snapshot();
  assert.deepEqual(
    first.progress.map(({ source, page }) => [source, page]),
    [
      ["repeat-then-timeout", 1],
      ["empty-then-new", 1],
      ["normal-finish", 1],
      ["another-normal-finish", 1],
    ],
  );
  assert.deepEqual(first.found, [
    { source: "repeat-then-timeout", results: [item("kept")], more: true },
    { source: "empty-then-new", results: [item("seed")], more: true },
    { source: "normal-finish", results: [item("normal")], more: false },
    {
      source: "another-normal-finish",
      results: [item("also-normal")],
      more: false,
    },
  ]);
  assert.deepEqual(first.skipped, []);

  const second = await lifecycle.next({
    startTimer: pageTwoTimer.startTimer,
  });
  assert.equal(pageTwoTimer.cleared, true);
  assert.equal(second.round, 2);
  assert.deepEqual(
    second.progress.map(({ source, page }) => [source, page]),
    [
      ["repeat-then-timeout", 2],
      ["empty-then-new", 2],
      ["normal-finish", 1],
      ["another-normal-finish", 1],
    ],
  );
  assert.deepEqual(second.found, [
    {
      source: "repeat-then-timeout",
      results: [item("kept"), item("kept")],
      more: true,
    },
    { source: "empty-then-new", results: [item("seed")], more: true },
    { source: "normal-finish", results: [item("normal")], more: false },
    {
      source: "another-normal-finish",
      results: [item("also-normal")],
      more: false,
    },
  ]);
  assert.deepEqual(second.skipped, []);

  const secondReport = compareSearchPageSnapshots(
    first,
    second,
    ({ id }) => id,
  );
  const repeatEntry = secondReport.sources.find(
    ({ source }) => source === "repeat-then-timeout",
  );
  const emptyEntry = secondReport.sources.find(
    ({ source }) => source === "empty-then-new",
  );
  assert.deepEqual(
    {
      status: repeatEntry.status,
      advanced: repeatEntry.advanced,
      previousPage: repeatEntry.previousPage,
      currentPage: repeatEntry.currentPage,
      newIdentities: repeatEntry.newIdentities,
      repeatedIdentities: repeatEntry.repeatedIdentities,
      repeatedFromPreviousIdentities:
        repeatEntry.repeatedFromPreviousIdentities,
      more: repeatEntry.more,
    },
    {
      status: "repeated-page",
      advanced: true,
      previousPage: 1,
      currentPage: 2,
      newIdentities: [],
      repeatedIdentities: ["kept"],
      repeatedFromPreviousIdentities: ["kept"],
      more: true,
    },
  );
  assert.deepEqual(
    {
      status: emptyEntry.status,
      pageResultCount: emptyEntry.pageResultCount,
      newIdentities: emptyEntry.newIdentities,
      more: emptyEntry.more,
    },
    { status: "empty-page", pageResultCount: 0, newIdentities: [], more: true },
  );
  assert.equal(secondReport.repeatedPageCount, 1);
  assert.equal(secondReport.emptyPageCount, 1);
  assert.equal(secondReport.advancedCount, 2);
  assert.deepEqual(secondReport.skipped, []);

  const thirdPending = lifecycle.next({
    startTimer: pageThreeTimer.startTimer,
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls.slice(-2), [
    ["repeat-then-timeout", 3],
    ["empty-then-new", 3],
  ]);
  pageThreeTimer.fire();
  const third = await thirdPending;
  assert.equal(pageThreeTimer.cleared, true);
  assert.equal(third.round, 3);
  assert.deepEqual(
    third.progress.map(({ source, page, more }) => [source, page, more]),
    [
      ["repeat-then-timeout", 2, false],
      ["empty-then-new", 3, false],
      ["normal-finish", 1, false],
      ["another-normal-finish", 1, false],
    ],
  );
  assert.deepEqual(third.found, [
    {
      source: "repeat-then-timeout",
      results: [item("kept"), item("kept")],
      more: false,
    },
    {
      source: "empty-then-new",
      results: [item("seed"), item("arrived")],
      more: false,
    },
    { source: "normal-finish", results: [item("normal")], more: false },
    {
      source: "another-normal-finish",
      results: [item("also-normal")],
      more: false,
    },
  ]);
  assert.deepEqual(third.skipped, [
    {
      source: "repeat-then-timeout",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);

  const thirdReport = compareSearchPageSnapshots(second, third, ({ id }) => id);
  const timedOutEntry = thirdReport.sources.find(
    ({ source }) => source === "repeat-then-timeout",
  );
  const advancedEntry = thirdReport.sources.find(
    ({ source }) => source === "empty-then-new",
  );
  assert.deepEqual(
    {
      status: timedOutEntry.status,
      advanced: timedOutEntry.advanced,
      answered: timedOutEntry.answered,
      previousPage: timedOutEntry.previousPage,
      currentPage: timedOutEntry.currentPage,
      previousResultCount: timedOutEntry.previousResultCount,
      currentResultCount: timedOutEntry.currentResultCount,
      hadResultsBeforeFailure: timedOutEntry.hadResultsBeforeFailure,
      skipReason: timedOutEntry.skipReason,
      more: timedOutEntry.more,
    },
    {
      status: "first-failure",
      advanced: false,
      answered: true,
      previousPage: 2,
      currentPage: 2,
      previousResultCount: 2,
      currentResultCount: 2,
      hadResultsBeforeFailure: true,
      skipReason: "timeout",
      more: false,
    },
  );
  assert.deepEqual(
    {
      status: advancedEntry.status,
      advanced: advancedEntry.advanced,
      previousPage: advancedEntry.previousPage,
      currentPage: advancedEntry.currentPage,
      newIdentities: advancedEntry.newIdentities,
      more: advancedEntry.more,
    },
    {
      status: "progressed",
      advanced: true,
      previousPage: 2,
      currentPage: 3,
      newIdentities: ["arrived"],
      more: false,
    },
  );
  assert.deepEqual(thirdReport.skipped, third.skipped);
  assert.equal(thirdReport.hasMore, false);

  latePage.resolve({ ok: true, results: [item("too-late")], more: false });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(lifecycle.snapshot(), third);
  assert.deepEqual(lifecycle.snapshot(), third);
  assert.deepEqual(first.found, [
    { source: "repeat-then-timeout", results: [item("kept")], more: true },
    { source: "empty-then-new", results: [item("seed")], more: true },
    { source: "normal-finish", results: [item("normal")], more: false },
    {
      source: "another-normal-finish",
      results: [item("also-normal")],
      more: false,
    },
  ]);
  assert.deepEqual(second.found[0].results, [item("kept"), item("kept")]);
  assert.deepEqual(secondReport.repeatedSources, ["repeat-then-timeout"]);
  assert.deepEqual(thirdReport.skipped, [
    {
      source: "repeat-then-timeout",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assert.deepEqual(calls, [
    ["repeat-then-timeout", 1],
    ["empty-then-new", 1],
    ["normal-finish", 1],
    ["another-normal-finish", 1],
    ["repeat-then-timeout", 2],
    ["empty-then-new", 2],
    ["repeat-then-timeout", 3],
    ["empty-then-new", 3],
  ]);
});
