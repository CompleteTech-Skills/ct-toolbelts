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
  const calls = [];
  let cleared = 0;
  return {
    calls,
    get cleared() {
      return cleared;
    },
    startTimer(callback, ms) {
      calls.push({ callback, ms });
      return () => {
        cleared += 1;
      };
    },
    fire() {
      assert.equal(calls.length, 1);
      calls[0].callback();
    },
  };
}

test("keeps original source names after input array is replaced, reordered, and truncated during search", async () => {
  const okAnswer = deferred();
  const failedAnswer = deferred();
  const badAnswer = deferred();
  const rejectedAnswer = deferred();
  const timedOutAnswer = deferred();
  const signals = new Map();
  const receivers = new Map();
  const timer = manualTimer();

  const okSource = {
    source: "alpha",
    search(_input, signal) {
      receivers.set("alpha", this);
      signals.set("alpha", signal);
      return okAnswer.promise;
    },
  };
  const failedSource = {
    source: "beta",
    search(_input, signal) {
      receivers.set("beta", this);
      signals.set("beta", signal);
      return failedAnswer.promise;
    },
  };
  const badSource = {
    source: "gamma",
    search(_input, signal) {
      receivers.set("gamma", this);
      signals.set("gamma", signal);
      return badAnswer.promise;
    },
  };
  const rejectedSource = {
    source: "delta",
    search(_input, signal) {
      receivers.set("delta", this);
      signals.set("delta", signal);
      return rejectedAnswer.promise;
    },
  };
  const timedOutSource = {
    source: "epsilon",
    search(_input, signal) {
      receivers.set("epsilon", this);
      signals.set("epsilon", signal);
      return timedOutAnswer.promise;
    },
  };

  const sources = [
    okSource,
    failedSource,
    badSource,
    rejectedSource,
    timedOutSource,
  ];
  const resultPromise = searchAllSources(sources, "query", {
    timeLimitMs: 25,
    startTimer: timer.startTimer,
  });

  // Replace, reorder, mutate names/methods, and truncate while work is in flight.
  sources[0] = { source: "replacement-0", search: () => deferred().promise };
  sources.reverse();
  okSource.source = "alpha-renamed";
  failedSource.source = "beta-renamed";
  badSource.source = "gamma-renamed";
  rejectedSource.source = "delta-renamed";
  timedOutSource.source = "epsilon-renamed";
  sources.length = 1;

  rejectedAnswer.reject(new Error("private error"));
  badAnswer.resolve({ ok: true, results: "invalid" });
  failedAnswer.resolve({
    ok: false,
    kind: "offline",
    message: "do not expose",
  });
  okAnswer.resolve({ ok: true, results: ["hit"], more: true });

  await Promise.resolve();
  assert.equal(timer.calls.length, 1);
  assert.equal(timer.calls[0].ms, 25);

  timer.fire();
  assert.equal(signals.get("epsilon").aborted, true);
  assert.equal(signals.get("alpha").aborted, false);
  assert.equal(timer.cleared, 1);

  const result = await resultPromise;

  // Late replies and rejections must not alter the settled result.
  timedOutAnswer.resolve({ ok: true, results: ["late-hit"], more: false });
  okAnswer.resolve({ ok: true, results: ["second-hit"], more: false });
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(result.found, [
    { source: "alpha", results: ["hit"], more: true },
  ]);
  assert.deepEqual(result.skipped, [
    { source: "beta", reason: "offline", message: "Source is offline." },
    {
      source: "gamma",
      reason: "bad-response",
      message: "Source returned an invalid response.",
    },
    { source: "delta", reason: "error", message: "Source search failed." },
    {
      source: "epsilon",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);

  const seenNames = [
    ...result.found.map((entry) => entry.source),
    ...result.skipped.map((entry) => entry.source),
  ];
  assert.deepEqual(seenNames, ["alpha", "beta", "gamma", "delta", "epsilon"]);
  assert.equal(new Set(seenNames).size, 5);

  assert.equal(receivers.get("alpha"), okSource);
  assert.equal(receivers.get("beta"), failedSource);
  assert.equal(receivers.get("gamma"), badSource);
  assert.equal(receivers.get("delta"), rejectedSource);
  assert.equal(receivers.get("epsilon"), timedOutSource);
});

test("captures names and search functions before dispatch mutates the input array", async () => {
  const laterAnswer = deferred();
  const secondReceiverCalls = [];
  const timer = manualTimer();

  const second = {
    source: "second",
    tag: "receiver-second",
    search(_input, _signal) {
      secondReceiverCalls.push(this.tag);
      return laterAnswer.promise;
    },
  };
  const third = {
    source: "third",
    search() {
      throw new Error("sync failure");
    },
  };

  const sources = [];
  const first = {
    source: "first",
    search() {
      sources[1] = {
        source: "injected",
        search() {
          throw new Error("should not run");
        },
      };
      second.search = () => {
        throw new Error("replaced method should not run");
      };
      second.source = "second-mutated";
      third.source = "third-mutated";
      sources.length = 0;
      return Promise.resolve({ ok: true, results: [1] });
    },
  };
  sources.push(first, second, third);

  const resultPromise = searchAllSources(sources, "q", {
    timeLimitMs: 50,
    startTimer: timer.startTimer,
  });

  laterAnswer.resolve({ ok: true, results: [2] });
  const result = await resultPromise;

  assert.deepEqual(secondReceiverCalls, ["receiver-second"]);
  assert.deepEqual(result.found, [
    { source: "first", results: [1], more: false },
    { source: "second", results: [2], more: false },
  ]);
  assert.deepEqual(result.skipped, [
    { source: "third", reason: "error", message: "Source search failed." },
  ]);
  assert.equal(timer.calls.length, 1);
  assert.equal(timer.cleared, 1);
});

test("reads each source name once during validation and aborts pending sources on caller abort", async () => {
  let alphaReads = 0;
  let betaReads = 0;
  const controller = new AbortController();
  const pending = deferred();
  let capturedSignal;
  const reason = new Error("caller cancelled");
  const timer = manualTimer();

  const sources = [
    {
      get source() {
        alphaReads += 1;
        return alphaReads === 1 ? "alpha" : "alpha-changed";
      },
      search(_input, signal) {
        capturedSignal = signal;
        return pending.promise;
      },
    },
    {
      get source() {
        betaReads += 1;
        return betaReads === 1 ? "beta" : "beta-changed";
      },
      search() {
        return deferred().promise;
      },
    },
  ];

  const resultPromise = searchAllSources(sources, null, {
    timeLimitMs: 100,
    startTimer: timer.startTimer,
    signal: controller.signal,
  });

  sources.length = 0;
  controller.abort(reason);
  await assert.rejects(resultPromise, (error) => error === reason);
  assert.equal(capturedSignal.aborted, true);
  assert.equal(capturedSignal.reason, reason);
  assert.equal(alphaReads, 1);
  assert.equal(betaReads, 1);
  assert.equal(timer.cleared, 1);
});

test("turns a throwing search getter into an error entry using the captured name", async () => {
  const timer = manualTimer();
  const sources = [
    {
      source: "broken-getter",
      get search() {
        throw new Error("getter boom");
      },
    },
    {
      source: "healthy",
      search: () => Promise.resolve({ ok: true, results: ["ok"] }),
    },
  ];

  const result = await searchAllSources(sources, "q", {
    timeLimitMs: 50,
    startTimer: timer.startTimer,
  });

  assert.deepEqual(result.found, [
    { source: "healthy", results: ["ok"], more: false },
  ]);
  assert.deepEqual(result.skipped, [
    {
      source: "broken-getter",
      reason: "error",
      message: "Source search failed.",
    },
  ]);
  assert.equal(timer.cleared, 1);
});
