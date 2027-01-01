import assert from "node:assert/strict";
import test from "node:test";
import { startSearchPageLifecycle } from "../packages/core/src/search-page-lifecycle.ts";
import { createSourcePageCycleHistory } from "../packages/core/src/source-page-cycle-history.ts";
import { compareSearchPageSnapshots } from "../packages/core/src/source-page-stall-report.ts";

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

async function flushMicrotasks() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function makeAlternatingSource(name, pages, calls) {
  return {
    source: name,
    search({ page }) {
      calls?.push([name, page]);
      return Promise.resolve({
        ok: true,
        results: pages[page - 1].map(item),
        more: page < pages.length,
      });
    },
  };
}

function makeSteadySource(name, totalPages, calls) {
  return {
    source: name,
    search({ page }) {
      calls?.push([name, page]);
      return Promise.resolve({
        ok: true,
        results: [item(`${name}-p${page}`)],
        more: page < totalPages,
      });
    },
  };
}

async function runIsolated(source, rounds, timeLimitMs) {
  const clock = controlledClock(timeLimitMs);
  const lifecycle = await startSearchPageLifecycle(
    [source],
    { text: "cycle-deadline" },
    { timeLimitMs, startTimer: clock.startTimer },
  );
  const history = createSourcePageCycleHistory(byId);
  const snapshots = [lifecycle.snapshot()];
  const historyReports = [history.record(snapshots[0])];
  const stallReports = [];

  for (let round = 2; round <= rounds; round += 1) {
    const next = await lifecycle.next();
    stallReports.push(
      compareSearchPageSnapshots(snapshots[snapshots.length - 1], next, byId),
    );
    snapshots.push(next);
    historyReports.push(history.record(next));
  }

  return { snapshots, historyReports, stallReports };
}

