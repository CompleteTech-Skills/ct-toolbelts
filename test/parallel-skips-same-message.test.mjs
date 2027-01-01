import assert from "node:assert/strict";
import test from "node:test";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { continueSourcePages } from "../packages/core/src/source-page-continuation.ts";

const SHARED_FAILURE_MESSAGE = "Source temporarily unavailable.";
const SOURCE_NAMES = [
  "source-empty",
  "source-populated",
  "source-limit",
  "source-offline",
];
const LIMIT_RETRY_AT = 1_700_000_060_000;
const LATE_RETRY_AT = 1_700_000_180_000;

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(turns = 4) {
  for (let index = 0; index < turns; index += 1) {
    await Promise.resolve();
  }
}

function createControlledTimer() {
  const timers = [];
  return {
    timers,
    startTimer(callback, ms) {
      const entry = { ms, callback, cleared: 0, fired: 0 };
      timers.push(entry);
      return () => {
        entry.cleared += 1;
      };
    },
    fire(index = timers.length - 1) {
      const entry = timers[index];
      assert.ok(entry, `expected timer at index ${index}`);
      entry.fired += 1;
      entry.callback();
    },
    totalCleared() {
      return timers.reduce((sum, entry) => sum + entry.cleared, 0);
    },
  };
}

function createSourceHarness(names) {
  const queues = new Map(names.map((name) => [name, []]));
  const calls = new Map(names.map((name) => [name, []]));

  const sources = names.map((name) => ({
    source: name,
    search(input, signal) {
      const queue = queues.get(name);
      assert.ok(queue.length > 0, `unexpected call to source ${name}`);
      const next = queue.shift();
      const record = { input, signal, abortEvents: 0 };
      if (signal) {
        signal.addEventListener("abort", () => {
          record.abortEvents += 1;
        });
      }
      calls.get(name).push(record);
      return next();
    },
  }));

  return {
    sources,
    enqueue(name, handler) {
      queues.get(name).push(handler);
    },
    callsFor(name) {
      return calls.get(name);
    },
  };
}

function bySource(entries) {
  return new Map(entries.map((entry) => [entry.source, entry]));
}

async function runFourSourceSearch(completionOrder) {
  const harness = createSourceHarness(SOURCE_NAMES);
  const pending = new Map(SOURCE_NAMES.map((name) => [name, deferred()]));
  for (const name of SOURCE_NAMES) {
    harness.enqueue(name, () => pending.get(name).promise);
  }

  const timer = createControlledTimer();
  const observed = [];
  const searchPromise = searchAllSources(
    harness.sources,
    { query: "lint", page: 1 },
    {
      timeLimitMs: 500,
      startTimer: timer.startTimer,
      onSource(outcome) {
        observed.push(outcome);
      },
    },
  );

  const answers = new Map([
    ["source-empty", { ok: true, results: [], more: false }],
    [
      "source-populated",
      {
        ok: true,
        results: [
          { id: "row-1", title: "Alpha" },
          { id: "row-2", title: "Beta" },
        ],
        more: true,
      },
    ],
    [
      "source-limit",
      {
        ok: false,
        kind: "limit-reached",
        message: SHARED_FAILURE_MESSAGE,
        retryAt: LIMIT_RETRY_AT,
      },
    ],
    [
      "source-offline",
      {
        ok: false,
        kind: "offline",
        message: SHARED_FAILURE_MESSAGE,
      },
    ],
  ]);

  for (const name of completionOrder) {
    pending.get(name).resolve(answers.get(name));
    await flushMicrotasks();
  }

  const result = await searchPromise;
  return { result, observed, timer, harness };
}

