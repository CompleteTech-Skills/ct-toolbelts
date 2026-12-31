import assert from "node:assert/strict";
import test from "node:test";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";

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
    fire(index) {
      const entry = timers[index];
      assert.ok(entry, `expected timer at index ${index}`);
      entry.fired += 1;
      entry.callback();
    },
  };
}

function trackAbortController() {
  const controller = new AbortController();
  let added = 0;
  let removed = 0;
  const add = controller.signal.addEventListener.bind(controller.signal);
  const remove = controller.signal.removeEventListener.bind(controller.signal);
  controller.signal.addEventListener = (...args) => {
    if (args[0] === "abort") added += 1;
    return add(...args);
  };
  controller.signal.removeEventListener = (...args) => {
    if (args[0] === "abort") removed += 1;
    return remove(...args);
  };
  return {
    controller,
    get added() {
      return added;
    },
    get removed() {
      return removed;
    },
  };
}

function createSources(names) {
  const pending = new Map();
  const calls = new Map(names.map((name) => [name, []]));

  const sources = names.map((name) => ({
    source: name,
    search(input, signal) {
      const slot = deferred();
      const record = { input, signal, abortEvents: 0, slot };
      signal?.addEventListener("abort", () => {
        record.abortEvents += 1;
      });
      calls.get(name).push(record);
      pending.set(`${name}:${input}`, slot);
      return slot.promise;
    },
  }));

  return {
    sources,
    callFor(name, index) {
      return calls.get(name)[index];
    },
  };
}

await test("completing the first query after replacing options.signal removes only the original listener and keeps the second query cancellable", async () => {
  const pool = createSources(["alpha", "beta", "gamma"]);
  const timer = createControlledTimer();
  const first = trackAbortController();
  const second = trackAbortController();
  const options = {
    timeLimitMs: 100,
    startTimer: timer.startTimer,
    signal: first.controller.signal,
  };

  const query1 = searchAllSources(pool.sources, "q1", options);
  options.signal = second.controller.signal;
  const query2 = searchAllSources(pool.sources, "q2", options);

  assert.equal(first.added, 1);
  assert.equal(second.added, 1);

  // Resolve first query out of order with one skipped source.
  pool.callFor("gamma", 0).slot.resolve({ ok: true, results: ["g1"] });
  pool
    .callFor("beta", 0)
    .slot.resolve({ ok: false, kind: "offline", message: "down" });
  pool.callFor("alpha", 0).slot.resolve({ ok: true, results: ["a1"] });

  const result1 = await query1;
  assert.deepEqual(result1, {
    found: [
      { source: "alpha", results: ["a1"], more: false },
      { source: "gamma", results: ["g1"], more: false },
    ],
    skipped: [
      {
        source: "beta",
        reason: "offline",
        message: "Source is offline.",
      },
    ],
  });
  assert.equal(timer.timers[0].cleared, 1);
  assert.equal(first.removed, 1);
  assert.equal(second.removed, 0);

  // Resolve one source of query 2, leave the other two pending.
  pool.callFor("alpha", 1).slot.resolve({ ok: true, results: ["a2"] });
  await flushMicrotasks();

  const reason1 = new Error("late abort on first");
  const reason2 = new Error("cancel second");
  first.controller.abort(reason1);
  second.controller.abort(reason2);

  await assert.rejects(query2, (error) => error === reason2);
  assert.equal(pool.callFor("alpha", 1).signal.aborted, false);
  assert.equal(pool.callFor("beta", 1).signal.aborted, true);
  assert.equal(pool.callFor("beta", 1).signal.reason, reason2);
  assert.equal(pool.callFor("gamma", 1).signal.aborted, true);
  assert.equal(pool.callFor("gamma", 1).signal.reason, reason2);
  assert.equal(timer.timers[1].cleared, 1);
  assert.equal(second.removed, 1);
});