test("timeout on continuation does not distort alternating cycle or steady progress compared to isolated runs", async () => {
  const timeLimitMs = 50;
  const alternatingPages = [
    ["a1", "a2"],
    ["b1", "b2"],
    ["a1", "a2"],
    ["b1", "b2"],
  ];
  const calls = [];
  const latePageTwo = deferred();
  let timedOutSignal;

  const clock = controlledClock(timeLimitMs);
  const lifecycle = await startSearchPageLifecycle(
    [
      makeAlternatingSource("alternating", alternatingPages, calls),
      makeSteadySource("steady", 4, calls),
      {
        source: "deadline-missed",
        search({ page }, signal) {
          calls.push(["deadline-missed", page]);
          if (page === 1) {
            return Promise.resolve({
              ok: true,
              results: [item("slow-p1")],
              more: true,
            });
          }
          timedOutSignal = signal;
          return latePageTwo.promise;
        },
      },
    ],
    { text: "cycle-deadline" },
    { timeLimitMs, startTimer: clock.startTimer },
  );

  const history = createSourcePageCycleHistory(byId);
  const snap1 = lifecycle.snapshot();
  const h1 = history.record(snap1);
  assert.equal(snap1.round, 1);
  assert.deepEqual(snap1.skipped, []);
  assert.equal(h1.cycleCount, 0);
  assert.equal(h1.failedCount, 0);

  // Round 2: deadline-missed hangs and misses the deterministic deadline.
  const round2Promise = lifecycle.next();
  await flushMicrotasks();
  assert.ok(timedOutSignal, "expected round 2 to invoke deadline-missed");
  assert.equal(timedOutSignal.aborted, false);
  clock.fireLatest();
  const snap2 = await round2Promise;
  assert.equal(timedOutSignal.aborted, true);

  const h2 = history.record(snap2);
  const stall1to2 = compareSearchPageSnapshots(snap1, snap2, byId);

  const expectedSkip = {
    source: "deadline-missed",
    reason: "timeout",
    message: "Source search timed out.",
  };
  assert.deepEqual(snap2.skipped, [expectedSkip]);
  assert.deepEqual(h2.skipped, [expectedSkip]);
  assert.equal(h2.failedCount, 1);
  assert.deepEqual(stall1to2.firstFailures, [expectedSkip]);
  assert.deepEqual(stall1to2.skipped, [expectedSkip]);

  const slowHistory2 = findSource(h2, "deadline-missed");
  assert.equal(slowHistory2.status, "failed");
  assert.equal(slowHistory2.failed, true);
  assert.equal(slowHistory2.skipReason, "timeout");
  assert.equal(slowHistory2.skipMessage, "Source search timed out.");
  assert.equal(slowHistory2.hadResultsBeforeFailure, true);
  assert.equal(slowHistory2.pageCount, 1);
  assert.deepEqual(slowHistory2.newIdentities, ["slow-p1"]);

  const slowStall2 = findSource(stall1to2, "deadline-missed");
  assert.equal(slowStall2.status, "first-failure");
  assert.equal(slowStall2.firstFailure, true);
  assert.equal(slowStall2.skipReason, "timeout");
  assert.equal(slowStall2.hadResultsBeforeFailure, true);

  // Late completion arrives after round 2 is published; it must not rewrite snapshots.
  const snap2BeforeLate = structuredClone(snap2);
  const h2BeforeLate = structuredClone(h2);
  const stall1to2BeforeLate = structuredClone(stall1to2);
  latePageTwo.resolve({
    ok: true,
    results: [item("late-forged-result")],
    more: true,
  });
  await flushMicrotasks();

  assert.deepEqual(lifecycle.snapshot(), snap2BeforeLate);
  assert.deepEqual(history.report(), h2BeforeLate);
  assert.deepEqual(
    compareSearchPageSnapshots(snap1, snap2, byId),
    stall1to2BeforeLate,
  );

  // Round 3: alternating revisits page 1; steady advances; deadline-missed is not called again.
  const snap3 = await lifecycle.next();
  const h3 = history.record(snap3);
  const stall2to3 = compareSearchPageSnapshots(snap2, snap3, byId);

  assert.equal(
    calls.filter(([name]) => name === "deadline-missed").length,
    2,
    "timed-out source must not be retried automatically",
  );
  assert.equal(h3.revisitedCount, 1);
  assert.deepEqual(h3.revisitedSources, ["alternating"]);
  assert.equal(h3.cycleCount, 0);
  assert.equal(findSource(stall2to3, "deadline-missed").status, "skipped");
  assert.equal(findSource(stall2to3, "deadline-missed").firstFailure, false);
  assert.equal(findSource(stall2to3, "deadline-missed").skipReason, "timeout");

  // Round 4: alternating completes the two-page loop [1,2] == [3,4].
  const snap4 = await lifecycle.next();
  const h4 = history.record(snap4);
  const stall3to4 = compareSearchPageSnapshots(snap3, snap4, byId);

  assert.equal(h4.cycleCount, 1);
  assert.deepEqual(h4.cycleSources, ["alternating"]);
  assert.equal(h4.revisitedCount, 0);
  assert.equal(h4.failedCount, 1);
  assert.equal(h4.hasMore, false);
  assert.deepEqual(h4.skipped, [expectedSkip]);

  const slowHistory4 = findSource(h4, "deadline-missed");
  assert.equal(slowHistory4.status, "failed");
  assert.equal(slowHistory4.pageCount, 1);
  assert.equal(slowHistory4.totalResultCount, 1);
  assert.deepEqual(slowHistory4.newIdentities, ["slow-p1"]);
  assert.equal(findSource(stall3to4, "deadline-missed").status, "skipped");

  const combinedSnapshots = [snap1, snap2, snap3, snap4];
  const combinedHistory = [h1, h2, h3, h4];
  const combinedStalls = [stall1to2, stall2to3, stall3to4];

  // Compare each healthy source against its own isolated run.
  const isolatedAlternating = await runIsolated(
    makeAlternatingSource("alternating", alternatingPages),
    4,
    timeLimitMs,
  );
  const isolatedSteady = await runIsolated(
    makeSteadySource("steady", 4),
    4,
    timeLimitMs,
  );

  for (const [name, isolated] of [
    ["alternating", isolatedAlternating],
    ["steady", isolatedSteady],
  ]) {
    for (let i = 0; i < combinedSnapshots.length; i += 1) {
      assert.deepEqual(
        combinedSnapshots[i].progress.find((entry) => entry.source === name),
        isolated.snapshots[i].progress.find((entry) => entry.source === name),
        `${name} snapshot progress diverged at round ${i + 1}`,
      );
      assert.deepEqual(
        findSource(combinedHistory[i], name),
        findSource(isolated.historyReports[i], name),
        `${name} cycle history diverged at round ${i + 1}`,
      );
    }
    for (let i = 0; i < combinedStalls.length; i += 1) {
      assert.deepEqual(
        findSource(combinedStalls[i], name),
        findSource(isolated.stallReports[i], name),
        `${name} stall report diverged between round ${i + 1} and ${i + 2}`,
      );
    }
  }
});