test("two distinct failure kinds sharing a message remain independently identifiable across swapped completion orders", async () => {
  const orderA = [
    "source-empty",
    "source-populated",
    "source-limit",
    "source-offline",
  ];
  const orderB = [
    "source-offline",
    "source-limit",
    "source-populated",
    "source-empty",
  ];

  const runA = await runFourSourceSearch(orderA);
  const runB = await runFourSourceSearch(orderB);

  for (const [label, run, order] of [
    ["orderA", runA, orderA],
    ["orderB", runB, orderB],
  ]) {
    assert.equal(run.timer.timers.length, 1, label);
    assert.equal(run.timer.timers[0].fired, 0, label);
    assert.equal(run.timer.totalCleared(), 1, label);

    assert.deepEqual(
      run.observed.map((entry) => entry.source),
      order,
      `${label}: observer should fire in completion order`,
    );

    const observedBySource = bySource(run.observed);
    assert.equal(observedBySource.get("source-empty").status, "found", label);
    assert.equal(
      observedBySource.get("source-populated").status,
      "found",
      label,
    );
    assert.equal(observedBySource.get("source-limit").status, "skipped", label);
    assert.equal(
      observedBySource.get("source-offline").status,
      "skipped",
      label,
    );
    assert.equal(
      observedBySource.get("source-limit").reason,
      "limit-reached",
      label,
    );
    assert.equal(
      observedBySource.get("source-limit").retryAt,
      LIMIT_RETRY_AT,
      label,
    );
    assert.equal(
      observedBySource.get("source-offline").reason,
      "offline",
      label,
    );
    assert.equal(
      "retryAt" in observedBySource.get("source-offline"),
      false,
      label,
    );

    const foundBySource = bySource(run.result.found);
    assert.deepEqual(
      run.result.found.map((entry) => entry.source),
      ["source-empty", "source-populated"],
      label,
    );
    assert.deepEqual(
      foundBySource.get("source-empty"),
      { source: "source-empty", results: [], more: false },
      label,
    );
    assert.deepEqual(
      foundBySource.get("source-populated"),
      {
        source: "source-populated",
        results: [
          { id: "row-1", title: "Alpha" },
          { id: "row-2", title: "Beta" },
        ],
        more: true,
      },
      label,
    );

    const skippedBySource = bySource(run.result.skipped);
    assert.deepEqual(
      run.result.skipped.map((entry) => entry.source),
      ["source-limit", "source-offline"],
      label,
    );
    assert.equal(
      skippedBySource.get("source-limit").reason,
      "limit-reached",
      label,
    );
    assert.equal(
      skippedBySource.get("source-limit").retryAt,
      LIMIT_RETRY_AT,
      label,
    );
    assert.equal(
      skippedBySource.get("source-offline").reason,
      "offline",
      label,
    );
    assert.equal(
      "retryAt" in skippedBySource.get("source-offline"),
      false,
      label,
    );
    assert.notEqual(
      skippedBySource.get("source-limit").reason,
      skippedBySource.get("source-offline").reason,
      label,
    );
    assert.notEqual(
      skippedBySource.get("source-limit").message,
      skippedBySource.get("source-offline").message,
      `${label}: normalized failure messages remain distinct by kind`,
    );
  }

  assert.deepEqual(runA.result, runB.result);
});

test("replacing one shared-message failure with deadline expiry ignores late failure and late success settlements", async (t) => {
  await t.test("late failure with retryAt is ignored", async () => {
    const harness = createSourceHarness(SOURCE_NAMES);
    const pending = new Map(SOURCE_NAMES.map((name) => [name, deferred()]));
    for (const name of SOURCE_NAMES) {
      harness.enqueue(name, () => pending.get(name).promise);
    }

    const timer = createControlledTimer();
    const observed = [];
    const searchPromise = searchAllSources(
      harness.sources,
      { query: "lint", page: 1 },
      {
        timeLimitMs: 250,
        startTimer: timer.startTimer,
        onSource(outcome) {
          observed.push(outcome);
        },
      },
    );

    pending.get("source-empty").resolve({ ok: true, results: [], more: false });
    pending.get("source-populated").resolve({
      ok: true,
      results: [{ id: "row-1", title: "Alpha" }],
      more: true,
    });
    pending.get("source-limit").resolve({
      ok: false,
      kind: "limit-reached",
      message: SHARED_FAILURE_MESSAGE,
      retryAt: LIMIT_RETRY_AT,
    });
    await flushMicrotasks();

    timer.fire();
    const result = await searchPromise;
    const resultSnapshot = structuredClone(result);
    const observedSnapshot = structuredClone(observed);

    // Late reply for the timed-out source carries the shared message and retryAt.
    pending.get("source-offline").resolve({
      ok: false,
      kind: "offline",
      message: SHARED_FAILURE_MESSAGE,
      retryAt: LATE_RETRY_AT,
    });
    await flushMicrotasks();

    assert.equal(timer.timers[0].ms, 250);
    assert.equal(timer.timers[0].fired, 1);
    assert.equal(timer.totalCleared(), 1);
    assert.equal(harness.callsFor("source-offline")[0].abortEvents, 1);
    assert.equal(harness.callsFor("source-limit")[0].abortEvents, 0);
    assert.equal(harness.callsFor("source-populated")[0].abortEvents, 0);
    assert.equal(harness.callsFor("source-empty")[0].abortEvents, 0);

    assert.deepEqual(result, resultSnapshot);
    assert.deepEqual(observed, observedSnapshot);

    const skippedBySource = bySource(result.skipped);
    assert.equal(skippedBySource.get("source-limit").reason, "limit-reached");
    assert.equal(skippedBySource.get("source-limit").retryAt, LIMIT_RETRY_AT);
    assert.equal(skippedBySource.get("source-offline").reason, "timeout");
    assert.equal(
      skippedBySource.get("source-offline").message,
      "Source search timed out.",
    );
    assert.equal("retryAt" in skippedBySource.get("source-offline"), false);

    assert.deepEqual(result.found, [
      { source: "source-empty", results: [], more: false },
      {
        source: "source-populated",
        results: [{ id: "row-1", title: "Alpha" }],
        more: true,
      },
    ]);
  });

  await t.test("late populated success is ignored", async () => {
    const harness = createSourceHarness(SOURCE_NAMES);
    const pending = new Map(SOURCE_NAMES.map((name) => [name, deferred()]));
    for (const name of SOURCE_NAMES) {
      harness.enqueue(name, () => pending.get(name).promise);
    }

    const timer = createControlledTimer();
    const observed = [];
    const searchPromise = searchAllSources(
      harness.sources,
      { query: "lint", page: 1 },
      {
        timeLimitMs: 250,
        startTimer: timer.startTimer,
        onSource(outcome) {
          observed.push(outcome);
        },
      },
    );

    pending.get("source-empty").resolve({ ok: true, results: [], more: false });
    pending.get("source-populated").resolve({
      ok: true,
      results: [{ id: "row-1", title: "Alpha" }],
      more: true,
    });
    pending.get("source-limit").resolve({
      ok: false,
      kind: "limit-reached",
      message: SHARED_FAILURE_MESSAGE,
      retryAt: LIMIT_RETRY_AT,
    });
    await flushMicrotasks();

    timer.fire();
    const result = await searchPromise;
    const resultSnapshot = structuredClone(result);
    const observedSnapshot = structuredClone(observed);

    pending.get("source-offline").resolve({
      ok: true,
      results: [{ id: "late-row", title: "Late" }],
      more: true,
    });
    await flushMicrotasks();

    assert.equal(harness.callsFor("source-offline")[0].abortEvents, 1);
    assert.deepEqual(result, resultSnapshot);
    assert.deepEqual(observed, observedSnapshot);
    assert.deepEqual(
      result.skipped.map((entry) => [entry.source, entry.reason]),
      [
        ["source-limit", "limit-reached"],
        ["source-offline", "timeout"],
      ],
    );
  });
});

