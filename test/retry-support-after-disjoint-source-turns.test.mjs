import assert from "node:assert/strict";
import test from "node:test";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { retrySkippedSources } from "../packages/core/src/parallel-search-progressive-retry.ts";
import { explainParallelRetryResultRetractions } from "../packages/core/src/parallel-retry-result-retractions.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function manualTimer() {
  const timers = [];
  return {
    startTimer(callback, ms) {
      const timer = { callback, ms, cleared: false };
      timers.push(timer);
      return () => {
        timer.cleared = true;
      };
    },
    fire(index = 0) {
      const timer = timers[index];
      assert.ok(timer, `expected timer ${index} to exist`);
      timer.callback();
    },
    isCleared(index = 0) {
      return timers[index]?.cleared ?? false;
    },
    get count() {
      return timers.length;
    },
  };
}

async function flushMicrotasks(turns = 8) {
  for (let i = 0; i < turns; i += 1) await Promise.resolve();
}

function cloneSnapshot(snapshot) {
  return structuredClone(snapshot);
}

const byId = (item) => item.id;
const SHARED = { id: "shared", name: "Shared Hit" };
const SOLO = { id: "solo", name: "Solo Hit" };
const TIMEOUT_ENTRY = {
  source: "beta",
  reason: "timeout",
  message: "Source search timed out.",
};
const OFFLINE_DELTA = {
  source: "delta",
  reason: "offline",
  message: "Source is offline.",
};