test("timeout on initial page stays named and isolated while healthy sources match isolated runs", async () => {
  const timeLimitMs = 40;
  const alternatingPages = [["x1"], ["y1"], ["x1"], ["y1"]];
  const lateFirstPage = deferred();
  let timedOutSignal;

  const clock = controlledClock(timeLimitMs);
  const startPromise = startSearchPageLifecycle(
    [
      makeAlternatingSource("alternating", alternatingPages),
      makeSteadySource("steady", 4),
      {
        source: "deadline-missed",
        search(_input, signal) {
          timedOutSignal = signal;
          return lateFirstPage.promise;
        },
      },
    ],
    { text: "initial-timeout" },
    { timeLimitMs, startTimer: clock.startTimer },
  );

  await flushMicrotasks();
  assert.ok(timedOutSignal);
  assert.equal(timedOutSignal.aborted, false);
  clock.fireLatest();

  const lifecycle = await startPromise;
  assert.equal(timedOutSignal.aborted, true);

  const history = createSourcePageCycleHistory(byId);
  const snap1 = lifecycle.snapshot();
  const h1 = history.record(snap1);

  const expectedSkip = {
    source: "deadline-missed",
    reason: "timeout",
    message: "Source search timed out.",
  };
  assert.deepEqual(snap1.skipped, [expectedSkip]);
  assert.equal(findSource(h1, "deadline-missed").status, "failed");
  assert.equal(
    findSource(h1, "deadline-missed").hadResultsBeforeFailure,
    false,
  );
  assert.equal(findSource(h1, "deadline-missed").pageCount, 0);

  // Late completion of page 1 must not add results to published state.
  const snap1BeforeLate = structuredClone(snap1);
  lateFirstPage.resolve({
    ok: true,
    results: [item("late-p1")],
    more: true,
  });
  await flushMicrotasks();
  assert.deepEqual(lifecycle.snapshot(), snap1BeforeLate);

  const snap2 = await lifecycle.next();
  const snap3 = await lifecycle.next();
  const snap4 = await lifecycle.next();

  const combinedSnapshots = [snap1, snap2, snap3, snap4];
  const combinedHistory = combinedSnapshots.map((snap) => history.record(snap));
  const combinedStalls = [
    compareSearchPageSnapshots(snap1, snap2, byId),
    compareSearchPageSnapshots(snap2, snap3, byId),
    compareSearchPageSnapshots(snap3, snap4, byId),
  ];

  assert.equal(combinedHistory[3].cycleCount, 1);
  assert.deepEqual(combinedHistory[3].cycleSources, ["alternating"]);
  assert.deepEqual(combinedHistory[3].skipped, [expectedSkip]);
  assert.equal(
    findSource(combinedStalls[0], "deadline-missed").status,
    "skipped",
  );

  const isolatedAlternating = await runIsolated(
    makeAlternatingSource("alternating", alternatingPages),
    4,
    timeLimitMs,
  );
  const isolatedSteady = await runIsolated(
    makeSteadySource("steady", 4),
    4,
    timeLimitMs,
  );

  for (const [name, isolated] of [
    ["alternating", isolatedAlternating],
    ["steady", isolatedSteady],
  ]) {
    for (let i = 0; i < combinedSnapshots.length; i += 1) {
      assert.deepEqual(
        findSource(combinedHistory[i], name),
        findSource(isolated.historyReports[i], name),
      );
    }
    for (let i = 0; i < combinedStalls.length; i += 1) {
      assert.deepEqual(
        findSource(combinedStalls[i], name),
        findSource(isolated.stallReports[i], name),
      );
    }
  }
});

