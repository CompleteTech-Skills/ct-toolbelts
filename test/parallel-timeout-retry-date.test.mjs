import assert from "node:assert/strict";
import test from "node:test";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";

const TIME_LIMIT_MS = 100;
const SOURCE_NAMES = ["alpha", "beta", "gamma", "delta"];

const LIMIT_MESSAGE = "Source rate limit reached.";
const TIMEOUT_MESSAGE = "Source search timed out.";

const DATE_ALPHA_1 = Date.UTC(2026, 11, 30, 12, 5, 0);
const DATE_BETA_1 = Date.UTC(2026, 11, 30, 12, 15, 0);
const DATE_GAMMA_LATE_1 = Date.UTC(2026, 11, 30, 12, 30, 0);

const DATE_ALPHA_2 = Date.UTC(2026, 11, 30, 13, 5, 0);
const DATE_BETA_2 = Date.UTC(2026, 11, 30, 13, 15, 0);
const DATE_GAMMA_LATE_2 = Date.UTC(2026, 11, 30, 13, 30, 0);

const DATE_ALPHA_LATE_3 = Date.UTC(2026, 11, 30, 14, 10, 0);
const DATE_BETA_3 = Date.UTC(2026, 11, 30, 14, 25, 0);

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(turns = 6) {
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
  };
}