test("tracks support across absence, timeout, unattempted source, empty recovery, and first-time supply", async () => {
  const initA = deferred();
  const initB = deferred();
  const initC = deferred();
  const initD = deferred();
  const initTimer = manualTimer();

  const initialRun = searchAllSources(
    [
      { source: "alpha", search: () => initA.promise },
      { source: "beta", search: () => initB.promise },
      { source: "gamma", search: () => initC.promise },
      { source: "delta", search: () => initD.promise },
    ],
    "q",
    { timeLimitMs: 25, startTimer: initTimer.startTimer },
  );

  initA.resolve({ ok: true, results: [SHARED, SOLO] });
  initB.resolve({ ok: true, results: [SHARED] });
  initC.resolve({ ok: true, results: [SHARED] });
  initD.resolve({ ok: false, kind: "offline", message: "unreachable" });

  const initial = await initialRun;
  assert.equal(initTimer.isCleared(0), true);
  assert.deepEqual(initial, {
    found: [
      { source: "alpha", results: [SHARED, SOLO], more: false },
      { source: "beta", results: [SHARED], more: false },
      { source: "gamma", results: [SHARED], more: false },
    ],
    skipped: [OFFLINE_DELTA],
  });

  // Turn 1: retry subset [alpha, beta]. gamma and delta stay unattempted.
  const turn1A = deferred();
  const turn1B = deferred();
  const turn1Timer = manualTimer();
  const turn1Signals = [];
  const turn1Outcomes = [];

  const turn1Run = searchAllSources(
    [
      {
        source: "alpha",
        search(_q, signal) {
          turn1Signals.push(["alpha", signal]);
          return turn1A.promise;
        },
      },
      {
        source: "beta",
        search(_q, signal) {
          turn1Signals.push(["beta", signal]);
          return turn1B.promise;
        },
      },
    ],
    "q",
    {
      timeLimitMs: 25,
      startTimer: turn1Timer.startTimer,
      onSource: (outcome) => turn1Outcomes.push(outcome),
    },
  );

  // alpha confirms absence of both hits; beta remains pending until deadline.
  turn1A.resolve({ ok: true, results: [] });
  await flushMicrotasks();
  assert.equal(turn1Signals[0][1].aborted, false);
  assert.equal(turn1Signals[1][1].aborted, false);
  assert.deepEqual(turn1Outcomes, [
    { status: "found", source: "alpha", results: [], more: false },
  ]);

  turn1Timer.fire();
  const turn1 = await turn1Run;
  assert.equal(turn1Timer.isCleared(0), true);
  assert.equal(turn1Signals[1][1].aborted, true);
  assert.deepEqual(turn1, {
    found: [{ source: "alpha", results: [], more: false }],
    skipped: [TIMEOUT_ENTRY],
  });

  const frozenTurn1 = cloneSnapshot(turn1);
  const frozenOutcomes = cloneSnapshot(turn1Outcomes);

  const afterTurn1Report = explainParallelRetryResultRetractions(
    initial,
    turn1,
    byId,
  );
  assert.deepEqual(afterTurn1Report.confirmedRemovals, [
    {
      id: "solo",
      result: SOLO,
      status: "confirmed-removal",
      previousSources: ["alpha"],
      supportingSources: [],
      withdrawnSources: ["alpha"],
      unattemptedSources: [],
      unresolvedSources: [],
    },
  ]);
  assert.deepEqual(afterTurn1Report.supported, [
    {
      id: "shared",
      result: SHARED,
      status: "supported",
      previousSources: ["alpha", "beta", "gamma"],
      supportingSources: ["gamma"],
      withdrawnSources: ["alpha"],
      unattemptedSources: ["gamma"],
      unresolvedSources: [TIMEOUT_ENTRY],
    },
  ]);
  assert.deepEqual(afterTurn1Report.unresolved, []);
  assert.deepEqual(afterTurn1Report.skipped, [TIMEOUT_ENTRY, OFFLINE_DELTA]);
  assert.deepEqual(afterTurn1Report.unattemptedSources, ["delta", "gamma"]);

  // Deliver a late response from beta after its deadline; settled state stays fixed.
  turn1B.resolve({ ok: true, results: [SHARED, SOLO] });
  await flushMicrotasks();
  assert.deepEqual(turn1, frozenTurn1);
  assert.deepEqual(turn1Outcomes, frozenOutcomes);

  // Merge turn 1 outcome in source order while keeping gamma and delta intact.
  const mergedAfterTurn1 = {
    found: [
      { source: "alpha", results: [], more: false },
      { source: "gamma", results: [SHARED], more: false },
    ],
    skipped: [TIMEOUT_ENTRY, OFFLINE_DELTA],
  };

  // Turn 2: recover timed-out beta with empty success while delta supplies solo for the first time.
  const turn2B = deferred();
  const turn2D = deferred();
  const turn2Timer = manualTimer();
  const turn2Calls = [];

  const turn2Sources = [
    {
      source: "alpha",
      search: () => {
        turn2Calls.push("alpha");
        throw new Error("alpha must not be called in turn 2");
      },
    },
    {
      source: "beta",
      search: () => {
        turn2Calls.push("beta");
        return turn2B.promise;
      },
    },
    {
      source: "gamma",
      search: () => {
        turn2Calls.push("gamma");
        throw new Error("gamma must not be called in turn 2");
      },
    },
    {
      source: "delta",
      search: () => {
        turn2Calls.push("delta");
        return turn2D.promise;
      },
    },
  ];

  const turn2Run = retrySkippedSources(
    turn2Sources,
    "q",
    mergedAfterTurn1,
    ["beta", "delta"],
    { timeLimitMs: 25, startTimer: turn2Timer.startTimer },
  );

  assert.deepEqual(turn2Calls, ["beta", "delta"]);
  turn2B.resolve({ ok: true, results: [] });
  turn2D.resolve({ ok: true, results: [SOLO] });

  const afterTurn2 = await turn2Run;
  assert.equal(turn2Timer.isCleared(0), true);
  assert.deepEqual(afterTurn2, {
    found: [
      { source: "alpha", results: [], more: false },
      { source: "beta", results: [], more: false },
      { source: "gamma", results: [SHARED], more: false },
      { source: "delta", results: [SOLO], more: false },
    ],
    skipped: [],
  });

  const finalReport = explainParallelRetryResultRetractions(
    initial,
    afterTurn2,
    byId,
  );
  assert.deepEqual(finalReport.confirmedRemovals, []);
  assert.deepEqual(finalReport.unresolved, []);
  assert.deepEqual(finalReport.supported, [
    {
      id: "shared",
      result: SHARED,
      status: "supported",
      previousSources: ["alpha", "beta", "gamma"],
      supportingSources: ["gamma"],
      withdrawnSources: ["alpha", "beta"],
      unattemptedSources: [],
      unresolvedSources: [],
    },
    {
      id: "solo",
      result: SOLO,
      status: "supported",
      previousSources: ["alpha"],
      supportingSources: ["delta"],
      withdrawnSources: ["alpha"],
      unattemptedSources: [],
      unresolvedSources: [],
    },
  ]);
  assert.deepEqual(finalReport.skipped, []);
  assert.deepEqual(finalReport.unattemptedSources, []);

  // Comparing initial directly against the raw turn 2 partial snapshot keeps
  // unattempted alpha and gamma distinct from withdrawn beta.
  const partialTurn2 = {
    found: [
      { source: "beta", results: [], more: false },
      { source: "delta", results: [SOLO], more: false },
    ],
    skipped: [],
  };
  const partialTurn2Report = explainParallelRetryResultRetractions(
    initial,
    partialTurn2,
    byId,
  );
  assert.deepEqual(partialTurn2Report.supported, [
    {
      id: "shared",
      result: SHARED,
      status: "supported",
      previousSources: ["alpha", "beta", "gamma"],
      supportingSources: ["alpha", "gamma"],
      withdrawnSources: ["beta"],
      unattemptedSources: ["alpha", "gamma"],
      unresolvedSources: [],
    },
    {
      id: "solo",
      result: SOLO,
      status: "supported",
      previousSources: ["alpha"],
      supportingSources: ["alpha", "delta"],
      withdrawnSources: [],
      unattemptedSources: ["alpha"],
      unresolvedSources: [],
    },
  ]);
  assert.deepEqual(partialTurn2Report.unattemptedSources, ["alpha", "gamma"]);
  assert.deepEqual(partialTurn2Report.skipped, []);
});

