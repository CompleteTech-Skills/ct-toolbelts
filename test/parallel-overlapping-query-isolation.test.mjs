import test from "node:test";
import assert from "node:assert/strict";
import {
  copyConnectorSearchInput,
  searchAllSources,
} from "../packages/core/src/parallel-search.ts";

const SOURCE_NAMES = ["alpha", "beta", "gamma", "delta"];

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
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

function controlledTimer(expectedMs) {
  let callback;
  let disposed = 0;
  let starts = 0;
  return {
    startTimer(next, ms) {
      assert.equal(ms, expectedMs);
      starts += 1;
      callback = next;
      return () => {
        disposed += 1;
      };
    },
    fire() {
      assert.equal(typeof callback, "function");
      callback();
    },
    get starts() {
      return starts;
    },
    get disposed() {
      return disposed;
    },
  };
}

function trackAbortListeners(controller) {
  const signal = controller.signal;
  let added = 0;
  let removed = 0;
  const add = signal.addEventListener.bind(signal);
  const remove = signal.removeEventListener.bind(signal);
  signal.addEventListener = (...args) => {
    if (args[0] === "abort") added += 1;
    return add(...args);
  };
  signal.removeEventListener = (...args) => {
    if (args[0] === "abort") removed += 1;
    return remove(...args);
  };
  return {
    get added() {
      return added;
    },
    get removed() {
      return removed;
    },
  };
}

function createSharedConnectors() {
  const calls = new Map();
  const sources = SOURCE_NAMES.map((name) => ({
    source: name,
    search(input, signal) {
      const key = `${input.text}::${name}`;
      assert.equal(calls.has(key), false, `duplicate call for ${key}`);
      const slot = {
        input,
        signal,
        deferred: deferred(),
      };
      calls.set(key, slot);
      return slot.deferred.promise;
    },
  }));
  return {
    sources,
    slot(queryText, name) {
      const found = calls.get(`${queryText}::${name}`);
      assert.ok(found, `missing call for ${queryText}::${name}`);
      return found;
    },
    get totalCalls() {
      return calls.size;
    },
  };
}

function assertStreamMatchesResult(stream, result) {
  const foundFromStream = stream
    .filter((item) => item.status === "found")
    .map(({ source, results, more }) => ({ source, results, more }))
    .sort(
      (a, b) => SOURCE_NAMES.indexOf(a.source) - SOURCE_NAMES.indexOf(b.source),
    );
  const skippedFromStream = stream
    .filter((item) => item.status === "skipped")
    .map(({ source, reason, message, retryAt }) => ({
      source,
      reason,
      message,
      ...(retryAt === undefined ? {} : { retryAt }),
    }))
    .sort(
      (a, b) => SOURCE_NAMES.indexOf(a.source) - SOURCE_NAMES.indexOf(b.source),
    );

  assert.equal(stream.length, result.found.length + result.skipped.length);
  assert.deepEqual(
    new Set(stream.map((item) => item.source)).size,
    stream.length,
  );
  assert.deepEqual(foundFromStream, result.found);
  assert.deepEqual(skippedFromStream, result.skipped);
}

