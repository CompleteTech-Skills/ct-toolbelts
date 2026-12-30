import test from "node:test";
import assert from "node:assert/strict";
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

function manualTimer() {
  const timers = [];
  return {
    timers,
    startTimer(callback, ms) {
      const entry = { callback, ms, cleared: 0 };
      timers.push(entry);
      return () => {
        entry.cleared += 1;
      };
    },
    get clearedCount() {
      return timers.reduce((sum, entry) => sum + entry.cleared, 0);
    },
    fire(index) {
      const entry = timers[index];
      assert.ok(entry, `missing timer at index ${index}`);
      entry.callback();
    },
  };
}

function createScriptedSources(names) {
  const queues = new Map(names.map((name) => [name, []]));
  const calls = new Map(names.map((name) => [name, []]));
  const sources = names.map((name) => ({
    source: name,
    search(input, signal) {
      const queue = queues.get(name);
      assert.ok(queue.length > 0, `unexpected call to source ${name}`);
      const script = queue.shift();
      calls.get(name).push({ input, signal, receiver: this });
      return script(input, signal);
    },
  }));
  return {
    sources,
    enqueue(name, script) {
      queues.get(name).push(script);
    },
    callsFor(name) {
      return calls.get(name);
    },
  };
}

function okRow(source, query, more) {
  const entry = {
    ok: true,
    results: [{ id: `${source}-${query}` }],
  };
  if (more !== undefined) entry.more = more;
  return entry;
}

function expectedFound(source, query, more = false) {
  return {
    source,
    results: [{ id: `${source}-${query}` }],
    more,
  };
}