test("a fresh identity breaks the repeated pattern beside a named timeout", async () => {
  const timeLimitMs = 30;
  const scenarios = [
    {
      label:
        "fresh identities on pages 3 and 4 clear both revisited and cycle status",
      pages: [
        ["a1", "a2"],
        ["b1", "b2"],
        ["a1", "a2", "fresh-p3"],
        ["b1", "b2", "fresh-p4"],
      ],
      expectedStatus: "progressed",
      expectedCycleKind: null,
      expectedRevisitedCount: 0,
      expectedFreshId: "fresh-p3",
      expectedFreshRoundIndex: 2,
    },
    {
      label: "fresh identity on page 4 breaks the two-page repeated sequence",
      pages: [
        ["a1", "a2"],
        ["b1", "b2"],
        ["a1", "a2"],
        ["b1", "b2", "fresh-p4"],
      ],
      expectedStatus: "revisited-page",
      expectedCycleKind: "revisited-page",
      expectedRevisitedCount: 1,
      expectedFreshId: "fresh-p4",
      expectedFreshRoundIndex: 3,
    },
  ];

  for (const scenario of scenarios) {
    const latePageTwo = deferred();
    const clock = controlledClock(timeLimitMs);
    const lifecycle = await startSearchPageLifecycle(
      [
        makeAlternatingSource("alternating", scenario.pages),
        makeSteadySource("steady", 4),
        {
          source: "deadline-missed",
          search({ page }) {
            if (page === 1) {
              return Promise.resolve({
                ok: true,
                results: [item("slow-p1")],
                more: true,
              });
            }
            return latePageTwo.promise;
          },
        },
      ],
      { text: "fresh-breaks-pattern" },
      { timeLimitMs, startTimer: clock.startTimer },
    );

    const history = createSourcePageCycleHistory(byId);
    const snap1 = lifecycle.snapshot();
    history.record(snap1);

    const round2Promise = lifecycle.next();
    await flushMicrotasks();
    clock.fireLatest();
    const snap2 = await round2Promise;
    history.record(snap2);

    latePageTwo.resolve({
      ok: true,
      results: [item("late-after-timeout")],
      more: false,
    });
    await flushMicrotasks();

    const snap3 = await lifecycle.next();
    const h3 = history.record(snap3);
    const snap4 = await lifecycle.next();
    const h4 = history.record(snap4);

    assert.equal(h4.cycleCount, 0, scenario.label);
    assert.deepEqual(h4.cycleSources, [], scenario.label);
    assert.equal(
      h4.revisitedCount,
      scenario.expectedRevisitedCount,
      scenario.label,
    );
    assert.equal(h4.failedCount, 1, scenario.label);
    assert.deepEqual(h4.skipped, [
      {
        source: "deadline-missed",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ]);

    const alt4 = findSource(h4, "alternating");
    assert.equal(alt4.cycleDetected, false, scenario.label);
    assert.equal(alt4.status, scenario.expectedStatus, scenario.label);
    assert.equal(alt4.cycleKind, scenario.expectedCycleKind, scenario.label);
    assert.ok(
      alt4.newIdentities.includes(scenario.expectedFreshId),
      scenario.label,
    );

    const freshHistory = scenario.expectedFreshRoundIndex === 2 ? h3 : h4;
    assert.equal(
      findSource(freshHistory, "alternating").lastPageHasNewIdentities,
      true,
      scenario.label,
    );

    const freshStall =
      scenario.expectedFreshRoundIndex === 2
        ? compareSearchPageSnapshots(snap2, snap3, byId)
        : compareSearchPageSnapshots(snap3, snap4, byId);
    const altStall = findSource(freshStall, "alternating");
    assert.equal(altStall.repeatedPage, false, scenario.label);
    assert.ok(
      altStall.newIdentities.includes(scenario.expectedFreshId),
      scenario.label,
    );

    // Steady source still matches its isolated run.
    const isolatedSteady = await runIsolated(
      makeSteadySource("steady", 4),
      4,
      timeLimitMs,
    );
    assert.deepEqual(
      findSource(h4, "steady"),
      findSource(isolatedSteady.historyReports[3], "steady"),
      scenario.label,
    );
  }
});
