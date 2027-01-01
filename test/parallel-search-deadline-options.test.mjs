import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";

function manualTimer() {
  const timer = {
    delays: [],
    cleared: 0,
    startTimer(callback, ms) {
      timer.delays.push(ms);
      timer.expire = callback;
      return () => {
        timer.cleared += 1;
      };
    },
  };
  return timer;
}

function pendingSource(source) {
  const { promise, resolve } = Promise.withResolvers();
  const entry = {
    source,
    resolve,
    search(_input, signal) {
      entry.signal = signal;
      return promise;
    },
  };
  return entry;
}

test("a source getter can reuse the options without changing the outer deadline", async () => {
  const outerTimer = manualTimer();
  const nestedTimer = manualTimer();
  const progress = [];
  const options = {
    timeLimitMs: 15,
    startTimer: outerTimer.startTimer,
    onSource: (outcome) => progress.push(outcome),
  };
  const stalled = pendingSource("stalled");
  const other = pendingSource("other");
  let nested;
  let fastSignal;
  const fast = {
    get source() {
      options.timeLimitMs = 90;
      options.startTimer = nestedTimer.startTimer;
      nested = searchAllSources([other], "nested", options);
      return "fast";
    },
    async search(_input, signal) {
      fastSignal = signal;
      return { ok: true, results: ["ready"] };
    },
  };

  const outer = searchAllSources([fast, stalled], "outer", options);
  assert.deepEqual(outerTimer.delays, [15]);
  assert.deepEqual(nestedTimer.delays, [90]);
  await Promise.resolve();
  const ready = { source: "fast", results: ["ready"], more: false };
  const found = { status: "found", ...ready };
  assert.deepEqual(progress, [found]);

  outerTimer.expire();
  const result = await outer;
  const timeout = {
    source: "stalled",
    reason: "timeout",
    message: "Source search timed out.",
  };
  const skipped = { status: "skipped", ...timeout };
  assert.deepEqual(result, { found: [ready], skipped: [timeout] });
  assert.deepEqual(progress, [found, skipped]);
  assert.equal(fastSignal.aborted, false);
  assert.equal(stalled.signal.aborted, true);
  assert.equal(other.signal.aborted, false);
  assert.equal(outerTimer.cleared, 1);
  assert.equal(nestedTimer.cleared, 0);

  stalled.resolve({ ok: true, results: ["late"] });
  await Promise.resolve();
  assert.deepEqual(result, { found: [ready], skipped: [timeout] });
  assert.deepEqual(progress, [found, skipped]);

  other.resolve({ ok: true, results: ["independent"] });
  const independent = {
    source: "other",
    results: ["independent"],
    more: false,
  };
  assert.deepEqual(await nested, { found: [independent], skipped: [] });
  assert.deepEqual(progress, [
    found,
    skipped,
    { status: "found", ...independent },
  ]);
  assert.equal(outerTimer.cleared, 1);
  assert.equal(nestedTimer.cleared, 1);
});

test("invalid limits fail before inspecting sources or installing timers", () => {
  const timer = manualTimer();
  let inspected = 0;
  const source = {
    get source() {
      inspected += 1;
      return "unused";
    },
  };
  for (const timeLimitMs of [NaN, Infinity, -1, 0, 0.5, 2_147_483_648, "10"]) {
    assert.throws(
      () =>
        searchAllSources([source], null, {
          timeLimitMs,
          startTimer: timer.startTimer,
        }),
      RangeError,
    );
  }
  assert.equal(inspected, 0);
  assert.deepEqual(timer.delays, []);
});

test("a throwing timer factory rejects before dispatch and releases the caller listener", async (t) => {
  const { signal } = new AbortController();
  const failure = new Error("timer unavailable");
  const search = t.mock.fn();
  const onSource = t.mock.fn();
  const pending = searchAllSources([{ source: "unused", search }], null, {
    timeLimitMs: 10,
    signal,
    onSource,
    startTimer() {
      throw failure;
    },
  });
  await assert.rejects(pending, (error) => error === failure);
  assert.equal(search.mock.callCount(), 0);
  assert.equal(onSource.mock.callCount(), 0);
  assert.deepEqual(getEventListeners(signal, "abort"), []);
});

test("caller cancellation releases the timer without rereading either deadline option", async () => {
  const caller = new AbortController();
  const timer = manualTimer();
  const pending = pendingSource("pending");
  const progress = [];
  let limitReads = 0;
  let timerReads = 0;
  const search = searchAllSources([pending], null, {
    get timeLimitMs() {
      limitReads += 1;
      return 25;
    },
    get startTimer() {
      timerReads += 1;
      return timer.startTimer;
    },
    signal: caller.signal,
    onSource: (outcome) => progress.push(outcome),
  });
  assert.deepEqual(timer.delays, [25]);
  const reason = new Error("cancelled");
  caller.abort(reason);
  await assert.rejects(search, (error) => error === reason);
  assert.equal(pending.signal.reason, reason);
  assert.equal(timer.cleared, 1);
  assert.deepEqual(getEventListeners(caller.signal, "abort"), []);

  timer.expire();
  pending.resolve({ ok: true, results: ["late"] });
  await Promise.resolve();
  assert.deepEqual(progress, []);
  assert.equal(timer.cleared, 1);
  assert.equal(limitReads, 1);
  assert.equal(timerReads, 1);
});