await test("overlapping queries on the same four connectors isolate timeout, reverse late settlement, and onSource streams", async () => {
  const harness = createSharedConnectors();
  const queryOne = { text: "query-one" };
  const queryTwo = { text: "query-two" };
  const timerOne = controlledTimer(50);
  const timerTwo = controlledTimer(120);
  const streamOne = [];
  const streamTwo = [];
  let settledOne = false;
  let settledTwo = false;

  const promiseOne = searchAllSources(harness.sources, queryOne, {
    timeLimitMs: 50,
    startTimer: timerOne.startTimer,
    copyInput: copyConnectorSearchInput,
    onSource(outcome) {
      streamOne.push(structuredClone(outcome));
    },
  }).then((res) => {
    settledOne = true;
    return res;
  });

  const promiseTwo = searchAllSources(harness.sources, queryTwo, {
    timeLimitMs: 120,
    startTimer: timerTwo.startTimer,
    copyInput: copyConnectorSearchInput,
    onSource(outcome) {
      streamTwo.push(structuredClone(outcome));
    },
  }).then((res) => {
    settledTwo = true;
    return res;
  });

  assert.equal(harness.totalCalls, 8);
  assert.equal(timerOne.starts, 1);
  assert.equal(timerTwo.starts, 1);

  for (const name of SOURCE_NAMES) {
    const one = harness.slot(queryOne.text, name);
    const two = harness.slot(queryTwo.text, name);
    assert.notEqual(one.input, queryOne);
    assert.notEqual(two.input, queryTwo);
    assert.notEqual(one.input, two.input);
    assert.notEqual(one.signal, two.signal);
    assert.equal(one.signal.aborted, false);
    assert.equal(two.signal.aborted, false);
  }

  // Delta is slowest in the first query (remains pending past timerOne)
  // yet finishes first in the second query.
  harness.slot(queryTwo.text, "delta").deferred.resolve({
    ok: true,
    results: ["two-delta"],
    more: true,
  });
  harness.slot(queryOne.text, "alpha").deferred.resolve({
    ok: true,
    results: ["one-alpha"],
  });
  harness.slot(queryOne.text, "beta").deferred.resolve({
    ok: false,
    kind: "offline",
    message: "one-beta offline detail",
  });
  harness.slot(queryOne.text, "gamma").deferred.resolve({
    ok: false,
    kind: "sign-in-needed",
    message: "one-gamma auth detail",
  });
  harness.slot(queryTwo.text, "beta").deferred.resolve({
    ok: false,
    kind: "limit-reached",
    message: "two-beta limit detail",
    retryAt: 900,
  });

  await flushMicrotasks();
  assert.equal(settledOne, false);
  assert.equal(settledTwo, false);
  assert.equal(timerOne.disposed, 0);
  assert.equal(timerTwo.disposed, 0);
  assert.equal(streamTwo[0].source, "delta");
  assert.equal(streamTwo[0].status, "found");

  // Expire only the first query's timer while the second still has work.
  timerOne.fire();
  const resultOne = await promiseOne;
  assert.equal(settledOne, true);
  assert.equal(settledTwo, false);
  assert.equal(timerOne.disposed, 1);
  assert.equal(timerTwo.disposed, 0);

  assert.equal(harness.slot(queryOne.text, "alpha").signal.aborted, false);
  assert.equal(harness.slot(queryOne.text, "beta").signal.aborted, false);
  assert.equal(harness.slot(queryOne.text, "gamma").signal.aborted, false);
  assert.equal(harness.slot(queryOne.text, "delta").signal.aborted, true);
  for (const name of SOURCE_NAMES) {
    assert.equal(harness.slot(queryTwo.text, name).signal.aborted, false);
  }

  assert.deepEqual(resultOne, {
    found: [{ source: "alpha", results: ["one-alpha"], more: false }],
    skipped: [
      { source: "beta", reason: "offline", message: "Source is offline." },
      {
        source: "gamma",
        reason: "sign-in-needed",
        message: "Source requires sign-in.",
      },
      {
        source: "delta",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ],
  });
  assertStreamMatchesResult(streamOne, resultOne);
  assert.equal(streamOne[streamOne.length - 1].source, "delta");
  assert.equal(streamOne[streamOne.length - 1].reason, "timeout");

  const resultOneSnapshot = structuredClone(resultOne);
  const streamOneSnapshot = structuredClone(streamOne);

  // Resolve late promises in reverse order: first the timed-out delta of
  // query one, then query two's remaining pending sources (gamma, alpha).
  harness.slot(queryOne.text, "delta").deferred.resolve({
    ok: true,
    results: ["late-one-delta"],
  });
  harness.slot(queryTwo.text, "gamma").deferred.resolve({
    ok: false,
    kind: "bad-response",
    message: "two-gamma invalid payload",
  });
  harness.slot(queryTwo.text, "alpha").deferred.resolve({
    ok: true,
    results: ["two-alpha"],
  });

  const resultTwo = await promiseTwo;
  await flushMicrotasks();

  assert.equal(timerOne.disposed, 1);
  assert.equal(timerTwo.disposed, 1);
  for (const name of SOURCE_NAMES) {
    assert.equal(harness.slot(queryTwo.text, name).signal.aborted, false);
  }

  assert.deepEqual(resultTwo, {
    found: [
      { source: "alpha", results: ["two-alpha"], more: false },
      { source: "delta", results: ["two-delta"], more: true },
    ],
    skipped: [
      {
        source: "beta",
        reason: "limit-reached",
        message: "Source rate limit reached.",
        retryAt: 900,
      },
      {
        source: "gamma",
        reason: "bad-response",
        message: "Source returned an invalid response.",
      },
    ],
  });
  assertStreamMatchesResult(streamTwo, resultTwo);
  assert.deepEqual(resultOne, resultOneSnapshot);
  assert.deepEqual(streamOne, streamOneSnapshot);
  assert.equal(
    resultOne.skipped.find((s) => s.source === "beta").reason,
    "offline",
  );
  assert.equal(
    resultTwo.skipped.find((s) => s.source === "beta").reason,
    "limit-reached",
  );
  assert.equal(
    resultOne.skipped.find((s) => s.source === "gamma").reason,
    "sign-in-needed",
  );
  assert.equal(
    resultTwo.skipped.find((s) => s.source === "gamma").reason,
    "bad-response",
  );
});

await test("cancelling the first overlapping caller scopes aborts, cleanup, and progress callbacks to the first query", async () => {
  const harness = createSharedConnectors();
  const queryOne = { text: "cancel-first-one" };
  const queryTwo = { text: "cancel-first-two" };
  const callerOne = new AbortController();
  const callerTwo = new AbortController();
  const listenersOne = trackAbortListeners(callerOne);
  const listenersTwo = trackAbortListeners(callerTwo);
  const timerOne = controlledTimer(60);
  const timerTwo = controlledTimer(90);
  const streamOne = [];
  const streamTwo = [];
  const reasonOne = new Error("caller one stopped");

  const promiseOne = searchAllSources(harness.sources, queryOne, {
    timeLimitMs: 60,
    startTimer: timerOne.startTimer,
    signal: callerOne.signal,
    copyInput: copyConnectorSearchInput,
    onSource(outcome) {
      streamOne.push(structuredClone(outcome));
    },
  });

  const promiseTwo = searchAllSources(harness.sources, queryTwo, {
    timeLimitMs: 90,
    startTimer: timerTwo.startTimer,
    signal: callerTwo.signal,
    copyInput: copyConnectorSearchInput,
    onSource(outcome) {
      streamTwo.push(structuredClone(outcome));
    },
  });

  assert.equal(listenersOne.added, 1);
  assert.equal(listenersTwo.added, 1);

  harness.slot(queryOne.text, "alpha").deferred.resolve({
    ok: true,
    results: ["one-alpha"],
  });
  harness.slot(queryTwo.text, "delta").deferred.resolve({
    ok: true,
    results: ["two-delta"],
  });
  await flushMicrotasks();

  callerOne.abort(reasonOne);
  await assert.rejects(promiseOne, (error) => error === reasonOne);

  assert.equal(harness.slot(queryOne.text, "alpha").signal.aborted, false);
  for (const name of ["beta", "gamma", "delta"]) {
    assert.equal(harness.slot(queryOne.text, name).signal.aborted, true);
    assert.equal(harness.slot(queryOne.text, name).signal.reason, reasonOne);
  }
  for (const name of SOURCE_NAMES) {
    assert.equal(harness.slot(queryTwo.text, name).signal.aborted, false);
  }

  assert.equal(timerOne.disposed, 1);
  assert.equal(timerTwo.disposed, 0);
  assert.equal(listenersOne.removed, 1);
  assert.equal(listenersTwo.removed, 0);
  assert.deepEqual(streamOne, [
    { status: "found", source: "alpha", results: ["one-alpha"], more: false },
  ]);

  // Late settlements in reverse order on the cancelled query must not emit or leak.
  harness
    .slot(queryOne.text, "delta")
    .deferred.reject(new Error("late delta rejection"));
  harness.slot(queryOne.text, "gamma").deferred.resolve({
    ok: false,
    kind: "sign-in-needed",
    message: "late gamma",
  });
  harness.slot(queryOne.text, "beta").deferred.resolve({
    ok: true,
    results: ["late-one-beta"],
  });

  // Resolve the surviving second query in reverse order.
  harness.slot(queryTwo.text, "gamma").deferred.resolve({
    ok: false,
    kind: "not-installed",
    message: "two-gamma missing",
  });
  harness.slot(queryTwo.text, "beta").deferred.resolve({
    ok: false,
    kind: "offline",
    message: "two-beta offline",
  });
  harness.slot(queryTwo.text, "alpha").deferred.resolve({
    ok: true,
    results: ["two-alpha"],
  });

  const resultTwo = await promiseTwo;
  await flushMicrotasks();

  assert.equal(timerOne.disposed, 1);
  assert.equal(timerTwo.disposed, 1);
  assert.equal(listenersTwo.removed, 1);
  assert.deepEqual(streamOne, [
    { status: "found", source: "alpha", results: ["one-alpha"], more: false },
  ]);
  assert.deepEqual(resultTwo, {
    found: [
      { source: "alpha", results: ["two-alpha"], more: false },
      { source: "delta", results: ["two-delta"], more: false },
    ],
    skipped: [
      { source: "beta", reason: "offline", message: "Source is offline." },
      {
        source: "gamma",
        reason: "not-installed",
        message: "Source is not installed.",
      },
    ],
  });
  assertStreamMatchesResult(streamTwo, resultTwo);

  callerTwo.abort(new Error("after query two finished"));
  assert.equal(timerTwo.disposed, 1);
  assert.equal(listenersTwo.removed, 1);
});

await test("cancelling the second overlapping caller leaves the first query's timeout, cleanup, and progress callbacks intact", async () => {
  const harness = createSharedConnectors();
  const queryOne = { text: "cancel-second-one" };
  const queryTwo = { text: "cancel-second-two" };
  const callerOne = new AbortController();
  const callerTwo = new AbortController();
  const listenersOne = trackAbortListeners(callerOne);
  const listenersTwo = trackAbortListeners(callerTwo);
  const timerOne = controlledTimer(40);
  const timerTwo = controlledTimer(100);
  const streamOne = [];
  const streamTwo = [];
  const reasonTwo = new Error("caller two stopped");

  const promiseOne = searchAllSources(harness.sources, queryOne, {
    timeLimitMs: 40,
    startTimer: timerOne.startTimer,
    signal: callerOne.signal,
    copyInput: copyConnectorSearchInput,
    onSource(outcome) {
      streamOne.push(structuredClone(outcome));
    },
  });

  const promiseTwo = searchAllSources(harness.sources, queryTwo, {
    timeLimitMs: 100,
    startTimer: timerTwo.startTimer,
    signal: callerTwo.signal,
    copyInput: copyConnectorSearchInput,
    onSource(outcome) {
      streamTwo.push(structuredClone(outcome));
    },
  });

  harness.slot(queryOne.text, "alpha").deferred.resolve({
    ok: true,
    results: ["one-alpha"],
  });
  harness.slot(queryOne.text, "gamma").deferred.resolve({
    ok: false,
    kind: "limit-reached",
    message: "one-gamma limited",
    retryAt: 321,
  });
  harness.slot(queryTwo.text, "gamma").deferred.resolve({
    ok: false,
    kind: "offline",
    message: "two-gamma offline",
  });
  await flushMicrotasks();

  callerTwo.abort(reasonTwo);
  await assert.rejects(promiseTwo, (error) => error === reasonTwo);

  assert.equal(harness.slot(queryTwo.text, "gamma").signal.aborted, false);
  for (const name of ["alpha", "beta", "delta"]) {
    assert.equal(harness.slot(queryTwo.text, name).signal.aborted, true);
    assert.equal(harness.slot(queryTwo.text, name).signal.reason, reasonTwo);
  }
  for (const name of SOURCE_NAMES) {
    assert.equal(harness.slot(queryOne.text, name).signal.aborted, false);
  }

  assert.equal(timerOne.disposed, 0);
  assert.equal(timerTwo.disposed, 1);
  assert.equal(listenersOne.removed, 0);
  assert.equal(listenersTwo.removed, 1);
  assert.deepEqual(streamTwo, [
    {
      status: "skipped",
      source: "gamma",
      reason: "offline",
      message: "Source is offline.",
    },
  ]);

  // Expire query one while beta and delta are still pending.
  timerOne.fire();
  const resultOne = await promiseOne;

  assert.equal(harness.slot(queryOne.text, "alpha").signal.aborted, false);
  assert.equal(harness.slot(queryOne.text, "gamma").signal.aborted, false);
  assert.equal(harness.slot(queryOne.text, "beta").signal.aborted, true);
  assert.equal(harness.slot(queryOne.text, "delta").signal.aborted, true);
  assert.equal(timerOne.disposed, 1);
  assert.equal(listenersOne.removed, 1);

  assert.deepEqual(resultOne, {
    found: [{ source: "alpha", results: ["one-alpha"], more: false }],
    skipped: [
      {
        source: "beta",
        reason: "timeout",
        message: "Source search timed out.",
      },
      {
        source: "gamma",
        reason: "limit-reached",
        message: "Source rate limit reached.",
        retryAt: 321,
      },
      {
        source: "delta",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ],
  });
  assertStreamMatchesResult(streamOne, resultOne);

  const resultOneSnapshot = structuredClone(resultOne);
  const streamOneSnapshot = structuredClone(streamOne);
  const streamTwoSnapshot = structuredClone(streamTwo);

  // Resolve late promises from both queries in reverse order and abort callerOne after timeout.
  harness
    .slot(queryOne.text, "delta")
    .deferred.reject(new Error("late one delta error"));
  harness.slot(queryOne.text, "beta").deferred.resolve({
    ok: true,
    results: ["late-one-beta"],
  });
  harness.slot(queryTwo.text, "delta").deferred.resolve({
    ok: true,
    results: ["late-two-delta"],
  });
  harness
    .slot(queryTwo.text, "beta")
    .deferred.reject(new Error("late two beta error"));
  harness.slot(queryTwo.text, "alpha").deferred.resolve({
    ok: true,
    results: ["late-two-alpha"],
  });
  callerOne.abort(new Error("after query one timed out"));

  await flushMicrotasks();
  assert.equal(timerOne.disposed, 1);
  assert.equal(timerTwo.disposed, 1);
  assert.deepEqual(resultOne, resultOneSnapshot);
  assert.deepEqual(streamOne, streamOneSnapshot);
  assert.deepEqual(streamTwo, streamTwoSnapshot);
});