test("compares two strictly disjoint source subsets across four synthetic sources", async () => {
  const initial = {
    found: [
      { source: "alpha", results: [SHARED, SOLO], more: false },
      { source: "beta", results: [SHARED], more: false },
      { source: "gamma", results: [SHARED], more: false },
    ],
    skipped: [OFFLINE_DELTA],
  };

  // Subset 1: [alpha, beta]
  const s1A = deferred();
  const s1B = deferred();
  const s1Timer = manualTimer();
  const subset1Run = searchAllSources(
    [
      { source: "alpha", search: () => s1A.promise },
      { source: "beta", search: () => s1B.promise },
    ],
    "q",
    { timeLimitMs: 30, startTimer: s1Timer.startTimer },
  );
  s1A.resolve({ ok: true, results: [] });
  await flushMicrotasks();
  s1Timer.fire();
  const subset1 = await subset1Run;

  // Subset 2: [gamma, delta] — disjoint from [alpha, beta].
  const s2C = deferred();
  const s2D = deferred();
  const s2Timer = manualTimer();
  const subset2Run = searchAllSources(
    [
      { source: "gamma", search: () => s2C.promise },
      { source: "delta", search: () => s2D.promise },
    ],
    "q",
    { timeLimitMs: 30, startTimer: s2Timer.startTimer },
  );
  s2C.resolve({ ok: true, results: [SHARED] });
  s2D.resolve({ ok: true, results: [SOLO] });
  const subset2 = await subset2Run;

  // Late response from timed-out subset 1 source must not mutate subset 1.
  s1B.resolve({ ok: true, results: [SHARED] });
  await flushMicrotasks();
  assert.deepEqual(subset1, {
    found: [{ source: "alpha", results: [], more: false }],
    skipped: [TIMEOUT_ENTRY],
  });

  const report1 = explainParallelRetryResultRetractions(initial, subset1, byId);
  assert.deepEqual(
    report1.confirmedRemovals.map((row) => row.id),
    ["solo"],
  );
  assert.deepEqual(report1.supported[0].unattemptedSources, ["gamma"]);
  assert.deepEqual(report1.supported[0].unresolvedSources, [TIMEOUT_ENTRY]);
  assert.deepEqual(report1.supported[0].withdrawnSources, ["alpha"]);

  const report2 = explainParallelRetryResultRetractions(initial, subset2, byId);
  assert.deepEqual(report2.confirmedRemovals, []);
  assert.deepEqual(report2.unresolved, []);
  assert.deepEqual(report2.unattemptedSources, ["alpha", "beta"]);
  assert.deepEqual(report2.supported, [
    {
      id: "shared",
      result: SHARED,
      status: "supported",
      previousSources: ["alpha", "beta", "gamma"],
      supportingSources: ["alpha", "beta", "gamma"],
      withdrawnSources: [],
      unattemptedSources: ["alpha", "beta"],
      unresolvedSources: [],
    },
    {
      id: "solo",
      result: SOLO,
      status: "supported",
      previousSources: ["alpha"],
      supportingSources: ["alpha", "delta"],
      withdrawnSources: [],
      unattemptedSources: ["alpha"],
      unresolvedSources: [],
    },
  ]);
});

