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

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

function createManualTimer() {
  let entry;
  let cleared = 0;

  const startTimer = (callback, ms) => {
    entry = { callback, ms, active: true };
    return () => {
      if (entry && entry.active) {
        entry.active = false;
        cleared += 1;
      }
    };
  };

  const trigger = () => {
    if (!entry || !entry.active) return;
    entry.active = false;
    entry.callback();
  };

  return {
    startTimer,
    trigger,
    activeCount: () => (entry?.active ? 1 : 0),
    clearedCount: () => cleared,
  };
}

function createTrackedController() {
  const controller = new AbortController();
  const { signal } = controller;
  let activeListeners = 0;
  let added = 0;
  let removed = 0;

  const origAdd = signal.addEventListener.bind(signal);
  const origRemove = signal.removeEventListener.bind(signal);

  signal.addEventListener = (type, listener, options) => {
    if (type === "abort") {
      activeListeners += 1;
      added += 1;
    }
    return origAdd(type, listener, options);
  };
  signal.removeEventListener = (type, listener, options) => {
    if (type === "abort" && activeListeners > 0) {
      activeListeners -= 1;
      removed += 1;
    }
    return origRemove(type, listener, options);
  };

  return {
    controller,
    signal,
    addedCount: () => added,
    removedCount: () => removed,
    activeListeners: () => activeListeners,
  };
}