function createQueuedSources(names) {
  const queues = new Map(names.map((name) => [name, []]));
  const calls = new Map(names.map((name) => [name, []]));

  const sources = names.map((name) => ({
    source: name,
    search(input, signal) {
      const queue = queues.get(name);
      assert.ok(queue.length > 0, `unexpected call to source ${name}`);
      const next = queue.shift();
      const record = { input, signal, abortEvents: 0 };
      signal?.addEventListener("abort", () => {
        record.abortEvents += 1;
      });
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

function makeHit(source, id) {
  return { source, id, name: `skill-${id}` };
}

function assertSkippedDatePresence(skipped, expectedBySource) {
  assert.equal(skipped.length, expectedBySource.length);
  for (let index = 0; index < expectedBySource.length; index += 1) {
    const actual = skipped[index];
    const expected = expectedBySource[index];
    assert.equal(actual.source, expected.source);
    assert.equal(actual.reason, expected.reason);
    assert.equal(actual.message, expected.message);
    if (expected.retryAt === undefined) {
      assert.equal(Object.hasOwn(actual, "retryAt"), false);
      assert.equal(actual.retryAt, undefined);
    } else {
      assert.equal(Object.hasOwn(actual, "retryAt"), true);
      assert.equal(actual.retryAt, expected.retryAt);
    }
  }
}

function assertResultShape(result, expectedFound, expectedSkipped) {
  assert.deepEqual(result.found, expectedFound);
  assertSkippedDatePresence(result.skipped, expectedSkipped);
  assert.deepEqual(result, {
    found: expectedFound,
    skipped: expectedSkipped,
  });
}

test("retry dates survive only on returned failures before and after late resolution", async () => {
  const pool = createQueuedSources(SOURCE_NAMES);
  const timer = createControlledTimer();
  const observed = [];

  const alpha = deferred();
  const beta = deferred();
  const gamma = deferred();
  const delta = deferred();

  pool.enqueue("alpha", () => alpha.promise);
  pool.enqueue("beta", () => beta.promise);
  pool.enqueue("gamma", () => gamma.promise);
  pool.enqueue("delta", () => delta.promise);

  const pending = searchAllSources(pool.sources, "query-1", {
    timeLimitMs: TIME_LIMIT_MS,
    startTimer: timer.startTimer,
    onSource(outcome) {
      observed.push(outcome);
    },
  });

  // Independently settle two different limited sources and one hit source.
  alpha.resolve({
    ok: false,
    kind: "limit-reached",
    message: "private alpha limit detail",
    retryAt: DATE_ALPHA_1,
  });
  await flushMicrotasks();

  beta.resolve({
    ok: false,
    kind: "limit-reached",
    message: "private beta limit detail",
    retryAt: DATE_BETA_1,
  });
  await flushMicrotasks();

  delta.resolve({
    ok: true,
    results: [makeHit("delta", "hit-1"), makeHit("delta", "hit-2")],
    more: false,
  });
  await flushMicrotasks();

  // Timeout fires while gamma is still pending.
  assert.equal(timer.timers.length, 1);
  assert.equal(timer.timers[0].ms, TIME_LIMIT_MS);
  assert.equal(timer.timers[0].cleared, 0);
  assert.equal(pool.callsFor("gamma")[0].signal.aborted, false);

  timer.fire(0);
  const result = await pending;

  assert.equal(timer.timers[0].cleared, 1);
  assert.equal(pool.callsFor("alpha")[0].signal.aborted, false);
  assert.equal(pool.callsFor("beta")[0].signal.aborted, false);
  assert.equal(pool.callsFor("gamma")[0].signal.aborted, true);
  assert.equal(pool.callsFor("gamma")[0].abortEvents, 1);
  assert.equal(pool.callsFor("delta")[0].signal.aborted, false);

  const expectedFound = [
    {
      source: "delta",
      results: [makeHit("delta", "hit-1"), makeHit("delta", "hit-2")],
      more: false,
    },
  ];
  const expectedSkipped = [
    {
      source: "alpha",
      reason: "limit-reached",
      message: LIMIT_MESSAGE,
      retryAt: DATE_ALPHA_1,
    },
    {
      source: "beta",
      reason: "limit-reached",
      message: LIMIT_MESSAGE,
      retryAt: DATE_BETA_1,
    },
    {
      source: "gamma",
      reason: "timeout",
      message: TIMEOUT_MESSAGE,
    },
  ];

  // Assert exact state before late resolution.
  assertResultShape(result, expectedFound, expectedSkipped);
  assert.equal(observed.length, 4);
  assert.equal(Object.hasOwn(observed[0], "retryAt"), true);
  assert.equal(observed[0].retryAt, DATE_ALPHA_1);
  assert.equal(Object.hasOwn(observed[1], "retryAt"), true);
  assert.equal(observed[1].retryAt, DATE_BETA_1);
  assert.equal(observed[2].status, "found");
  assert.equal(observed[2].source, "delta");
  assert.equal(observed[3].status, "skipped");
  assert.equal(observed[3].source, "gamma");
  assert.equal(observed[3].reason, "timeout");
  assert.equal(Object.hasOwn(observed[3], "retryAt"), false);

  const snapshot = structuredClone(result);
  const observedSnapshot = structuredClone(observed);

  // Late dated failure from the timed-out source must not alter the completed result.
  gamma.resolve({
    ok: false,
    kind: "limit-reached",
    message: "late gamma limit detail",
    retryAt: DATE_GAMMA_LATE_1,
  });
  await flushMicrotasks();

  assertResultShape(result, expectedFound, expectedSkipped);
  assert.deepEqual(result, snapshot);
  assert.deepEqual(observed, observedSnapshot);
});

test("exchanged completion order and a later query with swapped timeout keep retry dates accurate", async () => {
  const pool = createQueuedSources(SOURCE_NAMES);
  const timer = createControlledTimer();

  // First run: exchanged completion order (delta, beta, alpha), gamma times out.
  const alpha1 = deferred();
  const beta1 = deferred();
  const gamma1 = deferred();
  const delta1 = deferred();

  pool.enqueue("alpha", () => alpha1.promise);
  pool.enqueue("beta", () => beta1.promise);
  pool.enqueue("gamma", () => gamma1.promise);
  pool.enqueue("delta", () => delta1.promise);

  const firstPending = searchAllSources(pool.sources, "query-exchanged", {
    timeLimitMs: TIME_LIMIT_MS,
    startTimer: timer.startTimer,
  });

  delta1.resolve({
    ok: true,
    results: [makeHit("delta", "run1-hit")],
    more: true,
  });
  await flushMicrotasks();

  beta1.resolve({
    ok: false,
    kind: "limit-reached",
    message: "private beta limit run 1",
    retryAt: DATE_BETA_2,
  });
  await flushMicrotasks();

  alpha1.resolve({
    ok: false,
    kind: "limit-reached",
    message: "private alpha limit run 1",
    retryAt: DATE_ALPHA_2,
  });
  await flushMicrotasks();

  timer.fire(0);
  const firstResult = await firstPending;

  const expectedFirstFound = [
    {
      source: "delta",
      results: [makeHit("delta", "run1-hit")],
      more: true,
    },
  ];
  const expectedFirstSkipped = [
    {
      source: "alpha",
      reason: "limit-reached",
      message: LIMIT_MESSAGE,
      retryAt: DATE_ALPHA_2,
    },
    {
      source: "beta",
      reason: "limit-reached",
      message: LIMIT_MESSAGE,
      retryAt: DATE_BETA_2,
    },
    {
      source: "gamma",
      reason: "timeout",
      message: TIMEOUT_MESSAGE,
    },
  ];

  // Assert before late resolution of gamma1.
  assertResultShape(firstResult, expectedFirstFound, expectedFirstSkipped);
  const firstSnapshot = structuredClone(firstResult);

  gamma1.resolve({
    ok: false,
    kind: "limit-reached",
    message: "late gamma limit run 1",
    retryAt: DATE_GAMMA_LATE_2,
  });
  await flushMicrotasks();

  assertResultShape(firstResult, expectedFirstFound, expectedFirstSkipped);
  assert.deepEqual(firstResult, firstSnapshot);

  // Later query on the same source objects: former timeout (gamma) succeeds,
  // earlier limited source (alpha) times out before returning a dated failure.
  const alpha2 = deferred();
  const beta2 = deferred();
  const gamma2 = deferred();
  const delta2 = deferred();

  pool.enqueue("alpha", () => alpha2.promise);
  pool.enqueue("beta", () => beta2.promise);
  pool.enqueue("gamma", () => gamma2.promise);
  pool.enqueue("delta", () => delta2.promise);

  const secondPending = searchAllSources(pool.sources, "query-later", {
    timeLimitMs: TIME_LIMIT_MS,
    startTimer: timer.startTimer,
  });

  gamma2.resolve({
    ok: true,
    results: [makeHit("gamma", "run2-recovered")],
    more: false,
  });
  await flushMicrotasks();

  delta2.resolve({
    ok: true,
    results: [makeHit("delta", "run2-hit")],
    more: false,
  });
  await flushMicrotasks();

  beta2.resolve({
    ok: false,
    kind: "limit-reached",
    message: "private beta limit run 2",
    retryAt: DATE_BETA_3,
  });
  await flushMicrotasks();

  assert.equal(timer.timers.length, 2);
  assert.equal(timer.timers[1].ms, TIME_LIMIT_MS);
  assert.equal(timer.timers[1].cleared, 0);
  assert.equal(pool.callsFor("alpha")[1].signal.aborted, false);
  assert.equal(pool.callsFor("gamma")[1].signal.aborted, false);

  timer.fire(1);
  const secondResult = await secondPending;

  assert.equal(timer.timers[1].cleared, 1);
  assert.equal(pool.callsFor("alpha")[1].signal.aborted, true);
  assert.equal(pool.callsFor("alpha")[1].abortEvents, 1);
  assert.equal(pool.callsFor("beta")[1].signal.aborted, false);
  assert.equal(pool.callsFor("gamma")[1].signal.aborted, false);
  assert.equal(pool.callsFor("delta")[1].signal.aborted, false);

  const expectedSecondFound = [
    {
      source: "gamma",
      results: [makeHit("gamma", "run2-recovered")],
      more: false,
    },
    {
      source: "delta",
      results: [makeHit("delta", "run2-hit")],
      more: false,
    },
  ];
  const expectedSecondSkipped = [
    {
      source: "alpha",
      reason: "timeout",
      message: TIMEOUT_MESSAGE,
    },
    {
      source: "beta",
      reason: "limit-reached",
      message: LIMIT_MESSAGE,
      retryAt: DATE_BETA_3,
    },
  ];

  // Assert before late resolution of alpha2.
  assertResultShape(secondResult, expectedSecondFound, expectedSecondSkipped);
  assert.deepEqual(firstResult, firstSnapshot);

  const secondSnapshot = structuredClone(secondResult);

  alpha2.resolve({
    ok: false,
    kind: "limit-reached",
    message: "late alpha limit run 2",
    retryAt: DATE_ALPHA_LATE_3,
  });
  await flushMicrotasks();

  // Both completed responses stay stable after late resolution.
  assertResultShape(secondResult, expectedSecondFound, expectedSecondSkipped);
  assert.deepEqual(secondResult, secondSnapshot);
  assert.deepEqual(firstResult, firstSnapshot);
});

test("limit-reached failure without retryAt omits retryAt instead of inventing one", async () => {
  const pool = createQueuedSources(["no-date", "with-date", "hits"]);
  const timer = createControlledTimer();

  const noDate = deferred();
  const withDate = deferred();
  const hits = deferred();

  pool.enqueue("no-date", () => noDate.promise);
  pool.enqueue("with-date", () => withDate.promise);
  pool.enqueue("hits", () => hits.promise);

  const pending = searchAllSources(pool.sources, "query-missing-date", {
    timeLimitMs: TIME_LIMIT_MS,
    startTimer: timer.startTimer,
  });

  noDate.resolve({
    ok: false,
    kind: "limit-reached",
    message: "limited without retry date",
  });
  withDate.resolve({
    ok: false,
    kind: "limit-reached",
    message: "limited with retry date",
    retryAt: DATE_ALPHA_1,
  });
  hits.resolve({
    ok: true,
    results: [makeHit("hits", "only")],
    more: false,
  });

  const result = await pending;
  assert.equal(timer.timers.length, 1);
  assert.equal(timer.timers[0].cleared, 1);

  assertResultShape(
    result,
    [{ source: "hits", results: [makeHit("hits", "only")], more: false }],
    [
      {
        source: "no-date",
        reason: "limit-reached",
        message: LIMIT_MESSAGE,
      },
      {
        source: "with-date",
        reason: "limit-reached",
        message: LIMIT_MESSAGE,
        retryAt: DATE_ALPHA_1,
      },
    ],
  );
});
