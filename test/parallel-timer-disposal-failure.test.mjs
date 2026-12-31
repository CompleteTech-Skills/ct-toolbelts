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

function flushMicrotasks(turns = 6) {
  return (async () => {
    for (let index = 0; index < turns; index += 1) {
      await Promise.resolve();
    }
  })();
}

function throwingTimer(disposeError, options = {}) {
  const { onStart } = options;
  let callback;
  let disposed = 0;
  const delays = [];

  return {
    startTimer(cb, ms) {
      callback = cb;
      delays.push(ms);
      if (onStart) onStart(cb, ms);
      return () => {
        disposed += 1;
        throw disposeError;
      };
    },
    fire() {
      assert.equal(typeof callback, "function");
      callback();
    },
    get disposed() {
      return disposed;
    },
    get delays() {
      return delays;
    },
  };
}

function trackedCaller() {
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

async function trackUnhandledRejections(run) {
  const unhandled = [];
  const onUnhandled = (reason) => {
    unhandled.push(reason);
  };
  process.on("unhandledRejection", onUnhandled);
  try {
    await run();
    await flushMicrotasks();
    assert.deepEqual(unhandled, []);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
}

test("early success preserves completed results and removes abort listener when timer disposal throws", async () => {
  await trackUnhandledRejections(async () => {
    const caller = trackedCaller();
    const disposeError = new Error("timer cleanup failed on success");
    const timer = throwingTimer(disposeError);
    const first = deferred();
    const second = deferred();
    const signals = new Map();
    const notifications = [];
    const settlements = [];

    const promise = searchAllSources(
      [
        {
          source: "first",
          search(_input, signal) {
            signals.set("first", signal);
            return first.promise;
          },
        },
        {
          source: "second",
          search(_input, signal) {
            signals.set("second", signal);
            return second.promise;
          },
        },
      ],
      "query",
      {
        timeLimitMs: 120,
        startTimer: timer.startTimer,
        signal: caller.controller.signal,
        onSource: (outcome) => {
          notifications.push(outcome);
        },
      },
    );
    promise.then(
      (value) => settlements.push({ kind: "fulfilled", value }),
      (reason) => settlements.push({ kind: "rejected", reason }),
    );

    second.resolve({ ok: true, results: ["b"], more: true });
    first.resolve({ ok: true, results: ["a"] });

    const result = await promise;
    assert.deepEqual(result, {
      found: [
        { source: "first", results: ["a"], more: false },
        { source: "second", results: ["b"], more: true },
      ],
      skipped: [],
    });
    assert.equal(settlements.length, 1);
    assert.equal(settlements[0].kind, "fulfilled");
    assert.deepEqual(timer.delays, [120]);
    assert.equal(timer.disposed, 1);
    assert.equal(caller.added, 1);
    assert.equal(caller.removed, 1);
    assert.equal(signals.get("first").aborted, false);
    assert.equal(signals.get("second").aborted, false);
    assert.deepEqual(
      notifications.map((entry) => [entry.status, entry.source]),
      [
        ["found", "second"],
        ["found", "first"],
      ],
    );

    caller.controller.abort(new Error("late caller abort"));
    timer.fire();
    await flushMicrotasks();

    assert.equal(settlements.length, 1);
    assert.equal(timer.disposed, 1);
    assert.equal(notifications.length, 2);
  });
});

test("partial results at timeout are preserved, late responses ignored, and listener removed when timer disposal throws", async () => {
  await trackUnhandledRejections(async () => {
    const caller = trackedCaller();
    const disposeError = new Error("timer cleanup failed on timeout");
    const timer = throwingTimer(disposeError);
    const lateOk = deferred();
    const lateReject = deferred();
    const signals = new Map();
    const notifications = [];
    const settlements = [];

    const promise = searchAllSources(
      [
        {
          source: "fast",
          search(_input, signal) {
            signals.set("fast", signal);
            return Promise.resolve({ ok: true, results: ["ready"] });
          },
        },
        {
          source: "late-ok",
          search(_input, signal) {
            signals.set("late-ok", signal);
            return lateOk.promise;
          },
        },
        {
          source: "late-reject",
          search(_input, signal) {
            signals.set("late-reject", signal);
            return lateReject.promise;
          },
        },
      ],
      "query",
      {
        timeLimitMs: 250,
        startTimer: timer.startTimer,
        signal: caller.controller.signal,
        onSource: (outcome) => {
          notifications.push(outcome);
        },
      },
    );
    promise.then(
      (value) => settlements.push({ kind: "fulfilled", value }),
      (reason) => settlements.push({ kind: "rejected", reason }),
    );

    await flushMicrotasks();
    timer.fire();

    const result = await promise;
    assert.deepEqual(result, {
      found: [{ source: "fast", results: ["ready"], more: false }],
      skipped: [
        {
          source: "late-ok",
          reason: "timeout",
          message: "Source search timed out.",
        },
        {
          source: "late-reject",
          reason: "timeout",
          message: "Source search timed out.",
        },
      ],
    });
    assert.equal(settlements.length, 1);
    assert.equal(settlements[0].kind, "fulfilled");
    assert.deepEqual(timer.delays, [250]);
    assert.equal(timer.disposed, 1);
    assert.equal(caller.added, 1);
    assert.equal(caller.removed, 1);
    assert.equal(signals.get("fast").aborted, false);
    assert.equal(signals.get("late-ok").aborted, true);
    assert.equal(signals.get("late-reject").aborted, true);
    assert.deepEqual(
      notifications.map((entry) => [entry.status, entry.source]),
      [
        ["found", "fast"],
        ["skipped", "late-ok"],
        ["skipped", "late-reject"],
      ],
    );

    const snapshot = structuredClone(result);
    lateOk.resolve({ ok: true, results: ["too late"] });
    lateReject.reject(new Error("late failure"));
    caller.controller.abort(new Error("abort after timeout"));
    await flushMicrotasks();

    assert.deepEqual(result, snapshot);
    assert.equal(settlements.length, 1);
    assert.equal(timer.disposed, 1);
    assert.equal(notifications.length, 3);
  });
});

test("caller cancellation preserves exact reason, removes listener, and ignores late responses when timer disposal throws", async () => {
  await trackUnhandledRejections(async () => {
    const caller = trackedCaller();
    const cancelReason = new Error("caller cancelled search");
    const disposeError = new Error("timer cleanup failed on abort");
    const timer = throwingTimer(disposeError);
    const waiting = deferred();
    const lateReject = deferred();
    const signals = new Map();
    const notifications = [];
    const settlements = [];

    const promise = searchAllSources(
      [
        {
          source: "done-early",
          search(_input, signal) {
            signals.set("done-early", signal);
            return Promise.resolve({ ok: true, results: ["early"] });
          },
        },
        {
          source: "waiting",
          search(_input, signal) {
            signals.set("waiting", signal);
            return waiting.promise;
          },
        },
        {
          source: "late-reject",
          search(_input, signal) {
            signals.set("late-reject", signal);
            return lateReject.promise;
          },
        },
      ],
      "query",
      {
        timeLimitMs: 300,
        startTimer: timer.startTimer,
        signal: caller.controller.signal,
        onSource: (outcome) => {
          notifications.push(outcome);
        },
      },
    );
    promise.then(
      (value) => settlements.push({ kind: "fulfilled", value }),
      (reason) => settlements.push({ kind: "rejected", reason }),
    );

    await flushMicrotasks();
    caller.controller.abort(cancelReason);

    await assert.rejects(promise, (error) => error === cancelReason);
    assert.equal(settlements.length, 1);
    assert.equal(settlements[0].kind, "rejected");
    assert.equal(settlements[0].reason, cancelReason);
    assert.deepEqual(timer.delays, [300]);
    assert.equal(timer.disposed, 1);
    assert.equal(caller.added, 1);
    assert.equal(caller.removed, 1);
    assert.equal(signals.get("done-early").aborted, false);
    assert.equal(signals.get("waiting").aborted, true);
    assert.equal(signals.get("waiting").reason, cancelReason);
    assert.equal(signals.get("late-reject").aborted, true);
    assert.equal(signals.get("late-reject").reason, cancelReason);
    assert.deepEqual(
      notifications.map((entry) => [entry.status, entry.source]),
      [["found", "done-early"]],
    );

    waiting.resolve({ ok: true, results: ["late result"] });
    lateReject.reject(new Error("late rejection"));
    timer.fire();
    await flushMicrotasks();

    assert.equal(settlements.length, 1);
    assert.equal(timer.disposed, 1);
    assert.equal(notifications.length, 1);
  });
});

test("synchronous timeout inside startTimer isolates a throwing disposer", async () => {
  await trackUnhandledRejections(async () => {
    const caller = trackedCaller();
    const timer = throwingTimer(new Error("sync timeout disposer failed"), {
      onStart(cb) {
        cb();
      },
    });
    const started = [];
    const notifications = [];

    const result = await searchAllSources(
      [
        {
          source: "alpha",
          search() {
            started.push("alpha");
            return Promise.resolve({ ok: true, results: ["a"] });
          },
        },
        {
          source: "beta",
          search() {
            started.push("beta");
            return Promise.resolve({ ok: true, results: ["b"] });
          },
        },
      ],
      "query",
      {
        timeLimitMs: 80,
        startTimer: timer.startTimer,
        signal: caller.controller.signal,
        onSource: (outcome) => {
          notifications.push(outcome);
        },
      },
    );

    assert.deepEqual(result, {
      found: [],
      skipped: [
        {
          source: "alpha",
          reason: "timeout",
          message: "Source search timed out.",
        },
        {
          source: "beta",
          reason: "timeout",
          message: "Source search timed out.",
        },
      ],
    });
    assert.deepEqual(started, []);
    assert.equal(timer.disposed, 1);
    assert.equal(caller.added, 1);
    assert.equal(caller.removed, 1);
    assert.deepEqual(
      notifications.map((entry) => [entry.status, entry.source]),
      [
        ["skipped", "alpha"],
        ["skipped", "beta"],
      ],
    );
  });
});

test("synchronous caller cancellation inside startTimer isolates a throwing disposer and keeps cancel reason", async () => {
  await trackUnhandledRejections(async () => {
    const caller = trackedCaller();
    const cancelReason = new Error("cancelled synchronously");
    const timer = throwingTimer(new Error("sync cancel disposer failed"), {
      onStart() {
        caller.controller.abort(cancelReason);
      },
    });
    const started = [];
    const notifications = [];

    await assert.rejects(
      searchAllSources(
        [
          {
            source: "alpha",
            search() {
              started.push("alpha");
              return Promise.resolve({ ok: true, results: ["a"] });
            },
          },
        ],
        "query",
        {
          timeLimitMs: 80,
          startTimer: timer.startTimer,
          signal: caller.controller.signal,
          onSource: (outcome) => {
            notifications.push(outcome);
          },
        },
      ),
      (error) => error === cancelReason,
    );

    assert.deepEqual(started, []);
    assert.equal(timer.disposed, 1);
    assert.equal(caller.added, 1);
    assert.equal(caller.removed, 1);
    assert.deepEqual(notifications, []);
  });
});