await test("aborting the original controller after replacing options.signal rejects only the first query with its exact reason", async () => {
  const pool = createSources(["first", "second", "third"]);
  const timer = createControlledTimer();
  const original = trackAbortController();
  const replacement = trackAbortController();
  const options = {
    timeLimitMs: 120,
    startTimer: timer.startTimer,
    signal: original.controller.signal,
  };

  const query1 = searchAllSources(pool.sources, "q1", options);
  options.signal = replacement.controller.signal;
  const query2 = searchAllSources(pool.sources, "q2", options);

  pool.callFor("first", 0).slot.resolve({ ok: true, results: ["f1"] });
  await flushMicrotasks();

  const originalReason = new Error("stop original query");
  original.controller.abort(originalReason);

  await assert.rejects(query1, (error) => error === originalReason);
  assert.equal(pool.callFor("first", 0).signal.aborted, false);
  assert.equal(pool.callFor("second", 0).signal.aborted, true);
  assert.equal(pool.callFor("second", 0).signal.reason, originalReason);
  assert.equal(pool.callFor("third", 0).signal.aborted, true);
  assert.equal(pool.callFor("third", 0).signal.reason, originalReason);
  assert.equal(timer.timers[0].cleared, 1);
  assert.equal(original.removed, 1);
  assert.equal(replacement.removed, 0);

  // Query 2 must be completely unaffected and resolve in declaration order.
  assert.equal(pool.callFor("first", 1).signal.aborted, false);
  assert.equal(pool.callFor("second", 1).signal.aborted, false);
  assert.equal(pool.callFor("third", 1).signal.aborted, false);

  pool.callFor("third", 1).slot.resolve({ ok: true, results: ["t2"] });
  pool
    .callFor("second", 1)
    .slot.resolve({ ok: false, kind: "limit-reached", message: "quota" });
  pool.callFor("first", 1).slot.resolve({ ok: true, results: ["f2"] });

  const result2 = await query2;
  assert.deepEqual(result2, {
    found: [
      { source: "first", results: ["f2"], more: false },
      { source: "third", results: ["t2"], more: false },
    ],
    skipped: [
      {
        source: "second",
        reason: "limit-reached",
        message: "Source rate limit reached.",
      },
    ],
  });
  assert.equal(timer.timers[1].cleared, 1);
  assert.equal(replacement.removed, 1);
});

