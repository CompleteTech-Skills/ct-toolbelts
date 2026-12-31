import assert from "node:assert/strict";
import test from "node:test";
import { startSearchPageLifecycle } from "../packages/core/src/search-page-lifecycle.ts";
import { compareSearchPageSnapshots } from "../packages/core/src/source-page-stall-report.ts";
import {
  analyzeSourcePageCycleHistory,
  createSourcePageCycleHistory,
} from "../packages/core/src/source-page-cycle-history.ts";

const item = (id) => ({ id });
const byId = ({ id }) => id;

function controlledTimer() {
  let callback;
  return {
    startTimer(_onTimeout, ms) {
      assert.equal(ms, 25);
      callback = _onTimeout;
      return () => {};
    },
    fire() {
      assert.equal(typeof callback, "function");
      callback();
    },
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function sourceEntry(report, source) {
  const result = report.sources.find((entry) => entry.source === source);
  assert.ok(result, `missing report for ${source}`);
  return result;
}

test("repeated page sequences remain progress when a later page adds a hit", async () => {
  const lateRepeat = deferred();
  const lateProductive = deferred();
  const timers = [];
  const pages = {
    repeated: [["a", "b"], ["c", "d"], ["a", "b"], ["d", "c"], ["new-hit"]],
    productive: [["p1"], ["p2"], ["p3"], ["p4"]],
  };
  const sources = [
    {
      source: "repeated",
      search({ page }) {
        if (page <= pages.repeated.length) {
          return Promise.resolve({
            ok: true,
            results: pages.repeated[page - 1].map(item),
            more: true,
          });
        }
        return lateRepeat.promise;
      },
    },
    {
      source: "productive",
      search({ page }) {
        if (page <= pages.productive.length) {
          return Promise.resolve({
            ok: true,
            results: pages.productive[page - 1].map(item),
            more: true,
          });
        }
        return lateProductive.promise;
      },
    },
    {
      source: "exhausted",
      search() {
        return Promise.resolve({
          ok: true,
          results: [item("only")],
          more: false,
        });
      },
    },
  ];

  const lifecycle = await startSearchPageLifecycle(
    sources,
    { text: "synthetic" },
    {
      timeLimitMs: 25,
      startTimer(callback, ms) {
        const timer = controlledTimer();
        const cancel = timer.startTimer(callback, ms);
        timers.push(timer);
        return cancel;
      },
    },
  );
  const history = createSourcePageCycleHistory(byId);
  const snapshots = [lifecycle.snapshot()];
  const reports = [history.record(snapshots[0])];

  for (let page = 2; page <= 4; page += 1) {
    snapshots.push(await lifecycle.next());
    reports.push(history.record(snapshots.at(-1)));
  }

  const repeated = sourceEntry(reports[3], "repeated");
  assert.equal(repeated.status, "cycle-detected");
  assert.equal(repeated.cycleKind, "repeated-sequence");
  assert.deepEqual(repeated.firstRepeatedSpan.firstSpan.pages, [1, 2]);
  assert.deepEqual(repeated.firstRepeatedSpan.repeatedSpan.pages, [3, 4]);
  assert.deepEqual(repeated.newIdentities, ["a", "b", "c", "d"]);
  assert.deepEqual(
    repeated.pages.map(({ newIdentities }) => newIdentities),
    [["a", "b"], ["c", "d"], [], []],
  );
  assert.deepEqual(
    repeated.pages.map(({ repeatedIdentities }) => repeatedIdentities),
    [[], [], ["a", "b"], ["d", "c"]],
  );
  assert.equal(sourceEntry(reports[3], "productive").uniqueIdentityCount, 4);
  assert.equal(sourceEntry(reports[3], "exhausted").exhausted, true);

  const pageFivePending = lifecycle.next({
    startTimer: (callback, ms) => {
      const timer = controlledTimer();
      const cancel = timer.startTimer(callback, ms);
      timers.push(timer);
      return cancel;
    },
  });
  await new Promise((resolve) => setImmediate(resolve));
  timers.at(-1).fire();
  snapshots.push(await pageFivePending);
  reports.push(history.record(snapshots.at(-1)));

  const fifthReport = compareSearchPageSnapshots(
    snapshots[3],
    snapshots[4],
    byId,
  );
  const fifthRepeated = sourceEntry(fifthReport, "repeated");
  assert.equal(fifthRepeated.status, "progressed");
  assert.equal(fifthRepeated.newIdentityCount, 1);
  assert.deepEqual(fifthRepeated.newIdentities, ["new-hit"]);
  assert.equal(fifthRepeated.currentPage, 5);
  assert.equal(sourceEntry(reports[4], "repeated").uniqueIdentityCount, 5);
  assert.equal(
    sourceEntry(reports[4], "repeated").lastPageHasNewIdentities,
    true,
  );
  assert.equal(sourceEntry(reports[4], "productive").uniqueIdentityCount, 4);
  assert.deepEqual(snapshots[4].skipped, [
    {
      source: "productive",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assert.deepEqual(analyzeSourcePageCycleHistory(snapshots, byId), reports[4]);

  const pageSixPending = lifecycle.next({
    startTimer: (callback, ms) => {
      const timer = controlledTimer();
      const cancel = timer.startTimer(callback, ms);
      timers.push(timer);
      return cancel;
    },
  });
  await new Promise((resolve) => setImmediate(resolve));
  timers.at(-1).fire();
  snapshots.push(await pageSixPending);
  reports.push(history.record(snapshots.at(-1)));

  const afterTimeout = compareSearchPageSnapshots(
    snapshots[4],
    snapshots[5],
    byId,
  );
  const timedOutRepeated = sourceEntry(afterTimeout, "repeated");
  assert.equal(timedOutRepeated.status, "first-failure");
  assert.equal(timedOutRepeated.answered, true);
  assert.equal(timedOutRepeated.currentPage, 5);
  assert.equal(timedOutRepeated.skipReason, "timeout");
  assert.equal(timedOutRepeated.skipMessage, "Source search timed out.");
  assert.equal(sourceEntry(reports[5], "repeated").pageCount, 5);
  assert.equal(sourceEntry(reports[5], "repeated").uniqueIdentityCount, 5);
  assert.deepEqual(sourceEntry(reports[5], "repeated").newIdentities, [
    "a",
    "b",
    "c",
    "d",
    "new-hit",
  ]);
  assert.equal(
    sourceEntry(reports[5], "repeated").lastPageHasNewIdentities,
    true,
  );
  assert.equal(sourceEntry(reports[5], "productive").skipReason, "timeout");
  assert.equal(sourceEntry(reports[5], "productive").uniqueIdentityCount, 4);
  assert.equal(sourceEntry(reports[5], "exhausted").exhausted, true);
  assert.deepEqual(snapshots[5].skipped, [
    {
      source: "productive",
      reason: "timeout",
      message: "Source search timed out.",
    },
    {
      source: "repeated",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assert.deepEqual(analyzeSourcePageCycleHistory(snapshots, byId), reports[5]);

  lateRepeat.resolve({ ok: true, results: [item("too-late")], more: false });
  lateProductive.resolve({
    ok: true,
    results: [item("too-late")],
    more: false,
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(lifecycle.snapshot(), snapshots[5]);
});
