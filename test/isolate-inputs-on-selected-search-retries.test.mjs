import assert from "node:assert/strict";
import test from "node:test";
import { retrySkippedSources } from "../packages/core/src/parallel-search-progressive-retry.ts";
import { copyConnectorSearchInput } from "../packages/core/src/parallel-search.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function manualTimer(expectedMs) {
  let callback;
  let cleared = 0;
  return {
    startTimer(next, ms) {
      assert.equal(ms, expectedMs);
      callback = next;
      return () => {
        cleared += 1;
      };
    },
    fire() {
      callback();
    },
    get cleared() {
      return cleared;
    },
  };
}

async function flushMicrotasks() {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

test("isolates connector input copies per selected retry while preserving order and cleaning timers", async () => {
  const original = {
    text: "format skills",
    owner: "example-org",
    limit: 12,
    page: 2,
  };
  const previous = {
    found: [
      { source: "alpha-ok", results: [{ id: "a1" }], more: false },
      { source: "epsilon-ok", results: [{ id: "e1" }], more: true },
    ],
    skipped: [
      { source: "beta-mutator", reason: "offline", message: "prior offline" },
      {
        source: "gamma-unselected",
        reason: "limit-reached",
        message: "wait",
        retryAt: 500,
      },
      { source: "delta-late", reason: "timeout", message: "prior timeout" },
      { source: "zeta-fast", reason: "error", message: "prior error" },
    ],
  };
  const previousSnapshot = structuredClone(previous);

  const mutatorDone = deferred();
  const lateDone = deferred();
  const receivedInputs = new Map();
  let untouchedCalls = 0;

  const sources = [
    {
      source: "alpha-ok",
      async search() {
        untouchedCalls += 1;
        return { ok: true, results: [{ id: "should-not-run" }] };
      },
    },
    {
      source: "beta-mutator",
      async search(input) {
        receivedInputs.set("beta-mutator", input);
        const before = { ...input };
        input.text = "mutated-query";
        input.owner = "other-org";
        input.limit = 99;
        input.page = 8;
        mutatorDone.resolve();
        return { ok: true, results: [before], more: true };
      },
    },
    {
      source: "gamma-unselected",
      async search() {
        untouchedCalls += 1;
        return { ok: true, results: [{ id: "should-not-run" }] };
      },
    },
    {
      source: "delta-late",
      async search(input) {
        receivedInputs.set("delta-late", input);
        await lateDone.promise;
        return { ok: true, results: [{ ...input }] };
      },
    },
    {
      source: "epsilon-ok",
      async search() {
        untouchedCalls += 1;
        return { ok: true, results: [{ id: "should-not-run" }] };
      },
    },
    {
      source: "zeta-fast",
      async search(input) {
        receivedInputs.set("zeta-fast", input);
        return { ok: true, results: [{ ...input }] };
      },
    },
  ];

  const timer = manualTimer(50);
  const retryPromise = retrySkippedSources(
    sources,
    original,
    previous,
    ["beta-mutator", "delta-late", "zeta-fast"],
    {
      timeLimitMs: 50,
      startTimer: timer.startTimer,
      copyInput: copyConnectorSearchInput,
    },
  );

  await mutatorDone.promise;
  assert.equal(timer.cleared, 0);
  lateDone.resolve();

  const result = await retryPromise;

  assert.equal(untouchedCalls, 0);
  assert.equal(timer.cleared, 1);

  const betaInput = receivedInputs.get("beta-mutator");
  const deltaInput = receivedInputs.get("delta-late");
  const zetaInput = receivedInputs.get("zeta-fast");
  assert.notEqual(betaInput, original);
  assert.notEqual(deltaInput, original);
  assert.notEqual(zetaInput, original);
  assert.notEqual(betaInput, deltaInput);
  assert.notEqual(betaInput, zetaInput);
  assert.notEqual(deltaInput, zetaInput);

  assert.deepEqual(original, {
    text: "format skills",
    owner: "example-org",
    limit: 12,
    page: 2,
  });
  assert.deepEqual(previous, previousSnapshot);
  assert.deepEqual(result.found, [
    { source: "alpha-ok", results: [{ id: "a1" }], more: false },
    {
      source: "beta-mutator",
      results: [
        { text: "format skills", owner: "example-org", limit: 12, page: 2 },
      ],
      more: true,
    },
    {
      source: "delta-late",
      results: [
        { text: "format skills", owner: "example-org", limit: 12, page: 2 },
      ],
      more: false,
    },
    { source: "epsilon-ok", results: [{ id: "e1" }], more: true },
    {
      source: "zeta-fast",
      results: [
        { text: "format skills", owner: "example-org", limit: 12, page: 2 },
      ],
      more: false,
    },
  ]);
  assert.deepEqual(result.skipped, [
    {
      source: "gamma-unselected",
      reason: "limit-reached",
      message: "wait",
      retryAt: 500,
    },
  ]);
});

test("records per-source skip reasons when copier throws or a selected retry times out", async () => {
  const original = { text: "lint belts", limit: 5 };
  const previous = {
    found: [{ source: "alpha", results: [{ id: "kept" }], more: false }],
    skipped: [
      { source: "beta-copy-fails", reason: "offline", message: "old" },
      { source: "gamma-timeout", reason: "error", message: "old" },
      { source: "delta-unselected", reason: "sign-in-needed", message: "keep" },
      { source: "epsilon-ok", reason: "bad-response", message: "old" },
    ],
  };

  const stalled = deferred();
  let copyCalls = 0;
  let failedCopyCalled = false;
  let stalledSignal;
  const timer = manualTimer(30);

  const sources = [
    {
      source: "alpha",
      async search() {
        throw new Error("alpha must not run");
      },
    },
    {
      source: "beta-copy-fails",
      async search() {
        failedCopyCalled = true;
        return { ok: true, results: [] };
      },
    },
    {
      source: "gamma-timeout",
      search(input, signal) {
        assert.notEqual(input, original);
        stalledSignal = signal;
        return stalled.promise;
      },
    },
    {
      source: "delta-unselected",
      async search() {
        throw new Error("delta must not run");
      },
    },
    {
      source: "epsilon-ok",
      async search(input) {
        const snapshot = { ...input };
        input.text = "tampered";
        return { ok: true, results: [snapshot] };
      },
    },
  ];

  const retryPromise = retrySkippedSources(
    sources,
    original,
    previous,
    ["beta-copy-fails", "gamma-timeout", "epsilon-ok"],
    {
      timeLimitMs: 30,
      startTimer: timer.startTimer,
      copyInput(input) {
        copyCalls += 1;
        if (copyCalls === 1) {
          throw new Error("sensitive copy detail");
        }
        return copyConnectorSearchInput(input);
      },
    },
  );

  await flushMicrotasks();
  timer.fire();
  const result = await retryPromise;

  assert.equal(copyCalls, 3);
  assert.equal(failedCopyCalled, false);
  assert.equal(stalledSignal.aborted, true);
  assert.equal(timer.cleared, 1);
  assert.deepEqual(original, { text: "lint belts", limit: 5 });
  assert.deepEqual(result.found, [
    { source: "alpha", results: [{ id: "kept" }], more: false },
    {
      source: "epsilon-ok",
      results: [{ text: "lint belts", limit: 5 }],
      more: false,
    },
  ]);
  assert.deepEqual(result.skipped, [
    {
      source: "beta-copy-fails",
      reason: "error",
      message: "Source search failed.",
    },
    {
      source: "gamma-timeout",
      reason: "timeout",
      message: "Source search timed out.",
    },
    {
      source: "delta-unselected",
      reason: "sign-in-needed",
      message: "keep",
    },
  ]);
});

test("cancelling a copied retry aborts selected work, cleans timer, and leaves prior answers intact", async () => {
  const original = { text: "verify tools", page: 1 };
  const previous = {
    found: [{ source: "alpha", results: [{ id: "a" }], more: false }],
    skipped: [
      { source: "beta", reason: "timeout", message: "prior timeout" },
      { source: "gamma", reason: "offline", message: "prior offline" },
    ],
  };
  const previousSnapshot = structuredClone(previous);
  const waiting = deferred();
  const received = [];
  const timer = manualTimer(40);
  const controller = new AbortController();

  const sources = [
    {
      source: "alpha",
      async search() {
        throw new Error("must not run");
      },
    },
    {
      source: "beta",
      search(input, signal) {
        received.push(input);
        signal.addEventListener("abort", () => waiting.reject(signal.reason));
        return waiting.promise;
      },
    },
    {
      source: "gamma",
      async search() {
        throw new Error("must not run");
      },
    },
  ];

  const retryPromise = retrySkippedSources(
    sources,
    original,
    previous,
    ["beta"],
    {
      timeLimitMs: 40,
      signal: controller.signal,
      startTimer: timer.startTimer,
      copyInput: copyConnectorSearchInput,
    },
  );

  controller.abort(new Error("user cancelled"));
  await assert.rejects(retryPromise, /user cancelled/);
  await flushMicrotasks();

  assert.equal(received.length, 1);
  assert.notEqual(received[0], original);
  assert.equal(timer.cleared, 1);
  assert.deepEqual(original, { text: "verify tools", page: 1 });
  assert.deepEqual(previous, previousSnapshot);
});

test("handles empty selection and rejects invalid, repeated, or already successful selections before running", async () => {
  const original = { text: "check" };
  const previous = {
    found: [{ source: "alpha", results: [{ id: "done" }], more: true }],
    skipped: [{ source: "beta", reason: "offline", message: "down" }],
  };
  let calls = 0;
  let copyCalls = 0;

  const sources = [
    {
      source: "alpha",
      async search() {
        calls += 1;
        return { ok: true, results: [] };
      },
    },
    {
      source: "beta",
      async search() {
        calls += 1;
        return { ok: true, results: [] };
      },
    },
  ];

  const options = {
    timeLimitMs: 25,
    copyInput(input) {
      copyCalls += 1;
      return copyConnectorSearchInput(input);
    },
  };

  const empty = await retrySkippedSources(
    sources,
    original,
    previous,
    [],
    options,
  );
  assert.deepEqual(empty, previous);
  assert.notEqual(empty.found[0].results, previous.found[0].results);

  await assert.rejects(
    retrySkippedSources(sources, original, previous, ["unknown"], options),
    RangeError,
  );
  await assert.rejects(
    retrySkippedSources(sources, original, previous, ["beta", "beta"], options),
    RangeError,
  );
  await assert.rejects(
    retrySkippedSources(sources, original, previous, ["alpha"], options),
    RangeError,
  );

  assert.equal(calls, 0);
  assert.equal(copyCalls, 0);
});

test("preserves generic input identity when copyInput is omitted", async () => {
  const shared = { tag: "generic", nested: { count: 1 } };
  const previous = {
    found: [],
    skipped: [
      { source: "beta", reason: "timeout", message: "old" },
      { source: "gamma", reason: "offline", message: "old" },
    ],
  };
  const seen = [];

  const result = await retrySkippedSources(
    [
      {
        source: "beta",
        async search(input) {
          seen.push(input);
          return { ok: true, results: [input.tag] };
        },
      },
      {
        source: "gamma",
        async search(input) {
          seen.push(input);
          return { ok: true, results: [input.tag] };
        },
      },
    ],
    shared,
    previous,
    ["beta", "gamma"],
    { timeLimitMs: 100 },
  );

  assert.equal(seen[0], shared);
  assert.equal(seen[1], shared);
  assert.deepEqual(result.skipped, []);
  assert.deepEqual(result.found, [
    { source: "beta", results: ["generic"], more: false },
    { source: "gamma", results: ["generic"], more: false },
  ]);
});