await test("expiring the first query after replacing options.signal cleans up the original listener and leaves the second query running", async () => {
  const pool = createSources(["fast", "slow", "stalled"]);
  const timer = createControlledTimer();
  const original = trackAbortController();
  const replacement = trackAbortController();
  const options = {
    timeLimitMs: 50,
    startTimer: timer.startTimer,
    signal: original.controller.signal,
  };

  const query1 = searchAllSources(pool.sources, "q1", options);
  options.signal = replacement.controller.signal;
  const query2 = searchAllSources(pool.sources, "q2", options);

  pool.callFor("fast", 0).slot.resolve({ ok: true, results: ["fast-1"] });
  await flushMicrotasks();

  timer.fire(0);
  const result1 = await query1;
  assert.deepEqual(result1, {
    found: [{ source: "fast", results: ["fast-1"], more: false }],
    skipped: [
      {
        source: "slow",
        reason: "timeout",
        message: "Source search timed out.",
      },
      {
        source: "stalled",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ],
  });
  assert.equal(pool.callFor("fast", 0).signal.aborted, false);
  assert.equal(pool.callFor("slow", 0).signal.aborted, true);
  assert.equal(pool.callFor("stalled", 0).signal.aborted, true);
  assert.equal(timer.timers[0].cleared, 1);
  assert.equal(original.removed, 1);
  assert.equal(replacement.removed, 0);

  // Late abort on original controller must not affect query 2.
  original.controller.abort(new Error("late original abort"));
  assert.equal(pool.callFor("fast", 1).signal.aborted, false);
  assert.equal(pool.callFor("slow", 1).signal.aborted, false);
  assert.equal(pool.callFor("stalled", 1).signal.aborted, false);

  pool.callFor("slow", 1).slot.resolve({ ok: true, results: ["slow-2"] });
  pool
    .callFor("stalled", 1)
    .slot.resolve({ ok: false, kind: "sign-in-needed", message: "login" });
  pool.callFor("fast", 1).slot.resolve({ ok: true, results: ["fast-2"] });

  const result2 = await query2;
  assert.deepEqual(result2, {
    found: [
      { source: "fast", results: ["fast-2"], more: false },
      { source: "slow", results: ["slow-2"], more: false },
    ],
    skipped: [
      {
        source: "stalled",
        reason: "sign-in-needed",
        message: "Source requires sign-in.",
      },
    ],
  });
  assert.equal(timer.timers[1].cleared, 1);
  assert.equal(replacement.removed, 1);
});

await test("aborting the replacement controller cancels only the second query while the first completes with ordered results", async () => {
  const pool = createSources(["one", "two", "three"]);
  const timer = createControlledTimer();
  const original = trackAbortController();
  const replacement = trackAbortController();
  const options = {
    timeLimitMs: 80,
    startTimer: timer.startTimer,
    signal: original.controller.signal,
  };

  const query1 = searchAllSources(pool.sources, "q1", options);
  options.signal = replacement.controller.signal;
  const query2 = searchAllSources(pool.sources, "q2", options);

  pool.callFor("one", 1).slot.resolve({ ok: true, results: ["one-2"] });
  await flushMicrotasks();

  const replacementReason = new Error("stop replacement query");
  replacement.controller.abort(replacementReason);

  await assert.rejects(query2, (error) => error === replacementReason);
  assert.equal(pool.callFor("one", 1).signal.aborted, false);
  assert.equal(pool.callFor("two", 1).signal.aborted, true);
  assert.equal(pool.callFor("two", 1).signal.reason, replacementReason);
  assert.equal(pool.callFor("three", 1).signal.aborted, true);
  assert.equal(pool.callFor("three", 1).signal.reason, replacementReason);
  assert.equal(timer.timers[1].cleared, 1);
  assert.equal(replacement.removed, 1);
  assert.equal(original.removed, 0);

  pool.callFor("three", 0).slot.resolve({ ok: true, results: ["three-1"] });
  pool
    .callFor("two", 0)
    .slot.resolve({ ok: false, kind: "not-installed", message: "missing" });
  pool.callFor("one", 0).slot.resolve({ ok: true, results: ["one-1"] });

  const result1 = await query1;
  assert.deepEqual(result1, {
    found: [
      { source: "one", results: ["one-1"], more: false },
      { source: "three", results: ["three-1"], more: false },
    ],
    skipped: [
      {
        source: "two",
        reason: "not-installed",
        message: "Source is not installed.",
      },
    ],
  });
  assert.equal(timer.timers[0].cleared, 1);
  assert.equal(original.removed, 1);
});

await test("replacing options.signal during source setup does not rebind cancellation", async () => {
  const timer = createControlledTimer();
  const original = trackAbortController();
  const replacement = trackAbortController();
  const replacementReason = new Error("replacement already aborted");
  replacement.controller.abort(replacementReason);

  const options = {
    timeLimitMs: 80,
    startTimer: timer.startTimer,
    signal: original.controller.signal,
  };

  let capturedSignal;
  const sources = [
    {
      source: "mutator",
      search(_input, signal) {
        capturedSignal = signal;
        options.signal = replacement.controller.signal;
        return deferred().promise;
      },
    },
  ];

  const query = searchAllSources(sources, "q", options);
  assert.equal(original.added, 1);
  assert.equal(replacement.added, 0);
  assert.equal(capturedSignal.aborted, false);

  const originalReason = new Error("cancel original");
  original.controller.abort(originalReason);
  await assert.rejects(query, (error) => error === originalReason);
  assert.equal(capturedSignal.aborted, true);
  assert.equal(capturedSignal.reason, originalReason);
  assert.equal(original.removed, 1);
  assert.equal(replacement.removed, 0);
});