test("continues only sources advertising more pages and attributes skipped statuses to their request", async () => {
  const harness = createSourceHarness(SOURCE_NAMES);
  const page1Pending = new Map(SOURCE_NAMES.map((name) => [name, deferred()]));
  for (const name of SOURCE_NAMES) {
    harness.enqueue(name, () => page1Pending.get(name).promise);
  }

  const timer1 = createControlledTimer();
  const page1Promise = searchAllSources(
    harness.sources,
    { query: "lint", page: 1 },
    { timeLimitMs: 300, startTimer: timer1.startTimer },
  );

  page1Pending
    .get("source-empty")
    .resolve({ ok: true, results: [], more: false });
  page1Pending.get("source-populated").resolve({
    ok: true,
    results: [{ id: "p1-row-1", title: "Page 1" }],
    more: true,
  });
  page1Pending.get("source-limit").resolve({
    ok: false,
    kind: "limit-reached",
    message: SHARED_FAILURE_MESSAGE,
    retryAt: LIMIT_RETRY_AT,
  });
  page1Pending.get("source-offline").resolve({
    ok: false,
    kind: "offline",
    message: SHARED_FAILURE_MESSAGE,
  });

  const page1Result = await page1Promise;
  const page1State = {
    progress: page1Result.found.map((entry) => ({
      source: entry.source,
      page: 1,
      results: structuredClone(entry.results),
      more: entry.more,
    })),
    skipped: structuredClone(page1Result.skipped),
  };
  const page1SkippedSnapshot = structuredClone(page1State.skipped);

  // Page 2 must invoke only source-populated (the sole source with more: true).
  const page2Populated = deferred();
  harness.enqueue("source-populated", () => page2Populated.promise);

  const timer2 = createControlledTimer();
  const page2Promise = continueSourcePages(
    harness.sources,
    { query: "lint", page: 1 },
    page1State,
    { timeLimitMs: 300, startTimer: timer2.startTimer },
  );
  await flushMicrotasks();

  assert.equal(harness.callsFor("source-empty").length, 1);
  assert.equal(harness.callsFor("source-limit").length, 1);
  assert.equal(harness.callsFor("source-offline").length, 1);
  assert.equal(harness.callsFor("source-populated").length, 2);
  assert.deepEqual(harness.callsFor("source-populated")[1].input, {
    query: "lint",
    page: 2,
  });

  page2Populated.resolve({
    ok: false,
    kind: "offline",
    message: SHARED_FAILURE_MESSAGE,
  });
  const page2Result = await page2Promise;

  // Request 1 state stays intact and keeps only request 1 skips.
  assert.deepEqual(page1State.skipped, page1SkippedSnapshot);

  // Request 2 preserves successful page-1 rows and stops continuing the failed source.
  const page2Found = bySource(page2Result.found);
  assert.deepEqual(page2Found.get("source-empty"), {
    source: "source-empty",
    results: [],
    more: false,
  });
  assert.deepEqual(page2Found.get("source-populated"), {
    source: "source-populated",
    results: [{ id: "p1-row-1", title: "Page 1" }],
    more: false,
  });

  // Each skipped entry clearly identifies its source, failure kind, and retry info.
  assert.deepEqual(
    page2Result.skipped.map((entry) => ({
      source: entry.source,
      reason: entry.reason,
      hasRetryAt: "retryAt" in entry,
      retryAt: entry.retryAt,
    })),
    [
      {
        source: "source-limit",
        reason: "limit-reached",
        hasRetryAt: true,
        retryAt: LIMIT_RETRY_AT,
      },
      {
        source: "source-offline",
        reason: "offline",
        hasRetryAt: false,
        retryAt: undefined,
      },
      {
        source: "source-populated",
        reason: "offline",
        hasRetryAt: false,
        retryAt: undefined,
      },
    ],
  );
  assert.equal(timer1.totalCleared(), 1);
  assert.equal(timer2.totalCleared(), 1);
});

