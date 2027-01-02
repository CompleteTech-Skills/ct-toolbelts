import assert from "node:assert/strict";
import test from "node:test";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { continueSourcePages } from "../packages/core/src/source-page-continuation.ts";
import {
  analyzeSourcePageCycleHistory,
  createSourcePageCycleHistory,
} from "../packages/core/src/source-page-cycle-history.ts";

function byId(item) {
  return item.id;
}

function item(id) {
  return { id };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function flushMicrotasks() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function controlledClock(expectedMs) {
  const timers = [];
  return {
    startTimer(callback, ms) {
      assert.equal(ms, expectedMs);
      const entry = {
        callback,
        cleared: false,
        fired: false,
      };
      timers.push(entry);
      return () => {
        entry.cleared = true;
      };
    },
    fireLatest() {
      const entry = timers.at(-1);
      assert.ok(entry, "expected a timer to be scheduled");
      assert.equal(entry.cleared, false, "cannot fire a cleared timer");
      assert.equal(entry.fired, false, "timer already fired");
      entry.fired = true;
      entry.callback();
    },
    get count() {
      return timers.length;
    },
  };
}

function findSource(report, name) {
  const entry = report.sources.find((candidate) => candidate.source === name);
  assert.ok(entry, `expected source ${name} in report`);
  return entry;
}

function toSnapshot(state, round) {
  const skippedNames = new Set(state.skipped.map(({ source }) => source));
  const hasMore = state.progress.some(
    (entry) => entry.more && !skippedNames.has(entry.source),
  );
  return {
    round,
    hasMore,
    found: state.found.map((entry) => ({
      source: entry.source,
      results: entry.results.map((r) => ({ ...r })),
      more: entry.more,
    })),
    progress: state.progress.map((entry) => ({
      source: entry.source,
      page: entry.page,
      results: entry.results.map((r) => ({ ...r })),
      more: entry.more,
    })),
    skipped: state.skipped.map((entry) => ({ ...entry })),
  };
}

function initState(initial) {
  return {
    found: initial.found.map((entry) => ({
      source: entry.source,
      results: entry.results.map((r) => ({ ...r })),
      more: entry.more,
    })),
    progress: initial.found.map((entry) => ({
      source: entry.source,
      page: 1,
      results: entry.results.map((r) => ({ ...r })),
      more: entry.more,
    })),
    skipped: initial.skipped.map((entry) => ({ ...entry })),
  };
}

test("continueSourcePages feeds incremental and batch cycle histories across sibling timeout, empty more page, and reversed completion", async () => {
  const timeLimitMs = 50;
  const clock = controlledClock(timeLimitMs);
  const calls = [];
  const completionOrder = [];
  const pending = new Map();
  let timedOutSignal;

  function key(source, page) {
    return `${source}:${page}`;
  }

  function makeDeferredSource(name) {
    return {
      source: name,
      search({ page }, signal) {
        calls.push([name, page]);
        const d = deferred();
        pending.set(key(name, page), { deferred: d, signal });
        if (name === "timeout-source" && page === 2) {
          timedOutSignal = signal;
        }
        return d.promise;
      },
    };
  }

  function resolveSource(name, page, answer) {
    const entry = pending.get(key(name, page));
    assert.ok(entry, `expected pending request for ${name} page ${page}`);
    completionOrder.push([name, page]);
    entry.deferred.resolve(answer);
  }

  const sources = [
    makeDeferredSource("cycling"),
    makeDeferredSource("timeout-source"),
    makeDeferredSource("finishing"),
  ];
  const input = { text: "cycles-after-timeout" };
  const history = createSourcePageCycleHistory(byId);
  const snapshots = [];

  // Round 1: initial page 1 resolves in reversed order (finishing, timeout-source, cycling).
  const round1Promise = searchAllSources(
    sources,
    { ...input, page: 1 },
    { timeLimitMs, startTimer: clock.startTimer },
  );
  await flushMicrotasks();
  resolveSource("finishing", 1, {
    ok: true,
    results: [item("f1")],
    more: true,
  });
  await flushMicrotasks();
  resolveSource("timeout-source", 1, {
    ok: true,
    results: [item("t1")],
    more: true,
  });
  await flushMicrotasks();
  resolveSource("cycling", 1, {
    ok: true,
    results: [item("c1"), item("c2")],
    more: true,
  });

  const initial = await round1Promise;
  let state = initState(initial);
  const snap1 = toSnapshot(state, 1);
  snapshots.push(snap1);
  const h1 = history.record(snap1);
  assert.deepEqual(h1, analyzeSourcePageCycleHistory(snapshots, byId));
  assert.equal(h1.cycleCount, 0);
  assert.equal(h1.failedCount, 0);
  assert.deepEqual(h1.skipped, []);

  // Round 2: finishing returns an empty page that still advertises more: true,
  // cycling advances, and timeout-source hangs until the injected timer fires.
  const round2Promise = continueSourcePages(sources, input, state, {
    timeLimitMs,
    startTimer: clock.startTimer,
  });
  await flushMicrotasks();
  assert.ok(timedOutSignal, "expected timeout-source to receive AbortSignal");
  assert.equal(timedOutSignal.aborted, false);

  resolveSource("finishing", 2, {
    ok: true,
    results: [],
    more: true,
  });
  await flushMicrotasks();
  resolveSource("cycling", 2, {
    ok: true,
    results: [item("c3"), item("c4")],
    more: true,
  });
  await flushMicrotasks();
  assert.equal(timedOutSignal.aborted, false);

  clock.fireLatest();
  state = await round2Promise;
  assert.equal(timedOutSignal.aborted, true);

  const expectedSkip = {
    source: "timeout-source",
    reason: "timeout",
    message: "Source search timed out.",
  };
  assert.deepEqual(state.skipped, [expectedSkip]);
  assert.deepEqual(state.lastSuccessfulMoreBySource, {
    "timeout-source": true,
  });

  const timeoutProgress2 = state.progress.find(
    (entry) => entry.source === "timeout-source",
  );
  assert.deepEqual(timeoutProgress2, {
    source: "timeout-source",
    page: 1,
    results: [item("t1")],
    more: false,
  });

  const finishingProgress2 = state.progress.find(
    (entry) => entry.source === "finishing",
  );
  assert.deepEqual(finishingProgress2, {
    source: "finishing",
    page: 2,
    results: [item("f1")],
    more: true,
  });

  const snap2 = toSnapshot(state, 2);
  snapshots.push(snap2);
  const h2 = history.record(snap2);
  assert.deepEqual(h2, analyzeSourcePageCycleHistory(snapshots, byId));
  assert.equal(h2.failedCount, 1);
  assert.equal(h2.emptyPageSourceCount, 1);
  assert.deepEqual(h2.skipped, [expectedSkip]);

  const finishing2 = findSource(h2, "finishing");
  assert.equal(finishing2.status, "empty-page");
  assert.equal(finishing2.cycleDetected, false);
  assert.equal(finishing2.emptyPageCount, 1);
  assert.equal(finishing2.pages[1].empty, true);
  assert.equal(finishing2.pages[1].more, true);
  assert.equal(finishing2.pages[1].resultCount, 0);
  assert.equal(finishing2.more, true);
  assert.equal(finishing2.exhausted, false);

  const timeout2 = findSource(h2, "timeout-source");
  assert.equal(timeout2.status, "failed");
  assert.equal(timeout2.failed, true);
  assert.equal(timeout2.hadResultsBeforeFailure, true);
  assert.equal(timeout2.skipReason, "timeout");
  assert.equal(timeout2.skipMessage, "Source search timed out.");
  assert.equal(timeout2.pageCount, 1);
  assert.equal(timeout2.more, false);
  assert.equal(timeout2.exhausted, false);
  assert.equal(timeout2.pages[0].more, true);
  assert.deepEqual(timeout2.newIdentities, ["t1"]);

  // Late completion from timed-out source must not mutate published state or history.
  const stateBeforeLate = structuredClone(state);
  const historyBeforeLate = structuredClone(h2);
  resolveSource("timeout-source", 2, {
    ok: true,
    results: [item("late-forged")],
    more: true,
  });
  await flushMicrotasks();
  assert.deepEqual(state, stateBeforeLate);
  assert.deepEqual(history.report(), historyBeforeLate);
  assert.deepEqual(
    analyzeSourcePageCycleHistory(snapshots, byId),
    historyBeforeLate,
  );

  // Round 3: finishing completes normally before cycling revisits page 1;
  // timeout-source receives no further call.
  const round3Promise = continueSourcePages(sources, input, state, {
    timeLimitMs,
    startTimer: clock.startTimer,
  });
  await flushMicrotasks();
  resolveSource("finishing", 3, {
    ok: true,
    results: [item("f2")],
    more: false,
  });
  await flushMicrotasks();
  resolveSource("cycling", 3, {
    ok: true,
    results: [item("c1"), item("c2")],
    more: true,
  });

  state = await round3Promise;
  const snap3 = toSnapshot(state, 3);
  snapshots.push(snap3);
  const h3 = history.record(snap3);
  assert.deepEqual(h3, analyzeSourcePageCycleHistory(snapshots, byId));
  assert.equal(h3.revisitedCount, 1);
  assert.deepEqual(h3.revisitedSources, ["cycling"]);
  assert.equal(h3.cycleCount, 0);
  assert.deepEqual(state.lastSuccessfulMoreBySource, {
    "timeout-source": true,
  });

  const cycling3 = findSource(h3, "cycling");
  assert.equal(cycling3.status, "revisited-page");
  assert.equal(cycling3.cycleDetected, false);
  assert.equal(cycling3.cycleKind, "revisited-page");
  assert.deepEqual(cycling3.firstRepeatedSpan.firstSpan.pages, [1]);
  assert.deepEqual(cycling3.firstRepeatedSpan.repeatedSpan.pages, [3]);

  const finishing3 = findSource(h3, "finishing");
  assert.equal(finishing3.status, "progressed");
  assert.equal(finishing3.more, false);
  assert.equal(finishing3.exhausted, true);
  assert.deepEqual(finishing3.newIdentities, ["f1", "f2"]);

  // Round 4: cycling completes the two-page loop [1, 2] -> [3, 4];
  // neither timeout-source nor finishing receives another call.
  const round4Promise = continueSourcePages(sources, input, state, {
    timeLimitMs,
    startTimer: clock.startTimer,
  });
  await flushMicrotasks();
  resolveSource("cycling", 4, {
    ok: true,
    results: [item("c3"), item("c4")],
    more: true,
  });

  state = await round4Promise;
  const snap4 = toSnapshot(state, 4);
  snapshots.push(snap4);
  const h4 = history.record(snap4);
  const batch4 = analyzeSourcePageCycleHistory(snapshots, byId);
  assert.deepEqual(h4, batch4);

  // Earlier results remain available for all three sources.
  assert.deepEqual(
    state.found.map((entry) => ({
      source: entry.source,
      ids: entry.results.map(byId),
      more: entry.more,
    })),
    [
      {
        source: "cycling",
        ids: ["c1", "c2", "c3", "c4", "c1", "c2", "c3", "c4"],
        more: true,
      },
      { source: "timeout-source", ids: ["t1"], more: false },
      { source: "finishing", ids: ["f1", "f2"], more: false },
    ],
  );
  assert.deepEqual(state.skipped, [expectedSkip]);
  assert.deepEqual(state.lastSuccessfulMoreBySource, {
    "timeout-source": true,
  });

  // Cycle bounds and per-source status match across incremental and batch reports.
  assert.equal(h4.snapshotCount, 4);
  assert.equal(h4.firstRound, 1);
  assert.equal(h4.lastRound, 4);
  assert.equal(h4.hasMore, true);
  assert.equal(h4.cycleCount, 1);
  assert.deepEqual(h4.cycleSources, ["cycling"]);
  assert.equal(h4.revisitedCount, 0);
  assert.deepEqual(h4.revisitedSources, []);
  assert.equal(h4.emptyPageSourceCount, 1);
  assert.equal(h4.failedCount, 1);
  assert.deepEqual(h4.skipped, [expectedSkip]);

  const cycling4 = findSource(h4, "cycling");
  assert.equal(cycling4.status, "cycle-detected");
  assert.equal(cycling4.cycleDetected, true);
  assert.equal(cycling4.cycleKind, "repeated-sequence");
  assert.equal(cycling4.cycleWhileMore, true);
  assert.equal(cycling4.pageCount, 4);
  assert.equal(cycling4.totalResultCount, 8);
  assert.equal(cycling4.uniqueIdentityCount, 4);
  assert.deepEqual(cycling4.newIdentities, ["c1", "c2", "c3", "c4"]);
  assert.equal(cycling4.more, true);
  assert.equal(cycling4.exhausted, false);
  assert.deepEqual(cycling4.firstRepeatedSpan.firstSpan.pages, [1, 2]);
  assert.deepEqual(cycling4.firstRepeatedSpan.repeatedSpan.pages, [3, 4]);
  assert.deepEqual(cycling4.firstRepeatedSpan.firstSpan.rounds, [1, 2]);
  assert.deepEqual(cycling4.firstRepeatedSpan.repeatedSpan.rounds, [3, 4]);
  assert.equal(cycling4.firstRepeatedSpan.firstSpan.startPage, 1);
  assert.equal(cycling4.firstRepeatedSpan.firstSpan.endPage, 2);
  assert.equal(cycling4.firstRepeatedSpan.repeatedSpan.startPage, 3);
  assert.equal(cycling4.firstRepeatedSpan.repeatedSpan.endPage, 4);
  assert.equal(cycling4.firstRepeatedSpan.length, 2);
  assert.equal(cycling4.firstRepeatedSpan.allRepeatedMore, true);
  assert.equal(
    cycling4.firstRepeatedSpan.hasNewIdentitiesInRepeatedSpan,
    false,
  );
  assert.deepEqual(cycling4.firstRepeatedSpan.newIdentitiesInRepeatedSpan, []);

  const finishing4 = findSource(h4, "finishing");
  assert.equal(finishing4.status, "progressed");
  assert.equal(finishing4.cycleDetected, false);
  assert.equal(finishing4.firstRepeatedSpan, null);
  assert.equal(finishing4.pageCount, 3);
  assert.equal(finishing4.emptyPageCount, 1);
  assert.equal(finishing4.totalResultCount, 2);
  assert.equal(finishing4.uniqueIdentityCount, 2);
  assert.deepEqual(finishing4.newIdentities, ["f1", "f2"]);
  assert.equal(finishing4.more, false);
  assert.equal(finishing4.exhausted, true);
  assert.equal(finishing4.failed, false);

  const timeout4 = findSource(h4, "timeout-source");
  assert.equal(timeout4.status, "failed");
  assert.equal(timeout4.cycleDetected, false);
  assert.equal(timeout4.firstRepeatedSpan, null);
  assert.equal(timeout4.pageCount, 1);
  assert.equal(timeout4.totalResultCount, 1);
  assert.equal(timeout4.uniqueIdentityCount, 1);
  assert.deepEqual(timeout4.newIdentities, ["t1"]);
  assert.equal(timeout4.more, false);
  assert.equal(timeout4.exhausted, false);
  assert.equal(timeout4.failed, true);
  assert.equal(timeout4.hadResultsBeforeFailure, true);
  assert.equal(timeout4.skipReason, "timeout");
  assert.equal(timeout4.skipMessage, "Source search timed out.");
  assert.equal(timeout4.pages[0].more, true);

  // Completed and timed-out sources received no further calls.
  assert.deepEqual(calls, [
    ["cycling", 1],
    ["timeout-source", 1],
    ["finishing", 1],
    ["cycling", 2],
    ["timeout-source", 2],
    ["finishing", 2],
    ["cycling", 3],
    ["finishing", 3],
    ["cycling", 4],
  ]);

  // Verify the injected timer drove reversed completion order.
  assert.deepEqual(completionOrder, [
    ["finishing", 1],
    ["timeout-source", 1],
    ["cycling", 1],
    ["finishing", 2],
    ["cycling", 2],
    ["timeout-source", 2],
    ["finishing", 3],
    ["cycling", 3],
    ["cycling", 4],
  ]);
});

test("empty page advertising more before a repeated sequence keeps exact non-empty span bounds beside sibling timeout", async () => {
  const timeLimitMs = 40;
  const clock = controlledClock(timeLimitMs);
  const calls = [];
  const lateTimeout = deferred();
  let timedOutSignal;

  const sources = [
    {
      source: "cycling",
      search({ page }) {
        calls.push(["cycling", page]);
        const byPage = {
          1: { ok: true, results: [], more: true },
          2: { ok: true, results: [item("a1")], more: true },
          3: { ok: true, results: [item("b1")], more: true },
          4: { ok: true, results: [item("a1")], more: true },
          5: { ok: true, results: [item("b1")], more: true },
        };
        return Promise.resolve(byPage[page]);
      },
    },
    {
      source: "timeout-source",
      search({ page }, signal) {
        calls.push(["timeout-source", page]);
        if (page === 1) {
          return Promise.resolve({
            ok: true,
            results: [item("s1")],
            more: true,
          });
        }
        timedOutSignal = signal;
        return lateTimeout.promise;
      },
    },
    {
      source: "finishing",
      search({ page }) {
        calls.push(["finishing", page]);
        if (page === 1) {
          return Promise.resolve({
            ok: true,
            results: [item("n1")],
            more: true,
          });
        }
        return Promise.resolve({
          ok: true,
          results: [item("n2")],
          more: false,
        });
      },
    },
  ];

  const input = { text: "empty-prefix-cycle" };
  const history = createSourcePageCycleHistory(byId);
  const snapshots = [];

  const initial = await searchAllSources(
    sources,
    { ...input, page: 1 },
    { timeLimitMs, startTimer: clock.startTimer },
  );
  let state = initState(initial);
  const snap1 = toSnapshot(state, 1);
  snapshots.push(snap1);
  history.record(snap1);

  // Round 2: timeout-source hangs and is aborted by the injected timer.
  const round2Promise = continueSourcePages(sources, input, state, {
    timeLimitMs,
    startTimer: clock.startTimer,
  });
  await flushMicrotasks();
  assert.ok(timedOutSignal);
  assert.equal(timedOutSignal.aborted, false);
  clock.fireLatest();
  state = await round2Promise;
  assert.equal(timedOutSignal.aborted, true);

  lateTimeout.resolve({
    ok: true,
    results: [item("late-after-abort")],
    more: true,
  });
  await flushMicrotasks();

  const snap2 = toSnapshot(state, 2);
  snapshots.push(snap2);
  history.record(snap2);

  // Rounds 3, 4, 5: only cycling continues.
  for (let round = 3; round <= 5; round += 1) {
    state = await continueSourcePages(sources, input, state, {
      timeLimitMs,
      startTimer: clock.startTimer,
    });
    const snap = toSnapshot(state, round);
    snapshots.push(snap);
    const inc = history.record(snap);
    assert.deepEqual(inc, analyzeSourcePageCycleHistory(snapshots, byId));
  }

  const report = history.report();
  assert.deepEqual(report, analyzeSourcePageCycleHistory(snapshots, byId));

  const cycling = findSource(report, "cycling");
  assert.equal(cycling.status, "cycle-detected");
  assert.equal(cycling.emptyPageCount, 1);
  assert.equal(cycling.pages[0].empty, true);
  assert.equal(cycling.pages[0].more, true);
  assert.deepEqual(cycling.firstRepeatedSpan.firstSpan.pages, [2, 3]);
  assert.deepEqual(cycling.firstRepeatedSpan.repeatedSpan.pages, [4, 5]);
  assert.equal(cycling.firstRepeatedSpan.length, 2);
  assert.equal(cycling.firstRepeatedSpan.hasNewIdentitiesInRepeatedSpan, false);
  assert.deepEqual(cycling.newIdentities, ["a1", "b1"]);
  assert.equal(cycling.more, true);
  assert.equal(cycling.exhausted, false);

  const timeout = findSource(report, "timeout-source");
  assert.equal(timeout.status, "failed");
  assert.equal(timeout.skipReason, "timeout");
  assert.equal(timeout.skipMessage, "Source search timed out.");
  assert.equal(timeout.pages[0].more, true);
  assert.deepEqual(timeout.newIdentities, ["s1"]);
  assert.deepEqual(state.lastSuccessfulMoreBySource, {
    "timeout-source": true,
  });

  const finishing = findSource(report, "finishing");
  assert.equal(finishing.status, "progressed");
  assert.equal(finishing.firstRepeatedSpan, null);
  assert.equal(finishing.exhausted, true);
  assert.deepEqual(finishing.newIdentities, ["n1", "n2"]);

  assert.deepEqual(calls, [
    ["cycling", 1],
    ["timeout-source", 1],
    ["finishing", 1],
    ["cycling", 2],
    ["timeout-source", 2],
    ["finishing", 2],
    ["cycling", 3],
    ["cycling", 4],
    ["cycling", 5],
  ]);
});