for (const throwAfter of [false, true]) {
  const mode = throwAfter ? "throws afterwards" : "returns normally";

  test(`deadline expiry during middle copy (${mode}) prevents dispatch and preserves outcomes`, async () => {
    const timer = createManualTimer();
    const tracked = createTrackedController();
    const inFlight = deferred();
    const searchCalls = [];
    const copyOrder = [];
    const events = [];
    const signals = {};
    const names = ["first", "second", "third", "fourth"];

    const sources = [
      {
        source: "first",
        search() {
          searchCalls.push("first");
          throw new Error("sync failure in first");
        },
      },
      {
        source: "second",
        search(_input, signal) {
          searchCalls.push("second");
          signals.second = signal;
          return inFlight.promise;
        },
      },
      {
        source: "third",
        search() {
          searchCalls.push("third");
          return Promise.resolve({ ok: true, results: ["should-not-run"] });
        },
      },
      {
        source: "fourth",
        search() {
          searchCalls.push("fourth");
          return Promise.resolve({ ok: true, results: ["should-not-run"] });
        },
      },
    ];

    const resultPromise = searchAllSources(
      sources,
      { text: "query" },
      {
        timeLimitMs: 100,
        startTimer: timer.startTimer,
        signal: tracked.signal,
        onSource(outcome) {
          events.push(outcome);
        },
        copyInput(input) {
          const index = copyOrder.length;
          copyOrder.push(names[index]);
          if (index === 2) {
            timer.trigger();
            if (throwAfter) {
              throw new Error("copy failed after deadline expiry");
            }
          }
          return { text: input.text };
        },
      },
    );

    const result = await resultPromise;

    assert.deepEqual(copyOrder, ["first", "second", "third"]);
    assert.deepEqual(searchCalls, ["first", "second"]);
    assert.equal(signals.second.aborted, true);
    assert.equal(timer.activeCount(), 0);
    assert.equal(tracked.addedCount(), 1);
    assert.equal(tracked.activeListeners(), 0);
    assert.equal(tracked.removedCount(), 1);

    const expectedSkipped = [
      {
        source: "first",
        reason: "error",
        message: "Source search failed.",
      },
      {
        source: "second",
        reason: "timeout",
        message: "Source search timed out.",
      },
      {
        source: "third",
        reason: "timeout",
        message: "Source search timed out.",
      },
      {
        source: "fourth",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ];

    assert.deepEqual(result, { found: [], skipped: expectedSkipped });
    assert.deepEqual(
      events,
      expectedSkipped.map((item) => ({ status: "skipped", ...item })),
    );

    if (throwAfter) {
      inFlight.reject(new Error("late rejection after expiry"));
    } else {
      inFlight.resolve({ ok: true, results: ["late answer after expiry"] });
    }
    await flush();

    assert.equal(events.length, 4);
    assert.deepEqual(result, { found: [], skipped: expectedSkipped });
  });

  test(`caller abort during middle copy (${mode}) prevents dispatch and rejects with caller reason`, async () => {
    const timer = createManualTimer();
    const tracked = createTrackedController();
    const inFlight = deferred();
    const abortReason = new Error("caller stopped the search");
    const searchCalls = [];
    const copyOrder = [];
    const events = [];
    const signals = {};
    const names = ["first", "second", "third", "fourth"];

    const sources = [
      {
        source: "first",
        search() {
          searchCalls.push("first");
          throw new Error("sync failure in first");
        },
      },
      {
        source: "second",
        search(_input, signal) {
          searchCalls.push("second");
          signals.second = signal;
          return inFlight.promise;
        },
      },
      {
        source: "third",
        search() {
          searchCalls.push("third");
          return Promise.resolve({ ok: true, results: ["should-not-run"] });
        },
      },
      {
        source: "fourth",
        search() {
          searchCalls.push("fourth");
          return Promise.resolve({ ok: true, results: ["should-not-run"] });
        },
      },
    ];

    const resultPromise = searchAllSources(
      sources,
      { text: "query" },
      {
        timeLimitMs: 100,
        startTimer: timer.startTimer,
        signal: tracked.signal,
        onSource(outcome) {
          events.push(outcome);
        },
        copyInput(input) {
          const index = copyOrder.length;
          copyOrder.push(names[index]);
          if (index === 2) {
            tracked.controller.abort(abortReason);
            if (throwAfter) {
              throw new Error("copy failed after caller abort");
            }
          }
          return { text: input.text };
        },
      },
    );

    await assert.rejects(resultPromise, (error) => error === abortReason);

    assert.deepEqual(copyOrder, ["first", "second", "third"]);
    assert.deepEqual(searchCalls, ["first", "second"]);
    assert.equal(signals.second.aborted, true);
    assert.equal(signals.second.reason, abortReason);
    assert.equal(timer.activeCount(), 0);
    assert.equal(timer.clearedCount(), 1);
    assert.equal(tracked.addedCount(), 1);
    assert.equal(tracked.activeListeners(), 0);
    assert.equal(tracked.removedCount(), 1);
    assert.deepEqual(events, [
      {
        status: "skipped",
        source: "first",
        reason: "error",
        message: "Source search failed.",
      },
    ]);

    if (throwAfter) {
      inFlight.reject(new Error("late rejection after abort"));
    } else {
      inFlight.resolve({ ok: true, results: ["late answer after abort"] });
    }
    await flush();

    assert.equal(events.length, 1);
  });
}

test("normal copy failure skips only that source and lets peers succeed", async () => {
  const timer = createManualTimer();
  const tracked = createTrackedController();
  const searchCalls = [];
  const copyOrder = [];
  const events = [];
  const names = ["first", "second", "third", "fourth"];

  const sources = [
    {
      source: "first",
      search: async () => {
        searchCalls.push("first");
        return { ok: true, results: ["r1"] };
      },
    },
    {
      source: "second",
      search: async () => {
        searchCalls.push("second");
        return { ok: true, results: ["should-not-run"] };
      },
    },
    {
      source: "third",
      search: async () => {
        searchCalls.push("third");
        return { ok: true, results: ["r3"], more: true };
      },
    },
    {
      source: "fourth",
      search: async () => {
        searchCalls.push("fourth");
        return { ok: true, results: ["r4"] };
      },
    },
  ];

  const result = await searchAllSources(
    sources,
    { text: "query" },
    {
      timeLimitMs: 100,
      startTimer: timer.startTimer,
      signal: tracked.signal,
      onSource(outcome) {
        events.push(outcome);
      },
      copyInput(input) {
        const index = copyOrder.length;
        copyOrder.push(names[index]);
        if (index === 1) {
          throw new Error("ordinary copy failure");
        }
        return { text: input.text };
      },
    },
  );

  assert.deepEqual(copyOrder, ["first", "second", "third", "fourth"]);
  assert.deepEqual(searchCalls, ["first", "third", "fourth"]);
  assert.equal(timer.activeCount(), 0);
  assert.equal(timer.clearedCount(), 1);
  assert.equal(tracked.addedCount(), 1);
  assert.equal(tracked.activeListeners(), 0);
  assert.equal(tracked.removedCount(), 1);

  assert.deepEqual(result, {
    found: [
      { source: "first", results: ["r1"], more: false },
      { source: "third", results: ["r3"], more: true },
      { source: "fourth", results: ["r4"], more: false },
    ],
    skipped: [
      {
        source: "second",
        reason: "error",
        message: "Source search failed.",
      },
    ],
  });

  assert.equal(events.length, 4);
  const bySource = new Map(events.map((event) => [event.source, event]));
  assert.deepEqual(bySource.get("second"), {
    status: "skipped",
    source: "second",
    reason: "error",
    message: "Source search failed.",
  });
  assert.deepEqual(bySource.get("first"), {
    status: "found",
    source: "first",
    results: ["r1"],
    more: false,
  });
  assert.deepEqual(bySource.get("third"), {
    status: "found",
    source: "third",
    results: ["r3"],
    more: true,
  });
  assert.deepEqual(bySource.get("fourth"), {
    status: "found",
    source: "fourth",
    results: ["r4"],
    more: false,
  });
});