test("continuation timeout records only the continuing source on request 2 and preserves request 1 rows and skips", async () => {
  const harness = createSourceHarness(SOURCE_NAMES);
  const page1Pending = new Map(SOURCE_NAMES.map((name) => [name, deferred()]));
  for (const name of SOURCE_NAMES) {
    harness.enqueue(name, () => page1Pending.get(name).promise);
  }

  const timer1 = createControlledTimer();
  const page1Promise = searchAllSources(
    harness.sources,
    { query: "lint", page: 1 },
    { timeLimitMs: 300, startTimer: timer1.startTimer },
  );

  page1Pending
    .get("source-empty")
    .resolve({ ok: true, results: [], more: false });
  page1Pending.get("source-populated").resolve({
    ok: true,
    results: [{ id: "p1-row-1", title: "Page 1" }],
    more: true,
  });
  page1Pending.get("source-limit").resolve({
    ok: false,
    kind: "limit-reached",
    message: SHARED_FAILURE_MESSAGE,
    retryAt: LIMIT_RETRY_AT,
  });
  page1Pending.get("source-offline").resolve({
    ok: false,
    kind: "offline",
    message: SHARED_FAILURE_MESSAGE,
  });

  const page1Result = await page1Promise;
  const page1State = {
    progress: page1Result.found.map((entry) => ({
      source: entry.source,
      page: 1,
      results: structuredClone(entry.results),
      more: entry.more,
    })),
    skipped: structuredClone(page1Result.skipped),
  };

  const page2Populated = deferred();
  harness.enqueue("source-populated", () => page2Populated.promise);

  const timer2 = createControlledTimer();
  const page2Promise = continueSourcePages(
    harness.sources,
    { query: "lint", page: 1 },
    page1State,
    { timeLimitMs: 300, startTimer: timer2.startTimer },
  );
  await flushMicrotasks();

  timer2.fire();
  const page2Result = await page2Promise;
  const page2Snapshot = structuredClone(page2Result);

  // Late page-2 settlement must not mutate the settled continuation result.
  page2Populated.resolve({
    ok: true,
    results: [{ id: "p2-late", title: "Late page 2" }],
    more: true,
  });
  await flushMicrotasks();

  assert.equal(harness.callsFor("source-populated")[1].abortEvents, 1);
  assert.deepEqual(page2Result, page2Snapshot);
  assert.deepEqual(page1State.skipped, page1Result.skipped);
  assert.deepEqual(
    page2Result.found.find((entry) => entry.source === "source-populated"),
    {
      source: "source-populated",
      results: [{ id: "p1-row-1", title: "Page 1" }],
      more: false,
    },
  );
  assert.deepEqual(
    page2Result.skipped.map((entry) => [entry.source, entry.reason]),
    [
      ["source-limit", "limit-reached"],
      ["source-offline", "offline"],
      ["source-populated", "timeout"],
    ],
  );
  assert.equal(
    "retryAt" in
      page2Result.skipped.find((entry) => entry.source === "source-populated"),
    false,
  );
});