test("transitions a hit from unresolved timeout support to confirmed-removal on empty recovery", async () => {
  const initial = {
    found: [
      { source: "alpha", results: [SHARED], more: false },
      { source: "beta", results: [SHARED, SOLO], more: false },
      { source: "gamma", results: [SHARED], more: false },
    ],
    skipped: [OFFLINE_DELTA],
  };

  // Turn 1: alpha confirms absence, gamma confirms absence, beta times out.
  const t1A = deferred();
  const t1B = deferred();
  const t1C = deferred();
  const t1Timer = manualTimer();
  const t1Run = searchAllSources(
    [
      { source: "alpha", search: () => t1A.promise },
      { source: "beta", search: () => t1B.promise },
      { source: "gamma", search: () => t1C.promise },
    ],
    "q",
    { timeLimitMs: 25, startTimer: t1Timer.startTimer },
  );
  t1A.resolve({ ok: true, results: [] });
  t1C.resolve({ ok: true, results: [] });
  await flushMicrotasks();
  t1Timer.fire();
  const turn1 = await t1Run;

  const afterTurn1 = explainParallelRetryResultRetractions(
    initial,
    turn1,
    byId,
  );
  assert.deepEqual(afterTurn1.supported, []);
  assert.deepEqual(afterTurn1.confirmedRemovals, []);
  assert.deepEqual(afterTurn1.unresolved, [
    {
      id: "shared",
      result: SHARED,
      status: "unresolved",
      previousSources: ["alpha", "beta", "gamma"],
      supportingSources: [],
      withdrawnSources: ["alpha", "gamma"],
      unattemptedSources: [],
      unresolvedSources: [TIMEOUT_ENTRY],
    },
    {
      id: "solo",
      result: SOLO,
      status: "unresolved",
      previousSources: ["beta"],
      supportingSources: [],
      withdrawnSources: [],
      unattemptedSources: [],
      unresolvedSources: [TIMEOUT_ENTRY],
    },
  ]);

  // Late failure on timed-out beta does not alter turn1.
  t1B.reject(new Error("late failure after deadline"));
  await flushMicrotasks();
  assert.deepEqual(turn1.skipped, [TIMEOUT_ENTRY]);

  // Turn 2: retry beta via retrySkippedSources and recover with empty success.
  const mergedTurn1 = {
    found: turn1.found,
    skipped: [TIMEOUT_ENTRY, OFFLINE_DELTA],
  };
  const t2B = deferred();
  const t2Timer = manualTimer();
  const t2Run = retrySkippedSources(
    [
      { source: "alpha", search: async () => ({ ok: true, results: [] }) },
      { source: "beta", search: () => t2B.promise },
      { source: "gamma", search: async () => ({ ok: true, results: [] }) },
      {
        source: "delta",
        search: async () => ({ ok: false, kind: "offline", message: "down" }),
      },
    ],
    "q",
    mergedTurn1,
    ["beta"],
    { timeLimitMs: 25, startTimer: t2Timer.startTimer },
  );
  t2B.resolve({ ok: true, results: [] });
  const afterTurn2 = await t2Run;

  const finalReport = explainParallelRetryResultRetractions(
    initial,
    afterTurn2,
    byId,
  );
  assert.deepEqual(finalReport.unresolved, []);
  assert.deepEqual(finalReport.supported, []);
  assert.deepEqual(finalReport.confirmedRemovals, [
    {
      id: "shared",
      result: SHARED,
      status: "confirmed-removal",
      previousSources: ["alpha", "beta", "gamma"],
      supportingSources: [],
      withdrawnSources: ["alpha", "beta", "gamma"],
      unattemptedSources: [],
      unresolvedSources: [],
    },
    {
      id: "solo",
      result: SOLO,
      status: "confirmed-removal",
      previousSources: ["beta"],
      supportingSources: [],
      withdrawnSources: ["beta"],
      unattemptedSources: [],
      unresolvedSources: [],
    },
  ]);
  assert.deepEqual(finalReport.skipped, [OFFLINE_DELTA]);
  assert.deepEqual(finalReport.unattemptedSources, []);
});
