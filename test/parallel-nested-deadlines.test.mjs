import assert from "node:assert/strict";
import test from "node:test";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";

function deferred() {
  let resolve;
  const promise = new Promise((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

async function flushMicrotasks(turns = 6) {
  for (let index = 0; index < turns; index += 1) {
    await Promise.resolve();
  }
}

function timerQueue() {
  const timers = [];
  return {
    timers,
    startTimer(callback, ms) {
      const timer = { callback, ms, cleared: 0 };
      timers.push(timer);
      return () => {
        timer.cleared += 1;
      };
    },
    fire(index) {
      assert.ok(timers[index], `missing timer ${index}`);
      timers[index].callback();
    },
  };
}

function success(source, query) {
  return { ok: true, results: [`${source}:${query}`] };
}

for (const order of ["cancel-first", "deadline-first"]) {
  test(`isolates overlapping searches when caller cancellation is ${order}`, async () => {
    const timer = timerQueue();
    const callerA = new AbortController();
    const callerB = new AbortController();
    const pending = new Map();
    const signals = new Map();
    const requestKey = (query, source) => `${query}/${source}`;
    const getPending = (query, source) => {
      const key = requestKey(query, source);
      if (!pending.has(key)) pending.set(key, deferred());
      return pending.get(key);
    };
    const sources = ["prompt", "second-only", "late"].map((source) => ({
      source,
      search(query, signal) {
        signals.set(requestKey(query, source), signal);
        if (
          source === "prompt" ||
          (source === "second-only" && query === "second")
        ) {
          return Promise.resolve(success(source, query));
        }
        if (query === "third") return Promise.resolve(success(source, query));
        return getPending(query, source).promise;
      },
    }));

    const firstPromise = searchAllSources(sources, "first", {
      timeLimitMs: 80,
      startTimer: timer.startTimer,
      signal: callerA.signal,
    });
    const secondPromise = searchAllSources(sources, "second", {
      timeLimitMs: 120,
      startTimer: timer.startTimer,
      signal: callerB.signal,
    });
    await flushMicrotasks();

    assert.equal(timer.timers.length, 2);
    assert.deepEqual(
      timer.timers.map(({ ms }) => ms),
      [80, 120],
    );
    assert.equal(signals.get("first/prompt").aborted, false);
    assert.equal(signals.get("second/prompt").aborted, false);

    const cancelFirst = () => callerA.abort(new Error("first query cancelled"));
    const expireSecond = () => timer.fire(1);
    if (order === "cancel-first") {
      cancelFirst();
      expireSecond();
    } else {
      expireSecond();
      cancelFirst();
    }

    await assert.rejects(firstPromise, /first query cancelled/);
    const secondResult = await secondPromise;
    const secondSnapshot = structuredClone(secondResult);
    assert.deepEqual(secondResult, {
      found: [
        { source: "prompt", results: ["prompt:second"], more: false },
        { source: "second-only", results: ["second-only:second"], more: false },
      ],
      skipped: [
        {
          source: "late",
          reason: "timeout",
          message: "Source search timed out.",
        },
      ],
    });
    assert.equal(timer.timers[0].cleared, 1);
    assert.equal(timer.timers[1].cleared, 1);
    assert.equal(signals.get("first/second-only").aborted, true);
    assert.equal(signals.get("first/late").aborted, true);
    assert.equal(signals.get("second/second-only").aborted, false);
    assert.equal(signals.get("second/late").aborted, true);

    getPending("first", "second-only").resolve(
      success("second-only", "late-first"),
    );
    getPending("first", "late").resolve(success("late", "late-first"));
    getPending("second", "late").resolve(success("late", "late-second"));
    await flushMicrotasks();
    assert.deepEqual(secondResult, secondSnapshot);

    const thirdResult = await searchAllSources(sources, "third", {
      timeLimitMs: 200,
      startTimer: timer.startTimer,
    });
    assert.deepEqual(thirdResult, {
      found: [
        { source: "prompt", results: ["prompt:third"], more: false },
        { source: "second-only", results: ["second-only:third"], more: false },
        { source: "late", results: ["late:third"], more: false },
      ],
      skipped: [],
    });
    assert.deepEqual(secondResult, secondSnapshot);
    assert.equal(timer.timers[2].cleared, 1);
  });
}