test("four reused sources alternate timeout, offline, bad-response, and error with recovery and stable earlier results", async () => {
  const names = ["alpha", "beta", "gamma", "delta"];
  const fixture = createScriptedSources(names);
  const { sources } = fixture;
  const timer = manualTimer();

  const history = [];
  const record = (result) => {
    history.push({ result, snapshot: structuredClone(result) });
  };
  const assertHistoryStable = () => {
    for (const { result, snapshot } of history) {
      assert.deepEqual(result, snapshot);
    }
  };

  // Query 1: alpha times out; beta, gamma, delta succeed.
  const q1Alpha = deferred();
  const q1Beta = deferred();
  const q1Gamma = deferred();
  const q1Delta = deferred();
  fixture.enqueue("alpha", () => q1Alpha.promise);
  fixture.enqueue("beta", () => q1Beta.promise);
  fixture.enqueue("gamma", () => q1Gamma.promise);
  fixture.enqueue("delta", () => q1Delta.promise);

  const q1Promise = searchAllSources(sources, "q1", {
    timeLimitMs: 100,
    startTimer: timer.startTimer,
  });
  q1Delta.resolve(okRow("delta", "q1", true));
  q1Beta.resolve(okRow("beta", "q1", false));
  q1Gamma.resolve(okRow("gamma", "q1"));
  await Promise.resolve();
  assert.equal(timer.timers.length, 1);
  assert.equal(timer.timers[0].ms, 100);
  timer.fire(0);

  const q1Result = await q1Promise;
  record(q1Result);
  assert.equal(timer.clearedCount, 1);
  assert.equal(fixture.callsFor("alpha")[0].signal.aborted, true);
  assert.equal(fixture.callsFor("beta")[0].signal.aborted, false);
  assert.equal(fixture.callsFor("gamma")[0].signal.aborted, false);
  assert.equal(fixture.callsFor("delta")[0].signal.aborted, false);
  assert.deepEqual(q1Result, {
    found: [
      expectedFound("beta", "q1", false),
      expectedFound("gamma", "q1", false),
      expectedFound("delta", "q1", true),
    ],
    skipped: [
      {
        source: "alpha",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ],
  });

  // Query 2 (healthy recovery): resolve the delayed q1 alpha request while q2 is in flight.
  const q2Pending = new Map(names.map((name) => [name, deferred()]));
  for (const name of names) {
    fixture.enqueue(name, () => q2Pending.get(name).promise);
  }
  const q2Promise = searchAllSources(sources, "q2", {
    timeLimitMs: 120,
    startTimer: timer.startTimer,
  });

  assert.equal(fixture.callsFor("alpha")[1].signal.aborted, false);
  q1Alpha.resolve(okRow("alpha", "stale-q1", true));
  await new Promise((resolve) => setImmediate(resolve));
  assertHistoryStable();

  // Resolve out of order to verify source ordering and continuation flags.
  q2Pending.get("delta").resolve(okRow("delta", "q2", false));
  q2Pending.get("gamma").resolve(okRow("gamma", "q2", true));
  q2Pending.get("alpha").resolve(okRow("alpha", "q2", true));
  q2Pending.get("beta").resolve(okRow("beta", "q2"));

  const q2Result = await q2Promise;
  record(q2Result);
  assert.equal(timer.clearedCount, 2);
  assert.deepEqual(q2Result, {
    found: [
      expectedFound("alpha", "q2", true),
      expectedFound("beta", "q2", false),
      expectedFound("gamma", "q2", true),
      expectedFound("delta", "q2", false),
    ],
    skipped: [],
  });
  assertHistoryStable();

  // Query 3: beta reports offline with a private message that must not leak.
  fixture.enqueue("alpha", () => Promise.resolve(okRow("alpha", "q3", false)));
  fixture.enqueue("beta", () =>
    Promise.resolve({
      ok: false,
      kind: "offline",
      message: "internal offline detail",
    }),
  );
  fixture.enqueue("gamma", () => Promise.resolve(okRow("gamma", "q3", true)));
  fixture.enqueue("delta", () => Promise.resolve(okRow("delta", "q3", true)));

  const q3Result = await searchAllSources(sources, "q3", {
    timeLimitMs: 100,
    startTimer: timer.startTimer,
  });
  record(q3Result);
  assert.equal(timer.clearedCount, 3);
  assert.deepEqual(q3Result, {
    found: [
      expectedFound("alpha", "q3", false),
      expectedFound("gamma", "q3", true),
      expectedFound("delta", "q3", true),
    ],
    skipped: [
      {
        source: "beta",
        reason: "offline",
        message: "Source is offline.",
      },
    ],
  });
  assertHistoryStable();

  // Query 4: gamma returns an invalid answer.
  fixture.enqueue("alpha", () => Promise.resolve(okRow("alpha", "q4", true)));
  fixture.enqueue("beta", () => Promise.resolve(okRow("beta", "q4", true)));
  fixture.enqueue("gamma", () =>
    Promise.resolve({ ok: true, results: "not-an-array", more: true }),
  );
  fixture.enqueue("delta", () => Promise.resolve(okRow("delta", "q4", false)));

  const q4Result = await searchAllSources(sources, "q4", {
    timeLimitMs: 100,
    startTimer: timer.startTimer,
  });
  record(q4Result);
  assert.equal(timer.clearedCount, 4);
  assert.deepEqual(q4Result, {
    found: [
      expectedFound("alpha", "q4", true),
      expectedFound("beta", "q4", true),
      expectedFound("delta", "q4", false),
    ],
    skipped: [
      {
        source: "gamma",
        reason: "bad-response",
        message: "Source returned an invalid response.",
      },
    ],
  });
  assertHistoryStable();

  // Query 5: delta throws synchronously.
  fixture.enqueue("alpha", () => Promise.resolve(okRow("alpha", "q5", false)));
  fixture.enqueue("beta", () => Promise.resolve(okRow("beta", "q5", true)));
  fixture.enqueue("gamma", () => Promise.resolve(okRow("gamma", "q5")));
  fixture.enqueue("delta", () => {
    throw new Error("private delta exception");
  });

  const q5Result = await searchAllSources(sources, "q5", {
    timeLimitMs: 100,
    startTimer: timer.startTimer,
  });
  record(q5Result);
  assert.equal(timer.clearedCount, 5);
  assert.deepEqual(q5Result, {
    found: [
      expectedFound("alpha", "q5", false),
      expectedFound("beta", "q5", true),
      expectedFound("gamma", "q5", false),
    ],
    skipped: [
      {
        source: "delta",
        reason: "error",
        message: "Source search failed.",
      },
    ],
  });
  assertHistoryStable();

  // Query 6 (final healthy recovery): all four sources succeed in source order.
  const q6Pending = new Map(names.map((name) => [name, deferred()]));
  for (const name of names) {
    fixture.enqueue(name, () => q6Pending.get(name).promise);
  }
  const q6Promise = searchAllSources(sources, "q6", {
    timeLimitMs: 150,
    startTimer: timer.startTimer,
  });
  q6Pending.get("beta").resolve(okRow("beta", "q6", true));
  q6Pending.get("delta").resolve({ ok: true, results: [], more: false });
  q6Pending.get("alpha").resolve(okRow("alpha", "q6", false));
  q6Pending.get("gamma").resolve(okRow("gamma", "q6", true));

  const q6Result = await q6Promise;
  record(q6Result);
  assert.equal(timer.timers.length, 6);
  assert.equal(timer.clearedCount, 6);
  assert.deepEqual(q6Result, {
    found: [
      expectedFound("alpha", "q6", false),
      expectedFound("beta", "q6", true),
      expectedFound("gamma", "q6", true),
      { source: "delta", results: [], more: false },
    ],
    skipped: [],
  });
  assertHistoryStable();

  // Verify the exact same source objects were reused across every query.
  for (const [index, name] of names.entries()) {
    const sourceCalls = fixture.callsFor(name);
    assert.equal(sourceCalls.length, 6);
    for (const call of sourceCalls) {
      assert.equal(call.receiver, sources[index]);
    }
  }
});

test("late rejection from a timed-out query does not affect the next healthy search", async () => {
  const names = ["alpha", "beta", "gamma", "delta"];
  const fixture = createScriptedSources(names);
  const { sources } = fixture;
  const timer = manualTimer();

  const delayedGamma = deferred();
  fixture.enqueue("alpha", () => Promise.resolve(okRow("alpha", "first")));
  fixture.enqueue("beta", () => Promise.resolve(okRow("beta", "first")));
  fixture.enqueue("gamma", () => delayedGamma.promise);
  fixture.enqueue("delta", () => Promise.resolve(okRow("delta", "first")));

  const firstPromise = searchAllSources(sources, "first", {
    timeLimitMs: 50,
    startTimer: timer.startTimer,
  });
  await Promise.resolve();
  timer.fire(0);

  const firstResult = await firstPromise;
  const firstSnapshot = structuredClone(firstResult);
  assert.deepEqual(firstResult.skipped, [
    {
      source: "gamma",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);

  const secondPending = new Map(names.map((name) => [name, deferred()]));
  for (const name of names) {
    fixture.enqueue(name, () => secondPending.get(name).promise);
  }
  const secondPromise = searchAllSources(sources, "second", {
    timeLimitMs: 50,
    startTimer: timer.startTimer,
  });

  // Reject the stale timed-out request while the healthy search is active.
  delayedGamma.reject(new Error("late failure must be ignored"));
  await new Promise((resolve) => setImmediate(resolve));

  secondPending.get("gamma").resolve(okRow("gamma", "second", true));
  secondPending.get("alpha").resolve(okRow("alpha", "second", false));
  secondPending.get("delta").resolve(okRow("delta", "second", true));
  secondPending.get("beta").resolve(okRow("beta", "second", false));

  const secondResult = await secondPromise;
  assert.deepEqual(secondResult, {
    found: [
      expectedFound("alpha", "second", false),
      expectedFound("beta", "second", false),
      expectedFound("gamma", "second", true),
      expectedFound("delta", "second", true),
    ],
    skipped: [],
  });
  assert.deepEqual(firstResult, firstSnapshot);
  assert.equal(timer.clearedCount, 2);
});
